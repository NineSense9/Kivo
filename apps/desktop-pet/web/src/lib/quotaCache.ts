import type { AgentQuota } from "./types";

export const QUOTA_CACHE_TTL_MS = 60_000;

interface CacheEntry {
  at: number;
  quota: AgentQuota | null;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<AgentQuota | null>>();

export function quotaCacheKey(nodeId: string, type: string): string {
  return `${nodeId}:${type}`;
}

export function getCachedQuotaEntry(nodeId: string, type: string): CacheEntry | undefined {
  return cache.get(quotaCacheKey(nodeId, type));
}

export function getCachedQuota(nodeId: string, type: string): AgentQuota | null | undefined {
  return cache.get(quotaCacheKey(nodeId, type))?.quota;
}

export function setCachedQuota(nodeId: string, type: string, quota: AgentQuota | null): void {
  cache.set(quotaCacheKey(nodeId, type), { at: Date.now(), quota });
}

export function clearQuotaCache(): void {
  cache.clear();
  inflight.clear();
}

export function fetchSharedQuota(
  fetcher: (nodeId: string, type: string, refresh?: boolean) => Promise<AgentQuota | null>,
  nodeId: string,
  type: string,
  refresh = false,
): Promise<AgentQuota | null> {
  const key = quotaCacheKey(nodeId, type);
  const cached = cache.get(key);
  if (!refresh && cached && Date.now() - cached.at < QUOTA_CACHE_TTL_MS) {
    return Promise.resolve(cached.quota);
  }
  const existing = !refresh ? inflight.get(key) : undefined;
  if (existing) return existing;

  const task = fetcher(nodeId, type, refresh)
    .catch(() => null)
    .then((next) => {
      if (next || !cache.has(key)) {
        cache.set(key, { at: Date.now(), quota: next ?? null });
      }
      return next ?? cache.get(key)?.quota ?? null;
    })
    .finally(() => {
      if (inflight.get(key) === task) inflight.delete(key);
    });

  inflight.set(key, task);
  return task;
}
