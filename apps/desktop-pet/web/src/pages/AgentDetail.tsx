import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Bot,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  CircleDot,
  Clock3,
  Cpu,
  ExternalLink,
  Eye,
  EyeOff,
  FolderGit2,
  FolderOpen,
  Gauge,
  Layers,
  ListChecks,
  Maximize2,
  MessageSquare,
  Minimize2,
  MinusCircle,
  Pencil,
  Pin,
  PinOff,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Square,
  Terminal,
  User,
  Wrench,
  XCircle,
  Zap,
} from "lucide-react";
import { AgentBot, AgentIcon, Empty, Sparkline, StateDot, StatePill, TpsChip, useToast } from "../components/ui";
import { UnifiedQuotaStrip } from "../components/QuotaCard";
import { isTimelineScrollLocked, nextLockedScrollTop } from "../lib/timelineScroll";
import { SubagentOffice } from "../components/SubagentOffice";
import type { AgentGroup } from "../lib/aggregate";
import { STATE_META } from "../lib/agents";
import { desktop } from "../lib/desktop";
import { basename, fmtDuration, fmtNum, fmtTps, relTime } from "../lib/format";
import { hashQuery } from "../lib/router";
import { toolNote, runProgress, turnTiming, turnDuration } from "../lib/taskRows";
import { isSessionPinned, sessionDisplayTitle, sessionMetaKey } from "../lib/settings";
import { useKivo } from "../lib/store";
import type { PlanItem, SessionDetail, TimelineStep } from "../lib/types";

interface Props {
  group?: AgentGroup;
  navigate: (path: string) => void;
}

const KIND_ICON: Record<string, typeof Bot> = {
  user: User,
  tool: Wrench,
  phase: Layers,
  thinking: Brain,
  message: MessageSquare,
  system: Sparkles,
  approval: ShieldAlert,
  error: XCircle,
};

function toolIcon(step: TimelineStep) {
  if (step.kind !== "tool") return KIND_ICON[step.kind] ?? Circle;
  const t = (step.tool ?? "").toLowerCase();
  if (t.includes("command") || t.includes("shell") || t.includes("exec")) return Terminal;
  if (t.includes("file") || t.includes("patch")) return FolderGit2;
  if (t.includes("cua") || t.includes("mcp")) return Cpu;
  return Wrench;
}

function PlanIcon({ status }: { status: PlanItem["status"] }) {
  if (status === "done") return <CheckCircle2 style={{ color: "var(--ok)" }} />;
  if (status === "in_progress") return <CircleDot style={{ color: "var(--run)" }} />;
  if (status === "failed") return <XCircle style={{ color: "var(--err)" }} />;
  if (status === "skipped") return <MinusCircle style={{ color: "var(--text-3)" }} />;
  return <Circle style={{ color: "var(--text-3)" }} />;
}

export function AgentDetail({ group, navigate }: Props) {
  const { nodes:connectedNodes, fetchDetail, refresh, dispatch, abortSession, focusSession, settings, setAgentVisible, updateSessionMeta, isDemo, tick } = useKivo();
  const [selected, setSelected] = useState<string | undefined>(() => hashQuery().get("session") ?? undefined);
  const [sessionQuery, setSessionQuery] = useState("");
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [limit, setLimit] = useState(20);
  const [tlFilter, setTlFilter] = useState<"key" | "all" | "tools">("key");
  const [tlExpanded, setTlExpanded] = useState(false);
  const [openRows, setOpenRows] = useState<Record<string, boolean>>({});
  const [followOpen, setFollowOpen] = useState(false);
  const [followMode, setFollowMode] = useState<"resume" | "new">(() => (group?.type === "antigravity" ? "new" : "resume"));
  const [followModel, setFollowModel] = useState("");
  const [followPrompt, setFollowPrompt] = useState("");
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [busyAction, setBusyAction] = useState(false);
  const [toast, showToast] = useToast();
  const timelineRef = useRef<HTMLDivElement>(null);
  const prevTimelineHeightRef = useRef(0);
  const [timelineLocked, setTimelineLocked] = useState(false);
  const [newActivity, setNewActivity] = useState(false);
  const seenStepCount = useRef(0);

  const [collapsed,collapse]=useState(false);
  const sessionMeta = settings.sessionMeta ?? {};
  const sessions = useMemo(() => {
    const raw = group?.sessions ?? [];
    return [...raw].sort((a, b) => {
      const pa = isSessionPinned(a, sessionMeta) ? 1 : 0;
      const pb = isSessionPinned(b, sessionMeta) ? 1 : 0;
      const live=(state:string)=>Number(["running","thinking","waiting_approval"].includes(state));
      return live(b.state)-live(a.state)||pb-pa||Date.parse(b.updatedAt)-Date.parse(a.updatedAt);
    });
  }, [group?.sessions, sessionMeta]);
  const filteredSessions = useMemo(() => {
    const q = sessionQuery.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter((s) =>
      `${sessionDisplayTitle(s, sessionMeta)} ${s.title} ${s.currentStep ?? ""} ${s.workspacePath ?? ""}`.toLowerCase().includes(q)
    );
  }, [sessions, sessionQuery, sessionMeta]);
  const current = selected ? sessions.find((s) => `${s.nodeId}:${s.sessionId}` === selected) : filteredSessions[0] ?? sessions[0];
  const currentMeta = current ? sessionMeta[sessionMetaKey(current.adapterType, current.sessionId)] : undefined;
  const currentPinned = Boolean(currentMeta?.pinned);
  const currentHasAlias = Boolean(currentMeta?.alias?.trim());
  const currentDisplayTitle = current ? sessionDisplayTitle(current, sessionMeta) : "";
  const currentCanResume = Boolean(
    current && (current.adapterType !== "antigravity" || current.metadata?.resumable === true)
  );
  const key = current ? `${current.nodeId}:${current.adapterType}:${current.sessionId}` : "";
  const live = current?.state === "running" || current?.state === "thinking";
  const timing = turnTiming(current);
  const startup = current && connectedNodes.some(n=>n.nodeId===current.nodeId&&n.online) ? runProgress(current) : undefined;
  const stepNote = toolNote(current);
  const currentStep = timing || current?.metadata?.managedByKivo ? current?.currentStep : detail?.currentStep ?? current?.currentStep;
  const isHidden = Boolean(group && (settings.hiddenAgents ?? []).includes(group.type));

  useEffect(() => {
    setSelected(hashQuery().get("session") ?? undefined);
    setSessionQuery("");
    setDetail(null);
    setLimit(20);
    setOpenRows({});
    setFollowModel("");
  }, [group?.type]);

  useEffect(() => {
    setLimit(20);
    setOpenRows({});
    setRenameOpen(false);
    setFollowOpen(false);
    setFollowPrompt("");
    setFollowModel("");
    setDetail(null);
    setTimelineLocked(false);
    setNewActivity(false);
    seenStepCount.current = 0;
    prevTimelineHeightRef.current = 0;
    setFollowMode(currentCanResume ? "resume" : "new");
  }, [key, currentCanResume]);

  useLayoutEffect(() => {
    const el = timelineRef.current;
    if (!el) return;
    const prevHeight = prevTimelineHeightRef.current;
    if (prevHeight > 0 && timelineLocked) {
      el.scrollTop = nextLockedScrollTop(el.scrollTop, prevHeight, el.scrollHeight, true);
    }
    prevTimelineHeightRef.current = el.scrollHeight;
  }, [detail, limit, tlFilter, timelineLocked]);

  useEffect(() => {
    if (!current) return;
    let alive = true;
    const load = async (first: boolean) => {
      if (first) setLoading(true);
      const d = await fetchDetail(current.nodeId, current.adapterType, current.sessionId);
      if (!alive) return;
      setDetail(d);
      if (!first && timelineLocked && (d?.steps?.length ?? 0) > seenStepCount.current) setNewActivity(true);
      seenStepCount.current = d?.steps?.length ?? 0;
      setLoading(false);
    };
    void load(true);
    const iv = live ? setInterval(() => void load(false), isDemo ? 1500 : 2500) : undefined;
    return () => {
      alive = false;
      if (iv) clearInterval(iv);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, live]);

  const filteredSteps = useMemo(() => {
    const raw = [...(detail?.steps ?? [])].filter(s=>s.kind!=="thinking"||s.detail?.trim()).reverse();
    if (tlFilter === "tools") return raw.filter((s) => s.kind === "tool" || s.kind === "error" || s.kind === "approval");
    if (tlFilter === "key") {
      return raw.filter((s) => {
        if (s.kind === "system") return false;
        if (s.kind === "message" && !s.detail?.trim()) return false;
        return true;
      });
    }
    return raw;
  }, [detail, tlFilter]);

  const steps = useMemo(() => filteredSteps.slice(0, limit), [filteredSteps, limit]);

  const turns=useMemo(()=>{
    const visible=new Set(steps);
    const groups:TimelineStep[][]=[];
    let current:TimelineStep[]=[];
    for (const s of detail?.steps??[]){
      const boundary=(s.kind==="phase"&&/开始|started/i.test(s.title)) || s.kind==="user"&&current.some(p=>p.kind!=="phase");
      if(!groups.length||boundary){current=[];groups.push(current)}
      current.push(s);
    }
    return groups.map((entries,i)=>({n:i+1,items:entries.filter(x=>visible.has(x))})).filter(t=>t.items.length).reverse();
  },[steps,detail]);

  const m = detail?.metrics;
  // A managed CLI entry currently reports one launch, without model usage or a tool trace.
  const launchOnly = detail?.source === "kivo-managed" && !m?.stepsReported;
  const noUsage = detail?.source === "kivo-managed" && !m?.usageReported;
  const liveTps = live ? (current?.tokPerSec ?? m?.lastTokPerSec) : undefined;
  const plan = detail?.plan ?? [];
  const planDone = plan.filter((p) => p.status === "done" || p.status === "skipped").length;
  const nowTone = current?.state === "waiting_approval" || current?.state === "error" ? "warn" : live ? "running" : "idle";

  // Show either explicit subagents spawned by this session, or parallel running sessions of the same agent.
  const officeWorkers = useMemo(() => {
    if (detail?.subagents && detail.subagents.length > 0) {
      return { list: detail.subagents, subtitle: "实时同步每个子代理的工位状态与当前工具" };
    }
    const parallel = sessions.filter((s) => s.state === "running" || s.state === "thinking");
    if (parallel.length >= 2) {
      return {
        list: parallel.map((s) => ({
          id: `${s.nodeId}:${s.sessionId}`,
          role: s.title.slice(0, 18),
          type: "parallel",
          state: s.state,
          task: s.currentStep ?? s.title,
          currentTool: s.currentTool,
          startedAt: s.startedAt ?? s.updatedAt,
          updatedAt: s.updatedAt,
        })),
        subtitle: `${parallel.length} 个并行会话同时运行中`,
      };
    }
    return { list: [], subtitle: undefined };
  }, [detail?.subagents, sessions]);

  if (!group) {
    return (
      <div className="page-inner">
        <Empty title="没有找到这个 Agent" />
      </div>
    );
  }

  const meta = group.meta;
  if (selected && !current) {
    return <div className="page-inner"><div className="banner">
      <ShieldAlert /><span className="grow">目标会话暂不可用</span>
      <button className="btn sm" onClick={() => void refresh()}>刷新</button>
      <button className="btn sm" onClick={() => navigate("/agent/" + encodeURIComponent(group.type))}>查看全部会话</button>
    </div></div>;
  }
  const deviceId = hashQuery().get("node") ?? current?.nodeId;
  const dispatchable = deviceId ? group.hosts.some(h => h.node.nodeId === deviceId && h.adapter.capabilities.l2Dispatch) : group.canDispatch;
  void tick;

  return (
    <div className="page-inner">
      <section className="card agent-hero" style={{ ["--accent" as string]: meta.accent }}>
        <AgentBot type={group.type} state={group.state} size={96} lastActivityMs={group.lastActivityMs} tool={group.lead?.currentTool} step={group.lead?.currentStep} />
        <div style={{ flex: 1, minWidth: 0, position: "relative" }}>
          <div className="hstack" style={{ gap: 12 }}>
            <AgentIcon type={group.type} size={34} />
            <div className="agent-hero-name">{meta.name}</div>
            <StatePill state={group.state} />
            <TpsChip value={group.tokPerSec} />
          </div>
          <div className="muted" style={{ marginTop: 4 }}>
            {meta.vendor} · {meta.blurb}
          </div>
          <div className="agent-hero-tags">
            {hashQuery().get("node")&&<button className="tag" onClick={()=>navigate("/agent/"+group.type)}>全部设备</button>}
            {group.hosts.map((h) => (
              <button aria-pressed={hashQuery().get("node")===h.node.nodeId} onClick={()=>navigate("/agent/"+group.type+"?node="+encodeURIComponent(h.node.nodeId))} key={h.node.nodeId} className={`tag${h.adapter.running ? " on" : ""}`}>
                <span className={`dot ${h.node.online ? "ok" : "muted"}`} />
                {h.node.displayName}
                {h.adapter.running ? <span className="dim">· 运行中</span> : null}
              </button>
            ))}
            {group.hosts[0] && (
              <>
                <span className={`tag${group.hosts[0].adapter.capabilities.l1Watch ? " on" : ""}`}>
                  <CheckCircle2 /> 实时监控
                </span>
                <span className={`tag${group.canDispatch ? " on" : ""}`}>
                  {group.canDispatch ? <CheckCircle2 /> : <MinusCircle />} 远程派活
                </span>
              </>
            )}
            {!group.installed && <span className="tag">未在任何设备上检测到</span>}
          </div>
        </div>
        <div className="page-actions" style={{ position: "relative" }}>
          <details className="agent-more"><summary className="btn ghost" aria-label="更多操作">•••</summary><button
            className="btn ghost"
            onClick={async () => {
              if (isHidden) {
                await setAgentVisible(group.type, true);
                showToast(`已重新开启 ${meta.name}`);
              } else {
                await setAgentVisible(group.type, false);
                navigate("/");
              }
            }}
            title={isHidden ? "在侧栏和工位中重新显示" : "不用此 Agent？点击立即隐藏（可随时在设置中恢复）"}
          >
            {isHidden ? <Eye /> : <EyeOff />}
            {isHidden ? "恢复显示" : "隐藏"}
          </button>
          </details>
          <button className="btn primary" disabled={!dispatchable}
            onClick={() => navigate("/dispatch?" + new URLSearchParams({agent: group.type, ...(deviceId ? {node:deviceId} : {})}))}
            title={dispatchable ? "" : "当前设备暂不支持远程派发"}>
            <Send />
            派发任务
          </button>
        </div>
      </section>

      {group.installed && <UnifiedQuotaStrip group={group} />}

      {sessions.length === 0 ? (
        <div className="card">
          <Empty icon={<AgentBot type={group.type} state="idle" size={64} />} title={group.installed ? "还没有会话记录" : `这台设备上没有 ${meta.name}`}>
            {group.installed
              ? "当这个 Agent 开始工作时，它的步骤、计划与输出速度会实时出现在这里。"
              : "安装后，Kivo 会自动发现它并开始监控。也可以通过 Hook 把任意 Agent 的事件推送到 POST /api/hooks/<agent>。"}
          </Empty>
        </div>
      ) : (
        <div className={"detail-layout"+(collapsed?" wide-timeline":"")}>
          {!collapsed&&<div className="card session-card">
            <div className="card-head" style={{ paddingBottom: 6 }}>
              <div className="card-title">
                <ListChecks />
                会话
              </div>
              <button className="btn sm ghost" aria-label="收起会话" title="收起会话" onClick={()=>collapse(true)}>收起</button><span className="card-sub">
                {sessionQuery ? `${filteredSessions.length}/${sessions.length}` : `${sessions.length} 个`}
              </span>
            </div>
            {sessions.length > 4 && (
              <div className="session-search">
                <Search style={{ width: 13, height: 13, color: "var(--text-3)" }} />
                <input
                  placeholder="筛选标题或目录…"
                  value={sessionQuery}
                  onChange={(e) => setSessionQuery(e.target.value)}
                />
              </div>
            )}
            <div className="session-list">
              {filteredSessions.map((s) => {
                const k = `${s.nodeId}:${s.sessionId}`;
                const on = current && `${current.nodeId}:${current.sessionId}` === k;
                const node = group.hosts.find((h) => h.node.nodeId === s.nodeId)?.node;
                const pinned = isSessionPinned(s, sessionMeta);
                const displayTitle = sessionDisplayTitle(s, sessionMeta);
                return (
                  <button
                    key={k}
                    className={`session-item${on ? " active" : ""}${pinned ? " pinned" : ""}`}
                    onClick={() => setSelected(k)}
                    title={displayTitle !== s.title ? `${displayTitle}（原名：${s.title}）` : s.title}
                  >
                    <span className="session-item-top">
                      <StateDot state={s.state} />
                      <span className="session-item-title truncate"><code className="thread-id">{s.sessionId.slice(-7)}</code>{displayTitle}</span>
                      {pinned && <Pin className="session-pin-ico" aria-label="已置顶" />}
                    </span>
                    {s.currentStep && <span className="session-item-step truncate">{s.currentStep}</span>}
                    <span className="session-item-meta">
                      <span>{relTime(s.updatedAt)}</span>
                      {node && group.hosts.length > 1 && (
                        <span className="meta-host" title={node.displayName}>
                          · {node.displayName}
                        </span>
                      )}
                      {s.progress && (
                        <span className="num">
                          · {s.progress.done}/{s.progress.total}
                        </span>
                      )}
                      {s.tokPerSec && (s.state === "running" || s.state === "thinking") ? (
                        <span className="num" style={{ color: "#a5c8ff" }}>
                          · {fmtTps(s.tokPerSec)} tok/s
                        </span>
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>}

          <div style={{ minWidth: 0 }}>
            {collapsed&&<button className="btn sm ghost" style={{marginBottom:8}} onClick={()=>collapse(false)}><ListChecks/>展开会话</button>}
            <div className={`now-step ${nowTone}`}>
              {live ? <AgentBot type={group.type} state={current?.state ?? "running"} size={32} shadow={false} tool={current?.currentTool} step={currentStep} seed="now" /> : <AgentBot type={group.type} state={current?.state ?? "idle"} size={32} shadow={false} />}
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="now-step-label">
                  {timing?.live ? "本轮结束" : stepNote && live ? "任务进行中" : startup ? startup.label+" · "+startup.elapsed : live ? "正在进行" : current?.state === "waiting_approval" ? "等待你的确认" : "最后一步"}
                  {timing && " · " + turnDuration(timing)}
                </div>
                <div className="now-step-title truncate" title={currentStep}>{currentStep ?? currentDisplayTitle ?? "—"}</div>
                {stepNote && !currentStep?.includes("未成功") && <small className="run-tool-note" role="status">{stepNote}</small>}
                {timing?.live && timing.replyAt && current?.summary && (
                  <div className="truncate" title={current.summary}>{current.summary}</div>
                )}
                <div className="muted hstack" style={{ gap: 12, marginTop: 4, fontSize: 12 }}>
                  <span
                    className="truncate"
                    style={{ maxWidth: 360 }}
                    title={currentHasAlias && current ? `${currentDisplayTitle}（原名：${current.title}）` : currentDisplayTitle}
                  >
                    {currentPinned ? "★ " : ""}
                    {currentDisplayTitle}
                  </span>
                  {(detail?.workspacePath ?? current?.workspacePath) && (
                    <span className="mono truncate dim" style={{ maxWidth: 260 }}>
                      {detail?.workspacePath ?? current?.workspacePath}
                    </span>
                  )}
                </div>
              </div>
              {timing?.live ? <span className="run-finishing">正在收尾</span> : current && <StatePill state={current.state} />}
            </div>

            {current && (
              <div className="session-toolbar">
                <button
                  className={`btn sm ${currentPinned ? "pinned-btn" : "ghost"}`}
                  onClick={async () => {
                    await updateSessionMeta(current.adapterType, current.sessionId, { pinned: !currentPinned });
                    showToast(!currentPinned ? "已置顶该会话（仅 Kivo 内生效）" : "已取消置顶");
                  }}
                  title="在 Kivo 会话列表中置顶（跨设备同步，不影响原 Agent）"
                >
                  {currentPinned ? <PinOff /> : <Pin />}
                  {currentPinned ? "已置顶" : "置顶"}
                </button>
                <button
                  className="btn sm ghost"
                  onClick={() => {
                    setRenameDraft(sessionMeta?.[sessionMetaKey(current.adapterType,current.sessionId)]?.alias||current.title);
                    setRenameOpen((v) => !v);
                  }}
                  title="仅在 Kivo 内重命名该会话，不改动原 Agent 项目名"
                >
                  <Pencil />
                  重命名
                </button>
                {(detail?.workspacePath ?? current.workspacePath) && desktop?.openPath && (
                  <button
                    className="btn sm ghost"
                    onClick={async () => {
                      const ok = await desktop?.openPath?.(detail?.workspacePath ?? current.workspacePath ?? "");
                      showToast(ok ? "已在文件管理器中打开目录" : "目录不存在或无法打开");
                    }}
                  >
                    <FolderOpen />
                    打开目录
                  </button>
                )}
                {group.hosts.some((h) => h.node.nodeId === current.nodeId && h.adapter.capabilities.l2FocusWindow) && (
                  <button
                    className="btn sm ghost"
                    onClick={async () => {
                      const ok = await focusSession(current.nodeId, current.adapterType, current.sessionId);
                      showToast(ok ? "已唤起客户端窗口" : "未能唤起窗口");
                    }}
                  >
                    <ExternalLink />
                    切换窗口
                  </button>
                )}
                {group.hosts.some((h) => h.node.nodeId === current.nodeId && h.adapter.capabilities.l2Dispatch) && (
                  <button className="btn sm primary" onClick={() => setFollowOpen((v) => !v)}>
                    <Send />
                    快速追问
                  </button>
                )}
                {live && current.metadata?.canStop === true && typeof current.metadata.runId==="string" && group.hosts.some((h) => h.node.nodeId === current.nodeId && h.adapter.capabilities.l2Abort) && (
                  <button
                    className="btn sm danger"
                    disabled={busyAction}
                    onClick={async () => {
                      setBusyAction(true);
                      const ok = await abortSession(current.nodeId, current.adapterType, current.sessionId, String(current.metadata!.runId));
                      setBusyAction(false);
                      showToast(ok ? "已确认 CLI 退出" : "未确认退出，请刷新状态");
                    }}
                  >
                    <Square />
                    中止任务
                  </button>
                )}
              </div>
            )}

            {renameOpen && current && (
              <div className="card followup-bar rename-bar">
                <input
                  className="input"
                  autoFocus
                  maxLength={80}
                  placeholder={`为「${current.title}」设置 Kivo 别名（仅 Kivo 内显示，不动原 Agent）…`}
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onKeyDown={async (e) => {
                    if (e.key === "Escape") {
                      setRenameOpen(false);
                    } else if (e.key === "Enter") {
                      const trimmed = renameDraft.trim();
                      const nextAlias = trimmed && trimmed !== current.title ? trimmed : "";
                      await updateSessionMeta(current.adapterType, current.sessionId, { alias: nextAlias });
                      setRenameOpen(false);
                      showToast(nextAlias ? "已重命名（仅 Kivo 内生效）✓" : "已恢复原会话名");
                    }
                  }}
                />
                {currentHasAlias && (
                  <button
                    type="button"
                    className="btn sm ghost"
                    onClick={async () => {
                      await updateSessionMeta(current.adapterType, current.sessionId, { alias: "" });
                      setRenameOpen(false);
                      showToast("已恢复原会话名");
                    }}
                    title={`恢复为原名：${current.title}`}
                  >
                    <RotateCcw />
                    恢复原名
                  </button>
                )}
                <button
                  type="button"
                  className="btn sm primary"
                  onClick={async () => {
                    const trimmed = renameDraft.trim();
                    const nextAlias = trimmed && trimmed !== current.title ? trimmed : "";
                    await updateSessionMeta(current.adapterType, current.sessionId, { alias: nextAlias });
                    setRenameOpen(false);
                    showToast(nextAlias ? "已重命名（仅 Kivo 内生效）✓" : "已恢复原会话名");
                  }}
                >
                  保存
                </button>
              </div>
            )}

            {followOpen && current && group.hosts.some((h) => h.node.nodeId === current.nodeId && h.adapter.capabilities.l2Dispatch) && (() => {
              const hostModels =
                group.hosts.find((h) => h.node.nodeId === current.nodeId)?.adapter.availableModels ?? [];
              const sendFollowUp = async () => {
                if (!followPrompt.trim() || busyAction) return;
                setBusyAction(true);
                const rawPrompt = followPrompt.trim();
                const finalPrompt =
                  followMode === "new"
                    ? `[延续自会话「${currentDisplayTitle}」] ${rawPrompt}`
                    : rawPrompt;
                const res = await dispatch({
                  nodeId: current.nodeId,
                  adapterType: current.adapterType,
                  sessionId: followMode === "resume" ? current.sessionId : undefined,
                  model: followModel || undefined,
                  workspacePath: detail?.workspacePath ?? current.workspacePath,
                  prompt: finalPrompt,
                  title: followMode === "new" ? rawPrompt.slice(0, 48) : undefined,
                  source: "pet",
                });
                setBusyAction(false);
                if (res.dispatched || res.requiresApproval || res.queued) {
                  setFollowPrompt("");
                  setFollowOpen(false);
                  if (res.dispatched && res.sessionId && followMode === "new") {
                    setSelected(`${current.nodeId}:${res.sessionId}`);
                  }
                }
                showToast(
                  res.dispatched
                    ? followMode === "resume"
                      ? res.message || "已向原会话发送追问 ✓"
                      : "已携带上下文新开可追问会话 ✓"
                    : res.requiresApproval
                      ? "已提交审批中心"
                      : res.message
                );
              };
              return (
                <div className="card followup-bar" style={{ flexWrap: "wrap" }}>
                  <div className="tl-tabs" style={{ flexShrink: 0 }}>
                    <button
                      type="button"
                      className={`tl-tab${followMode === "resume" ? " on" : ""}`}
                      onClick={() => setFollowMode("resume")}
                      title={
                        current.adapterType === "antigravity"
                          ? "仅支持延续由 agy CLI 创建的会话；桌面端会话请使用「开新会话」"
                          : "直接向当前原会话追加下一轮指令"
                      }
                    >
                      延续原会话
                    </button>
                    <button
                      type="button"
                      className={`tl-tab${followMode === "new" ? " on" : ""}`}
                      onClick={() => setFollowMode("new")}
                      title="自动带上原会话标题与当前目录，开启一条新会话执行"
                    >
                      开新会话
                    </button>
                  </div>
                  {hostModels.length > 0 && (
                    <select
                      className="composer-model-select"
                      style={{ height: 32, maxWidth: 190 }}
                      value={followModel}
                      onChange={(e) => setFollowModel(e.target.value)}
                      title="选择本次追问/新会话使用的模型"
                    >
                      <option value="">默认模型</option>
                      {hostModels.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  )}
                  <input
                    className="input"
                    autoFocus
                    placeholder={
                      followMode === "resume"
                        ? `直接向当前会话「${currentDisplayTitle.slice(0, 24)}」继续追问…`
                        : `带着「${currentDisplayTitle.slice(0, 20)}」的上下文与目录开新会话…`
                    }
                    value={followPrompt}
                    onChange={(e) => setFollowPrompt(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void sendFollowUp();
                    }}
                  />
                  <button
                    className="btn sm primary"
                    disabled={busyAction || !followPrompt.trim()}
                    onClick={() => void sendFollowUp()}
                  >
                    <Send />
                    {busyAction ? "发送中…" : followMode === "resume" ? "追问" : "发送"}
                  </button>
                </div>
              );
            })()}

            <div className="grid g-4" style={{ marginBottom: 16 }}>
              <div className="card metric">
                <div className="metric-label">
                  <Gauge style={{ color:live?"#93c5fd":"var(--text-3)" }} /> {live?"输出速度":"上次均速"}
                </div>
                <div className="metric-speed-row">
                  <div className="metric-value" style={{ color: liveTps ? "var(--run)" : "var(--text-2)" }}>
                    {fmtTps(live ? liveTps : m?.avgTokPerSec)}
                    <small>tok/s</small>
                  </div>
                  {(m?.tokPerSecHistory?.length ?? 0) >= 2 && (
                    <div className="metric-spark-inline">
                      <Sparkline data={m?.tokPerSecHistory ?? []} width={68} height={24} />
                    </div>
                  )}
                </div>
                <div className="metric-sub">
                  <span>均 {fmtTps(m?.avgTokPerSec)}</span>
                  <span>峰 {fmtTps(m?.peakTokPerSec)}</span>
                </div>
              </div>
              <div className="card metric">
                <div className="metric-label">
                  <Zap style={{ color: "#5eead4" }} /> 输出 Tokens
                </div>
                <div className="metric-value">{noUsage ? "—" : fmtNum(m?.outputTokens)}</div>
                <div className="metric-sub">
                  {noUsage ? <span>用量未上报</span> : <span>输入 {fmtNum(m?.inputTokens)}</span>}
                  {m?.cacheReadTokens ? <span>缓存 {fmtNum(m.cacheReadTokens)}</span> : null}
                </div>
              </div>
              <div className="card metric">
                <div className="metric-label">
                  <Wrench style={{ color: "#c4b5fd" }} /> 步骤 / 工具调用
                </div>
                <div className="metric-value">
                  {launchOnly ? "—" : m?.stepCount ?? "—"}
                  <small> 步 · {launchOnly ? "—" : m?.toolCalls ?? "—"} 次工具</small>
                </div>
                <div className="metric-sub">
                  <span>{launchOnly ? "执行明细未上报" : plan.length ? `计划 ${planDone}/${plan.length}` : "无显式计划"}</span>
                </div>
              </div>
              <div className="card metric">
                <div className="metric-label">
                  <Clock3 style={{ color: "#fcd34d" }} /> 运行时长
                </div>
                <div className="metric-value" style={{ fontSize: 22 }}>
                  {m?.durationSec ? fmtDuration(m.durationSec * 1000) : "—"}
                </div>
                <div className="metric-sub truncate">
                  <span className="truncate">{m?.model ?? current?.model ?? "模型未知"}</span>
                </div>
              </div>
            </div>

            {officeWorkers.list.length > 0 && (
              <SubagentOffice adapterType={group.type} subagents={officeWorkers.list} subtitle={officeWorkers.subtitle} />
            )}

            {plan.length > 0 && (
              <div className="card" style={{ marginBottom: 16 }}>
                <div className="card-head">
                  <div className="card-title">
                    <ListChecks />
                    任务计划
                  </div>
                  <span className="card-sub num">
                    {planDone}/{plan.length} 完成
                  </span>
                </div>
                <div className="plan-bar">
                  <i style={{ width: `${(planDone / plan.length) * 100}%` }} />
                </div>
                <div className="plan">
                  {plan.map((p, i) => (
                    <div key={i} className={`plan-item ${p.status}`}>
                      <PlanIcon status={p.status} />
                      <span>{p.title}</span>
                      {p.status === "in_progress" && (
                        <span className="pill sm run" style={{ marginLeft: "auto" }}>
                          进行中
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="card timeline-card">
              <div className="card-head tl-head">
                <div className="card-title">
                  <Layers />
                  执行时间线
                  {detail && <span className="tl-count num">{filteredSteps.length}</span>}
                </div>
                <div className="tl-controls">
                  <div className="tl-tabs" role="tablist" aria-label="筛选时间线">
                    <button className={`tl-tab${tlFilter === "key" ? " on" : ""}`} onClick={() => setTlFilter("key")}>
                      关键
                    </button>
                    <button className={`tl-tab${tlFilter === "tools" ? " on" : ""}`} onClick={() => setTlFilter("tools")}>
                      工具
                    </button>
                    <button className={`tl-tab${tlFilter === "all" ? " on" : ""}`} onClick={() => setTlFilter("all")}>
                      全部
                    </button>
                  </div>
                  <button
                    className="tl-size-btn"
                    onClick={() => setTlExpanded((v) => !v)}
                    title={tlExpanded ? "收起为紧凑滚动区" : "展开显示更多高度"}
                  >
                    {tlExpanded ? <Minimize2 /> : <Maximize2 />}
                    {tlExpanded ? "紧凑" : "展开"}
                  </button>
                </div>
              </div>
              {!detail && !loading ? (
                <Empty title="这个会话暂时没有可读的步骤日志">
                  {group.type === "workbuddy"
                    ? "该条记录为旧版 CLI 占位会话，无 JSONL 轨迹。新版 WorkBuddy 桌面会话会自动展示完整步骤时间线。"
                    : "会话启动后会自动出现步骤。"}
                </Empty>
              ) : filteredSteps.length === 0 && !loading ? (
                <div className="tl-empty">
                  当前筛选下暂无步骤，
                  <button className="tl-link" onClick={() => setTlFilter("all")}>
                    查看全部 {detail?.steps.length ?? 0} 条记录
                  </button>
                </div>
              ) : (
                <>
                  <div
                    className={`timeline${tlExpanded ? " expanded" : ""}`}
                    ref={timelineRef}
                    onScroll={(e) => {
                      const el = e.currentTarget;
                      const locked = isTimelineScrollLocked(el.scrollTop, 48);
                      setTimelineLocked(locked);
                      if (!locked) setNewActivity(false);
                    }}
                  >
                    {newActivity && (
                      <button
                        type="button"
                        className="timeline-new"
                        onClick={() => {
                          const el = timelineRef.current;
                          if (el) el.scrollTo({ top: 0, behavior: settings.reduced ? "auto" : "smooth" });
                          setTimelineLocked(false);
                          setNewActivity(false);
                        }}
                      >
                        有新动态 · 回到最新
                      </button>
                    )}
                    {turns.map(({ n, items }, i) => (
                      <details className="turn-card" key={`${key}-turn-${n}`} open={i === 0 ? true : undefined}>
                        <summary>
                          第 {n} 轮 <small>{items.length} 步</small>
                        </summary>
                        {items.map((s) =>
                          s.kind === "phase" ? (
                            <div key={s.id} className="tl-phase-line">
                              {s.title}
                            </div>
                          ) : (
                            <TimelineRow
                              key={s.id}
                              step={s}
                              expanded={Boolean(openRows[s.id])}
                              onToggle={() => setOpenRows((prev) => ({ ...prev, [s.id]: !prev[s.id] }))}
                            />
                          ),
                        )}
                      </details>
                    ))}
                    {filteredSteps.length > limit && (
                      <div className="tl-more">
                        <button className="btn sm ghost" onClick={() => setLimit((n) => n + 30)}>
                          <ChevronDown />
                          加载更多（还有 {filteredSteps.length - limit} 步）
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="tl-foot">
                    <span>
                      显示 {steps.length} / {filteredSteps.length} 步 · 最新轮在上，轮内正序
                    </span>
                    <span className="dim">来源 {detail?.source ?? "—"}</span>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
      {toast}
    </div>
  );
}

function TimelineRow({ step, expanded, onToggle }: { step: TimelineStep; expanded: boolean; onToggle: () => void }) {
  const Icon = toolIcon(step);
  const formattedDetail = step.detail
    ? step.kind === "tool" && /[\\/]/.test(step.detail) && !step.detail.includes(" ")
      ? `${basename(step.detail)}  ·  ${step.detail}`
      : step.detail
    : undefined;
  const expandable = Boolean(formattedDetail && formattedDetail.length > 72);

  return (
    <div
      className={`tl-item k-${step.kind} st-${step.status}${expandable ? " clickable" : ""}${expanded ? " open" : ""}`}
      onClick={expandable ? onToggle : undefined}
    >
      <span className={`tl-icon ${step.kind}`}>
        <Icon />
      </span>
      <div style={{ minWidth: 0 }}>
        <div className="tl-title">
          <span className="truncate">{step.title}</span>
          {step.status === "running" && <span className="pill sm run">执行中</span>}
          {step.status === "error" && <span className="pill sm err">失败</span>}
          {expandable && (
            <span className="tl-chev" aria-hidden="true">
              {expanded ? <ChevronUp /> : <ChevronDown />}
            </span>
          )}
        </div>
        {formattedDetail && <div className={`tl-detail${expanded ? " full" : " one-line"}`}>{formattedDetail}</div>}
      </div>
      <div className="tl-meta">
        <span className="tl-meta-main">
          {relTime(step.startedAt)}
          {step.durationMs !== undefined ? ` · ${fmtDuration(step.durationMs)}` : ""}
        </span>
        {step.tokPerSec ? (
          <span className="tl-meta-tps">{fmtTps(step.tokPerSec)} tok/s</span>
        ) : step.outputTokens ? (
          <span>{fmtNum(step.outputTokens)} tok</span>
        ) : null}
      </div>
    </div>
  );
}

export { STATE_META };
