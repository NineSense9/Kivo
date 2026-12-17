import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  AgentAdapter,
  AgentDiscoveryResult,
  AgentSessionSnapshot,
  AgentState,
  DispatchTaskRequest,
} from "@kivo/protocol";

export interface CodexAdapterOptions {
  codexHome?: string;
  codexBin?: string;
  maxSessions?: number;
}

interface CodexIndexRecord {
  id?: string;
  thread_name?: string;
  updated_at?: string;
}

interface ManagedCodexRun {
  sessionId: string;
  title: string;
  workspacePath?: string;
  state: AgentState;
  startedAt: string;
  updatedAt: string;
  summary: string;
  child?: ChildProcess;
}

export class CodexAdapter implements AgentAdapter {
  readonly type = "codex" as const;
  readonly displayName = "Codex";
  private readonly codexHome: string;
  private readonly maxSessions: number;
  private readonly managedRuns = new Map<string, ManagedCodexRun>();
  private readonly opts: CodexAdapterOptions;

  constructor(options: CodexAdapterOptions = {}) {
    this.opts = options;
    this.codexHome = options.codexHome ?? process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex");
    this.maxSessions = options.maxSessions ?? 15;
  }

  private findCodexCli(): string | undefined {
    if (this.opts.codexBin && fs.existsSync(this.opts.codexBin)) return this.opts.codexBin;
    if (process.env.KIVO_CODEX_BIN && fs.existsSync(process.env.KIVO_CODEX_BIN)) {
      return process.env.KIVO_CODEX_BIN;
    }
    const pathDirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
    const names = process.platform === "win32" ? ["codex.exe", "codex.cmd"] : ["codex"];
    for (const dir of pathDirs) {
      for (const name of names) {
        const candidate = path.join(dir, name);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
    return undefined;
  }

  async discover(): Promise<AgentDiscoveryResult> {
    const hasHome = fs.existsSync(this.codexHome);
    const cli = this.findCodexCli();
    const petsDir = path.join(this.codexHome, "pets");
    const installed = hasHome || Boolean(cli);
    const sessions = installed ? await this.listSessions("local-probe") : [];
    const running = sessions.some((s) => s.state === "running");

    return {
      type: this.type,
      displayName: this.displayName,
      installed,
      running,
      installPath: cli,
      dataDir: hasHome ? this.codexHome : undefined,
      capabilities: {
        l1Watch: installed,
        l2Dispatch: Boolean(cli),
        l2Approve: false,
        l2Abort: true,
        l2FocusWindow: false,
      },
      notes: fs.existsSync(petsDir)
        ? `Codex home detected (includes pets dir for skin bridge)`
        : cli
          ? `Codex CLI detected at ${cli}`
          : "Codex local data directory detected (install codex CLI for L2 dispatch)",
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

    const indexPath = path.join(this.codexHome, "session_index.jsonl");
    if (!fs.existsSync(indexPath)) return results;

    try {
      const content = await fsp.readFile(indexPath, "utf8");
      const lines = content.split(/\r?\n/).filter((l) => l.trim().length > 0);
      const dedup = new Map<string, CodexIndexRecord>();

      // Keep latest occurrence per session ID.
      for (const line of lines.slice(-200)) {
        try {
          const parsed = JSON.parse(line) as CodexIndexRecord;
          if (parsed.id) {
            dedup.set(parsed.id, parsed);
          }
        } catch {
          // Ignore partial or malformed line
        }
      }

      const now = Date.now();
      const sorted = [...dedup.values()].sort((a, b) => {
        const ta = a.updated_at ? Date.parse(a.updated_at) : 0;
        const tb = b.updated_at ? Date.parse(b.updated_at) : 0;
        return tb - ta;
      });

      for (const rec of sorted.slice(0, this.maxSessions)) {
        const id = rec.id ?? "unknown";
        if (this.managedRuns.has(id)) continue;
        const ts = rec.updated_at ? Date.parse(rec.updated_at) : 0;
        const state: AgentState = ts > 0 && now - ts < 90_000 ? "running" : "idle";
        results.push({
          sessionId: id,
          nodeId,
          adapterType: this.type,
          title: rec.thread_name || `Codex ${id.slice(0, 8)}`,
          state,
          updatedAt: rec.updated_at ?? new Date().toISOString(),
          metadata: { source: "session_index.jsonl" },
        });
      }
    } catch {
      // Ignore read failures
    }

    return results.slice(0, this.maxSessions);
  }

  async dispatchTask(req: DispatchTaskRequest): Promise<{ sessionId: string; message?: string }> {
    const cli = this.findCodexCli();
    if (!cli) {
      throw new Error("Codex CLI not found on PATH. Set KIVO_CODEX_BIN to enable Codex dispatch.");
    }

    const sessionId = `kivo-codex-${crypto.randomUUID().slice(0, 8)}`;
    const cwd = req.workspacePath && fs.existsSync(req.workspacePath) ? req.workspacePath : process.cwd();
    const nowIso = new Date().toISOString();

    const child = spawn(cli, ["exec", req.prompt], {
      cwd,
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const record: ManagedCodexRun = {
      sessionId,
      title: req.title ?? req.prompt.slice(0, 48),
      workspacePath: cwd,
      state: "running",
      startedAt: nowIso,
      updatedAt: nowIso,
      summary: "Spawned via Kivo Codex adapter",
      child,
    };
    this.managedRuns.set(sessionId, record);

    child.stdout?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8").trim();
      if (text) {
        record.summary = text.slice(-240);
        record.updatedAt = new Date().toISOString();
      }
    });
    child.on("close", (code) => {
      record.state = code === 0 ? "done" : "error";
      record.updatedAt = new Date().toISOString();
      record.child = undefined;
    });
    child.on("error", (err) => {
      record.state = "error";
      record.summary = err.message;
      record.updatedAt = new Date().toISOString();
      record.child = undefined;
    });

    return { sessionId, message: `Spawned Codex task in ${cwd}` };
  }

  async abortSession(sessionId: string): Promise<void> {
    const run = this.managedRuns.get(sessionId);
    if (run?.child) {
      run.child.kill();
      run.state = "paused";
      run.summary = "Aborted by user via Kivo";
      run.updatedAt = new Date().toISOString();
    }
  }
}
