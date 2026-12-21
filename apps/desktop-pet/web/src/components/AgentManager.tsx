import { useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { AgentIcon } from "./ui";
import { groupAgents } from "../lib/aggregate";
import { useKivo } from "../lib/store";

export function AgentManagerList({ compact = false }: { compact?: boolean }) {
  const { nodes, settings, setAgentVisible, setHiddenAgents } = useKivo();
  const all = groupAgents(nodes, { includeAllKnown: true });
  const hiddenSet = new Set(settings.hiddenAgents ?? []);
  const enabledCount = all.filter((g) => !hiddenSet.has(g.type)).length;

  const [query,setQuery] = useState("");
  const [scope,setScope] = useState("全部");
  const shown=all.filter(g=>(scope==="全部"||(scope==="已安装"?g.installed:hiddenSet.has(g.type))) &&
    [g.type,g.meta.vendor,g.meta.name,...g.hosts.map(h=>h.node.displayName)].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const showInstalledOnly = () => {
    const toHide = all.filter((g) => !g.installed).map((g) => g.type);
    void setHiddenAgents(toHide);
  };

  const showAll = () => {
    void setHiddenAgents([]);
  };

  return (
    <div className="agent-mgr">
      <div className="manager-filters">
        <div className="fleet-filter">{["全部","已安装","已隐藏"].map(key=><button key={key} aria-pressed={scope===key} onClick={()=>setScope(key)}>{key}</button>)}</div>
        <label className="studio-input"><Search size={15}/><input type="search" aria-label="搜索 Agent" placeholder="搜索 Agent 或设备"
          value={query} onChange={e=>setQuery(e.target.value)}/>{query&&<button aria-label="清空搜索" onClick={()=>setQuery("")}><X size={14}/></button>}</label>
      </div>
      <div className={`agent-mgr-list${compact ? " compact" : ""}`}>
        {!shown.length&&<div className="fleet-no-host">没有匹配的 Agent</div>}
        {shown.map((g) => {
          const visible = !hiddenSet.has(g.type);
          return (
            <div key={g.type} className={`agent-mgr-row${visible ? "" : " is-hidden"}`}>
              <AgentIcon type={g.type} size={29}/>
              <div className="manager-name"><b className="truncate">{g.meta.name}</b>
                <small className="truncate">{g.hosts.map(h=>h.node.displayName).join(" · ") || g.meta.vendor}</small>
              </div>
              <span className="manager-can">{g.hosts.some(h=>h.node.online && h.adapter.capabilities.l2Dispatch)?"可派发":g.online?"仅监控":g.installed?"设备离线":"未安装"}</span>
              <button className={"switch"+(visible?" on":"")} aria-label={"显示 "+g.meta.name} aria-pressed={visible}
                onClick={()=>void setAgentVisible(g.type,!visible)}/>
            </div>
          );
        })}
      </div>
      <div className="manager-tools"><span>已启用显示 {enabledCount} / {all.length}</span>
        <button onClick={showInstalledOnly}>仅显示已安装</button>
        <button onClick={showAll} disabled={!hiddenSet.size}>全部显示</button>
      </div>
    </div>
  );
}

export function AgentManagerModal({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const before=document.activeElement;
    ref.current?.querySelector("input")?.focus();
    return ()=>{if(before instanceof HTMLElement)before.focus()};
  },[]);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div ref={ref} className="modal manager-modal" role="dialog" aria-modal="true" aria-label="管理 Agent"
        onClick={e=>e.stopPropagation()} onKeyDown={e=>{
          if(e.key==="Escape"){e.preventDefault();onClose()}
          if(e.key==="Tab"){
            const items=ref.current?.querySelectorAll<HTMLElement>("button:enabled, input");
            if(!items?.length)return;
            const end=items[items.length-1],start=items[0];
            if(e.shiftKey&&document.activeElement===start){e.preventDefault();end.focus()}
            if(!e.shiftKey&&document.activeElement===end){e.preventDefault();start.focus()}
          }
        }}>
        <div className="modal-head">
          <div><div className="modal-title">管理 Agent</div><small>隐藏后将从工作室和派发列表移除，正在运行的任务会继续。</small></div>
          <button className="btn ghost icon sm" aria-label="关闭" onClick={onClose}>
            <X />
          </button>
        </div>
        <div className="modal-body">
          <AgentManagerList compact />
        </div>
        <div className="modal-foot">
          <button className="btn primary" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </div>
  );
}
