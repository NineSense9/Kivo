import { useCallback, useEffect, useState } from "react";
import { BatteryMedium, ChevronDown, ChevronUp, RefreshCw, Timer, Wallet } from "lucide-react";
import { useKivo } from "../lib/store";
import type { AgentGroup } from "../lib/aggregate";
import type { AgentQuota, QuotaItem } from "../lib/types";

function untilText(iso?: string): string | undefined {
  if (!iso) return undefined;
  const ms = Date.parse(iso) - Date.now();
  if (!Number.isFinite(ms)) return undefined;
  if (ms <= 0) return "即将重置";
  const h = ms / 3600_000;
  if (h < 1) return `${Math.max(1, Math.round(ms / 60_000))} 分钟后重置`;
  if (h < 48) return `${h < 10 ? h.toFixed(1) : Math.round(h)} 小时后重置`;
  return `${Math.round(h / 24)} 天后重置`;
}

function tone(f?: number): string {
  if (f === undefined) return "var(--brand-2)";
  if (f > 0.5) return "var(--ok)";
  if (f > 0.2) return "var(--warn)";
  return "var(--err)";
}

function QuotaRow({ item }: { item: QuotaItem }) {
  const f = item.remainingFraction;
  const isBalance = f === undefined && item.remaining !== undefined;
  return (
    <div className="quota-row">
      <div className="row-between" style={{ gap: 10 }}>
        <span className="quota-label truncate" title={item.label}>
          {item.label}
        </span>
        {isBalance ? (
          <span className="quota-value num">
            {item.unit && item.unit.length <= 1 ? item.unit : ""}
            {item.remaining!.toFixed(2)}
            {item.unit && item.unit.length > 1 ? ` ${item.unit}` : ""}
          </span>
        ) : (
          <span className="quota-value num" style={{ color: tone(f) }}>
            {f !== undefined ? `${Math.round(f * 100)}%` : "—"}
            {item.remaining !== undefined && item.total !== undefined && (
              <small>
                {" "}
                {Math.round(item.remaining)}/{Math.round(item.total)}
              </small>
            )}
          </span>
        )}
      </div>
      {!isBalance && (
        <div className="quota-bar">
          <i style={{ width: `${Math.max(2, (f ?? 0) * 100)}%`, background: tone(f) }} />
        </div>
      )}
      <div className="quota-meta">
        {untilText(item.resetAt) && (
          <span className="hstack" style={{ gap: 4 }}>
            <Timer style={{ width: 12, height: 12 }} />
            {untilText(item.resetAt)}
          </span>
        )}
        {item.note && <span>{item.note}</span>}
      </div>
    </div>
  );
}

export function QuotaCard({ group }: { group: AgentGroup }) {
  const { fetchQuota } = useKivo();
  const host = group.hosts.find((h) => h.node.online) ?? group.hosts[0];
  const [quota, setQuota] = useState<AgentQuota | null>(null);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const load = useCallback(
    async (refresh = false) => {
      if (!host) return;
      setLoading(true);
      setQuota(await fetchQuota(host.node.nodeId, group.type, refresh));
      setLoading(false);
    },
    [fetchQuota, host?.node.nodeId, group.type]
  );

  useEffect(() => {
    setQuota(null);
    setExpanded(false);
    void load(false);
  }, [load]);

  if (!host) return null;
  const items = quota?.items ?? [];
  const shown = expanded ? items : items.slice(0, 6);
  const isBalance = items.length > 0 && items.every((i) => i.remainingFraction === undefined);

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div className="card-head">
        <div className="card-title">
          {isBalance ? <Wallet /> : <BatteryMedium />}
          剩余额度
          {quota?.plan && <span className="pill sm ok">{quota.plan}</span>}
          {quota?.account && <span className="card-sub" style={{ fontWeight: 600 }}>{quota.account}</span>}
        </div>
        <div className="hstack" style={{ gap: 8 }}>
          {quota && <span className="card-sub">来源 {quota.source}</span>}
          <button className="btn sm ghost icon" title="刷新额度" disabled={loading} onClick={() => void load(true)}>
            <RefreshCw className={loading ? "spin" : undefined} />
          </button>
        </div>
      </div>
      <div style={{ padding: "12px 20px 16px" }}>
        {loading && !quota ? (
          <div className="muted">正在读取额度…</div>
        ) : !quota ? (
          <div className="muted">该 Agent 暂不支持额度查询，或节点未连接。</div>
        ) : quota.error ? (
          <div className="muted">读取失败：{quota.error}</div>
        ) : items.length === 0 ? (
          <div className="muted">{quota.note ?? "暂无额度数据"}</div>
        ) : (
          <>
            <div className="quota-grid">
              {shown.map((it) => (
                <QuotaRow key={it.label} item={it} />
              ))}
            </div>
            {items.length > 6 && (
              <button className="btn sm ghost" style={{ marginTop: 10 }} onClick={() => setExpanded((e) => !e)}>
                {expanded ? <ChevronUp /> : <ChevronDown />}
                {expanded ? "收起" : `展开全部 ${items.length} 项`}
              </button>
            )}
            {quota.note && <div className="dim" style={{ fontSize: 12, marginTop: 10 }}>{quota.note}</div>}
          </>
        )}
      </div>
    </div>
  );
}
