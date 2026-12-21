import { AGENT_ORDER, ALL_KNOWN_AGENTS, PRIORITY, agentMeta, type AgentMeta } from "./agents";
import type { AgentDiscoveryResult, AgentSessionSnapshot, AgentState, MachineNode, PendingApproval } from "./types";

export interface AgentGroup {
  type: string;
  meta: AgentMeta;
  installed: boolean;
  online: boolean;
  hosts: Array<{ node: MachineNode; adapter: AgentDiscoveryResult }>;
  sessions: AgentSessionSnapshot[];
  state: AgentState;
  active: AgentSessionSnapshot[];
  approvals: PendingApproval[];
  lead?: AgentSessionSnapshot;
  tokPerSec: number;
  activeSubagents: number;
  lastActivityMs?: number;
  canDispatch: boolean;
}

/** Normalize stale states so the UI does not show ancient sessions as "done". */
export function effectiveState(s: AgentSessionSnapshot): AgentState {
  const age = Date.now() - Date.parse(s.updatedAt);
  if (s.state === "done" && age > 10 * 60_000) return "idle";
  if (s.state === "error" && age > 30 * 60_000) return "idle";
  return s.state;
}

export function groupAgents(nodes: MachineNode[], options?: { includeAllKnown?: boolean }): AgentGroup[] {
  const baseOrder = options?.includeAllKnown ? ALL_KNOWN_AGENTS : AGENT_ORDER;
  const types = new Set<string>(baseOrder);
  for (const n of nodes) {
    for (const a of n.adapters) types.add(a.type);
    for (const s of n.sessions) types.add(s.adapterType);
  }

  const groups: AgentGroup[] = [];
  const onlineIds = new Set(nodes.filter(n => n.online).map(n => n.nodeId));
  for (const type of types) {
    const hosts: AgentGroup["hosts"] = [];
    for (const node of nodes) {
      const adapter = node.adapters.find((a) => a.type === type);
      if (adapter?.installed) hosts.push({ node, adapter });
    }
    const sessions = nodes
      .flatMap((n) => n.sessions.filter((s) => s.adapterType === type))
      .map((s) => ({ ...s, state: onlineIds.has(s.nodeId) ? effectiveState(s) : "offline" as const }))
      .sort((a, b) => {
        const p = PRIORITY[b.state] - PRIORITY[a.state];
        return p !== 0 ? p : Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      });
    const approvals = nodes.flatMap((n) => n.pendingApprovals.filter((a) => a.adapterType === type && a.status === "pending"));
    const online = hosts.some((h) => h.node.online);
    const active = sessions.filter((s) => s.state === "running" || s.state === "thinking");

    let state: AgentState = "offline";
    if (hosts.length > 0) {
      state = online ? "idle" : "offline";
      const top = sessions[0]?.state;
      if (online && top && PRIORITY[top] > PRIORITY.idle) state = top;
      if (approvals.length > 0) state = "waiting_approval";
    }

    const lastActivityMs = sessions.length ? Math.max(...sessions.map((s) => Date.parse(s.updatedAt))) : undefined;
    if (!options?.includeAllKnown && hosts.length === 0 && sessions.length === 0 && !AGENT_ORDER.includes(type)) continue;

    groups.push({
      type,
      meta: agentMeta(type),
      installed: hosts.length > 0,
      online,
      hosts,
      sessions,
      state,
      active,
      approvals,
      lead: active[0] ?? sessions[0],
      tokPerSec: active.reduce((sum, s) => sum + (s.tokPerSec ?? 0), 0),
      activeSubagents: active.reduce((sum, s) => sum + (s.activeSubagents ?? 0), 0),
      lastActivityMs,
      canDispatch: hosts.some((h) => h.adapter.capabilities.l2Dispatch),
    });
  }
  return groups;
}

export function filterVisibleGroups(groups: AgentGroup[], hiddenAgents: string[] = []): AgentGroup[] {
  if (!hiddenAgents.length) return groups;
  const hidden = new Set(hiddenAgents);
  return groups.filter((g) => !hidden.has(g.type));
}

export function clusterMood(groups: AgentGroup[], connected: boolean): AgentState | "sleeping" {
  if (!connected) return "offline";
  let best: AgentState = "idle";
  for (const g of groups) {
    if (!g.installed) continue;
    if (PRIORITY[g.state] > PRIORITY[best]) best = g.state;
  }
  if (best === "idle") {
    const last = Math.max(0, ...groups.map((g) => g.lastActivityMs ?? 0));
    if (last > 0 && Date.now() - last > 30 * 60_000) return "sleeping";
  }
  return best;
}
