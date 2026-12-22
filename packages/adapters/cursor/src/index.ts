import { randomUUID } from "node:crypto";
import { dispatchCwd, ManagedRuns } from "@kivo/protocol";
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
  DispatchTaskRequest,
} from "@kivo/protocol";

const execFileAsync = promisify(execFile);

export interface CursorAdapterOptions {
  workspaceStorageDir?: string;
  cursorBin?: string;
  cursorAgentBin?: string;
  maxSessions?: number;
}

function defaultCursorStorageDir(): string {
  if (process.platform === "win32") {
    return path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "Cursor", "User", "workspaceStorage");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "Cursor", "User", "workspaceStorage");
  }
  return path.join(os.homedir(), ".config", "Cursor", "User", "workspaceStorage");
}

function fileUriToPath(uri: string): string {
  if (!uri.startsWith("file://")) return uri;
  try {
    let p = decodeURIComponent(new URL(uri).pathname);
    if (process.platform === "win32" && /^\/[a-zA-Z]:/.test(p)) {
      p = p.slice(1).replace(/\//g, "\\");
    }
    return p;
  } catch {
    return uri;
  }
}

async function resolveBinary(names: string[], explicit?: string, extraPaths: string[] = []): Promise<string | undefined> {
  if (explicit && fs.existsSync(explicit)) return explicit;
  for (const p of extraPaths) {
    if (p && fs.existsSync(p)) return p;
  }
  const cmd = process.platform === "win32" ? "where" : "which";
  for (const name of names) {
    try {
      const { stdout } = await execFileAsync(cmd, [name], { timeout: 2000, windowsHide: true });
      const hit = stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      if (hit) return hit;
    } catch {
      /* continue */
    }
  }
  return undefined;
}

export class CursorAdapter implements AgentAdapter {
  readonly type = "cursor" as const;
  readonly displayName = "Cursor";

  private readonly storageDir: string;
  private readonly explicitBin?: string;
  private readonly explicitAgentBin?: string;
  private readonly maxSessions: number;
  private readonly workspaceMap = new Map<string, string>();
  private readonly managedRuns = new ManagedRuns(this.type);
  hasActiveWork() { return this.managedRuns.active; }
  private cachedBin?: string | null;
  private cachedAgentBin?: string | null;

  constructor(options: CursorAdapterOptions = {}) {
    this.storageDir = options.workspaceStorageDir ?? process.env.KIVO_CURSOR_STORAGE ?? defaultCursorStorageDir();
    this.explicitBin = options.cursorBin ?? process.env.KIVO_CURSOR_BIN;
    this.explicitAgentBin = options.cursorAgentBin ?? process.env.KIVO_CURSOR_AGENT_BIN;
    this.maxSessions = options.maxSessions ?? 12;
  }

  private async getCursorBin(): Promise<string | undefined> {
    if (this.cachedBin !== undefined) return this.cachedBin ?? undefined;
    const extras =
      process.platform === "win32"
        ? [path.join(process.env.LOCALAPPDATA ?? "", "Programs", "cursor", "Cursor.exe")]
        : ["/Applications/Cursor.app/Contents/Resources/app/bin/cursor", "/usr/local/bin/cursor"];
    const found = await resolveBinary(["cursor"], this.explicitBin, extras);
    this.cachedBin = found ?? null;
    return found;
  }

  private async getCursorAgentBin(): Promise<string | undefined> {
    if (this.cachedAgentBin !== undefined) return this.cachedAgentBin ?? undefined;
    const found = await resolveBinary(["cursor-agent"], this.explicitAgentBin);
    this.cachedAgentBin = found ?? null;
    return found;
  }

  async discover(): Promise<AgentDiscoveryResult> {
    const [bin, agentBin] = await Promise.all([this.getCursorBin(), this.getCursorAgentBin()]);
    const hasStorage = fs.existsSync(this.storageDir);
    const installed = Boolean(bin || agentBin || hasStorage);
    const sessions = installed ? await this.listSessions("local-probe") : [];
    const running = sessions.some((s) => s.state === "running") || this.managedRuns.active;

    return {
      type: this.type,
      displayName: this.displayName,
      installed,
      running,
      installPath: agentBin ?? bin,
      dataDir: hasStorage ? this.storageDir : undefined,
      capabilities: {
        l1Watch: installed,
        l2Dispatch: Boolean(agentBin),
        workspaceDispatch: Boolean(agentBin),
        artifactCheck: Boolean(agentBin),
        l2Approve: false,
        l2Abort: Boolean(agentBin),
        l2FocusWindow: Boolean(bin),
      },
      notes: agentBin
        ? "Cursor + cursor-agent CLI ready (live workspace observer + headless dispatch)"
        : installed
          ? "Cursor workspace observer ready (supports focusing workspace windows)"
          : "Cursor not detected on this machine",
    };
  }

  async listSessions(nodeId: string): Promise<AgentSessionSnapshot[]> {
    const managed = this.managedRuns.snapshots(nodeId);
    if (!fs.existsSync(this.storageDir)) return managed;
    try {
      const entries = await fsp.readdir(this.storageDir, { withFileTypes: true });
      const items: Array<{ sortMs: number; snap: AgentSessionSnapshot }> = [];
      const now = Date.now();

      for (const e of entries) {
        if (!e.isDirectory()) continue;
        const dir = path.join(this.storageDir, e.name);
        const wsFile = path.join(dir, "workspace.json");
        if (!fs.existsSync(wsFile)) continue;
        try {
          const wsRaw = JSON.parse(await fsp.readFile(wsFile, "utf8")) as { folder?: string; workspace?: string };
          const uri = wsRaw.folder ?? wsRaw.workspace;
          if (!uri) continue;
          const wsPath = fileUriToPath(uri);
          const dbFile = path.join(dir, "state.vscdb");
          const stat = (await fsp.stat(dbFile).catch(() => null)) ?? (await fsp.stat(wsFile));
          const ageMs = now - stat.mtimeMs;
          const state: AgentState = ageMs < 90_000 ? "running" : ageMs < 15 * 60_000 ? "idle" : "idle";
          this.workspaceMap.set(e.name, wsPath);

          items.push({
            sortMs: stat.mtimeMs,
            snap: {
              sessionId: e.name,
              nodeId,
              adapterType: this.type,
              title: `Cursor · ${path.basename(wsPath) || wsPath}`,
              workspacePath: wsPath,
              state,
              currentStep: ageMs < 90_000 ? "工作区活跃中" : "最近打开的工作区",
              updatedAt: new Date(stat.mtimeMs).toISOString(),
            },
          });
        } catch {
          /* skip invalid workspace */
        }
      }

      items.sort((a, b) => b.sortMs - a.sortMs);
      return managed.concat(items.slice(0, this.maxSessions).map((x) => x.snap));
    } catch {
      return managed;
    }
  }

  async getSessionDetail(nodeId:string, sessionId:string) {
    return this.managedRuns.detail(nodeId,sessionId);
  }

  async getQuota(): Promise<AgentQuota | null> {
    return {
      adapterType: this.type,
      items: [],
      updatedAt: new Date().toISOString(),
      source: "cursor",
      note: "Cursor 用量与 Fast Request 额度请在 cursor.com/settings 查看。",
    };
  }

  async dispatchTask(req: DispatchTaskRequest, onSettled?: (session:AgentSessionSnapshot)=>void): Promise<{ sessionId: string; message?: string }> {
    const agentBin = await this.getCursorAgentBin();
    if (!agentBin) {
      throw new Error("未检测到 cursor-agent CLI（请先安装 Cursor CLI 后即可远程派活）");
    }
    const cwd = dispatchCwd(req.workspacePath);
    if (req.sessionId?.trim()) throw Error("Cursor 当前仅支持新建任务。");
    const sessionId = "cursor-dispatch-"+randomUUID();
    await this.managedRuns.launch(req, sessionId, agentBin, ["-p",req.prompt],cwd,{onSettled,hideOutput:true});
    return { sessionId, message: `Dispatched task to cursor-agent in ${cwd}` };
  }

  async abortSession(sessionId: string, runId?: string): Promise<void> {
    await this.managedRuns.stop(sessionId, runId);
  }

  async focusSession(sessionId: string): Promise<void> {
    const bin = await this.getCursorBin();
    const wsPath = this.workspaceMap.get(sessionId);
    if (!bin || !wsPath) return;
    const useShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(bin);
    const child = spawn(bin, [wsPath], {
      stdio: "ignore",
      detached: true,
      shell: useShell,
      windowsHide: true,
    });
    child.unref();
  }
}
