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
} from "@kivo/protocol";
import { parseAntigravityTranscript, type ParsedTranscript } from "./transcript.js";

const execFileAsync = promisify(execFile);

export { parseAntigravityTranscript, toolLabel } from "./transcript.js";

export interface AntigravityAdapterOptions {
  appDataDir?: string;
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
  private modelsCache?: { at: number; models: AgentModelOption[] };
  private modelsRefreshing = false;

  constructor(options: AntigravityAdapterOptions = {}) {
    this.opts = options;
    this.appDataDir =
      options.appDataDir ??
      process.env.ANTIGRAVITY_APP_DATA_DIR ??
      path.join(os.homedir(), ".gemini", "antigravity");
    this.maxSessions = options.maxSessions ?? 15;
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
    const running =
      lsReachable || (hasBrain && (await this.hasRecentBrainActivity(brainDir, 120_000)));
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
        l2Approve: false,
        l2Abort: Boolean(cliPath),
        l2FocusWindow: false,
      },
      notes: lsReachable
        ? "已连接本地 Antigravity ConversationService 与 agy CLI，支持实时监控、新开会话与原会话追问"
        : cliPath
          ? `已检测到 agy CLI（${cliPath}），支持无头派活与原会话延续追问`
          : "通过本地 brain 目录观察会话（安装 agy CLI 或配置 ANTIGRAVITY_LS_ADDRESS 后可远程派活）",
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
        sessions = apiResult.conversations.map((conv) => this.mapConversation(nodeId, conv));
      }
    }
    if (!sessions) sessions = await this.scanBrainDir(nodeId);

    await this.enrichSessions(sessions);
    for (const s of sessions) this.lastKnown.set(s.sessionId, s);
    return sessions;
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

  private async enrichSessions(sessions: AgentSessionSnapshot[]): Promise<void> {
    const sorted = [...sessions].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    const targets = new Set<AgentSessionSnapshot>(sorted.slice(0, 6));
    for (const s of sessions) if (s.state === "running") targets.add(s);

    await Promise.all(
      [...targets].map(async (s) => {
        const parsed = await this.loadParsed(s.sessionId, s.state === "running", 768 * 1024);
        if (!parsed) return;
        s.currentStep = parsed.currentStep;
        s.currentTool = parsed.currentTool;
        s.model = parsed.metrics.model;
        s.progress = planProgress(parsed.plan);
        s.outputTokens = parsed.metrics.outputTokens;
        const activeSub = parsed.subagents.filter((sub) => sub.state === "running" || sub.state === "thinking").length;
        if (activeSub > 0) s.activeSubagents = activeSub;
        if (s.state === "running") s.tokPerSec = parsed.metrics.lastTokPerSec;
        if (s.title.startsWith("Antigravity ") || s.title.startsWith("Conversation ")) {
          const firstUser = parsed.steps.find((st) => st.kind === "user" && st.detail);
          if (firstUser?.detail) s.title = firstUser.detail.slice(0, 60);
        }
      })
    );
  }

  async getSessionDetail(nodeId: string, sessionId: string): Promise<SessionDetail | null> {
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

  private spawnCliChecked(cliPath: string, args: string[], cwd: string, trackKey: string): Promise<void> {
    const isBatch = process.platform === "win32" && /\.(cmd|bat)$/i.test(cliPath);
    return new Promise<void>((resolve, reject) => {
      const child = spawn(cliPath, args, {
        cwd,
        shell: isBatch,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      this.spawnedCli.set(trackKey, child);
      let settled = false;
      let errBuf = "";

      child.stdout?.on("data", () => {
        /* drain stdout so child never blocks */
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        if (errBuf.length < 1024) errBuf += chunk.toString("utf8");
      });

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve();
        }
      }, 2200);

      child.on("error", (err) => {
        if (this.spawnedCli.get(trackKey) === child) this.spawnedCli.delete(trackKey);
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });

      child.on("exit", (code) => {
        if (this.spawnedCli.get(trackKey) === child) this.spawnedCli.delete(trackKey);
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          if (code === 0) {
            resolve();
          } else {
            const detail = errBuf.trim();
            if (/conversation\s+["']?[^"'\s]+["']?\s+not\s+found/i.test(detail)) {
              reject(
                new Error(
                  "Antigravity 官方暂未开放向桌面端已有会话直接注入追问（agy CLI 仅能续聊 CLI 自建会话）。请切到「开新会话」继续，或在 Codex / DSH / Claude Code 中直接原会话追问。"
                )
              );
            } else {
              reject(new Error(detail || `agy CLI 启动失败（退出码 ${code ?? -1}）`));
            }
          }
        }
      });
    });
  }

  async dispatchTask(req: DispatchTaskRequest): Promise<{ sessionId: string; message?: string }> {
    const { address, csrfToken, projectId } = this.getLsConfig();
    const cliPath = this.getCliPath();
    const cwd = req.workspacePath && fs.existsSync(req.workspacePath) ? req.workspacePath : process.cwd();

    // 1. Continue an existing CLI conversation via official `agy --conversation <id> --print <prompt>`
    if (req.sessionId?.trim()) {
      const targetId = req.sessionId.trim();
      if (!cliPath) {
        throw new Error("未找到本地 agy CLI，暂无法向原 Antigravity 会话追加消息");
      }
      const args = ["--conversation", targetId];
      if (req.model?.trim()) args.push("--model", req.model.trim());
      args.push("--print", req.prompt);
      await this.spawnCliChecked(cliPath, args, cwd, targetId);
      return { sessionId: targetId, message: "已向当前 Antigravity 原会话发送追问" };
    }

    // 2. Start a new conversation via official ConversationService (appears live in Antigravity Desktop GUI!)
    if (address && csrfToken) {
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
            ? `已使用 ${req.model.trim()} 在本地 Antigravity 创建新会话`
            : "已在本地 Antigravity 创建新会话",
        };
      }
    }

    // 3. Fallback / remote-PC standalone mode: spawn `agy --print <prompt>` cleanly without needing env vars
    if (cliPath) {
      const tempId = `agy-cli-${crypto.randomUUID().slice(0, 8)}`;
      const args = ["--print", req.prompt];
      if (req.model?.trim()) args.unshift("--model", req.model.trim());
      await this.spawnCliChecked(cliPath, args, cwd, tempId);
      return {
        sessionId: tempId,
        message: req.model?.trim()
          ? `已使用 ${req.model.trim()} 通过 agy CLI 在 ${cwd} 启动新会话`
          : `已通过 agy CLI 在 ${cwd} 启动新会话`,
      };
    }

    throw new Error("未检测到本地 Antigravity ConversationService 或 agy CLI，无法远程派活");
  }

  async abortSession(sessionId: string): Promise<void> {
    const child = this.spawnedCli.get(sessionId);
    if (child) {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      this.spawnedCli.delete(sessionId);
    }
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
        if (!entry.isDirectory()) continue;
        const st = await fsp.stat(path.join(brainDir, entry.name));
        if (now - st.mtimeMs <= withinMs) return true;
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
      const stats = await Promise.all(
        entries
          .filter((e) => e.isDirectory() && !e.name.startsWith("."))
          .map(async (e) => {
            const transcript = this.transcriptPath(e.name);
            let mtimeMs = 0;
            try {
              mtimeMs = (await fsp.stat(transcript)).mtimeMs;
            } catch {
              mtimeMs = (await fsp.stat(path.join(brainDir, e.name))).mtimeMs;
            }
            return { id: e.name, mtimeMs };
          })
      );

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
