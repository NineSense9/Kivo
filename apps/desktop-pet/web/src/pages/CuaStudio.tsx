import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  Lock,
  MousePointerClick,
  OctagonX,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { Empty, useToast } from "../components/ui";
import { useKivo } from "../lib/store";
import {
  buildCuaWorkflowPlan,
  classifyCuaActionRisk,
  classifyCuaRoute,
  CUA_WORKFLOW_TEMPLATES,
  type CuaRunSnapshot,
  type CuaTreeSnapshot,
  type CuaWindowInfo,
} from "../../../../../packages/protocol/src/cua";

const ROUTE_LABEL: Record<string, string> = {
  api_cli_mcp: "优先 CLI / Agent 接口",
  uia_native: "Windows UIA 无障碍控件树",
  browser_dom: "浏览器控件树",
  vision_fallback: "控件稀疏 · 建议人工核对",
};

const RUN_STATE_LABEL: Record<string, { label: string; tone: string }> = {
  running: { label: "执行中", tone: "run" },
  waiting_commit_approval: { label: "等待本步确认", tone: "warn" },
  completed: { label: "已完成", tone: "ok" },
  stopped: { label: "已急停撤权", tone: "muted" },
  failed: { label: "已安全中止", tone: "err" },
};

export function CuaStudio() {
  const {
    nodes,
    localNodeId,
    cuaWindows,
    cuaInspect,
    cuaRuns,
    cuaStartRun,
    cuaApproveCommit,
    cuaStopRun,
    cuaEmergencyStop,
  } = useKivo();

  const onlineNodes = useMemo(() => nodes.filter((n) => n.online), [nodes]);
  const [selectedNodeId, setSelectedNodeId] = useState<string>("");
  const [windows, setWindows] = useState<CuaWindowInfo[]>([]);
  const [desktopLocked, setDesktopLocked] = useState(false);
  const [loadingWin, setLoadingWin] = useState(false);
  const [winError, setWinError] = useState<string | null>(null);
  const [winFilter, setWinFilter] = useState("");

  const [selectedWin, setSelectedWin] = useState<CuaWindowInfo | null>(null);
  const [tree, setTree] = useState<CuaTreeSnapshot | null>(null);
  const [inspecting, setInspecting] = useState(false);

  const [templateId, setTemplateId] = useState<string>(CUA_WORKFLOW_TEMPLATES[0].id);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftText, setDraftText] = useState("");
  const windowQuery = useRef(0);
  const treeQuery = useRef(0);
  const changeNode = (id:string) => {
    windowQuery.current++;
    treeQuery.current++;
    setWindows([]); setSelectedWin(null); setTree(null); setRuns([]);
    setSelectedNodeId(id);
  };

  const [runs, setRuns] = useState<CuaRunSnapshot[]>([]);
  const [busyRun, setBusyRun] = useState(false);
  const [toast, showToast] = useToast();

  // Default to local node or first online node
  useEffect(() => {
    if (selectedNodeId && onlineNodes.some((n) => n.nodeId === selectedNodeId)) return;
    const preferred =
      onlineNodes.find((n) => n.nodeId === localNodeId)?.nodeId ?? onlineNodes[0]?.nodeId ?? "";
    if (preferred!==selectedNodeId) changeNode(preferred);
  }, [onlineNodes, localNodeId, selectedNodeId]);

  const loadWindows = useCallback(
    async (nodeId: string) => {
      if (!nodeId) return;
      const request=++windowQuery.current;
      setLoadingWin(true);
      setWinError(null);
      try {
        const [winRes, runList] = await Promise.all([cuaWindows(nodeId), cuaRuns(nodeId)]);
        if(request!==windowQuery.current) return;
        setDesktopLocked(Boolean(winRes.desktopLocked));
        setWindows(winRes.windows ?? []);
        setRuns(runList);
        if (winRes.error) setWinError(winRes.error);
        setSelectedWin((cur) => {
          if (cur && winRes.windows?.some((w) => w.hwnd === cur.hwnd && w.pid === cur.pid && w.title === cur.title && w.processName === cur.processName)) return cur;
          return null;
        });
      } finally {
        if(request===windowQuery.current) setLoadingWin(false);
      }
    },
    [cuaWindows, cuaRuns],
  );

  useEffect(() => {
    if (selectedNodeId) void loadWindows(selectedNodeId);
  }, [selectedNodeId, loadWindows]);

  const inspectSelected = useCallback(
    async (nodeId: string, win: CuaWindowInfo | null) => {
      if (!nodeId || !win) {
        setTree(null);
        return;
      }
      const request=++treeQuery.current;
      setTree(null);
      setInspecting(true);
      try {
        const snap = await cuaInspect(nodeId, win.hwnd, win.pid);
        if(request===treeQuery.current) setTree(snap);
      } finally {
        if(request===treeQuery.current) setInspecting(false);
      }
    },
    [cuaInspect],
  );

  useEffect(() => {
    if (selectedNodeId && selectedWin) {
      void inspectSelected(selectedNodeId, selectedWin);
    } else {
      setTree(null);
    }
  }, [selectedNodeId, selectedWin, inspectSelected]);

  // Global keyboard emergency stop shortcut: Ctrl+Shift+Escape
  const triggerEmergencyStop = useCallback(async () => {
    const res = await cuaEmergencyStop("快捷键 / 顶部全局急停");
    showToast(res.message);
    if (selectedNodeId) {
      const updated = await cuaRuns(selectedNodeId);
      setRuns(updated);
    }
  }, [cuaEmergencyStop, showToast, selectedNodeId, cuaRuns]);

  useEffect(()=>{
    if(!selectedNodeId) return;
    let cancelled=false;
    const timer=setInterval(()=>void cuaRuns(selectedNodeId).then(items=>{
      if(!cancelled && items.length) setRuns(items);
    }),1400);
    return ()=>{cancelled=true;clearInterval(timer)};
  },[selectedNodeId,cuaRuns]);

  const filteredWindows = useMemo(() => {
    const q = winFilter.trim().toLowerCase();
    if (!q) return windows;
    return windows.filter(
      (w) => w.title.toLowerCase().includes(q) || w.processName.toLowerCase().includes(q),
    );
  }, [windows, winFilter]);

  const activeTemplate = useMemo(
    () => CUA_WORKFLOW_TEMPLATES.find((t) => t.id === templateId) ?? CUA_WORKFLOW_TEMPLATES[0],
    [templateId],
  );

  const previewPlan = useMemo(
    () =>
      buildCuaWorkflowPlan({
        templateId,
        draftTitle: draftTitle || undefined,
        draftText: draftText || (activeTemplate.requiresDraftText ? "（请填写草稿内容）" : undefined),
        includeCommitStep: true,
      }),
    [templateId, draftTitle, draftText, activeTemplate.requiresDraftText],
  );

  const routeRec = useMemo(
    () =>
      classifyCuaRoute(
        previewPlan.title,
        selectedWin ?? undefined,
        tree ? tree.controls.length : undefined,
      ),
    [previewPlan.title, selectedWin, tree],
  );

  const activeRun = runs[0] ?? null;

  const startWorkflow = async () => {
    if (!selectedNodeId || !selectedWin) return;
    setBusyRun(true);
    try {
      const res = await cuaStartRun(selectedNodeId, {
        hwnd: selectedWin.hwnd,
        pid: selectedWin.pid,
        title: selectedWin.title, processName:selectedWin.processName,
        autoCommit:false, requireStartApproval:true,
        templateId,
        draftTitle: draftTitle.trim() || undefined,
        draftText: draftText.trim() || undefined,
        includeCommitStep: true,
      });
      if (!res.ok || !res.run) {
        showToast(res.error || "桌面操控未启动");
        return;
      }
      setRuns((prev) => [res.run!, ...prev.filter((r) => r.runId !== res.run!.runId)]);
      showToast(
        res.run.state === "waiting_commit_approval"
          ? res.run.pendingCommitStep?.phase === "start" ? "等待授权，尚未操作窗口" : "请核对即将执行的提交"
          : res.run.state === "completed"
            ? "受控桌面操作已完成"
            : res.run.stopReason || "操作已中止",
      );
    } finally {
      setBusyRun(false);
    }
  };

  const handleCommitDecision = async (run: CuaRunSnapshot, allow: boolean) => {
    setBusyRun(true);
    try {
      const res = await cuaApproveCommit(run.nodeId, run.runId, allow, run.approvalId);
      if (res.run) {
        setRuns((prev) => [res.run!, ...prev.filter((r) => r.runId !== res.run!.runId)]);
      }
      showToast(!res.ok ? res.error || "未核实操作结果" : !allow ? "已拒绝并撤权"
        : res.run?.state==="waiting_commit_approval" ? "等待下一步确认"
        : res.run?.state==="running" ? "已批准，正在继续" : "窗口步骤已结束，请核对应用结果");
    } finally {
      setBusyRun(false);
    }
  };

  const handleStopSingle = async (run: CuaRunSnapshot) => {
    const res = await cuaStopRun(run.nodeId, run.runId, "手动急停撤权");
    if (res.run) {
      setRuns((prev) => [res.run!, ...prev.filter((r) => r.runId !== res.run!.runId)]);
    }
    showToast(res.ok && res.run?.state==="stopped" ? "已停止并撤权" : "未确认停止，请核对设备");
  };

  return (
    <div className="page-inner">
      <div className="page-head">
        <div>
          <div className="page-title">桌面无障碍诊断</div>
          <div className="page-desc">
            桌面操作已内置于 Kivo 对话与语音通话中（请在审批中心核对授权范围和提交内容，自主规划需授权截图）；此处仅用于查看窗口无障碍控件树与急停调试。
          </div>
        </div>
        <div className="page-actions">
          {onlineNodes.length > 0 && (
            <select
              className="select"
              style={{ width: "auto", minWidth: 150 }}
              value={selectedNodeId}
              onChange={(e) => changeNode(e.target.value)}
            >
              {onlineNodes.map((n) => (
                <option key={n.nodeId} value={n.nodeId}>
                  {n.displayName}
                  {n.nodeId === localNodeId ? "（本机）" : ""}
                </option>
              ))}
            </select>
          )}
          <button
            className="btn"
            disabled={!selectedNodeId || loadingWin}
            onClick={() => void loadWindows(selectedNodeId)}
          >
            <RefreshCw />
            {loadingWin ? "扫描中…" : "刷新窗口"}
          </button>
          <button
            className="btn cua-stop-btn"
            onClick={() => void triggerEmergencyStop()}
            title="立即急停全部设备的桌面操控并撤销窗口授权（窗口内 Ctrl+Shift+Esc）"
          >
            <OctagonX />
            一键急停
          </button>
        </div>
      </div>

      {desktopLocked && (
        <div className="banner">
          <Lock />
          <span className="grow">目标电脑当前处于锁屏状态，桌面操控已自动锁定不可执行。</span>
        </div>
      )}
      {winError && (
        <div className="banner">
          <AlertTriangle />
          <span className="grow">{winError}</span>
        </div>
      )}

      {onlineNodes.length === 0 ? (
        <div className="card">
          <Empty icon={<MousePointerClick style={{ width: 38, height: 38, color: "var(--text-2)" }} />} title="暂无在线设备">
            请先连接本机或远端 Windows 节点后再选择目标窗口。
          </Empty>
        </div>
      ) : (
        <div className="cua-grid">
          {/* Left Panel: Live Windows + UIA Control Tree Inspector */}
          <div className="card">
            <div className="card-head">
              <div className="card-title">
                <Eye />
                目标窗口（{windows.length}）
              </div>
              <span className="tag">单窗绑定</span>
            </div>
            <div className="card-pad stack" style={{ gap: 10 }}>
              <input
                className="input"
                placeholder="筛选窗口或进程（如 微信、Edge）"
                value={winFilter}
                onChange={(e) => setWinFilter(e.target.value)}
              />

              <div className="cua-win-list">
                {filteredWindows.length === 0 ? (
                  <div className="muted" style={{ fontSize: 12.5, padding: "12px 4px" }}>
                    {loadingWin ? "正在读取桌面可见窗口…" : "没有匹配的可见窗口"}
                  </div>
                ) : (
                  filteredWindows.map((w) => {
                    const active = selectedWin?.hwnd === w.hwnd && selectedWin?.pid === w.pid;
                    return (
                      <button
                        key={`${w.hwnd}-${w.pid}`}
                        className={`cua-win-item${active ? " on" : ""}`}
                        onClick={() => {if(!active){setTree(null);setSelectedWin(w)}}}
                      >
                        <div className="hstack" style={{ justifyContent: "space-between", gap: 6 }}>
                          <span className="cua-win-title truncate">{w.title}</span>
                          {w.isForeground && <span className="pill sm ok">前台</span>}
                        </div>
                        <div className="cua-win-meta">
                          <span>{w.processName}</span>
                          <span>·</span>
                          <span>PID {w.pid}</span>
                          <span>·</span>
                          <span>{w.hwnd}</span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {!selectedWin && <p className="muted">请选择窗口，确认后才读取其控件树。</p>}
              {selectedWin && (
                <div className="cua-tree-box">
                  <div className="hstack" style={{ justifyContent: "space-between", gap: 6, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 12.5, fontWeight: 700 }}>
                      UIA 无障碍控件树 {inspecting ? "（读取中…）" : tree ? `（${tree.controls.length} 个）` : ""}
                    </span>
                    {tree && tree.redactedPasswords > 0 && (
                      <span className="pill sm warn">
                        <ShieldCheck style={{ width: 11, height: 11 }} />
                        已屏蔽 {tree.redactedPasswords} 个密码框
                      </span>
                    )}
                  </div>
                  {tree?.error ? (
                    <div className="muted" style={{ fontSize: 12 }}>{tree.error}</div>
                  ) : (
                    <div className="cua-controls-list">
                      {(tree?.controls ?? []).slice(0, 24).map((c) => (
                        <span
                          key={c.refId}
                          className={`cua-ctrl-tag${c.isPassword ? " is-pwd" : ""}`}
                          title={c.automationId ? `AutomationId: ${c.automationId}` : c.controlType}
                        >
                          <em>{c.controlType}</em>
                          <span className="truncate">{c.isPassword ? "已脱敏密码框" : c.name || c.automationId || "未命名"}</span>
                        </span>
                      ))}
                      {!inspecting && tree && tree.controls.length === 0 && (
                        <span className="muted" style={{ fontSize: 12 }}>未检测到可暴露的 UIA 控件</span>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Right Panel: Controlled Workflow Builder + Irreversible Commit Gate */}
          <div className="stack" style={{ gap: 16 }}>
            <div className="card">
              <div className="card-head">
                <div className="card-title">
                  <Sparkles />
                  受控跨应用工作流
                </div>
                <span className="tag">{ROUTE_LABEL[routeRec.tier] ?? routeRec.tier}</span>
              </div>

              <div className="card-pad stack" style={{ gap: 14 }}>
                <div className="chips">
                  {CUA_WORKFLOW_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.id}
                      className={`chip${templateId === tpl.id ? " on" : ""}`}
                      onClick={() => setTemplateId(tpl.id)}
                    >
                      {tpl.name}
                    </button>
                  ))}
                </div>

                <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.55 }}>
                  {activeTemplate.tagline}
                </div>

                {selectedWin && (
                  <div className="hstack" style={{ gap: 8, flexWrap: "wrap", fontSize: 12.5 }}>
                    <span className="tag">
                      绑定窗口：{selectedWin.title.slice(0, 32)}（{selectedWin.processName}）
                    </span>
                    <span className="tag">单次授权 · 180 秒自动到期</span>
                  </div>
                )}

                {templateId === "creator-publish-gate" && (
                  <input
                    className="input"
                    placeholder="作品标题（可逆预填）"
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                  />
                )}

                {activeTemplate.requiresDraftText && (
                  <textarea
                    className="textarea"
                    rows={3}
                    placeholder="输入要自动预填到目标窗口的文字草稿…"
                    value={draftText}
                    onChange={(e) => setDraftText(e.target.value)}
                  />
                )}

                {activeTemplate.hasIrreversibleCommit && (
                  <p className="muted">附件请在目标应用中手动添加并核对收件人。此处只处理文字草稿。</p>
                )}

                <div className="stack" style={{ gap: 6 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: "var(--text-2)" }}>
                    执行步骤预览（共 {previewPlan.steps.length} 步）
                  </div>
                  <div className="cua-step-list">
                    {previewPlan.steps.map((st, idx) => {
                      const { risk } = classifyCuaActionRisk(st);
                      const isCommit = risk === "irreversible_commit";
                      return (
                        <div key={st.stepId} className={`cua-step-row${isCommit ? " is-commit" : ""}`}>
                          <span className="hstack" style={{ gap: 8, minWidth: 0 }}>
                            <span className="cua-step-num">{idx + 1}</span>
                            <span className="truncate">{st.label}</span>
                          </span>
                          <span className={`pill sm ${isCommit ? "warn" : risk === "observe" ? "muted" : "ok"}`}>
                            {isCommit ? "不可逆 · 需确认" : risk === "observe" ? "只读" : "可逆预填"}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="hstack" style={{ justifyContent: "flex-end", gap: 8 }}>
                  <button
                    className="btn primary"
                    disabled={
                      busyRun ||
                      !selectedWin || loadingWin || inspecting || !tree || !!tree.error ||
                      desktopLocked ||
                      (activeTemplate.requiresDraftText && !draftText.trim())
                    }
                    onClick={() => void startWorkflow()}
                  >
                    <Play />
                    {busyRun ? "执行中…" : activeTemplate.hasIrreversibleCommit ? "开始受控预填（提交前暂停）" : "开始受控执行"}
                  </button>
                </div>
              </div>
            </div>

            {/* Active Run & Hard Irreversible Commit Gate */}
            {activeRun && (
              <div className="card">
                <div className="card-head">
                  <div className="card-title">
                    <ShieldCheck />
                    {activeRun.title}
                  </div>
                  <div className="hstack" style={{ gap: 8 }}>
                    <span className={`pill sm ${RUN_STATE_LABEL[activeRun.state]?.tone ?? "muted"}`}>
                      {RUN_STATE_LABEL[activeRun.state]?.label ?? activeRun.state}
                    </span>
                    {(activeRun.state === "running" || activeRun.state === "waiting_commit_approval") && (
                      <button className="btn sm cua-stop-btn" onClick={() => void handleStopSingle(activeRun)}>
                        急停
                      </button>
                    )}
                  </div>
                </div>

                <div className="card-pad stack" style={{ gap: 12 }}>
                  {activeRun.state === "waiting_commit_approval" && activeRun.pendingCommitStep && (
                    <div className="cua-gate-card">
                      <div className="cua-gate-head">
                        <ShieldAlert style={{ width: 17, height: 17 }} />
                        {activeRun.pendingCommitStep.phase === "start" ? "授权本次窗口操作" : "核对提交内容"}
                      </div>
                      <div style={{ fontSize: 13, lineHeight: 1.6 }}>
                        <b>{activeRun.grant.title}</b> · {activeRun.grant.processName}
                        <p>{activeRun.pendingCommitStep.reason}</p>
                        <b>{activeRun.goal || activeRun.pendingCommitStep.label}</b>
                        {activeRun.steps.filter(s=>s.value).map(s=><div key={s.stepId} style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{s.label} · {s.value}</div>)}
                      </div>
                      <div className="hstack" style={{ gap: 8, justifyContent: "flex-end" }}>
                        <button
                          className="btn"
                          disabled={busyRun}
                          onClick={() => void handleCommitDecision(activeRun, false)}
                        >
                          拒绝并撤权
                        </button>
                        <button
                          className="btn primary"
                          disabled={busyRun}
                          onClick={() => void handleCommitDecision(activeRun, true)}
                        >
                          <CheckCircle2 />
                          {activeRun.pendingCommitStep.phase === "start" ? "授权并开始" : "确认执行提交"}
                        </button>
                      </div>
                    </div>
                  )}

                  {activeRun.stopReason && (
                    <div className="muted" style={{ fontSize: 12.5 }}>
                      中止说明：{activeRun.stopReason}
                    </div>
                  )}

                  <div className="cua-receipt-list">
                    {activeRun.receipts.map((rec) => (
                      <div key={`${rec.stepId}-${rec.startedAt}`} className="cua-receipt-row">
                        <span className="truncate">
                          <b>{rec.label}</b> · {rec.summary}
                        </span>
                        <span
                          className={`pill sm ${
                            rec.status === "done"
                              ? "ok"
                              : rec.status === "waiting_commit_approval"
                                ? "warn"
                                : "err"
                          }`}
                        >
                          {rec.status === "done"
                            ? "已核验"
                            : rec.status === "waiting_commit_approval"
                              ? "待确认"
                              : rec.errorCode || "已中止"}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      {toast}
    </div>
  );
}
