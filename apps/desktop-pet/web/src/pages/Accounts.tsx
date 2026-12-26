import { useEffect, useState } from "react";
import { ChevronRight, RefreshCw } from "lucide-react";
import { AgentIcon } from "../components/ui";
import { Head, Filter } from "../components/Desk";
import { agentMeta } from "../lib/agents";
import { useKivo } from "../lib/store";
import { relTime } from "../lib/format";
import { fetchSharedQuota, getCachedQuota } from "../lib/quotaCache";
import { unifyAgentQuotas } from "../lib/quotaUnify";
import type { AgentQuota } from "../lib/types";
import type { StudioProps } from "../lib/studio";

export function AccountsSection({
  groups,
  navigate,
  deviceFilter,
  refreshSeed = 0,
}: StudioProps & { deviceFilter?: string; refreshSeed?: number }) {
  const { nodes, pairedDevices, settings, fetchQuota } = useKivo();
  const [internalId, choose] = useState("");
  const id = deviceFilter !== undefined ? deviceFilter : internalId;
  const refresh = refreshSeed;

  const rows = groups.flatMap((g) =>
    g.hosts
      .filter(
        (h) =>
          (!id || h.node.nodeId === id) &&
          !pairedDevices.some((p) => p.nodeId === h.node.nodeId && p.status === "revoked"),
      )
      .map((h) => ({ type: g.type, node: h.node })),
  );

  const key = (r: (typeof rows)[number]) => JSON.stringify([r.type, r.node.nodeId]);
  const signature = JSON.stringify(rows.map((r) => [key(r), r.node.online]));
  const [results, put] = useState<Record<string, AgentQuota | null>>(() => {
    const init: Record<string, AgentQuota | null> = {};
    for (const r of rows) {
      const cached = getCachedQuota(r.node.nodeId, r.type);
      if (cached !== undefined) init[key(r)] = cached;
    }
    return init;
  });

  useEffect(() => {
    let active = true;
    const seed: Record<string, AgentQuota | null> = {};
    for (const r of rows) {
      const cached = getCachedQuota(r.node.nodeId, r.type);
      if (cached !== undefined) seed[key(r)] = cached;
    }
    put((old) => ({ ...seed, ...old }));
    for (const r of rows.filter((x) => x.node.online)) {
      void fetchSharedQuota(fetchQuota, r.node.nodeId, r.type, refresh > 0)
        .catch(() => null)
        .then((q) => {
          if (active) put((old) => ({ ...old, [key(r)]: q || null }));
        });
    }
    return () => {
      active = false;
    };
  }, [signature, refresh, fetchQuota]);

  const present = rows.filter((r) => r.node.online && results[key(r)]?.items?.length);
  const unified = unifyAgentQuotas(
    present.map((r) => ({ type: r.type, node: r.node, quota: results[key(r)]! })),
  );
  const low = unified.filter((g) =>
    g.primaryQuota.items.some((x) => x.remainingFraction != null && x.remainingFraction * 100 < settings.lowQuota),
  );
  const absent = rows.filter((r) => !present.includes(r));

  const types = [...new Set(unified.map((u) => u.type))].sort(
    (a, b) => unified.filter((u) => u.type === b).length - unified.filter((u) => u.type === a).length,
  );

  return (
    <div className="accounts-embedded">
      <div className="desk-meta" style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span>同一账号、同一重置周期在多台设备上报时自动合并，并以最新时间戳作为主进度条真相，滞后设备的旧读数折叠收进缓存备注。</span>
        {deviceFilter === undefined && (
          <div style={{ marginLeft: "auto" }}>
            <Filter
              value={id}
              set={choose}
              label="额度设备"
              all="全部设备"
              options={nodes.map((n) => [n.nodeId, n.displayName])}
            />
          </div>
        )}
      </div>
      <div className="balance-overview">
        {[
          [new Set(rows.map((x) => x.node.nodeId)).size, "设备"],
          [unified.length, "活跃账号组"],
          [low.length, "额度偏低"],
          [absent.length, "暂无数据"],
        ].map(([n, label]) => (
          <div key={label}>
            <small>{label}</small>
            <b>{n}</b>
          </div>
        ))}
      </div>
      <section className="quota-bento">
        {types.map((type) => {
          const cards = unified.filter((u) => u.type === type);
          return (
            <article className="desk-pane" key={type} data-multi={cards.length > 1}>
              <header>
                <AgentIcon type={type} size={26} />
                <b>{agentMeta(type).name}</b>
              </header>
              <div className="balance-grid">
                {cards.map((entry) => {
                  const q = entry.primaryQuota;
                  return (
                    <div key={entry.key} className="quota-unified-shell">
                      <button
                        type="button"
                        className="quota-unified-card"
                        onClick={() =>
                          navigate(
                            `/agent/${encodeURIComponent(type)}?node=${encodeURIComponent(entry.primaryNode.nodeId)}`,
                          )
                        }
                      >
                        <strong>
                          <span>{entry.primaryNode.displayName}</span>
                          {entry.allNodes.length > 1 && (
                            <span className="pill sm ok" style={{ marginLeft: "auto", marginRight: 6 }}>
                              已统一 {entry.allNodes.length} 台设备
                            </span>
                          )}
                          <ChevronRight size={14} />
                        </strong>
                        <small>
                          {q.plan || "当前套餐"}
                          {q.account ? ` · ${q.account[0]}•••` : ""}
                          {" · 最新 "}
                          {relTime(q.updatedAt)}
                        </small>
                        {q.items.map((x, j) => {
                          const n =
                            x.remainingFraction == null
                              ? null
                              : Math.min(100, Math.max(0, x.remainingFraction * 100));
                          return (
                            <div key={j} className="balance-unit" data-low={n != null && n < settings.lowQuota}>
                              <span>{x.label}</span>
                              {n == null ? (
                                <b>
                                  {x.remaining == null
                                    ? "—"
                                    : x.unit === "¥" || x.unit === "CNY"
                                      ? `¥${Number(x.remaining).toFixed(2)}`
                                      : `${x.remaining} ${x.unit || ""}`}
                                </b>
                              ) : (
                                <>
                                  <b>
                                    {Math.round(n)}% {n < settings.lowQuota && " · 偏低"}
                                  </b>
                                  <i>
                                    <i style={{ width: `${n}%` }} />
                                  </i>
                                </>
                              )}
                              {x.resetAt && (
                                <small>
                                  {new Date(x.resetAt).toLocaleString("zh-CN", {
                                    month: "2-digit",
                                    day: "2-digit",
                                    hour: "2-digit",
                                    minute: "2-digit",
                                  })}{" "}
                                  重置
                                </small>
                              )}
                            </div>
                          );
                        })}
                      </button>

                      {entry.staleSnapshots.length > 0 && (
                        <details className="quota-stale-box">
                          <summary>
                            其他设备缓存快照（{entry.staleSnapshots.length}）
                          </summary>
                          <div className="quota-stale-list">
                            {entry.staleSnapshots.map((s) => (
                              <span key={s.nodeId} className="quota-stale-row">
                                <b>{s.displayName}</b>
                                <span>{s.summary}</span>
                                <small>{relTime(s.updatedAt)}（滞后缓存）</small>
                              </span>
                            ))}
                          </div>
                        </details>
                      )}
                    </div>
                  );
                })}
              </div>
            </article>
          );
        })}
      </section>
      {!!absent.length && (
        <details className="quota-muted">
          <summary>未上报与离线 · {absent.length}</summary>
          {absent.map((r) => (
            <span key={key(r)} className="tag">
              {agentMeta(r.type).name} · {r.node.displayName} ·{" "}
              {!r.node.online
                ? "离线"
                : results[key(r)] === undefined
                  ? "查询中"
                  : !results[key(r)] || results[key(r)]?.error
                    ? "查询失败"
                    : "未上报"}
            </span>
          ))}
        </details>
      )}
      {!rows.length && <div className="desk-empty">未找到可见的客户端</div>}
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

export function Accounts({ groups, navigate }: StudioProps) {
  const [refresh, all] = useState(0);
  return (
    <div className="page-inner workdesk">
      <Head title="账号与额度">
        <button className="btn sm" onClick={() => all((n) => n + 1)}>
          <RefreshCw />
          刷新全部额度
        </button>
      </Head>
      <AccountsSection groups={groups} navigate={navigate} refreshSeed={refresh} />
    </div>
  );
}
