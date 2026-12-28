import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  AgentAdapter,
  AgentDiscoveryResult,
  AgentQuota,
  AgentSessionSnapshot,
  AgentState,
  SessionDetail,
  TimelineStep,
} from "@kivo/protocol";
import { workbuddyUsage, workbuddyUsageReader } from "./history.js";

export { workbuddyUsage, workbuddyUsageReader } from "./history.js";

const execFileAsync = promisify(execFile);

export interface WorkBuddyAdapterOptions {
  workbuddyHome?: string;
  maxSessions?: number;
}

interface WorkBuddySessionFile {
  pid?: number;
  lastHeartbeat?: number | string;
  sessionId?: string;
  cwd?: string;
  startedAt?: number | string;
  updatedAt?: number | string;
  kind?: string;
  mode?: string;
  version?: string;
  hostname?: string;
}

interface RawUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_cache_hit_tokens?: number;
  cache_read_input_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
}

interface WorkBuddyJsonlRecord {
  id?: string;
  timestamp?: number | string;
  type?: string;
  role?: string;
  aiTitle?: string;
  sessionId?: string;
  cwd?: string;
  status?: string;
  name?: string;
  callId?: string;
  arguments?: string;
  stopReason?: string;
  content?: Array<{ type?: string; text?: string }> | string;
  output?: { text?: string } | string;
  providerData?: {
    messageId?: string;
    model?: string;
    requestModelName?: string;
    argumentsDisplayText?: string;
    rawUsage?: RawUsage;
    finishReason?: string;
    error?: { message?: string };
  };
}

function isPidAlive(pid: number | undefined): boolean {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

function toMs(value: number | string | undefined, fallbackMs: number): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 1e12 ? value : value * 1000;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return fallbackMs;
}

function toIso(value: number | string | undefined, fallbackMs: number): string {
  return new Date(toMs(value, fallbackMs)).toISOString();
}

function extractTextContent(content: WorkBuddyJsonlRecord["content"]): string {
  if (!content) return "";
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (typeof part?.text === "string" ? part.text : ""))
    .filter(Boolean)
    .join("\n");
}

function stripSystemTags(raw: string): string {
  return raw
    .replace(/<system-reminder[\s\S]*?<\/system-reminder>/gi, "")
    .replace(/<user_info[\s\S]*?<\/user_info>/gi, "")
    .replace(/<additional_data[\s\S]*?<\/additional_data>/gi, "")
    .replace(/<identity_context[\s\S]*?<\/identity_context>/gi, "")
    .replace(/<craft_mode[\s\S]*?<\/craft_mode>/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function isRawNumericOrNoiseText(raw?: string): boolean {
  if (!raw) return true;
  const trimmed = raw.trim();
  if (!trimmed) return true;
  // Pure punctuation / numbers / array brackets, e.g. "217 43 302 158 91 275 12 341..."
  if (/^[\d\s,.;:[\](){}<>+\-*/=|"'`]+$/.test(trimmed)) return true;
  // Token-level check: 4+ tokens where >=70% are bare numbers
  const tokens = trimmed.split(/[\s,;|[\]()]+/).filter(Boolean);
  if (tokens.length >= 4) {
    const numericCount = tokens.filter((t) => /^[+-]?\d+(?:\.\d+)?$/.test(t)).length;
    if (numericCount / tokens.length >= 0.7) return true;
  }
  // Long unbroken hex/base64 token without natural language characters
  if (trimmed.length >= 40 && !/\s/.test(trimmed) && /^[A-Za-z0-9+/=_-]+$/.test(trimmed)) {
    return true;
  }
  return false;
}

function isValidTitle(title?: string): boolean {
  if (!title) return false;
  const cleaned = title.replace(/[\uFFFD\s\p{C}]/gu, "");
  if (cleaned.length < 2) return false;
  return !isRawNumericOrNoiseText(title);
}

function decodeProjectDirName(dirName: string): string {
  // e.g. "C-Users-Administrator-WorkBuddy-2026-12-18-15-28-58" -> last meaningful segment
  const m = dirName.match(/^[A-Za-z]-(.+)$/);
  if (!m) return dirName;
  const parts = m[1].split("-").filter(Boolean);
  return parts.slice(-3).join("-") || dirName;
}

interface ParsedWorkBuddySession {
  sessionId: string;
  filePath: string;
  title: string;
  workspacePath?: string;
  model?: string;
  state: AgentState;
  currentStep?: string;
  currentTool?: string;
  startedAt: string;
  updatedAt: string;
  sortMs: number;
  outputTokens: number;
  inputTokens: number;
  cacheReadTokens: number;
  steps: TimelineStep[];
  toolCalls: number;
  lastTokPerSec?: number;
  avgTokPerSec?: number;
  peakTokPerSec?: number;
  tokPerSecHistory: number[];
}

export class WorkBuddyAdapter implements AgentAdapter {
  readonly type = "workbuddy" as const;
  readonly displayName = "WorkBuddy";
  private readonly homeDir: string;
  private readonly maxSessions: number;
  private readonly cwdMap = new Map<string, string>();
  private readonly sessionFileMap = new Map<string, string>();
  private processCache?: { at: number; running: boolean };

  constructor(options: WorkBuddyAdapterOptions = {}) {
    this.homeDir =
      options.workbuddyHome ??
      process.env.KIVO_WORKBUDDY_HOME ??
      path.join(os.homedir(), ".workbuddy");
    this.maxSessions = options.maxSessions ?? 18;
  }

  private findExecutable(): string | undefined {
    const candidates: string[] = [];
    if (process.env.KIVO_WORKBUDDY_BIN) candidates.push(process.env.KIVO_WORKBUDDY_BIN);
    if (process.platform === "win32") {
      candidates.push(
        path.join(process.env.LOCALAPPDATA ?? "", "Programs", "WorkBuddy", "WorkBuddy.exe"),
        path.join(process.env.LOCALAPPDATA ?? "", "WorkBuddy", "WorkBuddy.exe"),
        "C:\\Program Files\\WorkBuddy\\WorkBuddy.exe",
        "C:\\WorkBuddy\\WorkBuddy.exe",
        "D:\\WorkBuddy\\WorkBuddy.exe",
        "E:\\WorkBuddy\\WorkBuddy.exe",
        "F:\\WorkBuddy\\WorkBuddy.exe"
      );
    } else {
      candidates.push("/Applications/WorkBuddy.app/Contents/MacOS/WorkBuddy");
    }
    return candidates.find((p) => p && fs.existsSync(p));
  }

  private readLaunchVersion(): string | undefined {
    try {
      const launchPath = path.join(this.homeDir, "last-launch.json");
      if (!fs.existsSync(launchPath)) return undefined;
      const parsed = JSON.parse(fs.readFileSync(launchPath, "utf8")) as { version?: string };
      return typeof parsed.version === "string" && parsed.version.trim() ? parsed.version.trim() : undefined;
    } catch {
      return undefined;
    }
  }

  private async isAppProcessRunning(): Promise<boolean> {
    const now = Date.now();
    if (this.processCache && now - this.processCache.at < 4000) {
      return this.processCache.running;
    }
    let running = false;
    try {
      if (process.platform === "win32") {
        const { stdout } = await execFileAsync("tasklist", ["/FO", "CSV", "/NH"], {
          timeout: 2500,
          windowsHide: true,
        });
        const lower = stdout.toLowerCase();
        running = lower.includes('"workbuddy-app.exe"') || lower.includes('"workbuddy.exe"');
      } else {
        const { stdout } = await execFileAsync("pgrep", ["-if", "WorkBuddy"], { timeout: 2500 });
        running = stdout.trim().length > 0;
      }
    } catch {
      running = false;
    }
    this.processCache = { at: now, running };
    return running;
  }

  async discover(): Promise<AgentDiscoveryResult> {
    const hasHome = fs.existsSync(this.homeDir);
    const roamingDir = process.env.APPDATA ? path.join(process.env.APPDATA, "WorkBuddy") : undefined;
    const hasRoaming = Boolean(roamingDir && fs.existsSync(roamingDir));
    const exe = this.findExecutable();
    const installed = hasHome || hasRoaming || Boolean(exe);

    const [sessions, appRunning] = installed
      ? await Promise.all([this.listSessions("local-probe"), this.isAppProcessRunning()])
      : [[], false];

    const launchVersion = this.readLaunchVersion();
    const sessionVersion = sessions.find((s) => typeof s.metadata?.version === "string")?.metadata?.version as
      | string
      | undefined;
    const running = appRunning || sessions.some((s) => s.state === "running" || s.state === "thinking");

    return {
      type: this.type,
      displayName: this.displayName,
      installed,
      running,
      version: launchVersion ?? sessionVersion,
      installPath: exe,
      dataDir: hasHome ? this.homeDir : roamingDir,
      capabilities: {
        l1Watch: installed,
        l2Dispatch: false,
        l2Approve: false,
        l2Abort: false,
        l2FocusWindow: Boolean(exe),
      },
      notes: installed
        ? appRunning
          ? "WorkBuddy 客户端运行中 · 实时读取 projects JSONL 会话与步骤时间线"
          : "已就绪 · 支持实时解析 projects JSONL 会话日志、窗口切换与 Webhook"
        : "WorkBuddy directory not detected on this machine",
    };
  }

  async focusSession(sessionId: string): Promise<void> {
    const exe = this.findExecutable();
    if (!exe) return;
    const cwd = this.cwdMap.get(sessionId);
    const args = cwd && fs.existsSync(cwd) ? [cwd] : [];
    const child = spawn(exe, args, { stdio: "ignore", detached: true, windowsHide: false });
    child.unref();
  }

  async getQuota(): Promise<AgentQuota | null> {
    return {
      adapterType: this.type,
      items: [],
      updatedAt: new Date().toISOString(),
      source: "workbuddy",
      note: "WorkBuddy 暂未在本地公开额度信息，可在 WorkBuddy 客户端内查看。",
    };
  }

  openUsageReader() {
    return workbuddyUsageReader(this.homeDir);
  }

  private async parseProjectJsonl(filePath: string, includeSteps: boolean): Promise<ParsedWorkBuddySession | null> {
    try {
      const st = await fsp.stat(filePath);
      const raw = await fsp.readFile(filePath, "utf8");
      const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
      if (lines.length === 0) return null;

      const sessionId = path.basename(filePath, ".jsonl");
      const parentDirName = path.basename(path.dirname(filePath));
      let aiTitle: string | undefined;
      let firstUserPrompt: string | undefined;
      let workspacePath: string | undefined;
      let model: string | undefined;
      let firstTs = st.birthtimeMs || st.mtimeMs;
      let lastTs = st.mtimeMs;
      let lastEventType = "";
      let lastStatus = "";
      let lastError: string | undefined;
      let currentStep: string | undefined;
      let currentTool: string | undefined;
      let pendingTools = new Map<string, { name: string; ts: number; stepIndex: number }>();

      const usageByMsg = new Map<string, RawUsage>();
      const steps: TimelineStep[] = [];
      let toolCalls = 0;
      const tpsSamples: number[] = [];
      let prevTs = 0;

      for (let i = 0; i < lines.length; i += 1) {
        let rec: WorkBuddyJsonlRecord;
        try {
          rec = JSON.parse(lines[i]) as WorkBuddyJsonlRecord;
        } catch {
          continue;
        }

        const ts = toMs(rec.timestamp, st.mtimeMs);
        if (i === 0 || ts < firstTs) firstTs = ts;
        if (ts > lastTs) lastTs = ts;

        if (rec.cwd && !workspacePath) workspacePath = rec.cwd;
        if (rec.type === "ai-title" && isValidTitle(rec.aiTitle)) {
          aiTitle = rec.aiTitle!.trim();
          if (rec.cwd) workspacePath = rec.cwd;
        }

        const pd = rec.providerData;
        if (pd?.requestModelName || pd?.model) {
          model = pd.requestModelName || pd.model;
        }
        if (pd?.rawUsage) {
          const uKey = pd.messageId ?? `line-${i}`;
          usageByMsg.set(uKey, pd.rawUsage);
          if (prevTs > 0 && ts > prevTs && (pd.rawUsage.completion_tokens ?? 0) > 0) {
            const dt = (ts - prevTs) / 1000;
            if (dt >= 0.25 && dt <= 180) {
              const tps = (pd.rawUsage.completion_tokens ?? 0) / dt;
              if (tps > 0.5 && tps < 1500) tpsSamples.push(Math.round(tps * 10) / 10);
            }
          }
        }

        if (rec.type === "message" && rec.role === "user") {
          const clean = stripSystemTags(extractTextContent(rec.content));
          if (clean) {
            if (!firstUserPrompt && !isRawNumericOrNoiseText(clean)) firstUserPrompt = clean;
            lastEventType = "user";
            currentStep = isRawNumericOrNoiseText(clean)
              ? aiTitle ?? "已接收用户输入"
              : `用户：${clean.slice(0, 60)}`;
            if (includeSteps) {
              steps.push({
                id: rec.id ?? `u-${i}`,
                kind: "user",
                title: "用户指令",
                detail: clean.slice(0, 1200),
                status: "done",
                startedAt: new Date(ts).toISOString(),
              });
            }
          }
          prevTs = ts;
        } else if (rec.type === "reasoning") {
          lastEventType = "reasoning";
          currentStep = "思考与规划中";
          const txt = stripSystemTags(extractTextContent(rec.content));
          if (includeSteps) {
            steps.push({
              id: rec.id ?? `r-${i}`,
              kind: "thinking",
              title: "深度推理",
              detail: txt ? txt.slice(0, 800) : undefined,
              status: "done",
              startedAt: new Date(ts).toISOString(),
            });
          }
        } else if (rec.type === "function_call") {
          toolCalls += 1;
          lastEventType = "function_call";
          const toolName = rec.name || "工具调用";
          const detail = pd?.argumentsDisplayText || rec.arguments || "";
          currentTool = toolName;
          currentStep = detail ? `${toolName} · ${detail.slice(0, 56)}` : `调用 ${toolName}`;
          const stepIdx = steps.length;
          if (includeSteps) {
            steps.push({
              id: rec.callId ?? rec.id ?? `fc-${i}`,
              kind: "tool",
              title: toolName,
              tool: toolName,
              detail: detail ? detail.slice(0, 800) : undefined,
              status: "running",
              startedAt: new Date(ts).toISOString(),
              outputTokens: pd?.rawUsage?.completion_tokens,
            });
          }
          if (rec.callId) {
            pendingTools.set(rec.callId, { name: toolName, ts, stepIndex: stepIdx });
          }
        } else if (rec.type === "function_call_result") {
          lastEventType = "function_call_result";
          const entry = rec.callId ? pendingTools.get(rec.callId) : undefined;
          const isErr = rec.status === "error" || rec.status === "failed";
          if (entry) {
            pendingTools.delete(rec.callId!);
            if (includeSteps && steps[entry.stepIndex]) {
              steps[entry.stepIndex].status = isErr ? "error" : "done";
              steps[entry.stepIndex].durationMs = Math.max(0, ts - entry.ts);
            }
          }
        } else if (rec.type === "message" && rec.role === "assistant") {
          const text = extractTextContent(rec.content).trim();
          lastEventType = "assistant";
          lastStatus = rec.status ?? "";
          if (pd?.error?.message) {
            lastError = pd.error.message;
          } else if (rec.status === "completed") {
            lastError = undefined;
          }
          if (text) {
            const compact = text.replace(/\s+/g, " ");
            currentStep = isRawNumericOrNoiseText(compact)
              ? aiTitle ?? "本轮任务完成"
              : compact.slice(0, 72);
            if (includeSteps) {
              steps.push({
                id: rec.id ?? `a-${i}`,
                kind: pd?.error ? "error" : "message",
                title: pd?.error ? "模型错误" : "回复用户",
                detail: text.slice(0, 1200),
                status: pd?.error ? "error" : "done",
                startedAt: new Date(ts).toISOString(),
                outputTokens: pd?.rawUsage?.completion_tokens,
              });
            }
          }
          prevTs = ts;
        } else if (rec.type === "acp-terminal-state") {
          lastEventType = "terminal";
          lastStatus = rec.stopReason ?? pd?.finishReason ?? "stop";
          pendingTools.clear();
        }
      }

      let outputTokens = 0;
      let inputTokens = 0;
      let cacheReadTokens = 0;
      for (const u of usageByMsg.values()) {
        outputTokens += u.completion_tokens ?? 0;
        inputTokens += u.prompt_tokens ?? 0;
        cacheReadTokens +=
          u.prompt_cache_hit_tokens ??
          u.cache_read_input_tokens ??
          u.prompt_tokens_details?.cached_tokens ??
          0;
      }

      const ageMs = Date.now() - Math.max(st.mtimeMs, lastTs);
      let state: AgentState = "done";
      if (ageMs < 25_000 && lastEventType !== "terminal") {
        if (lastEventType === "reasoning") {
          state = "thinking";
        } else if (
          lastEventType === "user" ||
          lastEventType === "function_call" ||
          lastEventType === "function_call_result" ||
          pendingTools.size > 0 ||
          ageMs < 8_000
        ) {
          state = "running";
        }
      } else if (lastError && ageMs < 15 * 60_000) {
        state = "error";
      }

      // Close stale running tool badges if session is no longer active
      if (state !== "running" && state !== "thinking") {
        for (const s of steps) {
          if (s.status === "running") s.status = "done";
        }
      }

      const fallbackTitle = firstUserPrompt
        ? firstUserPrompt.slice(0, 44)
        : workspacePath
          ? `WorkBuddy · ${path.basename(workspacePath)}`
          : `WorkBuddy · ${decodeProjectDirName(parentDirName)}`;

      const lastTokPerSec = tpsSamples.length ? tpsSamples[tpsSamples.length - 1] : undefined;
      const avgTokPerSec = tpsSamples.length
        ? Math.round((tpsSamples.reduce((a, b) => a + b, 0) / tpsSamples.length) * 10) / 10
        : undefined;
      const peakTokPerSec = tpsSamples.length ? Math.max(...tpsSamples) : undefined;

      if (workspacePath) this.cwdMap.set(sessionId, workspacePath);
      this.sessionFileMap.set(sessionId, filePath);

      const cleanStep = lastError
        ? lastError.slice(0, 80)
        : state === "done" && (!currentStep || isRawNumericOrNoiseText(currentStep))
          ? aiTitle ?? "本轮任务完成"
          : currentStep && isRawNumericOrNoiseText(currentStep)
            ? aiTitle ?? "处理中"
            : currentStep;

      return {
        sessionId,
        filePath,
        title: aiTitle ?? fallbackTitle,
        workspacePath,
        model,
        state,
        currentStep: cleanStep,
        currentTool,
        startedAt: new Date(firstTs).toISOString(),
        updatedAt: new Date(Math.max(st.mtimeMs, lastTs)).toISOString(),
        sortMs: Math.max(st.mtimeMs, lastTs),
        outputTokens,
        inputTokens,
        cacheReadTokens,
        steps,
        toolCalls,
        lastTokPerSec,
        avgTokPerSec,
        peakTokPerSec,
        tokPerSecHistory: tpsSamples.slice(-20),
      };
    } catch {
      return null;
    }
  }

  private async listProjectSessions(nodeId: string): Promise<Array<{ sortMs: number; snapshot: AgentSessionSnapshot }>> {
    const projectsDir = path.join(this.homeDir, "projects");
    if (!fs.existsSync(projectsDir)) return [];

    const candidates: Array<{ filePath: string; mtimeMs: number }> = [];
    try {
      const dirs = await fsp.readdir(projectsDir, { withFileTypes: true });
      for (const d of dirs) {
        if (!d.isDirectory()) continue;
        const sub = path.join(projectsDir, d.name);
        try {
          const files = await fsp.readdir(sub, { withFileTypes: true });
          for (const f of files) {
            if (!f.isFile() || !f.name.endsWith(".jsonl")) continue;
            const fullPath = path.join(sub, f.name);
            try {
              const st = await fsp.stat(fullPath);
              if (st.size > 0) candidates.push({ filePath: fullPath, mtimeMs: st.mtimeMs });
            } catch {
              /* skip unreadable file */
            }
          }
        } catch {
          /* skip unreadable project subdir */
        }
      }
    } catch {
      return [];
    }

    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const top = candidates.slice(0, this.maxSessions);
    const version = this.readLaunchVersion();
    const out: Array<{ sortMs: number; snapshot: AgentSessionSnapshot }> = [];

    for (const item of top) {
      const parsed = await this.parseProjectJsonl(item.filePath, false);
      if (!parsed) continue;
      out.push({
        sortMs: parsed.sortMs,
        snapshot: {
          sessionId: parsed.sessionId,
          nodeId,
          adapterType: this.type,
          title: parsed.title,
          workspacePath: parsed.workspacePath,
          state: parsed.state,
          currentStep: parsed.currentStep,
          currentTool: parsed.currentTool,
          model: parsed.model,
          outputTokens: parsed.outputTokens || undefined,
          tokPerSec: parsed.state === "running" || parsed.state === "thinking" ? parsed.lastTokPerSec : undefined,
          startedAt: parsed.startedAt,
          updatedAt: parsed.updatedAt,
          metadata: {
            source: "projects-jsonl",
            version,
          },
        },
      });
    }
    return out;
  }

  async listSessions(nodeId: string): Promise<AgentSessionSnapshot[]> {
    const projectRecords = await this.listProjectSessions(nodeId);
    const seenIds = new Set(projectRecords.map((r) => r.snapshot.sessionId));
    const hasRealProjects = projectRecords.length > 0;
    const records = [...projectRecords];

    const sessionsDir = path.join(this.homeDir, "sessions");
    if (fs.existsSync(sessionsDir)) {
      try {
        const files = (await fsp.readdir(sessionsDir)).filter((f) => f.endsWith(".json"));
        const now = Date.now();

        for (const file of files) {
          const fullPath = path.join(sessionsDir, file);
          try {
            const st = await fsp.stat(fullPath);
            const raw = await fsp.readFile(fullPath, "utf8");
            const data = JSON.parse(raw) as WorkBuddySessionFile;
            const alive = isPidAlive(data.pid);
            const sessionId = data.sessionId ?? path.basename(file, ".json");
            if (seenIds.has(sessionId)) continue;

            // Hide stale CLI-host stub files once real desktop project JSONLs exist
            const isCliHostStub =
              Boolean(data.cwd && data.cwd.includes("__workbuddy_cli_host__")) ||
              sessionId.startsWith("interactive-");
            if (hasRealProjects && isCliHostStub && !alive) continue;

            const hbIso = toIso(data.lastHeartbeat ?? data.updatedAt, st.mtimeMs);
            const hbMs = Date.parse(hbIso);
            const recentHeartbeat = !Number.isNaN(hbMs) && now - hbMs < 120_000;

            let state: AgentState = "idle";
            if (alive && recentHeartbeat) {
              state = "running";
            } else if (alive) {
              state = "idle";
            } else {
              state = "done";
            }

            const workspaceName = data.cwd ? path.basename(data.cwd) : undefined;
            if (data.cwd) this.cwdMap.set(sessionId, data.cwd);

            records.push({
              sortMs: !Number.isNaN(hbMs) ? hbMs : st.mtimeMs,
              snapshot: {
                sessionId,
                nodeId,
                adapterType: this.type,
                title: workspaceName ? `WorkBuddy · ${workspaceName}` : `WorkBuddy ${sessionId.slice(0, 8)}`,
                workspacePath: data.cwd,
                state,
                summary: data.mode ? `Mode: ${data.mode}` : undefined,
                pid: data.pid,
                startedAt: toIso(data.startedAt, st.birthtimeMs),
                updatedAt: hbIso,
                metadata: {
                  kind: data.kind,
                  version: data.version,
                  pidAlive: alive,
                },
              },
            });
          } catch {
            // Skip invalid session json
          }
        }
      } catch {
        // Ignore sessions dir read errors
      }
    }

    records.sort((a, b) => b.sortMs - a.sortMs);
    return records.slice(0, this.maxSessions).map((r) => r.snapshot);
  }

  async getSessionDetail(nodeId: string, sessionId: string): Promise<SessionDetail | null> {
    let filePath = this.sessionFileMap.get(sessionId);
    if (!filePath || !fs.existsSync(filePath)) {
      await this.listProjectSessions(nodeId);
      filePath = this.sessionFileMap.get(sessionId);
    }
    if (!filePath || !fs.existsSync(filePath)) return null;

    const parsed = await this.parseProjectJsonl(filePath, true);
    if (!parsed) return null;

    const durationSec = Math.max(
      1,
      Math.round((Date.parse(parsed.updatedAt) - Date.parse(parsed.startedAt)) / 1000)
    );

    return {
      sessionId: parsed.sessionId,
      nodeId,
      adapterType: this.type,
      title: parsed.title,
      state: parsed.state,
      workspacePath: parsed.workspacePath,
      currentStep: parsed.currentStep,
      currentTool: parsed.currentTool,
      plan: [],
      steps: parsed.steps.slice(-200),
      metrics: {
        outputTokens: parsed.outputTokens,
        inputTokens: parsed.inputTokens,
        cacheReadTokens: parsed.cacheReadTokens || undefined,
        lastTokPerSec: parsed.lastTokPerSec,
        avgTokPerSec: parsed.avgTokPerSec,
        peakTokPerSec: parsed.peakTokPerSec,
        tokPerSecHistory: parsed.tokPerSecHistory,
        stepCount: parsed.steps.length,
        toolCalls: parsed.toolCalls,
        durationSec,
        model: parsed.model,
      },
      updatedAt: parsed.updatedAt,
      source: "workbuddy-jsonl",
    };
  }
}
