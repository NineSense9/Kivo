import type { AgentSessionSnapshot, ExecutionProof, ArtifactProof } from "./types.js";

function instant(x: unknown) {
  if (typeof x !== "string" || !Number.isFinite(Date.parse(x))) return;
  const iso = new Date(x).toISOString();
  return iso === x ? iso : undefined;
}
const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const hex = (v:unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
function cleanArtifact(a?:ArtifactProof):ArtifactProof|undefined {
  if (!a || !hex(a.ruleHash)) return;
  const {ruleHash,status,bytes,sha256}=a;
  if (status==="verified" && hex(sha256) && count(bytes) && bytes!>0 && bytes!<=16*1024*1024)
    return {ruleHash,status,bytes,sha256};
  if (["missing","empty","unchanged","mismatch","source_changed","unreadable"].includes(status))
    return {ruleHash,status};
}

// Project untrusted wire data onto a small, immutable set of facts. No command, prompt or answer.
export function cleanExecution(value: unknown): ExecutionProof | undefined {
  if (!value || typeof value !== "object") return;
  const { state, endedAt, startedAt, exitCode, toolCalls, outputTokens, failedTools } = value as ExecutionProof;
  const artifact = state==="done" ? cleanArtifact((value as ExecutionProof).artifact) : undefined;
  const {failure}=value as ExecutionProof;
  if (
    !["done", "error", "stopped"].includes(state) ||
    !instant(endedAt) ||
    (startedAt !== undefined && (!instant(startedAt) || startedAt > endedAt)) ||
    (exitCode != null && !Number.isSafeInteger(exitCode)) ||
    (state === "done" && exitCode !== 0)
  )
    return;
  // Optional timestamps can be absent on older nodes. Never discard a valid exit
  // just because an optional timestamp is malformed or outside the run.
  const times: Partial<ExecutionProof> = {};
  const approval=instant((value as ExecutionProof).approvedAt);
  if(approval&&startedAt&&approval<=startedAt)times.approvedAt=approval;
  for (const key of ["threadReadyAt","responseStartedAt","recoveredAt","firstMessageAt" ,"firstToolAt","turnEndedAt","processExitedAt"] as const) {
    const at = instant((value as ExecutionProof)[key]);
    if (startedAt && at && at >= startedAt && at <= endedAt) times[key] = at;
  }
  return {
    ...times,
    state,
    endedAt,
    ...(startedAt ? { startedAt } : {}),
    ...(exitCode != null ? { exitCode } : {}),
    ...(count(toolCalls) ? { toolCalls } : {}),
    ...(count(failedTools) && count(toolCalls) && failedTools! <= toolCalls! ? {failedTools} : {}),
    ...(artifact ? {artifact} : {}),
    ...(state==="error" && failure && ["exit","incomplete","turn","tools"].includes(failure) ? {failure} : {}),
    ...(count(outputTokens) ? { outputTokens } : {}),
  };
}

export function terminalSessions(nodeId: string, sessions: AgentSessionSnapshot[]) {
  const unique = new Map<string, AgentSessionSnapshot | null>();
  for (const s of sessions) {
    const id = s.metadata?.requestId;
    if (s.nodeId !== nodeId || typeof id !== "string" || !id) continue;
    unique.set(id, unique.has(id) ? null : s);
  }
  const result = new Map<string, { sessionId: string; adapterType: string; execution: ExecutionProof }>();
  for (const [id, s] of unique) {
    const m = s?.metadata;
    if (!s || !m || (m.managedByKivo !== true && m.source !== "agy-cli") || s.activeSubagents || s.pid)
      continue;
    const agy = m.source === "agy-cli";
    const execution = cleanExecution({
      state: s.state === "paused" && m.stopRequested === true ? "stopped" : s.state,
      startedAt: agy ? m.turnStartedAt : s.startedAt,
      endedAt: m.endedAt,
      approvedAt:m.approvedAt, threadReadyAt:m.threadReadyAt,responseStartedAt:m.responseStartedAt,recoveredAt:m.recoveredAt,
      firstMessageAt: m.firstMessageAt,
      firstToolAt: m.firstToolAt,
      turnEndedAt: m.turnEndedAt,
      processExitedAt: m.processExitedAt,
      exitCode: m.exitCode,
      toolCalls: m.toolCalls,
      failedTools: m.failedTools,
      failure: m.failure,
      artifact: m.artifact,
      outputTokens: agy ? m.turnOutputTokens : s.outputTokens,
    });
    if (execution)
      result.set(id, {
        sessionId:
          agy && s.adapterType === "antigravity" && typeof m.deliverySessionId === "string"
            ? m.deliverySessionId
            : s.sessionId,
        adapterType: s.adapterType,
        execution,
      });
  }
  return result;
}
