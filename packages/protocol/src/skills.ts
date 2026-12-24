import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { join, relative, resolve, sep, basename, dirname } from "node:path";

const SKIP = new Set([
  "windows",
  "program files",
  "program files (x86)",
  "$recycle.bin",
  "system volume information",
  "programdata",
  "recovery",
  "node_modules",
  ".git",
  ".svn",
  ".hg",
  "dist",
  "build",
  "__pycache__",
  ".venv",
  "venv",
]);
const MAX_BUNDLE_BYTES = 64 * 1024 * 1024;

export interface SkillRecord {
  name: string;
  description: string;
  preview: string;
  sha256: string;
  path: string;
  skillDir: string;
  source: string;
  updatedAt: string;
  bundleBytes: number;
  files: number;
}

export interface SkillGroup {
  name: string;
  description: string;
  preview: string;
  sha256: string;
  sources: SkillRecord[];
  conflict: boolean;
}

export function isUnsafeSkillDirectory(targetPath: string): boolean {
  const normalized = targetPath.replace(/[\\/]+/g, "/").toLowerCase();
  return normalized.split("/").some((part) => SKIP.has(part));
}

function checkSignal(signal?: AbortSignal) {
  if (signal?.aborted) throw Error("scan cancelled");
}

function parseSkill(raw: string, file: string) {
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const match = /^---\n([\s\S]*?)\n---\s*\n([\s\S]*)$/.exec(text);
  const front = match ? match[1] : "";
  const body = (match ? match[2] : text).trim();
  const field = (key: string) =>
    front
      .split("\n")
      .find((row) => row.startsWith(key + ":"))
      ?.slice(key.length + 1)
      .trim()
      .replace(/^['"]|['"]$/g, "");
  const name = field("name") || basename(dirname(file));
  return {
    name: name.slice(0, 120),
    description: (field("description") || "").slice(0, 400),
    preview: body.slice(0, 260),
  };
}

async function digestSkillDirectory(dir: string, signal?: AbortSignal) {
  const entries: Array<{ rel: string; file: string; size: number; mtime: string }> = [];
  let total = 0;
  async function walk(current: string) {
    checkSignal(signal);
    for (const entry of await readdir(current, { withFileTypes: true })) {
      checkSignal(signal);
      if (entry.name === ".git" || entry.name === "node_modules" || entry.name.startsWith("~$") || entry.name.endsWith(".tmp")) {
        continue;
      }
      if (entry.isSymbolicLink()) continue;
      const file = join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(file);
      } else if (entry.isFile()) {
        const stat = await lstat(file);
        if (stat.isSymbolicLink()) continue;
        total += stat.size;
        if (total > MAX_BUNDLE_BYTES) throw Error("skill bundle exceeds size limit");
        entries.push({
          rel: relative(dir, file).replace(/\\/g, "/"),
          file,
          size: stat.size,
          mtime: stat.mtime.toISOString(),
        });
      }
    }
  }
  await walk(dir);
  entries.sort((a, b) => a.rel.localeCompare(b.rel));
  const hash = createHash("sha256");
  for (const item of entries) {
    checkSignal(signal);
    hash.update(item.rel);
    hash.update("\0");
    hash.update(await readFile(item.file));
    hash.update("\0");
  }
  return {
    sha256: hash.digest("hex"),
    bundleBytes: total,
    files: entries.length,
    updatedAt: entries.map((e) => e.mtime).sort().at(-1) || new Date(0).toISOString(),
  };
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
    } catch {
      return;
    }
    for (const entry of await readdir(current, { withFileTypes: true })) {
      checkSignal(options.signal);
      if (entry.name.startsWith("~$") || entry.name.endsWith(".tmp") || entry.isSymbolicLink()) continue;
      const file = join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(file, root);
        continue;
      }
      if (!entry.isFile() || entry.name.toLowerCase() !== "skill.md") continue;
      const absolute = resolve(file);
      const rootReal = resolve(root);
      const rel = relative(rootReal, absolute);
      if (rel.startsWith(".." + sep) || resolve(rootReal, rel) !== absolute) continue;
      const raw = await readFile(absolute, "utf8");
      const meta = parseSkill(raw, absolute);
      const skillDir = dirname(absolute);
      const digest = await digestSkillDirectory(skillDir, options.signal);
      result.push({
        name: meta.name,
        description: meta.description,
        preview: meta.preview,
        sha256: digest.sha256,
        path: absolute,
        skillDir,
        source: rootReal,
        updatedAt: digest.updatedAt,
        bundleBytes: digest.bundleBytes,
        files: digest.files,
      });
    }
  }
  for (const root of roots) {
    checkSignal(options.signal);
    await walk(resolve(root), resolve(root));
  }
  return result.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.name.localeCompare(b.name));
}

export function dedupeSkills(records: SkillRecord[]): SkillGroup[] {
  const groups = new Map<string, SkillGroup>();
  for (const row of records) {
    const key = `${row.name}\0${row.sha256}`;
    const group = groups.get(key) || {
      name: row.name,
      description: row.description,
      preview: row.preview,
      sha256: row.sha256,
      sources: [],
      conflict: false,
    };
    group.sources.push(row);
    groups.set(key, group);
  }
  const list = [...groups.values()];
  return list
    .map((g) => ({
      ...g,
      conflict: list.some((other) => other !== g && other.name === g.name && other.sha256 !== g.sha256),
    }))
    .sort((a, b) => Number(b.conflict) - Number(a.conflict) || a.name.localeCompare(b.name) || a.sha256.localeCompare(b.sha256));
}
