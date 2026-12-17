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
  private readonly opts: DshAdapterOptions;

  constructor(options: DshAdapterOptions = {}) {
    this.opts = options;
    this.maxSessions = options.maxSessions ?? 15;
  }

  private resolveBinary(): string | undefined {
    const candidates = [
      this.opts.dshBin,
      process.env.KIVO_DSH_BIN,
      "D:\\dsh\\dsh.cmd",
      path.join(os.homedir(), ".dsh", "dsh.cmd"),
      path.join(os.homedir(), ".dsh", "bin", "dsh"),
    ].filter((v): v is string => Boolean(v));

    return candidates.find((p) => fs.existsSync(p));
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

    return results.slice(0, this.maxSessions);
  }

  async dispatchTask(req: DispatchTaskRequest): Promise<{ sessionId: string; message?: string }> {
    const bin = this.resolveBinary();
    if (!bin) {
      throw new Error("DSH binary not found. Set KIVO_DSH_BIN to enable DSH task dispatch.");
    }

    const sessionId = `kivo-dsh-${crypto.randomUUID().slice(0, 8)}`;
    const cwd = req.workspacePath && fs.existsSync(req.workspacePath) ? req.workspacePath : process.cwd();
    const nowIso = new Date().toISOString();

    const child = spawn(bin, ["run", req.prompt], {
      cwd,
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const record: ManagedDshRun = {
      sessionId,
      title: req.title ?? req.prompt.slice(0, 48),
      workspacePath: cwd,
      state: "running",
      startedAt: nowIso,
      updatedAt: nowIso,
      summary: "Spawned via Kivo DSH adapter",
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

    return { sessionId, message: `Spawned DSH task in ${cwd}` };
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
