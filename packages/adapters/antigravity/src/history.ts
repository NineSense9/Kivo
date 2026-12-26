import fs from "node:fs/promises";
import {existsSync} from "node:fs";
import {createRequire} from "node:module";
import path from "node:path";
import type {UsageReading} from "@kivo/protocol";
import {transcriptUsage} from "./transcript.js";

type Cursor={key:string; offset:number; size:number; mtime:number; skip:boolean; waiting?:boolean};
type DbCursor={mtime:number; walMtime:number; walSize:number; lastIdx:number; more:boolean; fastTail?:Set<number>};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const block=512*1024, maxLine=16*1024*1024;

// Parse Protobuf step metadata (step_type=15 PLANNER_RESPONSE) from conversations/<uuid>.db:
// field 1.1 = created_at unix seconds (matches transcript.jsonl RFC3339 whole-second created_at),
// field 9.2 = input_tokens, field 9.5 = cache_read_tokens, field 9.3 = output_tokens, field 9.9 = thinking_tokens.
export function parseDbStepMetadataUsage(buf:Uint8Array):{at:number;input:number;cache:number;output:number;thinking?:number}|undefined{
  let i=0, sec=0;
  let hasUsage=false, input=0, cache=0, output=0, thinking:number|undefined;
  while(i<buf.length){
    let tag=0, shift=0;
    while(i<buf.length){const b=buf[i++];tag|=(b&0x7f)<<shift;if(!(b&0x80))break;shift+=7;}
    const field=tag>>>3, wire=tag&7;
    if(!field)return;
    if(wire===0){
      while(i<buf.length&&(buf[i++]&0x80)!==0){}
    }else if(wire===2){
      let len=0, s=0;
      while(i<buf.length){const b=buf[i++];len|=(b&0x7f)<<s;if(!(b&0x80))break;s+=7;}
      if(len<0||i+len>buf.length)return;
      const sub=buf.subarray(i,i+len);
      i+=len;
      if(field===1){
        let j=0;
        while(j<sub.length){
          let t2=0,sh2=0;
          while(j<sub.length){const b=sub[j++];t2|=(b&0x7f)<<sh2;if(!(b&0x80))break;sh2+=7;}
          const f2=t2>>>3,w2=t2&7;
          if(w2===0){
            let v=0n,s2=0n;
            while(j<sub.length){const b=BigInt(sub[j++]);v|=(b&0x7fn)<<s2;if(!(b&0x80n))break;s2+=7n;}
            if(f2===1)sec=Number(v);
          }else if(w2===2){
            let l2=0,s2=0;
            while(j<sub.length){const b=sub[j++];l2|=(b&0x7f)<<s2;if(!(b&0x80))break;s2+=7;}
            j+=l2;
          }else break;
        }
      }else if(field===9){
        let j=0;
        while(j<sub.length){
          let t2=0,sh2=0;
          while(j<sub.length){const b=sub[j++];t2|=(b&0x7f)<<sh2;if(!(b&0x80))break;sh2+=7;}
          const f2=t2>>>3,w2=t2&7;
          if(w2===0){
            let v=0n,s2=0n;
            while(j<sub.length){const b=BigInt(sub[j++]);v|=(b&0x7fn)<<s2;if(!(b&0x80n))break;s2+=7n;}
            const num=Number(v);
            if(Number.isSafeInteger(num)&&num>=0&&num<=1e12){
              if(f2===2){input=num;hasUsage=true;}
              else if(f2===3){output=num;hasUsage=true;}
              else if(f2===5){cache=num;}
              else if(f2===9){thinking=num;}
            }
          }else if(w2===2){
            let l2=0,s2=0;
            while(j<sub.length){const b=sub[j++];l2|=(b&0x7f)<<s2;if(!(b&0x80))break;s2+=7;}
            j+=l2;
          }else break;
        }
      }
    }else if(wire===5){
      i+=4;
    }else if(wire===1){
      i+=8;
    }else return;
  }
  if(!hasUsage||sec<=1e8)return;
  return {at:sec*1000,input,cache,output,...(thinking!==undefined?{thinking}:{})};
}

async function regularLog(brain:string,id:string){
  let dir=path.join(brain,id);
  for(const part of ["",".system_generated","logs"]){
    dir=path.join(dir,part);
    if(!(await fs.lstat(dir)).isDirectory())return;
  }
  const file=path.join(dir,"transcript.jsonl");
  const st=await fs.lstat(file);
  if(st.isFile())return {file,st};
}

// Each subscriber owns offsets. Restarting replays counts, never the message text.
// A stale Windows mtime is not sufficient reason to exclude a growing transcript.
export function antigravityUsageReader(home:string){
  const brain=path.join(home,"brain"),convDir=path.join(home,"conversations");
  const cursors=new Map<string,Cursor>(),dbCursors=new Map<string,DbCursor>();
  let ids:string[]=[],next=0,dbIds:string[]=[],dbNext=0,refresh=0;
  let sqliteMod:typeof import("node:sqlite")|null|undefined;
  const getSqlite=()=>{
    if(sqliteMod!==undefined)return sqliteMod;
    try{sqliteMod=createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");}
    catch{sqliteMod=null;}
    return sqliteMod;
  };
  return async function read():Promise<UsageReading[]>{
    const now=Date.now(),from=now-30*86400000,rows:UsageReading[]=[];
    if(now>=refresh){
      refresh=now+15000;
      try{
        if((await fs.lstat(brain)).isDirectory()){
          const names=(await fs.readdir(brain,{withFileTypes:true})).filter(e=>e.isDirectory()&&uuid.test(e.name)).map(e=>e.name);
          const found=(await Promise.all(names.map(async id=>{
            let mtimeMs=0;
            try{
              mtimeMs=(await fs.lstat(path.join(brain,id,".system_generated","logs","transcript.jsonl"))).mtimeMs;
            }catch{
              try{mtimeMs=(await fs.lstat(path.join(brain,id))).mtimeMs;}catch{}
            }
            return {id,mtimeMs};
          }))).sort((a,b)=>b.mtimeMs-a.mtimeMs||a.id.localeCompare(b.id)).map(e=>e.id);
          const keep=new Set(found);
          for(const id of cursors.keys())if(!keep.has(id))cursors.delete(id);
          const resume=ids[next];ids=found;next=Math.max(0,ids.indexOf(resume));
        }else{ids=[];}
      }catch{ids=[];}

      try{
        if((await fs.lstat(convDir)).isDirectory()){
          const files=(await fs.readdir(convDir,{withFileTypes:true}))
            .filter(e=>e.isFile()&&e.name.endsWith(".db")&&uuid.test(e.name.slice(0,-3)));
          const foundDb=(await Promise.all(files.map(async e=>{
            const id=e.name.slice(0,-3);
            let mtimeMs=0;
            try{mtimeMs=(await fs.lstat(path.join(convDir,e.name))).mtimeMs;}catch{}
            try{
              const wm=(await fs.lstat(path.join(convDir,e.name+"-wal"))).mtimeMs;
              if(wm>mtimeMs)mtimeMs=wm;
            }catch{}
            return {id,mtimeMs};
          }))).filter(x=>x.mtimeMs>=from).sort((a,b)=>b.mtimeMs-a.mtimeMs||a.id.localeCompare(b.id)).map(x=>x.id);
          const keepDb=new Set(foundDb);
          for(const id of dbCursors.keys())if(!keepDb.has(id))dbCursors.delete(id);
          // Every 15s refresh, force a fast B-tree tail peek (`idx > lastIdx`) on the 2 newest active DBs
          // in case Windows NTFS deferred updating `.db-wal` mtime/size on in-place WAL page writes.
          for(const activeId of foundDb.slice(0,2)){
            const cur=dbCursors.get(activeId);
            if(cur&&!cur.more)cur.more=true;
          }
          const resumeDb=dbIds[dbNext];dbIds=foundDb;dbNext=Math.max(0,dbIds.indexOf(resumeDb));
        }else{dbIds=[];}
      }catch{dbIds=[];}
    }
    let idle=0,bytes=0;
    const trCap=dbIds.length>0?160:256;
    for(let n=0;ids.length>0&&n<24&&idle<ids.length&&bytes<4*block&&rows.length<trCap;n++){
      const id=ids[next];next=(next+1)%ids.length;idle++;
      let handle;
      try{
        const log=await regularLog(brain,id);
        if(!log)continue;
        const {file,st}=log,key=[st.dev,st.ino,st.birthtimeMs].join("/");
        let c=cursors.get(id);
        if(!c||c.key!==key||st.size<c.size||(st.size===c.size&&st.mtimeMs!==c.mtime)){
          c={key,offset:0,size:st.size,mtime:st.mtimeMs,skip:false};cursors.set(id,c);
        }else if(c.size===st.size&&c.mtime===st.mtimeMs&&c.offset<st.size&&c.waiting)continue;
        c.size=st.size;c.mtime=st.mtimeMs;
        c.waiting=false;
        if(c.offset>=st.size)continue;
        handle=await fs.open(file,"r");
        const opened=await handle.stat();
        if(!opened.isFile()||st.ino!==opened.ino||st.dev!==opened.dev)continue;
        let length=block;
        for(;;){
          const buf=Buffer.allocUnsafe(Math.min(length,st.size-c.offset));
          const {bytesRead}=await handle.read(buf,0,buf.length,c.offset);
          bytes+=bytesRead;
          const data=buf.subarray(0,bytesRead);
          // Large planner records may include images. Expand only for a single split row.
          if(bytesRead===length&&!data.includes(10)){
            if(length<maxLine&&!c.skip){length=Math.min(maxLine,length*2);continue;}
            // Keep a pathological no-newline record from pinning this cursor forever.
            // Ordinary large planner records are expanded and parsed up to maxLine.
            c.skip=true;c.offset+=bytesRead;break;
          }
          let pos=0;
          while(pos<bytesRead&&rows.length<trCap){
            const lf=data.indexOf(10,pos),tail=lf<0;
            if(tail&&c.offset+bytesRead<st.size){
              if(!pos&&bytesRead===length){c.skip=true;pos=bytesRead;}
              break;
            }
            const part=data.subarray(pos,tail?bytesRead:lf);
            if(!c.skip&&(tail||part.includes("PLANNER_RESPONSE"))){
              try{
                const event=transcriptUsage(JSON.parse(part.toString("utf8")));
                if(event&&event.at>=from&&event.at<=now+300000)rows.push({...event,sessionId:id});
              }catch{
                // A complete final JSON object may precede its LF. An incomplete
                // object must be read again from its original byte on append.
                if(tail){c.waiting=true;break;}
              }
            }
            c.skip=false;pos=tail?bytesRead:lf+1;
          }
          if(pos){c.offset+=pos;idle=0;}
          break;
        }
      }catch{/* An unavailable file cannot stop other sessions. */}
      finally{await handle?.close().catch(()=>{});}
    }

    // Incrementally reconcile conversations/*.db (+ WAL) in read-only mode to extract thinking_tokens
    // and capture any DB/WAL-only steps not yet flushed to transcript.jsonl.
    const sq=dbIds.length>0&&rows.length<256?getSqlite():null;
    if(sq){
      let dbIdle=0;
      for(let k=0;k<12&&dbIdle<dbIds.length&&rows.length<256;k++){
        const id=dbIds[dbNext];dbNext=(dbNext+1)%dbIds.length;dbIdle++;
        const dbFile=path.join(convDir,`${id}.db`);
        let db:import("node:sqlite").DatabaseSync|undefined;
        try{
          const st=await fs.lstat(dbFile);
          if(!st.isFile()||st.isSymbolicLink())continue;
          let walMtime=0,walSize=0;
          if(existsSync(dbFile+"-wal")){
            try{const wst=await fs.lstat(dbFile+"-wal");walMtime=wst.mtimeMs;walSize=wst.size;}catch{}
          }
          let dc=dbCursors.get(id);
          if(!dc){dc={mtime:0,walMtime:0,walSize:0,lastIdx:-1,more:true};dbCursors.set(id,dc);}
          if(!dc.more&&dc.mtime===st.mtimeMs&&dc.walMtime===walMtime&&dc.walSize===walSize)continue;
          const budget=256-rows.length;
          if(budget<=0)break;
          db=new sq.DatabaseSync(dbFile,{readOnly:true});
          db.exec("PRAGMA busy_timeout=120;");
          const maxRow=db.prepare("SELECT coalesce(max(idx),-1) AS maxIdx FROM steps").get() as {maxIdx:number}|undefined;
          const maxIdx=maxRow?.maxIdx??-1;
          // Cold-start fast-fill: on huge multi-hundred-step active DBs, emit the newest <=24 completed turns on batch #1
          // and remember their idx values so the forward ASC scan skips re-emitting them.
          if(dc.lastIdx===-1&&maxIdx>250&&budget>=32&&!dc.fastTail){
            dc.fastTail=new Set<number>();
            const tailFast=db.prepare(
              "SELECT idx, metadata FROM steps WHERE step_type=15 AND length(metadata)>0 ORDER BY idx DESC LIMIT 24"
            ).all() as Array<{idx:number;metadata:Uint8Array}>;
            for(const tr of tailFast){
              if(rows.length>=256)break;
              const parsed=parseDbStepMetadataUsage(tr.metadata);
              if(parsed){
                dc.fastTail.add(tr.idx);
                if(parsed.at>=from&&parsed.at<=now+300000){
                  rows.push({sessionId:id,...parsed});
                  dbIdle=0;
                }
              }
            }
          }
          const ascBudget=256-rows.length;
          if(ascBudget<=0){dc.more=true;break;}
          const fetchLimit=Math.min(128,ascBudget);
          const stepRows=db.prepare(
            "SELECT idx, status, metadata FROM steps WHERE step_type=15 AND idx>? AND length(metadata)>0 ORDER BY idx ASC LIMIT ?"
          ).all(dc.lastIdx,fetchLimit) as Array<{idx:number;status:number;metadata:Uint8Array}>;
          let pendingTail=false;
          for(let ri=0;ri<stepRows.length;ri++){
            const sr=stepRows[ri];
            const parsed=parseDbStepMetadataUsage(sr.metadata);
            if(!parsed){
              // If this is the live tail step (status=1 RUNNING or highest idx in steps) and usage metadata
              // has not been written yet, do NOT advance lastIdx past it so next poll captures thinking_tokens!
              const hasNewerSteps=ri<stepRows.length-1||maxIdx>sr.idx;
              if(!hasNewerSteps){
                pendingTail=true;
                break;
              }
              dc.lastIdx=sr.idx;
              continue;
            }
            dc.lastIdx=sr.idx;
            if(dc.fastTail?.delete(sr.idx))continue;
            if(parsed.at>=from&&parsed.at<=now+300000){
              rows.push({sessionId:id,...parsed});
              dbIdle=0;
            }
          }
          if(!pendingTail&&stepRows.length<fetchLimit){
            dc.more=false;
            dc.mtime=st.mtimeMs;
            dc.walMtime=walMtime;
            dc.walSize=walSize;
          }else{
            dc.more=true;
            if(stepRows.length>0)dbIdle=0;
          }
        }catch{/* locked or partial WAL; retry on later pass */}
        finally{try{db?.close();}catch{}}
      }
    }
    return rows;
  };
}
