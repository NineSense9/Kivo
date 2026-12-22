import {createRequire} from "node:module";
import {mkdirSync} from "node:fs";
import {dirname} from "node:path";
import type {DatabaseSync} from "node:sqlite";
import type {AgentSessionSnapshot} from "@kivo/protocol";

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
   PRIMARY KEY(nodeId,agent,sessionId,at,input,cache,output)
 ) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS recent ON events(at);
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
      db?.prepare("DELETE FROM turns WHERE nodeId=?").run(nodeId);
    }catch{this.failed();}
  }
  capture(nodeId:string,sessions:AgentSessionSnapshot[]){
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
             !count(e.input)||!count(e.cache)||!count(e.output)||(e.input===undefined&&e.output===undefined))continue;
          rows.push([nodeId,s.adapterType,s.sessionId,e.at,e.input??-1,e.cache??-1,e.output??-1,
            label(e.model,96)?e.model:null,Number.isFinite(e.speed)&&e.speed!>0?e.speed!:null]);
          const thread=s.metadata?.usageThread, start=Date.parse(s.startedAt??"");
          if(s.metadata?.managedByKivo===true&&label(thread,256)&&thread!==s.sessionId&&start<=e.at&&start>=e.at-day)
            turns.push([nodeId,s.adapterType,thread,start,e.at]);
        }
      }
      const signature=JSON.stringify([rows,turns]);
      if(this.last.get(nodeId)===signature&&now<this.sweep)return;
      db.exec("BEGIN IMMEDIATE");
      const insert=db.prepare(`INSERT INTO events VALUES (?,?,?,?,?,?,?,?,?)
        ON CONFLICT DO UPDATE SET model=coalesce(excluded.model,events.model),
        speed=coalesce(excluded.speed,events.speed)
        WHERE (excluded.model IS NOT NULL AND excluded.model IS NOT events.model)
           OR (excluded.speed IS NOT NULL AND excluded.speed IS NOT events.speed)`);
      for(const row of rows)insert.run(...row);
      const cover=db.prepare("INSERT OR IGNORE INTO turns VALUES (?,?,?,?,?)");
      for(const turn of turns)cover.run(...turn);
      if(now>=this.sweep){
        db.prepare("DELETE FROM events WHERE at<?").run(cutoff);
        db.prepare("DELETE FROM turns WHERE stop<?").run(cutoff);
      }
      db.exec("COMMIT");
      if(now>=this.sweep)this.sweep=now+3600000;
      if(this.last.size>=32)this.last.clear();
      if(signature.length<1e6)this.last.set(nodeId,signature);
      else this.last.delete(nodeId);
    }catch{this.failed();}
  }
  read(since:number){
    try{
      const db=this.open();
      if(!db)return snapshot;
      const from=Math.max(since,Date.now()-30*day);
      const rows=db.prepare(`SELECT nodeId,agent,sessionId,at,nullif(input,-1) input,
        nullif(cache,-1) cache,nullif(output,-1) output,model,speed FROM events e
        WHERE at>=? AND NOT EXISTS (SELECT 1 FROM turns t WHERE t.nodeId=e.nodeId AND
          t.agent=e.agent AND t.sessionId=e.sessionId AND e.at BETWEEN t.start AND t.stop)
        ORDER BY at DESC LIMIT ?`).all(from,limit+1);
      const turns=db.prepare("SELECT * FROM turns WHERE stop>=? ORDER BY stop DESC LIMIT ?").all(from,limit+1);
      return {mode:"sqlite",rows:rows.slice(0,limit),turns:turns.slice(0,limit),truncated:rows.length>limit||turns.length>limit};
    }catch{this.failed();return snapshot;}
  }
}
