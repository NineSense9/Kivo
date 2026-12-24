import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  buildCuaWorkflowPlan,
  classifyCuaActionRisk,
  classifyCuaRoute,
  createCuaWindowGrant,
  sanitizeCuaWindowText,
  validateCuaGrant,
  type CuaActionStep,
  type CuaHudSnapshot,
  type CuaRunSnapshot,
  type CuaStepReceipt,
  type CuaTreeSnapshot,
  type CuaWindowInfo,
  type CuaWindowListResult,
} from "@kivo/protocol";

export interface CuaActionExecResult {
  ok: boolean;
  code?: string;
  changed?: boolean;
  routeUsed?: string;
  systemPointerMoved?: boolean;
  windowIdentityValid?: boolean;
  elapsedMs?: number;
  summary?: string;
  error?: string;
}

export interface CuaCaptureOptions {
  maxNodes?: number;
  maxDepth?: number;
  maxWidth?: number;
  annotateSom?: boolean;
  format?: "png" | "jpeg";
}

export interface CuaBridgeExecutor {
  listWindows(): Promise<CuaWindowListResult>;
  inspectTree(hwnd: string, pid: number, maxNodes?: number): Promise<CuaTreeSnapshot>;
  captureWindow?(hwnd: string, pid: number, opts?: CuaCaptureOptions): Promise<CuaTreeSnapshot>;
  performAction(hwnd: string, pid: number, step: CuaActionStep): Promise<CuaActionExecResult>;
  abortActive?(): void;
  dispose?(): void;
}

function resolveBridgeExe(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "../CuaBridge.exe"),
    path.resolve(here, "../../dist/CuaBridge.exe"),
    path.resolve(process.cwd(), "packages/local-daemon/dist/CuaBridge.exe"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0];
}

interface PendingDaemonCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * Persistent NDJSON CuaBridge.exe --daemon client:
 * - Keeps .NET + Windows UIA COM warm in memory (~3-20 ms per step instead of ~220 ms cold start)
 * - Auto-retires idle worker after idleTimeoutMs (and unrefs timer) so tests/CLI exit cleanly
 * - Instant process termination on abortActive() (< 2 ms) with 0 trailing OS actions
 */
export class NativeWindowsCuaExecutor implements CuaBridgeExecutor {
  private daemonChild: ChildProcess | null = null;
  private stdoutBuf = "";
  private reqSeq = 0;
  private readonly pending = new Map<string, PendingDaemonCall>();
  private idleTimer: NodeJS.Timeout | null = null;
  private readonly idleTimeoutMs: number;

  constructor(opts?: { idleTimeoutMs?: number }) {
    this.idleTimeoutMs = opts?.idleTimeoutMs ?? 8_000;
  }

  private resetIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.pending.size === 0 && this.daemonChild) {
      this.idleTimer = setTimeout(() => {
        if (this.pending.size === 0) this.dispose();
      }, this.idleTimeoutMs);
      this.idleTimer.unref?.();
    }
  }

  private ensureDaemon(): ChildProcess {
    if (process.platform !== "win32") {
      throw new Error("NATIVE_UIA_WINDOWS_ONLY");
    }
    if (this.daemonChild && !this.daemonChild.killed && this.daemonChild.stdin?.writable) {
      return this.daemonChild;
    }
    const exe = resolveBridgeExe();
    if (!fs.existsSync(exe)) {
      throw new Error("CUA_BRIDGE_MISSING");
    }
    const child = spawn(exe, ["--daemon"], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.daemonChild = child;
    this.stdoutBuf = "";

    child.stdout?.on("data", (chunk: Buffer) => {
      this.stdoutBuf += chunk.toString("utf8");
      let nl: number;
      while ((nl = this.stdoutBuf.indexOf("\n")) >= 0) {
        const line = this.stdoutBuf.slice(0, nl).trim();
        this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
        if (!line) continue;
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }
        const id = typeof parsed.id === "string" ? parsed.id : "";
        const entry = id ? this.pending.get(id) : undefined;
        if (entry) {
          this.pending.delete(id);
          clearTimeout(entry.timer);
          entry.resolve(parsed);
          this.resetIdleTimer();
        }
      }
    });

    const failAll = (reason: string) => {
      if (this.daemonChild === child) {
        this.daemonChild = null;
      }
      for (const [id, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error(reason));
        this.pending.delete(id);
      }
    };

    child.on("error", (err) => failAll(err.message || "CUA_BRIDGE_ERROR"));
    child.on("close", () => failAll("CUA_ABORTED"));
    return child;
  }

  private runBridge<T>(payload: Record<string, unknown>, timeoutMs = 15_000): Promise<T> {
    let child: ChildProcess;
    try {
      child = this.ensureDaemon();
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }

    const id = `r${++this.reqSeq}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.abortActive();
        reject(new Error("CUA_TIMEOUT"));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (val) => resolve(val as T),
        reject,
        timer,
      });

      try {
        child.stdin!.write(JSON.stringify({ ...payload, id }) + "\n", "utf8");
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error("CUA_STDIN_ERROR"));
      }
    });
  }

  async listWindows(): Promise<CuaWindowListResult> {
    const raw = await this.runBridge<CuaWindowListResult & { ok?: boolean }>({ command: "list_windows" });
    return {
      desktopLocked: Boolean(raw.desktopLocked),
      capturedAt: raw.capturedAt || new Date().toISOString(),
      windows: Array.isArray(raw.windows) ? raw.windows : [],
      ...(raw.error ? { error: raw.error } : {}),
    };
  }

  private normalizeTreeSnapshot(hwnd: string, pid: number, raw: CuaTreeSnapshot & { ok?: boolean }): CuaTreeSnapshot {
    const controls = Array.isArray(raw.controls)
      ? raw.controls.map((c) => ({
          ...c,
          name: sanitizeCuaWindowText(c.name, 140),
          valuePreview: c.isPassword ? undefined : c.valuePreview ? sanitizeCuaWindowText(c.valuePreview, 140) : undefined,
        }))
      : [];
    return {
      snapshotId: raw.snapshotId,
      hwnd: raw.hwnd || hwnd,
      pid: raw.pid || pid,
      processName: raw.processName || "unknown.exe",
      title: sanitizeCuaWindowText(raw.title || "", 160),
      windowBounds: raw.windowBounds,
      desktopLocked: Boolean(raw.desktopLocked),
      capturedAt: raw.capturedAt || new Date().toISOString(),
      totalNodes: raw.totalNodes ?? controls.length,
      redactedPasswords: raw.redactedPasswords ?? 0,
      controls,
      ...(raw.imageBase64 ? { imageBase64: raw.imageBase64 } : {}),
      ...(raw.imageMime ? { imageMime: raw.imageMime } : {}),
      ...(raw.imageWidth ? { imageWidth: raw.imageWidth } : {}),
      ...(raw.imageHeight ? { imageHeight: raw.imageHeight } : {}),
      ...(raw.capturedViaPrintWindow !== undefined ? { capturedViaPrintWindow: raw.capturedViaPrintWindow } : {}),
      ...(typeof raw.elapsedMs === "number" ? { elapsedMs: raw.elapsedMs } : {}),
      ...(raw.error ? { error: raw.error } : {}),
    };
  }

  async inspectTree(hwnd: string, pid: number, maxNodes = 200): Promise<CuaTreeSnapshot> {
    const raw = await this.runBridge<CuaTreeSnapshot & { ok?: boolean }>({
      command: "inspect_tree",
      hwnd,
      pid,
      maxNodes,
      maxDepth: 20,
    });
    return this.normalizeTreeSnapshot(hwnd, pid, raw);
  }

  async captureWindow(hwnd: string, pid: number, opts?: CuaCaptureOptions): Promise<CuaTreeSnapshot> {
    const raw = await this.runBridge<CuaTreeSnapshot & { ok?: boolean }>(
      {
        command: "capture_window",
        hwnd,
        pid,
        maxNodes: opts?.maxNodes ?? 160,
        maxDepth: opts?.maxDepth ?? 18,
        maxWidth: opts?.maxWidth ?? 1280,
        annotateSom: opts?.annotateSom !== false,
        format: opts?.format ?? "png",
      },
      20_000,
    );
    return this.normalizeTreeSnapshot(hwnd, pid, raw);
  }

  async performAction(hwnd: string, pid: number, step: CuaActionStep): Promise<CuaActionExecResult> {
    const raw = await this.runBridge<CuaActionExecResult>({
      command: "perform_action",
      hwnd,
      pid,
      kind: step.kind,
      targetRefId: step.targetRefId || "",
      targetRuntimeId: step.targetRuntimeId || "",
      targetAutomationId: step.targetAutomationId || "",
      targetName: step.targetName || "",
      targetControlType: step.targetControlType || "",
      snapshotId: step.snapshotId || "",
      ...(typeof step.rx === "number" ? { rx: step.rx } : {}),
      ...(typeof step.ry === "number" ? { ry: step.ry } : {}),
      ...(typeof step.x === "number" ? { x: step.x } : {}),
      ...(typeof step.y === "number" ? { y: step.y } : {}),
      ...(typeof step.relative === "boolean" ? { relative: step.relative } : {}),
      ...(typeof step.useSystemInput === "boolean" ? { useSystemInput: step.useSystemInput } : {}),
      value: step.value || "",
    });
    return {
      ok: Boolean(raw.ok),
      code: raw.code,
      changed: raw.changed,
      routeUsed: raw.routeUsed,
      systemPointerMoved: raw.systemPointerMoved,
      windowIdentityValid: raw.windowIdentityValid,
      elapsedMs: raw.elapsedMs,
      summary: raw.summary ? sanitizeCuaWindowText(raw.summary, 280) : undefined,
      error: raw.error,
    };
  }

  abortActive(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const child = this.daemonChild;
    this.daemonChild = null;
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error("CUA_ABORTED"));
      this.pending.delete(id);
    }
    if (child) {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }
  }

  dispose(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const child = this.daemonChild;
    this.daemonChild = null;
    if (child) {
      try {
        child.stdin?.end();
      } catch {
        /* ignore */
      }
      setTimeout(() => {
        try {
          if (!child.killed) child.kill();
        } catch {
          /* ignore */
        }
      }, 80).unref?.();
    }
  }
}

export interface StartCuaRunInput {
  hwnd: string;
  pid: number;
  processName?: string;
  title?: string;
  templateId?: string;
  workflowTitle?: string;
  draftText?: string;
  draftTitle?: string;
  attachmentPath?: string;
  includeCommitStep?: boolean;
  autoCommit?: boolean;
  steps?: CuaActionStep[];
  ttlSec?: number;
  maxSteps?: number;
}

export interface BeginAutonomousCuaInput {
  hwnd: string;
  pid: number;
  goal: string;
  ttlSec?: number;
  maxSteps?: number;
}

export class LocalCuaController {
  private readonly nodeId: string;
  private readonly executor: CuaBridgeExecutor;
  private readonly onChange?: () => void;
  private readonly runs = new Map<string, CuaRunSnapshot>();
  private readonly abortedRuns = new Set<string>();

  constructor(opts: { nodeId: string; executor?: CuaBridgeExecutor; onChange?: () => void }) {
    this.nodeId = opts.nodeId;
    this.executor = opts.executor ?? new NativeWindowsCuaExecutor();
    this.onChange = opts.onChange;
  }

  dispose(): void {
    this.emergencyStopAll("服务停止");
    this.executor.dispose?.();
  }

  hasActiveRun(): boolean {
    for (const run of this.runs.values()) {
      if (run.state === "running" || run.state === "waiting_commit_approval") return true;
    }
    return false;
  }

  getActiveHudSnapshot(): CuaHudSnapshot {
    for (const run of this.listRuns()) {
      if (run.state === "running" || run.state === "waiting_commit_approval") {
        return {
          active: true,
          nodeId: this.nodeId,
          runId: run.runId,
          state: run.state,
          windowTitle: run.grant.title,
          processName: run.grant.processName,
          goalOrTitle: run.goal || run.title,
          stepLabel:
            run.state === "waiting_commit_approval" && run.pendingCommitStep
              ? `等待确认：${run.pendingCommitStep.label}`
              : run.activeStepLabel || run.steps[run.currentStepIndex]?.label || "正在操作目标窗口…",
          stepNumber: run.currentStepIndex + 1,
          ...(run.state === "waiting_commit_approval" && run.pendingCommitStep
            ? {
                pendingCommit: {
                  approvalId: `cua-${run.runId}`,
                  label: run.pendingCommitStep.label,
                  targetName: run.pendingCommitStep.targetName,
                  reason: run.pendingCommitStep.reason,
                },
              }
            : {}),
        };
      }
    }
    return { active: false, nodeId: this.nodeId };
  }

  listRuns(): CuaRunSnapshot[] {
    return [...this.runs.values()]
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, 30);
  }

  getRun(runId: string): CuaRunSnapshot | undefined {
    return this.runs.get(runId);
  }

  async listWindows(): Promise<CuaWindowListResult> {
    const res = await this.executor.listWindows();
    return { ...res, nodeId: this.nodeId };
  }

  async inspectWindow(hwnd: string, pid: number, maxNodes = 200): Promise<CuaTreeSnapshot> {
    return this.executor.inspectTree(hwnd, pid, maxNodes);
  }

  async captureWindow(hwnd: string, pid: number, opts?: CuaCaptureOptions): Promise<CuaTreeSnapshot> {
    if (this.executor.captureWindow) {
      return this.executor.captureWindow(hwnd, pid, opts);
    }
    return this.executor.inspectTree(hwnd, pid, opts?.maxNodes ?? 160);
  }

  private async verifyAndGrantWindow(hwnd: string, pid: number, ttlSec: number, maxSteps: number) {
    const live = await this.executor.listWindows();
    if (live.desktopLocked) throw new Error("DESKTOP_LOCKED");
    const targetWin: CuaWindowInfo | undefined = live.windows.find(
      (w) => w.hwnd.toLowerCase() === String(hwnd).toLowerCase() && w.pid === Number(pid),
    );
    if (!targetWin) throw new Error("WINDOW_NOT_FOUND");
    const grant = createCuaWindowGrant({
      grantId: `grant-${crypto.randomUUID().slice(0, 8)}`,
      nodeId: this.nodeId,
      window: targetWin,
      ttlSec,
      maxSteps,
    });
    return { targetWin, grant };
  }

  async beginAutonomousRun(input: BeginAutonomousCuaInput): Promise<CuaRunSnapshot> {
    const { targetWin, grant } = await this.verifyAndGrantWindow(
      input.hwnd,
      input.pid,
      input.ttlSec ?? 240,
      input.maxSteps ?? 16,
    );
    const runId = `cua-${crypto.randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();
    const routeRec = classifyCuaRoute(input.goal, targetWin);
    const run: CuaRunSnapshot = {
      runId,
      nodeId: this.nodeId,
      autonomous: true,
      goal: sanitizeCuaWindowText(input.goal, 240),
      title: `桌面操作 · ${targetWin.title.slice(0, 28)}`,
      activeStepLabel: "正在观察窗口控件与画面…",
      route: routeRec.tier,
      state: "running",
      grant,
      steps: [],
      receipts: [],
      currentStepIndex: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    if (this.runs.size >= 40) {
      const oldest = [...this.runs.keys()][0];
      if (oldest) this.runs.delete(oldest);
    }
    this.runs.set(runId, run);
    this.onChange?.();
    return run;
  }

  async executeAutonomousStep(
    runId: string,
    stepInput: CuaActionStep,
    opts?: { autoCommit?: boolean },
  ): Promise<CuaRunSnapshot> {
    const run = this.runs.get(runId);
    if (!run) throw new Error("RUN_NOT_FOUND");
    if (this.abortedRuns.has(runId) || run.grant.revoked || run.state === "stopped") {
      this.markStopped(run, run.stopReason || "已触发急停或撤权");
      return run;
    }
    if (run.state !== "running") {
      return run;
    }
    const step: CuaActionStep = {
      ...stepInput,
      stepId: stepInput.stepId || `auto-${run.steps.length + 1}`,
    };
    run.steps.push(step);
    run.currentStepIndex = run.steps.length - 1;
    run.activeStepLabel = step.label;
    this.onChange?.();

    const { risk, reason } = classifyCuaActionRisk(step);
    const grantCheck = validateCuaGrant(run.grant, {
      hwnd: run.grant.hwnd,
      pid: run.grant.pid,
      processName: run.grant.processName,
      stepRisk: risk,
    });
    if (!grantCheck.ok) {
      this.markFailed(run, step, risk, grantCheck.code, grantCheck.reason);
      return run;
    }

    if (risk === "irreversible_commit" && !opts?.autoCommit) {
      const nowIso = new Date().toISOString();
      run.state = "waiting_commit_approval";
      run.pendingCommitStep = {
        stepId: step.stepId,
        label: step.label,
        targetName: step.targetName,
        kind: step.kind,
        reason,
      };
      run.receipts.push({
        stepId: step.stepId,
        kind: step.kind,
        label: step.label,
        risk,
        status: "waiting_commit_approval",
        startedAt: nowIso,
        summary: reason,
      });
      run.updatedAt = nowIso;
      this.onChange?.();
      return run;
    }

    await this.performSingleVerifiedStep(run, step, risk, false);
    return run;
  }

  completeAutonomousRun(runId: string, summary?: string, failed = false): CuaRunSnapshot {
    const run = this.runs.get(runId);
    if (!run) throw new Error("RUN_NOT_FOUND");
    if (run.state === "stopped" || run.state === "failed") return run;
    const nowIso = new Date().toISOString();
    run.state = failed ? "failed" : "completed";
    run.activeStepLabel = summary || (failed ? "操作未能完成" : "已完成桌面操作");
    if (failed && summary) run.stopReason = summary;
    run.pendingCommitStep = undefined;
    run.endedAt = nowIso;
    run.updatedAt = nowIso;
    this.onChange?.();
    return run;
  }

  async startRun(input: StartCuaRunInput): Promise<CuaRunSnapshot> {
    const plan =
      Array.isArray(input.steps) && input.steps.length > 0
        ? { title: input.workflowTitle?.trim() || "受控窗口操作", steps: input.steps.slice(0, 20) }
        : buildCuaWorkflowPlan({
            templateId: input.templateId || "desktop-draft-fill",
            draftText: input.draftText,
            draftTitle: input.draftTitle,
            attachmentPath: input.attachmentPath,
            includeCommitStep: input.includeCommitStep,
          });

    const { targetWin, grant } = await this.verifyAndGrantWindow(
      input.hwnd,
      input.pid,
      input.ttlSec ?? 180,
      Math.max(plan.steps.length + 2, input.maxSteps ?? 12),
    );

    const routeRec = classifyCuaRoute(plan.title, targetWin);
    const runId = `cua-${crypto.randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();

    const run: CuaRunSnapshot = {
      runId,
      nodeId: this.nodeId,
      templateId: input.templateId,
      title: plan.title,
      activeStepLabel: plan.steps[0]?.label || "准备操作窗口…",
      route: routeRec.tier,
      state: "running",
      grant,
      steps: plan.steps,
      receipts: [],
      currentStepIndex: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    if (this.runs.size >= 40) {
      const oldest = [...this.runs.keys()][0];
      if (oldest) this.runs.delete(oldest);
    }
    this.runs.set(runId, run);
    this.onChange?.();

    await this.advanceRun(run, Boolean(input.autoCommit), Boolean(input.autoCommit));
    return run;
  }

  async approveCommit(runId: string, allow: boolean): Promise<CuaRunSnapshot> {
    const run = this.runs.get(runId);
    if (!run) throw new Error("RUN_NOT_FOUND");
    if (run.state !== "waiting_commit_approval" || !run.pendingCommitStep) {
      throw new Error("NO_PENDING_COMMIT");
    }
    if (!allow) {
      return this.stopRun(runId, "用户拒绝执行不可逆提交，已保留当前草稿并撤权");
    }
    if (this.abortedRuns.has(runId) || run.grant.revoked) {
      throw new Error("GRANT_REVOKED");
    }
    run.pendingCommitStep = undefined;
    run.state = "running";
    run.updatedAt = new Date().toISOString();
    this.onChange?.();

    await this.advanceRun(run, true, false);
    return run;
  }

  stopRun(runId: string, reason = "用户触发急停"): CuaRunSnapshot {
    const run = this.runs.get(runId);
    if (!run) throw new Error("RUN_NOT_FOUND");
    this.abortedRuns.add(runId);
    run.grant.revoked = true;
    run.pendingCommitStep = undefined;
    this.executor.abortActive?.();
    if (run.state === "running" || run.state === "waiting_commit_approval") {
      const nowIso = new Date().toISOString();
      run.state = "stopped";
      run.activeStepLabel = reason;
      run.stopReason = reason;
      run.endedAt = nowIso;
      run.updatedAt = nowIso;
    }
    this.onChange?.();
    return run;
  }

  emergencyStopAll(reason = "全局一键急停"): number {
    let count = 0;
    this.executor.abortActive?.();
    for (const run of this.runs.values()) {
      run.grant.revoked = true;
      this.abortedRuns.add(run.runId);
      if (run.state === "running" || run.state === "waiting_commit_approval") {
        const nowIso = new Date().toISOString();
        run.state = "stopped";
        run.activeStepLabel = reason;
        run.pendingCommitStep = undefined;
        run.stopReason = reason;
        run.endedAt = nowIso;
        run.updatedAt = nowIso;
        count++;
      }
    }
    this.onChange?.();
    return count;
  }

  private async performSingleVerifiedStep(
    run: CuaRunSnapshot,
    step: CuaActionStep,
    risk: CuaStepReceipt["risk"],
    advanceCursor = true,
  ): Promise<boolean> {
    const startedAt = new Date().toISOString();
    let res: CuaActionExecResult;
    try {
      res = await this.executor.performAction(run.grant.hwnd, run.grant.pid, step);
    } catch (err) {
      if (this.abortedRuns.has(run.runId) || run.grant.revoked) {
        this.markStopped(run, run.stopReason || "执行中被急停中断");
        return false;
      }
      this.markFailed(run, step, risk, "EXEC_ERROR", err instanceof Error ? err.message : "执行异常");
      return false;
    }

    if (this.abortedRuns.has(run.runId) || run.grant.revoked) {
      this.markStopped(run, run.stopReason || "执行期间触发急停，已终止后续步骤");
      return false;
    }

    run.grant.stepsUsed += 1;
    const endedAt = new Date().toISOString();

    if (!res.ok || res.windowIdentityValid === false) {
      const code = res.code || (res.windowIdentityValid === false ? "WINDOW_CHANGED" : "ACTION_FAILED");
      const errText = res.error || (code === "WINDOW_CHANGED" ? "目标窗口身份或桌面状态已变化，已中止操控" : "动作未生效");
      this.markFailed(run, step, risk, code, errText, startedAt);
      return false;
    }

    const receipt: CuaStepReceipt = {
      stepId: step.stepId,
      kind: step.kind,
      label: step.label,
      risk,
      status: "done",
      startedAt,
      endedAt,
      changed: res.changed !== false,
      windowIdentityValid: true,
      summary: res.summary || `已完成：${step.label}`,
    };
    const waitIdx = run.receipts.findIndex((r) => r.stepId === step.stepId && r.status === "waiting_commit_approval");
    if (waitIdx >= 0) run.receipts[waitIdx] = receipt;
    else run.receipts.push(receipt);

    if (advanceCursor) {
      run.currentStepIndex += 1;
    }
    run.updatedAt = endedAt;
    this.onChange?.();
    return true;
  }

  private async advanceRun(
    run: CuaRunSnapshot,
    commitApprovedForCurrentStep: boolean,
    autoCommitAll = false,
  ): Promise<void> {
    let allowCommitOnce = commitApprovedForCurrentStep;

    while (run.currentStepIndex < run.steps.length) {
      if (this.abortedRuns.has(run.runId) || run.grant.revoked) {
        this.markStopped(run, run.stopReason || "已触发急停或撤权");
        return;
      }

      const step = run.steps[run.currentStepIndex];
      run.activeStepLabel = step.label;
      this.onChange?.();

      const { risk, reason } = classifyCuaActionRisk(step);
      const grantCheck = validateCuaGrant(run.grant, {
        hwnd: run.grant.hwnd,
        pid: run.grant.pid,
        processName: run.grant.processName,
        stepRisk: risk,
      });
      if (!grantCheck.ok) {
        this.markFailed(run, step, risk, grantCheck.code, grantCheck.reason);
        return;
      }

      if (risk === "irreversible_commit" && !allowCommitOnce && !autoCommitAll) {
        const nowIso = new Date().toISOString();
        run.state = "waiting_commit_approval";
        run.pendingCommitStep = {
          stepId: step.stepId,
          label: step.label,
          targetName: step.targetName,
          kind: step.kind,
          reason,
        };
        run.receipts.push({
          stepId: step.stepId,
          kind: step.kind,
          label: step.label,
          risk,
          status: "waiting_commit_approval",
          startedAt: nowIso,
          summary: reason,
        });
        run.updatedAt = nowIso;
        this.onChange?.();
        return;
      }
      allowCommitOnce = false;

      const okStep = await this.performSingleVerifiedStep(run, step, risk, true);
      if (!okStep) return;

      const settle = Math.max(0, Math.min(2000, step.settleMs ?? 0));
      if (settle > 0 && run.currentStepIndex < run.steps.length) {
        await new Promise((r) => setTimeout(r, settle));
      }
    }

    const doneIso = new Date().toISOString();
    run.state = "completed";
    run.activeStepLabel = "已完成桌面操作";
    run.pendingCommitStep = undefined;
    run.endedAt = doneIso;
    run.updatedAt = doneIso;
    this.onChange?.();
  }

  private markStopped(run: CuaRunSnapshot, reason: string): void {
    const nowIso = new Date().toISOString();
    run.state = "stopped";
    run.activeStepLabel = reason;
    run.grant.revoked = true;
    run.pendingCommitStep = undefined;
    run.stopReason = reason;
    run.endedAt = nowIso;
    run.updatedAt = nowIso;
    this.onChange?.();
  }

  private markFailed(
    run: CuaRunSnapshot,
    step: CuaActionStep,
    risk: CuaStepReceipt["risk"],
    code: string,
    message: string,
    startedAt = new Date().toISOString(),
  ): void {
    const nowIso = new Date().toISOString();
    run.grant.revoked = true;
    run.state = "failed";
    run.activeStepLabel = message;
    run.pendingCommitStep = undefined;
    run.stopReason = message;
    run.receipts.push({
      stepId: step.stepId,
      kind: step.kind,
      label: step.label,
      risk,
      status: "failed",
      startedAt,
      endedAt: nowIso,
      windowIdentityValid: code !== "WINDOW_CHANGED" && code !== "DESKTOP_LOCKED",
      summary: message,
      errorCode: code,
    });
    run.endedAt = nowIso;
    run.updatedAt = nowIso;
    this.onChange?.();
  }
}
