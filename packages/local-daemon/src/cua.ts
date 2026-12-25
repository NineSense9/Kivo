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
  verifyAndNarrowCuaGrant,
  type CuaActionStep,
  type CuaHudSnapshot,
  type CuaRunSnapshot,
  type CuaStepReceipt,
  type CuaTreeSnapshot,
  type CuaWindowInfo,
  type CuaWindowListResult,
  type MonotonicGrantPatch,
} from "@kivo/protocol";

export interface CuaActionExecResult {
  ok: boolean;
  code?: string;
  changed?: boolean;
  verified?: boolean;
  routeUsed?: string;
  systemPointerMoved?: boolean;
  windowIdentityValid?: boolean;
  elapsedMs?: number;
  summary?: string;
  error?: string;
}

export interface CuaCaptureOptions {
  expectedTitle?: string;
  runId?: string;
  maxNodes?: number;
  maxDepth?: number;
  maxWidth?: number;
  annotateSom?: boolean;
  format?: "png" | "jpeg";
  includeDirtyRoi?: boolean;
  drawGrid?: boolean;
  zoomRect?: { rx: number; ry: number; rw: number; rh: number };
}

type ActionCheck = { expectedTitle:string; preconditions?:{name:string;runtimeId:string;aid:string;value:string}[] };

export interface CuaBatchExecResult {
  ok: boolean;
  completedCount: number;
  results: CuaActionExecResult[];
  code?: string;
  error?: string;
  elapsedMs?: number;
}

export interface CuaPatchHashResult {
  ok: boolean;
  patchHash64?: string;
  patchDescriptor?: string;
  patchStdDev?: number;
  cornerStrength?: number;
  is2DFeature?: boolean;
  lowContrast?: boolean;
  rx?: number;
  ry?: number;
  error?: string;
}

export interface CuaVisualRelocateResult {
  ok: boolean;
  mode?: string;
  found: boolean;
  ambiguous?: boolean;
  lowContrast?: boolean;
  score?: number;
  secondBestScore?: number;
  margin?: number;
  rx: number;
  ry: number;
  px?: number;
  py?: number;
  hamming: number;
  error?: string;
}

export interface CuaBridgeExecutor {
  listWindows(): Promise<CuaWindowListResult>;
  inspectTree(hwnd: string, pid: number, maxNodes?: number): Promise<CuaTreeSnapshot>;
  captureWindow?(hwnd: string, pid: number, opts?: CuaCaptureOptions): Promise<CuaTreeSnapshot>;
  performAction(hwnd: string, pid: number, step: CuaActionStep, check?:ActionCheck): Promise<CuaActionExecResult>;
  performBatch?(hwnd: string, pid: number, steps: CuaActionStep[], check?: ActionCheck & { allowForegroundInput?: boolean }): Promise<CuaBatchExecResult>;
  computePatchHash?(hwnd: string, rx: number, ry: number, halfSize?: number): Promise<CuaPatchHashResult>;
  relocateVisualAnchor?(
    hwnd: string,
    rx: number,
    ry: number,
    opts: {
      patchHash64?: string;
      patchDescriptor?: string;
      maxHamming?: number;
      minScore?: number;
      minMargin?: number;
      radiusPx?: number;
      halfSize?: number;
      mode?: "auto" | "zncc_color" | "dhash_legacy";
    },
  ): Promise<CuaVisualRelocateResult>;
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
 * - Keeps .NET + Windows UIA COM warm in memory
 * - Auto-retires idle worker after idleTimeoutMs (and unrefs timer) so tests/CLI exit cleanly
 * - Instant process termination on abortActive()
 */
export class NativeWindowsCuaExecutor implements CuaBridgeExecutor {
  private daemonChild: ChildProcess | null = null;
  private stdoutBuf = "";
  private reqSeq = 0;
  private readonly pending = new Map<string, PendingDaemonCall>();
  private idleTimer: NodeJS.Timeout | null = null;
  private readonly idleTimeoutMs: number;

  constructor(opts?: { idleTimeoutMs?: number }) {
    this.idleTimeoutMs = opts?.idleTimeoutMs ?? 65_000;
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

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (this.daemonChild !== child) return;
      this.stdoutBuf += chunk;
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
      if (this.daemonChild !== child) return;
      this.daemonChild = null;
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
      sampleTruncated: raw.sampleTruncated === true,
      ...(typeof raw.writableControls === "number" ? { writableControls: raw.writableControls } : {}),
      ...(raw.recommendedTier ? { recommendedTier: raw.recommendedTier } : {}),
      controls,
      ...(raw.imageBase64 ? { imageBase64: raw.imageBase64 } : {}),
      ...(raw.imageMime ? { imageMime: raw.imageMime } : {}),
      ...(raw.imageWidth ? { imageWidth: raw.imageWidth } : {}),
      ...(raw.imageHeight ? { imageHeight: raw.imageHeight } : {}),
      ...(raw.capturedViaPrintWindow !== undefined ? { capturedViaPrintWindow: raw.capturedViaPrintWindow } : {}),
      ...(typeof raw.frameChangedRatio === "number" ? { frameChangedRatio: raw.frameChangedRatio } : {}),
      ...(typeof raw.frameStatic === "boolean" ? { frameStatic: raw.frameStatic } : {}),
      ...(raw.dirtyRegion ? { dirtyRegion: raw.dirtyRegion } : {}),
      ...(raw.roiImageBase64 ? { roiImageBase64: raw.roiImageBase64 } : {}),
      ...(raw.roiImageMime ? { roiImageMime: raw.roiImageMime } : {}),
      ...(typeof raw.gridOverlayDrawn === "boolean" ? { gridOverlayDrawn: raw.gridOverlayDrawn } : {}),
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
        expectedTitle: opts?.expectedTitle,
        hwnd,
        pid,
        maxNodes: opts?.maxNodes ?? 160,
        maxDepth: opts?.maxDepth ?? 18,
        maxWidth: opts?.maxWidth ?? 1280,
        annotateSom: opts?.annotateSom !== false,
        format: opts?.format ?? "png",
        ...(opts?.includeDirtyRoi ? { includeDirtyRoi: true } : {}),
        ...(typeof opts?.drawGrid === "boolean" ? { drawGrid: opts.drawGrid } : {}),
        ...(opts?.zoomRect ? { zoomRect: opts.zoomRect } : {}),
      },
      20_000,
    );
    return this.normalizeTreeSnapshot(hwnd, pid, raw);
  }

  private serializeStepPayload(step: CuaActionStep): Record<string, unknown> {
    return {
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
      ...(step.inputTier ? { inputTier: step.inputTier } : {}),
      ...(typeof step.allowForegroundInput === "boolean" ? { allowForegroundInput: step.allowForegroundInput } : {}),
      ...(typeof step.clearFirst === "boolean" ? { clearFirst: step.clearFirst } : {}),
      ...(typeof step.useSystemInput === "boolean" ? { useSystemInput: step.useSystemInput } : {}),
      ...(typeof step.settleMs === "number" ? { settleMs: step.settleMs } : {}),
      expectedValue: step.expectedValue,
      value: step.value || "",
    };
  }

  private normalizeActionResult(raw: CuaActionExecResult): CuaActionExecResult {
    return {
      ok: Boolean(raw.ok),
      code: raw.code,
      changed: raw.changed,
      verified: raw.verified,
      routeUsed: raw.routeUsed,
      systemPointerMoved: raw.systemPointerMoved,
      windowIdentityValid: raw.windowIdentityValid,
      elapsedMs: raw.elapsedMs,
      summary: raw.summary ? sanitizeCuaWindowText(raw.summary, 280) : undefined,
      error: raw.error,
    };
  }

  async performAction(hwnd: string, pid: number, step: CuaActionStep, check?:ActionCheck): Promise<CuaActionExecResult> {
    const raw = await this.runBridge<CuaActionExecResult>({
      command: "perform_action",
      ...check,
      hwnd,
      pid,
      ...this.serializeStepPayload(step),
    });
    return this.normalizeActionResult(raw);
  }

  async performBatch(
    hwnd: string,
    pid: number,
    steps: CuaActionStep[],
    check?: ActionCheck & { allowForegroundInput?: boolean },
  ): Promise<CuaBatchExecResult> {
    const raw = await this.runBridge<CuaBatchExecResult>(
      {
        command: "perform_batch",
        ...check,
        hwnd,
        pid,
        snapshotId: steps[0]?.snapshotId || "",
        steps: steps.map((s) => this.serializeStepPayload(s)),
      },
      22_000,
    );
    return {
      ok: Boolean(raw.ok),
      completedCount: Number(raw.completedCount ?? 0),
      results: Array.isArray(raw.results) ? raw.results.map((r) => this.normalizeActionResult(r)) : [],
      code: raw.code,
      error: raw.error,
      elapsedMs: raw.elapsedMs,
    };
  }

  async computePatchHash(hwnd: string, rx: number, ry: number, halfSize = 32): Promise<CuaPatchHashResult> {
    return this.runBridge<CuaPatchHashResult>({
      command: "compute_patch_hash",
      hwnd,
      rx,
      ry,
      halfSize,
    });
  }

  async relocateVisualAnchor(
    hwnd: string,
    rx: number,
    ry: number,
    opts: {
      patchHash64?: string;
      patchDescriptor?: string;
      maxHamming?: number;
      minScore?: number;
      minMargin?: number;
      radiusPx?: number;
      halfSize?: number;
      mode?: "auto" | "zncc_color" | "dhash_legacy";
    },
  ): Promise<CuaVisualRelocateResult> {
    return this.runBridge<CuaVisualRelocateResult>({
      command: "relocate_visual_anchor",
      hwnd,
      rx,
      ry,
      ...(opts.patchHash64 ? { patchHash64: opts.patchHash64 } : {}),
      ...(opts.patchDescriptor ? { patchDescriptor: opts.patchDescriptor } : {}),
      ...(opts.maxHamming !== undefined ? { maxHamming: opts.maxHamming } : {}),
      ...(opts.minScore !== undefined ? { minScore: opts.minScore } : {}),
      ...(opts.minMargin !== undefined ? { minMargin: opts.minMargin } : {}),
      ...(opts.radiusPx !== undefined ? { radiusPx: opts.radiusPx } : {}),
      ...(opts.halfSize !== undefined ? { halfSize: opts.halfSize } : {}),
      ...(opts.mode ? { mode: opts.mode } : {}),
    });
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
  allowForegroundInput?: boolean;
  steps?: CuaActionStep[];
  requireStartApproval?: boolean;
  ttlSec?: number;
  maxSteps?: number;
}

export interface BeginAutonomousCuaInput {
  hwnd: string;
  pid: number;
  goal: string;
  allowForegroundInput?: boolean;
  requireStartApproval?: boolean;
  ttlSec?: number;
  maxSteps?: number;
}

export class LocalCuaController {
  private readonly nodeId: string;
  private readonly executor: CuaBridgeExecutor;
  private readonly onChange?: () => void;
  private readonly runs = new Map<string, CuaRunSnapshot>();
  private stopEpoch = 0;
  private readonly hudTimeoutMs?: number;
  private paint?: { runId: string; id: string; finish: (ok: boolean) => void };
  private starting = 0;
  private readonly deadlines = new Map<string, NodeJS.Timeout>();
  private readonly targets = new WeakMap<CuaRunSnapshot,CuaWindowInfo>();
  private readonly edited = new WeakSet<CuaRunSnapshot>();
  private readonly foregroundAllowed = new WeakSet<CuaRunSnapshot>();
  private readonly attachedFile = new WeakSet<CuaRunSnapshot>();
  private readonly observations = new Map<string, string>();
  private readonly abortedRuns = new Set<string>();

  constructor(opts: { nodeId: string; hudTimeoutMs?: number; executor?: CuaBridgeExecutor; onChange?: () => void }) {
    this.nodeId = opts.nodeId;
    this.executor = opts.executor ?? new NativeWindowsCuaExecutor();
    this.onChange = opts.onChange;
    // Native control needs a connected desktop. Test doubles can opt into this handshake.
    this.hudTimeoutMs = this.executor instanceof NativeWindowsCuaExecutor ? 4200 : opts.hudTimeoutMs;
  }

  dispose(): void {
    this.emergencyStopAll("服务停止");
    this.executor.dispose?.();
  }

  hasActiveRun(): boolean {
    if (this.starting) return true;
    for (const run of this.runs.values()) {
      if (run.state === "running" || run.state === "waiting_commit_approval") return true;
    }
    return false;
  }

  confirmPaint(id: string): boolean {
    const pending = this.paint;
    if (!pending || pending.id !== id) return false;
    pending.finish(true);
    return true;
  }

  private async waitForPaint(run: CuaRunSnapshot): Promise<boolean> {
    if (this.hudTimeoutMs === undefined) return true;
    if (this.paint || run.state !== "running" || run.grant.revoked) return false;
    const shown = await new Promise<boolean>(resolve => {
      const id = crypto.randomUUID();
      const finish = (ok: boolean) => {
        if (this.paint?.id !== id) return;
        this.paint = undefined;
        clearTimeout(timer);
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), this.hudTimeoutMs);
      this.paint = { runId: run.runId, id, finish };
      this.onChange?.();
    });
    if (run.state !== "running" || run.grant.revoked) return false;
    if (!shown) this.stopRun(run.runId, "未确认悬浮提示已显示，已停止。请打开执行端 Kivo 后重试");
    else if (Date.parse(run.grant.expiresAt) <= Date.now()) this.expire(run.runId);
    return shown && !run.grant.revoked;
  }

  getActiveHudSnapshot(): CuaHudSnapshot {
    for (const run of this.listRuns()) {
      if (run.state === "running" || run.state === "waiting_commit_approval") {
        return {
          active: true,
          paintId: this.paint?.runId === run.runId ? this.paint.id : undefined,
          nodeId: this.nodeId,
          runId: run.runId,
          state: run.state,
          windowTitle: run.grant.title,
          windowBounds: this.targets.get(run)?.bounds,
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
                  phase:run.pendingCommitStep.phase ?? "commit",
                  approvalId: run.approvalId ?? `cua-${run.runId}`,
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
      .slice(0, 40);
  }

  getRun(runId: string): CuaRunSnapshot | undefined {
    return this.runs.get(runId);
  }

  /** Pillar 4 (Progent): Monotonic Grant Confinement — only allows strictly narrowing active grant scope. */
  narrowGrant(
    runId: string,
    patch: MonotonicGrantPatch,
  ): { ok: true; grant: CuaRunSnapshot["grant"] } | { ok: false; code: string; reason: string } {
    const run = this.runs.get(runId);
    if (!run || run.endedAt || run.grant.revoked) {
      return { ok: false, code: "RUN_NOT_ACTIVE", reason: "目标会话未在运行或已撤权" };
    }
    const res = verifyAndNarrowCuaGrant(run.grant, patch);
    if (!res.ok) return res;
    run.grant = res.grant;
    run.updatedAt = new Date().toISOString();
    this.onChange?.();
    return { ok: true, grant: run.grant };
  }

  async listWindows(): Promise<CuaWindowListResult> {
    const res = await this.executor.listWindows();
    return { ...res, nodeId: this.nodeId };
  }

  async inspectWindow(hwnd: string, pid: number, maxNodes = 200): Promise<CuaTreeSnapshot> {
    return this.executor.inspectTree(hwnd, pid, maxNodes);
  }

  async computeVisualAnchor(runId: string, hwnd: string, rx: number, ry: number, halfSize = 32): Promise<CuaPatchHashResult> {
    const run = this.runs.get(runId);
    if (
      !run ||
      !run.autonomous ||
      run.state !== "running" ||
      run.grant.revoked ||
      run.grant.hwnd.toLowerCase() !== hwnd.toLowerCase() ||
      Date.parse(run.grant.expiresAt) <= Date.now()
    ) {
      return { ok: false, error: "CUA_NOT_AUTHORIZED" };
    }
    if (!this.executor.computePatchHash) return { ok: false, error: "UNSUPPORTED" };
    return this.executor.computePatchHash(hwnd, rx, ry, halfSize);
  }

  async relocateVisualAnchor(
    runId: string,
    hwnd: string,
    rx: number,
    ry: number,
    opts: {
      patchHash64?: string;
      patchDescriptor?: string;
      maxHamming?: number;
      minScore?: number;
      minMargin?: number;
      radiusPx?: number;
      halfSize?: number;
    },
  ): Promise<CuaVisualRelocateResult> {
    const run = this.runs.get(runId);
    if (
      !run ||
      !run.autonomous ||
      run.state !== "running" ||
      run.grant.revoked ||
      run.grant.hwnd.toLowerCase() !== hwnd.toLowerCase() ||
      Date.parse(run.grant.expiresAt) <= Date.now()
    ) {
      return { ok: false, found: false, rx, ry, hamming: 64, error: "CUA_NOT_AUTHORIZED" };
    }
    if (!this.executor.relocateVisualAnchor) return { ok: false, found: false, rx, ry, hamming: 64, error: "UNSUPPORTED" };
    return this.executor.relocateVisualAnchor(hwnd, rx, ry, opts);
  }

  private acceptsTitle(run:CuaRunSnapshot,title:string,commit=false){
    const target=this.targets.get(run);
    if(!target)return false;
    if(title===target.title)return true;
    // Only an acknowledged edit to an allowlisted document window can add a dirty marker.
    return !commit && this.edited.has(run) && /^(?:notepad|code|wps|winword)\.exe$/i.test(target.processName)
      && !!target.title && /^[*●]/.test(title) && title.replace(/^[*●]\s*/,"")===target.title;
  }

  async captureWindow(hwnd: string, pid: number, opts?: CuaCaptureOptions): Promise<CuaTreeSnapshot> {
    const id = opts?.runId;
    const check = () => {
      if (!id) throw Error("CUA_NOT_AUTHORIZED");
      const r = this.runs.get(id);
      if (!r?.autonomous || r.state !== "running" || r.grant.revoked ||
          r.grant.hwnd.toLowerCase() !== hwnd.toLowerCase() || r.grant.pid !== pid ||
          Date.parse(r.grant.expiresAt) <= Date.now()) throw Error("CUA_NOT_AUTHORIZED");
      return r;
    };
    const current = check();
    let expectedTitle:string|undefined;
    if(this.executor instanceof NativeWindowsCuaExecutor){
      const live=await this.executor.listWindows();
      check();
      const win=live.windows.find(w=>w.hwnd.toLowerCase()===hwnd.toLowerCase()&&w.pid===pid);
      if(live.desktopLocked||!win||win.processName.toLowerCase()!==current.grant.processName.toLowerCase()||
          !this.acceptsTitle(current,win.title))throw Error("WINDOW_CHANGED");
      this.targets.get(current)!.bounds=win.bounds;
      expectedTitle=win.title;
    }
    if (this.hudTimeoutMs !== undefined && !await this.waitForPaint(current)) throw Error("HUD_UNAVAILABLE");
    check();
    const obs = await (this.executor.captureWindow?.(hwnd, pid, {...opts,expectedTitle}) ??
      this.executor.inspectTree(hwnd, pid, opts?.maxNodes ?? 160));
    const run = check();
    if (run) {
      if (obs.error || obs.desktopLocked || obs.hwnd.toLowerCase() !== hwnd.toLowerCase() ||
          obs.pid !== pid || (expectedTitle!==undefined ? obs.title!==sanitizeCuaWindowText(expectedTitle,160) : !this.acceptsTitle(run,obs.title)) ||
          obs.processName.toLowerCase() !== run.grant.processName.toLowerCase() || !obs.snapshotId ||
          (obs.imageBase64 && !obs.capturedViaPrintWindow)) throw Error("WINDOW_CHANGED");
      this.observations.set(run.runId, obs.snapshotId);
    }
    return obs;
  }

  private async verifyAndGrantWindow(hwnd: string, pid: number, ttlSec: number, maxSteps: number) {
    if (this.hudTimeoutMs !== undefined && this.hasActiveRun()) throw Error("CUA_BUSY");
    const epoch = this.stopEpoch;
    this.starting++;
    let live: CuaWindowListResult;
    try { live = await this.executor.listWindows(); }
    finally { if (epoch === this.stopEpoch) this.starting--; }
    if (epoch !== this.stopEpoch) throw Error("CUA_STOPPED");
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
    return { targetWin, grant, epoch };
  }

  private register(run: CuaRunSnapshot, epoch: number, target:CuaWindowInfo, review?: boolean) {
    if (epoch !== this.stopEpoch) throw Error("CUA_STOPPED");
    if (this.hudTimeoutMs !== undefined && this.hasActiveRun()) throw Error("CUA_BUSY");
    if (this.runs.size >= 40) {
      const old = [...this.runs.values()].find(x => x.endedAt);
      if (!old) throw Error("CUA_BUSY");
      this.runs.delete(old.runId);
      this.abortedRuns.delete(old.runId);
    }
    this.targets.set(run,{...target});
    this.runs.set(run.runId, run);
    const timer = setTimeout(() => this.expire(run.runId), Math.max(0, Date.parse(run.grant.expiresAt) - Date.now()));
    timer.unref();
    this.deadlines.set(run.runId, timer);
    if (review) {
      const label = run.autonomous ? "授权窗口截图与模型规划" : "授权本次窗口操作";
      run.state = "waiting_commit_approval";
      run.activeStepLabel = label;
      run.approvalId = "cua-" + run.runId + "-start";
      run.pendingCommitStep = { phase:"start", stepId:"authorize", kind:"focus", label,
        targetName:run.grant.title, reason:run.autonomous
          ? "批准后将向所配置的模型发送窗口截图及控件文本。请先关闭敏感内容。"
          : "批准后开始操作此窗口，外部提交需单独确认。" };
    }
    this.onChange?.();
  }

  expire(id:string) {
    const r = this.runs.get(id);
    if (r && !r.endedAt) this.stopRun(id, "窗口授权已到期，请重新核对");
  }

  private terminal(run:CuaRunSnapshot) {
    if (this.paint?.runId === run.runId) this.paint.finish(false);
    run.grant.revoked = true;
    clearTimeout(this.deadlines.get(run.runId));
    this.deadlines.delete(run.runId);
    this.observations.delete(run.runId);
    for (const receipt of run.receipts) if (receipt.status === "waiting_commit_approval") {
      receipt.status = run.state === "failed" ? "failed" : "stopped";
      receipt.endedAt = run.endedAt;
      receipt.summary = run.stopReason || "操作已终止";
    }
  }

  private nextApproval(run:CuaRunSnapshot) {
    const n = run.receipts.filter(r => r.risk === "irreversible_commit" && r.status === "done").length;
    run.approvalId = "cua-" + run.runId + (n ? "-" + (n+1) : "");
  }

  async beginAutonomousRun(input: BeginAutonomousCuaInput): Promise<CuaRunSnapshot> {
    const { targetWin, grant, epoch } = await this.verifyAndGrantWindow(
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
      title: `桌面操作 · ${sanitizeCuaWindowText(targetWin.title,28)}`,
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
    this.register(run, epoch, targetWin, input.requireStartApproval);
    if (input.allowForegroundInput !== false) this.foregroundAllowed.add(run);
    return run;
  }

  async executeAutonomousBatch(
    runId: string,
    stepsInput: CuaActionStep[],
    opts?: { autoCommit?: boolean; requireSnapshot?: boolean },
  ): Promise<CuaRunSnapshot> {
    const run = this.runs.get(runId);
    if (!run) throw new Error("RUN_NOT_FOUND");
    if (!run.autonomous) throw Error("RUN_NOT_AUTONOMOUS");
    if (run.state !== "running" || run.grant.revoked) return run;
    if (!Array.isArray(stepsInput) || stepsInput.length === 0 || stepsInput.length > 4) {
      return this.stopRun(runId, "批处理步数无效（仅允许 1–4 步）");
    }
    const snapId = stepsInput[0]?.snapshotId;
    if (opts?.requireSnapshot && (!snapId || this.observations.get(runId) !== snapId)) {
      return this.stopRun(runId, "窗口快照已失效，请重新核对");
    }
    this.observations.delete(runId);

    const allowFg = this.foregroundAllowed.has(run);
    const prepared: Array<{ step: CuaActionStep; risk: CuaStepReceipt["risk"]; reason: string }> = [];
    for (let i = 0; i < stepsInput.length; i++) {
      const s: CuaActionStep = {
        ...stepsInput[i],
        stepId: stepsInput[i].stepId || `auto-${run.steps.length + i + 1}`,
        snapshotId: snapId || stepsInput[i].snapshotId,
        allowForegroundInput: stepsInput[i].allowForegroundInput ?? allowFg,
      };
      const { risk, reason } = classifyCuaActionRisk(s);
      if (risk === "irreversible_commit" && stepsInput.length > 1) {
        return this.stopRun(runId, "不可逆外部提交步骤必须在独立快照下单独确认，禁止混入多步批处理");
      }
      prepared.push({ step: s, risk, reason });
    }

    if (prepared.length === 1) {
      const only = prepared[0];
      const effectiveAutoCommit = Boolean(opts?.autoCommit) && !this.attachedFile.has(run) && only.step.kind !== "attach_file";
      run.steps.push(only.step);
      run.currentStepIndex = run.steps.length - 1;
      run.activeStepLabel = only.step.label;
      this.onChange?.();
      const grantCheck = validateCuaGrant(run.grant, {
        hwnd: run.grant.hwnd,
        pid: run.grant.pid,
        processName: run.grant.processName,
        stepRisk: only.risk,
      });
      if (!grantCheck.ok) {
        this.markFailed(run, only.step, only.risk, grantCheck.code, grantCheck.reason);
        return run;
      }
      if (only.risk === "irreversible_commit" && !effectiveAutoCommit) {
        const nowIso = new Date().toISOString();
        run.state = "waiting_commit_approval";
        this.nextApproval(run);
        run.pendingCommitStep = {
          stepId: only.step.stepId,
          label: only.step.label,
          targetName: only.step.targetName,
          kind: only.step.kind,
          reason: only.reason,
        };
        run.receipts.push({
          stepId: only.step.stepId,
          kind: only.step.kind,
          label: only.step.label,
          risk: only.risk,
          status: "waiting_commit_approval",
          startedAt: nowIso,
          summary: only.reason,
        });
        run.updatedAt = nowIso;
        this.onChange?.();
        return run;
      }
      await this.performSingleVerifiedStep(run, only.step, only.risk, false);
      return run;
    }

    const reversiblePart = prepared;
    if (reversiblePart.length > 0) {
      if (!this.executor.performBatch) {
        for (const item of reversiblePart) {
          run.steps.push(item.step);
          run.currentStepIndex = run.steps.length - 1;
          run.activeStepLabel = item.step.label;
          this.onChange?.();
          const grantCheck = validateCuaGrant(run.grant, {
            hwnd: run.grant.hwnd,
            pid: run.grant.pid,
            processName: run.grant.processName,
            stepRisk: item.risk,
          });
          if (!grantCheck.ok) {
            this.markFailed(run, item.step, item.risk, grantCheck.code, grantCheck.reason);
            return run;
          }
          const ok = await this.performSingleVerifiedStep(run, item.step, item.risk, false);
          if (!ok || run.state !== "running") return run;
        }
      } else {
        // Execute 2-4 consecutive reversible actions in a single CuaBridge IPC roundtrip!
        for (let idx = 0; idx < reversiblePart.length; idx++) {
          const item = reversiblePart[idx];
          const grantCheck = validateCuaGrant(
            { ...run.grant, stepsUsed: run.grant.stepsUsed + idx },
            {
              hwnd: run.grant.hwnd,
              pid: run.grant.pid,
              processName: run.grant.processName,
              stepRisk: item.risk,
            },
          );
          if (!grantCheck.ok) {
            run.steps.push(item.step);
            this.markFailed(run, item.step, item.risk, grantCheck.code, grantCheck.reason);
            return run;
          }
        }
        for (const item of reversiblePart) run.steps.push(item.step);
        run.currentStepIndex = run.steps.length - 1;
        run.activeStepLabel = reversiblePart.map((p) => p.step.label).join(" → ").slice(0, 80);
        this.onChange?.();

        const live = await this.executor.listWindows();
        if (run.grant.revoked || run.endedAt) return run;
        const win = live.windows.find((w) => w.hwnd.toLowerCase() === run.grant.hwnd.toLowerCase() && w.pid === run.grant.pid);
        if (live.desktopLocked || !win || !this.acceptsTitle(run, win.title, false)) {
          this.markFailed(run, reversiblePart[0].step, reversiblePart[0].risk, live.desktopLocked ? "DESKTOP_LOCKED" : "WINDOW_CHANGED", "窗口身份、标题或授权已变更，已停止");
          return run;
        }
        this.targets.get(run)!.bounds = win.bounds;
        if (this.hudTimeoutMs !== undefined && !(await this.waitForPaint(run))) return run;
        if (run.grant.revoked || run.endedAt) return run;

        const startedAt = new Date().toISOString();
        let batchRes: CuaBatchExecResult;
        try {
          batchRes = await this.executor.performBatch(
            run.grant.hwnd,
            run.grant.pid,
            reversiblePart.map((p) => p.step),
            { expectedTitle: win.title, allowForegroundInput: allowFg },
          );
        } catch (err) {
          if (this.abortedRuns.has(run.runId) || run.grant.revoked) {
            this.markStopped(run, run.stopReason || "批处理执行中被急停中断");
            return run;
          }
          this.markFailed(run, reversiblePart[0].step, reversiblePart[0].risk, "EXEC_ERROR", err instanceof Error ? err.message : "批处理执行异常", startedAt);
          return run;
        }

        const endedAt = new Date().toISOString();
        for (let i = 0; i < batchRes.results.length && i < reversiblePart.length; i++) {
          const item = reversiblePart[i];
          const r = batchRes.results[i];
          run.grant.stepsUsed += 1;
          if (!r.ok || r.windowIdentityValid !== true || (item.risk !== "observe" && r.changed !== true)) {
            this.markFailed(run, item.step, item.risk, r.code || "ACTION_FAILED", r.error || "批处理步骤未生效", startedAt);
            return run;
          }
          if (r.verified === true && (item.step.kind === "set_value" || item.step.kind === "type_text" || item.step.kind === "click_and_type")) {
            this.edited.add(run);
          }
          if (item.step.kind === "attach_file") this.attachedFile.add(run);
          run.receipts.push({
            stepId: item.step.stepId,
            kind: item.step.kind,
            label: item.step.label,
            risk: item.risk,
            status: "done",
            startedAt,
            endedAt,
            changed: r.changed !== false,
            windowIdentityValid: true,
            summary: r.summary || `已完成：${item.step.label}`,
          });
        }
        if (!batchRes.ok) {
          const failIdx = Math.min(batchRes.results.length, reversiblePart.length - 1);
          this.markFailed(run, reversiblePart[failIdx].step, reversiblePart[failIdx].risk, batchRes.code || "ACTION_FAILED", batchRes.error || "批处理中断", startedAt);
          return run;
        }
        run.updatedAt = endedAt;
        this.onChange?.();
      }
    }
    return run;
  }

  async executeAutonomousStep(
    runId: string,
    stepInput: CuaActionStep,
    opts?: { autoCommit?: boolean; requireSnapshot?: boolean },
  ): Promise<CuaRunSnapshot> {
    const run = this.runs.get(runId);
    if (!run) throw new Error("RUN_NOT_FOUND");
    if (!run.autonomous) throw Error("RUN_NOT_AUTONOMOUS");
    if (run.state !== "running" || run.grant.revoked) return run;
    if (opts?.requireSnapshot && (!stepInput.snapshotId || this.observations.get(runId) !== stepInput.snapshotId)) {
      return this.stopRun(runId,"窗口快照已失效，请重新核对");
    }
    this.observations.delete(runId);
    const step: CuaActionStep = {
      ...stepInput,
      stepId: stepInput.stepId || `auto-${run.steps.length + 1}`,
      allowForegroundInput: stepInput.allowForegroundInput ?? this.foregroundAllowed.has(run),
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

    const effectiveAutoCommit = Boolean(opts?.autoCommit) && !this.attachedFile.has(run);
    if (risk === "irreversible_commit" && !effectiveAutoCommit) {
      const nowIso = new Date().toISOString();
      run.state = "waiting_commit_approval";
      this.nextApproval(run);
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
    if (!run.autonomous) throw Error("RUN_NOT_AUTONOMOUS");
    if (run.state !== "running" || run.grant.revoked) return run;
    const nowIso = new Date().toISOString();
    run.state = failed ? "failed" : "completed";
    run.activeStepLabel = summary || (failed ? "操作未能完成" : "已完成桌面操作");
    if (failed && summary) run.stopReason = summary;
    run.pendingCommitStep = undefined;
    run.endedAt = nowIso;
    this.terminal(run);
    run.updatedAt = nowIso;
    this.onChange?.();
    return run;
  }

  private isVerifiedRegularAttachment(filePath: string): boolean {
    const clean = filePath.trim();
    if (!clean || !path.isAbsolute(clean)) return false;
    try {
      const st = fs.lstatSync(clean);
      return st.isFile() && !st.isSymbolicLink() && st.size <= 2 * 1024 * 1024 * 1024;
    } catch {
      return false;
    }
  }

  async startRun(input: StartCuaRunInput): Promise<CuaRunSnapshot> {
    const attachValues = [
      ...(input.attachmentPath ? [input.attachmentPath] : []),
      ...(input.steps ?? []).filter((s) => s.kind === "attach_file").map((s) => s.value || ""),
    ];
    if (attachValues.length > 0) {
      if (!input.allowForegroundInput || !attachValues.every((p) => this.isVerifiedRegularAttachment(p))) {
        throw Error("附件状态无法核实，请开启 L2 前台受控通道并选择本机存在的普通文件");
      }
    }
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

    const { targetWin, grant, epoch } = await this.verifyAndGrantWindow(
      input.hwnd,
      input.pid,
      input.ttlSec ?? 180,
      Math.max(plan.steps.length + 2, input.maxSteps ?? 12),
    );

    if ((input.title && input.title!==targetWin.title) || (input.processName && input.processName!==targetWin.processName))
      throw Error("窗口已变化，请重新选择");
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

    this.register(run, epoch, targetWin, input.requireStartApproval);
    if (input.allowForegroundInput === true) this.foregroundAllowed.add(run);
    const allowAutoCommit = Boolean(input.autoCommit) && attachValues.length === 0;

    if (run.state === "running") await this.advanceRun(run, false, allowAutoCommit);
    return run;
  }

  async approveCommit(runId: string, allow: boolean): Promise<CuaRunSnapshot> {
    const run = this.runs.get(runId);
    if (!run) throw new Error("RUN_NOT_FOUND");
    if (run.state !== "waiting_commit_approval" || !run.pendingCommitStep) {
      throw new Error("NO_PENDING_COMMIT");
    }
    if (!allow) {
      return this.stopRun(runId, run.pendingCommitStep.phase==="start" ? "已拒绝窗口授权，未开始操作" : "已拒绝提交并撤权");
    }
    if (this.abortedRuns.has(runId) || run.grant.revoked) {
      throw new Error("GRANT_REVOKED");
    }
    if (Date.parse(run.grant.expiresAt) <= Date.now()) {
      this.expire(runId);
      return run;
    }
    const starting = run.pendingCommitStep.phase === "start";
    run.pendingCommitStep = undefined;
    run.activeStepLabel = starting ? "已授权，准备操作" : "执行已批准的步骤";
    run.state = "running";
    run.updatedAt = new Date().toISOString();
    this.onChange?.();

    if (run.autonomous) {
      if (!starting) {
        const step = run.steps[run.currentStepIndex];
        await this.performSingleVerifiedStep(run,step,"irreversible_commit");
      }
    } else await this.advanceRun(run, !starting, false);
    return run;
  }

  stopRun(runId: string, reason = "用户触发急停"): CuaRunSnapshot {
    const run = this.runs.get(runId);
    if (!run) throw new Error("RUN_NOT_FOUND");
    if (run.endedAt) return run;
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
      this.terminal(run);
      run.updatedAt = nowIso;
    }
    this.onChange?.();
    return run;
  }

  emergencyStopAll(reason = "全局一键急停"): number {
    this.stopEpoch++;
    let count = this.starting;
    this.starting = 0;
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
        this.terminal(run);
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
      const live = await this.executor.listWindows();
      if (run.grant.revoked || run.endedAt) return false;
      const win = live.windows.find(w=>w.hwnd.toLowerCase()===run.grant.hwnd.toLowerCase() && w.pid===run.grant.pid);
      if (live.desktopLocked || !win || !this.acceptsTitle(run,win.title,risk==="irreversible_commit") ||
          !validateCuaGrant(run.grant, {...win,stepRisk:risk}).ok) {
        this.markFailed(run,step,risk,live.desktopLocked?"DESKTOP_LOCKED":"WINDOW_CHANGED","窗口身份、标题或授权已变更，已停止");
        return false;
      }
      this.targets.get(run)!.bounds=win.bounds;
      const previous = run.steps.slice(0, run.currentStepIndex);
      if (risk === "irreversible_commit" && previous.some(s => s.kind === "type_text")) {
        this.markFailed(run, step, risk, "DRAFT_UNVERIFIED", "追加输入后的完整草稿无法复核，请手动确认提交");
        return false;
      }
      if (this.hudTimeoutMs !== undefined && !await this.waitForPaint(run)) return false;
      if (run.grant.revoked || run.endedAt) return false;
      const writes = previous.filter(s => s.kind==="set_value" &&
        !(run.templateId==="wechat-file-transfer" && s.targetName==="搜索"));
      const preconditions = writes.filter((s,i) => !writes.slice(i+1).some(t =>
        t.targetName===s.targetName && t.targetRuntimeId===s.targetRuntimeId && t.targetAutomationId===s.targetAutomationId))
        .map(s => ({name:s.targetName || "",runtimeId:s.targetRuntimeId || "",aid:s.targetAutomationId || "",value:s.value || ""}));
      const effectiveStep: CuaActionStep =
        step.allowForegroundInput === undefined && this.foregroundAllowed.has(run)
          ? { ...step, allowForegroundInput: true }
          : step;
      res = await this.executor.performAction(run.grant.hwnd, run.grant.pid, effectiveStep, {
        expectedTitle:win.title, ...(risk==="irreversible_commit" ? {preconditions} : {}),
      });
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

    if (res.ok && (res.verified === false || (step.expectedValue !== undefined && res.verified !== true) ||
        (risk !== "observe" && res.changed !== true))) {
      this.markFailed(run,step,risk,"NOT_VERIFIED","未核实操作结果，已停止",startedAt);
      return false;
    }
    if (!res.ok || res.windowIdentityValid !== true) {
      const code = res.code || (res.windowIdentityValid === false ? "WINDOW_CHANGED" : "ACTION_FAILED");
      const errText = res.error || (code === "WINDOW_CHANGED" ? "目标窗口身份或桌面状态已变化，已中止操控" : "动作未生效");
      this.markFailed(run, step, risk, code, errText, startedAt);
      return false;
    }

    if(res.verified===true&&(step.kind==="set_value"||step.kind==="type_text"||step.kind==="click_and_type"))this.edited.add(run);
    if(step.kind==="attach_file")this.attachedFile.add(run);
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
        this.nextApproval(run);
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

    if (run.grant.revoked) return;
    const doneIso = new Date().toISOString();
    run.state = "completed";
    run.activeStepLabel = "已完成桌面操作";
    run.pendingCommitStep = undefined;
    run.endedAt = doneIso;
    this.terminal(run);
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
    this.terminal(run);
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
    const pending = run.receipts.findIndex(r=>r.stepId===step.stepId && r.status==="waiting_commit_approval");
    if (pending >= 0) run.receipts.splice(pending,1);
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
    this.terminal(run);
    run.updatedAt = nowIso;
    this.onChange?.();
  }
}
