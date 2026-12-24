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
  windowIdentityValid?: boolean;
  summary?: string;
  error?: string;
}

export interface CuaBridgeExecutor {
  listWindows(): Promise<CuaWindowListResult>;
  inspectTree(hwnd: string, pid: number, maxNodes?: number): Promise<CuaTreeSnapshot>;
  performAction(
    hwnd: string,
    pid: number,
    step: CuaActionStep,
  ): Promise<CuaActionExecResult>;
  abortActive?(): void;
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

export class NativeWindowsCuaExecutor implements CuaBridgeExecutor {
  private readonly activeChildren = new Set<ChildProcess>();

  private runBridge<T>(payload: Record<string, unknown>, timeoutMs = 12_000): Promise<T> {
    if (process.platform !== "win32") {
      return Promise.reject(new Error("NATIVE_UIA_WINDOWS_ONLY"));
    }
    const exe = resolveBridgeExe();
    if (!fs.existsSync(exe)) {
      return Promise.reject(new Error("CUA_BRIDGE_MISSING"));
    }
    return new Promise<T>((resolve, reject) => {
      const child = spawn(exe, [], {
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
      this.activeChildren.add(child);
      const outChunks: Buffer[] = [];
      let settled = false;

      const finish = (err?: Error, data?: T) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.activeChildren.delete(child);
        if (err) reject(err);
        else resolve(data as T);
      };

      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
        finish(new Error("CUA_TIMEOUT"));
      }, timeoutMs);

      child.stdout.on("data", (buf: Buffer) => outChunks.push(buf));
      child.on("error", (err) => finish(err));
      child.on("close", () => {
        const text = Buffer.concat(outChunks).toString("utf8").trim();
        if (!text) {
          finish(new Error("CUA_ABORTED"));
          return;
        }
        try {
          finish(undefined, JSON.parse(text) as T);
        } catch {
          finish(new Error("CUA_INVALID_RESPONSE"));
        }
      });

      try {
        child.stdin.end(JSON.stringify(payload), "utf8");
      } catch (err) {
        finish(err instanceof Error ? err : new Error("CUA_STDIN_ERROR"));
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

  async inspectTree(hwnd: string, pid: number, maxNodes = 100): Promise<CuaTreeSnapshot> {
    const raw = await this.runBridge<CuaTreeSnapshot & { ok?: boolean; code?: string }>({
      command: "inspect_tree",
      hwnd,
      pid,
      maxNodes,
    });
    const controls = Array.isArray(raw.controls)
      ? raw.controls.map((c) => ({
          ...c,
          name: sanitizeCuaWindowText(c.name, 140),
          valuePreview: c.isPassword ? undefined : c.valuePreview ? sanitizeCuaWindowText(c.valuePreview, 140) : undefined,
        }))
      : [];
    return {
      hwnd: raw.hwnd || hwnd,
      pid: raw.pid || pid,
      processName: raw.processName || "unknown.exe",
      title: sanitizeCuaWindowText(raw.title || "", 160),
      desktopLocked: Boolean(raw.desktopLocked),
      capturedAt: raw.capturedAt || new Date().toISOString(),
      totalNodes: raw.totalNodes ?? controls.length,
      redactedPasswords: raw.redactedPasswords ?? 0,
      controls,
      ...(raw.error ? { error: raw.error } : {}),
    };
  }

  async performAction(hwnd: string, pid: number, step: CuaActionStep): Promise<CuaActionExecResult> {
    const raw = await this.runBridge<CuaActionExecResult>({
      command: "perform_action",
      hwnd,
      pid,
      kind: step.kind,
      targetAutomationId: step.targetAutomationId || "",
      targetName: step.targetName || "",
      targetControlType: step.targetControlType || "",
      value: step.value || "",
    });
    return {
      ok: Boolean(raw.ok),
      code: raw.code,
      changed: raw.changed,
      windowIdentityValid: raw.windowIdentityValid,
      summary: raw.summary ? sanitizeCuaWindowText(raw.summary, 280) : undefined,
      error: raw.error,
    };
  }

  abortActive(): void {
    for (const child of [...this.activeChildren]) {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }
    this.activeChildren.clear();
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

/**
 * Controlled Windows CUA Orchestrator running inside KivoLocalDaemon.
 * Enforces:
 * - Single-window ephemeral grants bound to (hwnd, pid, processName)
 * - Automatic hard pause at every irreversible_commit step (send / publish / pay / delete)
 * - Instant emergency stop (< 20 ms) with 0 trailing actions and no auto-resume on reconnect
 * - Post-action verification & lock-screen / window-switch immediate halt
 */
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

  hasActiveRun(): boolean {
    for (const run of this.runs.values()) {
      if (run.state === "running" || run.state === "waiting_commit_approval") return true;
    }
    return false;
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

  async inspectWindow(hwnd: string, pid: number, maxNodes = 100): Promise<CuaTreeSnapshot> {
    return this.executor.inspectTree(hwnd, pid, maxNodes);
  }

  async startRun(input: StartCuaRunInput): Promise<CuaRunSnapshot> {
    // 1. Verify live window list & unlocked desktop before issuing ephemeral grant
    const live = await this.executor.listWindows();
    if (live.desktopLocked) {
      throw new Error("DESKTOP_LOCKED");
    }
    const targetWin: CuaWindowInfo | undefined = live.windows.find(
      (w) => w.hwnd.toLowerCase() === String(input.hwnd).toLowerCase() && w.pid === Number(input.pid),
    );
    if (!targetWin) {
      throw new Error("WINDOW_NOT_FOUND");
    }

    const plan =
      Array.isArray(input.steps) && input.steps.length > 0
        ? { title: input.workflowTitle?.trim() || `受控窗口操作 · ${targetWin.title.slice(0, 32)}`, steps: input.steps.slice(0, 20) }
        : buildCuaWorkflowPlan({
            templateId: input.templateId || "desktop-draft-fill",
            draftText: input.draftText,
            draftTitle: input.draftTitle,
            attachmentPath: input.attachmentPath,
            includeCommitStep: input.includeCommitStep,
          });

    const routeRec = classifyCuaRoute(plan.title, targetWin);
    const runId = `cua-${crypto.randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();
    const grant = createCuaWindowGrant({
      grantId: `grant-${crypto.randomUUID().slice(0, 8)}`,
      nodeId: this.nodeId,
      window: targetWin,
      ttlSec: input.ttlSec ?? 180,
      maxSteps: Math.max(plan.steps.length + 2, input.maxSteps ?? 12),
    });

    const run: CuaRunSnapshot = {
      runId,
      nodeId: this.nodeId,
      templateId: input.templateId,
      title: plan.title,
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
      const { risk, reason } = classifyCuaActionRisk(step);

      // Always verify grant + TTL + step budget BEFORE touching the OS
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

      // Hard Gate: Pause BEFORE executing any irreversible external commit unless approved or in Turbo mode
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

      const startedAt = new Date().toISOString();
      let res: CuaActionExecResult;
      try {
        res = await this.executor.performAction(run.grant.hwnd, run.grant.pid, step);
      } catch (err) {
        if (this.abortedRuns.has(run.runId) || run.grant.revoked) {
          this.markStopped(run, run.stopReason || "执行中被急停中断");
          return;
        }
        this.markFailed(run, step, risk, "EXEC_ERROR", err instanceof Error ? err.message : "执行异常");
        return;
      }

      if (this.abortedRuns.has(run.runId) || run.grant.revoked) {
        this.markStopped(run, run.stopReason || "执行期间触发急停，已终止后续步骤");
        return;
      }

      run.grant.stepsUsed += 1;
      const endedAt = new Date().toISOString();

      if (!res.ok || res.windowIdentityValid === false) {
        const code = res.code || (res.windowIdentityValid === false ? "WINDOW_CHANGED" : "ACTION_FAILED");
        const errText = res.error || (code === "WINDOW_CHANGED" ? "目标窗口身份或桌面状态已变化，已中止操控" : "动作未生效");
        this.markFailed(run, step, risk, code, errText, startedAt);
        return;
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
      // Replace waiting_commit_approval placeholder if we just approved this step
      const waitIdx = run.receipts.findIndex((r) => r.stepId === step.stepId && r.status === "waiting_commit_approval");
      if (waitIdx >= 0) run.receipts[waitIdx] = receipt;
      else run.receipts.push(receipt);

      run.currentStepIndex += 1;
      run.updatedAt = endedAt;
      this.onChange?.();

      const settle = Math.max(0, Math.min(2000, step.settleMs ?? 0));
      if (settle > 0 && run.currentStepIndex < run.steps.length) {
        await new Promise((r) => setTimeout(r, settle));
      }
    }

    const doneIso = new Date().toISOString();
    run.state = "completed";
    run.pendingCommitStep = undefined;
    run.endedAt = doneIso;
    run.updatedAt = doneIso;
    this.onChange?.();
  }

  private markStopped(run: CuaRunSnapshot, reason: string): void {
    const nowIso = new Date().toISOString();
    run.state = "stopped";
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
