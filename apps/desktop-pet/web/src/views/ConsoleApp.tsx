import {useToast} from "../components/ui";
import { Dialog } from "../components/Desk";
import { UpdateStrip } from "../components/UpdateStrip";
import { Tasks } from "../pages/Tasks";
import { Deliveries } from "../pages/Deliveries";
import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Info } from "lucide-react";
import { Sidebar, prefSections } from "../components/Sidebar";
import { Topbar } from "../components/Topbar";
import { CallView } from "../components/CallView";
import { AgentManagerModal } from "../components/AgentManager";
import { CommandPalette } from "../components/CommandPalette";
import { LockScreen } from "../components/LockScreen";
import { filterVisibleGroups, groupAgents } from "../lib/aggregate";
import { agentMeta } from "../lib/agents";
import { hashQuery } from "../lib/router";
import { desktop } from "../lib/desktop";
import { useKivo } from "../lib/store";
import { Overview } from "../pages/Overview";
import { AgentDetail } from "../pages/AgentDetail";
import { HivePage } from "../pages/Hive";
import { Dispatch } from "../pages/Dispatch";
import { Approvals } from "../pages/Approvals";
import { Chat } from "../pages/Chat";
import { Devices } from "../pages/Devices";
import { CuaStudio } from "../pages/CuaStudio";
import { Models } from "../pages/Models";
import { Policy } from "../pages/Policy";
import { Alerts } from "../pages/Alerts";
import { SettingsPage } from "../pages/Settings";

import { Pilot } from "../pages/Pilot";
import { Sessions } from "../pages/Sessions";
import { Prompts } from "../pages/Prompts";
import { Accounts } from "../pages/Accounts";
import { Extensions } from "../pages/Extensions";
import { Memory } from "../pages/Memory";
import { Usage } from "../pages/Usage";

const TITLES: Record<string, string> = {
  "": "工作室总览",
  pilot: "Kivo 调度",
  sessions: "会话库",
  prompts: "提示词库",
  accounts: "用量与额度",
  extensions: "Skill Hub",
  memory: "用户备忘录",
  usage: "用量与额度",

  hive: "蜂巢模式",
  files:"文件中心",tasks: "任务中心",
  deliveries: "派发记录",
  dispatch: "派发任务",
  approvals: "审批中心",
  chat: "对话与呼叫",
  cua: "桌面无障碍诊断",
  devices: "设备中心",
  models: "模型与语音接入",
  policy: "权限策略",
  alerts: "告警通道",
  settings: "偏好设置",
};

export function ConsoleApp({ route, navigate }: { route: string[]; navigate: (p: string) => void }) {
  const { nodes, settings, refresh, source, link, authLocked, cuaEmergencyStop } = useKivo();
  const [stopToast, showStop] = useToast();
  const [calling, setCalling] = useState(false);
  const [managingAgents, setManagingAgents] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [confirmReq, setConfirmReq] = useState<{
    id: string;
    title: string;
    message: string;
    detail?: string;
    confirmLabel?: string;
    cancelLabel?: string;
    tone?: "info" | "warn" | "danger";
    alertOnly?: boolean;
  } | null>(null);

  const allGroups = useMemo(() => groupAgents(nodes), [nodes]);
  const groups = useMemo(
    () => filterVisibleGroups(allGroups, settings.hiddenAgents),
    [allGroups, settings.hiddenAgents],
  );
  const hiddenCount = Math.max(0, allGroups.length - groups.length);
  const approvals = useMemo(
    () => nodes.reduce((n, node) => n + node.pendingApprovals.filter((a) => a.status === "pending").length, 0),
    [nodes],
  );
  const working = groups.filter((g) => g.active.length > 0).length;
  const totalTps = groups.reduce((n, g) => n + g.tokPerSec, 0);

  useEffect(() => {
    const off1 = desktop?.onNavigate((r) => navigate(r));
    const off2 = desktop?.onStartCall(() => setCalling(true));
    const off3 = desktop?.onConfirmRequest?.((req) => setConfirmReq(req));
    return () => {
      off1?.();
      off2?.();
      off3?.();
    };
  }, [navigate]);

  const finishConfirm = (confirmed: boolean) => {
    if (!confirmReq) return;
    const id = confirmReq.id;
    setConfirmReq(null);
    void desktop?.replyConfirm?.(id, confirmed);
  };

  useEffect(()=>desktop?.onCuaHotkey?.((id)=>{
    void cuaEmergencyStop("全局热键 Ctrl+Alt+S", id).then(result=>{
      showStop(result.message);
      if(!result.ok || document.hidden) desktop?.reportCuaStop?.(result.message);
    });
  }),[cuaEmergencyStop,showStop]);

  // The OS may intercept Ctrl+Shift+Esc before it reaches this window.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((v) => !v);
      } else if (e.ctrlKey && e.shiftKey && e.key === "Escape") {
        e.preventDefault();
        void cuaEmergencyStop("窗口内 Ctrl+Shift+Esc 急停").then(r=>showStop(r.message));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cuaEmergencyStop,showStop]);

  const page = route[0] ?? "";
  useEffect(() => {
    const main = document.querySelector(".app .page");
    if (main) main.scrollTop = 0;
    if (page !== "settings") sessionStorage.setItem("kivo.return", window.location.hash.slice(1) || "/");
  }, [page, route[1]]);
  const targetNode = page === "agent" ? hashQuery().get("node") : null;
  const device = targetNode ? nodes.find((n) => n.nodeId === targetNode) : undefined;
  const detailGroups = useMemo(() => (device ? groupAgents([device]) : allGroups), [device, allGroups]);
  const crumbs =
    page === "settings"
      ? ["设置", prefSections.find(([id]) => id === route[1])?.[1] ?? "通用"]
      : page === "agent"
        ? ["Agents", agentMeta(route[1] ?? "").name]
        : ["Kivo", TITLES[page] ?? "工作室总览"];

  let content;
  switch (page) {
    case "agent": {
      const group = detailGroups.find((g) => g.type === route[1]);
      content =
        targetNode && (!device || (!group?.installed && !group?.sessions.length)) ? (
          <div className="page-inner">
            <div className="banner">
              <AlertTriangle />
              <span className="grow">目标设备不可用</span>
              <button className="btn sm" onClick={() => navigate("/devices")}>
                查看设备
              </button>
            </div>
          </div>
        ) : (
          <AgentDetail key={window.location.hash} group={group} navigate={navigate} />
        );
      break;
    }
    case "pilot":
      content = <Pilot groups={groups} navigate={navigate} />;
      break;
    case "sessions":
      content = <Sessions key={route.join("/")} groups={groups} navigate={navigate} />;
      break;
    case "prompts":
      content = <Prompts groups={groups} navigate={navigate} />;
      break;
    case "accounts":
      content = <Usage key="accounts" initialTab="accounts" groups={groups} navigate={navigate} />;
      break;
    case "extensions":
      content = <Extensions groups={groups} navigate={navigate} />;
      break;
    case "memory":
      content = <Memory navigate={navigate} />;
      break;
    case "usage":
      content = <Usage key="usage" groups={groups} navigate={navigate} />;
      break;
    case "hive":
      content = <HivePage groups={groups} navigate={navigate} />;
      break;
    case "files":
    case "tasks":
      content = <Tasks key={window.location.hash} navigate={navigate} />;
      break;
    case "deliveries":
      content = <Deliveries navigate={navigate} />;
      break;
    case "dispatch":
      content = <Dispatch key={window.location.hash} groups={groups} navigate={navigate} />;
      break;
    case "approvals":
      content = <Approvals />;
      break;
    case "chat":
      content = <Chat onCall={() => setCalling(true)} navigate={navigate} />;
      break;
    case "cua":
      content = <CuaStudio />;
      break;
    case "devices":
      content = <Devices navigate={navigate} manage={() => setManagingAgents(true)} />;
      break;
    case "models":
      content = <Models />;
      break;
    case "policy":
      content = <Policy />;
      break;
    case "alerts":
      content = <Alerts />;
      break;
    case "settings":
      content = <SettingsPage section={route[1] || "general"} navigate={navigate} />;
      break;
    default:
      content = (
        <Overview
          groups={groups}
          hiddenCount={hiddenCount}
          navigate={navigate}
          onManageAgents={() => setManagingAgents(true)}
        />
      );
  }

  return (
    <div
      className="app"
      data-density={settings.compact ? "compact" : "normal"}
      data-side={settings.collapsed ? "rail" : "full"}
      data-accent={settings.accent}
      data-font={settings.fontStyle||"modern"} data-surface={settings.surface}
      data-motion={settings.reduced ? "reduce" : "full"}
    >
      <Sidebar
        route={route}
        navigate={navigate}
        groups={groups}
        hiddenCount={hiddenCount}
        approvals={approvals}
        onManageAgents={() => setManagingAgents(true)}
      />
      <main className="main">
        <Topbar
          crumbs={crumbs}
          workingCount={working}
          totalTps={settings.hideSpeed ? 0 : totalTps}
          onRefresh={() => void refresh()}
          onCall={() => setCalling(true)}
          onOpenSearch={() => setCmdOpen(true)}
        />
        <UpdateStrip />
        <div className="page">
          {source === "demo" &&
            ![
              "",
              "settings",
              "devices",
              "chat",
              "sessions",
              "prompts",
              "accounts",
              "extensions",
              "memory",
              "usage",
              "pilot",
              "tasks",
              "deliveries",
              "cua",
            ].includes(page) && (
              <div className="page-inner" style={{ animation: "none" }}>
                <div className="banner info">
                  <Info />
                  <span className="grow">当前为演示模式，设备、会话和额度均为模拟数据。</span>
                </div>
              </div>
            )}
          {source === "offline" && link.local !== "connecting" && (
            <div className="page-inner" style={{ animation: "none" }}>
              <div className="banner">
                <AlertTriangle />
                <span className="grow">未连接到 Kivo 节点或云端，正在重试…</span>
              </div>
            </div>
          )}
          <div key={route.join("/")}>{content}</div>
        </div>
      </main>
      {calling && (
        <div className="call-overlay" onClick={() => setCalling(false)}>
          <div className="call-overlay-card" onClick={(e) => e.stopPropagation()}>
            <CallView onNavigate={path=>{setCalling(false);navigate(path)}} onClose={() => setCalling(false)} />
          </div>
        </div>
      )}
      {managingAgents && <AgentManagerModal onClose={() => setManagingAgents(false)} />}
      {cmdOpen && (
        <CommandPalette
          groups={groups}
          navigate={navigate}
          onCall={() => setCalling(true)}
          onRefresh={() => void refresh()}
          onOpenAgentManager={() => setManagingAgents(true)}
          onClose={() => setCmdOpen(false)}
        />
      )}
      {confirmReq && (
        <Dialog
          title={confirmReq.title || "Kivo"}
          onClose={() => finishConfirm(Boolean(confirmReq.alertOnly))}
          actions={
            <>
              {!confirmReq.alertOnly && (
                <button type="button" className="btn" onClick={() => finishConfirm(false)}>
                  {confirmReq.cancelLabel || "取消"}
                </button>
              )}
              <button
                type="button"
                className={`btn ${confirmReq.tone === "danger" ? "danger" : "primary"}`}
                onClick={() => finishConfirm(true)}
              >
                {confirmReq.confirmLabel || "确认"}
              </button>
            </>
          }
        >
          <p style={{ margin: "0 0 8px", fontWeight: 600, color: "var(--text-0)" }}>{confirmReq.message}</p>
          {confirmReq.detail && (
            <p style={{ margin: 0, whiteSpace: "pre-wrap", color: "var(--text-2)", fontSize: 12.5, lineHeight: 1.65 }}>
              {confirmReq.detail}
            </p>
          )}
        </Dialog>
      )}
      {stopToast}
      {authLocked && <LockScreen />}
    </div>
  );
}
