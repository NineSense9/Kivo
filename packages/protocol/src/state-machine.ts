import type { AgentSessionSnapshot, AgentState, AvatarVisualState, MachineNode } from "./types.js";

const STATE_PRIORITY: Record<AgentState, number> = {
  waiting_approval: 70,
  error: 60,
  running: 50,
  thinking: 40,
  paused: 30,
  done: 20,
  idle: 10,
  offline: 0,
};

export function compareStatePriority(a: AgentState, b: AgentState): number {
  return STATE_PRIORITY[a] - STATE_PRIORITY[b];
}

export function aggregateAgentStates(sessions: Pick<AgentSessionSnapshot, "state">[]): AgentState {
  if (sessions.length === 0) return "idle";
  let highest: AgentState = "offline";
  for (const s of sessions) {
    if (STATE_PRIORITY[s.state] > STATE_PRIORITY[highest]) {
      highest = s.state;
    }
  }
  return highest;
}

export function buildAvatarVisualState(
  nodes: MachineNode[],
  options?: { voiceActive?: boolean; voiceAmplitude?: number; latestHeadline?: string }
): AvatarVisualState {
  const onlineNodes = nodes.filter((n) => n.online);
  const allSessions = nodes.flatMap((n) => n.sessions);
  const activeSessions = allSessions.filter((s) => s.state === "running" || s.state === "thinking").length;
  const pendingApprovals = nodes.reduce(
    (sum, n) => sum + n.pendingApprovals.filter((a) => a.status === "pending").length,
    0
  );
  const errorCount = allSessions.filter((s) => s.state === "error").length;

  let aggregateState: AgentState =
    onlineNodes.length === 0 && nodes.length > 0 ? "offline" : aggregateAgentStates(allSessions);
  if (pendingApprovals > 0) {
    aggregateState = "waiting_approval";
  }

  return {
    aggregateState,
    onlineNodes: onlineNodes.length,
    totalNodes: nodes.length,
    activeSessions,
    pendingApprovals,
    errorCount,
    voiceActive: options?.voiceActive ?? false,
    voiceAmplitude: options?.voiceAmplitude ?? 0,
    latestHeadline: options?.latestHeadline,
  };
}
