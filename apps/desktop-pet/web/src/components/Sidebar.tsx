import type { ReactNode } from "react";
import {
  BellRing,
  Cpu,
  Hexagon,
  LayoutDashboard,
  MessageSquareText,
  MonitorSmartphone,
  Send,
  Settings2,
  ShieldCheck,
  ShieldHalf,
  SlidersHorizontal,
} from "lucide-react";
import { AgentBot, AgentIcon, GlowDot, KivoAvatar, StateDot } from "./ui";
import type { AgentGroup } from "../lib/aggregate";
import { STATE_META } from "../lib/agents";
import { relTime } from "../lib/format";
import { useKivo } from "../lib/store";

interface SidebarProps {
  route: string[];
  navigate: (path: string) => void;
  groups: AgentGroup[];
  hiddenCount: number;
  approvals: number;
  onManageAgents: () => void;
}

export function Sidebar({ route, navigate, groups, hiddenCount, approvals, onManageAgents }: SidebarProps) {
  const { settings, nodes, hives, source, link } = useKivo();
  const page = route[0] ?? "";
  const activeAgent = page === "agent" ? route[1] : undefined;
  const working = groups.filter((g) => g.active.length > 0).length;
  const online = nodes.filter((n) => n.online).length;
  const buzzingWorkers = hives.reduce(
    (sum, h) => sum + h.workers.filter((w) => w.status === "running").length,
    0
  );

  const item = (path: string, label: string, icon: ReactNode, badge?: ReactNode) => (
    <button className={`nav-item${page === path ? " active" : ""}`} onClick={() => navigate(`/${path}`)}>
      {icon}
      <span className="grow">{label}</span>
      {badge}
    </button>
  );

  const linkLabel =
    source === "cloud"
      ? "已连接云端控制面"
      : source === "local"
        ? "已连接本机节点"
        : source === "demo"
          ? "演示模式"
          : "未连接";
  const linkTone = source === "cloud" || source === "local" ? "ok" : source === "demo" ? "warn" : "err";

  return (
    <aside className="sidebar">
      <div className="sb-brand">
        <KivoAvatar mood={working > 0 ? "running" : "idle"} size={34} shadow={false} />
        <div>
          <div className="sb-brand-name">Kivo</div>
          <div className="sb-brand-sub">Agent Studio</div>
        </div>
      </div>

      <div className="sb-scroll">
        <button className={`nav-item${page === "" ? " active" : ""}`} onClick={() => navigate("/")}>
          <LayoutDashboard />
          <span className="grow">工作室总览</span>
          {working > 0 && <span className="nav-badge soft">{working} 忙碌</span>}
        </button>

        <div className="sb-section">
          <span>Agents</span>
          <span className="hstack" style={{ gap: 6 }}>
            <span className="count">
              {working}/{groups.filter((g) => g.installed).length}
            </span>
            <button
              type="button"
              className="sb-manage-btn"
              onClick={onManageAgents}
              title={hiddenCount > 0 ? `管理 Agent 显示（已隐藏 ${hiddenCount} 个）` : "选择性开启或隐藏 Agent"}
            >
              <SlidersHorizontal style={{ width: 12, height: 12 }} />
            </button>
          </span>
        </div>

        {groups.map((g) => {
          const lead = g.lead;
          const sub =
            g.state === "waiting_approval"
              ? `${g.approvals.length} 项操作等待确认`
              : g.active.length > 0
                ? (lead?.currentStep ?? lead?.title ?? STATE_META[g.state].label)
                : !g.installed
                  ? "未在任何设备上检测到"
                  : !g.online
                    ? "所在设备离线"
                    : `空闲 · ${relTime(lead?.updatedAt)}`;
          return (
            <button
              key={g.type}
              className={`agent-row${activeAgent === g.type ? " active" : ""}${g.installed ? "" : " not-installed"}`}
              style={{ ["--accent" as string]: g.meta.accent }}
              onClick={() => navigate(`/agent/${g.type}`)}
              title={`${g.meta.name} · ${STATE_META[g.state].label}`}
            >
              <AgentIcon type={g.type} size={34} />
              <span style={{ minWidth: 0 }}>
                <span className="agent-row-name-line">
                  <span className="agent-row-name truncate">{g.meta.name}</span>
                  {g.tokPerSec > 0 && <span className="agent-row-tps">{Math.round(g.tokPerSec)} t/s</span>}
                </span>
                <span className="agent-row-sub">
                  {settings.agentIndicator === "bot" && <StateDot state={g.state} />}
                  <span className="truncate">{sub}</span>
                </span>
              </span>
              <span className="agent-indicator">
                {settings.agentIndicator === "dot" ? (
                  <GlowDot state={g.state} progress={g.active.length > 0 ? g.lead?.progress : undefined} />
                ) : (
                  <AgentBot type={g.type} state={g.state} size={32} lastActivityMs={g.lastActivityMs} shadow={false} tool={g.lead?.currentTool} step={g.lead?.currentStep} />
                )}
                {g.approvals.length > 0 && <span className="nav-badge">{g.approvals.length}</span>}
              </span>
            </button>
          );
        })}

        <div className="sb-section">
          <span>工作台</span>
        </div>
        {item(
          "hive",
          "蜂巢模式",
          <Hexagon />,
          buzzingWorkers > 0 ? <span className="nav-badge soft">{buzzingWorkers} 干活</span> : undefined
        )}
        {item("dispatch", "派发任务", <Send />)}
        {item("approvals", "审批中心", <ShieldCheck />, approvals > 0 ? <span className="nav-badge">{approvals}</span> : undefined)}
        {item("chat", "对话与呼叫", <MessageSquareText />)}

        <div className="sb-section">
          <span>配置</span>
        </div>
        {item("devices", "设备", <MonitorSmartphone />, <span className="nav-badge soft">{nodes.length}</span>)}
        {item("models", "模型接入", <Cpu />)}
        {item("policy", "权限策略", <ShieldHalf />)}
        {item("alerts", "告警通道", <BellRing />)}
        {item("settings", "偏好设置", <Settings2 />)}
      </div>

      <div className="sb-footer">
        <div className="link-card">
          <span className={`dot ${linkTone}`} style={{ width: 9, height: 9 }} />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="link-card-title">{linkLabel}</div>
            <div className="link-card-sub truncate">
              {source === "demo"
                ? "启动本机节点后自动切换为真实数据"
                : `${online}/${nodes.length} 台设备在线 · 本机 ${link.local === "online" ? "✓" : "×"} · 云端 ${link.cloud === "online" ? "✓" : "×"}`}
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
}
