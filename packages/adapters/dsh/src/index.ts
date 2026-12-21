import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  AgentAdapter,
  AgentDiscoveryResult,
  AgentQuota,
  AgentSessionSnapshot,
  AgentState,
  DispatchTaskRequest,
  SessionDetail,
} from "@kivo/protocol";
import { parseDshEvents } from "./events.js";
import { readZstdTail } from "./zstd.js";

export { parseDshEvents } from "./events.js";

export interface DshAdapterOptions {
  dshBin?: string;
  sessionDirs?: string[];
  maxSessions?: number;
}

interface ManagedDshRun {
  sessionId: string;
  title: string;
  workspacePath?: string;
  state: AgentState;
  startedAt: string;
  updatedAt: string;
  summary: string;
  child?: ChildProcess;
}

function decodeDshWorkspaceSlug(slug: string): string {
  const trimmed = slug.replace(/^--+|--+$/g, "");
  if (/^[A-Za-z]-/.test(trimmed)) {
    return `${trimmed[0]}:\\${trimmed.slice(2).replace(/-/g, "\\")}`;
  }
  return trimmed;
}

export class DshAdapter implements AgentAdapter {
  readonly type = "dsh" as const;
  readonly displayName = "DeepSeek Harness (DSH)";
  private readonly maxSessions: number;
  private readonly managedRuns = new Map<string, ManagedDshRun>();
  private readonly lastKnown = new Map<string, AgentSessionSnapshot>();
  private readonly opts: DshAdapterOptions;

  constructor(options: DshAdapterOptions = {}) {
    this.opts = options;
    this.maxSessions = options.maxSessions ?? 15;
  }

  private resolveBinary(): string | undefined {
    const candidates: Array<string | undefined> = [
      this.opts.dshBin,
      process.env.KIVO_DSH_BIN,
      "D:\\dsh\\dsh.cmd",
      "C:\\dsh\\dsh.cmd",
      "E:\\dsh\\dsh.cmd",
      process.env.APPDATA ? path.join(process.env.APPDATA, "npm", "dsh.cmd") : undefined,
      path.join(os.homedir(), ".dsh", "dsh.cmd"),
      path.join(os.homedir(), ".dsh", "bin", "dsh"),
    ];
    for (const dir of (process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
      for (const name of process.platform === "win32" ? ["dsh.cmd", "dsh.exe"] : ["dsh"]) {
        candidates.push(path.join(dir, name));
      }
    }
    return candidates.find((p): p is string => typeof p === "string" && p.length > 0 && fs.existsSync(p));
  }

  private resolveSessionDirs(): string[] {
    const candidates = [
      ...(this.opts.sessionDirs ?? []),
      process.env.KIVO_DSH_HOME ? path.join(process.env.KIVO_DSH_HOME, "sessions") : undefined,
      "D:\\dsh\\home\\sessions",
      path.join(os.homedir(), ".dsh", "sessions"),
      path.join(os.homedir(), ".dsh", "home", "sessions"),
    ].filter((v): v is string => Boolean(v));

    return [...new Set(candidates.filter((p) => fs.existsSync(p)))];
  }

  async discover(): Promise<AgentDiscoveryResult> {
    const bin = this.resolveBinary();
    const sessionDirs = this.resolveSessionDirs();
    const dotDsh = path.join(os.homedir(), ".dsh");
    const installed = Boolean(bin || sessionDirs.length > 0 || fs.existsSync(dotDsh));
    const sessions = installed ? await this.listSessions("local-probe") : [];
    const running = sessions.some((s) => s.state === "running");

    return {
      type: this.type,
      displayName: this.displayName,
      installed,
      running,
      installPath: bin,
      dataDir: sessionDirs[0] ?? (fs.existsSync(dotDsh) ? dotDsh : undefined),
      capabilities: {
        l1Watch: installed,
        l2Dispatch: Boolean(bin),
        l2Approve: false,
        l2Abort: true,
        l2FocusWindow: false,
      },
      notes: bin
        ? `Ready via ${bin}`
        : "DSH data directory found; set KIVO_DSH_BIN for CLI task dispatch",
    };
  }

  async listSessions(nodeId: string): Promise<AgentSessionSnapshot[]> {
    const results: AgentSessionSnapshot[] = [];

    for (const run of this.managedRuns.values()) {
      results.push({
        sessionId: run.sessionId,
        nodeId,
        adapterType: this.type,
        title: run.title,
        workspacePath: run.workspacePath,
        state: run.state,
        summary: run.summary,
        pid: run.child?.pid,
        startedAt: run.startedAt,
        updatedAt: run.updatedAt,
        metadata: { managedByKivo: true },
      });
    }

    const dirs = this.resolveSessionDirs();
    const now = Date.now();
    const discovered: Array<{ mtimeMs: number; snapshot: AgentSessionSnapshot }> = [];

    for (const root of dirs) {
      let workspaces: fs.Dirent[];
      try {
        workspaces = await fsp.readdir(root, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const ws of workspaces) {
        if (!ws.isDirectory()) continue;
        const wsPath = path.join(root, ws.name);
        let children: fs.Dirent[];
        try {
          children = await fsp.readdir(wsPath, { withFileTypes: true });
        } catch {
          continue;
        }

        for (const child of children) {
          if (!child.isDirectory()) continue;
          const sessDir = path.join(wsPath, child.name);
          try {
            const st = await fsp.stat(sessDir);
            let latestMtime = st.mtimeMs;
            const innerFiles = await fsp.readdir(sessDir);
            for (const file of innerFiles) {
              const fst = await fsp.stat(path.join(sessDir, file));
              if (fst.mtimeMs > latestMtime) latestMtime = fst.mtimeMs;
            }
            const state: AgentState = now - latestMtime < 90_000 ? "running" : "idle";
            discovered.push({
              mtimeMs: latestMtime,
              snapshot: {
                sessionId: child.name,
                nodeId,
                adapterType: this.type,
                title: `DSH · ${child.name.slice(0, 24)}`,
                workspacePath: decodeDshWorkspaceSlug(ws.name),
                state,
                updatedAt: new Date(latestMtime).toISOString(),
                metadata: { sessionDir: sessDir },
              },
            });
          } catch {
            // Skip unreadable entry
          }
        }
      }
    }

    discovered.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const item of discovered.slice(0, this.maxSessions)) {
      if (!this.managedRuns.has(item.snapshot.sessionId)) {
        results.push(item.snapshot);
      }
    }

    const final = results.slice(0, this.maxSessions);
    await Promise.all(
      final
        .filter((s) => typeof s.metadata?.sessionDir === "string")
        .slice(0, 4)
        .map(async (s) => {
          const parsed = await this.loadEvents(String(s.metadata?.sessionDir), s.state === "running");
          if (!parsed) return;
          s.currentStep = parsed.currentStep;
          s.currentTool = parsed.currentTool;
          s.model = parsed.metrics.model;
          s.outputTokens = parsed.metrics.outputTokens || undefined;
          if (s.state === "running") s.tokPerSec = parsed.metrics.lastTokPerSec;
        })
    );
    for (const s of final) this.lastKnown.set(s.sessionId, s);
    return final;
  }

  private async loadEvents(sessionDir: string, running: boolean) {
    const file = path.join(sessionDir, "session.v4.jsonl.zstd");
    if (!fs.existsSync(file)) return null;
    try {
      const text = await readZstdTail(file, 3 * 1024 * 1024);
      if (!text) return null;
      return parseDshEvents(text, { running });
    } catch {
      return null;
    }
  }

  async getSessionDetail(nodeId: string, sessionId: string): Promise<SessionDetail | null> {
    const known = this.lastKnown.get(sessionId);
    const managed = this.managedRuns.get(sessionId);
    if (managed) {
      return {
        sessionId,
        nodeId,
        adapterType: this.type,
        title: managed.title,
        state: managed.state,
        workspacePath: managed.workspacePath,
        currentStep: managed.summary,
        plan: [],
        steps: [
          { id: "m0", kind: "user", title: "Kivo 派发任务", detail: managed.title, status: "done", startedAt: managed.startedAt },
          { id: "m1", kind: "tool", tool: "dsh run", title: "DSH 执行中", detail: managed.summary, status: managed.state === "running" ? "running" : managed.state === "error" ? "error" : "done", startedAt: managed.startedAt },
        ],
        metrics: { outputTokens: 0, inputTokens: 0, tokPerSecHistory: [], stepCount: 2, toolCalls: 1, durationSec: Math.round((Date.parse(managed.updatedAt) - Date.parse(managed.startedAt)) / 1000) },
        updatedAt: managed.updatedAt,
        source: "kivo-managed",
      };
    }
    const dir = typeof known?.metadata?.sessionDir === "string" ? known.metadata.sessionDir : undefined;
    if (!dir) return null;
    const parsed = await this.loadEvents(dir, known?.state === "running");
    if (!parsed) return null;
    return {
      sessionId,
      nodeId,
      adapterType: this.type,
      title: known?.title ?? sessionId,
      state: known?.state ?? "idle",
      workspacePath: known?.workspacePath ?? parsed.workspacePath,
      currentStep: parsed.currentStep,
      plan: [],
      steps: parsed.steps,
      metrics: parsed.metrics,
      updatedAt: known?.updatedAt ?? new Date().toISOString(),
      source: "dsh-session-log",
    };
  }

  async dispatchTask(req: DispatchTaskRequest): Promise<{ sessionId: string; message?: string }> {
    const bin = this.resolveBinary();
    if (!bin) {
      throw new Error("DSH binary not found. Set KIVO_DSH_BIN to enable DSH task dispatch.");
    }

    const resumeId = req.sessionId?.trim();
    const sessionId = resumeId || `kivo-dsh-${crypto.randomUUID().slice(0, 8)}`;
    const cwd = req.workspacePath && fs.existsSync(req.workspacePath) ? req.workspacePath : process.cwd();
    const nowIso = new Date().toISOString();

    const args = resumeId
      ? ["--profile", "headless", "--json", "--session-id", resumeId, "-"]
      : ["--profile", "headless", "--json", "-"];

    const child = spawn(bin, args, {
      cwd,
      shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(bin),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    child.stdin?.end(req.prompt, "utf8");

    const record: ManagedDshRun = {
      sessionId,
      title: req.title ?? this.lastKnown.get(sessionId)?.title ?? req.prompt.slice(0, 48),
      workspacePath: cwd,
      state: "running",
      startedAt: nowIso,
      updatedAt: nowIso,
      summary: resumeId ? "正在原 DSH 会话中继续执行追问" : "Spawned via Kivo DSH adapter",
      child,
    };
    this.managedRuns.set(sessionId, record);

    let outputTail = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      outputTail = (outputTail + chunk.toString("utf8")).slice(-400);
      record.summary = outputTail.trim().split(/\r?\n/).slice(-2).join(" ");
      record.updatedAt = new Date().toISOString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      outputTail = (outputTail + chunk.toString("utf8")).slice(-400);
      record.updatedAt = new Date().toISOString();
    });
    child.on("close", (code) => {
      record.state = code === 0 ? "done" : "error";
      record.updatedAt = new Date().toISOString();
      if (!record.summary) {
        record.summary = `Exited with code ${code ?? -1}`;
      }
      record.child = undefined;
    });
    child.on("error", (err) => {
      record.state = "error";
      record.summary = err.message;
      record.updatedAt = new Date().toISOString();
      record.child = undefined;
    });

    return {
      sessionId,
      message: resumeId ? "已向原 DSH 会话发送追问" : `已在 ${cwd} 启动 DSH 任务`,
    };
  }

  async getQuota(): Promise<AgentQuota | null> {
    const now = new Date().toISOString();
    if (process.env.KIVO_DSH_BALANCE === "off") {
      return { adapterType: this.type, items: [], updatedAt: now, source: "deepseek balance", note: "已通过 KIVO_DSH_BALANCE=off 关闭余额查询" };
    }
    // Use the key DSH itself is configured with; it is only sent to api.deepseek.com.
    let key = process.env.DEEPSEEK_API_KEY;
    if (!key) {
      try {
        const raw = await fsp.readFile(path.join(os.homedir(), ".dsh", ".credentials.yaml"), "utf8");
        const m = raw.match(/^\s*DEEPSEEK_API_KEY\s*:\s*["']?([^"'\s#]+)/m);
        key = m?.[1];
      } catch {
        key = undefined;
      }
    }
    if (!key) {
      return { adapterType: this.type, items: [], updatedAt: now, source: "deepseek balance", note: "未找到 DSH 的 DeepSeek API Key，无法查询余额" };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch("https://api.deepseek.com/user/balance", {
        headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`DeepSeek 返回 HTTP ${res.status}`);
      const data = (await res.json()) as {
        is_available?: boolean;
        balance_infos?: Array<{ currency?: string; total_balance?: string; granted_balance?: string; topped_up_balance?: string }>;
      };
      const items: AgentQuota["items"] = (data.balance_infos ?? []).map((b) => ({
        label: `账户余额 (${b.currency ?? ""})`,
        remaining: Number(b.total_balance ?? 0),
        unit: b.currency === "CNY" ? "¥" : b.currency === "USD" ? "$" : (b.currency ?? ""),
        note: `充值 ${b.topped_up_balance ?? "0"} · 赠送 ${b.granted_balance ?? "0"}`,
      }));
      return {
        adapterType: this.type,
        plan: data.is_available === false ? "余额不足" : "DeepSeek API",
        items,
        updatedAt: now,
        source: "deepseek balance",
      };
    } catch (err) {
      return { adapterType: this.type, items: [], updatedAt: now, source: "deepseek balance", error: err instanceof Error ? err.message : String(err) };
    } finally {
      clearTimeout(timer);
    }
  }

  async abortSession(sessionId: string): Promise<void> {
    const run = this.managedRuns.get(sessionId);
    if (!run?.child || !run.child.kill()) throw new Error("No managed process accepted the stop request");
    run.state = "paused";
    run.summary = "Aborted by user via Kivo";
    run.updatedAt = new Date().toISOString();
  }
}
