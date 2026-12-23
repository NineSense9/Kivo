import {openPull,sealPull} from "@kivo/protocol";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {createHash,randomUUID} from "node:crypto";
import {execFile} from "node:child_process";

type Uplink={cloudUrl?:string;cloudToken?:string};
type Root={rootId:string;dir:string;identity:string;binding:string;secret:string};
type Entry={rel:string;stamp:string;bytes:number;modifiedAt:string;fileRef:string};
type Search={rootId:string;expiresAt:number;key:string;rows:Entry[];cursors:Map<string,number>};
type Plan={rootId:string;expiresAt:number;rows:Entry[];hashes:string[]};
const pin=(u:Uplink)=>u.cloudToken&&u.cloudUrl?createHash("sha256").update(JSON.stringify([u.cloudUrl,u.cloudToken])).digest("hex"):"";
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
  active(up:Uplink){return this.load().filter(r=>r.binding===pin(up))}
  list(){return this.load().map(({rootId,dir})=>({rootId,dir}))}
  localKey(){return this.active(JSON.parse(fs.readFileSync(this.config,"utf8")))[0]?.secret}
  async add(input:string,secret:string){
    const dir=path.resolve(input);
    if(!/^[a-z]:\\/i.test(input)||!dir.slice(3)||dir.slice(3).split("\\").some(s=>!plain(s))||
       !/^[\w-]{43}$/.test(secret))throw Error("INVALID_ROOT");
    const binding=pin(JSON.parse(fs.readFileSync(this.config,"utf8")));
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
  operations=0;
  busy=false;
  async receive(nodeId:string,packet:unknown){
    const key=this.key();
    if(!key||this.busy)throw Error("CHANNEL");
    this.busy=true;
    try{
      const req=await openPull(key,packet);
      for(const [id,t] of this.seen)if(Date.now()-t>120000)this.seen.delete(id);
      if(req.nodeId!==nodeId||req.kind!=="read"||!Number.isFinite(req.ts)||Math.abs(req.ts-Date.now())>60000||
        this.seen.has(req.nonce)||this.seen.size>=4096)throw Error("CHANNEL");
      this.seen.set(req.nonce,Date.now());
      this.operations++;
      const reply={kind:"result",nodeId,nonce:req.nonce};
      try{
        const result=await this.handle(req.args);
        if(key!==this.key())throw Error("ROOT_REVOKED");
        return await sealPull(key,{...reply,result});
      }catch(e){
        const message=(e as Error).message;
        return await sealPull(key,{...reply,error:/^[A-Z_]+$/.test(message)?message:"READ_FAILED"});
      }
    }finally{this.busy=false}
  }
  private searches=new Map<string,Search>();
  private plans=new Map<string,Plan>();
  private roots:FileRoots;
  constructor(config:string,private uplink:()=>Uplink){this.roots=new FileRoots(config)}
  key(){return this.roots.active(this.uplink())[0]?.secret}
  private root(id:string){
    const r=this.roots.active(this.uplink()).find(r=>r.rootId===id);
    if(!r)throw Error("ROOT_REVOKED");
    return r;
  }
  async handle(a:{op:string;rootId:string;cursor?:string;query?:string;extensions?:string[];limit?:number;
    fileRefs?:string[];searchId?:string;planId?:string;index?:number;offset?:number}){
    for(const cache of [this.plans,this.searches])for(const [id,row] of cache)if(row.expiresAt<=Date.now())cache.delete(id);
    if(a.op==="roots")return {roots:this.roots.active(this.uplink()).map(r=>({rootId:r.rootId,label:path.basename(r.dir),canDownload:true}))};
    const root=this.root(a.rootId),rootId=root.rootId;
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
        const out=await guard("scan",root); this.root(rootId);
        const exts=extensions.map(s=>s.toLowerCase().replace(/^\./,""));
        const rows=out.split(/\r?\n/).filter(Boolean).map(line=>{
          const [rel,stamp,size,time]=line.split("\t");
          return {rel,stamp,bytes:Number(size),modifiedAt:time,fileRef:randomUUID()};
        }).filter(e=>e.rel.split("/").every(plain)&&path.posix.basename(e.rel).toLowerCase().includes(query.trim().toLowerCase())&&
          (!exts.length||exts.includes(path.posix.extname(e.rel).slice(1).toLowerCase())))
          .sort((a,b)=>b.modifiedAt.localeCompare(a.modifiedAt)||a.rel.localeCompare(b.rel));
        searchId=randomUUID();page={rootId,key,rows,cursors:new Map(),expiresAt:Date.now()+300000};
        this.searches.set(searchId,page);
      }
      const nextCursor=from+limit<page.rows.length?randomUUID():undefined;
      if(nextCursor)page.cursors.set(nextCursor,from+limit);
      return {searchId,expiresAt:page.expiresAt,items:page.rows.slice(from,from+limit).map(info),nextCursor};
    }
    if(a.op==="plan"){
      const search=this.searches.get(a.searchId!),ids=a.fileRefs;
      if(!search||search.rootId!==rootId||!Array.isArray(ids)||ids.length<1||ids.length>16||new Set(ids).size!==ids.length)throw Error("SEARCH_EXPIRED");
      const rows=ids.map(id=>{const row=search.rows.find(e=>e.fileRef===id);if(!row)throw Error("INVALID_REF");return row});
      if(new Set(rows.map(e=>info(e).name.toLowerCase())).size!==rows.length)throw Error("NAME_CONFLICT");
      if(rows.reduce((t,e)=>t+e.bytes,0)>1024**3)throw Error("TOO_LARGE");
      const hashes:string[]=[];
      for(const e of rows){hashes.push(await guard("hash",root,e));this.root(rootId)}
      const planId=randomUUID(),expiresAt=Date.now()+180000;
      if(this.plans.size>=64)throw Error("PLAN_LIMIT");
      this.plans.set(planId,{rootId,rows,hashes,expiresAt});
      return {planId,expiresAt,files:rows.map((e,i)=>({...info(e),sha256:hashes[i]}))};
    }
    const plan=this.plans.get(a.planId!),i=a.index!,offset=a.offset!;
    if(!plan||plan.rootId!==rootId||!Number.isInteger(i)||!plan.rows[i])throw Error("PLAN_EXPIRED");
    const row=plan.rows[i];
    try{
      if(a.op==="seal"||a.op==="check"){
        const sha256=await guard("hash",root,row);
        this.root(rootId);
        if(sha256!==plan.hashes[i])throw Error("FILE_CHANGED");
        return {sha256};
      }
      if(a.op!=="chunk"||!Number.isSafeInteger(offset)||offset<0||offset>=row.bytes)throw Error("BAD_OFFSET");
      const data=await guard("chunk",root,row,offset);
      this.root(rootId);
      return {offset,index:i,data};
    }catch(e){this.plans.delete(a.planId!);throw e}
  }
}
