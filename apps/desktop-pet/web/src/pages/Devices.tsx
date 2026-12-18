import { useState } from "react";
import { Cloud, Copy, Plus, ShieldCheck, ShieldOff } from "lucide-react";
import { AgentIcon, OsIcon, StateDot, useToast } from "../components/ui";
import { relTime } from "../lib/format";
import { useKivo } from "../lib/store";

const TIER_LABEL = { observer: "只读观察", copilot: "半托管", autopilot: "全托管" } as const;

export function Devices() {
  const { nodes, localNodeId, policy, settings, serverInfo } = useKivo();
  const [toast, showToast] = useToast();
  const [tab, setTab] = useState<"win" | "unix" | "docker">("win");
  const [nodeName, setNodeName] = useState("我的笔记本");
  const [pairToken, setPairToken] = useState("");

  const wsEndpoint = `${settings.cloudUrl.replace(/^http/, "ws").replace(/\/+$/, "")}/ws/node`;
  const tokenLineWin = pairToken.trim() ? `\n$env:KIVO_CLOUD_TOKEN="${pairToken.trim()}"` : "";
  const tokenLineUnix = pairToken.trim() ? ` \\\n  KIVO_CLOUD_TOKEN="${pairToken.trim()}"` : "";

  const cmds: Record<typeof tab, string> = {
    win: `$env:KIVO_CLOUD_URL="${wsEndpoint}"\n$env:KIVO_NODE_NAME="${nodeName || "Windows-PC"}"${tokenLineWin}\nnpm run dev:daemon`,
    unix: `KIVO_CLOUD_URL="${wsEndpoint}" \\\n  KIVO_NODE_NAME="${nodeName || "MacBook"}"${tokenLineUnix} \\\n  npm run dev:daemon`,
    docker: `git clone https://github.com/NineSense9/Kivo.git && cd Kivo\ncp deploy/.env.example deploy/.env\ndocker compose -f deploy/docker-compose.yml up -d --build`,
  };

  const activeCmd = cmds[tab];

  return (
    <div className="page-inner">
      <div className="page-head">
        <div>
          <div className="page-title">设备与多机部署</div>
          <div className="page-desc">每台运行 Kivo 节点的电脑都会实时同步到这里。设备离线时派给它的任务会排队，上线后自动执行。</div>
        </div>
        {serverInfo?.uiHosted && (
          <div className="page-actions">
            <span className="pill ok">
              <Cloud style={{ width: 13, height: 13 }} />
              云端 Web 控制台已就绪
            </span>
          </div>
        )}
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

              <div className="hstack" style={{ gap: 6, minHeight: 40, flexWrap: "wrap" }}>
                {n.adapters.filter((a) => a.installed && !(settings.hiddenAgents ?? []).includes(a.type)).map((a) => {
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
                {n.adapters.filter((a) => a.installed && !(settings.hiddenAgents ?? []).includes(a.type)).length === 0 && <span className="dim">未开启任何 Agent</span>}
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
          <div className="row-between">
            <div className="hstack" style={{ gap: 10 }}>
              <span className="dev-icon" style={{ width: 42, height: 42 }}>
                <Plus />
              </span>
              <div>
                <div style={{ fontWeight: 800, fontSize: 15 }}>连接新设备 / 云端部署</div>
                <div className="muted" style={{ fontSize: 12 }}>自动带入当前云端地址，复制即可上线</div>
              </div>
            </div>
          </div>

          <div className="tl-tabs" role="tablist">
            <button className={`tl-tab${tab === "win" ? " on" : ""}`} onClick={() => setTab("win")}>Windows</button>
            <button className={`tl-tab${tab === "unix" ? " on" : ""}`} onClick={() => setTab("unix")}>macOS / Linux</button>
            <button className={`tl-tab${tab === "docker" ? " on" : ""}`} onClick={() => setTab("docker")}>Docker 云端</button>
          </div>

          {tab !== "docker" && (
            <div className="grid g-2" style={{ gap: 8 }}>
              <input className="input" placeholder="设备名（如 公司 Mac）" value={nodeName} onChange={(e) => setNodeName(e.target.value)} />
              <input className="input mono" type="password" placeholder="配对 Token（可选）" value={pairToken} onChange={(e) => setPairToken(e.target.value)} />
            </div>
          )}

          <div className="code">{activeCmd}</div>
          <button
            className="btn sm primary"
            onClick={() => {
              void navigator.clipboard?.writeText(activeCmd);
              showToast("命令已复制到剪贴板");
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
