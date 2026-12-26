import fs from "node:fs/promises";
import type {UsageEvent,UsageReading} from "@kivo/protocol";

type State={model?:string;total?:string};
const valid=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0;
export function countUsage(state:State,at:number,info:any):UsageEvent|undefined {
  const last=info?.last_token_usage,total=info?.total_token_usage;
  const key=valid(total?.input_tokens)&&valid(total?.output_tokens)?
    [total.input_tokens,total.output_tokens].join("/"):undefined;
  if(!last||!Number.isSafeInteger(at)||(key!==undefined&&key===state.total)||
    (!valid(last.input_tokens)&&!valid(last.output_tokens)))return;
  state.total=key;
  const cache=valid(last.cached_input_tokens)?last.cached_input_tokens:undefined;
  const input=valid(last.input_tokens)&&cache!==undefined&&last.input_tokens>=cache?last.input_tokens-cache:undefined;
  const output=valid(last.output_tokens)?last.output_tokens:undefined;
  const thinking=valid(last.reasoning_output_tokens)?last.reasoning_output_tokens:undefined;
  if(input===undefined&&output===undefined)return;
  return {at,input,cache,output,...(thinking!==undefined?{thinking}:{}),model:state.model};
}

type Cursor=State & {key:string;offset:number;skip:boolean;mtime:number;size:number};
const block=512*1024,keep=30*86400000;
const modelId=/^[\w][\w./()-]{0,95}$/;
function consume(part:Buffer,state:State):UsageEvent|undefined{
  // Skip response bodies and image payloads before JSON parsing.
  const header=part.subarray(0,384).toString();
  if(!/"type"\s*:\s*"(turn_context|event_msg)"/.test(header))return;
  try{
    const line=JSON.parse(part.toString()),p=line?.payload;
    if(line.type==="turn_context")state.model=typeof p?.model==="string"&&modelId.test(p.model)?p.model:undefined;
    if(line.type==="event_msg"){
      if(p?.type==="task_started")state.model=undefined;
      if(p?.type==="token_count")return countUsage(state,Date.parse(line.timestamp),p.info);
    }
  }catch{/* A malformed line cannot block later readings. */}
}

// One reader per authenticated uplink. Never retain raw lines, prompts or paths in a checkpoint.
export function usageReader(index:()=>Promise<Map<string,string>>){
  const cursors=new Map<string,Cursor>();
  let files:string[]=[],next=0,refresh=0;
  return async function read():Promise<UsageReading[]> {
    const rows:UsageReading[]=[],now=Date.now(),cutoff=now-keep;
    const paths=await index();
    if(now>=refresh){
      const recent:{id:string;mtime:number}[]=[];
      const candidates=[...paths].filter(([,file])=>file.endsWith(".jsonl"));
      for(let i=0;i<candidates.length;i+=16){
        await Promise.all(candidates.slice(i,i+16).map(async([id,file])=>{
          try{
            const stat=await fs.lstat(file);
            if(stat.isFile()&&stat.mtimeMs>=cutoff)recent.push({id,mtime:stat.mtimeMs});
          }catch{/* archived or concurrently removed */}
        }));
      }
      const ordered=recent.sort((a,b)=>b.mtime-a.mtime||a.id.localeCompare(b.id)).slice(0,128).map(v=>v.id);
      const resume=ordered.indexOf(files[next]);
      files=ordered;next=Math.max(resume,0);refresh=now+60000;
      for(const id of cursors.keys())if(!files.includes(id))cursors.delete(id);
    }
    // Rotate even when the busiest thread is growing. Four bounded reads per pass.
    let budget=4,visited=0,idle=0;
    while(files.length&&budget>0&&idle<files.length&&visited<20&&rows.length<256){
      const id=files[next],path=paths.get(id);
      next=(next+1)%files.length;visited++;idle++;
      if(!path?.endsWith(".jsonl"))continue;
      let file;
      try{
        const stat=await fs.lstat(path);
        if(!stat.isFile())continue;
        const key=[stat.dev,stat.ino,stat.birthtimeMs].join("/");
        let cursor=cursors.get(id);
        if(!cursor||cursor.key!==key||cursor.size>stat.size||
          (cursor.size===stat.size&&cursor.mtime!==stat.mtimeMs)){
          cursor={key,offset:0,skip:false,mtime:stat.mtimeMs,size:stat.size};
          cursors.set(id,cursor);
        }
        cursor.size=stat.size;cursor.mtime=stat.mtimeMs;
        if(cursor.offset>=stat.size)continue;
        file=await fs.open(path,"r");
        const opened=await file.stat();
        if(opened.ino!==stat.ino||opened.dev!==stat.dev||!opened.isFile())continue;
        const buf=Buffer.allocUnsafe(Math.min(block,stat.size-cursor.offset));
        const {bytesRead}=await file.read(buf,0,buf.length,cursor.offset);
        budget--;
        const data=buf.subarray(0,bytesRead);
        let pos=0;
        while(pos<data.length&&rows.length<256){
          const end=data.indexOf(10,pos);
          if(end<0){
            // Re-read partial UTF-8 records on append. Discard oversized lines through LF.
            if(!pos&&bytesRead===block){
              if(/"turn_context"|"task_started"/.test(data.subarray(0,384).toString()))cursor.model=undefined;
              cursor.skip=true;pos=bytesRead;
            }
            break;
          }
          if(!cursor.skip){
            const e=consume(data.subarray(pos,end),cursor);
            if(e&&e.at>=cutoff&&e.at<=now+300000)rows.push({sessionId:id,...e});
          }
          cursor.skip=false;pos=end+1;
        }
        if(pos)idle=0;
        cursor.offset+=pos;
      }catch{/* Retry on a later pass. */}
      finally{await file?.close().catch(()=>{});}
    }
    return rows;
  };
}
