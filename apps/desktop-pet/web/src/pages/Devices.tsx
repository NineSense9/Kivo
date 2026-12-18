import { useEffect, useState } from "react";
import { Cloud, Copy, Link2, Plus, RotateCcw, ShieldCheck, ShieldOff, Wifi } from "lucide-react";
import { AgentIcon, OsIcon, StateDot, useToast } from "../components/ui";
import { relTime } from "../lib/format";
import { useKivo } from "../lib/store";

const TIER_LABEL = { observer: "只读观察", copilot: "半托管", autopilot: "全托管" } as const;

export function Devices() {
  const { nodes, localNodeId, policy, settings, serverInfo, getLocalUplink, pairLocalNode, link } = useKivo();
  const [toast, showToast] = useToast();
  const [tab, setTab] = useState<"gui" | "win" | "unix" | "docker">("gui");
  const [nodeName, setNodeName] = useState("");
  const [pairToken, setPairToken] = useState("");
  const [targetCloud, setTargetCloud] = useState("");
  const [currentUplink, setCurrentUplink] = useState<{ cloudUrl: string; displayName: string; cloudConnected: boolean } | null>(null);
  const [pairing, setPairing] = useState(false);

  useEffect(() => {
    void getLocalUplink().then((u) => {
      if (u) {
        setCurrentUplink(u);
        setNodeName((prev) => prev || u.displayName);
      }
    });
  }, [getLocalUplink, link.local, link.cloud]);

  const primaryLanUrl = serverInfo?.lanUrls?.[0] ?? settings.cloudUrl;
  const wsEndpoint = `${primaryLanUrl.replace(/^http/, "ws").replace(/\/+$/, "")}/ws/node`;
  const tokenLineWin = pairToken.trim() ? `\n$env:KIVO_CLOUD_TOKEN="${pairToken.trim()}"` : "";
  const tokenLineUnix = pairToken.trim() ? ` \\\n  KIVO_CLOUD_TOKEN="${pairToken.trim()}"` : "";

  const cmds: Record<"win" | "unix" | "docker", string> = {
    win: `$env:KIVO_CLOUD_URL="${wsEndpoint}"\n$env:KIVO_NODE_NAME="${nodeName || "Windows-PC"}"${tokenLineWin}\nnpm run dev:daemon`,
    unix: `KIVO_CLOUD_URL="${wsEndpoint}" \\\n  KIVO_NODE_NAME="${nodeName || "MacBook"}"${tokenLineUnix} \\\n  npm run dev:daemon`,
    docker: `git clone https://github.com/NineSense9/Kivo.git && cd Kivo\ncp deploy/.env.example deploy/.env\ndocker compose -f deploy/docker-compose.yml up -d --build`,
  };

  const doPair = async (urlToPair: string) => {
    if (!urlToPair.trim()) return;
    setPairing(true);
    const ok = await pairLocalNode({
      cloudUrl: urlToPair,
      cloudToken: pairToken,
      displayName: nodeName,
    });
    setPairing(false);
    showToast(ok ? `已切换到主控 ${urlToPair}（重启自动保持）` : "配对失败，请确认地址可访问");
    setTimeout(() => {
      void getLocalUplink().then((u) => u && setCurrentUplink(u));
    }, 800);
  };

  return (
    <div className="page-inner">
      <div className="page-head">
        <div>
          <div className="page-title">设备与多机部署</div>
          <div className="page-desc">每台运行 Kivo 的电脑都会实时同步到这里。设备离线时派给它的任务会排队，上线后自动执行。</div>
        </div>
        <div className="page-actions">
          {serverInfo?.lanUrls && serverInfo.lanUrls.length > 0 && (
            <button
              className="btn sm"
              onClick={() => {
                void navigator.clipboard?.writeText(primaryLanUrl);
                showToast(`已复制本机主控地址：${primaryLanUrl}`);
              }}
              title="复制给局域网内其他电脑上的 Kivo 填入即可配对"
            >
              <Wifi />
              本机主控：{primaryLanUrl.replace(/^http:\/\//, "")}
              <Copy style={{ width: 12, height: 12 }} />
            </button>
          )}
          {serverInfo?.uiHosted && (
            <span className="pill ok">
              <Cloud style={{ width: 13, height: 13 }} />
              Web 控制台已就绪
            </span>
          )}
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
          <div className="hstack" style={{ gap: 10 }}>
            <span className="dev-icon" style={{ width: 42, height: 42 }}>
              <Plus />
            </span>
            <div>
              <div style={{ fontWeight: 800, fontSize: 15 }}>多机配对 / 接入主控</div>
              <div className="muted" style={{ fontSize: 12 }}>免命令行配对，或复制 CLI / Docker 命令</div>
            </div>
          </div>

          <div className="tl-tabs" role="tablist">
            <button className={`tl-tab${tab === "gui" ? " on" : ""}`} onClick={() => setTab("gui")}>一键配对</button>
            <button className={`tl-tab${tab === "win" ? " on" : ""}`} onClick={() => setTab("win")}>Windows</button>
            <button className={`tl-tab${tab === "unix" ? " on" : ""}`} onClick={() => setTab("unix")}>Mac / Linux</button>
            <button className={`tl-tab${tab === "docker" ? " on" : ""}`} onClick={() => setTab("docker")}>Docker</button>
          </div>

          {tab === "gui" ? (
            <div className="stack" style={{ gap: 8 }}>
              <div className="muted" style={{ fontSize: 12, lineHeight: 1.55 }}>
                在<b>另一台电脑</b>安装并打开 Kivo 后，把主电脑右上角的<b>主控地址</b>（或你的云端 VPS 地址）贴到下面点配对，两台机器 1 秒互通：
              </div>
              <input
                className="input mono"
                placeholder={`例如 ${primaryLanUrl}`}
                value={targetCloud}
                onChange={(e) => setTargetCloud(e.target.value)}
              />
              <div className="grid g-2" style={{ gap: 8 }}>
                <input className="input" placeholder="本机昵称（如 笔记本）" value={nodeName} onChange={(e) => setNodeName(e.target.value)} />
                <input className="input mono" type="password" placeholder="配对 Token（可选）" value={pairToken} onChange={(e) => setPairToken(e.target.value)} />
              </div>
              <div className="hstack" style={{ gap: 8 }}>
                <button className="btn sm primary grow" disabled={pairing || !targetCloud.trim()} onClick={() => void doPair(targetCloud)}>
                  <Link2 />
                  {pairing ? "连接中…" : "立即配对上线"}
                </button>
                {currentUplink?.cloudUrl && !currentUplink.cloudUrl.includes("127.0.0.1") && (
                  <button className="btn sm ghost" onClick={() => void doPair("http://127.0.0.1:4730")} title="切回本机独立运行">
                    <RotateCcw />
                    切回本机
                  </button>
                )}
              </div>
              {currentUplink?.cloudUrl && (
                <div className="dim mono truncate" style={{ fontSize: 11 }}>
                  当前节点上行：{currentUplink.cloudUrl}
                </div>
              )}
            </div>
          ) : (
            <>
              {tab !== "docker" && (
                <div className="grid g-2" style={{ gap: 8 }}>
                  <input className="input" placeholder="设备名（如 公司 Mac）" value={nodeName} onChange={(e) => setNodeName(e.target.value)} />
                  <input className="input mono" type="password" placeholder="配对 Token（可选）" value={pairToken} onChange={(e) => setPairToken(e.target.value)} />
                </div>
              )}
              <div className="code">{cmds[tab]}</div>
              <button
                className="btn sm primary"
                onClick={() => {
                  void navigator.clipboard?.writeText(cmds[tab]);
                  showToast("命令已复制到剪贴板");
                }}
              >
                <Copy />
                复制命令
              </button>
            </>
          )}
        </div>
      </div>
      {toast}
    </div>
  );
}
