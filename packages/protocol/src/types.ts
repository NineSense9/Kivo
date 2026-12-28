export type AgentState =
  | "offline"
  | "idle"
  | "thinking"
  | "running"
  | "waiting_approval"
  | "paused"
  | "done"
  | "error";

export type BuiltinAdapterType =
  | "antigravity"
  | "dsh"
  | "codex"
  | "workbuddy"
  | "claude-code"
  | "cursor";

export type AgentAdapterType = BuiltinAdapterType | (string & {});

export interface AdapterCapabilities {
  l1Watch: boolean;
  l2Dispatch: boolean;
  workspaceDispatch?: boolean;
  codexSandbox?: boolean;
  leanCodex?: boolean;
  artifactCheck?: boolean;
  artifactCollect?: boolean;
  l2Approve: boolean;
  l2Abort: boolean;
  l2FocusWindow: boolean;
}

export interface AgentModelOption {
  id: string;
  label: string;
}

export interface AgentDiscoveryResult {
  type: AgentAdapterType;
  displayName: string;
  installed: boolean;
  running: boolean;
  version?: string;
  installPath?: string;
  dataDir?: string;
  availableModels?: AgentModelOption[];
  capabilities: AdapterCapabilities;
  codexCliStatus?: "pending" | "failed" | "missing" | "ready";
  notes?: string;
}

export interface SessionProgress {
  done: number;
  total: number;
}

// Narrow telemetry only. No request body, path, response or session identifiers.
export interface UsageEvent {
  at:number;
  turnStart?:number;
  model?:string;
  input?:number;
  cache?:number;
  output?:number;
  thinking?:number;
  speed?:number;
}

export type UsageReading = UsageEvent & {sessionId:string};

export interface AgentSessionSnapshot {
  usage?: UsageEvent[];
  sessionId: string;
  nodeId: string;
  adapterType: AgentAdapterType;
  title: string;
  workspacePath?: string;
  state: AgentState;
  summary?: string;
  pid?: number;
  updatedAt: string;
  startedAt?: string;
  /** Human readable label of the step the agent is currently executing. */
  currentStep?: string;
  /** Tool name of the current / last step, e.g. run_command, edit_file, cua. */
  currentTool?: string;
  /** Most recent measured output speed (tokens / second). */
  tokPerSec?: number;
  model?: string;
  progress?: SessionProgress;
  /** Output tokens observed in the recent log window. */
  outputTokens?: number;
  /** Number of currently running subagents spawned by this session. */
  activeSubagents?: number;
  metadata?: Record<string, unknown>;
}

export interface SubagentSnapshot {
  id: string;
  role: string;
  type?: string;
  state: AgentState;
  task?: string;
  currentTool?: string;
  startedAt: string;
  updatedAt?: string;
}

// --- Session detail / execution timeline ---

export type TimelineStepKind =
  | "user"
  | "phase"
  | "thinking"
  | "tool"
  | "message"
  | "system"
  | "approval"
  | "error";

export interface TimelineStep {
  id: string;
  kind: TimelineStepKind;
  title: string;
  detail?: string;
  tool?: string;
  status: "done" | "running" | "error" | "pending";
  startedAt: string;
  durationMs?: number;
  outputTokens?: number;
  tokPerSec?: number;
}

export interface PlanItem {
  title: string;
  status: "pending" | "in_progress" | "done" | "skipped" | "failed";
}

export interface SessionMetrics {
  usageReported?: boolean;
  stepsReported?: boolean;
  outputTokens: number;
  inputTokens: number;
  cacheReadTokens?: number;
  lastTokPerSec?: number;
  avgTokPerSec?: number;
  peakTokPerSec?: number;
  tokPerSecHistory: number[];
  stepCount: number;
  toolCalls: number;
  durationSec: number;
  model?: string;
}

export interface SessionDetail {
  sessionId: string;
  nodeId: string;
  adapterType: AgentAdapterType;
  title: string;
  state: AgentState;
  workspacePath?: string;
  currentStep?: string;
  /** Tool name of the current / last step, e.g. run_command, edit_file, cua. */
  currentTool?: string;
  plan: PlanItem[];
  steps: TimelineStep[];
  subagents?: SubagentSnapshot[];
  metrics: SessionMetrics;
  updatedAt: string;
  /** Where the detail came from, e.g. "transcript", "rollout", "hook", "snapshot". */
  source: string;
}

export interface PendingApproval {
  collectionUntil?: string;
  dispatchResult?: DispatchTaskResult;
  approvalId: string;
  nodeId: string;
  adapterType: AgentAdapterType;
  sessionId?: string;
  actionClass: ActionClass;
  title: string;
  detail: string;
  command?: string;
  targetPath?: string;
  createdAt: string;
  expiresAt: string;
  status: "pending" | "approved" | "denied" | "expired";
  escalatedToIm?: boolean;
  escalatedToEmail?: boolean;
  resolvedBy?: string;
  resolvedAt?: string;
}

export interface MachineNode {
  nodeId: string;
  displayName: string;
  hostname: string;
  osPlatform: string;
  arch: string;
  online: boolean;
  lastHeartbeatAt: string;
  tags: string[];
  adapters: AgentDiscoveryResult[];
  sessions: AgentSessionSnapshot[];
  pendingApprovals: PendingApproval[];
  cuaActive?: boolean;
}

export type ArtifactRule = { output: string; source?: string; collect?: true };
export interface ArtifactProof {
  ruleHash: string;
  status: "verified" | "missing" | "empty" | "unchanged" | "mismatch" | "source_changed" | "unreadable";
  bytes?: number;
  sha256?: string;
}

export interface ToolSpan {
  kind:"command"|"file"|"mcp"|"tool";name?:string;reason?:"timeout"|"denied"|"exit"|"failed";
  startedAt:string;
  endedAt?:string;
  failed?:boolean;
  gapMs?:number;
}
export interface ExecutionProof {
  toolSpans?:ToolSpan[];
  firstOutputAt?:string;
  verifiedAt?:string;
  approvedAt?:string;
  threadReadyAt?:string;
  responseStartedAt?:string;
  recoveredAt?:string;
  firstMessageAt?: string;
  firstToolAt?: string;
  turnEndedAt?: string;
  processExitedAt?: string;
  failure?: "incomplete" | "turn" | "tools" | "exit";
  artifact?: ArtifactProof;
  failedTools?: number;
  state: "done" | "error" | "stopped";
  endedAt: string;
  startedAt?: string;
  exitCode?: number;
  toolCalls?: number;
  outputTokens?: number;
}

export interface DispatchTaskRequest {
  approvalEach?: boolean;
  approvedAt?:string;
  autoCollect?: true;
  artifact?: ArtifactRule;
  lean?:true;
  codexSandbox?: "read-only" | "workspace-write";
  requestId?: string;
  nodeId?: string;
  nodeTag?: string;
  adapterType: AgentAdapterType;
  /** Optional existing session/conversation ID to continue instead of starting a new session. */
  sessionId?: string;
  prompt: string;
  title?: string;
  workspacePath?: string;
  model?: string;
  source?: "pet" | "plugin" | "web" | "im" | "voice" | "cloud" | "mcp";
}

export interface DispatchTaskResult {
  preflightFailed?: boolean;
  execution?: ExecutionProof;
  requestId?: string;
  taskId?: string;
  /** The node may have started work despite a missing acknowledgement. */
  uncertain?: boolean;
  dispatched: boolean;
  queued?: boolean;
  requiresApproval?: boolean;
  approvalId?: string;
  nodeId: string;
  adapterType: AgentAdapterType;
  sessionId?: string;
  message: string;
}

export interface OfflineTask {
  taskId: string;
  targetNodeId: string;
  request: DispatchTaskRequest;
  createdAt: string;
  status: "queued" | "dispatched" | "failed" | "cancelled";
  lastError?: string;
}

export interface AgentEvent {
  seq: number;
  eventId: string;
  timestamp: string;
  nodeId: string;
  adapterType: AgentAdapterType;
  kind:
    | "session_upsert"
    | "session_removed"
    | "state_changed"
    | "approval_requested"
    | "approval_resolved"
    | "major_event"
    | "adapter_health";
  sessionId?: string;
  state?: AgentState;
  title?: string;
  summary?: string;
  severity?: "info" | "warning" | "critical";
  payload?: Record<string, unknown>;
}

// --- Quota / remaining usage ---

export interface QuotaItem {
  label: string;
  /** 0..1 remaining share when known. */
  remainingFraction?: number;
  remaining?: number;
  total?: number;
  unit?: string;
  resetAt?: string;
  note?: string;
}

export interface AgentQuota {
  adapterType: AgentAdapterType;
  plan?: string;
  account?: string;
  items: QuotaItem[];
  updatedAt: string;
  source: string;
  note?: string;
  error?: string;
}

export interface AgentAdapter {
  readonly type: AgentAdapterType;
  readonly displayName: string;
  hasActiveWork?(): boolean;
  openUsageReader?(): () => Promise<UsageReading[]>;
  discover(): Promise<AgentDiscoveryResult>;
  listSessions(nodeId: string): Promise<AgentSessionSnapshot[]>;
  subscribe?(nodeId: string, onEvent: (event: Omit<AgentEvent, "seq">) => void): () => void;
  getSessionDetail?(nodeId: string, sessionId: string): Promise<SessionDetail | null>;
  getQuota?(): Promise<AgentQuota | null>;
  dispatchTask?(req: DispatchTaskRequest, onSettled?: (session:AgentSessionSnapshot)=>void, onProgress?: (session:AgentSessionSnapshot)=>void): Promise<{ sessionId: string; message?: string }>;
  respondApproval?(approvalId: string, allow: boolean, reason?: string): Promise<void>;
  abortSession?(sessionId: string, runId?: string): Promise<void>;
  focusSession?(sessionId: string): Promise<void>;
}

// --- Permission Policy Types ---

export type PermissionTier = "observer" | "copilot" | "autopilot";

export type ActionClass =
  | "read_status"
  | "read_logs"
  | "dispatch_task"
  | "modify_files"
  | "run_command"
  | "git_push"
  | "delete_files"
  | "desktop_cua"
  | "cross_machine";

export type PolicyDecision = "allow" | "require_approval" | "deny";

export interface PermissionRule {
  id: string;
  name?: string;
  scopeNode: string; // "*" or specific nodeId
  scopeAgent: AgentAdapterType | "*";
  actionClass: ActionClass | "*";
  pathPrefix?: string;
  commandPattern?: string;
  decision: PolicyDecision;
  priority?: number;
}

export interface PolicyConfig {
  mode?: "strict" | "smart" | "turbo";
  tier: PermissionTier;
  approvalTimeoutSec: number;
  escalateToIm: boolean;
  escalateToEmail: boolean;
  workspaceWhitelist: string[];
  commandBlacklist: string[];
  rules: PermissionRule[];
}

export interface PolicyEvaluationRequest {
  nodeId: string;
  adapterType: AgentAdapterType;
  actionClass: ActionClass;
  workspacePath?: string;
  command?: string;
}

export interface PolicyEvaluationResult {
  decision: PolicyDecision;
  reason: string;
  matchedRuleId?: string;
  tierApplied: PermissionTier;
}

// --- Custom Avatar / Skin API ---

export interface AvatarVisualState {
  aggregateState: AgentState;
  onlineNodes: number;
  totalNodes: number;
  activeSessions: number;
  pendingApprovals: number;
  errorCount: number;
  voiceActive: boolean;
  voiceAmplitude: number; // 0..1
  latestHeadline?: string;
}

export interface AvatarSkinManifest {
  id: string;
  name: string;
  version: string;
  author?: string;
  kind: "orb" | "svg" | "lottie" | "codex-spritesheet" | "custom-iframe";
  entry: string;
  description?: string;
  spriteMeta?: {
    columns: number;
    rows: number;
    frameWidth: number;
    frameHeight: number;
  };
}

// --- Multi-Protocol BYOK LLM Provider & Dual-Mode Voice Types ---

export type LlmApiProtocol =
  | "openai-chat"
  | "openai-responses"
  | "anthropic-messages"
  | "gemini-generate"
  | "ollama-native";

export interface LlmProviderProfile {
  id: string;
  name: string;
  protocol: LlmApiProtocol;
  baseUrl: string;
  apiKey?: string;
  model: string;
  extraHeaders?: Record<string, string>;
}

export type VoiceMode = "auto" | "cascade" | "realtime";

export type VoiceEotProfile = "fast" | "balanced" | "patient";

export type RealtimeVoiceProvider =
  | "qwen-omni-realtime"
  | "openai-realtime"
  | "gemini-live"
  | "custom-realtime";

export interface VoiceConfig {
  mode: VoiceMode;
  idleHangupSec: number;
  bargeInEnabled: boolean;
  autoFallback?: boolean;
  eotProfile?: VoiceEotProfile;
  llm: {
    protocol: LlmApiProtocol;
    baseUrl: string;
    apiKey?: string;
    model: string;
    extraHeaders?: Record<string, string>;
    systemPrompt?: string;
  };
  providers?: LlmProviderProfile[];
  activeProviderId?: string;
  asr?: {
    provider:
      | "browser-webspeech"
      | "windows-sapi"
      | "funasr-local"
      | "openai-whisper"
      | "dashscope-asr"
      | "volcengine"
      | "deepgram";
    endpoint?: string;
    apiKey?: string;
    model?: string;
    language?: string;
  };
  tts?: {
    provider:
      | "browser-speech"
      | "edge-tts"
      | "kokoro-local"
      | "cosyvoice"
      | "dashscope-tts"
      | "openai-tts";
    endpoint?: string;
    apiKey?: string;
    model?: string;
    voice?: string;
    speed?: number;
  };
  realtime?: {
    provider: RealtimeVoiceProvider;
    endpoint?: string;
    apiKey?: string;
    model?: string;
    voice?: string;
    inputSampleRate?: number;
  };
}

export interface DirEntry {
  name: string;
  path: string;
}

export interface DirListResult {
  currentPath: string;
  parentPath?: string;
  roots: Array<{ label: string; path: string }>;
  entries: DirEntry[];
  platform: string;
  error?: string;
}

// --- Hive / Swarm Multi-Agent Orchestration Types ---

export type HiveQueenMode = "agent" | "llm";

export interface HiveQueenConfig {
  mode: HiveQueenMode;
  nodeId?: string;
  adapterType?: AgentAdapterType;
  model?: string;
  sessionId?: string;
  workspacePath?: string;
}

export type HiveWorkerStatus =
  | "reconciling"
  | "stop_unconfirmed"
  | "draft"
  | "queued"
  | "running"
  | "waiting_approval"
  | "done"
  | "error"
  | "aborted";

export interface HiveWorkerTask {
  workerId: string;
  role: string;
  title: string;
  prompt: string;
  nodeId?: string;
  adapterType: AgentAdapterType;
  model?: string;
  workspacePath?: string;
  dependsOn?: string[];
  status: HiveWorkerStatus;
  /** One transport identity per attempt. The logical key is hiveId + workerId. */
  attemptId?: string;
  sessionId?: string;
  approvalId?: string;
  currentStep?: string;
  tokPerSec?: number;
  outputTokens?: number;
  summary?: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface HiveBlackboardEntry {
  id: string;
  author: string;
  kind: "note" | "decision" | "result" | "warning" | "review";
  content: string;
  createdAt: string;
}

export type HiveStatus =
  | "planning"
  | "ready"
  | "running"
  | "reviewing"
  | "completed"
  | "aborted"
  | "error";

export interface HiveSession {
  approvalEach?: boolean;
  hiveId: string;
  title: string;
  goal: string;
  status: HiveStatus;
  queen: HiveQueenConfig;
  queenSessionId?: string;
  queenApprovalId?: string;
  queenAttemptId?: string;
  queenStatusNote?: string;
  planFilePath?: string;
  maxConcurrency: number;
  workers: HiveWorkerTask[];
  blackboard: HiveBlackboardEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface PeerLinkSummary {
  peerId: string;
  nodeId: string;
  displayName: string;
  osPlatform?: string;
  endpoints: string[];
  activeEndpoint?: string;
  channelKind?: "lan" | "tailscale" | "zerotier";
  offlineHint?: string;
  status: "allowed" | "revoked";
  online: boolean;
  pairedAt: string;
  lastSeenAt?: string;
  lastSyncAt?: string;
}

export type UsageHistoryAdapterType = "codex" | "antigravity" | "claude-code" | "dsh" | "workbuddy";

// --- Cloud <-> Daemon Wire Protocol ---

export type WireMessage =
  | { type:"usage_ready"; antigravity?:boolean; claude?:boolean; dsh?:boolean; workbuddy?:boolean }
  | { type:"usage_history"; adapter?:UsageHistoryAdapterType; seq:number; rows:UsageReading[] }
  | { type:"usage_ack"; seq:number }
  | {
      type: "hello";
      usageProtocol?: 1;
      collectionEpoch?:string;
      collectionRenew?:boolean;
      token: string;
      node: Omit<MachineNode, "online">;
      lastSeq: number;
    }
  | {
      type: "heartbeat";
      nodeId: string;
      timestamp: string;
      lastSeq: number;
      activeSessions: number;
    }
  | {
      type: "state_sync";
      nodeId: string;
      displayName?: string;
      lastSeq: number;
      adapters: AgentDiscoveryResult[];
      sessions: AgentSessionSnapshot[];
      pendingApprovals: PendingApproval[];
      cuaActive?: boolean;
    }
  | {
      type: "event";
      event: AgentEvent;
    }
  | {
      type: "dispatch_task";
      receiver?: string;
      taskId: string;
      request: DispatchTaskRequest;
      cloudDecision: PolicyDecision;
    }
  | {
      type: "dispatch_result";
      taskId: string;
      result: DispatchTaskResult;
    }
  | {
      type: "approval_response";
      approvalId: string;
      allow: boolean;
      resolvedBy: string;
      reason?: string;
    }
  | {
      type: "abort_session";
      adapterType: AgentAdapterType;
      sessionId: string;
    }
  | {
      type: "rpc_request";
      requestId: string;
      method:
        | "session_detail"
        | "quota"
        | "list_dirs"
        | "stop_worker"
        | "dispatch_receipt"
        | "collect_file"
        | "renew_file"
        | "existing_files"
        | "cua_windows"
        | "cua_inspect"
        | "cua_capture"
        | "cua_start"
        | "cua_begin_auto"
        | "cua_step"
        | "cua_batch"
        | "cua_patch_hash"
        | "cua_relocate"
        | "cua_finish_auto"
        | "cua_approve"
        | "cua_stop"
        | "cua_runs"
        | "cua_revoke"
        | "sync_policy_mode"
        | "rename_node"
        | "agent_probe"
        | "agent_probe_start"
        | "agent_probe_job"
        | "agent_probe_cancel"
        | "agent_probe_record"
        | "agent_probe_delete"
        | "agent_probe_retry_cleanup"
        | "agent_probe_history"
        | "agent_probe_import"
        | "agent_probe_update_bank"
        | "session_handoff"
        | "recent_handoffs"
        | "authorized_roots"
        | "authorized_search"
        | "authorized_read_chunk"
        | "mcp_inbound_status";
      params: {
        packet?: string;
        adapterType?: AgentAdapterType;
        sessionId?: string;
        dirPath?: string;
        approvalId?: string;
        attemptId?: string;
        renewal?: { receiver: string; workspacePath: string; rule: ArtifactRule };
        cua?: Record<string, unknown>;
        probe?: Record<string, unknown>;
        policyMode?: PolicyConfig["mode"];
        confirmTurbo?: boolean;
        displayName?: string;
        forceFresh?: boolean;
        maxAgeMs?: number;
        maxItems?: number;
        rootId?: string;
        relPath?: string;
        query?: string;
        extensions?: string[];
        limit?: number;
        offset?: number;
        length?: number;
      };
    }
  | {
      type: "rpc_response";
      requestId: string;
      result?: unknown;
      error?: string;
    }
  | {
      type: "ack";
      seq: number;
    }
  | {
      type: "error";
      code: string;
      message: string;
    };
