import fs from "node:fs";
import path from "node:path";
import {createHash,randomUUID} from "node:crypto";
import {openPull,sealPull} from "@kivo/protocol";
import {setTimeout as wait} from "node:timers/promises";

type FileMeta={fileRef:string;relativeDir:string;name:string;bytes:number;sha256:string;modifiedAt:string};
type Target={nodeId:string;rootId:string;binding:string};
type Plan=Target & {planId:string;expiresAt:number;ttlMs:number;files:FileMeta[];approvalId?:string};
type Metrics={clockCount:number;clockMs:number;chunkCount:number;chunkMs:number;verifyMs:number;
  proofs:Array<{source:string;received:string}>};
type Chain={next?:{challenge:string;ts:number;until:number};metrics:Metrics};
type Transfer=Omit<Plan,"binding"> & {transferId:string;state:string;requestId:string;bytesTotal:number;bytesConfirmed:number;
  metrics?:Metrics;sessionUntil?:number;idleUntil?:number;createdAt:number;updatedAt:number;firstByteAt?:number;code?:string;receipt?:{files:FileMeta[];at:number}};
type Ledger={keys:Record<string,{binding:string;secret:string}>;rows:Transfer[]};
const fail=(s:string):never=>{throw Error(s)};
const active=(r:Transfer)=>["transferring","verifying","paused","cancelling"].includes(r.state);
function only(a:Record<string,unknown>,fields:string){
  if(!a||Array.isArray(a)||typeof a!=="object"||Object.keys(a).some(k=>!fields.split(" ").includes(k)))fail("BAD_REQUEST");
}
function validate(files:FileMeta[]){
  const names=new Set();
  if(!Array.isArray(files)||!files.length||files.length>16)fail("BAD_PLAN");
  for(const f of files){
    if(typeof f.name!=="string"||f.name.length>240||!f.name||names.has(f.name.toLowerCase())||
      /[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]|[. ]$/.test(f.name)||/^(?:\.|(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$))/i.test(f.name)||
      !Number.isSafeInteger(f.bytes)||f.bytes<0||!/^[0-9a-f]{64}$/.test(f.sha256))fail("BAD_PLAN");
    names.add(f.name.toLowerCase());
  }
  if(files.reduce((s,f)=>s+f.bytes,0)>1024**3)fail("TOO_LARGE");
}
export class Pulls {
  private ledger:Ledger={keys:{},rows:[]};
  private file?:string;
  private searches=new Map<string,Target & {expiresAt:number}>();
  private plans=new Map<string,Plan>();
  private jobs=new Map<Transfer,Promise<void>>();
  private broken=false;
  private resumeChecks=new Set<Transfer>();
  private view(row:Transfer){
    const {approvalId,sessionUntil,idleUntil,...data}=row;
    const now=Date.now();
    return {...data,sessionTtlMs:sessionUntil&&Math.max(0,sessionUntil-now),idleTtlMs:idleUntil&&Math.max(0,idleUntil-now)};
  }
  get busy(){return !!this.jobs.size}
  constructor(config:string|undefined,private dir:string,private binding:(node:string)=>string|undefined,
    private send:(node:string,packet:string)=>Promise<unknown>){
    if(!config)return;
    this.file=path.join(path.dirname(config),"pulls-v1.json");
    if(fs.existsSync(this.file)){
      try{
        this.ledger=JSON.parse(fs.readFileSync(this.file,"utf8"));
        for(const row of this.ledger.rows)if(active(row)){
          if(!/^task-[a-f0-9-]{36}$/.test(row.transferId))throw Error();
          row.state="unverified";row.code="INTERRUPTED";
          this.cleanup(row);
        }
      }catch{this.broken=true}
    }
  }
  private write(){
    if(!this.file||this.broken)throw Error("STORAGE");
    const tmp=this.file+"."+randomUUID();
    try{
      fs.mkdirSync(path.dirname(this.file),{recursive:true});
      fs.writeFileSync(tmp,JSON.stringify(this.ledger),{mode:0o600,flag:"wx",flush:true});
      fs.renameSync(tmp,this.file);
    }catch{this.broken=true;throw Error("STORAGE")}
  }
  private async rpc(target:Target,args:{op:string;[key:string]:unknown},secret?:string,chain?:Chain,closing=false){
    const {nodeId,rootId,binding}=target;
    const link=this.ledger.keys["node:"+nodeId];
    const key=secret||(link?.binding===binding&&link.secret);
    if(!key)throw Error("NEED_LINK");
    if(!binding||this.binding(nodeId)!==binding)throw Error("OFFLINE");
    const request=async(payload:object)=>{
      const nonce=randomUUID();
      const packet=await sealPull(key,{nodeId,nonce,...payload});
      const out=await this.send(nodeId,packet);
      if(this.binding(nodeId)!==binding)throw Error("OFFLINE");
      const reply=await openPull(key,out).catch(()=>fail("CHANNEL"));
      if(reply.kind!=="result"||reply.nonce!==nonce||reply.nodeId!==nodeId)throw Error("CHANNEL");
      if(reply.error)fail(reply.error);
      return reply;
    };
    // Never share credentials across batches, user actions, retries or nodes.
    const next=chain?.next;
    if(chain)chain.next=undefined;
    const metrics=closing ? undefined : chain?.metrics;
    const fresh=async()=>{
      const start=performance.now();
      if(metrics)metrics.clockCount++;
      try{
        const stamp=await request({kind:"clock"});
        if(!stamp.challenge||!Number.isFinite(stamp.ts))fail("CHANNEL");
        return stamp;
      }finally{if(metrics)metrics.clockMs+=performance.now()-start}
    };
    const read=async(sample:{ts:number;challenge:string},chained:boolean)=>{
      const start=performance.now();
      const wantNext=!!chain&&!closing;
      const chunk=metrics && args.op==="chunk"?metrics:undefined;
      if(chunk)chunk.chunkCount++;
      try{
        const reply=await request({kind:"read",ts:sample.ts,challenge:sample.challenge,
          wantNext,chained,args:{...args,rootId}});
        const n=reply.nextChallenge;
        if(chain&&wantNext&&typeof n?.challenge==="string"&&n.challenge.length===36&&
          Number.isFinite(n.ts)&&n.ttlMs===60000)
          chain.next={challenge:n.challenge,ts:n.ts,until:start+59000};
        return reply.result;
      }finally{if(chunk)chunk.chunkMs+=performance.now()-start}
    };
    if(next&&performance.now()<next.until){
      try{return await read(next,true)}
      catch(e){if((e as Error).message!=="STALE_CHALLENGE")throw e}
    }
    return read(await fresh(),false);
  }
  async route(method:string,url:string,a:Record<string,any>){
    if(!this.file||this.broken)throw Error("STORAGE");
    for(const cache of [this.plans,this.searches])for(const [id,row] of cache)if(row.expiresAt<=Date.now())cache.delete(id);
    const [head,id,action,extra]=url.split("/");
    if(extra!==undefined)fail("BAD_REQUEST");
    if(head==="nodes"&&id){
      const nodeId=decodeURIComponent(id);
      const t={nodeId,rootId:"",binding:this.binding(nodeId)||""};
      if(!t.binding)fail("OFFLINE");
      if(method==="POST"&&action==="file-link"){
        only(a,"secret");
        if(typeof a.secret!=="string"||!/^[\w-]{43}$/.test(a.secret))fail("BAD_REQUEST");
        const roots=await this.rpc(t,{op:"roots"},a.secret);
        this.ledger.keys["node:"+nodeId]={binding:t.binding,secret:a.secret};this.write();
        return roots;
      }
      if(method==="GET"&&action==="file-roots")return this.rpc(t,{op:"roots"});
    }
    if(method==="POST"&&url==="file-searches"){
      only(a,"nodeId rootId limit query extensions cursor");
      const {nodeId,rootId}=a;
      const t={nodeId,rootId,binding:this.binding(nodeId)||""};
      const page=await this.rpc(t,{...a,op:"search"});
      if(this.searches.size>=128)this.searches.delete(this.searches.keys().next().value!);
      this.searches.set(page.searchId,{...t,expiresAt:Date.now()+page.ttlMs});
      return page;
    }
    if(method==="POST"&&url==="transfer-plans"){
      only(a,"searchId fileRef fileRefs channel recipientDeviceId");
      const {searchId,fileRef,fileRefs,channel,recipientDeviceId}=a;
      if(channel!=="kivo"||recipientDeviceId!=="desktop"||(fileRef&&fileRefs))fail("BAD_REQUEST");
      const target=this.searches.get(searchId)??fail("SEARCH_EXPIRED");
      const {planId,ttlMs,files}=await this.rpc(target,{op:"plan",searchId,fileRefs:fileRefs||[fileRef]});
      validate(files);
      if(!Number.isFinite(ttlMs)||ttlMs<=0||ttlMs>180000)fail("PLAN_EXPIRED");
      const expiresAt=Date.now()+ttlMs;
      const {nodeId,rootId}=target;
      this.plans.set(planId,{...target,planId,expiresAt,ttlMs,files});
      return {nodeId,rootId,files,planId,expiresAt,ttlMs,channel,recipientDeviceId,state:"awaiting_approval"};
    }
    if(method==="POST"&&head==="transfer-plans"&&action==="approve"){
      only(a,"confirm");
      const plan=this.plans.get(id)??fail("PLAN_EXPIRED");
      if(a.confirm!==true||this.binding(plan.nodeId)!==plan.binding)fail("APPROVAL_REQUIRED");
      return {approvalId:plan.approvalId??=randomUUID()};
    }
    const rows=this.ledger.rows;
    if(method==="GET"&&url==="transfers")return {items:rows.slice(-50).reverse().map(r=>this.view(r))};
    if(method==="POST"&&url==="transfers"){
      only(a,"requestId planId approvalId");
      const {planId,approvalId,requestId}=a;
      if(typeof requestId!=="string"||!/^[\w-]{8,96}$/.test(requestId))fail("BAD_REQUEST");
      const previous=rows.find(r=>r.requestId===requestId||r.planId===planId);
      if(previous){
        if(previous.requestId!==requestId||planId!==previous.planId||approvalId!==previous.approvalId)fail("CONFLICT");
        return this.view(previous);
      }
      const p=this.plans.get(planId)??fail("PLAN_EXPIRED");
      if(!approvalId||approvalId!==p.approvalId||p.binding!==this.binding(p.nodeId))fail("APPROVAL_REQUIRED");
      if(this.busy)fail("BUSY");
      const {binding,...info}=p;
      const row:Transfer={...info,requestId,transferId:"task-"+randomUUID(),state:"transferring",createdAt:Date.now(),
        updatedAt:Date.now(),bytesConfirmed:0,bytesTotal:p.files.reduce((s,f)=>s+f.bytes,0)};
      // No await before durable consumption. Replays resolve here even after a restart.
      rows.push(row);this.write();this.plans.delete(planId);
      this.jobs.set(row,this.receive(row,p).finally(()=>this.jobs.delete(row)));
      return this.view(row);
    }
    if(head==="transfers"&&id){
      const row=rows.find(r=>r.transferId===id)??fail("NOT_FOUND");
      if(method==="GET"&&!action)return this.view(row);
      only(a,action==="resume"?"requestId offset":"requestId");
      if(method!=="POST"||a.requestId!==row.requestId)fail("CONFLICT");
      if(action==="cancel"&&active(row))row.state="cancelling";
      else if(action==="pause"&&row.state==="transferring")row.state="paused";
      else if(action==="resume"&&row.state==="paused"&&a.offset===row.bytesConfirmed){
        if(!this.binding(row.nodeId))fail("OFFLINE");
        this.resumeChecks.add(row);row.code=undefined;row.state="transferring";
      }
      else fail("CONFLICT");
      row.updatedAt=Date.now();
      return this.view(row);
    }
    return fail("BAD_REQUEST");
  }
  async stop(){for(const row of this.jobs.keys())row.state="cancelling";await Promise.all(this.jobs.values())}
  diagnostics(from:number,until:number){
    if(this.broken)fail("STORAGE");
    const num=(v:unknown)=>typeof v==="number"&&Number.isFinite(v)&&v>=0?v:null;
    const digest=(v:unknown)=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v)?v:null;
    const codes=["SESSION_EXPIRED","PLAN_EXPIRED","CHANNEL","ROOT_REVOKED","HASH_MISMATCH","FILE_CHANGED",
      "OFFLINE","CANCELLED","INTERRUPTED","RECEIPT_MISSING","CLEANUP_FAILED","BAD_CHUNK","IO_ERROR","NO_REPLY"];
    return this.ledger.rows.filter(r=>typeof r.createdAt==="number" && r.createdAt>=from && r.createdAt<=until).map(r=>{
      const m=r.metrics;
      let partial:boolean|null=null;
      if(typeof r.transferId==="string"&&/^task-[a-f0-9-]{36}$/.test(r.transferId)){
        try{partial=!!fs.lstatSync(this.stage(r),{throwIfNoEntry:false})}catch{/* unavailable */}
      }
      const at=num(r.receipt?.at),first=num(r.firstByteAt);
      return {batch:createHash("sha256").update(r.transferId).digest("hex").slice(0,16),
        state:["received","unverified","failed","cancelled","transferring","verifying","paused","cancelling"].includes(r.state)?r.state:"unknown",
        code:r.code&&codes.includes(r.code)?r.code:null,createdMs:r.createdAt,firstBlockMs:first,receiptMs:at,
        firstMs:first===null?null:first-r.createdAt,totalMs:at===null?null:at-r.createdAt,
        endMs:num(r.updatedAt),confirmed:num(r.bytesConfirmed),bytes:num(r.bytesTotal),partial,
        clockCount:num(m?.clockCount),clockMs:num(m?.clockMs),chunkCount:num(m?.chunkCount),
        chunkMs:num(m?.chunkMs),verifyMs:num(m?.verifyMs),
        files:r.files.map((f,i)=>({bytes:num(f.bytes),plan:digest(f.sha256),source:digest(m?.proofs?.[i]?.source),
          received:digest(m?.proofs?.[i]?.received)}))};
    });
  }
  private stage(row:Transfer){return path.join(this.dir,"."+row.transferId+".partial")}
  private cleanup(row:Transfer){
    const folder=this.stage(row);
    if(!fs.existsSync(folder))return;
    if(fs.lstatSync(folder).isSymbolicLink()||path.relative(folder,fs.realpathSync(folder)))throw Error("UNSAFE_FOLDER");
    validate(row.files);
    for(const f of row.files)fs.rmSync(path.join(folder,f.name),{force:true});
    fs.rmdirSync(folder);
  }
  private acknowledge(row:Transfer){
    row.receipt={at:Date.now(),files:row.files};row.state="received";this.write();
  }
  private async receive(row:Transfer,p:Plan){
    const metrics:Metrics={clockCount:0,clockMs:0,chunkCount:0,chunkMs:0,verifyMs:0,proofs:[]};
    row.metrics=metrics;
    const chain:Chain={metrics};
    let published=false,staged=false;
    const dir=this.stage(row), final=path.join(this.dir,row.transferId);
    const guardStamp=(f:string)=>{
      const s=fs.lstatSync(f,{bigint:true});
      if(!s.isFile()||s.nlink!==1n||path.relative(f,fs.realpathSync(f)))fail("HASH_MISMATCH");
      return [s.dev,s.ino,s.ctimeNs,s.mtimeNs,s.size].join(":");
    };
    const stamps=new Map<string,string>();
    const offline=()=>{if(row.state==="cancelling")fail("CANCELLED");row.state="paused";row.code="OFFLINE";row.updatedAt=Date.now()};
    let sessionId:string|undefined;
    let nextProbe=0;
    const exchange=async(op:string,args:object={})=>{
      const started=Date.now();
      const begin=performance.now();
      const value=await this.rpc(p,{op,sessionId,transferId:row.transferId,...args},undefined,chain);
      if(op==="check"||op==="seal")metrics.verifyMs+=performance.now()-begin;
      if(op==="start")sessionId=value.sessionId;
      if(!sessionId||!Number.isFinite(value.sessionTtlMs)||!Number.isFinite(value.idleTtlMs))fail("SESSION_EXPIRED");
      row.sessionUntil=started+value.sessionTtlMs;
      row.idleUntil=started+value.idleTtlMs;
      return value;
    };
    let current:{fd:number;filename:string;length:number;hash:ReturnType<typeof createHash>}|undefined;
    const checkLocal=()=>{
      for(const [name,stamp] of stamps)if(guardStamp(name)!==stamp)fail("HASH_MISMATCH");
      if(!current)return;
      const {fd,filename,length,hash}=current,stat=fs.fstatSync(fd,{bigint:true});
      if(stat.size!==BigInt(length)||guardStamp(filename)!==[stat.dev,stat.ino,stat.ctimeNs,stat.mtimeNs,stat.size].join(":"))fail("HASH_MISMATCH");
      const digest=createHash("sha256"),buf=Buffer.alloc(1048576);
      for(let pos=0;pos<length;){
        const got=fs.readSync(fd,buf,0,Math.min(buf.length,length-pos),pos);
        if(!got)fail("HASH_MISMATCH");
        digest.update(buf.subarray(0,got));pos+=got;
      }
      if(digest.digest("hex")!==hash.copy().digest("hex"))fail("HASH_MISMATCH");
    };
    const transient=(e:unknown)=>["OFFLINE","NO_REPLY"].includes((e as Error).message);
    const gate=async()=>{
      for(;;){
        if(row.state==="cancelling")fail("CANCELLED");
        const binding=this.binding(p.nodeId);
        if(binding&&binding!==p.binding)fail("CHANNEL");
        if(row.state==="transferring"&&!binding)offline();
        if(row.state==="paused"){
          const disconnectedLimit=Math.min(row.idleUntil??Infinity,row.sessionUntil??Infinity);
          if(!binding&&Date.now()>=disconnectedLimit)fail("OFFLINE");
          if(binding&&sessionId&&Date.now()>=nextProbe){
            try{await exchange("probe")}
            catch(e){if(!transient(e)||Date.now()>=disconnectedLimit)throw e}
            nextProbe=Date.now()+1500;
          }
          await wait(80);continue;
        }
        if(!binding)fail("OFFLINE");
        if(this.resumeChecks.delete(row)&&sessionId){
          checkLocal();
          try{await exchange("resume",{confirmed:row.bytesConfirmed})}
          catch(e){if(!transient(e))throw e;offline()}
          continue;
        }
        return;
      }
    };
    try{
      await exchange("start",{planId:p.planId});
      await gate();
      fs.mkdirSync(this.dir,{recursive:true});
      if(path.relative(this.dir,fs.realpathSync(this.dir))||fs.existsSync(final))fail("UNSAFE_FOLDER");
      fs.mkdirSync(dir,{mode:0o700});staged=true;
      for(const [index,file] of p.files.entries()){
        const rpc=async(op:string,offset=0)=>{
          for(;;){
            await gate();
            try{
              const value=await exchange(op,{index,offset});
              if(op==="chunk"&&(row.state==="paused"||this.resumeChecks.has(row)))continue;
              return value;
            }
            catch(e){
              if(!["OFFLINE","NO_REPLY"].includes((e as Error).message)||row.state==="cancelling")throw e;
              // Retry only after an explicit resume at the durable offset.
              offline();
            }
          }
        };
        await gate();await rpc("check");await gate();
        const filename=path.join(dir,file.name);
        const fd=fs.openSync(filename,"wx+",0o600);
        current={fd,filename,length:0,hash:createHash("sha256")};
        try{
          for(let pos=0;pos<file.bytes;){
            await gate();
            const packet=await rpc("chunk",pos);
            await gate();
            const b=Buffer.from(packet.data,"base64");
            if(packet.offset!==pos||packet.index!==index||b.length!==Math.min(1048576,file.bytes-pos))fail("BAD_CHUNK");
            row.firstByteAt??=Date.now();
            if(fs.writeSync(fd,b,0,b.length,pos)!==b.length)fail("SHORT_WRITE");
            fs.fsyncSync(fd);current.hash.update(b);current.length+=b.length;
            pos+=b.length;row.bytesConfirmed+=b.length;row.updatedAt=Date.now();
          }
          await gate();
          const proof=await rpc("seal");
          await gate();
          const verifying=performance.now();
          const hash=createHash("sha256"),buf=Buffer.alloc(1048576);
          for(let offset=0;offset<file.bytes;){
            const got=fs.readSync(fd,buf,0,buf.length,offset);
            if(!got)fail("SHORT_READ");
            hash.update(buf.subarray(0,got));offset+=got;
            await wait(0);await gate();
          }
          const received=hash.digest("hex");
          metrics.verifyMs+=performance.now()-verifying;
          metrics.proofs.push({source:proof.sha256,received});
          if(fs.fstatSync(fd).size!==file.bytes||proof.sha256!==file.sha256||received!==file.sha256)fail("HASH_MISMATCH");
        }finally{current=undefined;fs.closeSync(fd)}
        stamps.set(filename,guardStamp(filename));
      }
      row.state="verifying";
      for(let index=0;index<p.files.length;index++){
        await exchange("seal",{index});await gate();
      }
      if(fs.readdirSync(dir).length!==stamps.size)fail("HASH_MISMATCH");
      for(const [name,stamp] of stamps)if(stamp!==guardStamp(name))fail("HASH_MISMATCH");
      if(fs.existsSync(final))fail("NAME_CONFLICT");
      fs.renameSync(dir,final);published=true;row.updatedAt=Date.now();
      this.acknowledge(row);
    }catch(err){
      row.receipt=undefined;
      const message=(err as Error).message;
      row.code=published?"RECEIPT_MISSING":row.state==="cancelling"?"CANCELLED":/^[A-Z_]+$/.test(message)?message:"IO_ERROR";
      row.state=published?"unverified":row.code==="CANCELLED"?"cancelled":"failed";
      if(staged&&!published)try{this.cleanup(row)}catch{row.state="failed";row.code="CLEANUP_FAILED"}
      row.updatedAt=Date.now();try{this.write()}catch{this.broken=true}
    }finally{
      this.resumeChecks.delete(row);
      if(sessionId)await this.rpc(p,{op:"close",sessionId,transferId:row.transferId},undefined,chain,true).catch(()=>{});
    }
  }
}
