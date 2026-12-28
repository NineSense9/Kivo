import {createRequire} from "node:module";
import {mkdirSync} from "node:fs";
import {dirname} from "node:path";
import type {DatabaseSync} from "node:sqlite";
import type {AgentSessionSnapshot, UsageHistoryAdapterType, UsageReading} from "./types.js";

const day=86400000, limit=50000;
const label=(x:unknown,max:number):x is string=>typeof x==="string"&&x.length>0&&x.length<=max&&!/[\x00-\x1f]/.test(x);
const count=(n?:number)=>n===undefined || (Number.isSafeInteger(n)&&n!>=0&&n!<=1e12);
const snapshot={mode:"snapshot",rows:[],truncated:false};
const schema=`
 PRAGMA busy_timeout=250;
 PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS events(
   nodeId TEXT NOT NULL,agent TEXT NOT NULL,sessionId TEXT NOT NULL,at INTEGER NOT NULL,
   input INTEGER NOT NULL,cache INTEGER NOT NULL,output INTEGER NOT NULL,model TEXT,speed REAL,
   thinking INTEGER NOT NULL DEFAULT -1,
   PRIMARY KEY(nodeId,agent,sessionId,at,input,cache,output)
 ) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS recent ON events(at);
 CREATE TABLE IF NOT EXISTS managed_usage(
   nodeId TEXT,agent TEXT,sessionId TEXT,at INTEGER,thread TEXT,start INTEGER,
   PRIMARY KEY(nodeId,agent,sessionId,at)
 ) WITHOUT ROWID;
 CREATE TABLE IF NOT EXISTS turns(
   nodeId TEXT,agent TEXT,sessionId TEXT,start INTEGER,stop INTEGER,
   PRIMARY KEY(nodeId,agent,sessionId,start,stop)
 ) WITHOUT ROWID;
`;

// Only counters and their identities cross this boundary. Never persist the enclosing session.
export class UsageLedger {
  private db?:DatabaseSync;
  private retry=0;
  private sweep=0;
  private last=new Map<string,string>();
  constructor(private readonly config?:string){}
  private open(){
    if(!this.config || Date.now()<this.retry)return;
    if(!this.db){
      mkdirSync(dirname(this.config),{recursive:true});
      // Older standalone nodes can still dispatch with a snapshot-only dashboard.
      const {DatabaseSync}=createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
      this.db=new DatabaseSync(this.config+".usage.sqlite");
      this.db.exec(schema);
      try {
        this.db.exec("ALTER TABLE events ADD COLUMN thinking INTEGER NOT NULL DEFAULT -1");
      } catch {
        /* column already exists */
      }
      this.db.exec(`INSERT OR IGNORE INTO managed_usage
        SELECT t.nodeId,t.agent,min(e.sessionId),t.stop,t.sessionId,t.start FROM turns t
        JOIN events e ON e.at=t.stop AND e.nodeId=t.nodeId AND e.agent=t.agent
        WHERE t.agent='codex' AND e.sessionId GLOB 'kivo-codex-*'
        GROUP BY t.nodeId,t.agent,t.stop HAVING count(*)=1`);
    }
    return this.db;
  }
  close(){
    try{this.db?.close();}catch{}
    this.db=undefined;
    this.last.clear();
  }
  private failed(){
    this.close();
    this.retry=Date.now()+30000;
  }
  remove(nodeId:string){
    try{
      this.last.delete(nodeId);
      const db=this.open();
      db?.prepare("DELETE FROM events WHERE nodeId=?").run(nodeId);
      db?.prepare("DELETE FROM managed_usage WHERE nodeId=?").run(nodeId);
      db?.prepare("DELETE FROM turns WHERE nodeId=?").run(nodeId);
    }catch{this.failed();}
  }
  captureHistory(nodeId:string,items:UsageReading[],adapter:UsageHistoryAdapterType="codex"){
    if(adapter!=="codex"&&adapter!=="antigravity"&&adapter!=="claude-code"&&adapter!=="dsh"&&adapter!=="workbuddy")return false;
    const validSessionId=(sid:unknown):sid is string=>
      typeof sid==="string" &&
      (adapter==="dsh"||adapter==="workbuddy"
        ? /^[A-Za-z0-9][A-Za-z0-9._:-]{3,127}$/.test(sid)
        : /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sid));
    if(!Array.isArray(items)||!items.length||items.length>256||items.some(e=>!validSessionId(e?.sessionId)))return false;
    return !!this.capture(nodeId,items.map(e=>({adapterType:adapter,sessionId:e.sessionId,usage:[e]})),true);
  }
  capture(nodeId:string,sessions:Pick<AgentSessionSnapshot,"adapterType"|"usage"|"sessionId"|"metadata"|"startedAt">[],history=false){
    if(!this.config||!label(nodeId,256)||!Array.isArray(sessions))return;
    if(!this.db&&!sessions.some(s=>Array.isArray(s?.usage)&&s.usage.length))return;
    const now=Date.now(), cutoff=now-30*day;
    try{
      const db=this.open();
      if(!db)return;
      const rows:(number|string|null)[][]=[], turns:(number|string)[][]=[];
      for(const s of sessions.slice(0,256)){
        if(!Array.isArray(s?.usage)||!label(s.adapterType,64)||!label(s.sessionId,256))continue;
        for(const e of s.usage.slice(-256)){
          if(!e||!Number.isSafeInteger(e.at)||e.at<cutoff||e.at>now+300000||
             !count(e.input)||!count(e.cache)||!count(e.output)||!count(e.thinking)||(e.input===undefined&&e.output===undefined))continue;
          rows.push([nodeId,s.adapterType,s.sessionId,e.at,e.input??-1,e.cache??-1,e.output??-1,
            label(e.model,96)?e.model:null,Number.isFinite(e.speed)&&e.speed!>0?e.speed!:null,
            e.thinking??-1]);
          if(!history&&s.adapterType==="antigravity"&&s.metadata?.source==="agy-cli"&&
             Number.isSafeInteger(e.turnStart)&&e.turnStart!<e.at&&e.turnStart!>=e.at-day)
            turns.push([nodeId,s.adapterType,s.sessionId,e.turnStart!,e.at,s.sessionId]);
          const thread=s.metadata?.usageThread, start=Date.parse(s.startedAt??"");
          if(s.metadata?.managedByKivo===true&&label(thread,256)&&start<=e.at&&start>=e.at-day)
            turns.push([nodeId,s.adapterType,thread,start,e.at,s.sessionId]);
        }
      }
      const signature=JSON.stringify([rows,turns]);
      if(!history&&this.last.get(nodeId)===signature&&now<this.sweep)return true;
      db.exec("BEGIN IMMEDIATE");
      const insert=db.prepare(`INSERT INTO events (nodeId,agent,sessionId,at,input,cache,output,model,speed,thinking) VALUES (?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT DO UPDATE SET model=coalesce(excluded.model,events.model),
        speed=coalesce(excluded.speed,events.speed),
        thinking=CASE WHEN excluded.thinking>=0 THEN excluded.thinking ELSE events.thinking END
        WHERE (excluded.model IS NOT NULL AND excluded.model IS NOT events.model)
           OR (excluded.speed IS NOT NULL AND excluded.speed IS NOT events.speed)
           OR (excluded.thinking>=0 AND excluded.thinking IS NOT events.thinking)`);
      const affected=new Set<string>();
      for(const row of rows){
        const {changes}=insert.run(...row);
        if(changes&&row[1]==="antigravity")affected.add(String(row[2]));
      }
      const cover=db.prepare("INSERT OR IGNORE INTO turns VALUES (?,?,?,?,?)");
      const link=db.prepare("INSERT OR REPLACE INTO managed_usage VALUES (?,?,?,?,?,?)");
      for(const [node,agent,thread,start,stop,id] of turns){
        if(agent==="antigravity")affected.add(String(id));
        else cover.run(node,agent,thread,start,stop);
        link.run(node,agent,id,stop,thread,start);
      }
      // CLI result and native transcript can arrive in either order. Never erase
      // the raw rows. Re-evaluate only affected intervals, including late conflicts.
      if(affected.size){
        const reset=db.prepare("DELETE FROM turns WHERE nodeId=? AND agent='antigravity' AND sessionId=?");
        const match=db.prepare(`INSERT OR IGNORE INTO turns
          SELECT m.nodeId,m.agent,m.sessionId,m.start,m.at FROM managed_usage m
          JOIN events result ON result.nodeId=m.nodeId AND result.agent=m.agent
            AND result.sessionId=m.sessionId AND result.at=m.at
          JOIN events detail ON detail.nodeId=m.nodeId AND detail.agent=m.agent
            AND detail.sessionId=m.sessionId AND detail.at>=m.start AND detail.at<m.at
          WHERE m.nodeId=? AND m.agent='antigravity' AND m.sessionId=? AND m.thread=m.sessionId
          GROUP BY m.start,m.at
          HAVING min(detail.input)>=0 AND min(detail.cache)>=0 AND min(detail.output)>=0
            AND total(detail.input)=result.input AND total(detail.cache)=result.cache
            AND total(detail.output)=result.output
            AND NOT EXISTS (SELECT 1 FROM managed_usage other WHERE other.nodeId=m.nodeId
              AND other.sessionId=m.sessionId AND other.agent=m.agent
              AND other.at<>m.at AND other.start<=m.at AND other.at>=m.start)`);
        for(const id of affected){
          reset.run(nodeId,id);
          match.run(nodeId,id);
        }
      }
      if(now>=this.sweep){
        db.prepare("DELETE FROM events WHERE at<?").run(cutoff);
        db.prepare("DELETE FROM managed_usage WHERE at<?").run(cutoff);
        db.prepare("DELETE FROM turns WHERE stop<?").run(cutoff);
      }
      db.exec("COMMIT");
      if(now>=this.sweep)this.sweep=now+3600000;
      if(history)return true;
      if(this.last.size>=32)this.last.clear();
      if(signature.length<1e6)this.last.set(nodeId,signature);
      else this.last.delete(nodeId);
      return true;
    }catch{this.failed();}
  }
  read(since:number){
    try{
      const db=this.open();
      if(!db)return snapshot;
      const from=Math.max(since,Date.now()-30*day);
      // Only infer a model from the same thread when every component of the turn agrees.
      const rows=db.prepare(`SELECT e.nodeId,e.agent,e.sessionId,e.at,nullif(input,-1) input,
        nullif(cache,-1) cache,nullif(output,-1) output,nullif(thinking,-1) thinking,
        coalesce(e.model, (SELECT min(x.model)
          FROM managed_usage m JOIN events x ON x.nodeId=m.nodeId AND x.agent=m.agent
            AND x.sessionId=m.thread AND x.at BETWEEN m.start AND m.at
            AND (m.thread<>m.sessionId OR x.at<m.at)
          WHERE m.nodeId=e.nodeId AND m.agent=e.agent AND m.sessionId=e.sessionId AND m.at=e.at
          HAVING count(*)=count(x.model) AND count(DISTINCT x.model)=1
            AND min(x.input)>=0 AND min(x.cache)>=0 AND min(x.output)>=0
            AND total(x.input)=e.input AND total(x.cache)=e.cache AND total(x.output)=e.output)) model,
        speed, EXISTS(SELECT 1 FROM managed_usage m WHERE m.nodeId=e.nodeId AND m.agent=e.agent
          AND m.sessionId=e.sessionId AND m.at=e.at) linked FROM events e
        WHERE at>=? AND NOT EXISTS (SELECT 1 FROM turns t WHERE t.nodeId=e.nodeId AND
          t.agent=e.agent AND t.sessionId=e.sessionId AND e.at BETWEEN t.start AND t.stop
          AND NOT (e.at=t.stop AND EXISTS(SELECT 1 FROM managed_usage m WHERE m.nodeId=e.nodeId
            AND m.agent=e.agent AND m.sessionId=e.sessionId AND m.at=e.at AND m.thread=e.sessionId)))
        ORDER BY at DESC,nodeId,agent,sessionId,input,cache,output LIMIT ?`).all(from,limit+1);
      const turns=db.prepare(`SELECT t.*,EXISTS(SELECT 1 FROM managed_usage m WHERE m.nodeId=t.nodeId
        AND m.agent=t.agent AND m.sessionId=t.sessionId AND m.at=t.stop AND m.thread=t.sessionId) keepStop
        FROM turns t WHERE stop>=? ORDER BY stop DESC LIMIT ?`).all(from,limit+1);
      return {mode:"sqlite",rows:rows.slice(0,limit),turns:turns.slice(0,limit),truncated:rows.length>limit||turns.length>limit};
    }catch{this.failed();return snapshot;}
  }
}