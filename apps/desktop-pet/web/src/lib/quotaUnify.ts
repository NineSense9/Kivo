import type { AgentQuota, MachineNode } from "./types";

export interface QuotaReading {
  type: string;
  node: Pick<MachineNode, "nodeId" | "displayName" | "online">;
  quota: AgentQuota;
}

export interface StaleQuotaSnapshot {
  nodeId: string;
  displayName: string;
  updatedAt: string;
  summary: string;
}

export interface UnifiedQuotaGroup {
  key: string;
  type: string;
  primaryNode: QuotaReading["node"];
  primaryQuota: AgentQuota;
  allNodes: QuotaReading["node"][];
  staleSnapshots: StaleQuotaSnapshot[];
}

function resetBucket(iso?: string): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso.trim();
  // Round to nearest 5 minutes so tiny clock drift between paired PCs still unifies the same cycle
  return String(Math.round(ms / 300_000));
}

function quotaSignature(q: AgentQuota): string {
  const resets = (q.items ?? [])
    .map((it) => `${it.label}:${resetBucket(it.resetAt)}`)
    .filter((x) => !x.endsWith(":"))
    .sort()
    .join("|");
  const acct = (q.account ?? "").trim().toLowerCase();
  const plan = (q.plan ?? "").trim().toLowerCase();
  if (acct) return `acct:${acct}|${resets || plan}`;
  if (resets) return `reset:${resets}|${plan}`;
  return "";
}

function summarizeReading(q: AgentQuota): string {
  const first = q.items?.[0];
  if (!first) return "无数据";
  if (first.remainingFraction != null) {
    return `${first.label} ${Math.round(first.remainingFraction * 100)}%`;
  }
  if (first.remaining != null) {
    const unit = first.unit === "¥" || first.unit === "CNY" ? "¥" : "";
    return `${first.label} ${unit}${Number(first.remaining).toFixed(2)}`;
  }
  return first.label;
}

/**
 * Unifies multiple device quota reports belonging to the same Agent + same account/reset cycle.
 * Picks the freshest timestamp as the authoritative primary reading, while retaining older
 * device readings as collapsible stale-snapshot metadata.
 */
export function unifyAgentQuotas(readings: QuotaReading[]): UnifiedQuotaGroup[] {
  const buckets = new Map<string, QuotaReading[]>();
  let fallbackIdx = 0;

  for (const r of readings) {
    const sig = quotaSignature(r.quota);
    const groupKey = sig ? `${r.type}|${sig}` : `${r.type}|unique:${r.node.nodeId}:${fallbackIdx++}`;
    buckets.set(groupKey, [...(buckets.get(groupKey) ?? []), r]);
  }

  const out: UnifiedQuotaGroup[] = [];
  for (const [key, list] of buckets.entries()) {
    const sorted = [...list].sort((a, b) => {
      const tb = Date.parse(b.quota.updatedAt || "") || 0;
      const ta = Date.parse(a.quota.updatedAt || "") || 0;
      return tb - ta;
    });
    const lead = sorted[0];
    const staleSnapshots: StaleQuotaSnapshot[] = sorted.slice(1).map((item) => ({
      nodeId: item.node.nodeId,
      displayName: item.node.displayName,
      updatedAt: item.quota.updatedAt,
      summary: summarizeReading(item.quota),
    }));
    out.push({
      key,
      type: lead.type,
      primaryNode: lead.node,
      primaryQuota: lead.quota,
      allNodes: sorted.map((x) => x.node),
      staleSnapshots,
    });
  }
  return out;
}
