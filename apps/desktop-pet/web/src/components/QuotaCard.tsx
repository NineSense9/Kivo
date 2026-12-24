import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BatteryMedium, ChevronDown, ChevronUp, RefreshCw, Timer, Wallet } from "lucide-react";
import { useKivo } from "../lib/store";
import { relTime } from "../lib/format";
import { QUOTA_CACHE_TTL_MS, fetchSharedQuota, getCachedQuota, getCachedQuotaEntry, setCachedQuota } from "../lib/quotaCache";
import { unifyAgentQuotas, type StaleQuotaSnapshot } from "../lib/quotaUnify";
import type { AgentGroup } from "../lib/aggregate";
import type { AgentQuota, QuotaItem } from "../lib/types";

const QUOTA_POLL_MS = QUOTA_CACHE_TTL_MS;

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

function QuotaCardSurface({
  titleHost,
  quota,
  loading,
  initialPending,
  staleSnapshots = [],
  unifiedCount = 1,
}: {
  titleHost: string;
  quota: AgentQuota | null;
  loading: boolean;
  initialPending: boolean;
  staleSnapshots?: StaleQuotaSnapshot[];
  unifiedCount?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const items = quota?.items ?? [];
  const shown = expanded ? items : items.slice(0, 6);
  const isBalance = items.length > 0 && items.every((i) => i.remainingFraction === undefined);

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div className="card-head">
        <div className="card-title">
          {isBalance ? <Wallet /> : <BatteryMedium />}
          剩余额度
          <span className="card-sub">{titleHost}</span>
          {unifiedCount > 1 && <span className="pill sm ok">已统一 {unifiedCount} 台设备</span>}
          {quota?.plan && <span className="pill sm ok">{quota.plan}</span>}
          {quota?.account && (
            <span className="card-sub" style={{ fontWeight: 600 }}>
              {quota.account}
            </span>
          )}
        </div>
        <div className="hstack" style={{ gap: 8 }}>
          {quota && (
            <span className="card-sub">
              {quota.updatedAt ? `最新 ${relTime(quota.updatedAt)} · ` : ""}来源 {quota.source}
            </span>
          )}
          {loading && <RefreshCw size={13} className="spin" />}
        </div>
      </div>
      <div style={{ padding: "12px 20px 16px" }}>
        {initialPending && !quota ? (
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
            {staleSnapshots.length > 0 && (
              <details className="quota-stale-box" style={{ marginTop: 12 }}>
                <summary>其他设备缓存快照（{staleSnapshots.length}）</summary>
                <div className="quota-stale-list">
                  {staleSnapshots.map((s) => (
                    <span key={s.nodeId} className="quota-stale-row">
                      <b>{s.displayName}</b>
                      <span>{s.summary}</span>
                      <small>{relTime(s.updatedAt)}（滞后缓存）</small>
                    </span>
                  ))}
                </div>
              </details>
            )}
            {quota.note && (
              <div className="dim" style={{ fontSize: 12, marginTop: 10 }}>
                {quota.note}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function UnifiedQuotaStrip({ group }: { group: AgentGroup }) {
  const { fetchQuota } = useKivo();
  const hostIds = group.hosts.map((h) => h.node.nodeId);
  const sig = hostIds.join("|");
  const [map, setMap] = useState<Record<string, AgentQuota | null>>(() => {
    const init: Record<string, AgentQuota | null> = {};
    for (const id of hostIds) {
      const c = getCachedQuota(id, group.type);
      if (c !== undefined) init[id] = c;
    }
    return init;
  });
  const [loading, setLoading] = useState(false);

  const fetchRef = useRef(fetchQuota);
  fetchRef.current = fetchQuota;

  useEffect(() => {
    let alive = true;
    // Immediately hydrate any shared cache values (e.g. already loaded in Accounts page)
    setMap((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const h of group.hosts) {
        const c = getCachedQuota(h.node.nodeId, group.type);
        if (c !== undefined && next[h.node.nodeId] !== c) {
          next[h.node.nodeId] = c;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    const loadAll = async (silent: boolean) => {
      if (!silent) setLoading(true);
      await Promise.all(
        group.hosts.map(async (h) => {
          const id = h.node.nodeId;
          const q = await fetchSharedQuota(fetchRef.current, id, group.type, false).catch(() => null);
          if (!alive) return;
          setMap((prev) => ({ ...prev, [id]: q ?? prev[id] ?? null }));
        }),
      );
      if (alive && !silent) setLoading(false);
    };
    void loadAll(false);
    const iv = setInterval(() => void loadAll(true), QUOTA_POLL_MS);
    return () => {
      alive = false;
      clearInterval(iv);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, group.type]);

  const validReadings = useMemo(
    () =>
      group.hosts
        .filter((h) => map[h.node.nodeId]?.items?.length)
        .map((h) => ({ type: group.type, node: h.node, quota: map[h.node.nodeId]! })),
    [group.hosts, group.type, map],
  );

  const unified = useMemo(() => unifyAgentQuotas(validReadings), [validReadings]);

  if (unified.length > 0) {
    return (
      <div className="compare-quota">
        {unified.map((u) => (
          <QuotaCardSurface
            key={u.key}
            titleHost={u.primaryNode.displayName}
            quota={u.primaryQuota}
            loading={loading}
            initialPending={false}
            staleSnapshots={u.staleSnapshots}
            unifiedCount={u.allNodes.length}
          />
        ))}
      </div>
    );
  }

  return (
    <div className="compare-quota">
      {group.hosts.map((h) => (
        <QuotaCard key={h.node.nodeId} group={group} nodeId={h.node.nodeId} />
      ))}
    </div>
  );
}

export function QuotaCard({ group, nodeId }: { group: AgentGroup; nodeId?: string }) {
  const { fetchQuota } = useKivo();
  const host = nodeId
    ? group.hosts.find((h) => h.node.nodeId === nodeId)
    : group.hosts.find((h) => h.node.online) ?? group.hosts[0];
  const hostNodeId = host?.node.nodeId;

  const [quota, setQuota] = useState<AgentQuota | null>(() => (hostNodeId ? (getCachedQuota(hostNodeId, group.type) ?? null) : null));
  const [loading, setLoading] = useState(false);
  const [initialPending, setInitialPending] = useState(() => Boolean(hostNodeId && getCachedQuotaEntry(hostNodeId, group.type) === undefined));

  const fetchQuotaRef = useRef(fetchQuota);
  fetchQuotaRef.current = fetchQuota;
  const reqSeqRef = useRef(0);

  const load = useCallback(
    async (refresh = false, silent = false) => {
      if (!hostNodeId) return;
      const seq = ++reqSeqRef.current;
      if (!silent) setLoading(true);
      const next = await fetchSharedQuota(fetchQuotaRef.current, hostNodeId, group.type, refresh);
      if (seq !== reqSeqRef.current) return;
      if (next) {
        setCachedQuota(hostNodeId, group.type, next);
        setQuota(next);
      } else if (!silent && getCachedQuotaEntry(hostNodeId, group.type) === undefined) {
        setQuota(null);
      }
      setInitialPending(false);
      if (!silent) setLoading(false);
    },
    [hostNodeId, group.type],
  );

  useEffect(() => {
    if (!hostNodeId) return;
    const cached = getCachedQuotaEntry(hostNodeId, group.type);
    if (cached) {
      setQuota(cached.quota);
      setInitialPending(false);
      if (Date.now() - cached.at >= QUOTA_POLL_MS) {
        void load(false, true);
      }
    } else {
      setQuota(null);
      setInitialPending(true);
      void load(false, true);
    }

    const timer = setInterval(() => {
      void load(false, true);
    }, QUOTA_POLL_MS);
    return () => clearInterval(timer);
  }, [hostNodeId, group.type, load]);

  if (!host) return null;
  return (
    <QuotaCardSurface
      titleHost={host.node.displayName}
      quota={quota}
      loading={loading}
      initialPending={initialPending}
    />
  );
}
