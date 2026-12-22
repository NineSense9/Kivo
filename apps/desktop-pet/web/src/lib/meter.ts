import type { UsageEvent } from "./types";
export type Sample = UsageEvent & {agent:string; model:string};
export type Prices = Record<string,[number,number,number]>;
export const priceKey = (r:Pick<Sample,"agent"|"model">)=>JSON.stringify([r.agent,r.model]);
const count=(n?:number):n is number=>Number.isSafeInteger(n) && n!>=0;
export function aggregateUsage(rows:Sample[],prices:Prices) {
  let complete=0,input=0,cache=0,output=0,cost=0,priced=0,speed=0,measured=0;
  for(const r of rows) {
    if(Number.isFinite(r.speed) && r.speed!>0){speed+=r.speed!;measured++;}
    if(!count(r.input)||!count(r.cache)||!count(r.output))continue;
    complete++;input+=r.input;cache+=r.cache;output+=r.output;
    const rates=prices[priceKey(r)];
    if(Array.isArray(rates) && rates.length===3 && rates.every(n=>Number.isFinite(n)&&n>=0&&n<=1e6)){
      priced++;
      cost+=(r.input*rates[0]+r.cache*rates[1]+r.output*rates[2])/1e6;
    }
  }
  return {complete,input,cache,output,priced,count:rows.length,
    tokens:complete?input+cache+output:undefined,
    speed:measured?speed/measured:undefined,
    cost:priced?cost:undefined,cacheRate:input+cache ? cache/(input+cache) : undefined};
}
export function bucketUsage<T extends {at:number}>(events:T[],days:number,now:number) {
  const date=new Date(now);
  const day=(d:Date)=>Date.UTC(d.getFullYear(),d.getMonth(),d.getDate())/86400000;
  const result=Array.from({length:days===1?date.getHours()+1:days},()=>[] as T[]);
  for(const row of events) {
    if(!Number.isFinite(row.at)||row.at>now)continue;
    const d=new Date(row.at),index=days-1+day(d)-day(date);
    if(index>=0 && index<days)result[days===1?d.getHours():index].push(row);
  }
  return result;
}

export type Reading=UsageEvent & {nodeId:string;agent:string;sessionId:string};
export type Turn=Pick<Reading,"nodeId"|"agent"|"sessionId">&{start:number;stop:number;keepStop?:number};
export function byUsageTime(a:Reading,b:Reading){
  const diff=b.at-a.at;
  if(diff)return diff;
  const key=(r:Reading)=>JSON.stringify([r.nodeId,r.agent,r.model,r.input,r.cache,r.output,r.sessionId]);
  const x=key(a),y=key(b);
  return x===y?0:x<y?-1:1;
}
export const readingKey=(r:Pick<Reading,"nodeId"|"agent"|"sessionId">)=>JSON.stringify([r.nodeId,r.agent,r.sessionId]);
export function mergeUsage(history:Reading[],live:Reading[],turns:Turn[]=[]){
  const intervals=new Map<string,Turn[]>();
  for(const t of turns){
    const key=readingKey(t), list=intervals.get(key)??[];
    list.push(t);intervals.set(key,list);
  }
  const result=new Map<string,Reading&Sample>();
  for(const source of [history,live])for(const e of source){
    if(!e||!Number.isSafeInteger(e.at)||![e.nodeId,e.agent,e.sessionId].every(s=>typeof s==="string"&&s)||
       ![e.input,e.cache,e.output].every(n=>n==null||count(n))||(!count(e.input)&&!count(e.output)))continue;
    if(intervals.get(readingKey(e))?.some(t=>e.at>=t.start&&(e.at<t.stop||(!t.keepStop&&e.at===t.stop))))continue;
    const key=JSON.stringify([e.nodeId,e.agent,e.sessionId,e.at,e.input,e.cache,e.output]);
    const prev=result.get(key);
    result.set(key,{at:e.at,nodeId:e.nodeId,agent:e.agent,sessionId:e.sessionId,
      input:e.input??undefined,cache:e.cache??undefined,output:e.output??undefined,
      speed:e.speed??prev?.speed,model:typeof e.model==="string"&&e.model?e.model.slice(0,96):prev?.model??"未上报"});
  }
  return [...result.values()];
}

export function usageCsv(selected:(Reading&Sample)[],prices:Prices){
  const devices=new Map<string,number>();
  const safe=(s:string)=>/^[\w][\w. /()-]{0,95}$/.test(s)?s:"other";
  const lines=selected.map(e=>{
    if(!devices.has(e.nodeId))devices.set(e.nodeId,devices.size+1);
    return [new Date(e.at).toISOString(),"node-"+devices.get(e.nodeId),safe(e.agent),
      e.model==="未上报"?"unreported":safe(e.model),e.input,e.cache,e.output,aggregateUsage([e],prices).cost].join(",");
  });
  return ["time_utc,node,agent,model,new_input,cached,output,estimate_usd",...lines].join("\r\n");
}
