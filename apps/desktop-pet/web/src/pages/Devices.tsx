import { Copy, Plus, ShieldCheck, ShieldOff } from "lucide-react";
import { AgentIcon, OsIcon, StateDot, useToast } from "../components/ui";
import { relTime } from "../lib/format";
import { useKivo } from "../lib/store";

const TIER_LABEL = { observer: "只读观察", copilot: "半托管", autopilot: "全托管" } as const;

export function Devices() {
  const { nodes, localNodeId, policy, settings } = useKivo();
  const [toast, showToast] = useToast();
  const cmd = `$env:KIVO_CLOUD_URL="${settings.cloudUrl.replace(/^http/, "ws")}/ws/node"\n$env:KIVO_NODE_NAME="我的笔记本"\nnpm run dev:daemon`;

  return (
    <div className="page-inner">
      <div className="page-head">
        <div>
          <div className="page-title">设备</div>
          <div className="page-desc">每台运行 Kivo 节点的电脑都会出现在这里。设备离线时派给它的任务会排队，上线后自动执行。</div>
        </div>
      </div>

      <div className="grid g-3">
        {nodes.map((n) => {
          const isLocal = n.nodeId === localNodeId;
          const running = n.sessions.filter((s) => s.state === "running" || s.state === "thinking").length;
          return (
            <div key={n.nodeId} className="card card-pad stack" style={{ gap: 14, opacity: n.online ? 1 : 0.72 }}>
              <div className="hstack" style={{ gap: 14 }}>
                <span className="dev-icon" style={{ width: 46, height: 46 }}>
                  <OsIcon platform={n.osPlatform} tags={n.tags} />
                  <span className={`dot ${n.online ? "ok" : "muted"}`} />
                </span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="hstack" style={{ gap: 8 }}>
                    <span style={{ fontWeight: 800, fontSize: 15 }} className="truncate">{n.displayName}</span>
                    {isLocal && <span className="pill sm ok">此电脑</span>}
                  </div>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {n.online ? "在线" : `离线 · 最后心跳 ${relTime(n.lastHeartbeatAt)}`} · {n.osPlatform} {n.arch}
                  </div>
                </div>
              </div>

              <div className="hstack" style={{ gap: 6, minHeight: 40 }}>
                {n.adapters.filter((a) => a.installed).map((a) => {
                  const st = n.sessions.find((s) => s.adapterType === a.type && (s.state === "running" || s.state === "thinking"))?.state;
                  return (
                    <span key={a.type} title={a.displayName} className="hstack" style={{ gap: 4, position: "relative" }}>
                      <AgentIcon type={a.type} size={30} />
                      <span style={{ position: "absolute", right: -2, bottom: -2 }}>
                        <StateDot state={n.online ? (st ?? "idle") : "offline"} />
                      </span>
                    </span>
                  );
                })}
                {n.adapters.filter((a) => a.installed).length === 0 && <span className="dim">未发现 Agent</span>}
              </div>

              <div className="divider" />
              <div className="row-between" style={{ fontSize: 12.5 }}>
                <span className="hstack muted" style={{ gap: 6 }}>
                  {n.online ? <ShieldCheck style={{ width: 15, height: 15, color: "var(--ok)" }} /> : <ShieldOff style={{ width: 15, height: 15 }} />}
                  {n.online ? `已允许访问 · ${policy ? TIER_LABEL[policy.tier] : "默认策略"}` : "无访问权限"}
                </span>
                <span className="muted num">
                  {running} 运行 / {n.sessions.length} 会话
                </span>
              </div>
            </div>
          );
        })}

        <div className="card card-pad stack" style={{ borderStyle: "dashed", gap: 12 }}>
          <div className="hstack" style={{ gap: 10 }}>
            <span className="dev-icon" style={{ width: 46, height: 46 }}>
              <Plus />
            </span>
            <div>
              <div style={{ fontWeight: 800, fontSize: 15 }}>连接新设备</div>
              <div className="muted" style={{ fontSize: 12 }}>在另一台电脑上运行 Kivo 节点</div>
            </div>
          </div>
          <div className="code">{cmd}</div>
          <button
            className="btn sm"
            onClick={() => {
              void navigator.clipboard?.writeText(cmd);
              showToast("命令已复制");
            }}
          >
            <Copy />
            复制命令
          </button>
        </div>
      </div>
      {toast}
    </div>
  );
}
