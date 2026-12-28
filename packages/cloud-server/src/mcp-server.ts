import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import fsp from "node:fs/promises";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  AgentAdapterType,
  DispatchTaskRequest,
  DispatchTaskResult,
  MachineNode,
  PendingApproval,
  PolicyConfig,
} from "@kivo/protocol";
import { sanitizeDropFileName, type InboxFileReceipt } from "./outbox.js";

let cachedMcpVersion: string | undefined;
export function resolveKivoMcpServerVersion(): string {
  const envVer = process.env.KIVO_APP_VERSION?.trim();
  if (envVer) return envVer;
  if (cachedMcpVersion) return cachedMcpVersion;
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    for (const rel of ["apps/desktop-pet/package.json", "package.json"]) {
      const candidate = path.join(dir, rel);
      try {
        if (!fs.existsSync(candidate)) continue;
        const pkg = JSON.parse(fs.readFileSync(candidate, "utf8")) as { name?: string; version?: string };
        if (
          typeof pkg?.version === "string" &&
          pkg.version.trim() &&
          (pkg.name === "@kivo/desktop-pet" || pkg.name === "kivo")
        ) {
          cachedMcpVersion = pkg.version.trim();
          return cachedMcpVersion;
        }
      } catch {
        /* ignore */
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return "0.8.8";
}

export type McpClientAgent = "codex" | "claude-code" | "antigravity" | "cursor";
export const MCP_CLIENT_AGENTS: McpClientAgent[] = ["codex", "claude-code", "antigravity", "cursor"];

export interface McpAgentTokenEntry {
  agent: McpClientAgent;
  token: string;
  createdAt: string;
  lastUsedAt?: string;
  revoked: boolean;
}

export interface McpServerConfig {
  enabled: boolean;
  maxConcurrent: number;
  maxDaily: number;
  tokens: Record<McpClientAgent, McpAgentTokenEntry>;
}

export interface McpTaskState {
  taskId: string;
  kind: "subtask" | "pull" | "push";
  callerAgent: McpClientAgent;
  targetNodeId: string;
  targetNodeName: string;
  adapterType?: AgentAdapterType;
  status: "waiting_approval" | "running" | "completed" | "failed" | "denied";
  approvalId?: string;
  requestId?: string;
  sessionId?: string;
  currentStep?: string;
  summary?: string;
  localPath?: string;
  sha256?: string;
  bytes?: number;
  error?: string;
  createdAt: number;
  updatedAt: number;
}

export interface KivoMcpDeps {
  configFilePath?: string;
  downloadsRoot?: string;
  getPort: () => number;
  getLocalNodeId: () => string | undefined;
  getLocalPolicyMode: () => PolicyConfig["mode"];
  getTargetPolicyMode: (nodeId: string) => PolicyConfig["mode"];
  listNodes: () => MachineNode[];
  getAuthorizedRoots: (nodeId: string, force?: boolean) => Promise<Array<{ rootId: string; dir: string }>>;
  searchAuthorizedRoot: (
    nodeId: string,
    params: { rootId: string; query?: string; extensions?: string[]; limit?: number },
  ) => Promise<{
    rootId: string;
    rootDir: string;
    items: Array<{ relPath: string; name: string; bytes: number; modifiedAt: string }>;
    truncated: boolean;
  }>;
  readAuthorizedChunk: (
    nodeId: string,
    params: { rootId: string; relPath: string; offset: number; length: number },
  ) => Promise<{
    name: string;
    relPath: string;
    totalBytes: number;
    offset: number;
    chunkBase64: string;
    eof: boolean;
    sha256?: string;
  }>;
  pushFileToPeer: (nodeId: string, localPath: string) => Promise<InboxFileReceipt>;
  dispatchSubtask: (req: DispatchTaskRequest) => Promise<DispatchTaskResult>;
  hasLocalInboundMcpWork: () => Promise<{ active: boolean; count: number; sessions: string[] }>;
  createLocalApproval: (params: {
    title: string;
    detail: string;
    targetNodeId: string;
    adapterType?: AgentAdapterType;
    targetPath?: string;
  }) => PendingApproval;
}

function generateMcpToken(agent: McpClientAgent): string {
  return `kivo_mcp_${agent.replace(/[^a-z]/g, "")}_${crypto.randomBytes(24).toString("base64url")}`;
}

function isLoopback(addr?: string): boolean {
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export const MCP_PHASE1_TOOLS = [
  {
    name: "kivo_list_peers",
    description:
      "列出当前 Kivo 对等网络中的所有关联电脑（在线状态、可用 Coding Agent 忙闲状态、以及对方已授权共享的目录列表）。纯内存/缓存读取，毫秒级返回。",
    inputSchema: {
      type: "object",
      properties: {
        refreshRoots: {
          type: "boolean",
          description: "是否强制刷新各在线关联设备的最新已授权目录列表（默认使用 15 秒热缓存）",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "kivo_search_peer_files",
    description: "在指定关联电脑的已授权共享目录内搜索文件元数据（文件名、相对路径、大小、修改时间），不会访问未授权路径。",
    inputSchema: {
      type: "object",
      properties: {
        node: { type: "string", description: "目标电脑的设备名称（如 NineSense / Theresa）或 nodeId" },
        rootId: { type: "string", description: "目标已授权目录的 rootId（若目标电脑仅有 1 个授权目录可省略）" },
        query: { type: "string", description: "可选的文件名或相对路径子串过滤" },
        extensions: {
          type: "array",
          items: { type: "string" },
          description: "可选扩展名过滤，例如 [\"md\", \"ts\", \"pdf\"]",
        },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "返回条数上限（默认 40）" },
      },
      required: ["node"],
      additionalProperties: false,
    },
  },
  {
    name: "kivo_pull_peer_file",
    description:
      "将关联电脑已授权目录中的指定文件经 SHA-256 完整性校验拉取到本机 Downloads/Kivo 目录，并返回本机绝对路径供直接读取。",
    inputSchema: {
      type: "object",
      properties: {
        node: { type: "string", description: "目标电脑的设备名称或 nodeId" },
        rootId: { type: "string", description: "已授权目录的 rootId（若该设备仅有 1 个授权目录可省略）" },
        relPath: { type: "string", description: "相对于授权根目录的文件路径（由 kivo_search_peer_files 返回）" },
        waitSeconds: {
          type: "number",
          minimum: 1,
          maximum: 25,
          description: "若目标设备需要人工审批，最多等待的秒数（默认 10 秒，超时返回 taskId 绝不卡死）",
        },
      },
      required: ["node", "relPath"],
      additionalProperties: false,
    },
  },
  {
    name: "kivo_push_file_to_peer",
    description: "将本机文件经发件箱与 SHA-256 校验投递至关联电脑的 Downloads/Kivo 目录，并在对方桌宠弹出接收提醒。",
    inputSchema: {
      type: "object",
      properties: {
        node: { type: "string", description: "接收方关联电脑的设备名称或 nodeId" },
        localPath: { type: "string", description: "本机要投递的文件绝对路径" },
        waitSeconds: {
          type: "number",
          minimum: 1,
          maximum: 25,
          description: "若需要人工审批，最多等待的秒数（默认 10 秒，上限 25 秒）",
        },
      },
      required: ["node", "localPath"],
      additionalProperties: false,
    },
  },
  {
    name: "kivo_dispatch_subtask",
    description:
      "向关联电脑上的指定 Coding Agent（codex / claude-code / antigravity / dsh）派发后台跨机子任务。最多等待 waitSeconds（默认 10 秒，上限 25 秒）；若仍在运行则立即返回 taskId，后续用 kivo_await_subtask 查询或等待结果。",
    inputSchema: {
      type: "object",
      properties: {
        node: { type: "string", description: "目标关联电脑的设备名称或 nodeId" },
        agent: {
          type: "string",
          enum: ["codex", "claude-code", "antigravity", "dsh"],
          description: "目标电脑上要调用的 Coding Agent",
        },
        prompt: { type: "string", description: "清晰的跨机子任务指令" },
        workspacePath: { type: "string", description: "可选：目标电脑上的工作目录绝对路径" },
        waitSeconds: {
          type: "number",
          minimum: 1,
          maximum: 25,
          description: "本次同步快等秒数（默认 10，最大 25，避免触发客户端 60 秒 MCP 超时）",
        },
      },
      required: ["node", "agent", "prompt"],
      additionalProperties: false,
    },
  },
  {
    name: "kivo_await_subtask",
    description: "查询或等待之前通过 MCP 发起的跨机子任务 / 审批文件传输（最多等待 waitSeconds 秒，默认 10 秒，上限 25 秒）。",
    inputSchema: {
      type: "object",
      properties: {
        taskId: { type: "string", description: "kivo_dispatch_subtask / pull / push 返回的 taskId" },
        waitSeconds: { type: "number", minimum: 0, maximum: 25, description: "最多等待秒数（0 表示立即返回当前快照）" },
      },
      required: ["taskId"],
      additionalProperties: false,
    },
  },
] as const;

export class KivoMcpController {
  private readonly storePath?: string;
  private readonly downloadsRoot: string;
  private readonly deps: KivoMcpDeps;
  private readonly events = new EventEmitter();
  private config: McpServerConfig;
  private readonly tasks = new Map<string, McpTaskState>();
  private readonly approvalToTask = new Map<string, { taskId: string; runApproved: () => Promise<void> }>();
  private readonly rootsCache = new Map<string, { at: number; roots: Array<{ rootId: string; dir: string }> }>();
  private dailyDate = todayKey();
  private dailySubtaskCount = 0;
  private oneTimeLoopOverrides = 0;

  constructor(deps: KivoMcpDeps) {
    this.deps = deps;
    this.events.setMaxListeners(100);
    this.storePath = deps.configFilePath
      ? path.join(path.dirname(deps.configFilePath), "mcp-server-v1.json")
      : undefined;
    this.downloadsRoot = deps.downloadsRoot ?? path.join(os.homedir(), "Downloads", "Kivo");
    this.config = this.loadOrInitConfig();
  }

  private loadOrInitConfig(): McpServerConfig {
    const nowIso = new Date().toISOString();
    const freshTokens = () =>
      Object.fromEntries(
        MCP_CLIENT_AGENTS.map((agent) => [
          agent,
          { agent, token: generateMcpToken(agent), createdAt: nowIso, revoked: false } satisfies McpAgentTokenEntry,
        ]),
      ) as Record<McpClientAgent, McpAgentTokenEntry>;

    if (this.storePath && fs.existsSync(this.storePath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.storePath, "utf8")) as Partial<McpServerConfig>;
        const base = freshTokens();
        for (const ag of MCP_CLIENT_AGENTS) {
          const saved = raw.tokens?.[ag];
          if (saved && typeof saved.token === "string" && saved.token.length >= 20) {
            base[ag] = {
              agent: ag,
              token: saved.token,
              createdAt: saved.createdAt || nowIso,
              lastUsedAt: saved.lastUsedAt,
              revoked: Boolean(saved.revoked),
            };
          }
        }
        return {
          enabled: Boolean(raw.enabled), // default false!
          maxConcurrent: Math.max(1, Math.min(10, Number(raw.maxConcurrent ?? 2) || 2)),
          maxDaily: Math.max(1, Math.min(500, Number(raw.maxDaily ?? 30) || 30)),
          tokens: base,
        };
      } catch {
        /* re-init */
      }
    }

    const initial: McpServerConfig = {
      enabled: false,
      maxConcurrent: 2,
      maxDaily: 30,
      tokens: freshTokens(),
    };
    this.persistConfig(initial);
    return initial;
  }

  private persistConfig(cfg = this.config): void {
    if (!this.storePath) return;
    try {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true, mode: 0o700 });
      const tmp = `${this.storePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.storePath);
    } catch {
      /* best effort */
    }
  }

  getStatus(includePlainTokens = false) {
    this.rolloverDay();
    const port = this.deps.getPort();
    const baseEndpoint = `http://127.0.0.1:${port}/mcp`;
    const activeCount = this.countActiveSubtasks();
    return {
      enabled: this.config.enabled,
      endpoint: baseEndpoint,
      maxConcurrent: this.config.maxConcurrent,
      maxDaily: this.config.maxDaily,
      activeSubtasks: activeCount,
      dailySubtasksUsed: this.dailySubtaskCount,
      oneTimeLoopOverrides: this.oneTimeLoopOverrides,
      agents: Object.fromEntries(
        MCP_CLIENT_AGENTS.map((ag) => {
          const entry = this.config.tokens[ag];
          return [
            ag,
            {
              agent: ag,
              revoked: entry.revoked,
              createdAt: entry.createdAt,
              lastUsedAt: entry.lastUsedAt,
              tokenPreview: `${entry.token.slice(0, 14)}…${entry.token.slice(-4)}`,
              ...(includePlainTokens && !entry.revoked
                ? {
                    token: entry.token,
                    agentUrl: `${baseEndpoint}/${entry.token}`,
                  }
                : {}),
            },
          ];
        }),
      ),
      recentTasks: [...this.tasks.values()]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 20),
    };
  }

  updateConfig(patch: { enabled?: boolean; maxConcurrent?: number; maxDaily?: number; grantOneTimeLoopOverride?: boolean }) {
    if (typeof patch.enabled === "boolean") this.config.enabled = patch.enabled;
    if (typeof patch.maxConcurrent === "number" && Number.isFinite(patch.maxConcurrent)) {
      this.config.maxConcurrent = Math.max(1, Math.min(10, Math.floor(patch.maxConcurrent)));
    }
    if (typeof patch.maxDaily === "number" && Number.isFinite(patch.maxDaily)) {
      this.config.maxDaily = Math.max(1, Math.min(500, Math.floor(patch.maxDaily)));
    }
    if (patch.grantOneTimeLoopOverride === true) {
      this.oneTimeLoopOverrides = Math.min(5, this.oneTimeLoopOverrides + 1);
    }
    this.persistConfig();
    return this.getStatus(true);
  }

  rotateOrRevokeToken(agent: McpClientAgent, action: "rotate" | "revoke" | "restore") {
    if (!MCP_CLIENT_AGENTS.includes(agent)) throw new Error("未知 Agent 类型");
    const cur = this.config.tokens[agent];
    if (action === "revoke") {
      cur.revoked = true;
    } else if (action === "restore") {
      cur.revoked = false;
    } else {
      this.config.tokens[agent] = {
        agent,
        token: generateMcpToken(agent),
        createdAt: new Date().toISOString(),
        revoked: false,
      };
    }
    this.persistConfig();
    return this.getStatus(true);
  }

  /** Called by KivoCloudServer whenever any node snapshot or approval state updates. */
  notifyClusterActivity(): void {
    let changed = false;
    const nodes = this.deps.listNodes();
    for (const task of this.tasks.values()) {
      if (task.kind !== "subtask" || (task.status !== "running" && task.status !== "waiting_approval")) continue;
      const node = nodes.find((n) => n.nodeId === task.targetNodeId);
      if (!node) continue;
      if (task.approvalId && task.status === "waiting_approval") {
        const apr = node.pendingApprovals.find((a) => a.approvalId === task.approvalId);
        if (apr?.status === "denied" || apr?.status === "expired") {
          task.status = "denied";
          task.error = "用户在审批中心拒绝或审批已超时";
          task.updatedAt = Date.now();
          changed = true;
          continue;
        }
        if (apr?.status === "approved") {
          task.status = "running";
          if (apr.sessionId) task.sessionId = apr.sessionId;
          task.updatedAt = Date.now();
          changed = true;
        }
      }
      if (task.sessionId) {
        const sess = node.sessions.find((s) => s.adapterType === task.adapterType && s.sessionId === task.sessionId);
        if (sess) {
          task.currentStep = sess.currentStep || sess.summary;
          if (sess.state === "done" || sess.state === "idle") {
            task.status = "completed";
            task.summary = sess.currentStep || sess.summary || sess.title || "子任务执行完成";
            task.updatedAt = Date.now();
            changed = true;
          } else if (sess.state === "error") {
            task.status = "failed";
            task.error = sess.currentStep || sess.summary || "远端 Agent 执行出错";
            task.updatedAt = Date.now();
            changed = true;
          }
        }
      }
    }
    if (changed) this.events.emit("task_update");
  }

  /** Called when a local control-plane approval created for MCP pull/push is resolved by the user. */
  async handleApprovalResolved(approvalId: string, allow: boolean): Promise<boolean> {
    const entry = this.approvalToTask.get(approvalId);
    if (!entry) return false;
    this.approvalToTask.delete(approvalId);
    const task = this.tasks.get(entry.taskId);
    if (!task) return true;
    if (!allow) {
      task.status = "denied";
      task.error = "用户在 Kivo 审批中心拒绝了本次 MCP 操作";
      task.updatedAt = Date.now();
      this.events.emit("task_update");
      return true;
    }
    task.status = "running";
    task.updatedAt = Date.now();
    this.events.emit("task_update");
    await entry.runApproved();
    this.events.emit("task_update");
    return true;
  }

  private rolloverDay() {
    const nowDay = todayKey();
    if (nowDay !== this.dailyDate) {
      this.dailyDate = nowDay;
      this.dailySubtaskCount = 0;
    }
  }

  private countActiveSubtasks(): number {
    let n = 0;
    for (const t of this.tasks.values()) {
      if (t.kind === "subtask" && (t.status === "running" || t.status === "waiting_approval")) {
        n++;
      }
    }
    return n;
  }

  private rememberTask(task: McpTaskState) {
    if (this.tasks.size >= 200) {
      const oldest = [...this.tasks.values()].sort((a, b) => a.updatedAt - b.updatedAt)[0];
      if (oldest) this.tasks.delete(oldest.taskId);
    }
    this.tasks.set(task.taskId, task);
  }

  private waitForTaskSettlement(taskId: string, waitSeconds: number): Promise<McpTaskState | undefined> {
    const ms = Math.min(25_000, Math.max(0, Math.round(waitSeconds * 1000)));
    const cur = this.tasks.get(taskId);
    if (!cur || ms === 0 || (cur.status !== "running" && cur.status !== "waiting_approval")) {
      return Promise.resolve(cur);
    }
    return new Promise((resolve) => {
      let timer: NodeJS.Timeout | undefined;
      const check = () => {
        const latest = this.tasks.get(taskId);
        if (!latest || (latest.status !== "running" && latest.status !== "waiting_approval")) {
          cleanup();
          resolve(latest);
        }
      };
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        this.events.off("task_update", check);
      };
      this.events.on("task_update", check);
      timer = setTimeout(() => {
        cleanup();
        resolve(this.tasks.get(taskId));
      }, ms);
      timer.unref?.();
    });
  }

  private authenticateRequest(req: http.IncomingMessage, url: URL): { ok: true; agent: McpClientAgent } | { ok: false; status: number; message: string } {
    if (!isLoopback(req.socket.remoteAddress)) {
      return { ok: false, status: 403, message: "Kivo MCP endpoint strictly accepts loopback (127.0.0.1) connections only" };
    }
    // Block browser cross-origin requests (DNS rebinding / CSRF protection)
    if (req.headers.origin) {
      return { ok: false, status: 403, message: "Browser Origin headers are not permitted on local MCP endpoint" };
    }
    if (!this.config.enabled) {
      return { ok: false, status: 503, message: "Kivo 本地 MCP 服务当前处于关闭状态，请在 Kivo「Skill Hub -> MCP 服务互通」中开启" };
    }

    let rawToken = "";
    const authHeader = String(req.headers.authorization ?? "");
    if (/^Bearer\s+/i.test(authHeader)) {
      rawToken = authHeader.replace(/^Bearer\s+/i, "").trim();
    } else if (url.pathname.startsWith("/mcp/")) {
      rawToken = decodeURIComponent(url.pathname.slice("/mcp/".length)).split("/")[0]?.trim() || "";
    } else if (url.searchParams.get("token")) {
      rawToken = String(url.searchParams.get("token") || "").trim();
    }

    if (!rawToken) {
      return { ok: false, status: 401, message: "Missing Kivo per-agent MCP token" };
    }

    for (const ag of MCP_CLIENT_AGENTS) {
      const entry = this.config.tokens[ag];
      if (!entry.revoked && entry.token.length === rawToken.length) {
        const match = crypto.timingSafeEqual(Buffer.from(entry.token, "utf8"), Buffer.from(rawToken, "utf8"));
        if (match) {
          entry.lastUsedAt = new Date().toISOString();
          return { ok: true, agent: ag };
        }
      }
    }
    return { ok: false, status: 401, message: "Invalid or revoked Kivo MCP token" };
  }

  private resolveTargetNode(query: string): MachineNode {
    const q = String(query || "").trim().toLowerCase();
    if (!q) throw new Error("请指定目标关联设备名称或 nodeId");
    const nodes = this.deps.listNodes();
    const exact = nodes.find((n) => n.nodeId.toLowerCase() === q || n.displayName.toLowerCase() === q);
    if (exact) return exact;
    const partial = nodes.filter((n) => n.displayName.toLowerCase().includes(q) || n.nodeId.toLowerCase().includes(q));
    if (partial.length === 1) return partial[0];
    if (partial.length > 1) {
      throw new Error(`匹配到多台设备（${partial.map((p) => p.displayName).join("、")}），请传精确名称`);
    }
    throw new Error(`未找到关联设备「${query}」`);
  }

  private async getCachedRoots(nodeId: string, force = false): Promise<Array<{ rootId: string; dir: string }>> {
    const hit = this.rootsCache.get(nodeId);
    if (!force && hit && Date.now() - hit.at < 15_000) return hit.roots;
    const roots = await this.deps.getAuthorizedRoots(nodeId, force).catch(() => []);
    this.rootsCache.set(nodeId, { at: Date.now(), roots });
    return roots;
  }

  async executeToolCall(callerAgent: McpClientAgent, toolName: string, rawArgs: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const started = performance.now();
    const elapsed = () => Math.round((performance.now() - started) * 100) / 100;

    try {
      if (toolName === "kivo_list_peers") {
        const refreshRoots = Boolean(rawArgs.refreshRoots);
        const localNodeId = this.deps.getLocalNodeId();
        const nodes = this.deps.listNodes();
        const items = await Promise.all(
          nodes.map(async (n) => {
            const roots = n.online ? await this.getCachedRoots(n.nodeId, refreshRoots) : (this.rootsCache.get(n.nodeId)?.roots ?? []);
            return {
              nodeId: n.nodeId,
              displayName: n.displayName,
              isLocalMachine: Boolean(localNodeId && n.nodeId === localNodeId),
              online: n.online,
              lastSeenAt: n.lastHeartbeatAt,
              osPlatform: n.osPlatform,
              policyMode: this.deps.getTargetPolicyMode(n.nodeId),
              agents: n.adapters
                .filter((a) => a.installed)
                .map((a) => ({
                  type: a.type,
                  running: a.running,
                  canDispatch: Boolean(a.capabilities.l2Dispatch),
                  activeSessions: n.sessions.filter((s) => s.adapterType === a.type && (s.state === "running" || s.state === "thinking")).length,
                })),
              authorizedRoots: roots,
            };
          }),
        );
        return { ok: true, peers: items, elapsedMs: elapsed() };
      }

      if (toolName === "kivo_search_peer_files") {
        const target = this.resolveTargetNode(String(rawArgs.node ?? rawArgs.nodeId ?? rawArgs.targetNodeId ?? ""));
        if (!target.online) {
          return { ok: false, error: `设备「${target.displayName}」当前离线（最后在线 ${target.lastHeartbeatAt || "未知"}）`, elapsedMs: elapsed() };
        }
        const roots = await this.getCachedRoots(target.nodeId, false);
        if (!roots.length) {
          return {
            ok: false,
            error: `设备「${target.displayName}」尚未在 Kivo「文件中心 -> 本机授权」中添加共享目录`,
            elapsedMs: elapsed(),
          };
        }
        const requestedRootId = typeof rawArgs.rootId === "string" ? rawArgs.rootId.trim() : "";
        const targetRoots = requestedRootId
          ? roots.filter((r) => r.rootId === requestedRootId)
          : roots;
        if (!targetRoots.length) {
          return { ok: false, error: `未找到授权目录 rootId=${requestedRootId}`, availableRoots: roots, elapsedMs: elapsed() };
        }
        const results = [];
        for (const r of targetRoots) {
          const res = await this.deps.searchAuthorizedRoot(target.nodeId, {
            rootId: r.rootId,
            query: typeof rawArgs.query === "string" ? rawArgs.query : undefined,
            extensions: Array.isArray(rawArgs.extensions) ? (rawArgs.extensions as string[]) : undefined,
            limit: typeof rawArgs.limit === "number" ? rawArgs.limit : 40,
          });
          results.push(res);
        }
        return {
          ok: true,
          nodeId: target.nodeId,
          displayName: target.displayName,
          items: results.flatMap((s) => s.items ?? []),
          searches: results,
          elapsedMs: elapsed(),
        };
      }

      if (toolName === "kivo_pull_peer_file") {
        const target = this.resolveTargetNode(String(rawArgs.node ?? rawArgs.nodeId ?? rawArgs.targetNodeId ?? ""));
        if (!target.online) {
          return { ok: false, error: `设备「${target.displayName}」当前离线，无法拉取文件`, elapsedMs: elapsed() };
        }
        const relPath = String(rawArgs.relPath ?? "").trim();
        if (!relPath) throw new Error("请提供 relPath");
        let rootId = typeof rawArgs.rootId === "string" ? rawArgs.rootId.trim() : "";
        if (!rootId) {
          const roots = await this.getCachedRoots(target.nodeId, false);
          if (roots.length === 1) rootId = roots[0].rootId;
          else throw new Error("该设备有多个授权目录，请传入明确的 rootId");
        }
        const waitSec = Math.min(25, Math.max(1, Number(rawArgs.waitSeconds ?? 10) || 10));
        const taskId = `mcp-pull-${crypto.randomUUID().slice(0, 8)}`;

        const doPull = async (task: McpTaskState) => {
          try {
            const dayTag = new Date().toISOString().slice(0, 10).replace(/-/g, "");
            const destDir = path.join(this.downloadsRoot, `mcp-pull-${dayTag}-${task.taskId.slice(-6)}`);
            await fsp.mkdir(destDir, { recursive: true });
            let offset = 0;
            let safeName = sanitizeDropFileName(path.posix.basename(relPath.replace(/\\/g, "/")));
            let partPath = path.join(destDir, `${safeName}.part`);
            const hash = crypto.createHash("sha256");
            let expectedSha = "";
            let fh: fsp.FileHandle | undefined;
            try {
              while (true) {
                const chunk = await this.deps.readAuthorizedChunk(target.nodeId, {
                  rootId,
                  relPath,
                  offset,
                  length: 1024 * 1024,
                });
                if (offset === 0) {
                  safeName = sanitizeDropFileName(chunk.name || safeName);
                  partPath = path.join(destDir, `${safeName}.part`);
                  fh = await fsp.open(partPath, "w");
                }
                const buf = Buffer.from(chunk.chunkBase64, "base64");
                if (buf.length > 0) {
                  await fh!.write(buf, 0, buf.length, offset);
                  hash.update(buf);
                  offset += buf.length;
                }
                if (chunk.sha256) expectedSha = chunk.sha256;
                if (chunk.eof || chunk.totalBytes === 0) break;
                if (buf.length === 0) throw new Error("读取提前中断");
              }
              await fh?.sync();
            } finally {
              await fh?.close();
            }
            const actualSha = hash.digest("hex");
            if (expectedSha && actualSha.toLowerCase() !== expectedSha.toLowerCase()) {
              await fsp.unlink(partPath).catch(() => {});
              throw new Error("SHA-256 校验不一致，已丢弃临时文件");
            }
            const finalPath = path.join(destDir, safeName);
            await fsp.rename(partPath, finalPath);
            task.status = "completed";
            task.localPath = finalPath;
            task.bytes = offset;
            task.sha256 = actualSha;
            task.summary = `已拉取并校验 ${safeName} (${offset} bytes)`;
            task.updatedAt = Date.now();
          } catch (err) {
            task.status = "failed";
            task.error = err instanceof Error ? err.message : "拉取文件失败";
            task.updatedAt = Date.now();
          }
        };

        const task: McpTaskState = {
          taskId,
          kind: "pull",
          callerAgent,
          targetNodeId: target.nodeId,
          targetNodeName: target.displayName,
          status: "running",
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        this.rememberTask(task);

        const targetMode = this.deps.getTargetPolicyMode(target.nodeId);
        const localMode = this.deps.getLocalPolicyMode();
        if (targetMode !== "turbo" || localMode !== "turbo") {
          const apr = this.deps.createLocalApproval({
            title: `MCP 跨机拉取文件（${callerAgent} → ${target.displayName}）`,
            detail: `本地 ${callerAgent} 请求从 ${target.displayName} 拉取已授权目录文件：${relPath}`,
            targetNodeId: target.nodeId,
            targetPath: relPath,
          });
          task.status = "waiting_approval";
          task.approvalId = apr.approvalId;
          this.approvalToTask.set(apr.approvalId, { taskId, runApproved: () => doPull(task) });
          const settled = await this.waitForTaskSettlement(taskId, waitSec);
          return this.formatTaskPayload(settled ?? task, elapsed());
        }

        await doPull(task);
        return this.formatTaskPayload(task, elapsed());
      }

      if (toolName === "kivo_push_file_to_peer") {
        const target = this.resolveTargetNode(String(rawArgs.node ?? rawArgs.nodeId ?? rawArgs.targetNodeId ?? ""));
        if (!target.online) {
          return { ok: false, error: `设备「${target.displayName}」当前离线，无法投递文件`, elapsedMs: elapsed() };
        }
        const localPath = String(rawArgs.localPath ?? "").trim();
        if (!localPath || !fs.existsSync(localPath)) {
          return { ok: false, error: `本机文件不存在：${localPath}`, elapsedMs: elapsed() };
        }
        const waitSec = Math.min(25, Math.max(1, Number(rawArgs.waitSeconds ?? 10) || 10));
        const taskId = `mcp-push-${crypto.randomUUID().slice(0, 8)}`;

        const doPush = async (task: McpTaskState) => {
          try {
            const receipt = await this.deps.pushFileToPeer(target.nodeId, localPath);
            task.status = "completed";
            task.localPath = receipt.savedPath;
            task.bytes = receipt.bytes;
            task.sha256 = receipt.sha256;
            task.summary = `已投递至 ${target.displayName} (${receipt.savedPath})`;
            task.updatedAt = Date.now();
          } catch (err) {
            task.status = "failed";
            task.error = err instanceof Error ? err.message : "投递文件失败";
            task.updatedAt = Date.now();
          }
        };

        const task: McpTaskState = {
          taskId,
          kind: "push",
          callerAgent,
          targetNodeId: target.nodeId,
          targetNodeName: target.displayName,
          status: "running",
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        this.rememberTask(task);

        const targetMode = this.deps.getTargetPolicyMode(target.nodeId);
        const localMode = this.deps.getLocalPolicyMode();
        if (targetMode !== "turbo" || localMode !== "turbo") {
          const apr = this.deps.createLocalApproval({
            title: `MCP 跨机投递文件（${callerAgent} → ${target.displayName}）`,
            detail: `本地 ${callerAgent} 请求向 ${target.displayName} 的 Downloads\\Kivo 投递文件：${localPath}`,
            targetNodeId: target.nodeId,
            targetPath: localPath,
          });
          task.status = "waiting_approval";
          task.approvalId = apr.approvalId;
          this.approvalToTask.set(apr.approvalId, { taskId, runApproved: () => doPush(task) });
          const settled = await this.waitForTaskSettlement(taskId, waitSec);
          return this.formatTaskPayload(settled ?? task, elapsed());
        }

        await doPush(task);
        return this.formatTaskPayload(task, elapsed());
      }

      if (toolName === "kivo_dispatch_subtask") {
        this.rolloverDay();
        // 1. Control-plane loop guard (Section 2.2)
        const inbound = await this.deps.hasLocalInboundMcpWork();
        if (inbound.active) {
          if (this.oneTimeLoopOverrides > 0) {
            this.oneTimeLoopOverrides--;
          } else {
            return {
              ok: false,
              code: "MCP_LOOP_GUARD_BLOCKED",
              error: `防循环保护已拦截：当前设备正在运行由远端 MCP 派来的子任务（${inbound.sessions.join(", ") || `${inbound.count} 项`}），禁止继续通过 MCP 向外递归派发任务（如需人工放行可在 Kivo 控制台单次授权）。`,
              elapsedMs: elapsed(),
            };
          }
        }

        // 2. Concurrency & daily quota guard (Section 2.2)
        const activeNow = this.countActiveSubtasks();
        if (activeNow >= this.config.maxConcurrent) {
          return {
            ok: false,
            code: "MCP_CONCURRENCY_LIMIT",
            error: `超出并发上限：当前已有 ${activeNow} 个 MCP 跨机子任务在运行（上限 ${this.config.maxConcurrent} 个）`,
            elapsedMs: elapsed(),
          };
        }
        if (this.dailySubtaskCount >= this.config.maxDaily) {
          return {
            ok: false,
            code: "MCP_DAILY_LIMIT",
            error: `超出今日额度上限：今日已发起 ${this.dailySubtaskCount} 次 MCP 子任务（每日上限 ${this.config.maxDaily} 次，可在设置中调整）`,
            elapsedMs: elapsed(),
          };
        }

        const target = this.resolveTargetNode(String(rawArgs.node ?? rawArgs.nodeId ?? rawArgs.targetNodeId ?? ""));
        const adapterType = String(rawArgs.agent ?? rawArgs.adapterType ?? "").trim() as AgentAdapterType;
        if (!["codex", "claude-code", "antigravity", "dsh"].includes(adapterType)) {
          return { ok: false, error: `不支持的目标 Agent 类型：${adapterType}`, elapsedMs: elapsed() };
        }
        const prompt = String(rawArgs.prompt ?? "").trim();
        if (!prompt) return { ok: false, error: "prompt 不能为空", elapsedMs: elapsed() };
        const workspacePath = typeof rawArgs.workspacePath === "string" && rawArgs.workspacePath.trim() ? rawArgs.workspacePath.trim() : undefined;
        const waitSec = Math.min(25, Math.max(1, Number(rawArgs.waitSeconds ?? 10) || 10));

        this.dailySubtaskCount++;
        const taskId = `mcp-sub-${crypto.randomUUID().slice(0, 8)}`;
        const requestId = `req-${taskId}`;

        const dispatched = await this.deps.dispatchSubtask({
          requestId,
          nodeId: target.nodeId,
          adapterType,
          prompt,
          workspacePath,
          title: `[MCP:${callerAgent}] ${prompt.replace(/\s+/g, " ").slice(0, 56)}`,
          source: "mcp",
        });

        if (!dispatched.dispatched && !dispatched.requiresApproval && !dispatched.queued) {
          return {
            ok: false,
            error: dispatched.message || "目标设备拒绝了子任务派发",
            elapsedMs: elapsed(),
          };
        }

        const task: McpTaskState = {
          taskId,
          kind: "subtask",
          callerAgent,
          targetNodeId: target.nodeId,
          targetNodeName: target.displayName,
          adapterType,
          status: dispatched.requiresApproval ? "waiting_approval" : "running",
          approvalId: dispatched.approvalId,
          requestId: dispatched.requestId || requestId,
          sessionId: dispatched.sessionId,
          currentStep: dispatched.message,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        this.rememberTask(task);
        this.notifyClusterActivity();

        const settled = await this.waitForTaskSettlement(taskId, waitSec);
        return this.formatTaskPayload(settled ?? task, elapsed());
      }

      if (toolName === "kivo_await_subtask") {
        const taskId = String(rawArgs.taskId ?? "").trim();
        const task = this.tasks.get(taskId);
        if (!task) {
          return { ok: false, error: `未找到 MCP 任务编号 ${taskId}`, elapsedMs: elapsed() };
        }
        const waitSec = Math.min(25, Math.max(0, Number(rawArgs.waitSeconds ?? 10) || 0));
        this.notifyClusterActivity();
        const settled = await this.waitForTaskSettlement(taskId, waitSec);
        return this.formatTaskPayload(settled ?? task, elapsed());
      }

      return { ok: false, error: `Unknown MCP tool: ${toolName}`, elapsedMs: elapsed() };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "MCP 工具执行异常",
        elapsedMs: elapsed(),
      };
    }
  }

  private formatTaskPayload(task: McpTaskState, elapsedMs: number): Record<string, unknown> {
    const ok = task.status !== "failed" && task.status !== "denied";
    return {
      ok,
      taskId: task.taskId,
      kind: task.kind,
      status: task.status,
      targetNodeId: task.targetNodeId,
      targetNodeName: task.targetNodeName,
      ...(task.adapterType ? { adapterType: task.adapterType } : {}),
      ...(task.approvalId ? { approvalId: task.approvalId } : {}),
      ...(task.sessionId ? { sessionId: task.sessionId } : {}),
      ...(task.currentStep ? { currentStep: task.currentStep } : {}),
      ...(task.summary ? { summary: task.summary } : {}),
      ...(task.localPath ? { localPath: task.localPath } : {}),
      ...(task.sha256 ? { sha256: task.sha256 } : {}),
      ...(task.bytes !== undefined ? { bytes: task.bytes } : {}),
      ...(task.error ? { error: task.error } : {}),
      ...(task.status === "running"
        ? { hint: "子任务仍在远端后台执行中，你可以先处理其他本机工作，稍后调用 kivo_await_subtask 传入 taskId 查询结果。" }
        : task.status === "waiting_approval"
          ? { hint: "等待用户在 Kivo 审批中心点击确认，确认后调用 kivo_await_subtask 传入 taskId 获取结果。" }
          : {}),
      elapsedMs,
    };
  }

  async handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
    if (url.pathname !== "/mcp" && !url.pathname.startsWith("/mcp/")) return false;

    const auth = this.authenticateRequest(req, url);
    if (!auth.ok) {
      res.writeHead(auth.status, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message: auth.message }, id: null }));
      return true;
    }

    if (req.method === "DELETE") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: true }));
      return true;
    }

    if (req.method === "GET") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      });
      res.write(`: kivo-mcp-ready (${auth.agent})\n\n`);
      const hb = setInterval(() => {
        if (!res.writableEnded) res.write(": ping\n\n");
      }, 20_000);
      hb.unref?.();
      req.on("close", () => clearInterval(hb));
      return true;
    }

    if (req.method !== "POST") {
      res.writeHead(405, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "Method Not Allowed" }));
      return true;
    }

    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
      const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += b.length;
      if (total > 2 * 1024 * 1024) {
        res.writeHead(413, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32600, message: "Payload too large" }, id: null }));
        return true;
      }
      chunks.push(b);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32700, message: "Parse error" }, id: null }));
      return true;
    }

    const processSingle = async (msg: Record<string, any>): Promise<Record<string, any> | null> => {
      const id = msg?.id;
      const isNotification = id === undefined;
      const method = String(msg?.method ?? "");

      if (isNotification) return null;

      if (method === "initialize") {
        const clientProto = typeof msg?.params?.protocolVersion === "string" ? msg.params.protocolVersion : "2025-03-26";
        const negotiated = ["2025-03-26", "2024-11-05"].includes(clientProto) ? clientProto : "2025-03-26";
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: negotiated,
            capabilities: {
              tools: { listChanged: false },
            },
            serverInfo: {
              name: "kivo-orchestrator",
              version: resolveKivoMcpServerVersion(),
            },
          },
        };
      }

      if (method === "ping") {
        return { jsonrpc: "2.0", id, result: {} };
      }

      if (method === "tools/list") {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            tools: MCP_PHASE1_TOOLS,
          },
        };
      }

      if (method === "tools/call") {
        const toolName = String(msg?.params?.name ?? "");
        const toolArgs =
          msg?.params?.arguments && typeof msg.params.arguments === "object" && !Array.isArray(msg.params.arguments)
            ? (msg.params.arguments as Record<string, unknown>)
            : {};
        const out = await this.executeToolCall(auth.agent, toolName, toolArgs);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
            isError: out.ok === false,
          },
        };
      }

      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      };
    };

    if (Array.isArray(parsed)) {
      const replies = (await Promise.all(parsed.map((item) => processSingle(item as Record<string, any>)))).filter(Boolean);
      if (replies.length === 0) {
        res.writeHead(202).end();
        return true;
      }
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Mcp-Session-Id": `kivo-${auth.agent}`,
      });
      res.end(JSON.stringify(replies));
      return true;
    }

    const reply = await processSingle(parsed as Record<string, any>);
    if (reply === null) {
      res.writeHead(202).end();
      return true;
    }
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Mcp-Session-Id": `kivo-${auth.agent}`,
    });
    res.end(JSON.stringify(reply));
    return true;
  }
}
