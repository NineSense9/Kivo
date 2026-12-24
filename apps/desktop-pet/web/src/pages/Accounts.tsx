import { useEffect, useState } from "react";
import { ChevronRight, RefreshCw } from "lucide-react";
import { AgentIcon } from "../components/ui";
import { Head, Filter } from "../components/Desk";
import { agentMeta } from "../lib/agents";
import { useKivo } from "../lib/store";
import { relTime } from "../lib/format";
import type { AgentQuota, MachineNode } from "../lib/types";
import type { StudioProps } from "../lib/studio";

export function Accounts({ groups, navigate }: StudioProps) {
  const { nodes, pairedDevices, settings, fetchQuota } = useKivo();
  const [id, choose] = useState(""),
    [refresh, all] = useState(0);
  const rows = groups.flatMap((g) =>
    g.hosts
      .filter(
        (h) =>
          (!id || h.node.nodeId === id) &&
          !pairedDevices.some((p) => p.nodeId === h.node.nodeId && p.status === "revoked"),
      )
      .map((h) => ({ type: g.type, node: h.node })),
  );
  const key=(r:typeof rows[number])=>JSON.stringify([r.type,r.node.nodeId]);
  const signature=JSON.stringify(rows.map(r=>[key(r),r.node.online]));
  const [results,put]=useState<Record<string,AgentQuota|null>>({});
  useEffect(()=>{
    let active=true;put({});
    for(const r of rows.filter(r=>r.node.online)){
      void fetchQuota(r.node.nodeId,r.type,refresh>0).catch(()=>null).then(q=>{
        if(active)put(old=>({...old,[key(r)]:q||null}));
      });
    }
    return ()=>{active=false};
  },[signature,refresh,fetchQuota]);
  const present=rows.filter(r=>r.node.online&&results[key(r)]?.items?.length);
  const low=present.filter(r=>results[key(r)]?.items?.some(x=>x.remainingFraction!=null&&x.remainingFraction*100<settings.lowQuota));
  const absent=rows.filter(r=>!present.includes(r));
  const unified = [...new Set(present.map(r=>r.type))].flatMap(type => {
    const same=present.filter(r=>r.type===type);
    const groups=new Map<string, typeof same>();
    for(const r of same){const q=results[key(r)]!; const reset=q.items.map(x=>x.resetAt||"").filter(Boolean).sort().join("|"); const k=(q.account||"default")+"|"+reset; groups.set(k,[...(groups.get(k)||[]),r]);}
    return [...groups.values()].map(list=>{const latest=[...list].sort((a,b)=>Date.parse(results[key(b)]!.updatedAt)-Date.parse(results[key(a)]!.updatedAt))[0]; return {type,node:list.map(x=>x.node.displayName).join(" · "),quota:results[key(latest)]!};});
  });
  return (
    <div className="page-inner workdesk">
      <Head title="账号与额度">
        <Filter
          value={id}
          set={choose}
          label="额度设备"
          all="全部设备"
          options={nodes.map((n) => [n.nodeId, n.displayName])}
        />
        <button className="btn sm" onClick={() => all((n) => n + 1)}>
          <RefreshCw />
          刷新全部额度
        </button>
      </Head>
      <div className="desk-meta">
        按设备显示客户端上报的剩余额度与重置时间。同一账号可能出现在多台设备。登录和切换账号请使用原客户端。
      </div>
      <div className="balance-overview">
        {[[new Set(rows.map(x=>x.node.nodeId)).size,"设备"],[present.length,"已上报"],[low.length,"额度偏低"],[absent.length,"暂无数据"]].map(([n,label])=>
          <div key={label}><small>{label}</small><b>{n}</b></div>)}
      </div>
      <section className="quota-bento">
        {[...new Set(unified.map(r=>r.type))].map(type=><article className="desk-pane" key={type} data-multi={unified.filter(r=>r.type===type).length>1}>
          <header><AgentIcon type={type} size={26}/><b>{agentMeta(type).name}</b></header>
          <div className="balance-grid">{unified.filter(r=>r.type===type).map((r,i)=>{
            const q=r.quota;
            return <div key={type+i} className="quota-unified-card"><strong>{r.node}<ChevronRight size={14}/></strong><small>{q.plan||"当前套餐"} {q.account&&" · "+q.account[0]+"•••"} · 以最新上报为准</small>{q.items.map((x,j)=>{const n=x.remainingFraction==null?null:Math.min(100,Math.max(0,x.remainingFraction*100));return <div key={j} className="balance-unit" data-low={n!=null&&n<settings.lowQuota}><span>{x.label}</span>{n==null?<b>{x.remaining==null?"—":x.unit==="¥"||x.unit==="CNY"?"¥"+Number(x.remaining).toFixed(2):x.remaining+" "+(x.unit||"")}</b>:<><b>{Math.round(n)}% {n<settings.lowQuota&&" · 偏低"}</b><i><i style={{width:n+"%"}}/></i></>} {x.resetAt&&<small>{new Date(x.resetAt).toLocaleString("zh-CN",{month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit"})} 重置</small>}</div>})}</div>;
          })}</div>
        </article>)}
      </section>
      {!!absent.length&&<details className="quota-muted"><summary>未上报与离线 · {absent.length}</summary>
        {absent.map(r=><span key={key(r)} className="tag">{agentMeta(r.type).name} · {r.node.displayName} · {!r.node.online?"离线":results[key(r)]===undefined?"查询中":!results[key(r)]||results[key(r)]?.error?"查询失败":"未上报"}</span>)}</details>}
      {!rows.length&&<div className="desk-empty">未找到可见的客户端</div>}
      <div className="desk-actions">
        <button className="btn" onClick={() => navigate("/settings/agents")}>
          管理额度显示
        </button>
        <button className="btn" onClick={() => navigate("/devices")}>
          设备访问管理
        </button>
      </div>
    </div>
  );
}
