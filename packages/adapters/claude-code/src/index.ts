import {claudeEvent} from "./events.js";
import {claudeUsage, claudeUsageReader} from "./history.js";
import { randomUUID } from "node:crypto";
import { dispatchCwd, ManagedRuns } from "@kivo/protocol";
import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  AgentAdapter,
  AgentDiscoveryResult,
  AgentModelOption,
  AgentQuota,
  AgentSessionSnapshot,
  AgentState,
  DispatchTaskRequest,
  SessionDetail,
  SubagentSnapshot,
  TimelineStep,
  UsageEvent,
} from "@kivo/protocol";

const execFileAsync = promisify(execFile);

export interface ClaudeCodeAdapterOptions {
  claudeHome?: string;
  claudeBin?: string;
  maxSessions?: number;
}

interface ClaudeJsonlEntry {
  type?: string;
  uuid?: string;
  sessionId?: string;
  cwd?: string;
  timestamp?: string;
  message?: {
    role?: string;
    model?: string;
    content?: string | Array<{
      type?: string;
      text?: string;
      thinking?: string;
      id?: string;
      name?: string;
      input?: Record<string, unknown>;
      tool_use_id?: string;
      is_error?: boolean;
    }>;
    usage?: {
      input_tokens?: number;
      cache_creation_input_tokens?: number;
      output_tokens?: number;
      cache_read_input_tokens?: number;
    };
  };
}

interface ParsedClaudeSession {
  sessionId: string;
  filePath: string;
  title: string;
  workspacePath?: string;
  state: AgentState;
  currentStep?: string;
  currentTool?: string;
  model?: string;
  startedAt: string;
  updatedAt: string;
  outputTokens: number;
  inputTokens: number;
  cacheReadTokens: number;
  tokPerSec?: number;
  tokPerSecHistory: number[];
  steps: TimelineStep[];
  subagents: SubagentSnapshot[];
  usage: UsageEvent[];
}

async function resolveClaudeBinary(explicit?: string): Promise<string | undefined> {
  if (explicit && fs.existsSync(explicit)) return explicit;
  const localCandidates =
    process.platform === "win32"
      ? [
          path.join(os.homedir(), ".claude", "local", "claude.exe"),
          path.join(process.env.APPDATA ?? "", "npm", "claude.cmd"),
        ]
      : [
          path.join(os.homedir(), ".claude", "local", "claude"),
          "/usr/local/bin/claude",
          "/opt/homebrew/bin/claude",
        ];
  for (const c of localCandidates) {
    if (c && fs.existsSync(c)) return c;
  }
  try {
    const cmd = process.platform === "win32" ? "where" : "which";
    const { stdout } = await execFileAsync(cmd, ["claude"], { timeout: 2500, windowsHide: true });
    const first = stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    return first || undefined;
  } catch {
    return undefined;
  }
}

export async function parseClaudeSessionFile(filePath: string, st?: fs.Stats): Promise<ParsedClaudeSession | null> {
  try {
    const stat = st ?? (await fsp.stat(filePath));
    // Read up to last 1.5 MB so huge sessions remain snappy
    const maxBytes = 1.5 * 1024 * 1024;
    let raw: string;
    if (stat.size <= maxBytes) {
      raw = await fsp.readFile(filePath, "utf8");
    } else {
      const fh = await fsp.open(filePath, "r");
      try {
        const buf = Buffer.alloc(maxBytes);
        const { bytesRead } = await fh.read(buf, 0, maxBytes, stat.size - maxBytes);
        raw = buf.subarray(0, bytesRead).toString("utf8");
        const nl = raw.indexOf("\n");
        if (nl >= 0) raw = raw.slice(nl + 1);
      } finally {
        await fh.close();
      }
    }

    const lines = raw.split(/\r?\n/).filter(Boolean);
    if (lines.length === 0) return null;

    const sessionId = path.basename(filePath, ".jsonl");
    let title = "";
    let workspacePath: string | undefined;
    let model: string | undefined;
    let startedAt = new Date(stat.birthtimeMs || stat.mtimeMs).toISOString();
    let updatedAt = new Date(stat.mtimeMs).toISOString();
    let outputTokens = 0;
    let inputTokens = 0;
    let cacheReadTokens = 0;
    const tokHistory: number[] = [];
    const steps: TimelineStep[] = [];
    const usage: UsageEvent[] = [];
    const subagents = new Map<string, SubagentSnapshot>();
    const openTools = new Map<string, { name: string; stepIdx: number }>();

    let prevAssistantTs = 0;
    let lastKind: "user" | "assistant_text" | "tool_use" | "tool_result" | "thinking" = "assistant_text";
    let currentStep: string | undefined;
    let currentTool: string | undefined;

    for (let i = 0; i < lines.length; i++) {
      let entry: ClaudeJsonlEntry;
      try {
        entry = JSON.parse(lines[i]) as ClaudeJsonlEntry;
      } catch {
        continue;
      }

      const ts = entry.timestamp && !Number.isNaN(Date.parse(entry.timestamp)) ? entry.timestamp : updatedAt;
      if (i === 0 && entry.timestamp) startedAt = ts;
      if (entry.timestamp) updatedAt = ts;
      if (entry.cwd && !workspacePath) workspacePath = entry.cwd;

      const msg = entry.message;
      if (!msg) continue;
      if (msg.model) model = msg.model;

      if (msg.usage) {
        const outTok = msg.usage.output_tokens ?? 0;
        outputTokens += outTok;
        inputTokens += (msg.usage.input_tokens ?? 0) + (msg.usage.cache_creation_input_tokens ?? 0);
        cacheReadTokens += msg.usage.cache_read_input_tokens ?? 0;
        const tsMs = Date.parse(ts);
        let speed: number | undefined;
        if (outTok > 10 && prevAssistantTs > 0 && tsMs > prevAssistantTs) {
          const dtSec = (tsMs - prevAssistantTs) / 1000;
          if (dtSec >= 0.25 && dtSec <= 120) {
            const tps = Math.round((outTok / dtSec) * 10) / 10;
            if (tps > 0 && tps < 600) {
              tokHistory.push(tps);
              speed = tps;
            }
          }
        }
        prevAssistantTs = tsMs;
        const ev = claudeUsage(entry, model, speed);
        if (ev) usage.push(ev);
      }

      if (entry.type === "user" || msg.role === "user") {
        if (typeof msg.content === "string") {
          const text = msg.content.trim();
          if (text) {
            if (!title) title = text.split(/\r?\n/)[0].slice(0, 72);
            steps.push({ id: `u-${i}`, kind: "user", title: "用户指令", detail: text.slice(0, 200), status: "done", startedAt: ts });
            lastKind = "user";
            currentStep = text.slice(0, 60);
          }
        } else if (Array.isArray(msg.content)) {
          for (const block of msg.content) {
            if (block.type === "text" && block.text?.trim()) {
              const text = block.text.trim();
              if (!title) title = text.split(/\r?\n/)[0].slice(0, 72);
              steps.push({ id: `u-${i}`, kind: "user", title: "用户指令", detail: text.slice(0, 200), status: "done", startedAt: ts });
              lastKind = "user";
            } else if (block.type === "tool_result" && block.tool_use_id) {
              const open = openTools.get(block.tool_use_id);
              if (open) {
                const stp = steps[open.stepIdx];
                if (stp) stp.status = block.is_error ? "error" : "done";
                openTools.delete(block.tool_use_id);
              }
              const sub = subagents.get(block.tool_use_id);
              if (sub) {
                sub.state = block.is_error ? "error" : "done";
                sub.updatedAt = ts;
              }
              lastKind = "tool_result";
            }
          }
        }
      } else if (entry.type === "assistant" || msg.role === "assistant") {
        const blocks = Array.isArray(msg.content) ? msg.content : typeof msg.content === "string" ? [{ type: "text", text: msg.content }] : [];
        for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
          const block = blocks[bIdx];
          if (block.type === "thinking" && block.thinking?.trim()) {
            steps.push({
              id: `th-${i}-${bIdx}`,
              kind: "thinking",
              title: "推理思考",
              detail: block.thinking.trim().slice(0, 220),
              status: "done",
              startedAt: ts,
            });
            lastKind = "thinking";
            currentStep = "推理分析中";
          } else if (block.type === "tool_use" && block.name) {
            const toolName = block.name;
            const input = block.input ?? {};
            const desc =
              (typeof input.description === "string" && input.description) ||
              (typeof input.command === "string" && input.command) ||
              (typeof input.file_path === "string" && path.basename(input.file_path)) ||
              (typeof input.pattern === "string" && input.pattern) ||
              "";
            const stepTitle = desc ? `${toolName} · ${desc.slice(0, 48)}` : toolName;
            const stepIdx = steps.length;
            steps.push({
              id: block.id ?? `t-${i}-${bIdx}`,
              kind: "tool",
              tool: toolName,
              title: stepTitle,
              detail: desc ? desc.slice(0, 220) : undefined,
              status: "running",
              startedAt: ts,
            });
            if (block.id) {
              openTools.set(block.id, { name: toolName, stepIdx });
            }
            currentTool = toolName;
            currentStep = stepTitle;
            lastKind = "tool_use";

            if (toolName === "Task" || toolName === "Agent") {
              const id = block.id ?? `sub-${i}-${bIdx}`;
              subagents.set(id, {
                id,
                role: (typeof input.subagent_type === "string" && input.subagent_type) || (typeof input.description === "string" && input.description.slice(0, 24)) || "Claude 子代理",
                type: typeof input.subagent_type === "string" ? input.subagent_type : "subagent",
                state: "running",
                task: typeof input.prompt === "string" ? input.prompt.slice(0, 100) : desc.slice(0, 100),
                currentTool: "Task",
                startedAt: ts,
                updatedAt: ts,
              });
            }
          } else if (block.type === "text" && block.text?.trim()) {
            const snippet = block.text.trim();
            steps.push({
              id: `m-${i}-${bIdx}`,
              kind: "message",
              title: "回复用户",
              detail: snippet.slice(0, 240),
              status: "done",
              startedAt: ts,
            });
            lastKind = "assistant_text";
            currentStep = snippet.split(/\r?\n/)[0].slice(0, 56);
          }
        }
      }
    }

    const ageMs = Date.now() - Date.parse(updatedAt);
    const recent = ageMs < 60_000;
    let state: AgentState = "idle";
    if (recent && (openTools.size > 0 || lastKind === "tool_use" || lastKind === "tool_result")) {
      state = "running";
    } else if (recent && (lastKind === "user" || lastKind === "thinking")) {
      state = "thinking";
    } else if (ageMs < 10 * 60_000 && lastKind === "assistant_text") {
      state = "done";
    }

    // Close stale tool indicators if session is no longer active
    if (state !== "running" && state !== "thinking") {
      for (const open of openTools.values()) {
        if (steps[open.stepIdx]) steps[open.stepIdx].status = "done";
      }
      for (const sub of subagents.values()) {
        if (sub.state === "running") sub.state = "done";
      }
    }

    const fallbackName = workspacePath ? `Claude Code · ${path.basename(workspacePath)}` : `Claude ${sessionId.slice(0, 8)}`;
    return {
      sessionId,
      filePath,
      title: title || fallbackName,
      workspacePath,
      state,
      currentStep,
      currentTool,
      model,
      startedAt,
      updatedAt,
      outputTokens,
      inputTokens,
      cacheReadTokens,
      tokPerSec: tokHistory.length ? tokHistory[tokHistory.length - 1] : undefined,
      tokPerSecHistory: tokHistory.slice(-24),
      steps: steps.slice(-160),
      subagents: [...subagents.values()],
      usage,
    };
  } catch {
    return null;
  }
}

export class ClaudeCodeAdapter implements AgentAdapter {
  readonly type = "claude-code" as const;
  readonly displayName = "Claude Code";

  private readonly claudeHome: string;
  private readonly explicitBin?: string;
  private readonly maxSessions: number;
  private readonly managedRuns = new ManagedRuns(this.type);
  hasActiveWork() { return this.managedRuns.active; }
  openUsageReader() { return claudeUsageReader(this.claudeHome); }
  private readonly sessionFiles = new Map<string, string>();
  private cachedBin?: string | null;

  constructor(options: ClaudeCodeAdapterOptions = {}) {
    this.claudeHome = options.claudeHome ?? process.env.KIVO_CLAUDE_HOME ?? path.join(os.homedir(), ".claude");
    this.explicitBin = options.claudeBin ?? process.env.KIVO_CLAUDE_BIN;
    this.maxSessions = options.maxSessions ?? 15;
  }

  private async getBinary(): Promise<string | undefined> {
    if (this.cachedBin !== undefined) return this.cachedBin ?? undefined;
    const found = await resolveClaudeBinary(this.explicitBin);
    this.cachedBin = found ?? null;
    return found;
  }

  async discover(): Promise<AgentDiscoveryResult> {
    const bin = await this.getBinary();
    const projectsDir = path.join(this.claudeHome, "projects");
    const hasHome = fs.existsSync(this.claudeHome) || fs.existsSync(projectsDir);
    const installed = Boolean(bin || hasHome);
    const sessions = installed ? await this.listSessions("local-probe") : [];
    const running = sessions.some((s) => s.state === "running" || s.state === "thinking") || this.managedRuns.active;

    const availableModels: AgentModelOption[] = [];
    const pushModel = (id?: string, label?: string) => {
      const v = id?.trim();
      if (!v || availableModels.some((m) => m.id === v)) return;
      availableModels.push({ id: v, label: label ?? v });
    };
    for (const s of sessions) {
      if (s.model) pushModel(s.model);
    }
    pushModel("opus", "Claude Opus (默认别名)");
    pushModel("sonnet", "Claude Sonnet (默认别名)");
    pushModel("haiku", "Claude Haiku (快速别名)");

    return {
      type: this.type,
      displayName: this.displayName,
      installed,
      running,
      installPath: bin,
      dataDir: hasHome ? this.claudeHome : undefined,
      availableModels: installed ? availableModels : undefined,
      capabilities: {
        l1Watch: installed,
        l2Dispatch: Boolean(bin),
        workspaceDispatch: Boolean(bin),
        artifactCheck: Boolean(bin),
        l2Approve: false,
        l2Abort: Boolean(bin),
        l2FocusWindow: false,
      },
      notes: bin
        ? `Claude Code CLI ready (${path.basename(bin)}) + ~/.claude/projects transcript watcher`
        : hasHome
          ? "Claude Code logs detected (CLI not found in PATH)"
          : "Claude Code not detected on this machine",
    };
  }

  private async scanSessionFiles(): Promise<Array<{ filePath: string; stat: fs.Stats }>> {
    const projectsDir = path.join(this.claudeHome, "projects");
    if (!fs.existsSync(projectsDir)) return [];
    const out: Array<{ filePath: string; stat: fs.Stats }> = [];
    try {
      const dirs = await fsp.readdir(projectsDir, { withFileTypes: true });
      for (const d of dirs) {
        if (!d.isDirectory()) continue;
        const sub = path.join(projectsDir, d.name);
        const files = await fsp.readdir(sub).catch(() => []);
        for (const f of files) {
          if (!f.endsWith(".jsonl") || f.startsWith("agent-")) continue;
          const full = path.join(sub, f);
          const stat = await fsp.stat(full).catch(() => null);
          if (stat && stat.size > 0) out.push({ filePath: full, stat });
        }
      }
    } catch {
      return [];
    }
    out.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
    return out.slice(0, this.maxSessions);
  }

  async listSessions(nodeId: string): Promise<AgentSessionSnapshot[]> {
    const files = await this.scanSessionFiles();
    const snaps: AgentSessionSnapshot[] = [];
    for (const { filePath, stat } of files) {
      const parsed = await parseClaudeSessionFile(filePath, stat);
      if (!parsed) continue;
      this.sessionFiles.set(parsed.sessionId, filePath);
      const activeSubagents = parsed.subagents.filter((s) => s.state === "running" || s.state === "thinking").length;
      snaps.push({
        sessionId: parsed.sessionId,
        nodeId,
        adapterType: this.type,
        title: parsed.title,
        workspacePath: parsed.workspacePath,
        state: parsed.state,
        currentStep: parsed.currentStep,
        currentTool: parsed.currentTool,
        tokPerSec: parsed.tokPerSec,
        outputTokens: parsed.outputTokens,
        model: parsed.model,
        activeSubagents: activeSubagents > 0 ? activeSubagents : undefined,
        startedAt: parsed.startedAt,
        updatedAt: parsed.updatedAt,
        usage: parsed.usage.slice(-64),
      });
    }
    return this.managedRuns.snapshots(nodeId).concat(snaps.filter(s=>!this.managedRuns.has(s.sessionId)));
  }

  async getSessionDetail(nodeId: string, sessionId: string): Promise<SessionDetail | null> {
    let filePath = this.sessionFiles.get(sessionId);
    if (!filePath) {
      const files = await this.scanSessionFiles();
      const found = files.find((f) => path.basename(f.filePath, ".jsonl") === sessionId);
      filePath = found?.filePath;
    }
    if (!filePath || !fs.existsSync(filePath)) return this.managedRuns.detail(nodeId, sessionId);
    const parsed = await parseClaudeSessionFile(filePath);
    if (!parsed) return null;

    const avg = parsed.tokPerSecHistory.length
      ? Math.round((parsed.tokPerSecHistory.reduce((a, b) => a + b, 0) / parsed.tokPerSecHistory.length) * 10) / 10
      : undefined;
    const peak = parsed.tokPerSecHistory.length ? Math.max(...parsed.tokPerSecHistory) : undefined;
    const durationSec = Math.max(0, Math.round((Date.parse(parsed.updatedAt) - Date.parse(parsed.startedAt)) / 1000));

    return {
      sessionId,
      nodeId,
      adapterType: this.type,
      title: parsed.title,
      state: parsed.state,
      workspacePath: parsed.workspacePath,
      currentStep: parsed.currentStep,
      currentTool: parsed.currentTool,
      plan: [],
      steps: parsed.steps,
      subagents: parsed.subagents.length ? parsed.subagents : undefined,
      metrics: {
        outputTokens: parsed.outputTokens,
        inputTokens: parsed.inputTokens,
        cacheReadTokens: parsed.cacheReadTokens,
        lastTokPerSec: parsed.tokPerSec,
        avgTokPerSec: avg,
        peakTokPerSec: peak,
        tokPerSecHistory: parsed.tokPerSecHistory,
        stepCount: parsed.steps.length,
        toolCalls: parsed.steps.filter((s) => s.kind === "tool").length,
        durationSec,
        model: parsed.model,
      },
      updatedAt: parsed.updatedAt,
      source: "claude-jsonl",
    };
  }

  async getQuota(): Promise<AgentQuota | null> {
    return {
      adapterType: this.type,
      items: [],
      updatedAt: new Date().toISOString(),
      source: "claude-code",
      note: "Claude Code 的订阅/API 额度请前往 console.anthropic.com 或 claude.ai 查看。",
    };
  }

  async dispatchTask(req: DispatchTaskRequest, onSettled?: (session:AgentSessionSnapshot)=>void): Promise<{ sessionId: string; message?: string }> {
    const bin = await this.getBinary();
    if (!bin) {
      throw new Error("Claude Code CLI 未安装或不在 PATH 中（可通过 npm i -g @anthropic-ai/claude-code 安装）");
    }
    const cwd = dispatchCwd(req.workspacePath);
    const resumeId = req.sessionId?.trim();
    if (resumeId?.startsWith("claude-dispatch-")) throw Error("旧任务缺少可续接的 Claude 会话编号。");
    const sessionId = resumeId || randomUUID();
    const modelArgs = req.model?.trim() ? ["--model", req.model.trim()] : [];
    const args = resumeId
      ? ["--resume", resumeId, ...modelArgs, "-p", req.prompt, "--output-format", "stream-json", "--verbose"]
      : ["--session-id", sessionId, ...modelArgs, "-p", req.prompt, "--output-format", "stream-json", "--verbose"];
    await this.managedRuns.launch(req, sessionId, bin, args, cwd, {onSettled,structured:true, onLine:claudeEvent});
    return {
      sessionId,
      message: resumeId ? "已向原 Claude Code 会话发送追问" : `已在 ${cwd} 启动 Claude Code 任务`,
    };
  }

  async abortSession(sessionId: string, runId?: string): Promise<void> {
    await this.managedRuns.stop(sessionId, runId);
  }
}
