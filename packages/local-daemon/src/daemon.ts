import {UsageLedger} from "@kivo/protocol/usage-ledger";
import {FileRoots, FileSource} from "./source-files.js";
import {dispatchCwd, ArtifactPreflightError, validateSandbox, fileRecipient, collectionWindow, readDeliveryFile, type ArtifactRule} from "@kivo/protocol";
import { sessionBlocker } from "@kivo/protocol";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import {
  buildAvatarVisualState,
  createDefaultPolicyConfig,
  evaluatePolicy, validModeChange,
  mergeLocalAndCloudDecisions,
  type ActionClass,
  type AgentAdapter,
  type AgentAdapterType,
  type AgentDiscoveryResult,
  type AgentEvent,
  type AgentQuota,
  type AgentSessionSnapshot,
  type AgentState,
  type DirEntry,
  type DirListResult,
  type DispatchTaskRequest,
  type DispatchTaskResult,
  type MachineNode,
  type PendingApproval,
  type PolicyConfig,
  type PolicyDecision,
  type SessionDetail,
  type TimelineStep,
  type WireMessage, type UsageReading,
} from "@kivo/protocol";
import { DispatchJournal, fingerprint, unknownDispatch } from "./receipts.js";
import { extractAgentIcons, ICON_DIR } from "./icons.js";
import { LocalCuaController, type CuaBridgeExecutor, type StartCuaRunInput } from "./cua.js";
import {
  AgentProbeService,
  type ProbeAgentType,
  type ProbeCleanupHandler,
  type ProbeEffort,
  type ProbeMode,
  type ProbeTurnRunner,
} from "./agent-probe.js";
import {
  HandoffCardCache,
  type HandoffSearchRoots,
  type SessionHandoffCard,
} from "./handoff.js";

export interface PeerUplinkConfig {
  peerId: string;
  displayName?: string;
  urls: string[];
  token: string;
}

export interface KivoDaemonOptions {
  port?: number;
  host?: string;
  nodeId?: string;
  displayName?: string;
  tags?: string[];
  pollIntervalMs?: number;
  policyFilePath?: string;
  nodeConfigFilePath?: string;
  initialPolicy?: PolicyConfig;
  adapters?: AgentAdapter[];
  cloudUrl?: string;
  cloudToken?: string;
  peers?: PeerUplinkConfig[];
  cuaExecutor?: CuaBridgeExecutor;
  probeRunner?: ProbeTurnRunner;
  probeDetectorCachePath?: string;
  probeAllowNetworkLoad?: boolean;
  probeCleanupHandler?: ProbeCleanupHandler;
  handoffRoots?: HandoffSearchRoots;
  clock?: () => number;
  wakeWatchIntervalMs?: number;
}

interface PersistedNodeConfig {
  cloudUrl?: string;
  cloudToken?: string;
  displayName?: string;
  peers?: PeerUplinkConfig[];
}

interface PeerUplinkRuntime {
  ws?: WebSocket;
  connected: boolean;
  activeUrl?: string;
  heartbeatTimer?: NodeJS.Timeout;
  reconnectTimer?: NodeJS.Timeout;
  revoked?: boolean;
}

function normalizeNodeWsUrl(raw: string): string {
  let nextUrl = raw.trim();
  if (!nextUrl) return "";
  if (!/^(https?|wss?):\/\//i.test(nextUrl)) nextUrl = `ws://${nextUrl}`;
  if (/^https?:\/\//i.test(nextUrl)) nextUrl = nextUrl.replace(/^http/i, "ws");
  nextUrl = nextUrl.replace(/\/+$/, "");
  if (!nextUrl.endsWith("/ws/node")) nextUrl += "/ws/node";
  return nextUrl;
}

function isLoopbackWsUrl(raw?: string): boolean {
  if (!raw) return false;
  try {
    const h = new URL(raw).hostname;
    return h === "127.0.0.1" || h === "localhost" || h === "[::1]";
  } catch {
    return false;
  }
}

type Receiver = {seal: ReturnType<typeof fileRecipient>; generation:number};
interface HeldTask {
  receiver?: Receiver;
  fp: string;
  approval: PendingApproval;
  request: DispatchTaskRequest;
}

function defaultNodeId(): string {
  const host = os.hostname().toLowerCase().replace(/[^a-z0-9-_]/g, "-");
  return `${host}-${os.platform()}`;
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Kivo-Risk",
  });
  res.end(JSON.stringify(payload));
}

export class KivoLocalDaemon {
  readonly nodeId: string;
  displayName: string;
  readonly tags: string[];
  private readonly host: string;
  private readonly port: number;
  private readonly pollIntervalMs: number;
  private readonly policyFilePath?: string;
  private readonly fileSource?: FileSource;
  private readonly nodeConfigFilePath?: string;
  private readonly adapters = new Map<AgentAdapterType, AgentAdapter>();
  private readonly hookSessions = new Map<string, AgentSessionSnapshot>();
  private readonly hookTimelines = new Map<string, TimelineStep[]>();
  private readonly quotaCache = new Map<string, { at: number; quota: AgentQuota | null }>();
  private readonly journal?: DispatchJournal;
  // In-process replay window. In-flight requests cannot be evicted.
  private readonly dispatchReceipts = new Map<string, {
    fingerprint: string; result: Promise<DispatchTaskResult>; settled: boolean;
  }>();
  private generation = 0;
  private collectionEpoch = crypto.randomUUID();
  private collecting = false;
  private readonly grants = new Map<string, Receiver & {
    cwd:string; rule:ArtifactRule; session:string; adapter:string; fingerprint?:string; expiresAt?:number;
  }>();

  private readonly renewals = new Map<string,Receiver & {
    id:string; adapter:string; session:string; cwd:string; rule:ArtifactRule;
  }>();

  private hasAuthenticatedUplink(): boolean {
    if (this.cloudToken) return true;
    for (const p of this.peerUplinks.values()) {
      if (p.token && p.urls.length > 0) return true;
    }
    return false;
  }

  private checkRenewal(id:string, adapter:string, session:string, cwd:string, rule:ArtifactRule) {
    if (!this.hasAuthenticatedUplink() || this.updateHeld || !rule?.collect || !this.journal?.matchesWorkspace(id,cwd))
      throw Error("unavailable");
    validateSandbox({nodeId:this.nodeId,requestId:id,adapterType:adapter,workspacePath:cwd,prompt:"",
      codexSandbox:adapter==="codex"?"workspace-write":undefined,artifact:rule},true);
    dispatchCwd(cwd);
    if (evaluatePolicy(this.policy,{nodeId:this.nodeId,adapterType:adapter,actionClass:"dispatch_task",workspacePath:cwd}).decision==="deny")
      throw Error("unavailable");
    const result=this.lookupDispatch(id,adapter);
    const proof=result?.execution;
    if (result?.sessionId!==session || proof?.state!=="done" || !proof.artifact) throw Error("unavailable");
    readDeliveryFile(cwd,rule,proof.artifact);
    return proof.artifact;
  }

  private requestRenewal(params:Extract<WireMessage,{type:"rpc_request"}>["params"]) {
    const {attemptId:id,adapterType:adapter,sessionId:session,renewal}=params;
    if(!id||!adapter||!session||!renewal)throw Error("unavailable");
    const {workspacePath:cwd,rule,receiver}=renewal;
    for(const pending of this.renewals.values())if(pending.id===id)throw Error("already pending");
    const seal=fileRecipient(receiver);
    const proof=this.checkRenewal(id,adapter,session,cwd,rule);
    const approvalId="renew-"+crypto.randomUUID(),now=Date.now();
    this.renewals.set(approvalId,{id,adapter,session,cwd,rule,seal,generation:this.generation});
    this.pendingApprovals.set(approvalId,{
      approvalId,nodeId:this.nodeId,adapterType:adapter,actionClass:"dispatch_task",status:"pending",
      title:"重新授权取回 · "+rule.output,targetPath:cwd,
      detail:`仅允许发起设备在 30 分钟内取回 ${rule.output}（${proof.bytes} 字节）。不会重新运行 Agent，也不会改写文件。\nSHA-256 ${proof.sha256}`,
      createdAt:new Date(now).toISOString(),expiresAt:new Date(now+this.policy.approvalTimeoutSec*1000).toISOString()
    });
    this.broadcastSnapshot();
    this.syncToCloud();
    return {approvalId};
  }

  private async collectFile(id?:string) {
    const grant = id && this.grants.get(id);
    if (!id || !grant || grant.generation!==this.generation || this.collecting ||
        this.updateHeld || !this.hasAuthenticatedUplink()) throw Error("unavailable");
    const result = this.lookupDispatch(id, grant.adapter, grant.fingerprint);
    const proof = result?.execution;
    if (result?.sessionId!==grant.session || proof?.state!=="done" || !proof.artifact ||
        !(Date.now() < (grant.expiresAt ?? Date.parse(proof.endedAt)+collectionWindow)) ||
        evaluatePolicy(this.policy,{nodeId:this.nodeId,adapterType:grant.adapter,actionClass:"dispatch_task",workspacePath:grant.cwd}).decision==="deny") throw Error("unavailable");
    this.collecting = true;
    try {
      const bytes = readDeliveryFile(grant.cwd,grant.rule,proof.artifact);
      return await grant.seal(bytes,proof.artifact.ruleHash);
    } catch { throw Error("unavailable"); }
    finally { this.collecting=false; }
  }

  private readonly heldTasks = new Map<string, HeldTask>();
  private readonly pendingApprovals = new Map<string, PendingApproval>();
  private readonly eventLog: AgentEvent[] = [];

  private policy: PolicyConfig;
  private discoveredAdapters: AgentDiscoveryResult[] = [];
  private polledSessions: AgentSessionSnapshot[] = [];
  private seq = 0;

  private server?: http.Server;
  private wss?: WebSocketServer;
  private readonly usage:UsageLedger;
  private localMeter?:NodeJS.Timeout;
  private pollTimer?: NodeJS.Timeout;
  private cloudWs?: WebSocket;
  private cloudHeartbeatTimer?: NodeJS.Timeout;
  private cloudReconnectTimer?: NodeJS.Timeout;
  private cloudConnected = false;
  private cloudUrl?: string;
  private cloudToken?: string;
  private readonly peerUplinks = new Map<string, PeerUplinkConfig>();
  private readonly peerRuntimes = new Map<string, PeerUplinkRuntime>();
  private readonly handoffCache = new HandoffCardCache();
  private readonly handoffRoots?: HandoffSearchRoots;
  private readonly clock: () => number;
  private readonly wakeWatchIntervalMs: number;
  private wakeWatchTimer?: NodeJS.Timeout;
  private lastWakeCheckMs = 0;
  private powerOnBattery = false;
  private lastWakeAt?: string;
  private lastWakeReason?: string;
  private wakeCount = 0;
  private inboundMcpLaunching = 0;
  private readonly activeInboundMcpSessions = new Map<string, number>();
  private stopped = false;
  readonly cua: LocalCuaController;
  readonly probe: AgentProbeService;

  constructor(options: KivoDaemonOptions = {}) {
    this.host = options.host ?? "127.0.0.1";
    this.port = options.port ?? Number(process.env.KIVO_DAEMON_PORT ?? 4720);
    this.nodeId = options.nodeId ?? process.env.KIVO_NODE_ID ?? defaultNodeId();
    this.displayName = options.displayName ?? process.env.KIVO_NODE_NAME ?? os.hostname();
    this.tags = options.tags ?? (process.env.KIVO_NODE_TAGS?.split(",").map((s) => s.trim()).filter(Boolean) ?? [os.platform()]);
    this.pollIntervalMs = options.pollIntervalMs ?? 5000;
    this.handoffRoots = options.handoffRoots;
    this.clock = options.clock ?? (() => Date.now());
    this.wakeWatchIntervalMs = options.wakeWatchIntervalMs ?? 2000;
    this.policyFilePath = options.policyFilePath;
    this.nodeConfigFilePath = options.nodeConfigFilePath;
    this.usage=new UsageLedger(this.nodeConfigFilePath);
    this.probe = new AgentProbeService({
      storePath: this.nodeConfigFilePath ? path.join(path.dirname(this.nodeConfigFilePath), "agent-probes-v1.json") : undefined,
      detectorCachePath: options.probeDetectorCachePath,
      allowNetworkLoad: options.probeAllowNetworkLoad,
      runner: options.probeRunner,
      cleanupHandler: options.probeCleanupHandler,
    });
    if (this.nodeConfigFilePath) {
      this.fileSource=new FileSource(this.nodeConfigFilePath,()=>({cloudUrl:this.cloudUrl,cloudToken:this.cloudToken}));
      this.journal = new DispatchJournal(path.join(path.dirname(this.nodeConfigFilePath), "receipts-v1"),this.nodeId);
    }
    this.policy = options.initialPolicy ?? createDefaultPolicyConfig("copilot");
    this.cloudUrl = options.cloudUrl ?? process.env.KIVO_CLOUD_URL ?? process.env.KIVO_DEFAULT_CLOUD_URL;
    this.cloudToken = options.cloudToken ?? process.env.KIVO_CLOUD_TOKEN;
    for (const peer of options.peers ?? []) {
      const urls = [...new Set((peer.urls ?? []).map(normalizeNodeWsUrl).filter(Boolean))];
      if (peer.peerId && peer.token && urls.length > 0) {
        this.peerUplinks.set(peer.peerId, {
          peerId: peer.peerId,
          displayName: peer.displayName,
          urls,
          token: peer.token.trim(),
        });
      }
    }

    if (this.nodeConfigFilePath && fs.existsSync(this.nodeConfigFilePath)) {
      try {
        const saved = JSON.parse(fs.readFileSync(this.nodeConfigFilePath, "utf8")) as PersistedNodeConfig;
        if (Array.isArray(saved.peers)) {
          for (const peer of saved.peers) {
            const urls = [...new Set((peer?.urls ?? []).map(normalizeNodeWsUrl).filter(Boolean))];
            if (peer?.peerId && peer?.token && urls.length > 0 && !this.peerUplinks.has(peer.peerId)) {
              this.peerUplinks.set(peer.peerId, {
                peerId: peer.peerId,
                displayName: peer.displayName,
                urls,
                token: peer.token.trim(),
              });
            }
          }
        }
        const managedDefault = process.env.KIVO_MANAGED === "1" ? process.env.KIVO_DEFAULT_CLOUD_URL : undefined;
        if (
          managedDefault &&
          isLoopbackWsUrl(managedDefault) &&
          !options.cloudUrl &&
          !process.env.KIVO_CLOUD_URL &&
          saved.cloudUrl &&
          !isLoopbackWsUrl(saved.cloudUrl) &&
          saved.cloudToken
        ) {
          // v0.9.0 auto-migration: keep primary uplink on local loopback control plane,
          // and preserve legacy remote controller uplink as a symmetric peer uplink.
          const legacyWs = normalizeNodeWsUrl(saved.cloudUrl);
          const legacyId = "legacy-" + crypto.createHash("sha256").update(saved.cloudToken).digest("hex").slice(0, 12);
          if (legacyWs && !this.peerUplinks.has(legacyId)) {
            this.peerUplinks.set(legacyId, {
              peerId: legacyId,
              urls: [legacyWs],
              token: saved.cloudToken.trim(),
            });
          }
          this.cloudUrl = managedDefault;
          this.cloudToken = undefined;
        } else {
          if (!options.cloudUrl && !process.env.KIVO_CLOUD_URL && saved.cloudUrl) {
            this.cloudUrl = saved.cloudUrl;
          }
          if (!options.cloudToken && !process.env.KIVO_CLOUD_TOKEN && saved.cloudToken) {
            this.cloudToken = saved.cloudToken;
          }
        }
        if (!options.displayName && !process.env.KIVO_NODE_NAME && saved.displayName) {
          this.displayName = saved.displayName;
        }
      } catch {
        /* ignore malformed node-config.json */
      }
    }

    for (const adapter of options.adapters ?? []) {
      this.adapters.set(adapter.type, adapter);
    }
    this.cua = new LocalCuaController({
      nodeId: this.nodeId,
      executor: options.cuaExecutor,
      onChange: () => {
        this.syncCuaApprovals();
        this.broadcastSnapshot();
        this.syncToCloud();
      },
    });
  }

  private isTurboPolicy(): boolean {
    return this.policy.mode ? this.policy.mode === "turbo" : this.policy.tier === "autopilot";
  }

  private async approveCua(runId:string, allow:boolean, id?:unknown) {
    const run = this.cua.getRun(runId);
    if (!run?.approvalId || run.approvalId !== (id ?? "cua-"+runId)) throw Error("审批已变更，请重新核对");
    await this.resolveApproval(run.approvalId,allow);
    return run;
  }

  private syncCuaApprovals(): void {
    for (const run of this.cua.listRuns()) {
      const approvalId = run.approvalId ?? `cua-${run.runId}`;
      const existing = this.pendingApprovals.get(approvalId);
      if (run.state === "waiting_commit_approval" && run.pendingCommitStep) {
        if (!existing || existing.status === "pending") {
          this.pendingApprovals.set(approvalId, {
            approvalId,
            nodeId: this.nodeId,
            adapterType: "cua",
            sessionId: run.runId,
            actionClass: "desktop_cua",
            status: "pending",
            title: run.pendingCommitStep.phase === "start" ? run.pendingCommitStep.label : `桌面外部提交 · ${run.pendingCommitStep.label}`,
            targetPath: `${run.grant.title} (${run.grant.processName})`,
            detail: run.pendingCommitStep.phase === "start"
              ? [run.pendingCommitStep.reason, run.goal || run.title, ...run.steps.map(s => s.label+" "+(s.value || ""))].join("\n")
              : [run.pendingCommitStep.reason, "目标窗口 · "+run.grant.title, "操作 · "+(run.pendingCommitStep.targetName || run.pendingCommitStep.label),
                 ...run.steps.filter(s=>s.value).map(s=>s.label+" "+s.value)].join("\n"),
            createdAt: existing?.createdAt ?? run.updatedAt,
            expiresAt: run.grant.expiresAt,
          });
        }
      } else if (existing && existing.status === "pending") {
        existing.status = Date.parse(existing.expiresAt)<=Date.now() ? "expired" : run.state === "completed" ? "approved" : "denied";
        existing.resolvedAt = new Date().toISOString();
        existing.resolvedBy = existing.resolvedBy ?? "kivo-cua";
      }
    }
  }

  registerAdapter(adapter: AgentAdapter): void {
    this.adapters.set(adapter.type, adapter);
  }

  getAddress(): { host: string; port: number } {
    const addr = this.server?.address();
    if (addr && typeof addr === "object") {
      return { host: this.host, port: addr.port };
    }
    return { host: this.host, port: this.port };
  }

  getPolicy(): PolicyConfig {
    return this.policy;
  }

  async updatePolicy(next: Partial<PolicyConfig>,confirmed=false): Promise<PolicyConfig> {
    if(!validModeChange(this.policy,next,confirmed))throw Error("请先确认权限变更");
    this.policy = {
      ...this.policy,
      ...next,
      workspaceWhitelist: next.workspaceWhitelist ?? this.policy.workspaceWhitelist,
      commandBlacklist: next.commandBlacklist ?? this.policy.commandBlacklist,
      rules: next.rules ?? this.policy.rules,
    };
    if (this.policyFilePath) {
      await fsp.mkdir(path.dirname(this.policyFilePath), { recursive: true });
      await fsp.writeFile(this.policyFilePath, JSON.stringify(this.policy, null, 2), "utf8");
    }
    this.broadcastSnapshot();
    return this.policy;
  }

  getNodeSnapshot(): MachineNode {
    const mergedSessions = new Map<string, AgentSessionSnapshot>();
    for (const s of this.polledSessions) {
      mergedSessions.set(JSON.stringify([s.adapterType, s.sessionId]), s);
    }
    for (const s of this.hookSessions.values()) {
      const key = JSON.stringify([s.adapterType, s.sessionId]);
      if (!mergedSessions.get(key)?.metadata?.managedByKivo) mergedSessions.set(key, s);
    }

    const sessions = [...mergedSessions.values()].sort(
      (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
    );

    return {
      nodeId: this.nodeId,
      displayName: this.displayName,
      hostname: os.hostname(),
      osPlatform: os.platform(),
      arch: os.arch(),
      online: true,
      lastHeartbeatAt: new Date().toISOString(),
      tags: this.tags,
      adapters: this.discoveredAdapters.map(a=>a.capabilities.artifactCheck && this.hasAuthenticatedUplink() && this.journal
        ? {...a,capabilities:{...a.capabilities,artifactCollect:true}} : a),
      sessions,
      pendingApprovals: [...this.pendingApprovals.values()],
      cuaActive: this.cua.hasActiveRun(),
    };
  }

  async refresh(): Promise<MachineNode> {
    const adapters = [...this.adapters.values()];
    const discoveries = await Promise.all(
      adapters.map(async (adapter) => {
        try {
          return await adapter.discover();
        } catch (err) {
          return {
            type: adapter.type,
            displayName: adapter.displayName,
            installed: false,
            running: false,
            capabilities: {
              l1Watch: false,
              l2Dispatch: false,
              l2Approve: false,
              l2Abort: false,
              l2FocusWindow: false,
            },
            notes: err instanceof Error ? err.message : "Discovery failed",
          } satisfies AgentDiscoveryResult;
        }
      })
    );
    this.discoveredAdapters = discoveries;

    const beforeUpdate=this.snapshotSerial;
    const allSessions: AgentSessionSnapshot[] = [];
    for (const adapter of adapters) {
      try {
        const list = await adapter.listSessions(this.nodeId);
        allSessions.push(...list);
      } catch {
        // Ignore single-adapter listing errors
      }
    }
    // A scan started before a progress or close event must not overwrite that event.
    if (beforeUpdate === this.snapshotSerial) {
      this.polledSessions = allSessions;
      this.journal?.observe(allSessions);
      if(!this.stopped)this.usage.capture(this.nodeId,allSessions);
    }

    // Expire overdue pending approvals
    const nowMs = Date.now();
    for (const approval of this.pendingApprovals.values()) {
      if (approval.status === "pending" && Date.parse(approval.expiresAt) <= nowMs) {
        this.closeHeld(approval.approvalId);
        approval.status = "expired";
      if (approval.adapterType === "cua" && approval.sessionId) this.cua.expire(approval.sessionId);
        this.emitEvent({
          adapterType: approval.adapterType,
          kind: "major_event",
          severity: "warning",
          sessionId: approval.sessionId,
          title: `Approval expired: ${approval.title}`,
          summary: `Approval ${approval.approvalId} timed out on ${this.displayName}`,
          payload: { approvalId: approval.approvalId },
        });
      }
    }

    this.broadcastSnapshot();
    this.syncToCloud();
    return this.getNodeSnapshot();
  }

  private emitEvent(partial: Omit<AgentEvent, "seq" | "eventId" | "timestamp" | "nodeId">): AgentEvent {
    this.seq += 1;
    const event: AgentEvent = {
      seq: this.seq,
      eventId: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      nodeId: this.nodeId,
      ...partial,
    };
    this.eventLog.push(event);
    if (this.eventLog.length > 200) {
      this.eventLog.shift();
    }

    const msg = JSON.stringify({ type: "event", event });
    if (this.wss) {
      for (const client of this.wss.clients) {
        if (client.readyState === WebSocket.OPEN) {
          client.send(msg);
        }
      }
    }
    const wirePayload = JSON.stringify({ type: "event", event } satisfies WireMessage);
    if (this.cloudWs && this.cloudWs.readyState === WebSocket.OPEN) {
      this.cloudWs.send(wirePayload);
    }
    for (const rt of this.peerRuntimes.values()) {
      if (rt.ws && rt.ws.readyState === WebSocket.OPEN) {
        rt.ws.send(wirePayload);
      }
    }
    return event;
  }

  private broadcastSnapshot(): void {
    const node = this.getNodeSnapshot();
    const visual = buildAvatarVisualState([node]);
    const payload = JSON.stringify({
      type: "snapshot",
      node,
      visual,
      policy: this.policy,
      cloudConnected: this.cloudConnected,
    });
    if (this.wss) {
      for (const client of this.wss.clients) {
        if (client.readyState === WebSocket.OPEN) {
          client.send(payload);
        }
      }
    }
  }

  async dispatchTask(
    request: DispatchTaskRequest,
    cloudDecision: PolicyDecision = "allow",
    receiver?: Receiver
  ): Promise<DispatchTaskResult> {
    if (request.artifact?.collect && (!receiver || !this.hasAuthenticatedUplink() || !this.journal))
      return {dispatched:false,nodeId:this.nodeId,adapterType:request.adapterType,message:"取回文件需要已关联设备凭证与执行节点"};
    if (this.updateHeld) return {dispatched:false,nodeId:this.nodeId,adapterType:request.adapterType,message:"Kivo 正在更新，请稍后派发"};
    this.launching++;
    try { return await this.dispatchChecked(request,cloudDecision,receiver); }
    finally { this.launching--; }
  }

  private launching = 0;
  private async dispatchChecked(request: DispatchTaskRequest, cloudDecision: PolicyDecision, receiver?:Receiver): Promise<DispatchTaskResult> {
    if (request.nodeId !== undefined && request.nodeId !== this.nodeId)
      return {dispatched:false,nodeId:this.nodeId,adapterType:request.adapterType,message:"Target node mismatch"};
    try { validateSandbox(request,true); }
    catch(e) {return {dispatched:false,nodeId:this.nodeId,adapterType:request.adapterType,
        message:e instanceof Error?e.message:"执行权限无效"}}
    const id = request.requestId;
    if (id === undefined) return this.dispatchOnce(request, cloudDecision);
    if (typeof id !== "string" || !id.trim() || id.length > 256)
      return {dispatched:false,nodeId:this.nodeId,adapterType:request.adapterType,message:"Invalid request id"};
    const fp = fingerprint(request, cloudDecision);
    const prior = this.dispatchReceipts.get(id);
    if (prior) {
      if (prior.fingerprint === fp) return prior.result;
      return { dispatched: false, nodeId: this.nodeId, adapterType: request.adapterType,
        message: "Request ID already used for different work" };
    }
    if (this.dispatchReceipts.size >= 1024) {
      const oldest = [...this.dispatchReceipts].find(([, value]) => value.settled);
      if (oldest) this.dispatchReceipts.delete(oldest[0]);
      else return { dispatched: false, nodeId: this.nodeId, adapterType: request.adapterType, message: "Node busy" };
    }
    const copy = {...request,artifact:request.artifact && {...request.artifact}};
    const result = Promise.resolve().then(async () => {
      try {
        if (this.journal && !this.journal.claim(id,copy.adapterType,fp,copy.artifact?.collect ? copy.workspacePath : undefined)) {
          return this.lookupDispatch(id,copy.adapterType,fp) ?? unknownDispatch(this.nodeId,copy.adapterType);
        }
        const reply = await this.dispatchOnce(copy,cloudDecision,receiver);
        if (!reply.requiresApproval && !reply.dispatched && !reply.uncertain) this.journal?.advance(id,"closed");
        return reply;
      } catch {
        return unknownDispatch(this.nodeId,copy.adapterType);
      }
    });
    const entry = { fingerprint:fp, result, settled: false };
    this.dispatchReceipts.set(id, entry);
    try { return await result; }
    finally { entry.settled = true; }
  }

  lookupDispatch(id: string, adapter: string, fp?: string): DispatchTaskResult | null {
    if (!id || !adapter) return null;
    return this.journal?.lookup(id,adapter,a => this.heldTasks.has(a),fp) ?? null;
  }

  private closeHeld(approvalId: string): void {
    this.renewals.delete(approvalId);
    const held = this.heldTasks.get(approvalId);
    const id = held?.request.requestId;
    if (id) {
      try { this.journal?.advance(id,"closed",approvalId); } catch { /* old record still prevents dispatch */ }
      this.dispatchReceipts.delete(id);
      if (!this.journal && held) {
        const cached = {dispatched:false,adapterType:held.request.adapterType,nodeId:this.nodeId,message:"原请求已关闭"};
        this.dispatchReceipts.set(id,{fingerprint:held.fp,result:Promise.resolve(cached),settled:true});
      }
    }
    this.heldTasks.delete(approvalId);
  }

  private async dispatchOnce(request: DispatchTaskRequest, cloudDecision: PolicyDecision, receiver?:Receiver): Promise<DispatchTaskResult> {
    const actionClass: ActionClass =
      request.nodeId && request.nodeId !== this.nodeId ? "cross_machine" : "dispatch_task";

    const localEval = evaluatePolicy(this.policy, {
      nodeId: this.nodeId,
      adapterType: request.adapterType,
      actionClass,
      workspacePath: request.workspacePath,
      command: request.prompt,
    });
    const finalDecision = mergeLocalAndCloudDecisions(cloudDecision, localEval.decision);

    if (finalDecision === "deny") {
      return {
        dispatched: false,
        nodeId: this.nodeId,
        adapterType: request.adapterType,
        message: `Denied by policy: ${localEval.reason}`,
      };
    }

    let auto=this.policy.mode==="smart"||this.policy.mode==="turbo";
    if(this.policy.mode==="smart"){
      try{
        const dir=dispatchCwd(request.workspacePath);
        if(!request.workspacePath || request.sessionId || path.relative(path.resolve(dir),fs.realpathSync(dir)))auto=false;
      }catch{auto=false}
    }
    if ((request.source === "mcp" && this.policy.mode !== "turbo") || (this.policy.mode==="smart"&&!auto) || request.approvalEach || (request.artifact?.collect && this.policy.mode!=="turbo") || finalDecision === "require_approval" ||
        (!auto && (request.lean || request.codexSandbox==="workspace-write" || request.artifact))) {
      const approvalId = `apr-${crypto.randomUUID().slice(0, 8)}`;
      const now = Date.now();
      const approval: PendingApproval = {
        approvalId,
        nodeId: this.nodeId,
        adapterType: request.adapterType,
        actionClass,
        title: request.title ?? `Dispatch to ${request.adapterType}`,
        detail: (request.lean ? "轻量执行模式 · 仅本次 Codex 禁用已配置 MCP、应用与插件，保留工作区命令与文件能力。\n" : "") +
          (request.autoCollect ? "核验后自动保存到发起设备的 下载/Kivo 文件夹\n" : "") +
          (request.artifact?.collect ? "允许取回文件 " + request.artifact.output + " · 完成后 30 分钟内 · ≤ 4 MiB\n" : "") +
          (request.artifact ? "核验文件 " + request.artifact.output +
          (request.artifact.source ? " · 与 " + request.artifact.source + " 原文比对" : " · 新增或内容变化") + "\n" : "") +
          (request.codexSandbox==="workspace-write" ? "授权本次 Codex 工作区写入 · " + request.prompt :
            (request.approvalEach ? "蜂巢逐项审批 · 仅批准本次步骤" : localEval.reason) + " · " + request.prompt),
        targetPath: request.workspacePath,
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + this.policy.approvalTimeoutSec * 1000).toISOString(),
        status: "pending",
      };
      if (request.requestId) this.journal?.advance(request.requestId,"pending",approvalId);
      this.pendingApprovals.set(approvalId, approval);
      this.heldTasks.set(approvalId, { approval, request, receiver, fp:fingerprint(request,cloudDecision) });

      this.emitEvent({
        adapterType: request.adapterType,
        kind: "approval_requested",
        severity: "warning",
        state: "waiting_approval",
        title: approval.title,
        summary: approval.detail,
        payload: { approval },
      });
      this.broadcastSnapshot();
      this.syncToCloud();

      return {
        dispatched: false,
        requiresApproval: true,
        approvalId,
        nodeId: this.nodeId,
        adapterType: request.adapterType,
        message: request.codexSandbox==="workspace-write"?"本次工作区写入等待审批":`Waiting for user approval (${approvalId}): ${localEval.reason}`,
      };
    }

    if (request.requestId) this.journal?.advance(request.requestId,"launching");
    const result=await this.executeDispatch(request);
    if(request.requestId && request.artifact?.collect && result.dispatched && result.sessionId && receiver?.generation===this.generation) {
      if(this.grants.size>=128)this.grants.delete(this.grants.keys().next().value!);
      this.grants.set(request.requestId,{...receiver,session:result.sessionId,rule:{...request.artifact},
        adapter:request.adapterType,cwd:request.workspacePath!,fingerprint:fingerprint(request,cloudDecision)});
    }
    return result;
  }

  private snapshotSerial=0;
  private publishRun(session:AgentSessionSnapshot, settled:boolean){
    const snapshot={...session,nodeId:this.nodeId};
    this.snapshotSerial++;
    this.polledSessions=[snapshot,...this.polledSessions.filter(s=>
      s.adapterType!==snapshot.adapterType || s.sessionId!==snapshot.sessionId)];
    if (settled) this.journal?.observe([snapshot]);
    this.broadcastSnapshot();
    this.syncToCloud();
  }

  private async executeDispatch(request: DispatchTaskRequest, approvalId?: string,approvedAt?:string): Promise<DispatchTaskResult> {
    const adapter = this.adapters.get(request.adapterType);
    if (!adapter) {
      return {
        dispatched: false,
        nodeId: this.nodeId,
        adapterType: request.adapterType,
        message: `Adapter "${request.adapterType}" is not registered on ${this.displayName}`,
      };
    }
    if (!adapter.dispatchTask) {
      return {
        dispatched: false,
        nodeId: this.nodeId,
        adapterType: request.adapterType,
        message: `Adapter "${request.adapterType}" is L1-only and does not support programmatic dispatch`,
      };
    }

    const isMcpInbound = request.source === "mcp";
    if (isMcpInbound) this.inboundMcpLaunching++;
    let trackedMcpKey: string | undefined;
    try {
      const res = await adapter.dispatchTask(
        { ...request, approvedAt },
        (s) => {
          if (isMcpInbound) {
            this.activeInboundMcpSessions.delete(`${s.adapterType}:${s.sessionId}`);
            if (trackedMcpKey) this.activeInboundMcpSessions.delete(trackedMcpKey);
          }
          this.publishRun(s, true);
        },
        (s) => {
          if (isMcpInbound && s.sessionId) {
            const k = `${s.adapterType}:${s.sessionId}`;
            if (s.state === "done" || s.state === "error" || s.state === "idle") {
              this.activeInboundMcpSessions.delete(k);
            } else {
              this.activeInboundMcpSessions.set(k, Date.now());
            }
          }
          this.publishRun(s, false);
        },
      );
      if (isMcpInbound && res.sessionId) {
        trackedMcpKey = `${request.adapterType}:${res.sessionId}`;
        const snap = this.polledSessions.find(
          (x) => x.adapterType === request.adapterType && x.sessionId === res.sessionId,
        );
        if (!snap || (snap.state !== "done" && snap.state !== "error" && snap.state !== "idle")) {
          this.activeInboundMcpSessions.set(trackedMcpKey, Date.now());
        }
      }
      if (request.requestId) {
        if (!res.sessionId) return unknownDispatch(this.nodeId,request.adapterType);
        this.journal?.advance(request.requestId,"accepted",approvalId,res.sessionId);
      }
      this.emitEvent({
        adapterType: request.adapterType,
        kind: "state_changed",
        severity: "info",
        sessionId: res.sessionId,
        state: "running",
        title: request.title ?? request.prompt.slice(0, 48),
        summary: res.message ?? "Dispatched task",
      });
      await this.refresh();
      return {
        dispatched: true,
        nodeId: this.nodeId,
        adapterType: request.adapterType,
        sessionId: res.sessionId,
        message: res.message ?? "Task dispatched",
      };
    } catch (err) {
      if (err instanceof ArtifactPreflightError) return {nodeId:this.nodeId,adapterType:request.adapterType,
        dispatched:false,preflightFailed:true,message:err.message};
      if (request.requestId) return unknownDispatch(this.nodeId,request.adapterType);
      return {
        dispatched: false,
        nodeId: this.nodeId,
        adapterType: request.adapterType,
        message: err instanceof Error ? err.message : "Failed to dispatch task",
      };
    } finally {
      if (isMcpInbound) this.inboundMcpLaunching = Math.max(0, this.inboundMcpLaunching - 1);
    }
  }

  private async stopWorker(params: { attemptId?: string; adapterType?: string; sessionId?: string; approvalId?: string }): Promise<boolean> {
    if (params.approvalId) {
      const { approval } = await this.resolveApproval(params.approvalId, false, "hive-stop");
      if (!approval) return false;
      if (approval.status === "denied" || approval.status === "expired") return true;
      if (approval.status !== "approved" || !approval.dispatchResult?.sessionId) return false;
      return this.stopWorker({ adapterType: approval.adapterType, sessionId: approval.dispatchResult.sessionId });
    }
    if (!params.adapterType || !params.sessionId) return false;
    const adapter = this.adapters.get(params.adapterType);
    if (!adapter?.abortSession) return false;
    if (params.attemptId && !["cursor","codex","dsh","claude-code"].includes(params.adapterType)) return false;
    await adapter.abortSession(params.sessionId, params.attemptId);
    await this.refresh();
    return true;
  }

  async resolveApproval(
    approvalId: string,
    allow: boolean,
    resolvedBy = "local-user",
    reason?: string
  ): Promise<{ approval?: PendingApproval; dispatchResult?: DispatchTaskResult }> {
    if (this.updateHeld) return {};
    this.launching++;
    try { return await this.resolveChecked(approvalId, allow, resolvedBy, reason); }
    finally { this.launching--; }
  }
  private async resolveChecked(approvalId:string, allow:boolean, resolvedBy:string, reason?:string) {
    const approval = this.pendingApprovals.get(approvalId);
    if (!approval || approval.status !== "pending") {
      return { approval };
    }

    if (Date.parse(approval.expiresAt) <= Date.now()) {
      this.closeHeld(approvalId);
      approval.status = "expired";
      if (approval.adapterType === "cua" && approval.sessionId) this.cua.expire(approval.sessionId);
      this.broadcastSnapshot();
      this.syncToCloud();
      return { approval };
    }
    const held = this.heldTasks.get(approvalId);
    if (allow && held) {
      const evaluation = evaluatePolicy(this.policy, {nodeId:this.nodeId,adapterType:approval.adapterType,
        actionClass:approval.actionClass, workspacePath:held.request.workspacePath,command:held.request.prompt});
      if (evaluation.decision === "deny" || (held.request.artifact?.collect &&
          held.receiver?.generation!==this.generation)) allow = false;
    }
    if(approvalId.startsWith("renew-")){
      const pending=this.renewals.get(approvalId);
      this.renewals.delete(approvalId);
      if(!pending || pending.generation!==this.generation)allow=false;
      else if(allow){
        try {
          const {id,adapter,session,cwd,rule}=pending;
          this.checkRenewal(id,adapter,session,cwd,rule);
          const expiresAt=Date.now()+collectionWindow;
          if(this.grants.size>=128&&!this.grants.has(id))this.grants.delete(this.grants.keys().next().value!);
          this.grants.set(id,{...pending,expiresAt});
          approval.collectionUntil=new Date(expiresAt).toISOString();
        } catch {allow=false;}
      }
    }
    let cuaCommitRunId: string | undefined;
    if (approvalId.startsWith("cua-")) {
      const runId = approval.sessionId || "";
      const run = this.cua.getRun(runId);
      if (!run || run.approvalId !== approvalId || run.state !== "waiting_commit_approval") {
        allow = false;
      } else {
        if (allow) {
          const evalRes = evaluatePolicy(this.policy, {
            nodeId: this.nodeId,
            adapterType: "cua",
            actionClass: "desktop_cua",
            command: run.title,
          });
          if (evalRes.decision === "deny") allow = false;
        }
        cuaCommitRunId = runId;
      }
    }
    approval.status = allow ? "approved" : "denied";
    approval.resolvedBy = resolvedBy;
    approval.resolvedAt = new Date().toISOString();

    if (cuaCommitRunId) {
      await this.cua.approveCommit(cuaCommitRunId, allow);
    }

    this.emitEvent({
      adapterType: approval.adapterType,
      kind: "approval_resolved",
      severity: "info",
      sessionId: approval.sessionId,
      title: `${allow ? "Approved" : "Denied"}: ${approval.title}`,
      summary: reason ?? `Resolved by ${resolvedBy}`,
      payload: { approvalId, allow, resolvedBy },
    });

    let dispatchResult: DispatchTaskResult | undefined;
    if (held && !allow) this.closeHeld(approvalId);
    if (held && allow) {
      this.heldTasks.delete(approvalId);
      const id = held.request.requestId;
      const result = Promise.resolve().then(async () => {
        try {
          if (id) this.journal?.advance(id,"launching",approvalId);
          const out = await this.executeDispatch(held.request,approvalId,approval.resolvedAt);
          if (id && out.dispatched && out.sessionId && held.request.artifact?.collect &&
              held.receiver?.generation===this.generation) {
            if (this.grants.size>=128) this.grants.delete(this.grants.keys().next().value!);
            this.grants.set(id,{...held.receiver, session:out.sessionId, rule:{...held.request.artifact},
              adapter:held.request.adapterType, cwd:held.request.workspacePath!, fingerprint:held.fp});
          }
          if (id && !out.dispatched && !out.uncertain) this.journal?.advance(id,"closed",approvalId,undefined,out.preflightFailed);
          return out;
        } catch { return unknownDispatch(this.nodeId,held.request.adapterType); }
      });
      const entry = {fingerprint:held.fp,result,settled:false};
      if (id) this.dispatchReceipts.set(id,entry);
      dispatchResult = await result;
      entry.settled = true;
      approval.dispatchResult = dispatchResult;
      if (dispatchResult.dispatched) approval.sessionId = dispatchResult.sessionId;
    }

    this.broadcastSnapshot();
    this.syncToCloud();
    return { approval, dispatchResult };
  }

  async getQuota(adapterType: AgentAdapterType, force = false): Promise<AgentQuota | null> {
    const cached = this.quotaCache.get(adapterType);
    if (!force && cached && Date.now() - cached.at < 60_000) return cached.quota;
    const adapter = this.adapters.get(adapterType);
    if (!adapter?.getQuota) return null;
    let quota: AgentQuota | null = null;
    try {
      quota = await adapter.getQuota();
    } catch (err) {
      quota = { adapterType, items: [], updatedAt: new Date().toISOString(), source: "adapter", error: err instanceof Error ? err.message : String(err) };
    }
    this.quotaCache.set(adapterType, { at: Date.now(), quota });
    return quota;
  }

  async getSessionDetail(adapterType: AgentAdapterType, sessionId: string): Promise<SessionDetail | null> {
    const key = `${adapterType}:${sessionId}`;
    const snapshot =
      this.hookSessions.get(key) ??
      this.polledSessions.find((s) => s.adapterType === adapterType && s.sessionId === sessionId);
    const adapter = this.adapters.get(adapterType);
    let detail: SessionDetail | null = null;
    if (adapter?.getSessionDetail) {
      try {
        detail = await adapter.getSessionDetail(this.nodeId, sessionId);
      } catch {
        detail = null;
      }
    }
    const hookSteps = this.hookTimelines.get(key) ?? [];
    if (detail) {
      if (hookSteps.length) {
        detail.steps = [...detail.steps, ...hookSteps].sort(
          (a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt)
        );
      }
      return detail;
    }
    if (!snapshot && hookSteps.length === 0) return null;
    const steps = hookSteps.length
      ? hookSteps
      : snapshot
        ? [
            {
              id: "snap",
              kind: "system" as const,
              title: snapshot.currentStep ?? snapshot.summary ?? "会话状态",
              detail: snapshot.workspacePath,
              status: (snapshot.state === "running" ? "running" : "done") as TimelineStep["status"],
              startedAt: snapshot.updatedAt,
            },
          ]
        : [];
    return {
      sessionId,
      nodeId: this.nodeId,
      adapterType,
      title: snapshot?.title ?? sessionId,
      state: snapshot?.state ?? "idle",
      workspacePath: snapshot?.workspacePath,
      currentStep: snapshot?.currentStep ?? steps[steps.length - 1]?.title,
      plan: [],
      steps,
      metrics: {
        outputTokens: snapshot?.outputTokens ?? 0,
        inputTokens: 0,
        tokPerSecHistory: snapshot?.tokPerSec ? [snapshot.tokPerSec] : [],
        lastTokPerSec: snapshot?.tokPerSec,
        stepCount: steps.length,
        toolCalls: steps.filter((s) => s.kind === "tool").length,
        durationSec: 0,
        model: snapshot?.model,
      },
      updatedAt: snapshot?.updatedAt ?? new Date().toISOString(),
      source: hookSteps.length ? "hook" : "snapshot",
    };
  }

  async getSessionHandoff(
    adapterType: AgentAdapterType,
    sessionId: string,
    forceFresh = false,
  ): Promise<SessionHandoffCard | null> {
    const key = `${adapterType}:${sessionId}`;
    const snapshot =
      this.hookSessions.get(key) ??
      this.polledSessions.find((s) => s.adapterType === adapterType && s.sessionId === sessionId) ??
      null;
    const detailFallback = await this.getSessionDetail(adapterType, sessionId).catch(() => null);
    return this.handoffCache.getOrBuild({
      nodeId: this.nodeId,
      nodeName: this.displayName,
      adapterType,
      sessionId,
      snapshot,
      detailFallback,
      roots: this.handoffRoots,
      forceFresh,
    });
  }

  async getRecentHandoffCards(maxAgeMs = 48 * 3600_000, maxItems = 40): Promise<SessionHandoffCard[]> {
    const merged = new Map<string, AgentSessionSnapshot>();
    for (const s of this.polledSessions) merged.set(`${s.adapterType}:${s.sessionId}`, s);
    for (const [k, s] of this.hookSessions.entries()) merged.set(k, s);
    return this.handoffCache.collectRecentForPeerSync({
      nodeId: this.nodeId,
      nodeName: this.displayName,
      sessions: [...merged.values()],
      roots: this.handoffRoots,
      maxAgeMs,
      maxItems,
    });
  }

  listAuthorizedRoots(): Array<{ rootId: string; dir: string }> {
    if (!this.nodeConfigFilePath) return [];
    try {
      return new FileRoots(this.nodeConfigFilePath).list();
    } catch {
      return [];
    }
  }

  async searchAuthorizedRoot(params: {
    rootId: string;
    query?: string;
    extensions?: string[];
    limit?: number;
  }): Promise<{
    rootId: string;
    rootDir: string;
    items: Array<{ relPath: string; name: string; bytes: number; modifiedAt: string }>;
    truncated: boolean;
  }> {
    const roots = this.listAuthorizedRoots();
    const found = roots.find((r) => r.rootId === params.rootId);
    if (!found) throw new Error("ROOT_NOT_AUTHORIZED");
    const rootStat = await fsp.lstat(found.dir).catch(() => null);
    if (!rootStat || !rootStat.isDirectory() || rootStat.isSymbolicLink()) {
      throw new Error("ROOT_UNAVAILABLE");
    }
    const realRoot = await fsp.realpath(found.dir);
    const q = String(params.query ?? "").trim().toLowerCase();
    const exts = (Array.isArray(params.extensions) ? params.extensions : [])
      .map((x) => String(x || "").trim().toLowerCase().replace(/^\./, ""))
      .filter(Boolean);
    const limit = Math.max(1, Math.min(100, Number(params.limit ?? 40) || 40));

    const items: Array<{ relPath: string; name: string; bytes: number; modifiedAt: string; mtimeMs: number }> = [];
    let visited = 0;
    let truncated = false;
    const isSensitiveName = (name: string) =>
      /^(?:\.env(?:\..+)?|id_rsa.*|id_ed25519.*|.*\.(?:pem|key|pfx|p12|dpapi))$/i.test(name);

    const walk = async (dir: string, depth: number) => {
      if (depth > 8 || visited > 12_000) {
        if (visited > 12_000) truncated = true;
        return;
      }
      let entries: fs.Dirent[];
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        visited++;
        if (visited > 12_000) {
          truncated = true;
          return;
        }
        if (ent.name === ".git" || ent.name === "node_modules" || ent.isSymbolicLink()) continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          await walk(full, depth + 1);
          continue;
        }
        if (!ent.isFile() || isSensitiveName(ent.name)) continue;
        const rel = path.relative(realRoot, full).replace(/\\/g, "/");
        if (rel.startsWith("..") || path.isAbsolute(rel)) continue;
        if (exts.length > 0) {
          const ext = path.extname(ent.name).toLowerCase().replace(/^\./, "");
          if (!exts.includes(ext)) continue;
        }
        if (q && !rel.toLowerCase().includes(q) && !ent.name.toLowerCase().includes(q)) continue;
        try {
          const st = await fsp.lstat(full);
          if (!st.isFile() || st.isSymbolicLink()) continue;
          items.push({
            relPath: rel,
            name: ent.name,
            bytes: st.size,
            modifiedAt: st.mtime.toISOString(),
            mtimeMs: st.mtimeMs,
          });
        } catch {
          /* skip concurrently modified */
        }
      }
    };

    await walk(realRoot, 0);
    items.sort((a, b) => b.mtimeMs - a.mtimeMs);
    if (items.length > limit) truncated = true;
    return {
      rootId: found.rootId,
      rootDir: found.dir,
      items: items.slice(0, limit).map(({ mtimeMs: _m, ...rest }) => rest),
      truncated,
    };
  }

  async readAuthorizedFileChunk(params: {
    rootId: string;
    relPath: string;
    offset?: number;
    length?: number;
  }): Promise<{
    name: string;
    relPath: string;
    totalBytes: number;
    offset: number;
    chunkBase64: string;
    eof: boolean;
    sha256?: string;
  }> {
    const roots = this.listAuthorizedRoots();
    const found = roots.find((r) => r.rootId === params.rootId);
    if (!found) throw new Error("ROOT_NOT_AUTHORIZED");
    const cleanRel = String(params.relPath ?? "").replace(/\\/g, "/").replace(/^\/+/, "");
    if (!cleanRel || cleanRel.split("/").some((seg) => !seg || seg === "." || seg === "..")) {
      throw new Error("INVALID_PATH");
    }
    const baseName = path.posix.basename(cleanRel);
    if (/^(?:\.env(?:\..+)?|id_rsa.*|id_ed25519.*|.*\.(?:pem|key|pfx|p12|dpapi))$/i.test(baseName)) {
      throw new Error("SENSITIVE_FILE_BLOCKED");
    }
    const realRoot = await fsp.realpath(found.dir);
    const candidate = path.resolve(realRoot, ...cleanRel.split("/"));
    const lst = await fsp.lstat(candidate).catch(() => null);
    if (!lst || !lst.isFile() || lst.isSymbolicLink()) throw new Error("FILE_NOT_FOUND");
    const realFile = await fsp.realpath(candidate);
    const rootWithSep = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
    if (
      process.platform === "win32"
        ? !realFile.toLowerCase().startsWith(rootWithSep.toLowerCase())
        : !realFile.startsWith(rootWithSep)
    ) {
      throw new Error("PATH_OUTSIDE_ROOT");
    }
    if (lst.size > 256 * 1024 * 1024) throw new Error("FILE_TOO_LARGE");

    const offset = Math.max(0, Math.floor(Number(params.offset ?? 0) || 0));
    const maxChunk = Math.max(4096, Math.min(2 * 1024 * 1024, Math.floor(Number(params.length ?? 1024 * 1024) || 1024 * 1024)));
    const toRead = Math.max(0, Math.min(maxChunk, lst.size - offset));
    const buf = Buffer.alloc(toRead);
    const fh = await fsp.open(realFile, "r");
    try {
      if (toRead > 0) await fh.read(buf, 0, toRead, offset);
    } finally {
      await fh.close();
    }
    const eof = offset + toRead >= lst.size;
    let sha256: string | undefined;
    if (eof) {
      const hash = crypto.createHash("sha256");
      await new Promise<void>((resolve, reject) => {
        const rs = fs.createReadStream(realFile);
        rs.on("data", (c) => hash.update(c));
        rs.on("end", () => resolve());
        rs.on("error", reject);
      });
      sha256 = hash.digest("hex");
    }
    return {
      name: baseName,
      relPath: cleanRel,
      totalBytes: lst.size,
      offset,
      chunkBase64: buf.toString("base64"),
      eof,
      sha256,
    };
  }

  hasActiveInboundMcpWork(): { active: boolean; count: number; sessions: string[] } {
    const now = Date.now();
    for (const [key, startedAt] of [...this.activeInboundMcpSessions.entries()]) {
      if (now - startedAt > 2 * 3600_000) {
        this.activeInboundMcpSessions.delete(key);
        continue;
      }
      const [ad, sid] = key.split(":");
      const snap = this.polledSessions.find((s) => s.adapterType === ad && s.sessionId === sid);
      if (snap && (snap.state === "done" || snap.state === "error" || snap.state === "idle")) {
        this.activeInboundMcpSessions.delete(key);
      }
    }
    const sessions = [...this.activeInboundMcpSessions.keys()];
    const count = this.inboundMcpLaunching + sessions.length;
    return { active: count > 0, count, sessions };
  }

  hasActiveAgentWork(): boolean {
    if (this.launching || this.collecting || this.fileSource?.busy || this.cua.hasActiveRun()) return true;
    for (const adapter of this.adapters.values()) {
      if (adapter.hasActiveWork?.()) return true;
    }
    return this.polledSessions.some((s) => s.state === "running" || s.state === "thinking");
  }

  getPowerState() {
    return {
      onBattery: this.powerOnBattery,
      lastWakeAt: this.lastWakeAt,
      lastWakeReason: this.lastWakeReason,
      wakeCount: this.wakeCount,
    };
  }

  handlePowerEvent(event: "resume" | "unlock-screen" | "on-battery" | "on-ac" | "suspend", jumpMs?: number) {
    if (event === "on-battery") {
      this.powerOnBattery = true;
      return this.getPowerState();
    }
    if (event === "on-ac") {
      const wasBattery = this.powerOnBattery;
      this.powerOnBattery = false;
      if (wasBattery) this.triggerWakeReconnect("on_ac");
      return this.getPowerState();
    }
    if (event === "resume" || event === "unlock-screen") {
      this.triggerWakeReconnect(event, jumpMs);
    }
    return this.getPowerState();
  }

  triggerWakeReconnect(reason = "wake", jumpMs?: number): void {
    if (this.stopped) return;
    this.wakeCount++;
    this.lastWakeAt = new Date().toISOString();
    this.lastWakeReason = jumpMs ? `${reason}:${Math.round(jumpMs)}ms` : reason;
    this.lastWakeCheckMs = this.clock();

    if (this.cloudUrl && (!this.cloudConnected || this.cloudWs?.readyState !== WebSocket.OPEN)) {
      if (this.cloudReconnectTimer) {
        clearTimeout(this.cloudReconnectTimer);
        this.cloudReconnectTimer = undefined;
      }
      if (this.cloudWs && this.cloudWs.readyState !== WebSocket.OPEN && this.cloudWs.readyState !== WebSocket.CONNECTING) {
        try {
          this.cloudWs.close();
        } catch {
          /* ignore */
        }
      }
      if (!this.cloudWs || this.cloudWs.readyState === WebSocket.CLOSED || this.cloudWs.readyState === WebSocket.CLOSING) {
        this.connectToCloud(1500);
      }
    }

    for (const peerId of this.peerUplinks.keys()) {
      const rt = this.peerRuntimes.get(peerId);
      if (rt?.revoked || rt?.connected) continue;
      if (rt?.reconnectTimer) {
        clearTimeout(rt.reconnectTimer);
        rt.reconnectTimer = undefined;
      }
      if (rt?.ws && rt.ws.readyState === WebSocket.CONNECTING) continue;
      this.connectPeerUplink(peerId, 0, 1500);
    }

    void this.refresh();
  }

  checkWakeClockJump(): boolean {
    const now = this.clock();
    const delta = now - this.lastWakeCheckMs;
    this.lastWakeCheckMs = now;
    if (delta > 15_000) {
      this.triggerWakeReconnect("timer_jump", delta);
      return true;
    }
    return false;
  }

  ingestHook(
    adapterType: AgentAdapterType,
    body: {
      event?: string;
      sessionId?: string;
      title?: string;
      state?: AgentState;
      summary?: string;
      workspacePath?: string;
      approvalTitle?: string;
      approvalDetail?: string;
      currentStep?: string;
      tool?: string;
      tokPerSec?: number;
      outputTokens?: number;
      model?: string;
    }
  ): AgentEvent {
    const sessionId = body.sessionId ?? `${adapterType}-hook-${Date.now()}`;
    const eventName = (body.event ?? "").toLowerCase();
    let state: AgentState = body.state ?? "running";
    if (!body.state) {
      if (eventName.includes("permission") || eventName.includes("approval")) state = "waiting_approval";
      else if (eventName.includes("stop") || eventName.includes("end") || eventName.includes("done")) state = "done";
      else if (eventName.includes("err") || eventName.includes("fail")) state = "error";
      else if (eventName.includes("idle")) state = "idle";
    }

    const nowIso = new Date().toISOString();
    const key = `${adapterType}:${sessionId}`;
    const previous = this.hookSessions.get(key);
    const snapshot: AgentSessionSnapshot = {
      sessionId,
      nodeId: this.nodeId,
      adapterType,
      title: body.title ?? previous?.title ?? `${adapterType} · ${sessionId.slice(0, 12)}`,
      workspacePath: body.workspacePath ?? previous?.workspacePath,
      state,
      summary: body.summary ?? body.event,
      currentStep: body.currentStep ?? body.summary ?? body.event,
      currentTool: body.tool ?? previous?.currentTool,
      tokPerSec: typeof body.tokPerSec === "number" ? body.tokPerSec : previous?.tokPerSec,
      outputTokens: typeof body.outputTokens === "number" ? body.outputTokens : previous?.outputTokens,
      model: body.model ?? previous?.model,
      updatedAt: nowIso,
      metadata: { source: "hook" },
    };
    this.hookSessions.set(key, snapshot);

    const timeline = this.hookTimelines.get(key) ?? [];
    const last = timeline[timeline.length - 1];
    if (last && last.status === "running") {
      last.status = state === "error" ? "error" : "done";
      last.durationMs = Date.now() - Date.parse(last.startedAt);
    }
    timeline.push({
      id: `h${Date.now()}-${timeline.length}`,
      kind:
        state === "waiting_approval" ? "approval" : state === "error" ? "error" : body.tool ? "tool" : "system",
      tool: body.tool,
      title: body.currentStep ?? body.title ?? body.event ?? state,
      detail: body.summary,
      status: state === "running" || state === "thinking" ? "running" : state === "error" ? "error" : "done",
      startedAt: nowIso,
      tokPerSec: body.tokPerSec,
    });
    this.hookTimelines.set(key, timeline.slice(-200));

    if (state === "waiting_approval") {
      const approvalId = `hook-apr-${crypto.randomUUID().slice(0, 8)}`;
      const now = Date.now();
      this.pendingApprovals.set(approvalId, {
        approvalId,
        nodeId: this.nodeId,
        adapterType,
        sessionId,
        actionClass: "run_command",
        title: body.approvalTitle ?? `${adapterType} requires confirmation`,
        detail: body.approvalDetail ?? body.summary ?? "Agent requested user permission via hook",
        targetPath: body.workspacePath,
        createdAt: nowIso,
        expiresAt: new Date(now + this.policy.approvalTimeoutSec * 1000).toISOString(),
        status: "pending",
      });
    }

    const emitted = this.emitEvent({
      adapterType,
      kind: state === "error" ? "major_event" : "state_changed",
      severity: state === "error" ? "critical" : state === "waiting_approval" ? "warning" : "info",
      sessionId,
      state,
      title: snapshot.title,
      summary: snapshot.summary,
    });
    this.broadcastSnapshot();
    this.syncToCloud();
    return emitted;
  }

  async listDirectories(dirPath?: string): Promise<DirListResult> {
    const home = os.homedir();
    const roots: Array<{ label: string; path: string }> = [];
    if (home && fs.existsSync(home)) {
      roots.push({ label: "主目录", path: home });
      const desktop = path.join(home, "Desktop");
      if (fs.existsSync(desktop)) {
        roots.push({ label: "桌面", path: desktop });
      }
    }
    const driveRoots: DirEntry[] = [];
    if (process.platform === "win32") {
      for (let code = 67; code <= 90; code += 1) {
        const letter = String.fromCharCode(code);
        const drivePath = `${letter}:\\`;
        try {
          if (fs.existsSync(drivePath)) {
            roots.push({ label: `${letter}:`, path: drivePath });
            driveRoots.push({ name: `本地磁盘 (${letter}:)`, path: drivePath });
          }
        } catch {
          /* ignore inaccessible drive */
        }
      }
    } else {
      roots.push({ label: "/", path: "/" });
    }

    let raw = (dirPath ?? "").trim();
    if (!raw) {
      if (process.platform === "win32") {
        const entries: DirEntry[] = [...driveRoots];
        if (home && fs.existsSync(home)) {
          entries.push({ name: `主目录 (${path.basename(home) || home})`, path: home });
        }
        return {
          currentPath: "",
          parentPath: undefined,
          roots,
          entries,
          platform: process.platform,
        };
      }
      raw = home || "/";
    }

    if (process.platform === "win32" && /^[A-Za-z]:$/.test(raw)) {
      raw = `${raw}\\`;
    }
    const resolved = path.resolve(raw);
    const parent = path.dirname(resolved);
    const parentPath = parent !== resolved ? parent : process.platform === "win32" ? "" : undefined;

    const SKIP_DIRS = new Set([
      "$recycle.bin",
      "system volume information",
      "recovery",
      "config.msi",
      "msocache",
      "perflogs",
      "documents and settings",
    ]);

    try {
      const dirents = await fsp.readdir(resolved, { withFileTypes: true });
      const entries: DirEntry[] = dirents
        .filter((d) => d.isDirectory() && !SKIP_DIRS.has(d.name.toLowerCase()))
        .sort((a, b) => {
          const aDot = a.name.startsWith(".") ? 1 : 0;
          const bDot = b.name.startsWith(".") ? 1 : 0;
          if (aDot !== bDot) return aDot - bDot;
          return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
        })
        .slice(0, 250)
        .map((d) => ({ name: d.name, path: path.join(resolved, d.name) }));

      return {
        currentPath: resolved,
        parentPath,
        roots,
        entries,
        platform: process.platform,
      };
    } catch (err) {
      return {
        currentPath: resolved,
        parentPath,
        roots,
        entries: [],
        platform: process.platform,
        error: err instanceof Error ? err.message : "无法读取该目录",
      };
    }
  }

  private syncToCloud(): void {
    const node = this.getNodeSnapshot();
    const payload = JSON.stringify({
      type: "state_sync",
      nodeId: this.nodeId,
      displayName: this.displayName,
      lastSeq: this.seq,
      adapters: node.adapters,
      sessions: node.sessions,
      pendingApprovals: node.pendingApprovals,
      cuaActive: node.cuaActive,
    } satisfies WireMessage);
    if (this.cloudWs && this.cloudWs.readyState === WebSocket.OPEN) {
      this.cloudWs.send(payload);
    }
    for (const rt of this.peerRuntimes.values()) {
      if (rt.ws && rt.ws.readyState === WebSocket.OPEN) {
        rt.ws.send(payload);
      }
    }
  }

  private async persistNodeConfig(): Promise<void> {
    if (!this.nodeConfigFilePath) return;
    try {
      await fsp.mkdir(path.dirname(this.nodeConfigFilePath), { recursive: true });
      const payload: PersistedNodeConfig = {
        cloudUrl: this.cloudUrl,
        cloudToken: this.cloudToken,
        displayName: this.displayName,
        ...(this.peerUplinks.size > 0 ? { peers: [...this.peerUplinks.values()] } : {}),
      };
      const tmp = `${this.nodeConfigFilePath}.${crypto.randomUUID()}.tmp`;
      await fsp.writeFile(tmp, JSON.stringify(payload, null, 2), { encoding: "utf8", mode: 0o600 });
      await fsp.rename(tmp, this.nodeConfigFilePath);
    } catch {
      /* ignore write failure */
    }
  }

  async renameNode(nextName: string): Promise<{ nodeId: string; displayName: string }> {
    const clean = String(nextName ?? "").trim().slice(0, 48);
    if (!clean) throw new Error("设备名称不能为空");
    this.displayName = clean;
    await this.persistNodeConfig();
    this.broadcastSnapshot();
    this.syncToCloud();
    return { nodeId: this.nodeId, displayName: this.displayName };
  }

  getPeersStatus() {
    return [...this.peerUplinks.values()].map((p) => {
      const rt = this.peerRuntimes.get(p.peerId);
      return {
        peerId: p.peerId,
        displayName: p.displayName,
        urls: p.urls,
        connected: Boolean(rt?.connected && rt.ws?.readyState === WebSocket.OPEN),
        activeUrl: rt?.activeUrl,
        revoked: Boolean(rt?.revoked),
      };
    });
  }

  async upsertPeerUplink(input: PeerUplinkConfig) {
    const peerId = String(input.peerId ?? "").trim();
    const token = String(input.token ?? "").trim();
    const urls = [...new Set((input.urls ?? []).map(normalizeNodeWsUrl).filter(Boolean))];
    if (!peerId || !token || urls.length === 0) {
      throw new Error("缺少对等设备关联凭证或地址");
    }
    const existing = this.peerUplinks.get(peerId);
    const rt = this.peerRuntimes.get(peerId);
    const tokenChanged = Boolean(existing && existing.token !== token);
    this.peerUplinks.set(peerId, {
      peerId,
      displayName: input.displayName?.trim() || existing?.displayName,
      urls,
      token,
    });
    await this.persistNodeConfig();

    const activeStillValid =
      !tokenChanged &&
      rt?.connected &&
      rt.ws?.readyState === WebSocket.OPEN &&
      Boolean(rt.activeUrl && urls.includes(rt.activeUrl));

    if (!activeStillValid) {
      this.closePeerRuntime(peerId);
      if (!this.stopped) {
        this.connectPeerUplink(peerId, 0, 1000);
      }
    }
    this.broadcastSnapshot();
    return this.getPeersStatus().find((p) => p.peerId === peerId)!;
  }

  async removePeerUplink(peerId: string): Promise<boolean> {
    const clean = String(peerId ?? "").trim();
    const existed = this.peerUplinks.delete(clean);
    this.closePeerRuntime(clean);
    this.peerRuntimes.delete(clean);
    if (existed) {
      await this.persistNodeConfig();
      this.broadcastSnapshot();
    }
    return existed;
  }

  private closePeerRuntime(peerId: string): void {
    const rt = this.peerRuntimes.get(peerId);
    if (!rt) return;
    if (rt.reconnectTimer) {
      clearTimeout(rt.reconnectTimer);
      rt.reconnectTimer = undefined;
    }
    if (rt.heartbeatTimer) {
      clearInterval(rt.heartbeatTimer);
      rt.heartbeatTimer = undefined;
    }
    const oldWs = rt.ws;
    rt.ws = undefined;
    rt.connected = false;
    rt.activeUrl = undefined;
    if (oldWs) {
      try {
        oldWs.removeAllListeners();
        oldWs.on("error", () => {});
        oldWs.close();
      } catch {
        /* ignore */
      }
    }
  }

  getUplinkStatus() {
    return {
      nodeId: this.nodeId,
      displayName: this.displayName,
      cloudUrl: this.cloudUrl ?? "",
      hasToken: Boolean(this.cloudToken),
      cloudConnected: this.cloudConnected,
      peers: this.getPeersStatus(),
    };
  }

  async updateUplink(patch: { cloudUrl?: string; cloudToken?: string; displayName?: string; clearToken?: boolean }) {
    const changingConnection =
      patch.cloudUrl !== undefined || Boolean(patch.clearToken) || patch.cloudToken !== undefined;
    if (!changingConnection) {
      if (patch.displayName !== undefined && patch.displayName.trim()) {
        await this.renameNode(patch.displayName);
      }
      return this.getUplinkStatus();
    }

    this.generation++;
    this.collectionEpoch=crypto.randomUUID();
    this.grants.clear();
    for(const key of this.renewals.keys()){
      const a=this.pendingApprovals.get(key);
      if(a)a.status="expired";
    }
    this.renewals.clear();

    if (patch.displayName !== undefined && patch.displayName.trim()) {
      this.displayName = patch.displayName.trim().slice(0, 48);
    }
    if (patch.cloudUrl !== undefined) {
      const nextUrl = patch.cloudUrl.trim();
      this.cloudUrl = nextUrl ? normalizeNodeWsUrl(nextUrl) : undefined;
    }
    if (patch.clearToken) {
      this.cloudToken = undefined;
    } else if (patch.cloudToken !== undefined && patch.cloudToken.trim()) {
      this.cloudToken = patch.cloudToken.trim();
    }

    await this.persistNodeConfig();

    if (this.cloudReconnectTimer) {
      clearTimeout(this.cloudReconnectTimer);
      this.cloudReconnectTimer = undefined;
    }
    if (this.cloudHeartbeatTimer) {
      clearInterval(this.cloudHeartbeatTimer);
      this.cloudHeartbeatTimer = undefined;
    }
    const oldWs = this.cloudWs;
    this.cloudWs = undefined;
    this.cloudConnected = false;
    if (oldWs) {
      try {
        oldWs.removeAllListeners();
        oldWs.on("error", () => {});
        oldWs.close();
      } catch {
        /* ignore */
      }
    }
    if (!this.stopped && this.cloudUrl) {
      this.connectToCloud();
    }
    this.broadcastSnapshot();
    return this.getUplinkStatus();
  }

  async pairWithCode(params: { cloudUrl: string; code: string; displayName?: string }) {
    let raw = params.cloudUrl.trim();
    if (!raw) throw new Error("请输入目标设备地址");
    if (!/^(https?|wss?):\/\//i.test(raw)) raw = `http://${raw}`;
    const httpBase = raw
      .replace(/^ws(s?):\/\//i, "http$1://")
      .replace(/\/ws\/node\/?$/i, "")
      .replace(/\/+$/, "");

    const nextName = params.displayName?.trim() || this.displayName;
    const res = await fetch(`${httpBase}/api/pairing/claim`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: params.code.trim(),
        nodeId: this.nodeId,
        displayName: nextName,
        osPlatform: os.platform(),
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; nodeToken?: string; error?: string };
    if (!res.ok || !data.ok || !data.nodeToken) {
      throw new Error(data.error || `配对失败 (HTTP ${res.status})`);
    }
    const wsTarget = `${httpBase.replace(/^http/i, "ws")}/ws/node`;
    const uplink = await this.updateUplink({
      cloudUrl: wsTarget,
      cloudToken: data.nodeToken,
      displayName: nextName,
    });
    return { ok: true, httpBase, ...uplink };
  }

  private openHistory(
    includeAntigravity:boolean,
    includeClaude=includeAntigravity,
    includeDsh=includeAntigravity,
    includeWorkBuddy=includeAntigravity,
  ){
    const supported=[
      "codex",
      ...(includeAntigravity?["antigravity"] as const:[]),
      ...(includeClaude?["claude-code"] as const:[]),
      ...(includeDsh?["dsh"] as const:[]),
      ...(includeWorkBuddy?["workbuddy"] as const:[]),
    ] as const;
    const readers=supported.flatMap(adapter=>{
      const read=this.adapters.get(adapter)?.openUsageReader?.();
      return read?[{adapter,read}]:[];
    });
    let next=0;
    return readers.length?async()=>{
      for(let i=0;i<readers.length;i++){
        const {adapter,read}=readers[next];
        next=(next+1)%readers.length;
        const rows=await read();
        if(rows.length)return {adapter,rows};
      }
    }:undefined;
  }

  private startLocalHistory(){
    if(!this.nodeConfigFilePath)return;
    const read=this.openHistory(true);
    if(!read)return;
    let pending:Awaited<ReturnType<typeof read>>;
    const tick=async()=>{
      const timer=this.localMeter;
      let delay=1000;
      try{
        pending??=await read();
        if(timer!==this.localMeter||this.stopped)return;
        if(pending){
          if(this.usage.captureHistory(this.nodeId,pending.rows,pending.adapter)){
            pending=undefined;delay=100;
          }else delay=30000;
        }
      }catch{/* Never block dispatch on an unavailable log. */}
      finally{
        if(!this.stopped&&timer===this.localMeter)this.localMeter=setTimeout(tick,delay);
      }
    };
    this.localMeter=setTimeout(tick,0);
  }

  private attachUplinkProtocol(
    ws: WebSocket,
    ctx: {
      targetUrl: string;
      token: string;
      isPeer: boolean;
      isCurrent: () => boolean;
      onOpen: (startHeartbeat: () => NodeJS.Timeout) => void;
      onClose: (code: number) => void;
    },
  ): void {
    let awaitingPong = false;
    let trustedHost = false;
    try {
      trustedHost = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(ctx.targetUrl).hostname);
    } catch {
      trustedHost = false;
    }
    const trustedHistory = Boolean(ctx.token.trim()) || trustedHost;
    const supportsUsage =
      trustedHistory &&
      Boolean(
        this.adapters.get("codex")?.openUsageReader ||
          this.adapters.get("antigravity")?.openUsageReader ||
          this.adapters.get("claude-code")?.openUsageReader ||
          this.adapters.get("dsh")?.openUsageReader ||
          this.adapters.get("workbuddy")?.openUsageReader,
      );
    let readUsage: ReturnType<KivoLocalDaemon["openHistory"]>;
    let seq = 0,
      busy = false,
      retryAt = 0,
      unconfirmed: { adapter: import("@kivo/protocol").UsageHistoryAdapterType; rows: UsageReading[] } | undefined;
    let meter: ReturnType<typeof setInterval> | undefined;
    const pump = async () => {
      if (
        !readUsage ||
        busy ||
        Date.now() < retryAt ||
        ws.bufferedAmount > 128 * 1024 ||
        !ctx.isCurrent() ||
        ws.readyState !== WebSocket.OPEN
      )
        return;
      busy = true;
      try {
        if (!unconfirmed) {
          unconfirmed = await readUsage();
          if (!unconfirmed) return;
          seq++;
        }
        if (!ctx.isCurrent() || ws.readyState !== WebSocket.OPEN) return;
        retryAt = Date.now() + 30000;
        ws.send(
          JSON.stringify({
            type: "usage_history",
            seq,
            rows: unconfirmed.rows,
            adapter: unconfirmed.adapter,
          } satisfies WireMessage),
        );
      } catch {
        /* Telemetry is optional and never affects dispatch. */
      } finally {
        busy = false;
      }
    };
    ws.on("pong", () => {
      awaitingPong = false;
    });

    ws.on("open", () => {
      if (!ctx.isCurrent()) return;
      const node = this.getNodeSnapshot();
      const { online: _omit, ...rest } = node;
      const hello: WireMessage = {
        type: "hello",
        usageProtocol: supportsUsage ? 1 : undefined,
        collectionEpoch: this.collectionEpoch,
        collectionRenew: true,
        token: ctx.token,
        node: rest,
        lastSeq: this.seq,
      };
      ws.send(JSON.stringify(hello));
      ctx.onOpen(() =>
        setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            if (awaitingPong) {
              ws.terminate();
              return;
            }
            awaitingPong = true;
            ws.ping();
            const snap = this.getNodeSnapshot();
            const hb: WireMessage = {
              type: "heartbeat",
              nodeId: this.nodeId,
              timestamp: new Date().toISOString(),
              lastSeq: this.seq,
              activeSessions: snap.sessions.filter((s) => s.state === "running" || s.state === "thinking").length,
            };
            ws.send(JSON.stringify(hb));
          }
        }, 12_000),
      );
      this.broadcastSnapshot();
    });

    ws.on("message", async (raw) => {
      try {
        const msg = JSON.parse(raw.toString("utf8")) as WireMessage;
        if (!ctx.isCurrent()) return;
        if (msg.type === "usage_ready" && !readUsage && supportsUsage) {
          readUsage = this.openHistory(
            msg.antigravity === true,
            msg.claude === true,
            msg.dsh === true,
            msg.workbuddy === true,
          );
          if (!readUsage) return;
          meter = setInterval(() => void pump(), 1000);
          void pump();
        } else if (msg.type === "usage_ack" && unconfirmed && msg.seq === seq) {
          unconfirmed = undefined;
          retryAt = 0;
          setTimeout(() => void pump(), 100).unref();
        } else if (msg.type === "dispatch_task") {
          let receiver: Receiver | undefined;
          if (msg.request.artifact?.collect && msg.receiver) {
            try {
              receiver = { seal: fileRecipient(msg.receiver), generation: this.generation };
            } catch {
              /* A malformed recipient must not create a grant. */
            }
          }
          const result = await this.dispatchTask(msg.request, msg.cloudDecision, receiver);
          const reply: WireMessage = { type: "dispatch_result", taskId: msg.taskId, result };
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(reply));
        } else if (msg.type === "approval_response") {
          await this.resolveApproval(msg.approvalId, msg.allow, msg.resolvedBy, msg.reason);
        } else if (msg.type === "abort_session") {
          const adapter = this.adapters.get(msg.adapterType);
          await adapter?.abortSession?.(msg.sessionId);
          await this.refresh();
        } else if (msg.type === "rpc_request") {
          let reply: WireMessage;
          try {
            if (msg.method.startsWith("cua_") && !["cua_stop", "cua_revoke", "cua_runs"].includes(msg.method)) {
              if (this.updateHeld || this.stopped) throw Error("正在更新或停止，暂不可执行桌面操作");
              if (
                (msg.method === "cua_capture" || msg.method === "cua_patch_hash" || msg.method === "cua_relocate") &&
                !msg.params.cua?.runId
              )
                throw Error("CUA_NOT_AUTHORIZED");
            }
            const result =
              msg.method === "existing_files"
                ? await (async () => {
                    if (!ctx.isCurrent() || !this.fileSource || this.updateHeld || this.stopped || !ctx.token)
                      throw Error("CHANNEL");
                    try {
                      return await this.fileSource.receive(this.nodeId, msg.params.packet, {
                        cloudUrl: ctx.targetUrl,
                        cloudToken: ctx.token,
                        isPeer: ctx.isPeer,
                      });
                    } catch {
                      throw Error("CHANNEL");
                    }
                  })()
                : msg.method === "renew_file"
                  ? this.requestRenewal(msg.params)
                  : msg.method === "collect_file"
                    ? await this.collectFile(msg.params.attemptId)
                    : msg.method === "dispatch_receipt" && msg.params.attemptId && msg.params.adapterType
                      ? {
                          attemptId: msg.params.attemptId,
                          receipt: this.lookupDispatch(msg.params.attemptId, msg.params.adapterType),
                        }
                      : msg.method === "stop_worker"
                        ? await this.stopWorker(msg.params)
                        : msg.method === "cua_windows"
                          ? await this.cua.listWindows()
                          : msg.method === "cua_inspect"
                            ? await this.cua.inspectWindow(
                                String(msg.params.cua?.hwnd ?? ""),
                                Number(msg.params.cua?.pid ?? 0),
                                Number(msg.params.cua?.maxNodes ?? 200),
                              )
                            : msg.method === "cua_capture"
                              ? await this.cua.captureWindow(
                                  String(msg.params.cua?.hwnd ?? ""),
                                  Number(msg.params.cua?.pid ?? 0),
                                  {
                                    runId: typeof msg.params.cua?.runId === "string" ? msg.params.cua.runId : undefined,
                                    maxNodes: Number(msg.params.cua?.maxNodes ?? 160),
                                    maxWidth: Number(msg.params.cua?.maxWidth ?? 1280),
                                    annotateSom: msg.params.cua?.annotateSom !== false,
                                    format: msg.params.cua?.format === "jpeg" ? "jpeg" : "png",
                                    ...(msg.params.cua?.includeDirtyRoi === true ? { includeDirtyRoi: true } : {}),
                                    ...(typeof msg.params.cua?.drawGrid === "boolean"
                                      ? { drawGrid: msg.params.cua.drawGrid }
                                      : {}),
                                    ...(msg.params.cua?.zoomRect && typeof msg.params.cua.zoomRect === "object"
                                      ? {
                                          zoomRect: msg.params.cua.zoomRect as {
                                            rx: number;
                                            ry: number;
                                            rw: number;
                                            rh: number;
                                          },
                                        }
                                      : {}),
                                  },
                                )
                              : msg.method === "cua_runs"
                                ? this.cua.listRuns()
                                : msg.method === "cua_begin_auto"
                                  ? await (async () => {
                                      const evalRes = evaluatePolicy(this.policy, {
                                        nodeId: this.nodeId,
                                        adapterType: "cua",
                                        actionClass: "desktop_cua",
                                        command: String(msg.params.cua?.goal ?? ""),
                                      });
                                      if (evalRes.decision === "deny")
                                        throw Error(`CUA denied by local policy: ${evalRes.reason}`);
                                      return this.cua.beginAutonomousRun({
                                        requireStartApproval: true,
                                        hwnd: String(msg.params.cua?.hwnd ?? ""),
                                        pid: Number(msg.params.cua?.pid ?? 0),
                                        goal: String(msg.params.cua?.goal ?? "桌面操作"),
                                        maxSteps: Number(msg.params.cua?.maxSteps ?? 14),
                                        ttlSec: Number(msg.params.cua?.ttlSec ?? 240),
                                      });
                                    })()
                                  : msg.method === "cua_step"
                                    ? await this.cua.executeAutonomousStep(
                                        String(msg.params.cua?.runId ?? ""),
                                        (msg.params.cua?.step ?? {}) as unknown as import("@kivo/protocol").CuaActionStep,
                                        {
                                          requireSnapshot: true,
                                          autoCommit:
                                            msg.params.cua?.autoCommit === true &&
                                            this.isTurboPolicy() &&
                                            evaluatePolicy(this.policy, {
                                              nodeId: this.nodeId,
                                              adapterType: "cua",
                                              actionClass: "desktop_cua",
                                              command: "桌面操作",
                                            }).decision === "allow",
                                        },
                                      )
                                    : msg.method === "cua_batch"
                                      ? await this.cua.executeAutonomousBatch(
                                          String(msg.params.cua?.runId ?? ""),
                                          (Array.isArray(msg.params.cua?.steps)
                                            ? msg.params.cua?.steps
                                            : []) as unknown as import("@kivo/protocol").CuaActionStep[],
                                          {
                                            requireSnapshot: true,
                                            autoCommit:
                                              msg.params.cua?.autoCommit === true &&
                                              this.isTurboPolicy() &&
                                              evaluatePolicy(this.policy, {
                                                nodeId: this.nodeId,
                                                adapterType: "cua",
                                                actionClass: "desktop_cua",
                                                command: "桌面操作",
                                              }).decision === "allow",
                                          },
                                        )
                                      : msg.method === "cua_patch_hash"
                                        ? await this.cua.computeVisualAnchor(
                                            String(msg.params.cua?.runId ?? ""),
                                            String(msg.params.cua?.hwnd ?? ""),
                                            Number(msg.params.cua?.rx ?? 500),
                                            Number(msg.params.cua?.ry ?? 500),
                                            typeof msg.params.cua?.halfSize === "number" ? msg.params.cua.halfSize : 32,
                                          )
                                        : msg.method === "cua_relocate"
                                          ? await this.cua.relocateVisualAnchor(
                                              String(msg.params.cua?.runId ?? ""),
                                              String(msg.params.cua?.hwnd ?? ""),
                                              Number(msg.params.cua?.rx ?? 500),
                                              Number(msg.params.cua?.ry ?? 500),
                                              {
                                                patchHash64:
                                                  typeof msg.params.cua?.patchHash64 === "string"
                                                    ? msg.params.cua.patchHash64
                                                    : undefined,
                                                patchDescriptor:
                                                  typeof msg.params.cua?.patchDescriptor === "string"
                                                    ? msg.params.cua.patchDescriptor
                                                    : undefined,
                                                maxHamming:
                                                  typeof msg.params.cua?.maxHamming === "number"
                                                    ? msg.params.cua.maxHamming
                                                    : undefined,
                                                minScore:
                                                  typeof msg.params.cua?.minScore === "number"
                                                    ? msg.params.cua.minScore
                                                    : undefined,
                                                minMargin:
                                                  typeof msg.params.cua?.minMargin === "number"
                                                    ? msg.params.cua.minMargin
                                                    : undefined,
                                              },
                                            )
                                          : msg.method === "cua_finish_auto"
                                            ? this.cua.completeAutonomousRun(
                                                String(msg.params.cua?.runId ?? ""),
                                                typeof msg.params.cua?.summary === "string"
                                                  ? msg.params.cua.summary
                                                  : undefined,
                                                Boolean(msg.params.cua?.failed),
                                              )
                                            : msg.method === "cua_start"
                                              ? await (async () => {
                                                  const evalRes = evaluatePolicy(this.policy, {
                                                    nodeId: this.nodeId,
                                                    adapterType: "cua",
                                                    actionClass: "desktop_cua",
                                                    command: String(
                                                      msg.params.cua?.draftText ?? msg.params.cua?.workflowTitle ?? "",
                                                    ),
                                                  });
                                                  if (evalRes.decision === "deny")
                                                    throw Error(`CUA denied by local policy: ${evalRes.reason}`);
                                                  const rawInput = (msg.params.cua ?? {}) as unknown as StartCuaRunInput;
                                                  return this.cua.startRun({
                                                    ...rawInput,
                                                    requireStartApproval:
                                                      evalRes.decision === "require_approval" ||
                                                      !!rawInput.requireStartApproval,
                                                    autoCommit:
                                                      evalRes.decision === "allow" &&
                                                      this.isTurboPolicy() &&
                                                      rawInput.autoCommit === true,
                                                  });
                                                })()
                                              : msg.method === "cua_approve"
                                                ? await this.approveCua(
                                                    String(msg.params.cua?.runId ?? ""),
                                                    msg.params.cua?.allow === true,
                                                    msg.params.cua?.approvalId,
                                                  )
                                                : msg.method === "cua_stop"
                                                  ? this.cua.stopRun(
                                                      String(msg.params.cua?.runId ?? ""),
                                                      String(msg.params.cua?.reason ?? "远程急停"),
                                                    )
                                                  : msg.method === "cua_revoke"
                                                    ? {
                                                        stopped: this.cua.emergencyStopAll(
                                                          String(msg.params.cua?.reason ?? "全局一键急停"),
                                                        ),
                                                      }
                                                    : msg.method === "sync_policy_mode"
                                                      ? await (async () => {
                                                          if (!ctx.isCurrent() || (ctx.isPeer && !ctx.token))
                                                            throw Error("POLICY_SYNC_DENIED");
                                                          const nextMode = msg.params.policyMode;
                                                          if (
                                                            nextMode !== "strict" &&
                                                            nextMode !== "smart" &&
                                                            nextMode !== "turbo"
                                                          ) {
                                                            throw Error("INVALID_POLICY_MODE");
                                                          }
                                                          const confirmed =
                                                            nextMode === "turbo" && msg.params.confirmTurbo === true;
                                                          const updated = await this.updatePolicy(
                                                            { mode: nextMode },
                                                            confirmed,
                                                          );
                                                          return { ok: true, mode: updated.mode };
                                                        })()
                                                      : msg.method === "rename_node"
                                                        ? await (async () => {
                                                            if (!ctx.isCurrent() || (ctx.isPeer && !ctx.token))
                                                              throw Error("RENAME_DENIED");
                                                            return this.renameNode(String(msg.params.displayName ?? ""));
                                                          })()
                                                        : msg.method === "list_dirs"
                                                          ? await this.listDirectories(msg.params.dirPath)
                                                          : msg.method === "agent_probe_history"
                                                            ? await this.probe.getHistory(this.nodeId, this.displayName)
                                                            : msg.method === "agent_probe_update_bank"
                                                              ? await this.probe.updateReferenceBank()
                                                              : msg.method === "agent_probe_import"
                                                                ? this.probe.importReferenceBank(msg.params.probe?.profiles)
                                                                : msg.method === "agent_probe_start"
                                                                  ? (() => {
                                                                      const job = this.probe.startProbeJob({
                                                                        nodeId: this.nodeId,
                                                                        nodeName: this.displayName,
                                                                        adapterType: String(msg.params.probe?.adapterType ?? "codex") as ProbeAgentType,
                                                                        mode: msg.params.probe?.mode as ProbeMode | undefined,
                                                                        model: typeof msg.params.probe?.model === "string" ? msg.params.probe.model : undefined,
                                                                        effort: typeof msg.params.probe?.effort === "string" ? (msg.params.probe.effort as ProbeEffort) : undefined,
                                                                        rounds: typeof msg.params.probe?.rounds === "number" ? msg.params.probe.rounds : undefined,
                                                                        concurrency: typeof msg.params.probe?.concurrency === "number" ? msg.params.probe.concurrency : undefined,
                                                                      });
                                                                      return { ok: true, async: true, jobId: job.jobId, job };
                                                                    })()
                                                                  : msg.method === "agent_probe_job"
                                                                    ? (() => {
                                                                        const job = this.probe.getProbeJob(String(msg.params.probe?.jobId ?? ""));
                                                                        if (!job) throw new Error("未找到测智任务");
                                                                        return job;
                                                                      })()
                                                                    : msg.method === "agent_probe_cancel"
                                                                      ? await (async () => {
                                                                          const job = await this.probe.cancelProbeJob(String(msg.params.probe?.jobId ?? ""));
                                                                          if (!job) throw new Error("未找到测智任务");
                                                                          return job;
                                                                        })()
                                                                      : msg.method === "agent_probe_record"
                                                                        ? (() => {
                                                                            const rec = this.probe.getRecordDetail(String(msg.params.probe?.probeId ?? ""));
                                                                            if (!rec) throw new Error("未找到测智记录");
                                                                            return rec;
                                                                          })()
                                                                        : msg.method === "agent_probe_delete"
                                                                          ? this.probe.deleteRecord(String(msg.params.probe?.probeId ?? ""))
                                                                          : msg.method === "agent_probe_retry_cleanup"
                                                                            ? await this.probe.retryCleanup(String(msg.params.probe?.probeId ?? ""))
                                                                            : msg.method === "agent_probe"
                                                                              ? await this.probe.runProbe({
                                                                                  nodeId: this.nodeId,
                                                                                  nodeName: this.displayName,
                                                                                  adapterType: String(msg.params.probe?.adapterType ?? "codex") as ProbeAgentType,
                                                                                  mode: msg.params.probe?.mode as ProbeMode | undefined,
                                                                                  model: typeof msg.params.probe?.model === "string" ? msg.params.probe.model : undefined,
                                                                                  effort: typeof msg.params.probe?.effort === "string" ? (msg.params.probe.effort as ProbeEffort) : undefined,
                                                                                  rounds: typeof msg.params.probe?.rounds === "number" ? msg.params.probe.rounds : undefined,
                                                                                  concurrency: typeof msg.params.probe?.concurrency === "number" ? msg.params.probe.concurrency : undefined,
                                                                                })
                                                                : msg.method === "quota"
                                                            ? await this.getQuota(msg.params.adapterType ?? "")
                                                            : msg.method === "session_handoff"
                                                              ? await this.getSessionHandoff(
                                                                  msg.params.adapterType ?? "",
                                                                  msg.params.sessionId ?? "",
                                                                  Boolean((msg.params as any).forceFresh),
                                                                )
                                                              : msg.method === "recent_handoffs"
                                                                ? await this.getRecentHandoffCards(
                                                                    Number((msg.params as any).maxAgeMs || 48 * 3600_000),
                                                                    Number((msg.params as any).maxItems || 40),
                                                                  )
                                                                : msg.method === "authorized_roots"
                                                                  ? this.listAuthorizedRoots()
                                                                  : msg.method === "authorized_search"
                                                                    ? await this.searchAuthorizedRoot({
                                                                        rootId: String((msg.params as any).rootId ?? ""),
                                                                        query: (msg.params as any).query,
                                                                        extensions: (msg.params as any).extensions,
                                                                        limit: (msg.params as any).limit,
                                                                      })
                                                                    : msg.method === "authorized_read_chunk"
                                                                      ? await this.readAuthorizedFileChunk({
                                                                          rootId: String((msg.params as any).rootId ?? ""),
                                                                          relPath: String((msg.params as any).relPath ?? ""),
                                                                          offset: (msg.params as any).offset,
                                                                          length: (msg.params as any).length,
                                                                        })
                                                                      : msg.method === "mcp_inbound_status"
                                                                        ? this.hasActiveInboundMcpWork()
                                                                        : await this.getSessionDetail(
                                                                          msg.params.adapterType ?? "",
                                                                          msg.params.sessionId ?? "",
                                                                        );
            reply = { type: "rpc_response", requestId: msg.requestId, result };
          } catch (err) {
            reply = {
              type: "rpc_response",
              requestId: msg.requestId,
              error: err instanceof Error ? err.message : "rpc failed",
            };
          }
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(reply));
        }
      } catch {
        // Ignore malformed cloud wire message
      }
    });

    ws.on("close", (code) => {
      clearInterval(meter);
      ctx.onClose(code);
    });

    ws.on("error", () => {
      // Close event handles reconnect
    });
  }

  private connectToCloud(backoffMs = 1500): void {
    if (this.stopped || !this.cloudUrl) return;
    const targetUrl = this.cloudUrl;
    const ws = new WebSocket(targetUrl, { handshakeTimeout: 12000 });
    this.cloudWs = ws;
    this.attachUplinkProtocol(ws, {
      targetUrl,
      token: this.cloudToken ?? "",
      isPeer: false,
      isCurrent: () => this.cloudWs === ws,
      onOpen: (startHeartbeat) => {
        this.cloudConnected = true;
        this.cloudHeartbeatTimer = startHeartbeat();
      },
      onClose: (code) => {
        if (this.cloudWs !== ws) return;
        this.cloudConnected = false;
        // R30/v0.8.0 safety invariant: disconnect stops active CUA immediately; reconnect never auto-resumes!
        this.cua.emergencyStopAll("与控制面连接断开，已自动停止桌面操控");
        if (this.cloudHeartbeatTimer) clearInterval(this.cloudHeartbeatTimer);
        this.broadcastSnapshot();
        if (!this.stopped && code !== 4002) {
          const maxBackoff = this.powerOnBattery && !this.hasActiveAgentWork() ? 60_000 : 30_000;
          const nextBackoff = Math.min(backoffMs * 1.6, maxBackoff);
          this.cloudReconnectTimer = setTimeout(() => this.connectToCloud(nextBackoff), backoffMs);
        }
      },
    });
  }

  private connectPeerUplink(peerId: string, urlIdx = 0, backoffMs = 1500): void {
    if (this.stopped) return;
    const peer = this.peerUplinks.get(peerId);
    if (!peer || peer.urls.length === 0 || !peer.token) return;
    const idx = urlIdx % peer.urls.length;
    const targetUrl = peer.urls[idx];
    const rt: PeerUplinkRuntime = this.peerRuntimes.get(peerId) ?? { connected: false };
    this.peerRuntimes.set(peerId, rt);
    if (rt.reconnectTimer) {
      clearTimeout(rt.reconnectTimer);
      rt.reconnectTimer = undefined;
    }
    const ws = new WebSocket(targetUrl, { handshakeTimeout: 8000 });
    rt.ws = ws;
    rt.revoked = false;

    this.attachUplinkProtocol(ws, {
      targetUrl,
      token: peer.token,
      isPeer: true,
      isCurrent: () => this.peerRuntimes.get(peerId)?.ws === ws,
      onOpen: (startHeartbeat) => {
        rt.connected = true;
        rt.activeUrl = targetUrl;
        rt.heartbeatTimer = startHeartbeat();
      },
      onClose: (code) => {
        if (this.peerRuntimes.get(peerId)?.ws !== ws) return;
        const wasConnected = rt.connected;
        rt.connected = false;
        rt.activeUrl = undefined;
        if (rt.heartbeatTimer) {
          clearInterval(rt.heartbeatTimer);
          rt.heartbeatTimer = undefined;
        }
        if (this.cua.hasActiveRun()) {
          this.cua.emergencyStopAll("与关联设备连接断开，已自动停止桌面操控");
        }
        this.broadcastSnapshot();
        if (code === 4003) {
          rt.revoked = true;
          return;
        }
        if (!this.stopped && code !== 4002 && this.peerUplinks.has(peerId)) {
          const currentPeer = this.peerUplinks.get(peerId)!;
          const nextIdx = (idx + 1) % currentPeer.urls.length;
          // Try alternate URLs (e.g. Tailscale after LAN fails) quickly before applying full backoff;
          // when on battery with no active tasks and peers unreachable, stretch backoff up to 60s to save battery.
          const maxPeerBackoff = this.powerOnBattery && !this.hasActiveAgentWork() ? 60_000 : 25_000;
          const delay = wasConnected ? 1500 : nextIdx !== 0 ? 400 : backoffMs;
          const nextBackoff = wasConnected ? 1500 : nextIdx === 0 ? Math.min(backoffMs * 1.6, maxPeerBackoff) : backoffMs;
          rt.reconnectTimer = setTimeout(() => this.connectPeerUplink(peerId, nextIdx, nextBackoff), delay);
        }
      },
    });
  }

  private updateHeld = false;
  private mutations = 0;
  releaseUpdate() { this.updateHeld = false; }
  updateBlocker(hold = false, allowOfflineCloud = false): string | null {
    if (this.mutations) return "等待正在处理的请求结束";
    if (this.collecting || this.fileSource?.busy) return "等待文件取回结束";
    if (this.cua.hasActiveRun()) return "等待桌面受控操控结束";
    if (this.launching || [...this.dispatchReceipts.values()].some(r => !r.settled)) return "正在启动任务";
    if (this.heldTasks.size) return "等待本机审批";
    for (const adapter of this.adapters.values()) if (adapter.hasActiveWork?.()) return "本机 Agent 正在执行任务";
    const reason = sessionBlocker(this.getNodeSnapshot());
    if (reason) return reason;
    if (!allowOfflineCloud && this.cloudUrl && (!this.cloudConnected || this.cloudWs?.readyState !== WebSocket.OPEN))
      return "关联控制面连接中断，等待恢复";
    if (hold) this.updateHeld = true;
    return null;
  }

  async start(): Promise<{ host: string; port: number }> {
    this.stopped = false;
    if (this.policyFilePath && fs.existsSync(this.policyFilePath)) {
      try {
        const saved = JSON.parse(await fsp.readFile(this.policyFilePath, "utf8")) as Partial<PolicyConfig>;
        this.policy = { ...this.policy, ...saved };
      } catch {
        // Fall back to default policy
      }
    }

    this.server = http.createServer(async (req, res) => {
      const mutation = req.method !== "GET" && req.method !== "OPTIONS" && req.method !== "HEAD";
      const stopRequest = req.method==="POST" && /^\/api\/cua\/(?:revoke|runs\/[^/]+\/stop)(?:\?|$)/.test(req.url || "");
      if (mutation && this.updateHeld && !stopRequest) {
        sendJson(res, 503, {error:"Kivo 正在更新，请稍后重试"});
        return;
      }
      if (req.method === "OPTIONS") {
        sendJson(res, 204, {});
        return;
      }

      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
      if (mutation) this.mutations++;
      try {
        if (req.method === "GET" && url.pathname === "/api/health") {
          sendJson(res, 200, {
            ok: true,
            service: "kivo-node", protocol: 1, pid: process.pid,
            nodeId: this.nodeId,
            displayName: this.displayName,
            cloudConnected: this.cloudConnected,
            seq: this.seq,
          });
          return;
        }

        if(req.method==="GET"&&url.pathname==="/api/usage"){
          const origin=req.headers.origin;
          const local=/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
          res.setHeader("Cache-Control","no-store");
          if(!["127.0.0.1","::1","::ffff:127.0.0.1"].includes(req.socket.remoteAddress||"")||
             !local.test("http://"+req.headers.host)||(origin&&origin!=="null"&&!local.test(origin))){
            sendJson(res,403,{error:"仅限本机读取"});return;
          }
          const since=Number(url.searchParams.get("since"));
          sendJson(res,200,this.usage.read(Number.isSafeInteger(since)?since:0));
          return;
        }

        if (req.method === "GET" && url.pathname === "/api/probe/history") {
          sendJson(res, 200, await this.probe.getHistory(this.nodeId, this.displayName));
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/probe/update-bank") {
          const out = await this.probe.updateReferenceBank();
          sendJson(res, 200, out);
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/probe/reference-bank") {
          const body = (await readJsonBody(req)) as { profiles?: unknown };
          const out = this.probe.importReferenceBank(body?.profiles);
          sendJson(res, 200, { ok: true, ...out });
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/probe/run") {
          const body = (await readJsonBody(req)) as {
            adapterType?: string;
            mode?: ProbeMode;
            model?: string;
            effort?: ProbeEffort;
            rounds?: number;
            concurrency?: number;
            wait?: boolean;
          };
          const probeArgs = {
            nodeId: this.nodeId,
            nodeName: this.displayName,
            adapterType: String(body?.adapterType ?? "codex") as ProbeAgentType,
            mode: body?.mode,
            model: body?.model,
            effort: body?.effort,
            rounds: body?.rounds,
            concurrency: body?.concurrency,
          };
          if (body?.wait === true) {
            const out = await this.probe.runProbe(probeArgs);
            sendJson(res, 200, out);
            return;
          }
          const job = this.probe.startProbeJob(probeArgs);
          sendJson(res, 202, { ok: true, async: true, jobId: job.jobId, job });
          return;
        }

        const probeJobCancelMatch = url.pathname.match(/^\/api\/probe\/jobs\/([^/]+)\/cancel$/);
        if (req.method === "POST" && probeJobCancelMatch) {
          const job = await this.probe.cancelProbeJob(decodeURIComponent(probeJobCancelMatch[1]));
          if (!job) sendJson(res, 404, { error: "未找到测智任务" });
          else sendJson(res, 200, job);
          return;
        }

        const probeJobMatch = url.pathname.match(/^\/api\/probe\/jobs\/([^/]+)$/);
        if (req.method === "GET" && probeJobMatch) {
          const job = this.probe.getProbeJob(decodeURIComponent(probeJobMatch[1]));
          if (!job) sendJson(res, 404, { error: "未找到测智任务" });
          else sendJson(res, 200, job);
          return;
        }

        const probeRecordRetryMatch = url.pathname.match(/^\/api\/probe\/records\/([^/]+)\/retry-cleanup$/);
        if (req.method === "POST" && probeRecordRetryMatch) {
          const rec = await this.probe.retryCleanup(decodeURIComponent(probeRecordRetryMatch[1]));
          sendJson(res, 200, rec);
          return;
        }

        const probeRecordMatch = url.pathname.match(/^\/api\/probe\/records\/([^/]+)$/);
        if (probeRecordMatch && req.method === "GET") {
          const rec = this.probe.getRecordDetail(decodeURIComponent(probeRecordMatch[1]));
          if (!rec) sendJson(res, 404, { error: "未找到测智记录" });
          else sendJson(res, 200, rec);
          return;
        }
        if (probeRecordMatch && req.method === "DELETE") {
          sendJson(res, 200, this.probe.deleteRecord(decodeURIComponent(probeRecordMatch[1])));
          return;
        }

        if (req.method === "GET" && url.pathname === "/api/state") {
          const node = this.getNodeSnapshot();
          sendJson(res, 200, {
            node,
            visual: buildAvatarVisualState([node]),
            policy: this.policy,
            cloudConnected: this.cloudConnected,
            recentEvents: this.eventLog.slice(-30),
          });
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/discover") {
          const node = await this.refresh();
          sendJson(res, 200, { node, visual: buildAvatarVisualState([node]) });
          return;
        }

        if (req.method === "GET" && url.pathname === "/api/policy") {
          sendJson(res, 200, this.policy);
          return;
        }

        if (req.method === "PUT" && url.pathname === "/api/policy") {
          const body = (await readJsonBody(req)) as Partial<PolicyConfig>;
          const origin = req.headers.origin;
          const validOrigin =
            !origin ||
            origin === "null" ||
            origin === "http://" + req.headers.host ||
            /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(origin) ||
            origin.startsWith("file://");
          const confirmed =
            ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress || "") &&
            req.headers["x-kivo-risk"] === "confirm-turbo-v1" &&
            validOrigin;
          if(!body||!validModeChange(this.policy,body,confirmed)){sendJson(res,403,{error:"请在本机确认风险"});return}
          const updated = await this.updatePolicy(body,confirmed);
          sendJson(res, 200, updated);
          return;
        }

        if (req.method === "GET" && url.pathname === "/api/uplink") {
          sendJson(res, 200, this.getUplinkStatus());
          return;
        }

        if (req.method === "PUT" && url.pathname === "/api/uplink") {
          const body = (await readJsonBody(req)) as { cloudUrl?: string; cloudToken?: string; displayName?: string; clearToken?: boolean };
          const updated = await this.updateUplink(body);
          sendJson(res, 200, { ok: true, ...updated });
          return;
        }

        if (req.method === "PUT" && url.pathname === "/api/node/name") {
          const body = (await readJsonBody(req)) as { displayName?: string };
          if (!body.displayName?.trim()) {
            sendJson(res, 400, { ok: false, error: "设备名称不能为空" });
            return;
          }
          const updated = await this.renameNode(body.displayName);
          sendJson(res, 200, { ok: true, ...updated });
          return;
        }

        if (url.pathname === "/api/peers" || url.pathname.startsWith("/api/peers/")) {
          if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress || "")) {
            sendJson(res, 403, { ok: false, error: "仅限本机管理对等关联" });
            return;
          }
          if (req.method === "GET" && url.pathname === "/api/peers") {
            sendJson(res, 200, { ok: true, nodeId: this.nodeId, displayName: this.displayName, peers: this.getPeersStatus() });
            return;
          }
          if (req.method === "POST" && url.pathname === "/api/peers") {
            const body = (await readJsonBody(req)) as PeerUplinkConfig;
            try {
              const peer = await this.upsertPeerUplink(body);
              sendJson(res, 200, { ok: true, peer, peers: this.getPeersStatus() });
            } catch (err) {
              sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : "配置对等关联失败" });
            }
            return;
          }
          const peerDelMatch = url.pathname.match(/^\/api\/peers\/([^/]+)$/);
          if (req.method === "DELETE" && peerDelMatch) {
            const removed = await this.removePeerUplink(decodeURIComponent(peerDelMatch[1]));
            sendJson(res, 200, { ok: true, removed, peers: this.getPeersStatus() });
            return;
          }
        }

        if (req.method === "POST" && url.pathname === "/api/pair") {
          const body = (await readJsonBody(req)) as { cloudUrl?: string; code?: string; displayName?: string };
          if (!body.cloudUrl?.trim() || !body.code?.trim()) {
            sendJson(res, 400, { ok: false, error: "需要目标设备地址和 6 位关联码" });
            return;
          }
          try {
            const paired = await this.pairWithCode({
              cloudUrl: body.cloudUrl,
              code: body.code,
              displayName: body.displayName,
            });
            sendJson(res, 200, paired);
          } catch (err) {
            sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : "配对失败" });
          }
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/dispatch") {
          const body = (await readJsonBody(req)) as DispatchTaskRequest;
          if (!body.adapterType || !body.prompt) {
            sendJson(res, 400, { error: "adapterType and prompt are required" });
            return;
          }
          const result = await this.dispatchTask(body);
          const status = result.dispatched ? 200 : result.requiresApproval ? 202 : 403;
          sendJson(res, status, result);
          return;
        }

        const approveMatch = url.pathname.match(/^\/api\/approvals\/([^/]+)\/resolve$/);
        if (req.method === "POST" && approveMatch) {
          const body = (await readJsonBody(req)) as { allow: boolean; resolvedBy?: string; reason?: string };
          const out = await this.resolveApproval(
            decodeURIComponent(approveMatch[1]),
            Boolean(body.allow),
            body.resolvedBy ?? "local-ui",
            body.reason
          );
          if (!out.approval) {
            sendJson(res, 404, { error: "Approval not found" });
            return;
          }
          sendJson(res, 200, out);
          return;
        }

        const iconMatch = url.pathname.match(/^\/api\/icons\/([a-z0-9_-]+)$/i);
        if (req.method === "GET" && iconMatch) {
          const file = path.join(ICON_DIR, `${iconMatch[1].toLowerCase()}.png`);
          if (!fs.existsSync(file)) {
            sendJson(res, 404, { error: "No icon" });
            return;
          }
          res.writeHead(200, {
            "Content-Type": "image/png",
            "Cache-Control": "public, max-age=86400",
            "Access-Control-Allow-Origin": "*",
          });
          fs.createReadStream(file).pipe(res);
          return;
        }

        if (req.method === "GET" && url.pathname === "/api/cua/hud") {
          sendJson(res, 200, this.cua.getActiveHudSnapshot());
          return;
        }

        if (req.method === "GET" && url.pathname === "/api/cua/windows") {
          const result = await this.cua.listWindows();
          sendJson(res, 200, result);
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/cua/inspect") {
          const body = (await readJsonBody(req)) as { hwnd?: string; pid?: number; maxNodes?: number };
          const result = await this.cua.inspectWindow(String(body.hwnd ?? ""), Number(body.pid ?? 0), Number(body.maxNodes ?? 200));
          sendJson(res, 200, result);
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/cua/capture") {
          const body = (await readJsonBody(req)) as {
            hwnd?: string;
            pid?: number;
            maxNodes?: number;
            maxWidth?: number;
            annotateSom?: boolean;
            format?: "png" | "jpeg";
            runId?: string;
          };
          if (!body.runId || !this.cua.getRun(body.runId)?.autonomous) {
            sendJson(res,403,{error:"窗口截图须先完成本次授权"});
            return;
          }
          const result = await this.cua.captureWindow(String(body.hwnd ?? ""), Number(body.pid ?? 0), body);
          sendJson(res, 200, result);
          return;
        }

        if (req.method === "GET" && url.pathname === "/api/cua/runs") {
          sendJson(res, 200, { runs: this.cua.listRuns() });
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/cua/run") {
          const body = (await readJsonBody(req)) as StartCuaRunInput;
          const evalRes = evaluatePolicy(this.policy, {
            nodeId: this.nodeId,
            adapterType: "cua",
            actionClass: "desktop_cua",
            command: String(body.draftText ?? body.workflowTitle ?? ""),
          });
          if (evalRes.decision === "deny") {
            sendJson(res, 403, { error: `桌面操控被策略拒绝：${evalRes.reason}` });
            return;
          }
          const run = await this.cua.startRun({
            ...body,
            requireStartApproval: evalRes.decision === "require_approval" || body.requireStartApproval===true,
            autoCommit: evalRes.decision === "allow" && this.isTurboPolicy() && body.autoCommit !== false,
          });
          sendJson(res, 200, { ok: run.state !== "failed" && run.state !== "stopped", run, error:run.stopReason });
          return;
        }

        const cuaApproveMatch = url.pathname.match(/^\/api\/cua\/runs\/([^/]+)\/approve$/);
        if (req.method === "POST" && cuaApproveMatch) {
          const body = (await readJsonBody(req)) as { allow?: boolean };
          const run = await this.approveCua(decodeURIComponent(cuaApproveMatch[1]), body.allow === true, (body as {approvalId?:string}).approvalId);
          const ok = run.state !== "failed" && (body.allow === false || run.state !== "stopped");
          sendJson(res, 200, { ok, run, error: ok ? undefined : run.stopReason });
          return;
        }

        const cuaStopMatch = url.pathname.match(/^\/api\/cua\/runs\/([^/]+)\/stop$/);
        if (req.method === "POST" && cuaStopMatch) {
          const body = (await readJsonBody(req)) as { reason?: string };
          const run = this.cua.stopRun(decodeURIComponent(cuaStopMatch[1]), body.reason || "本机一键急停");
          sendJson(res, 200, { ok: true, run });
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/cua/revoke") {
          const stopped = this.cua.emergencyStopAll("本机全局撤权与急停");
          sendJson(res, 200, { ok: true, stopped });
          return;
        }

        if (req.method === "GET" && url.pathname === "/api/fs/dirs") {
          const result = await this.listDirectories(url.searchParams.get("path") ?? undefined);
          sendJson(res, 200, result);
          return;
        }

        const quotaMatch = url.pathname.match(/^\/api\/quota\/([^/]+)$/);
        if (req.method === "GET" && quotaMatch) {
          const quota = await this.getQuota(decodeURIComponent(quotaMatch[1]), url.searchParams.get("refresh") === "1");
          if (!quota) {
            sendJson(res, 404, { error: "Quota not supported" });
            return;
          }
          sendJson(res, 200, quota);
          return;
        }

        const handoffMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/([^/]+)\/handoff$/);
        if (req.method === "GET" && handoffMatch) {
          const card = await this.getSessionHandoff(
            decodeURIComponent(handoffMatch[1]),
            decodeURIComponent(handoffMatch[2]),
            url.searchParams.get("refresh") === "1",
          );
          if (!card) {
            sendJson(res, 404, { ok: false, error: "未找到该会话记录，无法生成交接卡" });
            return;
          }
          sendJson(res, 200, { ok: true, cached: false, card });
          return;
        }

        if (req.method === "GET" && url.pathname === "/api/handoff/recent") {
          if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress || "")) {
            sendJson(res, 403, { ok: false, error: "仅限本机读取预缓存交接卡" });
            return;
          }
          const cards = await this.getRecentHandoffCards();
          sendJson(res, 200, { ok: true, nodeId: this.nodeId, nodeName: this.displayName, cards });
          return;
        }

        if (req.method === "GET" && url.pathname === "/api/mcp/inbound-status") {
          if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress || "")) {
            sendJson(res, 403, { ok: false, error: "仅限本机查询 MCP 入站状态" });
            return;
          }
          sendJson(res, 200, { ok: true, ...this.hasActiveInboundMcpWork() });
          return;
        }

        if (url.pathname === "/api/power") {
          if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress || "")) {
            sendJson(res, 403, { ok: false, error: "仅限本机电源管理" });
            return;
          }
          if (req.method === "GET") {
            sendJson(res, 200, { ok: true, ...this.getPowerState() });
            return;
          }
          if (req.method === "POST") {
            const body = (await readJsonBody(req)) as { event?: string; jumpMs?: number };
            const ev = String(body?.event ?? "");
            if (!["resume", "unlock-screen", "on-battery", "on-ac", "suspend"].includes(ev)) {
              sendJson(res, 400, { ok: false, error: "无效电源事件" });
              return;
            }
            const state = this.handlePowerEvent(ev as any, typeof body?.jumpMs === "number" ? body.jumpMs : undefined);
            sendJson(res, 200, { ok: true, ...state });
            return;
          }
        }

        const detailMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/([^/]+)$/);
        if (req.method === "GET" && detailMatch) {
          const detail = await this.getSessionDetail(
            decodeURIComponent(detailMatch[1]),
            decodeURIComponent(detailMatch[2])
          );
          if (!detail) {
            sendJson(res, 404, { error: "Session not found" });
            return;
          }
          sendJson(res, 200, detail);
          return;
        }

        const abortMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/([^/]+)\/abort$/);
        if (req.method === "POST" && abortMatch) {
          const attemptId = url.searchParams.get("run") ?? undefined;
          const ok = await this.stopWorker({adapterType:decodeURIComponent(abortMatch[1]),sessionId:decodeURIComponent(abortMatch[2]),attemptId}).catch(()=>false);
          sendJson(res, ok ? 200 : 409, { ok });
          return;
        }

        const focusMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/([^/]+)\/focus$/);
        if (req.method === "POST" && focusMatch) {
          const adapter = this.adapters.get(decodeURIComponent(focusMatch[1]));
          if (!adapter?.focusSession) {
            sendJson(res, 404, { error: "Focus not supported by adapter" });
            return;
          }
          await adapter.focusSession(decodeURIComponent(focusMatch[2]));
          sendJson(res, 200, { ok: true });
          return;
        }

        const hookMatch = url.pathname.match(/^\/api\/hooks\/([^/]+)$/);
        if (req.method === "POST" && hookMatch) {
          const body = (await readJsonBody(req)) as Record<string, unknown>;
          const event = this.ingestHook(decodeURIComponent(hookMatch[1]), body);
          sendJson(res, 200, { ok: true, event });
          return;
        }

        sendJson(res, 404, { error: "Not found" });
      } catch (err) {
        sendJson(res, 500, { error: err instanceof Error ? err.message : "Internal error" });
      } finally { if (mutation) this.mutations--; }
    });

    this.wss = new WebSocketServer({ server: this.server, path: "/ws" });
    void extractAgentIcons().catch(() => undefined);
    this.wss.on("connection", (ws) => {
      const node = this.getNodeSnapshot();
      ws.send(
        JSON.stringify({
          type: "snapshot",
          node,
          visual: buildAvatarVisualState([node]),
          policy: this.policy,
          cloudConnected: this.cloudConnected,
        })
      );
    });

    await new Promise<void>((resolve) => {
      this.server!.listen(this.port, this.host, () => resolve());
    });

    await this.refresh();
    this.startLocalHistory();
    this.lastWakeCheckMs = this.clock();
    if (this.wakeWatchIntervalMs > 0) {
      this.wakeWatchTimer = setInterval(() => {
        this.checkWakeClockJump();
      }, this.wakeWatchIntervalMs);
      this.wakeWatchTimer.unref?.();
    }
    let idleTickSkip = false;
    if (this.pollIntervalMs > 0) {
      this.pollTimer = setInterval(() => {
        if (this.powerOnBattery && !this.hasActiveAgentWork()) {
          idleTickSkip = !idleTickSkip;
          if (idleTickSkip) return;
        } else {
          idleTickSkip = false;
        }
        void this.refresh();
      }, this.pollIntervalMs);
    }

    if (this.cloudUrl) {
      this.connectToCloud();
    }
    for (const peerId of this.peerUplinks.keys()) {
      this.connectPeerUplink(peerId, 0);
    }

    return this.getAddress();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.localMeter);
    this.localMeter=undefined;
    this.usage.close();
    this.cua.dispose();
    this.generation++;
    this.collectionEpoch=crypto.randomUUID();
    this.grants.clear();
    for (const id of [...this.heldTasks.keys(),...this.renewals.keys()]) {
      this.closeHeld(id);
      const a = this.pendingApprovals.get(id);
      if (a) a.status = "expired";
    }
    if (this.wakeWatchTimer) clearInterval(this.wakeWatchTimer);
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.cloudHeartbeatTimer) clearInterval(this.cloudHeartbeatTimer);
    if (this.cloudReconnectTimer) clearTimeout(this.cloudReconnectTimer);
    this.cloudWs?.close();
    for (const peerId of [...this.peerRuntimes.keys()]) {
      this.closePeerRuntime(peerId);
    }
    this.peerRuntimes.clear();
    this.wss?.close();
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
    }
  }
}
