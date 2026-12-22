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
