import { spawn } from "node:child_process";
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
} from "@kivo/protocol";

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

function isPidAlive(pid: number | undefined): boolean {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    // EPERM means process exists but owned by another user/elevation
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

function toIso(value: number | string | undefined, fallbackMs: number): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value > 1e12 ? value : value * 1000;
    return new Date(ms).toISOString();
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
  }
  return new Date(fallbackMs).toISOString();
}

export class WorkBuddyAdapter implements AgentAdapter {
  readonly type = "workbuddy" as const;
  readonly displayName = "WorkBuddy";
  private readonly homeDir: string;
  private readonly maxSessions: number;
  private readonly pidMap = new Map<string, number>();
  private readonly cwdMap = new Map<string, string>();

  constructor(options: WorkBuddyAdapterOptions = {}) {
    this.homeDir =
      options.workbuddyHome ??
      process.env.KIVO_WORKBUDDY_HOME ??
      path.join(os.homedir(), ".workbuddy");
    this.maxSessions = options.maxSessions ?? 15;
  }

  private findExecutable(): string | undefined {
    const candidates =
      process.platform === "win32"
        ? [
            path.join(process.env.LOCALAPPDATA ?? "", "Programs", "WorkBuddy", "WorkBuddy.exe"),
            path.join(process.env.LOCALAPPDATA ?? "", "WorkBuddy", "WorkBuddy.exe"),
            "C:\\Program Files\\WorkBuddy\\WorkBuddy.exe",
          ]
        : ["/Applications/WorkBuddy.app/Contents/MacOS/WorkBuddy"];
    return candidates.find((p) => p && fs.existsSync(p));
  }

  async discover(): Promise<AgentDiscoveryResult> {
    const hasHome = fs.existsSync(this.homeDir);
    const roamingDir = process.env.APPDATA
      ? path.join(process.env.APPDATA, "WorkBuddy")
      : undefined;
    const hasRoaming = Boolean(roamingDir && fs.existsSync(roamingDir));
    const exe = this.findExecutable();
    const installed = hasHome || hasRoaming || Boolean(exe);

    const sessions = installed ? await this.listSessions("local-probe") : [];
    const latestVersion = sessions.find((s) => typeof s.metadata?.version === "string")?.metadata
      ?.version as string | undefined;
    const running = sessions.some((s) => s.state === "running");

    return {
      type: this.type,
      displayName: this.displayName,
      installed,
      running,
      version: latestVersion,
      installPath: exe,
      dataDir: hasHome ? this.homeDir : roamingDir,
      capabilities: {
        l1Watch: installed,
        l2Dispatch: false,
        l2Approve: false,
        l2Abort: installed,
        l2FocusWindow: Boolean(exe),
      },
      notes: installed
        ? "Live PID + heartbeat session observer ready (supports abort, window focus & webhook hooks)"
        : "WorkBuddy directory not detected on this machine",
    };
  }

  async abortSession(sessionId: string): Promise<void> {
    const pid = this.pidMap.get(sessionId);
    if (!pid || !isPidAlive(pid)) return;
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* ignore if already exited or insufficient permission */
    }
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

  async listSessions(nodeId: string): Promise<AgentSessionSnapshot[]> {
    const sessionsDir = path.join(this.homeDir, "sessions");
    if (!fs.existsSync(sessionsDir)) return [];

    try {
      const files = (await fsp.readdir(sessionsDir)).filter((f) => f.endsWith(".json"));
      const records: Array<{ sortMs: number; snapshot: AgentSessionSnapshot }> = [];
      const now = Date.now();

      for (const file of files) {
        const fullPath = path.join(sessionsDir, file);
        try {
          const st = await fsp.stat(fullPath);
          const raw = await fsp.readFile(fullPath, "utf8");
          const data = JSON.parse(raw) as WorkBuddySessionFile;
          const alive = isPidAlive(data.pid);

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
          const sessionId = data.sessionId ?? path.basename(file, ".json");
          if (data.pid) this.pidMap.set(sessionId, data.pid);
          if (data.cwd) this.cwdMap.set(sessionId, data.cwd);

          records.push({
            sortMs: !Number.isNaN(hbMs) ? hbMs : st.mtimeMs,
            snapshot: {
              sessionId,
              nodeId,
              adapterType: this.type,
              title: workspaceName
                ? `WorkBuddy · ${workspaceName}`
                : `WorkBuddy ${sessionId.slice(0, 8)}`,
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

      records.sort((a, b) => b.sortMs - a.sortMs);
      return records.slice(0, this.maxSessions).map((r) => r.snapshot);
    } catch {
      return [];
    }
  }
}
