import type { PlanItem, SessionMetrics, TimelineStep } from "./types.js";

/** Pure helpers shared by adapters that turn raw agent logs into timelines. */

export function emptyMetrics(): SessionMetrics {
  return {
    outputTokens: 0,
    inputTokens: 0,
    tokPerSecHistory: [],
    stepCount: 0,
    toolCalls: 0,
    durationSec: 0,
  };
}

export function snippet(value: unknown, max = 140): string | undefined {
  if (typeof value !== "string") return undefined;
  const flat = value.replace(/\s+/g, " ").trim();
  if (!flat) return undefined;
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Tool arguments are often JSON-encoded strings ("\"npm test\""); unwrap them. */
export function unwrapString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  let s = value.trim();
  for (let i = 0; i < 2; i++) {
    if (s.length >= 2 && s.startsWith("\"") && s.endsWith("\"")) {
      try {
        const parsed = JSON.parse(s);
        if (typeof parsed === "string") {
          s = parsed;
          continue;
        }
      } catch {
        s = s.slice(1, -1);
      }
    }
    break;
  }
  return s;
}

export function parseJsonLoose(value: unknown): unknown {
  let current: unknown = value;
  for (let i = 0; i < 3; i++) {
    if (typeof current !== "string") return current;
    const s = current.trim();
    if (!s) return undefined;
    try {
      current = JSON.parse(s);
    } catch {
      return current;
    }
  }
  return current;
}

export function normalizePlanStatus(raw: unknown): PlanItem["status"] {
  const s = String(raw ?? "").toLowerCase();
  if (s.includes("progress") || s === "active" || s === "running") return "in_progress";
  if (s === "done" || s === "completed" || s === "complete" || s === "success") return "done";
  if (s.includes("skip")) return "skipped";
  if (s.includes("fail") || s.includes("error")) return "failed";
  return "pending";
}

export function parsePlanItems(value: unknown): PlanItem[] {
  const parsed = parseJsonLoose(value);
  if (!Array.isArray(parsed)) return [];
  const items: PlanItem[] = [];
  for (const raw of parsed) {
    if (!raw || typeof raw !== "object") continue;
    const rec = raw as Record<string, unknown>;
    const title = unwrapString(rec.title ?? rec.step ?? rec.name ?? rec.content);
    if (!title) continue;
    items.push({ title, status: normalizePlanStatus(rec.status) });
  }
  return items;
}

export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export function finalizeMetrics(
  metrics: SessionMetrics,
  steps: TimelineStep[],
  ratedOutput: number,
  ratedMs: number,
  firstMs: number,
  lastMs: number
): SessionMetrics {
  const history = metrics.tokPerSecHistory.slice(-32);
  return {
    ...metrics,
    tokPerSecHistory: history,
    lastTokPerSec: history.length ? history[history.length - 1] : undefined,
    avgTokPerSec: ratedMs > 0 ? round1(ratedOutput / (ratedMs / 1000)) : undefined,
    peakTokPerSec: history.length ? Math.max(...history) : undefined,
    stepCount: steps.length,
    durationSec:
      Number.isFinite(firstMs) && Number.isFinite(lastMs) && lastMs >= firstMs
        ? Math.round((lastMs - firstMs) / 1000)
        : 0,
  };
}

export function planProgress(plan: PlanItem[]): { done: number; total: number } | undefined {
  if (plan.length === 0) return undefined;
  return {
    done: plan.filter((p) => p.status === "done" || p.status === "skipped").length,
    total: plan.length,
  };
}
