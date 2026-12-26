import { useState } from "react";
import type { ReactNode } from "react";
import {
  Info,
  ArrowLeft,
  BookOpen,
  Brain,
  ChartNoAxesCombined,
  ChevronsLeft,
  ChevronsRight,
  Folders,
  ListChecks,
  PanelsTopLeft,
  History,
  KeyRound,
  Puzzle,
  Sparkles,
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
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import { AgentBot, AgentIcon, GlowDot, KivoAvatar, StateDot } from "./ui";
import type { AgentGroup } from "../lib/aggregate";
import { STATE_META } from "../lib/agents";
import { relTime } from "../lib/format";
import { useKivo } from "../lib/store";

export const prefSections = [
  ["general", "通用", SlidersHorizontal],
  ["fonts", "外观与字体", BookOpen],
  ["agents", "Agent 与额度", Folders],
  ["pet", "桌宠与工位", Sparkles],
  ["network", "连接设置", MonitorSmartphone],
  ["services", "模型与权限", ShieldHalf],
  ["data", "数据管理", Cpu],
  ["about", "关于 Kivo", Info],
] as const;

interface SidebarProps {
  route: string[];
  navigate: (path: string) => void;
  groups: AgentGroup[];
  hiddenCount: number;
  approvals: number;
  onManageAgents: () => void;
}

export function Sidebar({ route, navigate, groups, hiddenCount, approvals, onManageAgents }: SidebarProps) {
  const { settings, updateSettings, nodes, peerLinks, deliveries, policy, controllerPolicy, source, link } = useKivo();
  const [agentsCollapsed, setAgentsCollapsed] = useState(() => localStorage.getItem("kivo.agents.collapsed") === "1");
  const [resourcesCollapsed, setResourcesCollapsed] = useState(() => localStorage.getItem("kivo.resources.collapsed") === "1");
  const page = route[0] ?? "";
  const activeAgent = page === "agent" ? route[1] : undefined;
  const working = groups.filter((g) => g.active.length > 0).length;
  const online = nodes.filter((n) => n.online).length;
  const effectiveMode = (controllerPolicy ?? policy)?.mode ?? "autopilot";
  const showApprovalsEntry = approvals > 0 || page === "approvals" || effectiveMode !== "turbo";

  const needsCheck = deliveries.filter(t=>t.status==="unknown").length;
  const item = (path: string, label: string, icon: ReactNode, badge?: ReactNode, matchPages?: string[]) => {
    const isActive = matchPages ? matchPages.includes(page) : page === path;
    return (
      <button
        title={label}
        aria-label={label}
        className={`nav-item${isActive ? " active" : ""}`}
        onClick={() => navigate(`/${path}`)}
      >
        {icon}
        <span className="grow">{label}</span>
        {badge}
      </button>
    );
  };

  const hasOnlinePeers = peerLinks.some((p) => p.online) || online > 1;
  const linkLabel =
    source === "cloud"
      ? hasOnlinePeers
        ? "对等协同在线"
        : "本机服务在线"
      : source === "local"
        ? "已连接本机节点"
        : source === "demo"
          ? "演示模式"
          : "未连接";
  const linkTone = source === "cloud" || source === "local" ? "ok" : source === "demo" ? "warn" : "err";

  const tight = settings.collapsed;
  const prefs = page === "settings";
  const section = route[1] || "general";
  const previous = () => navigate(sessionStorage.getItem("kivo.return") || "/");
  return (
    <aside className="sidebar" aria-label="主导航">
      <div className="sb-brand">
        <KivoAvatar mood={working > 0 ? "running" : "idle"} size={34} shadow={false} />
        <div>
          <div className="sb-brand-name">Kivo</div>
        </div>
        <button
          className="fold no-drag"
          aria-label={tight ? "展开侧栏" : "收起侧栏"}
          title={tight ? "展开侧栏" : "收起侧栏"}
          onClick={() => updateSettings({ collapsed: !tight })}
        >
          {tight ? <ChevronsRight /> : <ChevronsLeft />}
        </button>
      </div>

      {prefs ? (
        <div className="sb-scroll">
          <button className="nav-item" title="退出设置" aria-label="退出设置" onClick={previous}>
            <ArrowLeft />
            <span>返回工作室</span>
          </button>
          <div className="sb-section">偏好设置</div>
          {prefSections.map(([id, label, Icon]) => (
            <button
              key={id}
              className={"nav-item" + (id === section ? " active" : "")}
              title={label}
              aria-label={label}
              onClick={() => navigate("/settings/" + id)}
            >
              <Icon />
              <span>{label}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="sb-scroll">
          <button
            aria-label="工作室总览"
            title="工作室总览"
            className={`nav-item${page === "" ? " active" : ""}`}
            onClick={() => navigate("/")}
          >
            <LayoutDashboard />
            <span className="grow">工作室总览</span>
            {working > 0 && <span className="nav-badge soft">{working}</span>}
          </button>

          {item(
            "tasks",
            "任务中心",
            <PanelsTopLeft />,
            needsCheck > 0 ? <span className="nav-badge">{needsCheck}</span> : undefined,
            ["tasks", "files", "deliveries", "hive", "pilot"],
          )}
          {item(
            "devices",
            "设备中心",
            <MonitorSmartphone />,
            <span className="nav-badge soft">
              {online}/{nodes.length}
            </span>,
          )}
          <div className="sb-section">
            <button className="sb-section-toggle" type="button" onClick={() => { const next=!agentsCollapsed; setAgentsCollapsed(next); localStorage.setItem("kivo.agents.collapsed", next ? "1" : "0"); }} aria-label={agentsCollapsed ? "展开 Agents" : "折叠 Agents"}>{agentsCollapsed ? <ChevronRight/> : <ChevronDown/>}<span>Agents</span></button>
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

          {!agentsCollapsed && groups.map((g) => {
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
                <AgentIcon type={g.type} size={23} />
                <span style={{ minWidth: 0 }}>
                  <span className="agent-row-name-line">
                    <span className="agent-row-name truncate">{g.meta.name}</span>
                  </span>
                  <span className="agent-row-sub">

                    <span className="truncate" title={sub}>
                      {g.active.length > 0
                        ? STATE_META[g.state].label +
                          (!settings.hideSpeed && g.tokPerSec ? " · " + Math.round(g.tokPerSec) + " tok/s" : "")
                        : sub}
                    </span>
                  </span>
                </span>
                <span className="agent-indicator">
                  {g.state==="idle" ? <span className="idle-orb"/> : settings.agentIndicator === "dot"||!["running","thinking","waiting_approval"].includes(g.state) ? (
                    <GlowDot state={g.state} progress={g.active.length > 0 ? g.lead?.progress : undefined} />
                  ) : (
                    <AgentBot
                      type={g.type}
                      state={g.state}
                      size={25}
                      lastActivityMs={g.lastActivityMs}
                      shadow={false}
                      tool={g.lead?.currentTool}
                      step={g.lead?.currentStep}
                    />
                  )}
                  {g.approvals.length > 0 && <span className="nav-badge">{g.approvals.length}</span>}
                </span>
              </button>
            );
          })}

          <div className="sb-section">
            <span>工作台</span>
          </div>
          {showApprovalsEntry &&
            item(
              "approvals",
              "审批中心",
              <ShieldCheck />,
              approvals > 0 ? <span className="nav-badge">{approvals}</span> : undefined,
            )}
          {item("chat", "对话与呼叫", <MessageSquareText />, undefined, ["chat", "memory"])}

          <div className="sb-section">
            <button
              className="sb-section-toggle"
              type="button"
              onClick={() => {
                const next = !resourcesCollapsed;
                setResourcesCollapsed(next);
                localStorage.setItem("kivo.resources.collapsed", next ? "1" : "0");
              }}
              aria-label={resourcesCollapsed ? "展开资源" : "折叠资源"}
            >
              {resourcesCollapsed ? <ChevronRight /> : <ChevronDown />}
              <span>资源</span>
            </button>
          </div>
          {!resourcesCollapsed && (
            <>
              {item("sessions", "会话库", <History />)}
              {item("prompts", "提示词库", <BookOpen />)}
              {item("extensions", "Skill Hub", <Puzzle />)}
              {item("usage", "用量与额度", <ChartNoAxesCombined />, undefined, ["usage", "accounts"])}
            </>
          )}
        </div>
      )}

      <div className="sb-footer">
        {!prefs && (
          <button
            className="nav-item"
            title="偏好设置"
            aria-label="偏好设置"
            onClick={() => navigate("/settings")}
          >
            <Settings2 />
            <span>偏好设置</span>
          </button>
        )}
        <div className="link-card">
          <span className={`dot ${linkTone}`} style={{ width: 9, height: 9 }} />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="link-card-title">{linkLabel}</div>
            <div className="link-card-sub truncate">
              {source === "demo"
                ? "正在显示模拟数据"
                : `${online}/${nodes.length} 台设备在线 · 节点 ${link.local === "online" ? "✓" : "×"} · 控制面 ${link.cloud === "online" ? "✓" : "×"}`}
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
}
