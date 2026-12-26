export type AgentState =
  | "offline"
  | "idle"
  | "thinking"
  | "running"
  | "waiting_approval"
  | "paused"
  | "done"
  | "error";

export interface AdapterCapabilities {
  l1Watch: boolean;
  l2Dispatch: boolean;
  workspaceDispatch?: boolean;
  codexSandbox?: boolean;
  leanCodex?: boolean;
  artifactCheck?: boolean;
  artifactCollect?:boolean;
  l2Approve: boolean;
  l2Abort: boolean;
  l2FocusWindow: boolean;
}

export interface AgentModelOption {
  id: string;
  label: string;
}

export interface AgentDiscoveryResult {
  type: string;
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

// Narrow telemetry only. No request body, path, response or session identifiers.
export interface UsageEvent {
  at:number;
  model?:string;
  input?:number;
  cache?:number;
  output?:number;
  thinking?:number;
  speed?:number;
}

export interface AgentSessionSnapshot {
  usage?: UsageEvent[];
  sessionId: string;
  nodeId: string;
  adapterType: string;
  title: string;
  workspacePath?: string;
  state: AgentState;
  summary?: string;
  pid?: number;
  updatedAt: string;
  startedAt?: string;
  currentStep?: string;
  currentTool?: string;
  tokPerSec?: number;
  model?: string;
  progress?: { done: number; total: number };
  outputTokens?: number;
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

export interface PendingApproval {
  approvalId: string;
  nodeId: string;
  adapterType: string;
  sessionId?: string;
  actionClass: ActionClass;
  title: string;
  detail: string;
  command?: string;
  targetPath?: string;
  createdAt: string;
  expiresAt: string;
  status: "pending" | "approved" | "denied" | "expired";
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

export type PermissionTier = "observer" | "copilot" | "autopilot";
export type PolicyDecision = "allow" | "require_approval" | "deny";

export interface PermissionRule {
  id: string;
  name?: string;
  scopeNode: string;
  scopeAgent: string;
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

export interface AgentEvent {
  seq: number;
  eventId: string;
  timestamp: string;
  nodeId: string;
  adapterType: string;
  kind: string;
  sessionId?: string;
  state?: AgentState;
  title?: string;
  summary?: string;
  severity?: "info" | "warning" | "critical";
}

export type TimelineStepKind = "user" | "phase" | "thinking" | "tool" | "message" | "system" | "approval" | "error";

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
  adapterType: string;
  title: string;
  state: AgentState;
  workspacePath?: string;
  currentStep?: string;
  currentTool?: string;
  plan: PlanItem[];
  steps: TimelineStep[];
  subagents?: SubagentSnapshot[];
  metrics: SessionMetrics;
  updatedAt: string;
  source: string;
}

export interface QuotaItem {
  label: string;
  remainingFraction?: number;
  remaining?: number;
  total?: number;
  unit?: string;
  resetAt?: string;
  note?: string;
}

export interface AgentQuota {
  adapterType: string;
  plan?: string;
  account?: string;
  items: QuotaItem[];
  updatedAt: string;
  source: string;
  note?: string;
  error?: string;
}

export interface NotificationRecord {
  id: string;
  channel: string;
  timestamp: string;
  subject: string;
  body: string;
  delivered: boolean;
  note?: string;
}

export type LlmApiProtocol = "openai-chat" | "openai-responses" | "anthropic-messages" | "gemini-generate" | "ollama-native";

export type ArtifactRule = {output:string;source?:string;collect?:true};
export interface ArtifactProof {
  ruleHash:string;
  status:"verified"|"missing"|"empty"|"unchanged"|"mismatch"|"source_changed"|"unreadable";
  bytes?:number;
  sha256?:string;
}
export interface ExecutionProof {
  toolSpans?:{kind:"command"|"file"|"mcp"|"tool";name?:string;reason?:"timeout"|"denied"|"exit"|"failed";startedAt:string;endedAt?:string;failed?:boolean;gapMs?:number}[];
  verifiedAt?:string;
  firstOutputAt?:string;
  approvedAt?:string;
  threadReadyAt?:string;
  responseStartedAt?:string;
  recoveredAt?:string;
  firstMessageAt?: string;
  firstToolAt?: string;
  turnEndedAt?: string;
  processExitedAt?: string;
  failure?:"exit"|"tools"|"turn"|"incomplete";
  artifact?:ArtifactProof;
  failedTools?:number;
  state: "done" | "error" | "stopped";
  endedAt: string;
  startedAt?: string;
  exitCode?: number;
  toolCalls?: number;
  outputTokens?: number;
}

export interface DispatchTaskRequest {
  autoCollect?:true;
  artifact?:ArtifactRule;
  lean?:true;
  codexSandbox?: "read-only" | "workspace-write";
  requestId?: string;
  nodeId?: string;
  adapterType: string;
  sessionId?: string;
  model?: string;
  prompt: string;
  title?: string;
  workspacePath?: string;
  source?: string;
}

export interface Delivery {
  collectionReset?:boolean;
  collectionUntil?:string;
  collectionRenewable?:boolean;
  renewalId?:string;
  renewalStatus?:"approved"|"pending"|"denied"|"expired";
  autoCollect?:true;
  autoSaving?:boolean;
  autoSave?:"saved"|"failed";
  artifact?:ArtifactRule;
  preflightFailed?:boolean;
  execution?: ExecutionProof;
  codexSandbox?: DispatchTaskRequest["codexSandbox"];
  requestId:string; taskId:string; targetNodeId:string; adapterType:string; workspacePath?:string;
  status:"queued"|"sending"|"approval"|"accepted"|"cancelled"|"closed"|"unknown";
  updatedAt:string; createdAt:string; approvalId?:string; sessionId?:string;
}
export interface DispatchTaskResult {
  execution?: ExecutionProof;
  requestId?: string;
  taskId?: string;
  uncertain?: boolean;
  dispatched: boolean;
  queued?: boolean;
  requiresApproval?: boolean;
  approvalId?: string;
  nodeId: string;
  adapterType: string;
  sessionId?: string;
  message: string;
}

export interface VoiceStreamEvent {
  type: "token" | "sentence" | "action" | "barge_in" | "done" | "error";
  text?: string;
  fullText?: string;
  ttftMs?: number;
  action?: ChatActionOutcome;
  error?: string;
}

export interface ChatActionOutcome {
  type: "dispatch" | "resolve_approval" | "cua" | "cua_stop";
  ok: boolean;
  status: "dispatched" | "queued" | "requires_approval" | "resolved" | "denied" | "error" | "stopped";
  summary: string;
  detail?: string;
  approvalId?: string;
}

export interface ChatStreamEvent {
  type: "token" | "action" | "done" | "error";
  text?: string;
  action?: ChatActionOutcome;
  reply?: string;
  actions?: ChatActionOutcome[];
  protocol?: string;
  model?: string;
  error?: string;
}

export interface SessionCustomMeta {
  alias?: string;
  pinned?: boolean;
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

export type HiveQueenMode = "agent" | "llm";

export interface HiveQueenConfig {
  mode: HiveQueenMode;
  nodeId?: string;
  adapterType?: string;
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
  adapterType: string;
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
