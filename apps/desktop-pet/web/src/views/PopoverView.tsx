import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, LayoutDashboard, Laptop, MessageSquareText, MoreHorizontal, Phone, Server } from "lucide-react";
import { CallView } from "../components/CallView";
import { AgentIcon, KivoAvatar, TpsChip } from "../components/ui";
import { clusterMood, filterVisibleGroups, groupAgents } from "../lib/aggregate";
import { STATE_META } from "../lib/agents";
import { desktop } from "../lib/desktop";
import { useKivo } from "../lib/store";
import { hashQuery } from "../lib/router";

export function PopoverView() {
  const { nodes, settings, localNodeId, source, policy } = useKivo();
  const [mode, setMode] = useState<"card" | "call">(hashQuery().get("call") === "1" ? "call" : "card");
  const [expanded, setExpanded] = useState(false);
  const groups = filterVisibleGroups(groupAgents(nodes), settings.hiddenAgents);
  const connected = source !== "offline";
  const mood = clusterMood(groups, connected);
  const working = groups.filter((g) => g.active.length > 0);
  const approvals = nodes.reduce(
    (n, node) => n + node.pendingApprovals.filter((a) => a.status === "pending").length,
    0,
  );

  useEffect(() => {
    document.body.classList.add("is-transparent");
    const off = desktop?.onStartCall(() => setMode("call"));
    return () => off?.();
  }, []);

  const statusText =
    !connected ? "未连接" : approvals > 0 ? `${approvals} 项操作等你确认` : working.length > 0 ? `${working.length} 个 Agent 正在干活` : mood === "sleeping" ? "休息中" : "随时待命";
  const statusTone = !connected ? "muted" : approvals > 0 ? "warn" : working.length > 0 ? "run" : "ok";

  const open = (route: string) => {
    if (desktop) desktop.openConsole(route);
    else window.location.hash = route;
  };

  const shownNodes = expanded ? nodes : nodes.slice(0, 3);

  return (
    <div className="popover">
      <div className="pop-card">
        {mode === "call" ? (
          <CallView compact onClose={() => setMode("card")} />
        ) : (
          <>
            <div className="pop-head">
              <KivoAvatar mood={mood === "offline" ? "offline" : mood} size={64} shadow={false} />
              <div style={{ minWidth: 0 }}>
                <div className="pop-name">Kivo</div>
                <div className="pop-status">
                  <span className={`dot ${statusTone}`} />
                  {statusText}
                </div>
              </div>
            </div>

            <div className="pop-actions">
              <button className="pop-btn dial" onClick={() => setMode("call")}>
                <Phone />
                呼叫
              </button>
              <button className="pop-btn" onClick={() => open("/chat")}>
                <MessageSquareText />
                对话
              </button>
              <button className="pop-btn wide" onClick={() => open("/")}>
                <LayoutDashboard />
                打开 Agent 工作室
              </button>
            </div>

            <div className="pop-scroll">
              {working.length + approvals > 0 && <div className="pop-section">正在工作</div>}
              {groups
                .filter((g) => g.active.length > 0 || g.approvals.length > 0)
                .map((g) => (
                  <button key={g.type} className="pop-row" onClick={() => open(`/agent/${g.type}`)}>
                    <AgentIcon type={g.type} size={32} />
                    <span style={{ minWidth: 0 }}>
                      <span className="pop-row-title truncate" style={{ display: "block" }}>{g.meta.name}</span>
                      <span className="pop-row-sub truncate" style={{ display: "block" }}>
                        {g.state === "waiting_approval" ? g.approvals[0]?.title : (g.lead?.currentStep ?? STATE_META[g.state].label)}
                      </span>
                    </span>
                    {g.tokPerSec > 0 ? <TpsChip value={g.tokPerSec} /> : <span className={`pill sm ${STATE_META[g.state].tone}`}>{STATE_META[g.state].label}</span>}
                  </button>
                ))}

              <div className="pop-section">设备</div>
              {shownNodes.map((n) => {
                const isLocal = n.nodeId === localNodeId;
                const Icon = n.osPlatform === "linux" || n.tags.includes("server") ? Server : Laptop;
                const activeCount = n.sessions.filter((s) => s.state === "running" || s.state === "thinking").length;
                return (
                  <button key={n.nodeId} className="pop-row" onClick={() => open("/devices")}>
                    <span className="dev-icon" style={{ width: 32, height: 32, background: "transparent" }}>
                      <Icon />
                      <span className={`dot ${n.online ? "ok" : "muted"}`} style={{ borderColor: "#1c212c" }} />
                    </span>
                    <span style={{ minWidth: 0 }}>
                      <span className="pop-row-title truncate" style={{ display: "block" }}>{n.displayName}</span>
                      <span className="pop-row-sub truncate" style={{ display: "block" }}>
                        {isLocal ? "此电脑 · " : "关联设备 · "}
                        {n.online ? (activeCount > 0 ? `${activeCount} 个活跃会话` : `在线 · 空闲${policy ? "" : ""}`) : "离线"}
                      </span>
                    </span>
                    {isLocal ? <MoreHorizontal style={{ width: 18, height: 18, color: "var(--text-3)" }} /> : <span />}
                  </button>
                );
              })}
              {nodes.length > 3 && (
                <button className="pop-more" onClick={() => setExpanded((e) => !e)}>
                  {expanded ? <ChevronUp style={{ width: 16, height: 16 }} /> : <ChevronDown style={{ width: 16, height: 16 }} />}
                  {expanded ? "收起" : "展开显示"}
                </button>
              )}
              {nodes.length === 0 && <div className="pop-more">尚未连接任何设备</div>}
            </div>

            <div className="pop-foot">
              <span>{source === "demo" ? "演示数据" : source === "cloud" ? "对等协同" : source === "local" ? "本机模式" : "离线"}</span>
              <span className="num">Alt+K · v0.8.3</span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
