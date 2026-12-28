import {useState,useEffect,useMemo} from "react";
import {Pause,Play,ArrowDownToLine, ArrowDownUp, ChevronRight} from "lucide-react";
import {agentMeta} from "../lib/agents";
import {useKivo} from "../lib/store";
import {byUsageTime,mergeUsage,reconcileUsage,usageCsv,readingKey,type Reading,type Turn,aggregateUsage, bucketUsage, priceKey, officialReferencePriceInfo, fillOfficialReferencePrices, resolveEffectivePrices, type Prices, type Sample} from "../lib/meter";
import type {AgentSessionSnapshot} from "../lib/types";
import type {AgentGroup} from "../lib/aggregate";
import {fmtNum, fmtTps} from "../lib/format";
import {saveFile, sessionRoute, type StudioProps} from "../lib/studio";
import {AgentIcon} from "./ui";
import {Filter} from "./Desk";

type Row={s:AgentSessionSnapshot;g:AgentGroup;title:string;host:string};
type Entry=Sample & Reading & {row?:Row;host:string};
type History={from?:number;rows:Reading[];turns:Turn[];truncated:boolean;mode:string};
const fallback:History={rows:[],turns:[],truncated:false,mode:"snapshot"};
function useHistory(scope:string,days:number,refresh:string,frozen:boolean){
  const {source,settings,authLocked}=useKivo();
  const {cloudUrl,cloudToken,localUrl}=settings;
  const [data,set]=useState<{scope:string;history:History}>();
  useEffect(()=>{
    if((source!=="cloud"&&source!=="local")||authLocked||frozen)return;
    const base=source==="local"?localUrl:cloudUrl;
    let firstPass=0;
    let active=true,timer:number,request:AbortController;
    async function load(){
      request=new AbortController();
      const timeout=window.setTimeout(()=>request.abort(),8000);
      const start=new Date();start.setHours(0,0,0,0);start.setDate(start.getDate()+1-days);
      try {
        const res=await fetch(base.replace(/\/+$/,"")+"/api/usage?since="+start.getTime(),{
          headers:source==="cloud"&&cloudToken.trim()?{Authorization:"Bearer "+cloudToken.trim()}:{},
          signal:request.signal,cache:"no-store",redirect:"error"});
        if(!res.ok)throw Error();
        const body=await res.json();
        if(active)set({scope,history:body?.mode==="sqlite"&&Array.isArray(body.rows)&&Array.isArray(body.turns)?{...body,from:start.getTime()}:fallback});
      }catch{if(active)set({scope,history:fallback});}
      finally{window.clearTimeout(timeout);if(active)timer=window.setTimeout(load,firstPass++<3?2500:15000);}
    }
    void load();
    return ()=>{active=false;request?.abort();window.clearTimeout(timer);};
  },[scope,source,authLocked,cloudUrl,cloudToken,localUrl,days,refresh,frozen]);
  return data?.scope===scope?data.history:fallback;
}
const storeKey="kivo.meter.prices.v1";
const autoRefKey="kivo.meter.autoref.v1";
function readPrices():Prices {
  try {
    const map=JSON.parse(localStorage.getItem(storeKey)||"{}");
    return map && typeof map==="object" && !Array.isArray(map) ? map : {};
  } catch {return {};}
}
function readAutoRef():boolean {
  try { return localStorage.getItem(autoRefKey) !== "0"; } catch { return true; }
}
const percent=(v?:number)=>v===undefined?"—":(100*v).toFixed(1)+"%";
const dollars=(v?:number)=>v===undefined?"—":v>0&&v<0.0001?"<$0.0001":"$"+v.toFixed(v<1?4:2);
const clock=(at:number)=>new Date(at).toLocaleTimeString("zh-CN",{hour12:false});
const dateLabel=(at:number)=>new Date(at).toLocaleDateString("zh-CN",{month:"numeric",day:"numeric"});
const dimensions=["用量日志","Agent","模型","设备"] as const;
const metricNames=["估算费用","用量记录","Tokens","缓存命中率","新增输入","思考推理","总输出","缓存读取"];
type Stats=ReturnType<typeof aggregateUsage>;
const metric=(s:Stats,index:number)=>[
  s.cost,
  s.count,
  s.tokens,
  s.cacheRate,
  s.complete?s.input:undefined,
  s.thinking,
  s.complete?s.output:undefined,
  s.complete?s.cache:undefined,
][index];
const renderValue=(n:number|undefined,i:number)=>
  i===0?dollars(n):i===3?percent(n):i===1&&n!==undefined?n.toLocaleString("en-US"):n!==undefined&&n>=1e6?(n/1e6).toFixed(2)+"M":fmtNum(n);

function Pricing({events,prices,save,autoRef,setAutoRef}:{events:Entry[];prices:Prices;save:(p:Prices)=>void;autoRef:boolean;setAutoRef:(v:boolean)=>void}) {
  const options=new Map(events.filter(e=>e.model!=="未上报").map(e=>[priceKey(e),agentMeta(e.agent).name+" · "+e.model]));
  const [selected,select]=useState(""),[message,notify]=useState("");
  const key=options.has(selected)?selected:[...options.keys()][0];
  const model=key?JSON.parse(key)[1] as string:"";
  const referenceInfo=model?officialReferencePriceInfo(model):undefined;
  function update(p:Prices) {
    try {localStorage.setItem(storeKey,JSON.stringify(p));save(p);notify("已保存到本机");}
    catch {notify("保存失败，请检查本机存储空间");}
  }
  const toggleAuto=(next:boolean)=>{
    try{localStorage.setItem(autoRefKey,next?"1":"0");}catch{}
    setAutoRef(next);
  };
  if(!key)return <div className="desk-pane meter-notice">暂无可配置的模型，请选择已有模型记录的 Agent。</div>;
  return <form className="desk-pane meter-editor" key={JSON.stringify([key,prices[key]])} onSubmit={e=>{
    e.preventDefault();
    const form=new FormData(e.currentTarget);
    update({...prices,[key]:[Number(form.get("0")),Number(form.get("1")),Number(form.get("2"))]});
  }}>
    <div className="desk-tools"><Filter value={key} set={v=>{select(v);notify("");}} options={[...options]} all="选择模型" label="设置单价的模型"/>
      <label className="hstack" style={{gap:6,fontSize:12,cursor:"pointer"}}>
        <input type="checkbox" checked={autoRef} onChange={e=>toggleAuto(e.target.checked)}/>
        未设单价模型自动套用官方参考价
      </label>
      <small>美元 / 百万 tokens · 仅作参考估算，不代表实际账单。</small></div>
    <div>{["新增输入","缓存读取","输出"].map((s,i)=><label key={s}>{s}
      <input aria-label={s+"单价"} className="input" type="number" min="0" max="1000000" step="any" name={String(i)} required placeholder="未配置" defaultValue={prices[key]?.[i]}/></label>)}
      <button type="button" className="btn sm" onClick={e=>{
        if(!referenceInfo){notify("当前模型没有匹配的官方参考价，请手动填写。");return;}
        referenceInfo.rates.forEach((rate,index)=>{
          const field=e.currentTarget.form?.querySelector<HTMLInputElement>(`input[name="${index}"]`);
          if(field)field.value=String(rate);
        });
        notify(`已填入官方参考值。${referenceInfo.note} 请核对后保存。`);
      }}>填入主流模型官方参考单价</button>
      <button type="button" className="btn sm" onClick={()=>{
        const res=fillOfficialReferencePrices(events,prices,false);
        if(!res.added){
          notify(res.skippedExisting
            ? `已匹配的 ${res.skippedExisting} 个模型均已有单价（保留现有配置）${res.unmatched.length?`，另有 ${res.unmatched.length} 个无参考价`:""}。`
            : "当前列表没有可匹配的参考价模型，请手动填写。");
          return;
        }
        try {
          localStorage.setItem(storeKey,JSON.stringify(res.next));
          save(res.next);
          const extra=[
            res.skippedExisting?`保留已有 ${res.skippedExisting} 个`:"",
            res.unmatched.length?`无参考价 ${res.unmatched.length} 个`:"",
          ].filter(Boolean).join("，");
          notify(`已批量填入 ${res.added} 个模型参考价（仅作估算，不代表实际账单）${extra?`；${extra}`:""}。`);
        } catch {notify("保存失败，请检查本机存储空间");}
      }}>批量填入全部已匹配模型</button>
      <button className="btn primary sm">保存单价</button>
      <button type="button" className="btn sm" disabled={!prices[key]} onClick={()=>{const p={...prices};delete p[key];update(p);}}>清除</button>
      <small role="status">{message}</small>
      {referenceInfo&&<small className="meter-reference-note">{referenceInfo.note} 价目核验日期 {referenceInfo.checkedOn}。<a href={referenceInfo.sourceUrl} target="_blank" rel="noreferrer">查看官方价目</a></small>}
    </div>
    <small className="meter-foot">参考价来自官方公开 API 价目。各地区、上下文长度、模型模式和缓存计费规则可能不同，估算不等于账单。来源：
      <a href="https://ai.google.dev/gemini-api/docs/pricing" target="_blank" rel="noreferrer">Gemini</a> ·
      <a href="https://developers.openai.com/api/docs/pricing" target="_blank" rel="noreferrer">OpenAI</a> ·
      <a href="https://api-docs.deepseek.com/quick_start/pricing" target="_blank" rel="noreferrer">DeepSeek</a> ·
      <a href="https://www.anthropic.com/pricing" target="_blank" rel="noreferrer">Anthropic</a> ·
      <a href="https://www.alibabacloud.com/help/en/model-studio/model-pricing" target="_blank" rel="noreferrer">Qwen</a>
    </small>
  </form>;
}

export function UsageMeter({rows,navigate,edit,filters,refresh}:{
  filters:{node:string;agent:string;q:string}; refresh:string;
  rows:Row[];navigate:StudioProps["navigate"];edit:boolean;
}) {
  const [days,setDays]=useState(1),[series,select]=useState(2),[tab,view]=useState(0),
    [prices,save]=useState(readPrices),[autoRef,setAutoRef]=useState(readAutoRef),[model,filter]=useState(""),[sort,order]=useState("time"),
    [limit,more]=useState(60),[hover,hint]=useState<number>();
  const {source,settings,nodes,authLocked,deliveries}=useKivo();
  const scope=JSON.stringify([source,authLocked,settings.cloudUrl,settings.localUrl,settings.cloudToken,settings.hiddenAgents,days]);
  const [preferRaw,setRaw]=useState(false);
  const [saved,freeze]=useState<{scope:string;data:{original:Entry[]; adjusted:Entry[]; merged:number; review:number};now:number;history:History}>();
  const frozen=saved?.scope===scope?saved:undefined;
  useEffect(()=>{freeze(undefined);setRaw(false);},[scope]);
  const current=useHistory(scope,days,refresh,!!frozen);
  const history=frozen?.history??current;
  const snapshot=useMemo((): {original:Entry[]; adjusted:Entry[]; merged:number; review:number}=>{
    if(frozen)return frozen.data;
    const lookup=new Map(rows.map(r=>[readingKey({...r.s,agent:r.g.type}),r]));
    const live=rows.flatMap(r=>Array.isArray(r.s.usage)?r.s.usage.map(e=>({...e,nodeId:r.s.nodeId,
      sessionId:r.s.sessionId,agent:r.g.type})):[]);
    const names=new Map(nodes.map(n=>[n.nodeId,n.displayName]));
    const original=mergeUsage(history.rows,live,history.turns).filter(e=>!settings.hiddenAgents?.includes(e.agent));
    const decorate=(e:Reading & Sample)=>({...e,row:lookup.get(readingKey(e)),host:names.get(e.nodeId)||e.nodeId});
    const entries=original.map(decorate);
    const view=reconcileUsage(entries,deliveries,history.truncated||history.mode!=="sqlite",history.from);
    return {original:entries,adjusted:view.rows,merged:view.merged,review:view.review};
  },[history,rows,nodes,deliveries,settings.hiddenAgents,frozen]);
  const raw=preferRaw && snapshot.merged>0;
  const all=raw?snapshot.original:snapshot.adjusted;
  const {node,agent,q}=filters;
  const query=q.trim().toLowerCase();
  const events=useMemo(()=>all.filter(e=>(!node||node===e.nodeId)&&(!agent||agent===e.agent)&&
    (!query||[e.row?.title,e.model,e.host,agentMeta(e.agent).name].join(" ").toLowerCase().includes(query))),[all,node,agent,query]);
  const models=[...new Set(events.map(e=>e.model))];
  const chosen=models.includes(model)?model:"";
  const now=frozen?.now??Date.now();
  const buckets=bucketUsage(events.filter(e=>!chosen||e.model===chosen),days,now);
  const selected=buckets.flat().sort(byUsageTime);
  const span=(e:Entry)=>(days===1?"":dateLabel(e.at)+" ")+clock(e.at);
  const coverage=selected.length?span(selected[selected.length-1])+" – "+span(selected[0]):"";
  const {effective:effectivePrices,autoModels}=useMemo(()=>resolveEffectivePrices(events,prices,autoRef),[events,prices,autoRef]);
  const summary=aggregateUsage(selected,effectivePrices);
  const points=buckets.map(b=>metric(aggregateUsage(b,effectivePrices),series));
  const max=Math.max(series===3?1:0,...points.map(n=>n||0));
  const labels=buckets.map((_,i)=>{
    if(days===1)return String(i).padStart(2,"0")+":00";
    const d=new Date(now);d.setDate(d.getDate()+1-days+i);return dateLabel(+d);
  });
  const groupBy=(kind:number)=>{
    const map=new Map<string,Entry[]>();
    for(const e of selected) {
      const k=kind===1?e.agent:kind===2?e.model:e.nodeId;
      const part=map.get(k)??[];part.push(e);map.set(k,part);
    }
    return [...map].map(([key,entries])=>({key,first:entries[0],counts:aggregateUsage(entries,effectivePrices)}));
  };
  const groups=[[],groupBy(1),groupBy(2),groupBy(3)];
  const direction=sort==="up"?1:-1;
  if(!tab && sort!=="time"){
    const tokens=(e:Entry)=>e.input!==undefined&&e.cache!==undefined&&e.output!==undefined?
      e.input+e.cache+e.output:0;
    selected.sort((a,b)=>direction*(tokens(a)-tokens(b)));
  }
  const count=tab?groups[tab].length:selected.length;
  const sorted=tab?groups[tab].sort((a,b)=>sort==="time"?b.counts.count-a.counts.count:
    direction*((a.counts.tokens??0)-(b.counts.tokens??0))):
    selected.slice(0,limit).map((e,i)=>({key:String(i),first:e,counts:aggregateUsage([e],effectivePrices)}));
  const exportData=()=>saveFile(raw&&snapshot.merged?"Kivo-usage-original.csv":"Kivo-usage.csv",usageCsv(selected,effectivePrices),"text/csv");
  const covered=groups[3].length;
  const missing=groups[2].find(e=>e.key==="未上报")?.counts.count??0;
  return <div className="meter">
    {edit && <Pricing events={events} prices={prices} save={save} autoRef={autoRef} setAutoRef={setAutoRef}/>}
    <div className="meter-line">
      <div className="fleet-filter">{[1,7,30].map(d=><button key={d} aria-pressed={days===d} disabled={!!frozen&&days!==d} title={frozen?"恢复实时后可切换日期":undefined} onClick={()=>{setDays(d);more(60);hint(undefined);}}>{d===1?"今天":"近 "+d+" 天"}</button>)}</div>
      <div className="desk-tools"><Filter value={chosen} set={filter} options={models.map(n=>[n,n])} label="筛选模型" all="全部模型"/></div>
      <div className="spacer"/>
      <button className="btn sm" aria-pressed={!!frozen} disabled={!all.length&&!frozen}
        onClick={()=>freeze(frozen?undefined:{scope,data:snapshot,now,history})}>
        {frozen?<><Play/>恢复实时</>:<><Pause/>固定快照</>}
      </button>
      <button className="btn sm" disabled={!selected.length} onClick={exportData} title="导出当前范围，省略目录、会话名、设备名和正文"><ArrowDownToLine/>导出 CSV</button>
    </div>
    {(snapshot.merged>0||snapshot.review>0)&&<div className="meter-reconcile">
      <div><b>{raw?"原始记录":"历史对账"}</b>
        {snapshot.merged>0&&<span>{raw?"含疑似重复":"按回执合并"} {snapshot.merged} 组</span>}
        {snapshot.review>0&&<span className="meter-review">{snapshot.review} 组待核对，已保留原数</span>}
        <small>按所选时段全部设备核对。旧任务依据执行时段与三项用量推断，图表和导出使用当前视图。</small>
      </div>
      {snapshot.merged>0&&<button type="button" className="btn sm" aria-pressed={raw}
        onClick={()=>{setRaw(!raw);filter("");more(60);hint(undefined);}}>{raw?"返回对账结果":"对照原始记录"}</button>}
    </div>}
    <section className="desk-pane meter-chart">
      <div className="meter-source" data-frozen={!!frozen}>
        <span>{frozen?"已固定 "+clock(now):"实时"} · {history.mode==="sqlite"?(source==="local"?"本机 SQLite + DB 思考对账":"跨设备 SQLite + DB 思考对账"):"仅会话快照"}</span>
        <span>{covered} 台设备有记录</span>
        {summary.thinkingRows>0&&<span title="来自本地 conversations/*.db 与推理日志的精确思考 Token 覆盖记录数">思考覆盖 {summary.thinkingRows} 条{summary.thinkingShare!==undefined?`（占输出 ${(summary.thinkingShare*100).toFixed(1)}%）`:""}</span>}
        {coverage&&<span title="当前筛选内最早与最新记录，期间可能有缺口">记录时段 {coverage}</span>}
        {missing>0&&<button className="meter-missing" aria-pressed={chosen==="未上报"}
          title="查看缺少模型名的记录，完整用量仍计入 Tokens"
          onClick={()=>{filter(chosen==="未上报"?"":"未上报");more(60);view(0);hint(undefined);}}>
          {missing} 条模型未上报 · {chosen==="未上报"?"显示全部":"查看"}</button>}
        {history.truncated&&<b>历史仅显示最新 50,000 条，请缩小日期范围</b>}
      </div>
      <div className="meter-summary">{metricNames.slice(0,4).map((label,i)=><button key={label} aria-pressed={series===i} onClick={()=>select(i)}>
        <span>{label}</span><strong>{i===0&&!summary.priced ? "未配置" : renderValue(metric(summary,i),i)}</strong>
        <small>{[autoModels>0&&summary.priced?`官方参考估算 · ${summary.priced} 条已计价`:summary.priced+" 条已计价","含托管轮次与 DB 对账",summary.tokens!==undefined?summary.tokens.toLocaleString("en-US")+(summary.thinking?` · 含思考 ${renderValue(summary.thinking,5)}`:""):"缺少完整记录","按输入量加权"][i]}</small>
      </button>)}</div>
      <div className="meter-caption" style={{flexWrap:"wrap",gap:8}}>
        <b>{metricNames[series]} · {days===1?"按小时":"按天"}</b>
        <div className="fleet-filter" role="group" aria-label="图表分项切换" style={{marginLeft:6}}>
          {([[2,"总计"],[4,"输入"],[5,"思考"],[6,"输出"],[7,"缓存"],[1,"轮次"],[0,"费用"]] as const).map(([idx,lbl])=>(
            <button key={idx} type="button" aria-pressed={series===idx} onClick={()=>select(idx)}>{lbl}</button>
          ))}
        </div>
        {hover!==undefined && labels[hover] && <span style={{marginLeft:"auto"}}>{labels[hover]}　{renderValue(points[hover],series)}　{buckets[hover].length} 条</span>}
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
      {!count ? <div className="desk-empty">当前筛选下没有记录。可扩大日期范围，或在「实时速度」查看会话快照。</div> :
        <div className="meter-scroll"><table>
          <thead><tr>{(tab?[dimensions[tab],"记录数"]:["时间","Agent","设备","模型"]).map(d=><th key={d}>{d}</th>)}
            <th>估算费用</th><th>新增输入</th><th>思考</th><th>总输出</th><th>缓存读取</th>
            <th><button onClick={()=>order(sort==="down"?"up":"down")}>Tokens <ArrowDownUp size={12}/>{sort==="time"?"":sort==="up"?"↑":"↓"}</button></th>
            <th>命中率</th><th>估算速度</th></tr></thead>
          <tbody>{sorted.slice(0,limit).map(({key,first:e,counts:a})=><tr key={key}>
            {tab?<><td title={key}>{tab===1?agentMeta(e.agent).name:tab===3?e.host:key}</td><td>{a.count}</td></>:
            <><td><button disabled={!e.row} title={e.row?"打开会话 · "+e.row.title:"历史记录 · 会话不在当前设备列表中"} onClick={()=>e.row&&navigate(sessionRoute(e.row.s))}>{days>1?dateLabel(e.at)+" ":""}{clock(e.at)} {e.row&&<ChevronRight size={12}/>}</button></td>
              <td title={agentMeta(e.agent).name}><AgentIcon type={e.agent} size={16}/> {agentMeta(e.agent).name}</td><td title={e.host}>{e.host}</td><td title={e.reconciliation==="merged"?"按回执推断模型 · 原始用量未改写":e.model}>{e.model}
              {e.reconciliation&&<small className="meter-match">{e.reconciliation==="merged"?"合并":"待核对"}</small>}</td></>}
            <td>{dollars(a.cost)}</td><td>{fmtNum(tab?a.complete?a.input:undefined:e.input)}</td>
            <td title="含在总输出内的推理/思考 Tokens">{fmtNum(tab?a.thinking:e.thinking)}</td>
            <td>{fmtNum(tab?a.complete?a.output:undefined:e.output)}</td><td>{fmtNum(tab?a.complete?a.cache:undefined:e.cache)}</td>
            <td title={String(a.tokens??"未上报")}>{fmtNum(a.tokens)}</td><td>{percent(a.cacheRate)}</td>
            <td>{a.speed?"≈ "+fmtTps(a.speed)+" tok/s":"—"}</td>
          </tr>)}</tbody>
        </table></div>}
      {count>limit && <button className="btn sm" onClick={()=>more(limit+60)}>显示更多</button>}
    </section>
    <small className="meter-foot">各关联设备均独立保留并同步近 30 天脱敏用量计数；Codex、Antigravity、Claude Code、DSH 与 WorkBuddy 均支持后台增量补录本地日志。未手动设置单价的主流模型默认按官方参考价估算（可在右上角「模型单价」修改或关闭），仅作参考不代表实际账单。</small>
  </div>;
}
