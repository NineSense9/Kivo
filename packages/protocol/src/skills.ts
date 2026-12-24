import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { join, relative, resolve, sep, basename, dirname } from "node:path";

const SKIP = new Set(["windows", "program files", "$recycle.bin", "node_modules", ".git", "dist", "build"]);
const MAX_BUNDLE_BYTES = 64 * 1024 * 1024;
export interface SkillRecord {
  name: string;
  description: string;
  sha256: string;
  path: string;
  skillDir: string;
  source: string;
  updatedAt: string;
  bundleBytes: number;
}
export interface SkillGroup {
  name: string;
  description: string;
  sha256: string;
  sources: SkillRecord[];
  conflict: boolean;
}
export function isUnsafeSkillDirectory(path: string): boolean {
  const normalized = path.replace(/[\\/]+/g, "/").toLowerCase();
  return normalized.split("/").some((part) => SKIP.has(part) || part === "programdata");
}
function checkSignal(signal?: AbortSignal) {
  if (signal?.aborted) throw Error("scan cancelled");
}
function parseSkill(raw: string, file: string) {
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const match = /^---\n([\s\S]*?)\n---\s*\n([\s\S]+)$/.exec(text);
  const field = (key: string) => match?.[1].split("\n").find((row) => row.startsWith(key + ":"))?.slice(key.length + 1).trim().replace(/^['"]|['"]$/g, "");
  const name = field("name") || basename(dirname(file));
  return { name: name.slice(0, 120), description: (field("description") || "").slice(0, 400) };
}
async function bundleSize(dir: string, signal?: AbortSignal) {
  let total = 0;
  async function walk(current: string) {
    checkSignal(signal);
    for (const entry of await readdir(current, { withFileTypes: true })) {
      checkSignal(signal);
      if (entry.name === ".git" || entry.name === "node_modules" || entry.name.startsWith("~$")) continue;
      const file = join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) await walk(file);
      else if (entry.isFile()) {
        const stat = await lstat(file);
        total += stat.size;
        if (total > MAX_BUNDLE_BYTES) throw Error("skill bundle exceeds size limit");
      }
    }
  }
  await walk(dir);
  return total;
}
export async function scanSkills(roots: string[], options: { signal?: AbortSignal } = {}): Promise<SkillRecord[]> {
  const result: SkillRecord[] = [];
  const visited = new Set<string>();
  async function walk(current: string, root: string) {
    checkSignal(options.signal);
    if (isUnsafeSkillDirectory(current)) return;
    let stat;
    try {
      stat = await lstat(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) return;
      const real = await realpath(current);
      if (visited.has(real)) return;
      visited.add(real);
    } catch { return; }
    for (const entry of await readdir(current, { withFileTypes: true })) {
      checkSignal(options.signal);
      if (entry.name.startsWith("~$") || entry.name.endsWith(".tmp")) continue;
      const file = join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) { await walk(file, root); continue; }
      if (!entry.isFile() || entry.name.toLowerCase() !== "skill.md") continue;
      const absolute = resolve(file);
      const rootReal = resolve(root);
      const rel = relative(rootReal, absolute);
      if (rel.startsWith(".." + sep) || resolve(rootReal, rel) !== absolute) continue;
      const raw = await readFile(absolute);
      const meta = parseSkill(raw.toString("utf8"), absolute);
      const statFile = await lstat(absolute);
      result.push({ name: meta.name, description: meta.description, sha256: createHash("sha256").update(raw).digest("hex"), path: absolute, skillDir: dirname(absolute), source: rootReal, updatedAt: statFile.mtime.toISOString(), bundleBytes: await bundleSize(dirname(absolute), options.signal) });
    }
  }
  for (const root of roots) { checkSignal(options.signal); await walk(resolve(root), resolve(root)); }
  return result.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.name.localeCompare(b.name));
}
export function dedupeSkills(records: SkillRecord[]): SkillGroup[] {
  const groups = new Map<string, SkillGroup>();
  for (const row of records) {
    const key = `${row.name}\0${row.sha256}`;
    const group = groups.get(key) || { name: row.name, description: row.description, sha256: row.sha256, sources: [], conflict: false };
    group.sources.push(row);
    groups.set(key, group);
  }
  const names = new Set<string>();
  for (const g of groups.values()) names.add(g.name);
  return [...groups.values()].map((g) => ({ ...g, conflict: [...groups.values()].some((other) => other !== g && other.name === g.name && other.sha256 !== g.sha256) })).sort((a, b) => a.name.localeCompare(b.name) || a.sha256.localeCompare(b.sha256));
}
