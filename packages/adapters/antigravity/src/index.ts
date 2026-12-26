import {antigravityUsageReader} from "./history.js";
import { cliCommand, dispatchCwd, prepareArtifact, type ArtifactProof } from "@kivo/protocol";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  planProgress,
  type AgentAdapter,
  type AgentDiscoveryResult,
  type AgentModelOption,
  type AgentSessionSnapshot,
  type AgentState,
  type AgentQuota,
  type DispatchTaskRequest,
  type SessionDetail,
  type TimelineStep,
} from "@kivo/protocol";
import { parseAntigravityTranscript, type ParsedTranscript } from "./transcript.js";

const execFileAsync = promisify(execFile);
const BRAIN_SESSION_UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export { parseAntigravityTranscript, toolLabel, extractUserText } from "./transcript.js";
export { antigravityUsageReader, parseDbStepMetadataUsage } from "./history.js";

export interface AntigravityAdapterOptions {
  appDataDir?: string;
  cliStorePath?: string;
  lsAddress?: string;
  csrfToken?: string;
  projectId?: string;
  maxSessions?: number;
}

interface AgyConversationWire {
  id?: string;
  conversationId?: string;
  title?: string;
  state?: {
    summary?: string;
    runState?: string;
    status?: string;
    updateTime?: string;
  };
  updatedAt?: string;
  createdAt?: string;
}

interface QuickCacheEntry {
  mtimeMs: number;
  size: number;
  running: boolean;
  parsed: ParsedTranscript;
}

interface ManagedAgyCliSession {
  deliverySessionId?: string;
  turnStartedAt?: string;
  artifact?: ArtifactProof;
  endedAt?: string;
  exitCode?: number|null;
  turnOutputTokens?: number;
  turnTools?: number;
  requestId?: string;
  sessionId: string;
  title: string;
  workspacePath: string;
  model?: string;
  state: AgentState;
  currentStep?: string;
  currentTool?: string;
  startedAt: string;
  updatedAt: string;
  numTurns: number;
  outputTokens: number;
  inputTokens: number;
  cacheReadTokens: number;
  usage?: import("@kivo/protocol").UsageEvent[];
  lastTokPerSec?: number;
  tokPerSecHistory: number[];
  steps: TimelineStep[];
  toolCalls: number;
}

interface AgyStreamUsage {
  input_tokens?: number;
  output_tokens?: number;
  thinking_tokens?: number;
  cache_read_tokens?: number;
  total_tokens?: number;
}

interface AgyStreamEvent {
  event?: string;
  conversation_id?: string;
  init?: { model?: string; cwd?: string };
  step_update?: {
    conversation_id?: string;
    step_index?: number;
    state?: string;
    step_type?: string;
    text_delta?: string;
    text?: string;
    tool_name?: string;
    tool?: string;
    title?: string;
    summary?: string;
    duration_seconds?: number;
    usage?: AgyStreamUsage;
  };
  result?: {
    conversation_id?: string;
    status?: string;
    response?: string;
    error?: string;
    duration_seconds?: number;
    num_turns?: number;
    usage?: AgyStreamUsage;
  };
}

async function readTail(file: string, maxBytes: number): Promise<string> {
  const fh = await fsp.open(file, "r");
  try {
    const st = await fh.stat();
    const start = Math.max(0, st.size - maxBytes);
    const len = st.size - start;
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, start);
    let text = buf.toString("utf8");
    if (start > 0) {
      const nl = text.indexOf("\n");
      text = nl >= 0 ? text.slice(nl + 1) : "";
    }
    return text;
  } finally {
    await fh.close();
  }
}

export class AntigravityAdapter implements AgentAdapter {
  readonly type = "antigravity" as const;
  readonly displayName = "Antigravity";
  private readonly appDataDir: string;
  private readonly maxSessions: number;
  private readonly opts: AntigravityAdapterOptions;
  private readonly quickCache = new Map<string, QuickCacheEntry>();
  private readonly lastKnown = new Map<string, AgentSessionSnapshot>();
  private readonly spawnedCli = new Map<string, ChildProcess>();
  hasActiveWork() { return this.spawnedCli.size > 0; }
  private readonly cliSessions = new Map<string, ManagedAgyCliSession>();
  private readonly cliStorePath: string;
  private modelsCache?: { at: number; models: AgentModelOption[] };
  private modelsRefreshing = false;

  constructor(options: AntigravityAdapterOptions = {}) {
    this.opts = options;
    this.appDataDir =
      options.appDataDir ??
      process.env.ANTIGRAVITY_APP_DATA_DIR ??
      path.join(os.homedir(), ".gemini", "antigravity");
    this.maxSessions = options.maxSessions ?? 15;
    this.cliStorePath =
      options.cliStorePath ??
      (options.appDataDir
        ? path.join(options.appDataDir, "agy-cli-sessions.json")
        : path.join(os.homedir(), ".kivo", "agy-cli-sessions.json"));
    this.loadCliSessions();
  }

  private loadCliSessions(): void {
    try {
      if (!fs.existsSync(this.cliStorePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.cliStorePath, "utf8")) as {
        sessions?: ManagedAgyCliSession[];
      };
      for (const s of raw.sessions ?? []) {
        if (!s?.sessionId) continue;
        if (s.state === "running" || s.state === "thinking" || (s.turnStartedAt && !s.endedAt)) s.state = "idle";
        this.cliSessions.set(s.sessionId, s);
      }
    } catch {
      /* ignore malformed cache */
    }
  }

  private persistCliSessions(): void {
    try {
      const list = [...this.cliSessions.values()]
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
        .slice(0, 30);
      fs.mkdirSync(path.dirname(this.cliStorePath), { recursive: true });
      fs.writeFileSync(this.cliStorePath, JSON.stringify({ sessions: list }, null, 2), "utf8");
    } catch {
      /* non-fatal */
    }
  }

  private getLsConfig(): { address?: string; csrfToken?: string; projectId?: string } {
    return {
      address: this.opts.lsAddress ?? process.env.ANTIGRAVITY_LS_ADDRESS,
      csrfToken: this.opts.csrfToken ?? process.env.ANTIGRAVITY_CSRF_TOKEN,
      projectId: this.opts.projectId ?? process.env.ANTIGRAVITY_PROJECT_ID,
    };
  }

  private getCliPath(): string | undefined {
    const candidates: Array<string | undefined> = [
      process.env.KIVO_AGY_BIN,
      process.env.LOCALAPPDATA
        ? path.join(process.env.LOCALAPPDATA, "agy", "bin", "agy.exe")
        : undefined,
      path.join(os.homedir(), ".local", "bin", "agy"),
    ];
    for (const dir of (process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
      for (const name of process.platform === "win32" ? ["agy.exe", "agy.cmd"] : ["agy"]) {
        candidates.push(path.join(dir, name));
      }
    }
    return candidates.find((p): p is string => typeof p === "string" && p.length > 0 && fs.existsSync(p));
  }

  openUsageReader(){return antigravityUsageReader(this.appDataDir);}

  private transcriptPath(sessionId: string): string {
    return path.join(
      this.appDataDir,
      "brain",
      sessionId,
      ".system_generated",
      "logs",
      "transcript.jsonl"
    );
  }

  private kickModelsRefresh(cliPath?: string): AgentModelOption[] {
    if (!cliPath) return this.modelsCache?.models ?? [];
    const now = Date.now();
    if (!this.modelsRefreshing && (!this.modelsCache || now - this.modelsCache.at >= 5 * 60_000)) {
      this.modelsRefreshing = true;
      execFileAsync(cliPath, ["models"], { timeout: 15_000, windowsHide: true })
        .then(({ stdout }) => {
          const models: AgentModelOption[] = [];
          for (const rawLine of stdout.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line) continue;
            const m = line.match(/^([a-z0-9._-]+)\s+(.+)$/i);
            if (m) {
              const id = m[1].trim();
              const label = m[2].trim();
              if (id && !models.some((x) => x.id === id)) {
                models.push({ id, label: label || id });
              }
            }
          }
          if (models.length > 0) {
            this.modelsCache = { at: Date.now(), models };
          }
        })
        .catch(() => {
          /* retry on next refresh cycle */
        })
        .finally(() => {
          this.modelsRefreshing = false;
        });
    }
    return this.modelsCache?.models ?? [];
  }

  async discover(): Promise<AgentDiscoveryResult> {
    const brainDir = path.join(this.appDataDir, "brain");
    const hasDir = fs.existsSync(this.appDataDir);
    const hasBrain = fs.existsSync(brainDir);
    const cliPath = this.getCliPath();
    const { address, csrfToken } = this.getLsConfig();

    let lsReachable = false;
    if (address && csrfToken) {
      const res = await this.callConversationService("ListConversations", { pageSize: 1 });
      lsReachable = res !== null;
    }

    const installed = hasDir || Boolean(cliPath) || lsReachable;
    const cliRunning =
      this.spawnedCli.size > 0 ||
      [...this.cliSessions.values()].some((s) => s.state === "running" || s.state === "thinking");
    const running =
      cliRunning || lsReachable || (hasBrain && (await this.hasRecentBrainActivity(brainDir, 120_000)));
    const availableModels = installed ? this.kickModelsRefresh(cliPath) : [];

    return {
      type: this.type,
      displayName: this.displayName,
      installed,
      running,
      version: process.env.ANTIGRAVITY_LS_VERSION,
      installPath: cliPath,
      dataDir: hasDir ? this.appDataDir : undefined,
      availableModels: availableModels.length > 0 ? availableModels : undefined,
      capabilities: {
        l1Watch: installed,
        l2Dispatch: lsReachable || Boolean(cliPath),
        workspaceDispatch: Boolean(cliPath),
        artifactCheck: Boolean(cliPath),
        l2Approve: false,
        l2Abort: Boolean(cliPath),
        l2FocusWindow: false,
      },
      notes: cliPath
        ? "已检测到 agy CLI，支持 19 模型选择、实时流式时间线与原会话多轮追问（兼容桌面端监控）"
        : lsReachable
          ? "已连接桌面端 ConversationService（实时监控与新开会话可用；安装 agy CLI 可解锁原会话多轮追问）"
          : "正在读取桌面端本地会话（实时监控正常；安装官方 agy CLI 可解锁远程派活与多轮追问）",
    };
  }

  async listSessions(nodeId: string): Promise<AgentSessionSnapshot[]> {
    let sessions: AgentSessionSnapshot[] | null = null;
    const { address, csrfToken } = this.getLsConfig();
    if (address && csrfToken) {
      const apiResult = await this.callConversationService<{ conversations?: AgyConversationWire[] }>(
        "ListConversations",
        { pageSize: this.maxSessions, includeArchived: false }
      );
      if (apiResult?.conversations) {
        sessions = apiResult.conversations
          .map((conv) => this.mapConversation(nodeId, conv))
          .filter((s) => BRAIN_SESSION_UUID_RE.test(s.sessionId));
      }
    }
    if (!sessions) sessions = await this.scanBrainDir(nodeId);

    await this.enrichSessions(sessions);

    // Merge Kivo-managed agy CLI sessions (full multi-turn resumable via --conversation <id>)
    const merged = new Map<string, AgentSessionSnapshot>();
    for (const s of sessions) merged.set(s.sessionId, s);
    for (const cli of this.cliSessions.values()) {
      merged.set(cli.sessionId, {
        sessionId: cli.sessionId,
        nodeId,
        adapterType: this.type,
        title: cli.title,
        workspacePath: cli.workspacePath,
        state: cli.state,
        currentStep: cli.currentStep,
        currentTool: cli.currentTool,
        model: cli.model,
        outputTokens: cli.outputTokens || undefined,
        usage: cli.usage,
        tokPerSec: cli.state === "running" || cli.state === "thinking" ? cli.lastTokPerSec : undefined,
        startedAt: cli.startedAt,
        updatedAt: cli.updatedAt,
        metadata: {
          source: "agy-cli",
          requestId: cli.requestId,
          deliverySessionId:cli.deliverySessionId,
          turnStartedAt:cli.turnStartedAt,
          endedAt:cli.endedAt,
          exitCode:cli.exitCode,
          turnOutputTokens:cli.turnOutputTokens,
          toolCalls:cli.turnTools,
          artifact:cli.artifact,
          resumable: true,
          numTurns: cli.numTurns,
        },
      });
    }

    const final = [...merged.values()]
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, this.maxSessions + 10);
    for (const s of final) this.lastKnown.set(s.sessionId, s);
    return final;
  }

  private async loadParsed(sessionId: string, running: boolean, maxBytes: number): Promise<ParsedTranscript | null> {
    const file = this.transcriptPath(sessionId);
    let st: fs.Stats;
    try {
      st = await fsp.stat(file);
    } catch {
      return null;
    }
    const cached = this.quickCache.get(sessionId);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size && cached.running === running) {
      return cached.parsed;
    }
    try {
      const text = await readTail(file, maxBytes);
      const parsed = parseAntigravityTranscript(text, { running });
      this.quickCache.set(sessionId, { mtimeMs: st.mtimeMs, size: st.size, running, parsed });
      return parsed;
    } catch {
      return null;
    }
  }

  private async readHeadFirstUserTitle(sessionId: string): Promise<string | undefined> {
    const file = this.transcriptPath(sessionId);
    let fh: fsp.FileHandle | undefined;
    try {
      fh = await fsp.open(file, "r");
      const buf = Buffer.alloc(24 * 1024);
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      if (bytesRead <= 0) return undefined;
      const head = buf.subarray(0, bytesRead).toString("utf8");
      for (const line of head.split(/\r?\n/)) {
        if (!line.includes("USER_INPUT")) continue;
        try {
          const rec = JSON.parse(line) as { type?: string; content?: string };
          if (rec.type === "USER_INPUT") {
            const parsed = parseAntigravityTranscript(line, { running: false, maxSteps: 4 });
            const u = parsed.steps.find((st) => st.kind === "user" && st.detail)?.detail;
            if (u) return u.slice(0, 60);
          }
        } catch {
          /* partial line */
        }
      }
    } catch {
      /* ignore */
    } finally {
      await fh?.close().catch(() => {});
    }
    return undefined;
  }

  private async enrichSessions(sessions: AgentSessionSnapshot[]): Promise<void> {
    const sorted = [...sessions].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    const targets = new Set<AgentSessionSnapshot>(sorted.slice(0, this.maxSessions));
    for (const s of sessions) if (s.state === "running") targets.add(s);

    await Promise.all(
      [...targets].map(async (s) => {
        const parsed = await this.loadParsed(s.sessionId, s.state === "running", 768 * 1024);
        if (!parsed) return;
        s.usage = parsed.usage;
        s.currentStep = parsed.currentStep;
        s.currentTool = parsed.currentTool;
        s.model = parsed.metrics.model;
        s.progress = planProgress(parsed.plan);
        s.outputTokens = parsed.metrics.outputTokens;
        const activeSub = parsed.subagents.filter((sub) => sub.state === "running" || sub.state === "thinking").length;
        if (activeSub > 0) s.activeSubagents = activeSub;
        if (s.state === "running") s.tokPerSec = parsed.metrics.lastTokPerSec;
        if (s.title.startsWith("Antigravity ") || s.title.startsWith("Conversation ")) {
          const firstUser = parsed.steps.find((st) => st.kind === "user" && st.detail)?.detail;
          if (firstUser) {
            s.title = firstUser.slice(0, 60);
          } else {
            const headTitle = await this.readHeadFirstUserTitle(s.sessionId);
            if (headTitle) s.title = headTitle;
          }
        }
      })
    );
  }

  async getSessionDetail(nodeId: string, sessionId: string): Promise<SessionDetail | null> {
    const cli = this.cliSessions.get(sessionId);
    if (cli) {
      const avg = cli.tokPerSecHistory.length
        ? Math.round((cli.tokPerSecHistory.reduce((a, b) => a + b, 0) / cli.tokPerSecHistory.length) * 10) / 10
        : undefined;
      const peak = cli.tokPerSecHistory.length ? Math.max(...cli.tokPerSecHistory) : undefined;
      const durationSec = Math.max(
        1,
        Math.round((Date.parse(cli.updatedAt) - Date.parse(cli.startedAt)) / 1000)
      );
      return {
        sessionId: cli.sessionId,
        nodeId,
        adapterType: this.type,
        title: cli.title,
        state: cli.state,
        workspacePath: cli.workspacePath,
        currentStep: cli.currentStep,
        currentTool: cli.currentTool,
        plan: [],
        steps: cli.steps.slice(-200),
        metrics: {
          outputTokens: cli.outputTokens,
          inputTokens: cli.inputTokens,
          cacheReadTokens: cli.cacheReadTokens || undefined,
          lastTokPerSec: cli.lastTokPerSec,
          avgTokPerSec: avg,
          peakTokPerSec: peak,
          tokPerSecHistory: cli.tokPerSecHistory.slice(-24),
          stepCount: cli.steps.length,
          toolCalls: cli.toolCalls,
          durationSec,
          model: cli.model,
        },
        updatedAt: cli.updatedAt,
        source: "agy-cli",
      };
    }

    const known = this.lastKnown.get(sessionId);
    const running = known?.state === "running";
    const parsed = await this.loadParsed(sessionId, running, 3 * 1024 * 1024);
    if (!parsed) return null;

    const subagents = await Promise.all(
      parsed.subagents.map(async (sub) => {
        if (sub.state !== "running" || !/^[0-9a-f-]{16,}$/i.test(sub.id)) return sub;
        const child = await this.loadParsed(sub.id, true, 96 * 1024);
        if (!child) return sub;
        return {
          ...sub,
          task: child.currentStep ?? sub.task,
          currentTool: child.currentTool ?? sub.currentTool,
          updatedAt: child.lastActivityMs ? new Date(child.lastActivityMs).toISOString() : sub.updatedAt,
        };
      })
    );

    return {
      sessionId,
      nodeId,
      adapterType: this.type,
      title: known?.title ?? `Antigravity ${sessionId.slice(0, 8)}`,
      state: known?.state ?? "idle",
      workspacePath: known?.workspacePath,
      currentStep: parsed.currentStep,
      currentTool: parsed.currentTool,
      plan: parsed.plan,
      steps: parsed.steps,
      subagents,
      metrics: parsed.metrics,
      updatedAt: known?.updatedAt ?? new Date(parsed.lastActivityMs ?? Date.now()).toISOString(),
      source: "transcript",
    };
  }

  async getQuota(): Promise<AgentQuota | null> {
    const { address, csrfToken } = this.getLsConfig();
    if (!address || !csrfToken) {
      return { adapterType: this.type, items: [], updatedAt: new Date().toISOString(), source: "language-server", note: "需要在 Antigravity 环境中运行节点（提供 ANTIGRAVITY_LS_ADDRESS / CSRF）才能读取额度" };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(`http://${address}/exa.language_server_pb.LanguageServerService/GetUserStatus`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-codeium-csrf-token": csrfToken },
        body: "{}",
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        userStatus?: {
          email?: string;
          planStatus?: {
            planInfo?: { planName?: string; monthlyPromptCredits?: number; monthlyFlowCredits?: number };
            availablePromptCredits?: number;
            availableFlowCredits?: number;
          };
          cascadeModelConfigData?: {
            clientModelConfigs?: Array<{ label?: string; quotaInfo?: { remainingFraction?: number; resetTime?: string } }>;
          };
        };
      };
      const us = data.userStatus ?? {};
      const ps = us.planStatus ?? {};
      const items: AgentQuota["items"] = [];
      // Group variants of the same model family that share one quota bucket, e.g. "Gemini 4 Neon (High/Low)".
      const groups = new Map<string, { base: string; variants: string[]; fraction: number; reset?: string }>();
      for (const m of us.cascadeModelConfigData?.clientModelConfigs ?? []) {
        if (!m.label || !m.quotaInfo) continue;
        const fraction = typeof m.quotaInfo.remainingFraction === "number" ? m.quotaInfo.remainingFraction : 1;
        const base = m.label.replace(/\s*\(.*\)\s*$/, "").trim();
        const variant = m.label.match(/\(([^)]*)\)\s*$/)?.[1];
        const key = `${base}|${fraction.toFixed(4)}|${m.quotaInfo.resetTime ?? ""}`;
        const g = groups.get(key) ?? { base, variants: [], fraction, reset: m.quotaInfo.resetTime };
        if (variant && !g.variants.includes(variant)) g.variants.push(variant);
        groups.set(key, g);
      }
      for (const g of groups.values()) {
        items.push({
          label: g.variants.length ? `${g.base} (${g.variants.join(" / ")})` : g.base,
          remainingFraction: g.fraction,
          resetAt: g.reset,
        });
      }
      items.sort((a, b) => (a.remainingFraction ?? 1) - (b.remainingFraction ?? 1));
      const credits = (label: string, available?: number, monthly?: number) => {
        if (typeof available !== "number" || typeof monthly !== "number" || monthly <= 0) return;
        items.push({ label, remaining: available, total: monthly, remainingFraction: Math.min(1, available / monthly), unit: "credits" });
      };
      credits("Prompt Credits", ps.availablePromptCredits, ps.planInfo?.monthlyPromptCredits);
      credits("Flow Credits", ps.availableFlowCredits, ps.planInfo?.monthlyFlowCredits);
      return {
        adapterType: this.type,
        plan: ps.planInfo?.planName,
        account: us.email,
        items,
        updatedAt: new Date().toISOString(),
        source: "language-server",
      };
    } catch (err) {
      return { adapterType: this.type, items: [], updatedAt: new Date().toISOString(), source: "language-server", error: err instanceof Error ? err.message : String(err) };
    } finally {
      clearTimeout(timer);
    }
  }

  private runAgyStreamTurn(
    cliPath: string,
    req: DispatchTaskRequest,
    cwd: string,
    resumeId?: string
  ): Promise<{ sessionId: string; message: string }> {
    if (resumeId && this.spawnedCli.has(resumeId)) throw Error("此会话仍在执行。");
    const args: string[] = [];
    if (resumeId) args.push("--conversation", resumeId);
    if (req.model?.trim()) args.push("--model", req.model.trim());
    args.push("--output-format", "stream-json", "--print", req.prompt);
    const cmd = cliCommand(cliPath,args);
    const check = prepareArtifact(req,cwd);

    const nowIso = new Date().toISOString();
    let activeKey = resumeId || `agy-pending-${crypto.randomUUID().slice(0, 8)}`;
    const existing = resumeId ? this.cliSessions.get(resumeId) : undefined;
    const turnNo = (existing?.numTurns ?? 0) + 1;

    const session: ManagedAgyCliSession = existing
      ? {
          ...existing,
          model: req.model?.trim() || existing.model,
          state: "running",
          currentStep: "等待模型响应…",
          updatedAt: nowIso,
          numTurns: turnNo,
        }
      : {
          sessionId: activeKey,
          title: req.title?.trim() || req.prompt.slice(0, 48),
          workspacePath: cwd,
          model: req.model?.trim() || undefined,
          state: "running",
          currentStep: "正在启动 Antigravity 会话…",
          startedAt: nowIso,
          updatedAt: nowIso,
          numTurns: turnNo,
          outputTokens: 0,
          inputTokens: 0,
          cacheReadTokens: 0,
          tokPerSecHistory: [],
          steps: [],
          toolCalls: 0,
        };

    session.requestId = req.requestId;
    session.artifact = undefined;
    session.deliverySessionId = undefined;
    session.turnStartedAt = nowIso;
    session.endedAt = undefined;
    session.exitCode = undefined;
    session.turnOutputTokens = session.turnTools = undefined;
    const baseTokens = session.outputTokens, baseTools = session.toolCalls;
    session.steps.push({
      id: `t${turnNo}-u-${Date.now()}`,
      kind: "user",
      title: "用户指令",
      detail: req.prompt.slice(0, 1200),
      status: "done",
      startedAt: nowIso,
    });
    this.cliSessions.set(activeKey, session);

    const stepIndexMap = new Map<number, number>();
    let usageStart=Date.parse(nowIso);
    let turnPrevOut = session.outputTokens;
    let turnPrevIn = session.inputTokens;
    let turnPrevCache = session.cacheReadTokens;

    return new Promise((resolve, reject) => {
      const child = spawn(cmd.bin, cmd.args, {
        cwd,
        windowsVerbatimArguments: cmd.wrapper,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      this.spawnedCli.set(activeKey, child);

      let settled = false;
      let stdoutBuf = "";
      let stderrBuf = "";

      const finishResolve = (sid: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(initTimer);
        session.deliverySessionId = sid;
        resolve({
          sessionId: sid,
          message: resumeId
            ? `已向当前 Antigravity 原会话发送第 ${turnNo} 轮追问`
            : req.model?.trim()
              ? `已使用 ${req.model.trim()} 启动 Antigravity 会话（支持原会话多轮追问）`
              : `已启动 Antigravity 会话（支持原会话多轮追问）`,
        });
      };

      const initTimer = setTimeout(() => {
        finishResolve(session.sessionId);
      }, 6500);

      const rebindId = (realId?: string) => {
        if (!realId || realId === activeKey) return;
        this.cliSessions.delete(activeKey);
        if (this.spawnedCli.get(activeKey) === child) {
          this.spawnedCli.delete(activeKey);
          this.spawnedCli.set(realId, child);
        }
        activeKey = realId;
        session.sessionId = realId;
        this.cliSessions.set(realId, session);
      };

      const handleJsonLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line || !line.startsWith("{")) return;
        let ev: AgyStreamEvent;
        try {
          ev = JSON.parse(line) as AgyStreamEvent;
        } catch {
          return;
        }

        const tsIso = new Date().toISOString();
        session.updatedAt = tsIso;

        if (ev.event === "init") {
          rebindId(ev.conversation_id);
          if (ev.init?.model) session.model = ev.init.model;
          if (ev.init?.cwd) session.workspacePath = ev.init.cwd;
          session.currentStep = "已连接模型，思考中…";
          this.persistCliSessions();
          finishResolve(session.sessionId);
          return;
        }

        if (ev.event === "step_update" && ev.step_update) {
          const su = ev.step_update;
          rebindId(su.conversation_id);
          const idx = su.step_index ?? 0;
          const stType = (su.step_type ?? "").toLowerCase();
          const stState = (su.state ?? "").toUpperCase();
          if (stType === "user_input") return;

          let pos = stepIndexMap.get(idx);
          if (pos === undefined) {
            const isMsg = stType === "agent_response" || stType === "assistant_message";
            const isThink = stType.includes("think") || stType.includes("reason") || stType.includes("thought");
            const kind: TimelineStep["kind"] = isMsg ? "message" : isThink ? "thinking" : "tool";
            const toolName = su.tool_name || su.tool || (!isMsg && !isThink ? su.step_type : undefined);
            if (kind === "tool") session.toolCalls += 1;
            pos = session.steps.length;
            stepIndexMap.set(idx, pos);
            session.steps.push({
              id: `t${turnNo}-s${idx}`,
              kind,
              title: su.title || (isMsg ? "回复用户" : isThink ? "深度推理" : toolName || "工具调用"),
              tool: toolName,
              detail: "",
              status: stState === "DONE" ? "done" : stState === "ERROR" ? "error" : "running",
              startedAt: tsIso,
            });
          }

          const step = session.steps[pos];
          if (step) {
            if (su.text_delta) step.detail = `${step.detail ?? ""}${su.text_delta}`.slice(0, 4000);
            else if (su.text) step.detail = su.text.slice(0, 4000);
            else if (su.summary && !step.detail) step.detail = su.summary.slice(0, 1200);

            step.status = stState === "DONE" ? "done" : stState === "ERROR" ? "error" : "running";
            if (typeof su.duration_seconds === "number" && su.duration_seconds > 0) {
              step.durationMs = Math.round(su.duration_seconds * 1000);
            }
            if (su.usage) {
              const outTok = (su.usage.output_tokens ?? 0) + (su.usage.thinking_tokens ?? 0);
              step.outputTokens = outTok || undefined;
              session.outputTokens = turnPrevOut + outTok;
              session.inputTokens = turnPrevIn + (su.usage.input_tokens ?? 0);
              session.cacheReadTokens = turnPrevCache + (su.usage.cache_read_tokens ?? 0);
              if (su.duration_seconds && su.duration_seconds > 0.15 && outTok > 0) {
                const tps = Math.round((outTok / su.duration_seconds) * 10) / 10;
                step.tokPerSec = tps;
                session.lastTokPerSec = tps;
                session.tokPerSecHistory.push(tps);
                if (session.tokPerSecHistory.length > 30) session.tokPerSecHistory.shift();
              }
            }
            if (step.tool) session.currentTool = step.tool;
            const snippet = (step.detail ?? "").replace(/\s+/g, " ").trim();
            session.currentStep = snippet ? snippet.slice(0, 72) : step.title;
          }
          return;
        }

        if (ev.event === "result" && ev.result) {
          const r = ev.result;
          rebindId(r.conversation_id);
          const ok = (r.status ?? "").toUpperCase() === "SUCCESS";
          // A result message may precede the actual process exit.
          session.state = ok ? "running" : "error";
          if (typeof r.num_turns === "number" && r.num_turns > 0) session.numTurns = r.num_turns;
          if (r.usage) {
            const outTok = (r.usage.output_tokens ?? 0) + (r.usage.thinking_tokens ?? 0);
            session.outputTokens = turnPrevOut + outTok;
            session.inputTokens = turnPrevIn + (r.usage.input_tokens ?? 0);
            session.cacheReadTokens = turnPrevCache + (r.usage.cache_read_tokens ?? 0);
            if (Number.isSafeInteger(r.usage.output_tokens)) {
              const at=Date.now();
              session.usage = [...(session.usage ?? []),{at,turnStart:usageStart,model:session.model,
                input:r.usage.input_tokens,cache:r.usage.cache_read_tokens,output:outTok}].slice(-64);
              usageStart=at+1;
            }
            turnPrevOut = session.outputTokens;
            turnPrevIn = session.inputTokens;
            turnPrevCache = session.cacheReadTokens;
          }
          const respText = (r.response ?? "").trim();
          if (respText) {
            session.currentStep = respText.replace(/\s+/g, " ").slice(0, 72);
            const hasMsgForTurn = session.steps.some(
              (s) => s.id.startsWith(`t${turnNo}-`) && s.kind === "message" && (s.detail ?? "").trim().length > 0
            );
            if (!hasMsgForTurn) {
              session.steps.push({
                id: `t${turnNo}-res`,
                kind: ok ? "message" : "error",
                title: ok ? "回复用户" : "执行错误",
                detail: respText.slice(0, 4000),
                status: ok ? "done" : "error",
                startedAt: tsIso,
                durationMs: r.duration_seconds ? Math.round(r.duration_seconds * 1000) : undefined,
              });
            }
          } else if (!ok && r.error) {
            session.currentStep = r.error.slice(0, 80);
          }
          this.persistCliSessions();
          finishResolve(session.sessionId);
        }
      };

      child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
        stdoutBuf += chunk;
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() ?? "";
        for (const l of lines) handleJsonLine(l);
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        if (stderrBuf.length < 1500) stderrBuf += chunk.toString("utf8");
      });

      child.on("error", (err) => {
        if (this.spawnedCli.get(activeKey) === child) this.spawnedCli.delete(activeKey);
        session.state = "error";
        session.currentStep = err.message;
        if (!settled) {
          settled = true;
          clearTimeout(initTimer);
          this.cliSessions.delete(activeKey);
          reject(err);
        } else {
          this.persistCliSessions();
        }
      });

      child.on("close", (code) => {
        if (stdoutBuf.trim()) handleJsonLine(stdoutBuf);
        session.endedAt=new Date().toISOString();
        session.exitCode=code;
        session.turnTools=session.toolCalls-baseTools;
        if(session.outputTokens>baseTokens)session.turnOutputTokens=session.outputTokens-baseTokens;
        if (this.spawnedCli.get(activeKey) === child) this.spawnedCli.delete(activeKey);

        if (code !== 0) {
          const detail = stderrBuf.trim();
          const friendly = /conversation\s+["']?[^"'\s]+["']?\s+not\s+found/i.test(detail)
            ? "该会话由 Antigravity 桌面端创建，官方 agy CLI 无法直接向桌面端会话注入追问。请点「开新会话」创建一条 Kivo 会话，之后即可在该会话内无限多轮原会话追问。"
            : detail || `agy CLI 执行失败（退出码 ${code ?? -1}）`;

          if (!settled) {
            settled = true;
            clearTimeout(initTimer);
            if (!existing) this.cliSessions.delete(activeKey);
            else {
              session.state = "idle";
              session.steps.pop();
            }
            reject(new Error(friendly));
            return;
          }
          session.state = "error";
          session.currentStep = friendly.slice(0, 80);
        } else if (session.state === "running") {
          session.state = "done";
        }
        if (check && session.state === "done" && code === 0) session.artifact = check();
        session.updatedAt = new Date().toISOString();
        this.persistCliSessions();
        finishResolve(session.sessionId);
      });
    });
  }

  async dispatchTask(req: DispatchTaskRequest): Promise<{ sessionId: string; message?: string }> {
    const { address, csrfToken, projectId } = this.getLsConfig();
    const cliPath = this.getCliPath();
    const cwd = dispatchCwd(req.workspacePath);

    // 1. Continue an existing resumable Antigravity CLI conversation natively
    if (req.sessionId?.trim()) {
      const targetId = req.sessionId.trim();
      if (!cliPath) {
        throw new Error("本机未安装 agy CLI，暂无法在原 Antigravity 会话中追问（可切为「开新会话」派发，或安装 agy CLI 解锁多轮续聊）");
      }
      return this.runAgyStreamTurn(cliPath, req, cwd, targetId);
    }

    // 2. Prefer official `agy --output-format stream-json --print` when agy CLI is installed:
    //    supports exact model selection, real-time NDJSON streaming, AND true multi-turn `--conversation <id>` follow-ups!
    if (cliPath) {
      return this.runAgyStreamTurn(cliPath, req, cwd);
    }

    // 3. Fallback when only Antigravity Desktop App is installed (no agy CLI): use official ConversationService
    if (address && csrfToken) {
      if (req.workspacePath) throw new Error("指定目录需要本机安装 agy CLI，桌面接口无法绑定目录。");
      const payload: Record<string, unknown> = {
        title: req.title ?? req.prompt.slice(0, 48),
        model: req.model?.trim() || "flash",
        tags: ["kivo"],
        prompt: [{ text: req.prompt }],
      };
      if (projectId) payload.projectId = projectId;

      const res = await this.callConversationService<{ conversation?: AgyConversationWire }>(
        "CreateConversation",
        payload
      );
      const id = res?.conversation?.id ?? res?.conversation?.conversationId;
      if (id) {
        return {
          sessionId: id,
          message: req.model?.trim()
            ? `已使用 ${req.model.trim()} 在本地 Antigravity 桌面端创建新会话`
            : "已在本地 Antigravity 桌面端创建新会话",
        };
      }
    }

    throw new Error("未检测到 agy CLI 或本地 Antigravity ConversationService，无法远程派活");
  }

  async abortSession(sessionId: string): Promise<void> {
    const child = this.spawnedCli.get(sessionId);
    if (!child || !child.kill()) throw new Error("No managed process accepted the stop request");
    // Keep tracking until the child actually exits.
  }

  private async callConversationService<T = Record<string, unknown>>(
    method: string,
    body: Record<string, unknown>
  ): Promise<T | null> {
    const { address, csrfToken } = this.getLsConfig();
    if (!address || !csrfToken) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const response = await fetch(`http://${address}/product.v1.ConversationService/${method}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Connect-Protocol-Version": "1",
          "x-antigravity-csrf-token": csrfToken,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!response.ok) return null;
      return (await response.json()) as T;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private mapConversation(nodeId: string, conv: AgyConversationWire): AgentSessionSnapshot {
    const rawState = (conv.state?.runState ?? conv.state?.status ?? "")
      .toUpperCase()
      .replace(/^CONVERSATION_/, "")
      .replace(/^RUN_STATE_/, "");

    let state: AgentState = "idle";
    if (rawState === "RUNNING" || rawState === "STREAMING" || rawState === "ACTIVE") {
      state = "running";
    } else if (rawState.includes("WAIT") || rawState.includes("APPROVAL") || rawState.includes("INPUT")) {
      state = "waiting_approval";
    } else if (rawState.includes("ERR") || rawState.includes("FAIL")) {
      state = "error";
    } else if (rawState === "PAUSED" || rawState === "CANCELLED") {
      state = "paused";
    }

    const id = conv.id ?? conv.conversationId ?? "unknown";
    return {
      sessionId: id,
      nodeId,
      adapterType: this.type,
      title: conv.title || conv.state?.summary || `Conversation ${id.slice(0, 8)}`,
      state,
      summary: conv.state?.summary,
      updatedAt: conv.state?.updateTime ?? conv.updatedAt ?? new Date().toISOString(),
      startedAt: conv.createdAt,
    };
  }

  private async hasRecentBrainActivity(brainDir: string, withinMs: number): Promise<boolean> {
    try {
      const entries = await fsp.readdir(brainDir, { withFileTypes: true });
      const now = Date.now();
      for (const entry of entries.slice(0, 50)) {
        if (!entry.isDirectory() || !BRAIN_SESSION_UUID_RE.test(entry.name)) continue;
        const transcript = this.transcriptPath(entry.name);
        try {
          const st = await fsp.stat(transcript);
          if (st.isFile() && now - st.mtimeMs <= withinMs) return true;
        } catch {
          /* ignore non-transcript dirs */
        }
      }
    } catch {
      return false;
    }
    return false;
  }

  private async scanBrainDir(nodeId: string): Promise<AgentSessionSnapshot[]> {
    const brainDir = path.join(this.appDataDir, "brain");
    if (!fs.existsSync(brainDir)) return [];

    try {
      const entries = await fsp.readdir(brainDir, { withFileTypes: true });
      const rawStats = await Promise.all(
        entries
          .filter((e) => e.isDirectory() && BRAIN_SESSION_UUID_RE.test(e.name))
          .map(async (e) => {
            const transcript = this.transcriptPath(e.name);
            try {
              const st = await fsp.stat(transcript);
              if (!st.isFile()) return null;
              return { id: e.name, mtimeMs: st.mtimeMs, hasTranscript: true };
            } catch {
              return null;
            }
          })
      );
      const stats = rawStats.filter((x): x is { id: string; mtimeMs: number; hasTranscript: boolean } => x !== null);

      stats.sort((a, b) => b.mtimeMs - a.mtimeMs);
      const now = Date.now();
      return stats.slice(0, this.maxSessions).map((item) => ({
        sessionId: item.id,
        nodeId,
        adapterType: this.type,
        title: `Antigravity ${item.id.slice(0, 8)}`,
        state: (now - item.mtimeMs < 90_000 ? "running" : "idle") as AgentState,
        updatedAt: new Date(item.mtimeMs).toISOString(),
        metadata: { source: "brain-dir" },
      }));
    } catch {
      return [];
    }
  }
}
