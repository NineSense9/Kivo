import { useEffect, useState } from "react";
import { ChevronRight, RefreshCw } from "lucide-react";
import { AgentIcon } from "../components/ui";
import { Head, Filter } from "../components/Desk";
import { agentMeta } from "../lib/agents";
import { useKivo } from "../lib/store";
import { relTime } from "../lib/format";
import type { AgentQuota, MachineNode } from "../lib/types";
import type { StudioProps } from "../lib/studio";

function Account({
  type,
  node,
  refresh,
  navigate,
}: {
  type: string;
  node: MachineNode;
  refresh: number;
  navigate: StudioProps["navigate"];
}) {
  const { fetchQuota, settings } = useKivo();
  const [q, show] = useState<AgentQuota | null>(),
    [tick, poll] = useState(0);
  useEffect(() => {
    if (!node.online) return;
    let live = true;
    show(undefined);
    void fetchQuota(node.nodeId, type, !!(tick || refresh)).then((r) => {
      if (live) show(r);
    });
    return () => {
      live = false;
    };
  }, [node.online, node.nodeId, type, fetchQuota, tick, refresh]);
  const name = agentMeta(type).name;
  return (
    <section className="account-line">
      <div className="account-name">
        <AgentIcon type={type} size={30} />
        <div>
          <b>{name}</b>
          <small>
            {node.displayName} · {node.online ? q?.plan || "未上报套餐" : "离线"}
          </small>
          {node.online && q?.account && <small>账号 {q.account.slice(0, 1)}••••</small>}
        </div>
      </div>
      <div>
        {node.online && q?.items?.length ? (
          q.items.map((x, i) => {
            const n =
              x.remainingFraction == null
                ? null
                : Math.min(100, Math.max(0, Math.round(100 * x.remainingFraction)));
            return (
              <div key={i} className="balance">
                <span title={x.label} className="truncate">
                  {x.label}
                </span>
                <i>
                  {n != null && (
                    <i
                      style={{ width: n + "%", background: n < settings.lowQuota ? "var(--warn)" : "var(--run)" }}
                    />
                  )}
                </i>
                <b>{n == null ? (x.remaining != null ? x.remaining + " " + (x.unit || "") : "—") : n + "%"}</b>
                <small>
                  {x.resetAt
                    ? new Date(x.resetAt).toLocaleString("zh-CN", {
                        month: "2-digit",
                        day: "2-digit",
                        hour: "2-digit",
                        minute: "2-digit",
                      })
                    : "—"}
                </small>
              </div>
            );
          })
        ) : (
          <small>
            {!node.online
              ? "离线，无法查询"
              : q === undefined
                ? "正在查询…"
                : !q || q.error
                  ? "查询失败"
                  : "未上报额度"}
          </small>
        )}
      </div>
      <div className="desk-tools">
        <small>{node.online ? relTime(q?.updatedAt) : "—"}</small>
        <button title="刷新额度" disabled={!node.online || q === undefined} onClick={() => poll((v) => v + 1)}>
          <RefreshCw size={14} />
        </button>
        <button
          title="查看对应设备上的 Agent"
          onClick={() =>
            navigate("/agent/" + encodeURIComponent(type) + "?node=" + encodeURIComponent(node.nodeId))
          }
        >
          <ChevronRight size={15} />
        </button>
      </div>
    </section>
  );
}
export function Accounts({ groups, navigate }: StudioProps) {
  const { nodes, pairedDevices } = useKivo();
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
      <div className="desk-pane account-panel">
        {rows.map((r) => (
          <Account key={JSON.stringify([r.node.nodeId, r.type])} {...r} refresh={refresh} navigate={navigate} />
        ))}
        {!rows.length && <div className="desk-empty">未找到可见的客户端</div>}
      </div>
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
