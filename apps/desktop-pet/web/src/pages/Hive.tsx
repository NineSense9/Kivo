import { useEffect, useMemo, useState } from "react";
import {
  AlertOctagon,
  ArrowUpRight,
  CheckCircle2,
  ClipboardPaste,
  Cpu,
  Crown,
  Edit3,
  FolderSearch,
  Hexagon,
  Laptop,
  Loader2,
  MessageSquarePlus,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Trash2,
  Users,
} from "lucide-react";
import { SeatedDeskBot } from "../components/pixel/SeatedDeskBot";
import { ACTIVITY_LABEL } from "../components/pixel/sprites";
import { RemoteFolderModal } from "../components/RemoteFolderModal";
import { AgentIcon, StateDot, TpsChip, useToast } from "../components/ui";
import { activityFor } from "../lib/activity";
import type { AgentGroup } from "../lib/aggregate";
import { agentMeta } from "../lib/agents";
import { desktop } from "../lib/desktop";
import { basename, fmtNum, fmtTps, relTime } from "../lib/format";
import { sessionDisplayTitle } from "../lib/settings";
import { hashQuery } from "../lib/router";
import { useKivo } from "../lib/store";
import type {
  AgentState,
  HiveQueenMode,
  HiveSession,
  HiveStatus,
  HiveWorkerStatus,
  HiveWorkerTask,
  MachineNode,
} from "../lib/types";

const HIVE_STATUS_META: Record<HiveStatus, { label: string; tone: string }> = {
  planning: { label: "蜂后拆单中", tone: "run" },
  ready: { label: "待放蜂", tone: "ok" },
  running: { label: "蜂群执行中", tone: "run" },
  reviewing: { label: "蜂后验收中", tone: "run" },
  completed: { label: "已完成", tone: "ok" },
  aborted: { label: "已急停", tone: "err" },
  error: { label: "需要处理", tone: "err" },
};

const WORKER_STATUS_META: Record<HiveWorkerStatus, { label: string; tone: string; agentState: AgentState }> = {
  reconciling: { label: "核对签收", tone: "warn", agentState: "paused" },
  stop_unconfirmed: { label: "待核实", tone: "warn", agentState: "paused" },
  draft: { label: "待放蜂", tone: "muted", agentState: "idle" },
  queued: { label: "排队中", tone: "warn", agentState: "idle" },
  running: { label: "干活中", tone: "run", agentState: "running" },
  waiting_approval: { label: "待审批", tone: "warn", agentState: "waiting_approval" },
  done: { label: "已完成", tone: "ok", agentState: "done" },
  error: { label: "出错", tone: "err", agentState: "error" },
  aborted: { label: "已中止", tone: "muted", agentState: "paused" },
};

const GOAL_TEMPLATES = [
  {
    label: "全栈功能并行开发",
    goal: "将需求拆分为后端接口、前端界面与自动化测试三个并行工蜂，明确接口契约后并发实现并验证编译通过。",
  },
  {
    label: "全库单测与 Bug 排查",
    goal: "扫描当前仓库的报错、边界条件与测试覆盖盲区，分模块并行修复缺陷并补充单元测试。",
  },
  {
    label: "多机重构与文档补齐",
    goal: "对核心模块进行代码精简、类型加固与 README/架构文档同步更新，各模块由不同设备上的 Agent 并行推进。",
  },
];

function dispatchableAdaptersOnNode(node?: MachineNode) {
  if (!node) return [];
  return node.adapters.filter((a) => a.installed && a.capabilities.l2Dispatch);
}

export function HivePage({ groups, navigate }: { groups: AgentGroup[]; navigate: (p: string) => void }) {
  const {
    nodes,
    localNodeId,
    settings,
    llmProfile,
    hives,
    createHive,
    updateHive,
    deleteHive,
    planHive,
    applyHivePlan,
    launchHive,
    abortHive,
    reviewHive,
    addHiveBlackboard,
    hiveWorkerAction,
  } = useKivo();

  const [toast, showToast] = useToast();
  const [selectedHiveId, setSelectedHiveId] = useState<string | null>(() => hashQuery().get("id") ?? hives[0]?.hiveId ?? null);
  const [creating, setCreating] = useState(() => hives.length === 0);

  // New Hive form state
  const dispatchableNodes = useMemo(
    () => nodes.filter((n) => dispatchableAdaptersOnNode(n).length > 0),
    [nodes]
  );
  const defaultQueenNode =
    dispatchableNodes.find((n) => n.nodeId === localNodeId && n.online) ??
    dispatchableNodes.find((n) => n.online) ??
    dispatchableNodes[0];

  const [goal, setGoal] = useState("");
  const [hiveTitle, setHiveTitle] = useState("");
  const [queenMode, setQueenMode] = useState<HiveQueenMode>("agent");
  const [queenNodeId, setQueenNodeId] = useState<string>(defaultQueenNode?.nodeId ?? "");
  const [queenAdapter, setQueenAdapter] = useState<string>("antigravity");
  const [queenModel, setQueenModel] = useState<string>("");
  const [queenSessionId, setQueenSessionId] = useState<string>("");
  const [queenWorkspace, setQueenWorkspace] = useState<string>("");
  const [maxConcurrency, setMaxConcurrency] = useState<number>(4);
  const [busyCreate, setBusyCreate] = useState(false);

  // Active Hive interactive state
  const [busyAction, setBusyAction] = useState(false);
  const [editingWorkerId, setEditingWorkerId] = useState<string | null>(null);
  const [pastePlanOpen, setPastePlanOpen] = useState(false);
  const [pastePlanText, setPastePlanText] = useState("");
  const [bbDraft, setBbDraft] = useState("");

  // Remote folder browser modal target (either queen workspace or a specific worker)
  const [folderPicker, setFolderPicker] = useState<
    | { target: "queen"; node: MachineNode; initialPath: string }
    | { target: "worker"; workerId: string; node: MachineNode; initialPath: string }
    | null
  >(null);

  useEffect(() => {
    if (!queenNodeId && defaultQueenNode?.nodeId) {
      setQueenNodeId(defaultQueenNode.nodeId);
    }
  }, [queenNodeId, defaultQueenNode?.nodeId]);

  const queenNode =
    dispatchableNodes.find((n) => n.nodeId === queenNodeId) ?? defaultQueenNode;
  const queenNodeAdapters = useMemo(() => dispatchableAdaptersOnNode(queenNode), [queenNode]);

  useEffect(() => {
    if (queenNodeAdapters.length > 0 && !queenNodeAdapters.some((a) => a.type === queenAdapter)) {
      setQueenAdapter(queenNodeAdapters[0].type);
      setQueenModel("");
      setQueenSessionId("");
    }
  }, [queenNodeAdapters, queenAdapter]);

  const queenAdapterObj = queenNodeAdapters.find((a) => a.type === queenAdapter) ?? queenNodeAdapters[0];
  const queenModels = queenAdapterObj?.availableModels ?? [];
  const queenSessions = useMemo(() => {
    if (!queenNode || !queenAdapterObj) return [];
    return queenNode.sessions.filter((s) => s.adapterType === queenAdapterObj.type).slice(0, 12);
  }, [queenNode, queenAdapterObj]);

  useEffect(() => {
    if (!selectedHiveId && hives.length > 0 && !creating) {
      setSelectedHiveId(hives[0].hiveId);
    }
    if (selectedHiveId && !hives.some((h) => h.hiveId === selectedHiveId)) {
      setSelectedHiveId(hives[0]?.hiveId ?? null);
      if (hives.length === 0) setCreating(true);
    }
  }, [hives, selectedHiveId, creating]);

  const activeHive: HiveSession | undefined = useMemo(
    () => hives.find((h) => h.hiveId === selectedHiveId) ?? hives[0],
    [hives, selectedHiveId]
  );

  const openDirPicker = async (
    target: "queen" | "worker",
    node: MachineNode | undefined,
    currentPath: string,
    workerId?: string
  ) => {
    if (!node) {
      showToast("请先选择目标设备");
      return;
    }
    const isLocal = Boolean(localNodeId && node.nodeId === localNodeId);
    if (isLocal && desktop?.pickDirectory) {
      const picked = await desktop.pickDirectory(currentPath || undefined);
      if (!picked) return;
      if (target === "queen") {
        setQueenWorkspace(picked);
      } else if (activeHive && workerId) {
        const nextWorkers = activeHive.workers.map((w) =>
          w.workerId === workerId ? { ...w, workspacePath: picked } : w
        );
        await updateHive(activeHive.hiveId, { workers: nextWorkers });
      }
      return;
    }
    if (!node.online) {
      showToast(`设备「${node.displayName}」当前离线，请手动输入目录路径`);
      return;
    }
    if (target === "queen") {
      setFolderPicker({ target: "queen", node, initialPath: currentPath });
    } else if (workerId) {
      setFolderPicker({ target: "worker", workerId, node, initialPath: currentPath });
    }
  };

  const handleCreateHive = async (autoPlan: boolean) => {
    if (!goal.trim()) {
      showToast("请先写下要交给蜂巢完成的大目标");
      return;
    }
    setBusyCreate(true);
    const starterWorkers: Array<Partial<HiveWorkerTask>> | undefined = autoPlan
      ? undefined
      : [
          {
            workerId: "w-1",
            role: "主实现工蜂",
            title: "实现核心逻辑",
            prompt: goal.trim(),
            nodeId: queenNode?.nodeId,
            adapterType: queenAdapterObj?.type ?? "antigravity",
            model: queenModel || undefined,
            workspacePath: queenWorkspace || undefined,
          },
          {
            workerId: "w-2",
            role: "测试审查工蜂",
            title: "验证测试与审查边界",
            prompt: `针对总目标补充单元测试并审查潜在边界问题：${goal.trim()}`,
            nodeId:
              dispatchableNodes.find((n) => n.nodeId !== queenNode?.nodeId && n.online)?.nodeId ??
              queenNode?.nodeId,
            adapterType:
              dispatchableAdaptersOnNode(
                dispatchableNodes.find((n) => n.nodeId !== queenNode?.nodeId && n.online) ?? queenNode
              ).find((a) => a.type === "codex" || a.type === "claude-code")?.type ??
              queenAdapterObj?.type ??
              "codex",
            workspacePath: queenWorkspace || undefined,
          },
        ];

    const res = await createHive({
      title: hiveTitle.trim() || undefined,
      goal: goal.trim(),
      queen:
        queenMode === "agent"
          ? {
              mode: "agent",
              nodeId: queenNode?.nodeId,
              adapterType: queenAdapterObj?.type ?? queenAdapter,
              model: queenModel || undefined,
              sessionId: queenSessionId || undefined,
              workspacePath: queenWorkspace.trim() || undefined,
            }
          : {
              mode: "llm",
              workspacePath: queenWorkspace.trim() || undefined,
            },
      maxConcurrency,
      workers: starterWorkers,
      autoPlan,
    });
    setBusyCreate(false);
    if (res.ok && res.hive) {
      setSelectedHiveId(res.hive.hiveId);
      setCreating(false);
      setGoal("");
      setHiveTitle("");
      showToast(autoPlan ? "已唤醒蜂后开始拆单 ✓" : "已创建空白蜂巢，可自由编排工蜂 ✓");
    } else {
      showToast(res.error ?? "创建蜂巢失败");
    }
  };

  const addBlankWorker = async (hive: HiveSession) => {
    let idx = 1;
    while (hive.workers.some(w => w.workerId === "w-" + idx)) idx++;
    const altNode =
      dispatchableNodes[idx % Math.max(1, dispatchableNodes.length)] ?? defaultQueenNode;
    const altAdapter = dispatchableAdaptersOnNode(altNode)[0]?.type ?? "antigravity";
    const next: HiveWorkerTask = {
      workerId: `w-${idx}`,
      role: `工蜂 ${idx}`,
      title: `子任务 ${idx}`,
      prompt: "",
      nodeId: altNode?.nodeId,
      adapterType: altAdapter,
      workspacePath: altNode?.nodeId === hive.queen.nodeId ? hive.queen.workspacePath : undefined,
      status: "draft",
    };
    const ok = await updateHive(hive.hiveId, { workers: [...hive.workers, next] });
    if (ok) {
      setEditingWorkerId(next.workerId);
      showToast(`已新增工蜂 ${next.workerId}`);
    }
  };

  const saveWorkerPatch = async (hive: HiveSession, workerId: string, patch: Partial<HiveWorkerTask>) => {
    const nextWorkers = hive.workers.map((w) => (w.workerId === workerId ? { ...w, ...patch } : w));
    await updateHive(hive.hiveId, { workers: nextWorkers });
  };

  const removeWorker = async (hive: HiveSession, workerId: string) => {
    const nextWorkers = hive.workers
      .filter((w) => w.workerId !== workerId)
      .map((w) => ({
        ...w,
        dependsOn: w.dependsOn?.filter((d) => d !== workerId),
      }));
    await updateHive(hive.hiveId, { workers: nextWorkers });
    if (editingWorkerId === workerId) setEditingWorkerId(null);
  };

  const nodeDisplayName = (nodeId?: string) =>
    nodes.find((n) => n.nodeId === nodeId)?.displayName ?? nodeId ?? "自动分配";

  const pendingStop = Boolean(activeHive?.queenApprovalId) || activeHive?.workers.some(w => w.status === "stop_unconfirmed" || w.status === "reconciling");
  const locked = pendingStop || activeHive?.status === "running" || activeHive?.status === "reviewing";
  const activeTotalTps = (activeHive?.workers ?? []).reduce((s, w) => s + (w.tokPerSec ?? 0), 0);
  const activeDoneCount = (activeHive?.workers ?? []).filter((w) => w.status === "done").length;
  const activeRunningCount = (activeHive?.workers ?? []).filter((w) => w.status === "running").length;
  const activeTotalTokens = (activeHive?.workers ?? []).reduce((s, w) => s + (w.outputTokens ?? 0), 0);

  return (
    <div className="page-inner hive-page">
      <div className="page-head">
        <div>
          <div className="page-title hstack" style={{ gap: 10 }}>
            <Hexagon style={{ width: 22, height: 22, color: "#fbbf24" }} />
            蜂巢模式
            <span className="pill sm warn" style={{ fontWeight: 700 }}>
              Hive Swarm
            </span>
          </div>
          <div className="page-desc">
            由蜂后拆分任务，按依赖顺序分配到不同设备。
          </div>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className={`btn${creating ? " primary" : ""}`}
            onClick={() => setCreating((v) => !v)}
          >
            <Plus />
            {creating && activeHive ? "返回当前蜂巢" : "新建蜂巢"}
          </button>
        </div>
      </div>

      {/* Saved Hives Strip */}
      {hives.length > 0 && (
        <div className="hive-strip">
          {hives.slice(0, 8).map((h) => {
            const st = HIVE_STATUS_META[h.status];
            const isSel = !creating && activeHive?.hiveId === h.hiveId;
            const done = h.workers.filter((w) => w.status === "done").length;
            return (
              <button
                key={h.hiveId}
                type="button"
                className={`hive-tab${isSel ? " on" : ""}`}
                onClick={() => {
                  setSelectedHiveId(h.hiveId);
                  setCreating(false);
                }}
              >
                <span className={`dot ${st.tone}`} />
                <span className="truncate" style={{ maxWidth: 165, fontWeight: 700 }}>
                  {h.title}
                </span>
                <span className="dim num" style={{ fontSize: 11 }}>
                  {h.workers.length > 0 ? `${done}/${h.workers.length}` : st.label}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Creator Panel */}
      {(creating || !activeHive) && (
        <section className="card hive-creator">
          <div className="hive-creator-grid">
            <div className="hive-goal-col">
              <div className="hstack" style={{ justifyContent: "space-between", marginBottom: 8 }}>
                <span className="field-label hstack" style={{ gap: 6 }}>
                  <Sparkles style={{ width: 14, height: 14, color: "#fbbf24" }} />
                  1. 下达蜂巢总目标（AI CEO 指令）
                </span>
                <input
                  className="input"
                  style={{ width: 210, height: 28, fontSize: 12 }}
                  placeholder="可选：自定义蜂巢名称"
                  value={hiveTitle}
                  onChange={(e) => setHiveTitle(e.target.value)}
                />
              </div>
              <textarea
                className="textarea hive-goal-input"
                placeholder="例如：把我们的用户系统拆成后端鉴权 API、前端登录弹窗和单测验证三个模块并行推进，优先把现有测试跑通…"
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
              />
              <div className="composer-starters" style={{ marginTop: 10 }}>
                <span className="composer-starters-tag">
                  <Sparkles />
                  快捷模板
                </span>
                {GOAL_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.label}
                    type="button"
                    className="starter-chip"
                    onClick={() => setGoal(tpl.goal)}
                  >
                    {tpl.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="hive-queen-col">
              <div className="hstack" style={{ justifyContent: "space-between", marginBottom: 10 }}>
                <span className="field-label hstack" style={{ gap: 6 }}>
                  <Crown style={{ width: 14, height: 14, color: "#fbbf24" }} />
                  2. 选择蜂后（拆单 & 验收大脑）
                </span>
                <div className="tl-tabs">
                  <button
                    type="button"
                    className={`tl-tab${queenMode === "agent" ? " on" : ""}`}
                    onClick={() => setQueenMode("agent")}
                  >
                    客户端顶级 Agent
                  </button>
                  <button
                    type="button"
                    className={`tl-tab${queenMode === "llm" ? " on" : ""}`}
                    onClick={() => setQueenMode("llm")}
                  >
                    大模型 API
                  </button>
                </div>
              </div>

              {queenMode === "agent" ? (
                <div className="hive-queen-fields">
                  <div className="hive-q-row">
                    <label>蜂后设备</label>
                    <select
                      className="select"
                      value={queenNode?.nodeId ?? ""}
                      onChange={(e) => {
                        setQueenNodeId(e.target.value);
                        setQueenSessionId("");
                      }}
                    >
                      {dispatchableNodes.length === 0 && <option value="">暂无可派活设备</option>}
                      {dispatchableNodes.map((n) => (
                        <option key={n.nodeId} value={n.nodeId}>
                          {n.displayName} {n.online ? "（在线）" : "（离线）"}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="hive-q-row">
                    <label>蜂后 Agent</label>
                    <select
                      className="select"
                      value={queenAdapterObj?.type ?? ""}
                      onChange={(e) => {
                        setQueenAdapter(e.target.value);
                        setQueenModel("");
                        setQueenSessionId("");
                      }}
                    >
                      {queenNodeAdapters.map((a) => (
                        <option key={a.type} value={a.type}>
                          {agentMeta(a.type).name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="hive-q-row">
                    <label>蜂后模型</label>
                    <select
                      className="select"
                      value={queenModel}
                      onChange={(e) => setQueenModel(e.target.value)}
                    >
                      <option value="">默认模型（跟随客户端）</option>
                      {queenModels.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="hive-q-row">
                    <label>主项目目录</label>
                    <div className="composer-ws-box" style={{ height: 34 }}>
                      <input
                        className="composer-ws-input mono"
                        placeholder="供蜂后阅读代码与默认工蜂目录"
                        value={queenWorkspace}
                        onChange={(e) => setQueenWorkspace(e.target.value)}
                      />
                      <button
                        type="button"
                        className="composer-browse"
                        onClick={() => void openDirPicker("queen", queenNode, queenWorkspace)}
                      >
                        <FolderSearch />
                        {queenNode?.nodeId === localNodeId && desktop?.pickDirectory ? "选择" : "远程浏览"}
                      </button>
                    </div>
                  </div>

                  {queenAdapterObj?.type !== "antigravity" && queenSessions.length > 0 && (
                    <div className="hive-q-row">
                      <label>复用会话</label>
                      <select
                        className="select"
                        value={queenSessionId}
                        onChange={(e) => setQueenSessionId(e.target.value)}
                      >
                        <option value="">新开蜂后会话（推荐）</option>
                        {queenSessions.map((s) => (
                          <option key={s.sessionId} value={s.sessionId}>
                            {sessionDisplayTitle(s, settings.sessionMeta).slice(0, 40)}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="dim" style={{ fontSize: 11.5, lineHeight: 1.5 }}>
                    提示：直接用 Antigravity 的 <b style={{ color: "var(--text-1)" }}>Gemini 4 Neon / Claude Opus</b> 或 Codex 当蜂后，它会先看项目目录再拆出精准工蜂清单并自动同步到看板。
                  </div>
                </div>
              ) : (
                <div className="hive-queen-fields">
                  <div className="hive-api-card">
                    <Cpu style={{ width: 16, height: 16, color: "#93c5fd", flexShrink: 0 }} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 700, fontSize: 13 }}>
                        {llmProfile?.model ?? "未配置大模型 API"}
                      </div>
                      <div className="dim" style={{ fontSize: 11.5 }}>
                        {llmProfile?.hasKey
                          ? `${llmProfile.protocol} · 秒级轻量拆单，不占用客户端会话`
                          : "当前尚未填写 API Key，请先配置或切回左侧「客户端顶级 Agent」"}
                      </div>
                    </div>
                    <button type="button" className="btn sm ghost" onClick={() => navigate("/models")}>
                      去配置
                    </button>
                  </div>
                  <div className="hive-q-row">
                    <label>默认工作目录</label>
                    <input
                      className="input mono"
                      style={{ height: 34, fontSize: 12 }}
                      placeholder="可选，如 D:\Kivo"
                      value={queenWorkspace}
                      onChange={(e) => setQueenWorkspace(e.target.value)}
                    />
                  </div>
                </div>
              )}

              <div className="hive-creator-foot">
                <div className="hstack" style={{ gap: 8 }}>
                  <span className="dim" style={{ fontSize: 12 }}>
                    最大并发工蜂
                  </span>
                  <input
                    type="range"
                    min={1}
                    max={10}
                    value={maxConcurrency}
                    onChange={(e) => setMaxConcurrency(Number(e.target.value))}
                    style={{ width: 88 }}
                  />
                  <span className="pill sm ok num">{maxConcurrency} 只</span>
                </div>
                <div className="hstack" style={{ gap: 8 }}>
                  <button
                    type="button"
                    className="btn sm"
                    disabled={busyCreate || !goal.trim()}
                    onClick={() => void handleCreateHive(false)}
                  >
                    手动建蜂巢
                  </button>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={busyCreate || !goal.trim() || (queenMode === "agent" && dispatchableNodes.length === 0)}
                    onClick={() => void handleCreateHive(true)}
                  >
                    {busyCreate ? <Loader2 className="spin" /> : <Crown />}
                    {busyCreate ? "正在唤醒蜂后…" : "呼叫蜂后拆单"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Active Hive Command Room */}
      {!creating && activeHive && (
        <>
          <section className="card hive-command-head">
            <div className="hive-cmd-top">
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="hstack" style={{ gap: 10, flexWrap: "wrap" }}>
                  <h2 className="hive-title truncate">{activeHive.title}</h2>
                  <span className={`pill sm ${HIVE_STATUS_META[activeHive.status].tone}`}>
                    <span className={`dot ${HIVE_STATUS_META[activeHive.status].tone}`} />
                    {HIVE_STATUS_META[activeHive.status].label}
                  </span>
                  <TpsChip value={activeTotalTps} />
                </div>
                <div className="muted" style={{ fontSize: 12.5, marginTop: 4, lineHeight: 1.5 }}>
                  {activeHive.goal}
                </div>
                <div className="hstack" style={{ gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                  <span className="tag on">
                    <Crown style={{ width: 12, height: 12, color: "#fbbf24" }} />
                    蜂后：
                    {activeHive.queen.mode === "agent"
                      ? `${agentMeta(activeHive.queen.adapterType ?? "antigravity").name} @ ${nodeDisplayName(activeHive.queen.nodeId)}${activeHive.queen.model ? ` · ${activeHive.queen.model}` : ""}`
                      : `大模型 API (${llmProfile?.model ?? "默认"})`}
                  </span>
                  {activeHive.queen.mode === "agent" && activeHive.queenSessionId && activeHive.queen.adapterType && (
                    <button
                      type="button"
                      className="tag"
                      style={{ cursor: "pointer" }}
                      onClick={() =>
                        navigate(
                          `/agent/${activeHive.queen.adapterType}?session=${encodeURIComponent(
                            `${activeHive.queen.nodeId ?? ""}:${activeHive.queenSessionId}`
                          )}`
                        )
                      }
                    >
                      查看蜂后会话 <ArrowUpRight style={{ width: 12, height: 12 }} />
                    </button>
                  )}
                  <span className="tag num">
                    进度 {activeDoneCount}/{activeHive.workers.length}
                  </span>
                  <span className="tag num">并发上限 {activeHive.maxConcurrency}</span>
                  {activeTotalTokens > 0 && <span className="tag num">输出 {fmtNum(activeTotalTokens)} tok</span>}
                </div>
              </div>

              <div className="hive-cmd-actions">
                <button
                  type="button"
                  className="btn primary"
                  disabled={busyAction || locked || activeHive.workers.length === 0 || activeHive.status === "planning" || activeHive.status === "completed"}
                  onClick={async () => {
                    setBusyAction(true);
                    const ok = await launchHive(activeHive.hiveId);
                    setBusyAction(false);
                    showToast(ok ? "已开始调度，进度以工蜂回执为准" : "启动失败");
                  }}
                >
                  <Play />
                  {activeRunningCount > 0 ? "继续放蜂" : "放蜂并行"}
                </button>
                <button
                  type="button"
                  className="btn sm"
                  disabled={busyAction || locked || activeHive.status === "planning"}
                  onClick={async () => {
                    setBusyAction(true);
                    const r = await planHive(activeHive.hiveId);
                    setBusyAction(false);
                    showToast(r.ok ? "已重新通知蜂后拆单" : r.error ?? "拆单失败");
                  }}
                  title="让蜂后重新规划工蜂清单"
                >
                  <RefreshCw />
                  重新拆单
                </button>
                <button
                  type="button"
                  className="btn sm"
                  disabled={busyAction || activeHive.status !== "completed"}
                  onClick={async () => {
                    setBusyAction(true);
                    const ok = await reviewHive(activeHive.hiveId);
                    setBusyAction(false);
                    showToast(ok ? "汇总请求已处理，请查看蜂后反馈" : "验收请求失败");
                  }}
                  title="汇总全部工蜂结果和共享黑板，交给蜂后统一审查"
                >
                  <CheckCircle2 />
                  请求蜂后汇总
                </button>
                <button
                  type="button"
                  className="btn sm danger"
                  disabled={busyAction}
                  onClick={async () => {
                    setBusyAction(true);
                    const ok = await abortHive(activeHive.hiveId);
                    setBusyAction(false);
                    showToast(ok ? "已请求停止调度，请核对各工蜂状态" : "急停请求失败");
                  }}
                  title="立即向所有运行中的工蜂和蜂后发送中止信号"
                >
                  <AlertOctagon />
                  一键急停
                </button>
                <button
                  type="button"
                  className="btn icon sm ghost"
                  onClick={async () => {
                    const ok = await deleteHive(activeHive.hiveId);
                    showToast(ok ? "已删除该蜂巢记录" : "删除失败，请检查运行状态");
                  }}
                  disabled={locked || activeHive.status === "planning"}
                  title="删除此蜂巢记录"
                >
                  <Trash2 />
                </button>
              </div>
            </div>

            {activeHive.queenStatusNote && (
              <div className={`hive-queen-banner${activeHive.status === "planning" ? " pulsing" : ""}`}>
                {activeHive.status === "planning" ? (
                  <Loader2 className="spin" style={{ width: 15, height: 15, color: "#93c5fd", flexShrink: 0 }} />
                ) : (
                  <Crown style={{ width: 15, height: 15, color: "#fbbf24", flexShrink: 0 }} />
                )}
                <span style={{ flex: 1 }}>{activeHive.queenStatusNote}</span>
                <button
                  type="button"
                  className="btn sm ghost"
                  disabled={locked}
                  onClick={() => setPastePlanOpen((v) => !v)}
                  title="如果蜂后回复未自动捕获，可直接把它的 JSON 计划贴进来"
                >
                  <ClipboardPaste />
                  导入计划 JSON
                </button>
              </div>
            )}

            {pastePlanOpen && (
              <div className="hive-paste-box">
                <textarea
                  className="textarea mono"
                  style={{ minHeight: 96, fontSize: 12 }}
                  placeholder='粘贴蜂后输出的 ```kivo-hive-plan JSON 代码块（含 "workers": [...]）…'
                  value={pastePlanText}
                  onChange={(e) => setPastePlanText(e.target.value)}
                />
                <div className="hstack" style={{ justifyContent: "flex-end", gap: 8, marginTop: 8 }}>
                  <button type="button" className="btn sm ghost" onClick={() => setPastePlanOpen(false)}>
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn sm primary"
                    disabled={locked || !pastePlanText.trim()}
                    onClick={async () => {
                      const r = await applyHivePlan(activeHive.hiveId, pastePlanText);
                      if (r.ok) {
                        setPastePlanText("");
                        setPastePlanOpen(false);
                        showToast("已解析并更新工蜂清单 ✓");
                      } else {
                        showToast(r.error ?? "解析失败");
                      }
                    }}
                  >
                    解析导入工蜂
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* Pixel Worker Swarm Office Floor */}
          {activeHive.workers.length > 0 && (
            <section className="card suboffice-card" style={{ ["--accent" as string]: "#60a5fa" }}>
              <div className="card-head suboffice-head">
                <div className="card-title">
                  <Users />
                  蜂巢像素工蜂大办公室
                  <span className="tl-count num">{activeHive.workers.length}</span>
                  {activeRunningCount > 0 && <span className="pill sm run">{activeRunningCount} 只工蜂并发干活中</span>}
                </div>
                <span className="card-sub">每只工蜂按各自所属 Agent 主题色点亮工位，点击工位可直达实时执行时间线</span>
              </div>
              <div className="suboffice-floor">
                <div className="suboffice-ceiling" aria-hidden="true" />
                <div className="suboffice-bench">
                  {activeHive.workers.map((w, idx) => {
                    const wMeta = agentMeta(w.adapterType);
                    const stMeta = WORKER_STATUS_META[w.status];
                    const active = w.status === "running";
                    const act = activityFor(stMeta.agentState, { step: w.currentStep ?? w.title });
                    const canJump = Boolean(w.sessionId);
                    return (
                      <div
                        key={w.workerId}
                        className={`seat-bay${active ? " active" : ""}${w.status === "done" ? " done" : ""}`}
                        style={{
                          ["--accent" as string]: wMeta.accent,
                          cursor: canJump ? "pointer" : "default",
                        }}
                        onClick={() =>
                          canJump &&
                          navigate(
                            `/agent/${w.adapterType}?session=${encodeURIComponent(`${w.nodeId ?? ""}:${w.sessionId}`)}`
                          )
                        }
                        title={canJump ? `点击查看 ${w.role} 的实时会话` : w.title}
                      >
                        <div className="seat-lamp" aria-hidden="true">
                          <span className="seat-lamp-cord" />
                          <span className="seat-lamp-shade" />
                          <span className="seat-lamp-cone" />
                        </div>
                        <div className="seat-bubble truncate" title={w.currentStep ?? w.summary ?? w.title}>
                          {w.status === "done"
                            ? "已完成 ✓"
                            : w.status === "waiting_approval"
                              ? "等待审批 · " + nodeDisplayName(w.nodeId)
                              : w.currentStep ?? w.summary ?? (w.status === "queued" ? "排队等位…" : w.title)}
                        </div>
                        <div className="seat-stage">
                          <SeatedDeskBot
                            activity={act}
                            accent={wMeta.accent}
                            body={settings.botBody}
                            seatIndex={idx}
                            width={142}
                            seed={`hive-${activeHive.hiveId}-${w.workerId}`}
                          />
                        </div>
                        <div className="seat-plate">
                          <div className="seat-plate-top">
                            <StateDot state={stMeta.agentState} />
                            <span className="seat-plate-role truncate">{w.role}</span>
                            <span className="seat-idx num">{w.workerId}</span>
                          </div>
                          <div className="seat-plate-sub">
                            <span className="truncate">
                              {wMeta.short}@{nodeDisplayName(w.nodeId)}
                            </span>
                            {w.tokPerSec ? (
                              <span className="num" style={{ color: "#a5c8ff", flexShrink: 0 }}>
                                · {fmtTps(w.tokPerSec)} t/s
                              </span>
                            ) : (
                              <span className="dim" style={{ flexShrink: 0 }}>
                                · {stMeta.label}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </section>
          )}

          {/* Bottom Split: Left Editable Worker Deck + Right Shared Blackboard */}
          <div className="hive-main-grid">
            <section className="card hive-workers-card">
              <div className="card-head" style={{ paddingBottom: 10, borderBottom: "1px solid var(--line-1)" }}>
                <div className="card-title">
                  <Hexagon style={{ color: "#fbbf24" }} />
                  工蜂任务看板
                  <span className="tl-count num">{activeHive.workers.length}</span>
                </div>
                <button type="button" className="btn sm" disabled={locked || activeHive.workers.length >= 16} onClick={() => void addBlankWorker(activeHive)}>
                  <Plus />
                  添加工蜂
                </button>
              </div>

              <div className="hive-worker-list">
                {activeHive.workers.length === 0 ? (
                  <div className="empty" style={{ padding: "32px 16px" }}>
                    <div className="empty-title">
                      {activeHive.status === "planning" ? "蜂后正在拆解子任务…" : "还没有工蜂任务"}
                    </div>
                    <div className="dim" style={{ fontSize: 12.5 }}>
                      {activeHive.status === "planning"
                        ? "等蜂后输出 ```kivo-hive-plan 计划后会自动出现在这里，也可以手动点右上角「添加工蜂」。"
                        : "点击「重新拆单」让蜂后规划，或点「添加工蜂」手动编排跨设备工蜂。"}
                    </div>
                  </div>
                ) : (
                  activeHive.workers.map((w) => {
                    const stMeta = WORKER_STATUS_META[w.status];
                    const isEditing = !locked && editingWorkerId === w.workerId;
                    const wNode = nodes.find((n) => n.nodeId === w.nodeId);
                    const wAdapters = dispatchableAdaptersOnNode(wNode);
                    const wAdapterObj =
                      wAdapters.find((a) => a.type === w.adapterType) ??
                      groups.find((g) => g.type === w.adapterType)?.hosts[0]?.adapter;
                    const wModels = wAdapterObj?.availableModels ?? [];

                    return (
                      <div key={w.workerId} className={`hive-w-card st-${w.status}`}>
                        <div className="hive-w-top">
                          <AgentIcon type={w.adapterType} size={28} />
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div className="hstack" style={{ gap: 7, flexWrap: "wrap" }}>
                              <span className="pill sm mono" style={{ padding: "0 6px" }}>
                                {w.workerId}
                              </span>
                              <span style={{ fontWeight: 800, fontSize: 13.5 }} className="truncate">
                                {w.role} · {w.title}
                              </span>
                              <span className={`pill sm ${stMeta.tone}`}>
                                <span className={`dot ${stMeta.tone}`} />
                                {stMeta.label}
                              </span>
                              {w.attemptId && <span className="dim mono" style={{fontSize: 11}} title={"本次派发编号 " + w.attemptId}>#{w.attemptId.slice(0, 8)}</span>}
                              {w.tokPerSec ? (
                                <span className="num" style={{ fontSize: 11.5, color: "#93c5fd" }}>
                                  {fmtTps(w.tokPerSec)} tok/s
                                </span>
                              ) : null}
                            </div>
                            <div className="hive-w-meta">
                              <span>
                                <Laptop style={{ width: 11, height: 11 }} /> {nodeDisplayName(w.nodeId)}
                              </span>
                              <span>· {agentMeta(w.adapterType).name}</span>
                              {w.model && <span className="mono">· {w.model}</span>}
                              {w.workspacePath && (
                                <span className="mono truncate" title={w.workspacePath}>
                                  · {basename(w.workspacePath) || w.workspacePath}
                                </span>
                              )}
                              {w.dependsOn && w.dependsOn.length > 0 && (
                                <span style={{ color: "#fcd34d" }}>· 依赖 {w.dependsOn.join(", ")}</span>
                              )}
                            </div>
                          </div>

                          <div className="hstack" style={{ gap: 5, flexShrink: 0 }}>
                            {w.sessionId && (
                              <button
                                type="button"
                                className="btn sm ghost"
                                onClick={() =>
                                  navigate(
                                    `/agent/${w.adapterType}?session=${encodeURIComponent(
                                      `${w.nodeId ?? ""}:${w.sessionId}`
                                    )}`
                                  )
                                }
                                title="查看该工蜂实时时间线"
                              >
                                <ArrowUpRight />
                              </button>
                            )}
                            {["running", "queued", "waiting_approval", "reconciling", "stop_unconfirmed"].includes(w.status) ? (
                              <button
                                type="button"
                                className="btn sm danger"
                                onClick={() => void hiveWorkerAction(activeHive.hiveId, w.workerId, "abort")}
                                title={w.status === "stop_unconfirmed" ? "重试中止" : "撤销排队或中止任务"}
                              >
                                <Square />
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="btn sm"
                                onClick={async () => {
                                  const ok = await hiveWorkerAction(activeHive.hiveId, w.workerId, "launch");
                                  showToast(ok ? `已提交工蜂 ${w.workerId}` : "启动失败");
                                }}
                                disabled={pendingStop || (locked && w.status !== "draft") || w.dependsOn?.some(id => !activeHive.workers.some(dep => dep.workerId === id && dep.status === "done"))}
                                title={w.status === "done" || w.status === "error" ? "重跑这只工蜂" : "单独启动这只工蜂"}
                              >
                                {w.status === "done" || w.status === "error" || w.status === "aborted" ? (
                                  <RotateCcw />
                                ) : (
                                  <Play />
                                )}
                              </button>
                            )}
                            <button
                              type="button"
                              className={`btn icon sm ${isEditing ? "primary" : "ghost"}`}
                              onClick={() => setEditingWorkerId(isEditing ? null : w.workerId)}
                              disabled={locked}
                              title="编辑工蜂配置与指令"
                            >
                              <Edit3 />
                            </button>
                            <button
                              type="button"
                              className="btn icon sm ghost"
                              onClick={() => void removeWorker(activeHive, w.workerId)}
                              disabled={locked}
                              title="移除工蜂"
                            >
                              <Trash2 />
                            </button>
                          </div>
                        </div>

                        {(w.currentStep || w.summary) && !isEditing && (
                          <div className="hive-w-summary truncate" title={w.summary ?? w.currentStep}>
                            {w.summary ?? w.currentStep}
                          </div>
                        )}

                        {isEditing && (
                          <div className="hive-w-editor">
                            <div className="grid g-2" style={{ gap: 8 }}>
                              <input
                                className="input"
                                style={{ height: 32, fontSize: 12.5 }}
                                placeholder="工蜂角色（如 后端工蜂）"
                                value={w.role}
                                onChange={(e) => void saveWorkerPatch(activeHive, w.workerId, { role: e.target.value })}
                              />
                              <input
                                className="input"
                                style={{ height: 32, fontSize: 12.5 }}
                                placeholder="子任务标题"
                                value={w.title}
                                onChange={(e) => void saveWorkerPatch(activeHive, w.workerId, { title: e.target.value })}
                              />
                            </div>

                            <div className="grid g-3" style={{ gap: 8, marginTop: 8 }}>
                              <select
                                className="select"
                                style={{ height: 32, fontSize: 12 }}
                                value={w.nodeId ?? ""}
                                onChange={(e) => {
                                  const nextNodeId = e.target.value;
                                  const nextAdapters = dispatchableAdaptersOnNode(
                                    nodes.find((n) => n.nodeId === nextNodeId)
                                  );
                                  const keepAdapter = nextAdapters.some((a) => a.type === w.adapterType);
                                  void saveWorkerPatch(activeHive, w.workerId, {
                                    nodeId: nextNodeId,
                                    adapterType: keepAdapter ? w.adapterType : (nextAdapters[0]?.type ?? w.adapterType),
                                    model: undefined,
                                  });
                                }}
                              >
                                {dispatchableNodes.map((n) => (
                                  <option key={n.nodeId} value={n.nodeId}>
                                    {n.displayName} {n.online ? "" : "(离线)"}
                                  </option>
                                ))}
                              </select>

                              <select
                                className="select"
                                style={{ height: 32, fontSize: 12 }}
                                value={w.adapterType}
                                onChange={(e) =>
                                  void saveWorkerPatch(activeHive, w.workerId, {
                                    adapterType: e.target.value,
                                    model: undefined,
                                  })
                                }
                              >
                                {(wAdapters.length > 0 ? wAdapters : groups.filter((g) => g.canDispatch).map((g) => ({ type: g.type }))).map(
                                  (a) => (
                                    <option key={a.type} value={a.type}>
                                      {agentMeta(a.type).name}
                                    </option>
                                  )
                                )}
                              </select>

                              <select
                                className="select"
                                style={{ height: 32, fontSize: 12 }}
                                value={w.model ?? ""}
                                onChange={(e) =>
                                  void saveWorkerPatch(activeHive, w.workerId, {
                                    model: e.target.value || undefined,
                                  })
                                }
                              >
                                <option value="">默认模型</option>
                                {wModels.map((m) => (
                                  <option key={m.id} value={m.id}>
                                    {m.label}
                                  </option>
                                ))}
                              </select>
                            </div>

                            <div className="composer-ws-box" style={{ height: 32, marginTop: 8 }}>
                              <input
                                className="composer-ws-input mono"
                                placeholder="目标设备上的工作目录（可选）"
                                value={w.workspacePath ?? ""}
                                onChange={(e) =>
                                  void saveWorkerPatch(activeHive, w.workerId, {
                                    workspacePath: e.target.value || undefined,
                                  })
                                }
                              />
                              <button
                                type="button"
                                className="composer-browse"
                                onClick={() =>
                                  void openDirPicker("worker", wNode, w.workspacePath ?? "", w.workerId)
                                }
                              >
                                <FolderSearch />
                                {wNode?.nodeId === localNodeId && desktop?.pickDirectory ? "选择" : "远程浏览"}
                              </button>
                            </div>

                            <textarea
                              className="textarea"
                              style={{ minHeight: 84, fontSize: 12.5, marginTop: 8 }}
                              placeholder="写清楚这只工蜂负责的文件范围与交付要求…"
                              value={w.prompt}
                              onChange={(e) => void saveWorkerPatch(activeHive, w.workerId, { prompt: e.target.value })}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </section>

            {/* Right Column: Shared Blackboard */}
            <aside className="card hive-bb-card">
              <div className="card-head" style={{ paddingBottom: 10, borderBottom: "1px solid var(--line-1)" }}>
                <div className="card-title">
                  <MessageSquarePlus />
                  共享黑板
                </div>
                <span className="card-sub">工蜂间同步上下文</span>
              </div>

              <div className="hive-bb-feed">
                {activeHive.blackboard.length === 0 ? (
                  <div className="dim" style={{ padding: "24px 14px", textAlign: "center", fontSize: 12.5 }}>
                    暂无黑板记录
                  </div>
                ) : (
                  [...activeHive.blackboard].reverse().map((b) => (
                    <div key={b.id} className={`hive-bb-item k-${b.kind}`}>
                      <div className="hstack" style={{ justifyContent: "space-between", fontSize: 11.5 }}>
                        <span style={{ fontWeight: 700, color: "var(--text-1)" }}>{b.author}</span>
                        <span className="dim">{relTime(b.createdAt)}</span>
                      </div>
                      <div className="hive-bb-text">{b.content}</div>
                    </div>
                  ))
                )}
              </div>

              <form
                className="hive-bb-form"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!bbDraft.trim()) return;
                  const ok = await addHiveBlackboard(activeHive.hiveId, bbDraft.trim());
                  if (ok) {
                    setBbDraft("");
                    showToast("已写入共享黑板（后续工蜂会自动读取）");
                  }
                }}
              >
                <input
                  className="input"
                  style={{ height: 34, fontSize: 12.5 }}
                  placeholder="写一条全局约定或老板指示同步给工蜂…"
                  value={bbDraft}
                  onChange={(e) => setBbDraft(e.target.value)}
                />
                <button type="submit" className="btn sm primary" disabled={!bbDraft.trim()}>
                  <Send />
                </button>
              </form>
            </aside>
          </div>
        </>
      )}

      {folderPicker && (
        <RemoteFolderModal
          node={folderPicker.node}
          initialPath={folderPicker.initialPath}
          onSelect={async (dirPath) => {
            if (folderPicker.target === "queen") {
              setQueenWorkspace(dirPath);
            } else if (activeHive) {
              await saveWorkerPatch(activeHive, folderPicker.workerId, { workspacePath: dirPath });
            }
            setFolderPicker(null);
            showToast(`已选定 ${folderPicker.node.displayName} 目录：${basename(dirPath) || dirPath}`);
          }}
          onClose={() => setFolderPicker(null)}
        />
      )}

      {toast}
    </div>
  );
}
