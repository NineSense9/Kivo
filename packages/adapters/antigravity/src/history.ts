import fs from "node:fs/promises";
import path from "node:path";
import type {UsageReading} from "@kivo/protocol";
import {transcriptUsage} from "./transcript.js";

type Cursor={key:string; offset:number; size:number; mtime:number; skip:boolean; waiting?:boolean};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const block=512*1024, maxLine=16*1024*1024;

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
  const brain=path.join(home,"brain"),cursors=new Map<string,Cursor>();
  let ids:string[]=[],next=0,refresh=0;
  return async function read():Promise<UsageReading[]>{
    const now=Date.now(),from=now-30*86400000,rows:UsageReading[]=[];
    if(now>=refresh){
      refresh=now+15000;
      try{
        if(!(await fs.lstat(brain)).isDirectory()){ids=[];return [];}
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
      }catch{ids=[];return [];}
    }
    let idle=0,bytes=0;
    for(let n=0;n<24&&idle<ids.length&&bytes<4*block&&rows.length<256;n++){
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
          while(pos<bytesRead&&rows.length<256){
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
    return rows;
  };
}
