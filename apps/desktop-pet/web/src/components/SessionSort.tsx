import type { AgentSessionSnapshot } from "../lib/types";
import {aggregateUsage, resolveEffectivePrices, type Prices} from "../lib/meter";
export function localPrices():Prices {
  try{return JSON.parse(localStorage.getItem("kivo.meter.prices.v1")||"{}")||{}}catch{return {}}
}
export function autoReferenceEnabled():boolean {
  try{return localStorage.getItem("kivo.meter.autoref.v1")!=="0"}catch{return true}
}
export function usageStats(s:AgentSessionSnapshot,prices:Prices) {
  const samples=(s.usage??[]).map(x=>({...x,model:x.model||"",agent:s.adapterType}));
  const effective=autoReferenceEnabled()?resolveEffectivePrices(samples,prices,true).effective:prices;
  const stats=aggregateUsage(samples,effective);
  return {updated:Date.parse(s.updatedAt),tokens:stats.complete===stats.count?stats.tokens:undefined,
    cost:stats.priced===stats.count?stats.cost:undefined};
}
export function SessionSort({value,change}:{value:string;change:(s:string)=>void}) {
  const [key,dir]=value.split("-");
  return <div className="session-sort" style={{display:"flex",alignItems:"center",gap:4}}>
    <select className="input" style={{width:"auto",padding:"4px 8px"}} aria-label="会话排序" value={key} onChange={e=>change(e.target.value+"-"+dir)}>
      <option value="updated">最近对话</option><option value="tokens">Token 量</option><option value="cost">估算费用</option>
    </select>
    <button className="btn sm" aria-label={dir==="asc"?"改为降序":"改为升序"} onClick={()=>change(key+(dir==="asc"?"-desc":"-asc"))}>{dir==="asc"?"↑":"↓"}</button>
  </div>
}
