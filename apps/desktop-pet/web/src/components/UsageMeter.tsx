import {useState} from "react";
import {ArrowDownToLine, ArrowDownUp, ChevronRight} from "lucide-react";
import {aggregateUsage, bucketUsage, priceKey, type Prices, type Sample} from "../lib/meter";
import type {AgentSessionSnapshot} from "../lib/types";
import type {AgentGroup} from "../lib/aggregate";
import {fmtNum, fmtTps} from "../lib/format";
import {saveFile, sessionRoute, type StudioProps} from "../lib/studio";
import {AgentIcon} from "./ui";
import {Filter} from "./Desk";

type Row={s:AgentSessionSnapshot;g:AgentGroup;title:string;host:string};
type Entry=Sample & {row:Row};
const storeKey="kivo.meter.prices.v1";
function readPrices():Prices {
  try {
    const map=JSON.parse(localStorage.getItem(storeKey)||"{}");
    return map && typeof map==="object" && !Array.isArray(map) ? map : {};
  } catch {return {};}
}
const percent=(v?:number)=>v===undefined?"—":(100*v).toFixed(1)+"%";
const dollars=(v?:number)=>v===undefined?"—":v>0&&v<0.0001?"<$0.0001":"$"+v.toFixed(v<1?4:2);
const clock=(at:number)=>new Date(at).toLocaleTimeString("zh-CN",{hour12:false});
const dateLabel=(at:number)=>new Date(at).toLocaleDateString("zh-CN",{month:"numeric",day:"numeric"});
const valid=(x?:number)=>Number.isSafeInteger(x)&&x!>=0?x:undefined;
const dimensions=["用量日志","Agent","模型","设备"] as const;
const metricNames=["估算费用","用量记录","Tokens","缓存命中率"];
type Stats=ReturnType<typeof aggregateUsage>;
const metric=(s:Stats,index:number)=>[s.cost,s.count,s.tokens,s.cacheRate][index];
const renderValue=(n:number|undefined,i:number)=>i===0?dollars(n):i===3?percent(n):fmtNum(n);

function Pricing({events,prices,save}:{events:Entry[];prices:Prices;save:(p:Prices)=>void}) {
  const options=new Map(events.filter(e=>e.model!=="未上报").map(e=>[priceKey(e),e.row.g.meta.name+" · "+e.model]));
  const [selected,select]=useState(""),[message,notify]=useState("");
  const key=options.has(selected)?selected:[...options.keys()][0];
  function update(p:Prices) {
    try {localStorage.setItem(storeKey,JSON.stringify(p));save(p);notify("已保存到本机");}
    catch {notify("保存失败，请检查本机存储空间");}
  }
  if(!key)return <div className="desk-pane meter-notice">暂无可配置的模型，请选择已有模型记录的 Agent。</div>;
  return <form className="desk-pane meter-editor" key={JSON.stringify([key,prices[key]])} onSubmit={e=>{
    e.preventDefault();
    const form=new FormData(e.currentTarget);
    update({...prices,[key]:[Number(form.get("0")),Number(form.get("1")),Number(form.get("2"))]});
  }}>
    <div className="desk-tools"><Filter value={key} set={v=>{select(v);notify("");}} options={[...options]} all="选择模型" label="设置单价的模型"/>
      <small>美元 / 百万 tokens · 只计算已配置模型的完整记录，不代表账单。</small></div>
    <div>{["新增输入","缓存读取","输出"].map((s,i)=><label key={s}>{s}
      <input aria-label={s+"单价"} className="input" type="number" min="0" max="1000000" step="any" name={String(i)} required placeholder="未配置" defaultValue={prices[key]?.[i]}/></label>)}
      <button className="btn primary sm">保存单价</button>
      <button type="button" className="btn sm" disabled={!prices[key]} onClick={()=>{const p={...prices};delete p[key];update(p);}}>清除</button>
      <small role="status">{message}</small>
    </div>
  </form>;
}

export function UsageMeter({rows,navigate,edit}:{
  rows:Row[];navigate:StudioProps["navigate"];edit:boolean;
}) {
  const [days,setDays]=useState(1),[series,select]=useState(2),[tab,view]=useState(0),
    [prices,save]=useState(readPrices),[model,filter]=useState(""),[sort,order]=useState("time"),
    [limit,more]=useState(60),[hover,hint]=useState<number>();
  const events:Entry[]=rows.flatMap(row=>Array.isArray(row.s.usage)?row.s.usage.slice(-64).flatMap(e=>
    Number.isFinite(e?.at) && (valid(e?.output)!==undefined||valid(e?.input)!==undefined) ?
      [{row,agent:row.g.type,model:typeof e.model==="string"&&e.model?e.model.slice(0,96):"未上报",
        at:e.at,input:valid(e.input),cache:valid(e.cache),output:valid(e.output),speed:e.speed}] : []):[]);
  const models=[...new Set(events.map(e=>e.model))];
  const chosen=models.includes(model)?model:"";
  const now=Date.now();
  const buckets=bucketUsage(events.filter(e=>!chosen||e.model===chosen),days,now);
  const selected=buckets.flat().sort((a,b)=>b.at-a.at);
  const summary=aggregateUsage(selected,prices);
  const points=buckets.map(b=>metric(aggregateUsage(b,prices),series));
  const max=Math.max(series===3?1:0,...points.map(n=>n||0));
  const labels=buckets.map((_,i)=>{
    if(days===1)return String(i).padStart(2,"0")+":00";
    const d=new Date(now);d.setDate(d.getDate()+1-days+i);return dateLabel(+d);
  });
  const groupBy=(kind:number)=>{
    const map=new Map<string,Entry[]>();
    for(const e of selected) {
      const k=kind===1?e.agent:kind===2?e.model:e.row.s.nodeId;
      const part=map.get(k)??[];part.push(e);map.set(k,part);
    }
    return [...map].map(([key,entries])=>({key,first:entries[0],counts:aggregateUsage(entries,prices)}));
  };
  const groups=[[],groupBy(1),groupBy(2),groupBy(3)];
  const listing=tab?groups[tab]:selected.map((e,i)=>({key:String(i),first:e,counts:aggregateUsage([e],prices)}));
  const sorted=listing.sort((a,b)=>sort==="time"?(tab?b.counts.count-a.counts.count:b.first.at-a.first.at):
    (sort==="up"?1:-1)*((a.counts.tokens??0)-(b.counts.tokens??0)));
  const exportData=()=>{
    const devices=new Map<string,number>();
    const safe=(s:string)=>/^[\w][\w. /()-]{0,95}$/.test(s)?s:"other";
    const lines=selected.map(e=>{
      if(!devices.has(e.row.s.nodeId))devices.set(e.row.s.nodeId,devices.size+1);
      return [new Date(e.at).toISOString(),"node-"+devices.get(e.row.s.nodeId),safe(e.agent),safe(e.model),
        e.input,e.cache,e.output,aggregateUsage([e],prices).cost].join(",");
    });
    saveFile("Kivo-usage.csv",["time_utc,node,agent,model,new_input,cached,output,estimate_usd",...lines].join("\r\n"),"text/csv");
  };
  return <div className="meter">
    {edit && <Pricing events={events} prices={prices} save={save}/>}
    <div className="meter-line">
      <div className="fleet-filter">{[1,7,30].map(d=><button key={d} aria-pressed={days===d} onClick={()=>{setDays(d);more(60);hint(undefined);}}>{d===1?"今天":"近 "+d+" 天"}</button>)}</div>
      <div className="desk-tools"><Filter value={chosen} set={filter} options={models.map(n=>[n,n])} label="筛选模型" all="全部模型"/></div>
      <div className="spacer"/><button className="btn sm" disabled={!selected.length} onClick={exportData} title="导出当前范围，省略目录、会话名、设备名和正文"><ArrowDownToLine/>导出 CSV</button>
    </div>
    <section className="desk-pane meter-chart">
      <div className="meter-summary">{metricNames.map((label,i)=><button key={label} aria-pressed={series===i} onClick={()=>select(i)}>
        <span>{label}</span><strong>{i===0&&!summary.priced ? "未配置" : renderValue(metric(summary,i),i)}</strong>
        <small>{[summary.priced+" 条已计价","含托管轮次与日志事件",summary.complete+" 条字段完整","按输入量加权"][i]}</small>
      </button>)}</div>
      <div className="meter-caption"><b>{metricNames[series]} · {days===1?"按小时":"按天"}</b>
        {hover!==undefined && labels[hover] && <span>{labels[hover]}　{renderValue(points[hover],series)}　{buckets[hover].length} 条</span>}
      </div>
      <div className="meter-plot">
        <div className="meter-axis">{[1,.5,0].map(k=><span key={k}>{max?renderValue(max*k,series):"—"}</span>)}</div>
        <div className="meter-bars" onMouseLeave={()=>hint(undefined)}>
          {points.map((n,i)=><button key={i} aria-label={labels[i]+" "+renderValue(n,series)}
            onMouseEnter={()=>hint(i)} onFocus={()=>hint(i)} onBlur={()=>hint(undefined)}>
            <i style={{height:max&&n?Math.max(.8,100*n/max)+"%":"0"}}/>
            <small>{i%Math.ceil(points.length/9)===0?labels[i]:""}</small>
          </button>)}
        </div>
        {(!selected.length || points.every(n=>n===undefined)) && <span className="meter-empty">{!selected.length?"当前范围没有用量记录":series===0?"请先配置模型单价":"缺少计算此指标的完整记录"}</span>}
      </div>
    </section>
    <section className="desk-pane meter-board">
      <nav>{dimensions.map((d,i)=><button key={d} aria-pressed={tab===i} onClick={()=>{view(i);order("time");more(60);}}>
        {d} <small>{i?groups[i].length:selected.length}</small></button>)}</nav>
      {!listing.length ? <div className="desk-empty">当前筛选下没有记录。可扩大日期范围，或在「实时速度」查看会话快照。</div> :
        <div className="meter-scroll"><table>
          <thead><tr>{(tab?[dimensions[tab],"记录数"]:["时间","Agent","设备","模型"]).map(d=><th key={d}>{d}</th>)}
            <th>估算费用</th><th>新增输入</th><th>输出</th><th>缓存读取</th>
            <th><button onClick={()=>order(sort==="down"?"up":"down")}>Tokens <ArrowDownUp size={12}/>{sort==="time"?"":sort==="up"?"↑":"↓"}</button></th>
            <th>命中率</th><th>估算速度</th></tr></thead>
          <tbody>{sorted.slice(0,limit).map(({key,first:e,counts:a})=><tr key={key}>
            {tab?<><td title={key}>{tab===1?e.row.g.meta.name:tab===3?e.row.host:key}</td><td>{a.count}</td></>:
            <><td><button title={"打开会话 · "+e.row.title} onClick={()=>navigate(sessionRoute(e.row.s))}>{days>1?dateLabel(e.at)+" ":""}{clock(e.at)} <ChevronRight size={12}/></button></td>
              <td title={e.row.g.meta.name}><AgentIcon type={e.agent} size={16}/> {e.row.g.meta.name}</td><td title={e.row.host}>{e.row.host}</td><td title={e.model}>{e.model}</td></>}
            <td>{dollars(a.cost)}</td><td>{fmtNum(tab?a.complete?a.input:undefined:e.input)}</td>
            <td>{fmtNum(tab?a.complete?a.output:undefined:e.output)}</td><td>{fmtNum(tab?a.complete?a.cache:undefined:e.cache)}</td>
            <td title={String(a.tokens??"未上报")}>{fmtNum(a.tokens)}</td><td>{percent(a.cacheRate)}</td>
            <td>{a.speed?"≈ "+fmtTps(a.speed)+" tok/s":"—"}</td>
          </tr>)}</tbody>
        </table></div>}
      {sorted.length>limit && <button className="btn sm" onClick={()=>more(limit+60)}>显示更多</button>}
    </section>
    <small className="meter-foot">当前快照 · 每会话最多保留最近 64 条用量记录。汇总只计输入、缓存和输出齐全的记录，速度按相邻日志时间估算。费用按本机单价估算，未接入账单或首字延迟。</small>
  </div>;
}
