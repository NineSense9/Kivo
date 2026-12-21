import { useEffect, useState } from "react";
import { ArrowUpRight, ChartNoAxesColumn } from "lucide-react";
import type { AgentGroup } from "../lib/aggregate";
import { useKivo } from "../lib/store";
import type { AgentQuota } from "../lib/types";
import { AgentIcon } from "./ui";

export function useFirstQuota(nodeId:string, type:string, online=true) {
  const { fetchQuota } = useKivo();
  const [quota, setQuota] = useState<AgentQuota | null | undefined>();
  useEffect(() => {
    if (!online) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const q = await fetchQuota(nodeId, type);
      if (disposed) return;
      setQuota(q);
      timer = setTimeout(poll, 60_000);
    };
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [fetchQuota, nodeId, type, online]);
  const item = quota?.items.find(i => i.remainingFraction != null || i.remaining != null);
  const pct = item?.remainingFraction == null ? null : Math.max(0, Math.min(100, Math.round(item.remainingFraction * 100)));
  const value = pct != null ? pct + "%" : item?.remaining != null ?
    (item.unit === "¥" || item.unit === "$" ? item.unit + item.remaining.toFixed(2) :
      item.remaining + (item.unit ?? "")) : "—";
  return {item,pct,value,quota};
}

function QuotaEntry({ group, nodeId, name, open }: {
  group: AgentGroup; nodeId: string; name: string; open: () => void;
}) {
  const {item,pct,value,quota}=useFirstQuota(nodeId,group.type);
  return (
    <button className="quota-entry" onClick={open} title={[group.meta.name, name, item?.label,
      item?.resetAt ? "重置 " + new Date(item.resetAt).toLocaleString() : quota?.note,
      quota?.updatedAt ? "更新 " + new Date(quota.updatedAt).toLocaleString() : ""].filter(Boolean).join(" · ")}>
      <span className="quota-name"><AgentIcon type={group.type} size={20}/><b className="truncate">{group.meta.name}</b><ArrowUpRight /></span>
      <span className="quota-value"><span className="truncate">{item?.label ?? (quota === undefined ? "读取中…" : quota?.error ? "读取失败" : "未上报")}</span>
        <strong>{value}</strong>
      </span>
      {pct !== null && <span className="quota-track"><i style={{ width: pct + "%", background: pct < 15 ? "var(--warn)" : group.meta.accent }}/></span>}
      <small className="truncate">{name}</small>
    </button>
  );
}

export function QuotaStrip({ groups, nodeId, navigate }: {
  groups: AgentGroup[]; nodeId: string; navigate: (path: string) => void;
}) {
  const entries = groups.flatMap(g => g.hosts.filter(h => h.node.online && (!nodeId || h.node.nodeId === nodeId))
    .map(h => ({ group: g, node: h.node })));
  if (!entries.length) return null;
  return (
    <section className="quota-section">
      <h2><ChartNoAxesColumn />可用额度<small>按在线设备显示首项可用数据</small></h2>
      <div className="quota-strip">{entries.map(({group, node}) => <QuotaEntry
        key={JSON.stringify([node.nodeId, group.type])} group={group} nodeId={node.nodeId} name={node.displayName}
        open={() => navigate("/agent/" + group.type + "?node=" + encodeURIComponent(node.nodeId))} />)}</div>
    </section>
  );
}
