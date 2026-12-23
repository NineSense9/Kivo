import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import {prepareArtifact} from "./artifact.js";
import type {ArtifactProof} from "./types.js";
import type { AgentSessionSnapshot, DispatchTaskRequest, SessionDetail, AgentState, TimelineStep } from "./types.js";

export interface ManagedRun {
  sessionId: string;
  requestId?: string;
  approvedAt?: string;
  recoveredAt?: string;
  runId: string;
  threadId?: string;
  title: string;
  workspacePath: string;
  model?: string;
  state: AgentState;
  startedAt: string;
  updatedAt: string;
  endedAt?: string;
  summary: string;
  child?: ChildProcess;
  stopRequested?: boolean;
  exitCode?: number | null;
  signal?: string | null;
  wrapper: boolean;
  steps?: TimelineStep[];
  usage?: {outputTokens:number; inputTokens:number; cacheReadTokens?:number};
  stepCount?: number;
  toolCalls?: number;
  failedTools?: number;
  lastToolFailed?: boolean;
  artifact?: ArtifactProof;
  pendingTools?: Set<string>;
  failedPatch?: boolean;
  changedFiles?: string[];
  failedTurn?: boolean;
  completedTurn?: boolean;
  // Candidate message time is published only when the provider ends the turn.
  replyAt?: string;
  threadReadyAt?: string;
  responseStartedAt?: string;
  firstOutputAt?: string;
  verifiedAt?:string;
  toolSpans?: (import("./types.js").ToolSpan & {id:string})[];
  firstMessageAt?: string;
  firstToolAt?: string;
  turnEndedAt?: string;
  processExitedAt?: string;
  failure?: import("./types.js").ExecutionProof["failure"];
  codexSandbox?: DispatchTaskRequest["codexSandbox"];
}

function currentStep(run: ManagedRun) {
  if (!run.child) return run.summary;
  if (run.processExitedAt) return "CLI 进程已退出，正在等待输出流关闭";
  if (run.stopRequested) return "已请求停止，等待 CLI 退出";
  if (!run.turnEndedAt) return run.summary;
  if (run.failedTurn) return "Agent 报告本轮失败，等待 CLI 退出";
  if (run.pendingTools?.size) return "工具结束记录不完整，等待 CLI 退出";
  return run.replyAt ? "Agent 已回复，等待 CLI 退出" : "已收到本轮结束信号，等待 CLI 退出";
}

// Keep user text out of shell evaluation. Windows shims get a conservative
// argument subset. Prefer stdin for prompts and a native executable for control.
export function cliCommand(bin: string, args: string[]) {
  if (process.platform !== "win32" || !/\.(cmd|bat)$/i.test(bin)) return { bin, args, wrapper: false };
  if ([bin, ...args].some((x) => /["%!\r\n\0^&|<>]/.test(x)))
    throw Error("此批处理入口无法安全传递该参数，请使用原生 CLI。");
  const line = [bin, ...args].map((x) => '"' + x + '"').join(" ");
  return {
    bin: process.env.ComSpec || "cmd.exe",
    args: ["/d", "/s", "/v:off", "/c", '"' + line + '"'],
    wrapper: true,
  };
}

export class ManagedRuns {
  private runs = new Map<string, ManagedRun>();
  constructor(
    private type: string,
    private historyLimit = 32,
  ) {}
  get(id: string) {
    return this.runs.get(id);
  }
  has(id: string) {
    return this.runs.has(id) || [...this.runs.values()].some((r) => r.threadId === id);
  }
  get active() {
    return [...this.runs.values()].some((r) => !!r.child);
  }
  private prune() {
    const finished = [...this.runs.values()]
      .filter((x) => x.endedAt)
      .sort((a, b) => a.endedAt!.localeCompare(b.endedAt!));
    for (const r of finished.slice(0, Math.max(0, finished.length - this.historyLimit)))
      this.runs.delete(r.sessionId);
  }
  async launch(
    req: DispatchTaskRequest,
    id: string,
    bin: string,
    args: string[],
    cwd: string,
    opts: {
      stdin?: boolean;
      threadId?: string;
      initial?: string;
      onLine?: (r: ManagedRun, line: string) => void;
      hideOutput?: boolean;
      structured?: boolean;
      onProgress?: (session:AgentSessionSnapshot)=>void;
      onSettled?: (session:AgentSessionSnapshot)=>void;
      env?: NodeJS.ProcessEnv;
    } = {},
  ) {
    if (this.get(id)?.child || [...this.runs.values()].some((r) => r.child && r.threadId === id))
      throw Error("此会话仍在执行，请等待上一轮结束。");
    const cmd = cliCommand(bin, args);
    const check = prepareArtifact(req,cwd);
    const child = spawn(cmd.bin, cmd.args, {
      cwd,
      env: opts.env,
      stdio: [opts.stdin ? "pipe" : "ignore", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: cmd.wrapper,
    });
    const now = () => new Date().toISOString(),
      time = now();
    const r: ManagedRun = {
      sessionId: id,
      requestId: req.requestId,
      approvedAt: req.approvedAt,
      codexSandbox: req.codexSandbox,
      runId: randomUUID(),
      threadId: opts.threadId,
      title: req.title?.trim() || (req.artifact ? "交付 " + req.artifact.output.split(/[\\/]/).at(-1) : this.type + " 任务"),
      workspacePath: cwd,
      model: req.model,
      state: "running",
      startedAt: time,
      updatedAt: time,
      summary: opts.initial || "等待 Agent 输出",
      child,
      wrapper: cmd.wrapper,
    };
    const prior = this.get(id);
    this.runs.set(id, r);
    let tail = "",
      started = false;
    // Push significant transitions without sending one snapshot per stream chunk.
    const notify = (handler: typeof opts.onProgress) => {
      if (!handler || this.get(id) !== r) return;
      const snapshot = this.snapshots(req.nodeId ?? "").find(s => s.sessionId === id);
      if (snapshot) try { handler(snapshot); } catch { /* polling remains the fallback */ }
    };
    const line = (s: string) => {
      if (!s.trim() || opts.hideOutput) return;
      const ready=r.threadReadyAt,turn=r.responseStartedAt,first=r.firstMessageAt,count=r.stepCount,terminal = r.turnEndedAt, failures = r.failedTools, last = r.steps?.at(-1)?.status;
      if (opts.onLine) opts.onLine(r, s);
      else r.summary = s.trim().slice(-240);
      r.updatedAt = now();
      if ((this.type==="codex"&&(ready!==r.threadReadyAt||turn!==r.responseStartedAt||first!==r.firstMessageAt||count!==r.stepCount||last!==r.steps?.at(-1)?.status)) || r.turnEndedAt !== terminal || failures !== r.failedTools ||
          (last === "error" && r.steps?.at(-1)?.status !== last)) notify(opts.onProgress);
    };
    child.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
      if(chunk) r.firstOutputAt ??= now();
      const lines = (tail + chunk).split(/\r?\n/);
      tail = lines.pop()!.slice(-65536);
      for (const l of lines) line(l);
    });
    child.stderr!.setEncoding("utf8").on("data", (chunk: string) => {
      if (!opts.structured && !opts.hideOutput && chunk.trim()) {
        r.summary = chunk.trim().slice(-240);
        r.updatedAt = now();
      }
    });
    child.stdin?.on("error", () => {
      r.summary = "CLI 提前关闭了输入流";
    });
    // A descendant can keep inherited pipes open after exit. Only close finalizes the receipt.
    child.once("exit", () => {
      r.processExitedAt = r.updatedAt = now();
      if(this.type==="codex")notify(opts.onProgress);
    });
    child.once("close", (code, signal) => {
      if (!started) return;
      line(tail);
      r.exitCode = code;
      r.signal = signal;
      r.endedAt = r.updatedAt = now();
      r.child = undefined;
      const allToolsFailed = !!r.toolCalls && r.failedTools === r.toolCalls;
      if (!r.stopRequested) r.failure = r.failedTurn ? "turn" : code !== 0 ? "exit" :
        allToolsFailed || r.failedPatch ? "tools" :
        opts.structured && (!r.completedTurn || r.pendingTools?.size) ? "incomplete" : undefined;
      r.state = r.stopRequested ? "paused" : r.failure ? "error" : "done";
      if (check && r.state === "done") {
        r.artifact = check();
        r.verifiedAt = r.updatedAt = now();
      }
      if (r.stopRequested) r.summary = "停止请求后，CLI 进程已退出";
      else if (r.failedTurn) r.summary = "Agent 报告本轮执行失败";
      else if (code !== 0 && opts.structured) r.summary = "CLI 异常退出，请检查本机 Agent 日志";
      else if (allToolsFailed) r.summary = "工具调用全部失败，请在执行时间线中核对原因和产物";
      else if (r.failedPatch) r.summary = "有文件修改失败，请检查目标文件及后续操作";
      else if (r.failure==="incomplete") r.summary = "执行记录不完整，请检查本轮及工具的结束事件";
      else if (r.lastToolFailed)
        r.summary = "进程已退出，最后一个工具步骤未成功，请核对结果";
      else if (!r.summary || r.summary === opts.initial || r.summary === "等待 Agent 输出")
        r.summary = code === 0 ? "CLI 正常退出" : "CLI 异常退出";
      notify(opts.onSettled);
      this.prune();
    });
    await new Promise<void>((resolve, reject) => {
      child.on("error", (err) => {
        if (!started) {
          if (prior) this.runs.set(id, prior);
          else this.runs.delete(id);
          reject(err);
        } else {
          r.summary = err.message.slice(0, 240);
          r.updatedAt = now();
        }
      });
      child.once("spawn", () => {
        started = true;
        if (opts.stdin) child.stdin!.end(req.prompt, "utf8");
        resolve();
      });
    });
    return r;
  }
  async stop(id: string, expected?: string) {
    const r = this.get(id),
      child = r?.child;
    if (
      !r ||
      !child ||
      r.wrapper ||
      r.stopRequested ||
      child.exitCode !== null ||
      child.signalCode !== null ||
      (expected !== undefined && expected !== r.runId)
    )
      throw Error("No managed process accepted the stop request");
    await new Promise<void>((resolve, reject) => {
      const close = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        child.off("close", close);
        reject(Error("未确认 CLI 退出"));
      }, 4000);
      child.once("close", close);
      try {
        if (!child.kill("SIGTERM")) throw Error("CLI 未接受停止请求");
        r.stopRequested = true;
        r.updatedAt = new Date().toISOString();
      } catch (e) {
        clearTimeout(timer);
        child.off("close", close);
        reject(e);
      }
    });
  }
  snapshots(nodeId: string): AgentSessionSnapshot[] {
    return [...this.runs.values()]
      .filter((r) => r.child?.pid || r.endedAt)
      .map((r) => ({
        nodeId,
        adapterType: this.type,
        sessionId: r.sessionId,
        title: r.title,
        workspacePath: r.workspacePath,
        state: r.state,
        model: r.model,
        currentStep: currentStep(r),
        summary: r.summary,
        pid: r.child?.pid,
        outputTokens: r.usage?.outputTokens,
        usage: r.usage && r.endedAt ? [{
          at: Date.parse(r.endedAt), model:r.model, output:r.usage.outputTokens, cache:r.usage.cacheReadTokens,
          input: this.type==="codex" ? (r.usage.cacheReadTokens!==undefined &&
            r.usage.inputTokens>=r.usage.cacheReadTokens ? r.usage.inputTokens-r.usage.cacheReadTokens : undefined)
            : r.usage.inputTokens,
        }] : undefined,
        startedAt: r.startedAt,
        updatedAt: r.updatedAt,
        metadata: {
          managedByKivo: true,
          usageThread: r.threadId,
          ...(this.type === "codex" ? {
            progressVersion: 1,
            firstOutputAt:r.firstOutputAt,
            toolSpans:r.toolSpans?.map(({id,...span})=>span),
            verifiedAt:r.verifiedAt,
            approvedAt:r.approvedAt,
            recoveredAt:r.recoveredAt,
            threadReadyAt: r.threadReadyAt,
            responseStartedAt: r.responseStartedAt,
            firstMessageAt: r.firstMessageAt,
            firstToolAt: r.firstToolAt,
          } : {}),
          codexSandbox:r.codexSandbox,
          toolCalls:r.toolCalls,
          failedTools:r.failedTools,
          failure:r.failure,
          artifact:r.artifact,
          changedFiles:r.changedFiles,
          requestId: r.requestId,
          runId: r.runId,
          exitCode: r.exitCode,
          signal: r.signal,
          turnEndedAt: r.turnEndedAt,
          processExitedAt:r.processExitedAt,
          replyAt: r.turnEndedAt && !r.failedTurn ? r.replyAt : undefined,
          endedAt: r.endedAt,
          wrapper: r.wrapper,
          stopRequested: r.stopRequested,
          canStop: !!r.child && !r.processExitedAt && !r.wrapper && !r.stopRequested,
        },
      }));
  }
  detail(nodeId: string, id: string): SessionDetail | null {
    const r = this.get(id);
    if (!r) return null;
    return {
      nodeId,
      sessionId: id,
      adapterType: this.type,
      title: r.title,
      state: r.state,
      workspacePath: r.workspacePath,
      currentStep: currentStep(r),
      plan: [],
      steps: r.steps?.length ? r.steps.map(step => r.endedAt && step.status==="running"
        ? {...step,status:"error",detail:"进程已退出，未收到此步骤的结束事件"} : step) : [
        {
          id: "launch",
          kind: "tool",
          title: this.type + " CLI",
          detail: r.summary,
          status: r.child ? "running" : r.state === "done" ? "done" : "error",
          startedAt: r.startedAt,
        },
      ],
      metrics: {
        usageReported: !!r.usage,
        stepsReported: !!r.steps?.length,
        outputTokens: r.usage?.outputTokens ?? 0,
        inputTokens: r.usage?.inputTokens ?? 0,
        cacheReadTokens: r.usage?.cacheReadTokens,
        model: r.model,
        tokPerSecHistory: [],
        stepCount: r.stepCount ?? 1,
        toolCalls: r.toolCalls ?? 0,
        durationSec: Math.round(
          (Date.parse(r.endedAt || new Date().toISOString()) - Date.parse(r.startedAt)) / 1000,
        ),
      },
      updatedAt: r.updatedAt,
      source: "kivo-managed",
    };
  }
}
