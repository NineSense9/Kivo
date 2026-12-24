export interface MemoryEntry {
  id: string;
  category: string;
  text: string;
  enabled: boolean;
  version: number;
  updatedAt: number;
}
export interface MemoryDocument { version: number; updatedAt: number; entries: MemoryEntry[]; anchor?: string; }
const SECRET_PATTERNS = [/(?:api[_ -]?key|token|password|secret)\s*[:=]\s*[^\s,;]+/gi, /\bsk-[a-z0-9_-]{12,}\b/gi, /\b(?:ghp|github_pat)_[a-z0-9_]{12,}\b/gi, /Bearer\s+[A-Za-z0-9._-]{12,}/gi];
export function sanitizeMemory(input: string): string {
  let out = String(input ?? "");
  let changed = false;
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, () => { changed = true; return ""; });
  out = out.replace(/\s{2,}/g, " ").trim();
  return changed ? `${out}${out ? " " : ""}（已省略敏感内容）` : out;
}
export function sanitizeEntry(entry: MemoryEntry): MemoryEntry | null {
  const text = sanitizeMemory(entry.text);
  if (!text || text === "（已省略敏感内容）") return null;
  return { ...entry, text: text.slice(0, 500) };
}
export function mergeMemory(local: MemoryEntry[], remote: MemoryEntry[]): MemoryEntry[] {
  const map = new Map<string, MemoryEntry>();
  for (const item of [...local, ...remote]) {
    const clean = sanitizeEntry(item);
    if (!clean) continue;
    const old = map.get(clean.id);
    if (!old || clean.version > old.version || (clean.version === old.version && clean.updatedAt > old.updatedAt)) map.set(clean.id, clean);
    else if (old.version === clean.version && old.updatedAt === clean.updatedAt) map.set(clean.id, { ...old, enabled: old.enabled && clean.enabled });
  }
  return [...map.values()].sort((a, b) => a.category.localeCompare(b.category) || a.id.localeCompare(b.id));
}
export function mergeMemoryDocument(local: MemoryDocument, remote: MemoryDocument): MemoryDocument {
  const entries = mergeMemory(local.entries, remote.entries);
  return { version: Math.max(local.version, remote.version) + (entries.some((e, i) => e !== local.entries[i]) ? 1 : 0), updatedAt: Math.max(local.updatedAt, remote.updatedAt, Date.now()), entries, anchor: remote.updatedAt >= local.updatedAt ? remote.anchor : local.anchor };
}
