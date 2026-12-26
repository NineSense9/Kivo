import {openPull,sealPull} from "@kivo/protocol";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {createHash,randomUUID} from "node:crypto";
import {execFile} from "node:child_process";

type Uplink={cloudUrl?:string;cloudToken?:string;isPeer?:boolean};
type SavedPeer={peerId?:string;token?:string;urls?:string[]};
type SavedNodeCfg=Uplink & {peers?:SavedPeer[]};
type Root={rootId:string;dir:string;identity:string;binding:string;secret:string};
type Entry={rel:string;stamp:string;bytes:number;modifiedAt:string;fileRef:string};
type Search={rootId:string;expiresAt:number;key:string;rows:Entry[];cursors:Map<string,number>};
type Plan={rootId:string;expiresAt:number;rows:Entry[];hashes:string[]};
type Session=Plan & {nodeId:string;transferId:string;idleUntil:number;sent:number;previous:number};
const windowMs=180_000, lifetime=1_800_000, idle=600_000;
const MESH_BINDING="peers-v1";
const pin=(u:Uplink)=>u.cloudToken&&u.cloudUrl?createHash("sha256").update(JSON.stringify([u.cloudUrl,u.cloudToken])).digest("hex"):"";
function readSavedCfg(file:string):SavedNodeCfg{
  try{return fs.existsSync(file)?JSON.parse(fs.readFileSync(file,"utf8")) as SavedNodeCfg:{}}catch{return {}}
}
function hasMeshPeers(cfg:SavedNodeCfg):boolean{
  return Array.isArray(cfg.peers)&&cfg.peers.some(p=>typeof p?.token==="string"&&p.token.trim().length>0);
}
function matchesBinding(r:Root,up:Uplink,cfg:SavedNodeCfg):boolean{
  const legacy=pin(up);
  if(legacy&&r.binding===legacy)return true;
  if(r.binding===MESH_BINDING&&up.cloudToken&&Array.isArray(cfg.peers)&&cfg.peers.some(p=>p?.token===up.cloudToken))return true;
  return false;
}
const plain=(s:string)=>!!s && !/[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]|[. ]$/.test(s) &&
  !/^(?:\.|~\$|~|#|(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$))|(?:\.(?:tmp|temp|lock|lck|partial|part|crdownload|swp|download)|~)$/i.test(s);
function guard(op:string,root:Pick<Root,"dir"|"identity">,entry?:Entry,offset=0):Promise<string>{
  if(process.platform!=="win32" || process.arch!=="x64")throw Error("UNSUPPORTED_NODE");
  return new Promise((resolve,reject)=>{
    const child=execFile(fileURLToPath(new URL("../ReadGuard.exe",import.meta.url)),[],{
      windowsHide:true,encoding:"utf8",maxBuffer:12*1024*1024,timeout:45000
    },(err,out)=>err?reject(Error(err.code===2?"SEARCH_LIMIT":"FILE_CHANGED")):resolve(out.trimEnd()));
    child.stdin!.on("error",()=>{}).end([op,root.dir,root.identity,entry?.rel,entry?.stamp,offset,""].join("\n"));
  });
}

// Only the native desktop may supply a path. Re-read the grants for every RPC and after each read.
export class FileRoots {
  private file:string;
  constructor(private config:string){this.file=path.join(path.dirname(config),"file-roots.json")}
  private load():Root[]{return fs.existsSync(this.file)?JSON.parse(fs.readFileSync(this.file,"utf8")):[]}
  private save(list:Root[]){
    const tmp=this.file+"."+randomUUID();
    fs.writeFileSync(tmp,JSON.stringify(list),{flag:"wx",mode:0o600,flush:true});
    fs.renameSync(tmp,this.file);
  }
  active(up:Uplink){
    const cfg=readSavedCfg(this.config);
    return this.load().filter(r=>matchesBinding(r,up,cfg));
  }
  list(){return this.load().map(({rootId,dir})=>({rootId,dir}))}
  localKey(){
    const cfg=readSavedCfg(this.config);
    const direct=this.active(cfg)[0]?.secret;
    if(direct)return direct;
    if(hasMeshPeers(cfg))return this.load().find(r=>r.binding===MESH_BINDING)?.secret;
    return undefined;
  }
  async add(input:string,secret:string){
    const dir=path.resolve(input);
    if(!/^[a-z]:\\/i.test(input)||!dir.slice(3)||dir.slice(3).split("\\").some(s=>!plain(s))||
       !/^[\w-]{43}$/.test(secret))throw Error("INVALID_ROOT");
    const cfg=readSavedCfg(this.config);
    const binding=pin(cfg)||(hasMeshPeers(cfg)?MESH_BINDING:"");
    if(!binding)throw Error("PAIR_FIRST");
    const identity=await guard("root",{dir,identity:""});
    const rows=this.load(),rootId=randomUUID();
    if(rows.some(r=>r.binding===binding&&(r.secret!==secret||r.identity===identity)))throw Error("ROOT_CONFLICT");
    if(rows.length>=32)throw Error("ROOT_LIMIT");
    this.save([...rows,{dir,identity,binding,rootId,secret}]);
    return rootId;
  }
  remove(id:string){this.save(this.load().filter(x=>x.rootId!==id))}
}
const info=(e:Entry)=>({fileRef:e.fileRef,name:path.posix.basename(e.rel),relativeDir:path.posix.dirname(e.rel),bytes:e.bytes,modifiedAt:e.modifiedAt});
export class FileSource {
  private seen=new Map<string,number>();
  private challenges=new Map<string,{nodeId:string;until:number}>();
  private sessions=new Map<string,Session>();
  private wall=()=>Date.now();
  operations=0;
  busy=false;
  private issueNext(nodeId:string){
    if(this.challenges.size>=64)return;
    const challenge=randomUUID();
    this.challenges.set(challenge,{nodeId,until:this.now()+60000});
    return {challenge,ts:this.wall(),ttlMs:60000};
  }
  async receive(nodeId:string,packet:unknown,up=this.uplink()){
    const key=this.key(up);
    if(!key)throw Error("CHANNEL");
    const req=await openPull(key,packet), now=this.now();
    for(const [id,t] of this.seen)if(now-t>120000)this.seen.delete(id);
    for(const [id,t] of this.challenges)if(now>=t.until)this.challenges.delete(id);
    if(req.nodeId!==nodeId||typeof req.nonce!=="string"||req.nonce.length!==36||
       this.seen.has(req.nonce)||this.seen.size>=8192)throw Error("CHANNEL");
    this.seen.set(req.nonce,now);
    // An authenticated, nonce-bound time sample grants no file operation. Each
    // challenge is single use, short-lived and volatile even across restarts.
    const reply={kind:"result",nodeId,nonce:req.nonce};
    if(req.kind==="clock"){
      const sample=this.issueNext(nodeId);
      if(!sample)throw Error("CHANNEL");
      return sealPull(key,{...reply,...sample});
    }
    // Only an authenticated non-executed request may ask for a fresh clock.
    const issued=this.challenges.get(req.challenge);
    if(req.kind==="read" && req.chained===true && !issued)
      return sealPull(key,{...reply,error:"STALE_CHALLENGE"});
    this.challenges.delete(req.challenge);
    if(!issued||issued.nodeId!==nodeId||req.kind!=="read"||!Number.isFinite(req.ts)||
       Math.abs(req.ts-this.wall())>60000)throw Error("CHANNEL");
    if(this.busy)return sealPull(key,{...reply,error:"BUSY"});
    this.busy=true;
    try{
      this.operations++;
      const result=await this.handle({...req.args,nodeId},up);
      if(key!==this.key(up))throw Error("ROOT_REVOKED");
      // Old peers never opt in. They must not exhaust the 64-slot challenge pool.
      const nextChallenge=req.wantNext===true ? this.issueNext(nodeId) : undefined;
      return await sealPull(key,{...reply,result,nextChallenge});
    }catch(e){
      const message=(e as Error).message;
      return await sealPull(key,{...reply,error:/^[A-Z_]+$/.test(message)?message:"READ_FAILED"});
    }finally{this.busy=false}
  }
  private searches=new Map<string,Search>();
  private plans=new Map<string,Plan>();
  private roots:FileRoots;
  constructor(config:string,private uplink:()=>Uplink,private now=()=>Math.floor(performance.now())){this.roots=new FileRoots(config)}
  key(up=this.uplink()){return this.roots.active(up)[0]?.secret}
  private root(id:string,up=this.uplink()){
    const r=this.roots.active(up).find(r=>r.rootId===id);
    if(!r)throw Error("ROOT_REVOKED");
    return r;
  }
  async handle(a:{op:string;rootId:string;cursor?:string;query?:string;extensions?:string[];limit?:number;
    nodeId?:string;transferId?:string;sessionId?:string;confirmed?:number;fileRefs?:string[];searchId?:string;planId?:string;index?:number;offset?:number},up=this.uplink()){
    for(const cache of [this.plans,this.searches])for(const [id,row] of cache)if(row.expiresAt<=this.now())cache.delete(id);
    for(const [id,s] of this.sessions)if(this.now()>=Math.min(s.expiresAt,s.idleUntil))this.sessions.delete(id);
    if(a.op==="roots")return {roots:this.roots.active(up).map(r=>({rootId:r.rootId,label:path.basename(r.dir),canDownload:true}))};
    const root=this.root(a.rootId,up),rootId=root.rootId;
    if(a.op==="search"){
      const {query="",extensions=[],limit=50,cursor}=a;
      if(!Number.isInteger(limit)||limit<1||limit>100||typeof query!=="string"||query.length>120||/[\\/:]/.test(query)||
        !Array.isArray(extensions)||extensions.length>12||extensions.some(s=>typeof s!=="string"||!/^\.?[\p{L}\d]{1,16}$/u.test(s)))throw Error("BAD_FILTER");
      const key=JSON.stringify([rootId,query,extensions,limit]);
      let searchId:string, page:Search, from=0;
      if(cursor){
        const found=[...this.searches].find(([,s])=>s.cursors.has(cursor)&&s.key===key);
        if(!found)throw Error("CURSOR_EXPIRED");
        [searchId,page]=found; from=page.cursors.get(cursor)!;
      }else{
        if(this.searches.size>=24)this.searches.delete(this.searches.keys().next().value!);
        const out=await guard("scan",root); this.root(rootId,up);
        const exts=extensions.map(s=>s.toLowerCase().replace(/^\./,""));
        const rows=out.split(/\r?\n/).filter(Boolean).map(line=>{
          const [rel,stamp,size,time]=line.split("\t");
          return {rel,stamp,bytes:Number(size),modifiedAt:time,fileRef:randomUUID()};
        }).filter(e=>e.rel.split("/").every(plain)&&path.posix.basename(e.rel).toLowerCase().includes(query.trim().toLowerCase())&&
          (!exts.length||exts.includes(path.posix.extname(e.rel).slice(1).toLowerCase())))
          .sort((a,b)=>b.modifiedAt.localeCompare(a.modifiedAt)||a.rel.localeCompare(b.rel));
        searchId=randomUUID();page={rootId,key,rows,cursors:new Map(),expiresAt:this.now()+300000};
        this.searches.set(searchId,page);
      }
      const nextCursor=from+limit<page.rows.length?randomUUID():undefined;
      if(nextCursor)page.cursors.set(nextCursor,from+limit);
      return {searchId,ttlMs:page.expiresAt-this.now(),items:page.rows.slice(from,from+limit).map(info),nextCursor};
    }
    if(a.op==="plan"){
      const search=this.searches.get(a.searchId!),ids=a.fileRefs;
      if(!search||search.rootId!==rootId||!Array.isArray(ids)||ids.length<1||ids.length>16||new Set(ids).size!==ids.length)throw Error("SEARCH_EXPIRED");
      const rows=ids.map(id=>{const row=search.rows.find(e=>e.fileRef===id);if(!row)throw Error("INVALID_REF");return row});
      if(new Set(rows.map(e=>info(e).name.toLowerCase())).size!==rows.length)throw Error("NAME_CONFLICT");
      if(rows.reduce((t,e)=>t+e.bytes,0)>1024**3)throw Error("TOO_LARGE");
      const hashes:string[]=[];
      for(const e of rows){hashes.push(await guard("hash",root,e));this.root(rootId,up)}
      const planId=randomUUID(),expiresAt=this.now()+windowMs;
      if(this.plans.size>=64)throw Error("PLAN_LIMIT");
      this.plans.set(planId,{rootId,rows,hashes,expiresAt});
      return {planId,ttlMs:windowMs,files:rows.map((e,i)=>({...info(e),sha256:hashes[i]}))};
    }
    const {transferId,nodeId,sessionId}=a;
    if(a.op==="start"){
      const plan=this.plans.get(a.planId!);
      if(!plan||plan.rootId!==rootId)throw Error("PLAN_EXPIRED");
      if(!nodeId||!transferId||!/^task-[a-f0-9-]{36}$/.test(transferId))throw Error("SESSION_BINDING");
      if(this.sessions.size>=64)throw Error("BUSY");
      this.plans.delete(a.planId!);
      const id=randomUUID(),now=this.now();
      this.sessions.set(id,{...plan,nodeId,transferId,expiresAt:now+lifetime,idleUntil:now+idle,sent:0,previous:-1});
      return {sessionId:id,sessionTtlMs:lifetime,idleTtlMs:idle};
    }
    const session=sessionId&&this.sessions.get(sessionId);
    if(!session)throw Error("SESSION_EXPIRED");
    if(session.rootId!==rootId||session.nodeId!==nodeId||session.transferId!==transferId)throw Error("SESSION_BINDING");
    const remaining=()=>{
      this.root(rootId,up);
      const now=this.now();
      const sessionTtlMs=session.expiresAt-now,idleTtlMs=Math.min(sessionTtlMs,session.idleUntil-now);
      if(idleTtlMs<=0)throw Error("SESSION_EXPIRED");
      return {sessionTtlMs,idleTtlMs};
    };
    if(a.op==="close"){this.sessions.delete(sessionId);return {closed:true}}
    const verify=async(i:number)=>{
      const sha256=await guard("hash",root,session.rows[i]);
      if(sha256!==session.hashes[i])throw Error("FILE_CHANGED");
      return sha256;
    };
    try{
      if(a.op==="probe"||a.op==="resume"){
        if(a.op==="resume"&&(!Number.isSafeInteger(a.confirmed)||a.confirmed! < 0||
           (a.confirmed!==session.sent&&a.confirmed!==session.previous)))
          throw Error("BAD_OFFSET");
        // Polling a paused transfer never renews it. Check identity under the
        // native parent locks, and all full digests again before resuming.
        for(const [i,row] of session.rows.entries()){
          if(a.op==="resume")await verify(i);
          else await guard("stat",root,row);
          remaining();
        }
        return remaining();
      }
      const i=a.index!,offset=a.offset!,row=session.rows[i];
      if(!Number.isInteger(i)||!row)throw Error("BAD_OFFSET");
      if(a.op==="seal"||a.op==="check")return {sha256:await verify(i),...remaining()};
      if(a.op!=="chunk"||!Number.isSafeInteger(offset)||offset<0||offset>=row.bytes)throw Error("BAD_OFFSET");
      const pos=session.rows.slice(0,i).reduce((s,e)=>s+e.bytes,offset);
      // A single in-flight chunk may be read again if its response was lost.
      if(pos!==session.sent&&pos!==session.previous)throw Error("BAD_OFFSET");
      const data=await guard("chunk",root,row,offset);
      remaining();
      if(pos===session.sent){
        session.previous=pos;
        session.sent+=Math.min(1048576,row.bytes-offset);
        session.idleUntil=this.now()+idle;
      }
      return {offset,index:i,data,...remaining()};
    }catch(e){
      if((e as Error).message!=="BAD_OFFSET")this.sessions.delete(sessionId);
      throw e;
    }
  }
}
