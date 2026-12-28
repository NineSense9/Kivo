import { useEffect, useRef, useState, type DragEvent as ReactDragEvent } from "react";
import {
  ChevronDown,
  ChevronUp,
  LayoutDashboard,
  Laptop,
  MessageSquareText,
  MoreHorizontal,
  Phone,
  Send,
  Server,
  Upload,
} from "lucide-react";
import { CallView } from "../components/CallView";
import { AgentIcon, KivoAvatar, TpsChip } from "../components/ui";
import { clusterMood, filterVisibleGroups, groupAgents } from "../lib/aggregate";
import { STATE_META } from "../lib/agents";
import { desktop } from "../lib/desktop";
import { fmtClock, fmtWallTime } from "../lib/format";
import { useKivo } from "../lib/store";
import { hashQuery } from "../lib/router";

const LARGE_DROP_CONFIRM_BYTES = 50 * 1024 * 1024;

declare const __KIVO_APP_VERSION__: string | undefined;

export function PopoverView() {
  const { nodes, settings, localNodeId, source, dispatch, pushFileToPeer } = useKivo();
  const [mode, setMode] = useState<"card" | "call">(hashQuery().get("call") === "1" ? "call" : "card");
  const [expanded, setExpanded] = useState(false);
  const [quickText, setQuickText] = useState("");
  const [quickSending, setQuickSending] = useState(false);
  const [quickNotice, setQuickNotice] = useState("");
  const [hotkeyLabel, setHotkeyLabel] = useState("Ctrl+Alt+K");
  const [onBattery, setOnBattery] = useState(false);
  const [fileDragOver, setFileDragOver] = useState(false);
  const [confirmBigDrop, setConfirmBigDrop] = useState<{
    filePath: string;
    fileName: string;
    bytes: number;
    targetNodeId?: string;
  } | null>(null);
  const quickInputRef = useRef<HTMLInputElement | null>(null);

  const groups = filterVisibleGroups(groupAgents(nodes), settings.hiddenAgents);
  const connected = source !== "offline";
  const mood = clusterMood(groups, connected);
  const working = groups.filter((g) => g.active.length > 0);
  const approvals = nodes.reduce(
    (n, node) => n + node.pendingApprovals.filter((a) => a.status === "pending").length,
    0,
  );
  const onlinePeers = nodes.filter((n) => n.online && n.nodeId !== localNodeId);

  // Pick default quick-dispatch target: prefer local online dispatchable agent, else any online dispatchable agent
  const dispatchCandidates = nodes.flatMap((n) =>
    n.online
      ? n.adapters
          .filter((a) => a.installed && a.capabilities.l2Dispatch && !settings.hiddenAgents.includes(a.type))
          .map((a) => ({ nodeId: n.nodeId, nodeName: n.displayName, adapterType: a.type, isLocal: n.nodeId === localNodeId }))
      : [],
  );
  dispatchCandidates.sort((a, b) => Number(b.isLocal) - Number(a.isLocal));
  const [quickTargetIdx, setQuickTargetIdx] = useState(0);
  const activeTarget = dispatchCandidates[quickTargetIdx % Math.max(1, dispatchCandidates.length)] ?? dispatchCandidates[0];

  useEffect(() => {
    document.body.classList.add("is-transparent");
    void desktop?.getDesktopPrefs?.().then((p) => {
      if (p.quickHotkey !== undefined) {
        setHotkeyLabel(p.quickHotkey ? p.quickHotkey.replace("CommandOrControl", "Ctrl") : "热键已关");
      }
      if (typeof p.onBattery === "boolean") setOnBattery(p.onBattery);
    });
    const offCall = desktop?.onStartCall(() => setMode("call"));
    const offQuick = desktop?.onQuickDispatch?.(() => {
      setMode("card");
      setTimeout(() => quickInputRef.current?.focus(), 30);
    });
    const offPower = desktop?.onPowerState?.((s) => setOnBattery(s.onBattery));
    return () => {
      offCall?.();
      offQuick?.();
      offPower?.();
    };
  }, []);

  const statusText = !connected
    ? "未连接"
    : approvals > 0
      ? `${approvals} 项操作等你确认`
      : working.length > 0
        ? `${working.length} 个 Agent 正在干活`
        : mood === "sleeping"
          ? "休息中"
          : "随时待命";
  const statusTone = !connected ? "muted" : approvals > 0 ? "warn" : working.length > 0 ? "run" : "ok";

  const open = (route: string) => {
    if (desktop) desktop.openConsole(route);
    else window.location.hash = route;
  };

  async function submitQuickDispatch() {
    const prompt = quickText.trim();
    if (!prompt || quickSending || !activeTarget) return;
    setQuickSending(true);
    setQuickNotice("");
    try {
      const res = await dispatch({
        nodeId: activeTarget.nodeId,
        adapterType: activeTarget.adapterType,
        prompt,
        source: "pet",
      });
      if (res.dispatched) {
        setQuickText("");
        setQuickNotice(`已派发给 ${activeTarget.adapterType} @ ${activeTarget.nodeName} ✓`);
      } else if (res.requiresApproval) {
        setQuickText("");
        setQuickNotice(`已提交至 ${activeTarget.nodeName} 审批中心`);
      } else if (res.queued) {
        setQuickText("");
        setQuickNotice(`设备离线，已加入离线队列`);
      } else {
        setQuickNotice(res.message || "派发未通过策略检查");
      }
    } catch (e) {
      setQuickNotice(e instanceof Error ? e.message : "快捷派发失败");
    } finally {
      setQuickSending(false);
    }
  }

  async function doPushToPeer(targetNodeId: string, filePath: string, fileName: string) {
    setConfirmBigDrop(null);
    const targetName = nodes.find((n) => n.nodeId === targetNodeId)?.displayName || targetNodeId;
    setQuickNotice(`正在投递 ${fileName} → ${targetName}…`);
    const res = await pushFileToPeer(targetNodeId, filePath);
    setQuickNotice(res.ok ? `已送达 ${targetName}（SHA-256 校验通过）✓` : res.error || "投递失败");
  }

  async function handlePopoverDrop(e: ReactDragEvent, explicitNodeId?: string) {
    e.preventDefault();
    e.stopPropagation();
    setFileDragOver(false);
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    const filePath = desktop?.getFilePath?.(file) || (file as File & { path?: string }).path || "";
    if (!filePath) {
      setQuickNotice("无法获取本地文件路径");
      return;
    }
    if (!onlinePeers.length) {
      setQuickNotice("当前没有在线的关联设备可接收文件");
      return;
    }
    const stat = desktop?.statLocalFile
      ? await desktop.statLocalFile(filePath)
      : { exists: true, isFile: true, bytes: file.size, name: file.name };
    if (!stat?.isFile) {
      setQuickNotice("仅支持拖放单个普通文件");
      return;
    }
    const chosenId = explicitNodeId || (onlinePeers.length === 1 ? onlinePeers[0].nodeId : undefined);
    if (!chosenId || stat.bytes > LARGE_DROP_CONFIRM_BYTES) {
      setConfirmBigDrop({ filePath, fileName: stat.name, bytes: stat.bytes, targetNodeId: chosenId });
      return;
    }
    await doPushToPeer(chosenId, filePath, stat.name);
  }

  const shownNodes = expanded ? nodes : nodes.slice(0, 3);

  return (
    <div
      className="popover"
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes("Files")) {
          e.preventDefault();
          setFileDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFileDragOver(false);
      }}
      onDrop={(e) => void handlePopoverDrop(e)}
    >
      <div
        className="pop-card"
        style={fileDragOver ? { borderColor: "rgba(96, 165, 250, 0.85)", boxShadow: "0 0 0 2px rgba(59, 130, 246, 0.35)" } : undefined}
      >
        {mode === "call" ? (
          <CallView compact onClose={() => setMode("card")} />
        ) : (
          <>
            <div className="pop-head">
              <KivoAvatar mood={mood === "offline" ? "offline" : mood} size={64} shadow={false} />
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="hstack" style={{ justifyContent: "space-between", gap: 6 }}>
                  <div className="pop-name">Kivo</div>
                  {onBattery && <span className="pill sm warn">离电节能</span>}
                </div>
                <div className="pop-status">
                  <span className={`dot ${statusTone}`} />
                  {statusText}
                </div>
              </div>
            </div>

            {/* Quick Dispatch Bar (summoned by Ctrl+Alt+K) */}
            <form
              style={{
                display: "flex",
                gap: 6,
                padding: "0 14px 10px",
                alignItems: "center",
              }}
              onSubmit={(e) => {
                e.preventDefault();
                void submitQuickDispatch();
              }}
            >
              {dispatchCandidates.length > 1 && (
                <button
                  type="button"
                  className="btn sm ghost"
                  style={{ height: 32, padding: "0 7px", flexShrink: 0 }}
                  title={`当前派往 ${activeTarget?.adapterType} @ ${activeTarget?.nodeName}（点击切换）`}
                  onClick={() => setQuickTargetIdx((i) => i + 1)}
                >
                  <AgentIcon type={activeTarget?.adapterType || "codex"} size={16} />
                </button>
              )}
              <input
                ref={quickInputRef}
                className="input"
                style={{ height: 32, fontSize: 12.2, flex: 1 }}
                placeholder={
                  activeTarget
                    ? `快捷派发至 ${activeTarget.nodeName}（回车发送）…`
                    : "当前无在线可派发 Agent"
                }
                value={quickText}
                disabled={!activeTarget || quickSending}
                onChange={(e) => setQuickText(e.target.value)}
              />
              <button
                type="submit"
                className="btn sm primary"
                style={{ height: 32, padding: "0 9px", flexShrink: 0 }}
                disabled={!activeTarget || !quickText.trim() || quickSending}
                title="回车立即派发"
              >
                <Send size={13} />
              </button>
            </form>

            {quickNotice && (
              <div style={{ padding: "0 14px 8px", fontSize: 11.5, color: "var(--sel)" }} className="truncate">
                {quickNotice}
              </div>
            )}

            {confirmBigDrop && (
              <div
                style={{
                  margin: "0 14px 10px",
                  padding: "9px 11px",
                  borderRadius: 10,
                  border: "1px solid rgba(96, 165, 250, 0.45)",
                  background: "rgba(30, 41, 59, 0.65)",
                  fontSize: 12,
                  display: "grid",
                  gap: 6,
                }}
              >
                <div className="truncate" style={{ fontWeight: 650 }}>
                  <Upload size={12} style={{ verticalAlign: "-1px", marginRight: 5 }} />
                  {confirmBigDrop.bytes > LARGE_DROP_CONFIRM_BYTES
                    ? `确认投递大文件（${(confirmBigDrop.bytes / (1024 * 1024)).toFixed(1)} MB）？`
                    : "选择接收该文件的关联设备："}
                </div>
                <small className="dim truncate">{confirmBigDrop.fileName}</small>
                <div className="hstack" style={{ flexWrap: "wrap", gap: 6 }}>
                  {(confirmBigDrop.targetNodeId
                    ? onlinePeers.filter((p) => p.nodeId === confirmBigDrop.targetNodeId)
                    : onlinePeers
                  ).map((p) => (
                    <button
                      key={p.nodeId}
                      type="button"
                      className="btn sm primary"
                      onClick={() => void doPushToPeer(p.nodeId, confirmBigDrop.filePath, confirmBigDrop.fileName)}
                    >
                      投递至 {p.displayName}
                    </button>
                  ))}
                  <button type="button" className="btn sm ghost" onClick={() => setConfirmBigDrop(null)}>
                    取消
                  </button>
                </div>
              </div>
            )}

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
                      <span className="pop-row-title truncate" style={{ display: "block" }}>
                        {g.meta.name}
                      </span>
                      <span className="pop-row-sub truncate" style={{ display: "block" }}>
                        {g.state === "waiting_approval"
                          ? g.approvals[0]?.title
                          : (g.lead?.currentStep ?? STATE_META[g.state].label)}
                      </span>
                    </span>
                    {g.tokPerSec > 0 ? (
                      <TpsChip value={g.tokPerSec} />
                    ) : (
                      <span className={`pill sm ${STATE_META[g.state].tone}`}>{STATE_META[g.state].label}</span>
                    )}
                  </button>
                ))}

              <div className="pop-section">
                设备{onlinePeers.length > 0 ? "（拖放文件可投递）" : ""}
              </div>
              {shownNodes.map((n) => {
                const isLocal = n.nodeId === localNodeId;
                const Icon = n.osPlatform === "linux" || n.tags.includes("server") ? Server : Laptop;
                const activeCount = n.sessions.filter((s) => s.state === "running" || s.state === "thinking").length;
                const offlineText = n.lastHeartbeatAt ? `离线 · 最后在线 ${fmtWallTime(n.lastHeartbeatAt)}` : "离线";
                return (
                  <button
                    key={n.nodeId}
                    className="pop-row"
                    onClick={() => open("/devices")}
                    onDragOver={(e) => {
                      if (!isLocal && n.online && e.dataTransfer?.types?.includes("Files")) {
                        e.preventDefault();
                        e.stopPropagation();
                      }
                    }}
                    onDrop={(e) => {
                      if (!isLocal && n.online) void handlePopoverDrop(e, n.nodeId);
                    }}
                  >
                    <span className="dev-icon" style={{ width: 32, height: 32, background: "transparent" }}>
                      <Icon />
                      <span className={`dot ${n.online ? "ok" : "muted"}`} style={{ borderColor: "#1c212c" }} />
                    </span>
                    <span style={{ minWidth: 0 }}>
                      <span className="pop-row-title truncate" style={{ display: "block" }}>
                        {n.displayName}
                      </span>
                      <span className="pop-row-sub truncate" style={{ display: "block" }}>
                        {isLocal ? "此电脑 · " : ""}
                        {n.online ? (activeCount > 0 ? `${activeCount} 个活跃会话` : "在线 · 空闲") : offlineText}
                      </span>
                    </span>
                    {isLocal ? (
                      <MoreHorizontal style={{ width: 18, height: 18, color: "var(--text-3)" }} />
                    ) : (
                      <span />
                    )}
                  </button>
                );
              })}
              {nodes.length > 3 && (
                <button className="pop-more" onClick={() => setExpanded((e) => !e)}>
                  {expanded ? (
                    <ChevronUp style={{ width: 16, height: 16 }} />
                  ) : (
                    <ChevronDown style={{ width: 16, height: 16 }} />
                  )}
                  {expanded ? "收起" : "展开显示"}
                </button>
              )}
              {nodes.length === 0 && <div className="pop-more">尚未连接任何设备</div>}
            </div>

            <div className="pop-foot">
              <span>
                {source === "demo"
                  ? "演示数据"
                  : source === "cloud"
                    ? "对等协同在线"
                    : source === "local"
                      ? "本机模式"
                      : "离线"}
              </span>
              <span className="num">
                {hotkeyLabel} · v{typeof __KIVO_APP_VERSION__ === "string" && __KIVO_APP_VERSION__ ? __KIVO_APP_VERSION__ : "0.8.8"}
              </span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
