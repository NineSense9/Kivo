import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Info } from "lucide-react";
import { Sidebar } from "../components/Sidebar";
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
import { Models } from "../pages/Models";
import { Policy } from "../pages/Policy";
import { Alerts } from "../pages/Alerts";
import { SettingsPage } from "../pages/Settings";

const TITLES: Record<string, string> = {
  "": "工作室总览",
  hive: "蜂巢模式",
  dispatch: "派发任务",
  approvals: "审批中心",
  chat: "对话与呼叫",
  devices: "设备中心",
  models: "模型接入",
  policy: "权限策略",
  alerts: "告警通道",
  settings: "偏好设置",
};

export function ConsoleApp({ route, navigate }: { route: string[]; navigate: (p: string) => void }) {
  const { nodes, settings, refresh, source, link, authLocked } = useKivo();
  const [calling, setCalling] = useState(false);
  const [managingAgents, setManagingAgents] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);

  const allGroups = useMemo(() => groupAgents(nodes), [nodes]);
  const groups = useMemo(() => filterVisibleGroups(allGroups, settings.hiddenAgents), [allGroups, settings.hiddenAgents]);
  const hiddenCount = Math.max(0, allGroups.length - groups.length);
  const approvals = groups.reduce((n, g) => n + g.approvals.length, 0);
  const working = groups.filter((g) => g.active.length > 0).length;
  const totalTps = groups.reduce((n, g) => n + g.tokPerSec, 0);

  useEffect(() => {
    const off1 = desktop?.onNavigate((r) => navigate(r));
    const off2 = desktop?.onStartCall(() => setCalling(true));
    return () => {
      off1?.();
      off2?.();
    };
  }, [navigate]);

  // Ctrl+K / Cmd+K opens quick command palette
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const page = route[0] ?? "";
  const targetNode = page === "agent" ? hashQuery().get("node") : null;
  const device = targetNode ? nodes.find(n => n.nodeId === targetNode) : undefined;
  const detailGroups = useMemo(() => device ? groupAgents([device]) : allGroups, [device, allGroups]);
  const crumbs = page === "agent" ? ["Agents", agentMeta(route[1] ?? "").name] : ["Kivo", TITLES[page] ?? "工作室总览"];

  let content;
  switch (page) {
    case "agent": {
      const group = detailGroups.find(g => g.type === route[1]);
      content = targetNode && (!device || !group?.installed && !group?.sessions.length) ? (
        <div className="page-inner"><div className="banner">
          <AlertTriangle /><span className="grow">目标设备不可用</span>
          <button className="btn sm" onClick={() => navigate("/devices")}>查看设备</button>
        </div></div>
      ) : (
        <AgentDetail key={window.location.hash} group={group} navigate={navigate} />
      );
      break;
    }
    case "hive":
      content = <HivePage groups={groups} navigate={navigate} />;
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
    case "devices":
      content = <Devices navigate={navigate} manage={()=>setManagingAgents(true)} />;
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
      content = <SettingsPage />;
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
    <div className="app">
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
          totalTps={totalTps}
          onRefresh={() => void refresh()}
          onCall={() => setCalling(true)}
          onOpenSearch={() => setCmdOpen(true)}
        />
        <div className="page">
          {source === "demo" && page !== "" && (
            <div className="page-inner" style={{ animation: "none" }}>
              <div className="banner info">
                <Info />
                <span className="grow">
                  当前为演示模式，设备、会话和额度均为模拟数据。
                </span>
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
            <CallView onClose={() => setCalling(false)} />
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
      {authLocked && <LockScreen />}
    </div>
  );
}
