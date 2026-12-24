const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const os = require("node:os");
const { isDeepStrictEqual } = require("node:util");
const { directory, snapshot, readJson, writeJson, transactions } = require("./skill-transactions.cjs");

const SKIP_DIRS = new Set([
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
const MAX_FILES_PER_SKILL = 200;

const CANONICAL_TARGETS = {
  codex: (home) => path.join(home, ".codex", "skills"),
  antigravity: (home) => path.join(home, ".gemini", "config", "skills"),
  "claude-code": (home) => path.join(home, ".claude", "skills"),
  dsh: (home) => path.join(home, ".dsh", "skills"),
  cursor: (home) => path.join(home, ".cursor", "skills"),
  workbuddy: (home) => path.join(home, ".workbuddy", "skills"),
};

const AGENT_ALIASES = {
  claude: "claude-code",
  gemini: "antigravity",
};

const AGENT_LABELS = {
  codex: "Codex",
  antigravity: "Antigravity",
  "claude-code": "Claude Code",
  dsh: "DeepSeek Harness",
  cursor: "Cursor",
  workbuddy: "WorkBuddy",
};

function canonicalAgent(agent) {
  const key = String(agent || "").trim().toLowerCase();
  return AGENT_ALIASES[key] || key;
}

function rootDir(home = os.homedir()) {
  return path.join(home, ".kivo", "skills-hub");
}

function backupsDir(home = os.homedir()) {
  return path.join(rootDir(home), "backups");
}

function receiptPath(home = os.homedir()) {
  return path.join(rootDir(home), "last-receipt.json");
}

function targetDir(agent, home = os.homedir()) {
  const canonical = canonicalAgent(agent);
  const resolver = Object.hasOwn(CANONICAL_TARGETS, canonical) && CANONICAL_TARGETS[canonical];
  if (!resolver) throw Error(`不支持的目标 Agent：${agent}`);
  return path.resolve(resolver(home));
}

function isWithin(parent, child) {
  const p = path.resolve(parent);
  const c = path.resolve(child);
  const rel = path.relative(p, c);
  return Boolean(rel && !rel.startsWith("..") && !path.isAbsolute(rel));
}

function safeSkillSlug(name) {
  const cleaned = String(name || "")
    .trim()
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, "-")
    .replace(/\.{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  if (!cleaned || cleaned === "." || cleaned === "..") {
    throw Error(`非法 Skill 名称：${name}`);
  }
  return cleaned;
}

function isUnsafePath(p) {
  return p
    .replace(/[\\/]+/g, "/")
    .toLowerCase()
    .split("/")
    .some((part) => SKIP_DIRS.has(part));
}

function checkAbort(signal) {
  if (signal?.aborted) throw Error("扫描已取消");
}

function defaults(home = os.homedir()) {
  return [
    { label: "Codex", dir: path.join(home, ".codex", "skills") },
    { label: "Claude Code", dir: path.join(home, ".claude", "skills") },
    { label: "Antigravity", dir: path.join(home, ".gemini", "config", "skills") },
    { label: "Antigravity 插件", dir: path.join(home, ".gemini", "config", "plugins") },
    { label: "DeepSeek Harness", dir: path.join(home, ".dsh", "skills") },
    { label: "Cursor", dir: path.join(home, ".cursor", "skills") },
    { label: "WorkBuddy", dir: path.join(home, ".workbuddy", "skills") },
  ];
}

async function listDrives() {
  if (process.platform !== "win32") return ["/"];
  const letters = "CDEFGHIJKLMNOPQRSTUVWXYZ".split("");
  const found = [];
  await Promise.all(
    letters.map(async (letter) => {
      const root = `${letter}:\\`;
      try {
        await fs.access(root);
        found.push(root);
      } catch {
        // drive unavailable
      }
    }),
  );
  return found.sort();
}

function inferSourceLabel(filePath, fallbackRoot, home = os.homedir()) {
  const norm = path.resolve(filePath).toLowerCase();
  const h = path.resolve(home).toLowerCase();
  if (norm.startsWith(path.join(h, ".codex").toLowerCase())) return "Codex";
  if (norm.startsWith(path.join(h, ".claude").toLowerCase())) return "Claude Code";
  if (norm.startsWith(path.join(h, ".gemini", "config", "plugins").toLowerCase())) return "Antigravity 插件";
  if (norm.startsWith(path.join(h, ".gemini").toLowerCase())) return "Antigravity";
  if (norm.startsWith(path.join(h, ".dsh").toLowerCase())) return "DeepSeek Harness";
  if (norm.startsWith(path.join(h, ".cursor").toLowerCase())) return "Cursor";
  if (norm.startsWith(path.join(h, ".workbuddy").toLowerCase())) return "WorkBuddy";
  return path.basename(fallbackRoot) || fallbackRoot;
}

function parseSkillMd(raw, file) {
  const normalized = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const match = /^---\n([\s\S]*?)\n---\s*\n([\s\S]*)$/.exec(normalized);
  const front = match ? match[1] : "";
  const body = (match ? match[2] : normalized).trim();
  const get = (key) => {
    const lines = front.split("\n");
    const idx = lines.findIndex((line) => line.startsWith(`${key}:`));
    if (idx < 0) return "";
    const inline = lines[idx].slice(key.length + 1).trim();
    if (inline && inline !== ">-" && inline !== "|" && inline !== ">") {
      return inline.replace(/^['"]|['"]$/g, "");
    }
    const collected = [];
    for (let i = idx + 1; i < lines.length; i++) {
      if (/^\s+/.test(lines[i])) collected.push(lines[i].trim());
      else break;
    }
    return collected.join(" ").replace(/^['"]|['"]$/g, "");
  };
  const fallbackName = path.basename(path.dirname(file));
  const rawName = (get("name") || fallbackName).slice(0, 120);
  return {
    name: rawName,
    description: (get("description") || body.split("\n").find((l) => l.trim() && !l.startsWith("#")) || "").slice(0, 400),
    preview: body.slice(0, 260),
  };
}

async function filesInSkillDir(dir, signal) {
  const entries = [];
  let totalBytes = 0;
  async function walk(cur) {
    checkAbort(signal);
    const items = await fs.readdir(cur, { withFileTypes: true });
    for (const item of items) {
      checkAbort(signal);
      if (item.name.startsWith("~$") || item.name.endsWith(".tmp") || item.name === "node_modules" || item.name === ".git") {
        continue;
      }
      if (item.isSymbolicLink()) continue;
      const full = path.join(cur, item.name);
      if (item.isDirectory()) {
        await walk(full);
      } else if (item.isFile()) {
        const st = await fs.lstat(full);
        if (st.isSymbolicLink()) continue;
        totalBytes += st.size;
        if (totalBytes > MAX_BUNDLE_BYTES) throw Error("Skill 目录体积超出 64 MiB 安全限制");
        if (entries.length >= MAX_FILES_PER_SKILL) throw Error("Skill 目录文件数超出安全限制");
        entries.push({
          rel: path.relative(dir, full).replace(/\\/g, "/"),
          file: full,
          size: st.size,
          mtime: st.mtime.toISOString(),
        });
      }
    }
  }
  await walk(dir);
  entries.sort((a, b) => a.rel.localeCompare(b.rel));
  return { entries, totalBytes };
}

async function digestDirectory(dir, signal) {
  const { entries, totalBytes } = await filesInSkillDir(dir, signal);
  const hash = crypto.createHash("sha256");
  for (const entry of entries) {
    checkAbort(signal);
    hash.update(entry.rel);
    hash.update("\0");
    hash.update(await fs.readFile(entry.file));
    hash.update("\0");
  }
  return {
    sha256: hash.digest("hex"),
    bundleBytes: totalBytes,
    files: entries.length,
    fileList: entries.slice(0, 20).map((e) => e.rel),
    updatedAt: entries.map((e) => e.mtime).sort().at(-1) || new Date(0).toISOString(),
  };
}

async function scan(roots, { signal, home = os.homedir(), progress } = {}) {
  const records = [];
  const visited = new Set();
  const managedRootReal = await fs.realpath(rootDir(home)).catch(() => path.resolve(rootDir(home)));
  let scannedDirs = 0;

  const report = (stage, currentDir = "") => {
    progress?.({
      scannedDirs,
      discovered: records.length,
      stage,
      currentDir,
    });
  };

  async function walk(cur, sourceRoot, sourceLabel) {
    checkAbort(signal);
    if (isUnsafePath(cur)) return;
    let real;
    try {
      const st = await fs.lstat(cur);
      if (!st.isDirectory() || st.isSymbolicLink()) return;
      real = await fs.realpath(cur);
    } catch {
      return;
    }
    if (real === managedRootReal || isWithin(managedRootReal, real)) return;
    if (visited.has(real)) return;
    visited.add(real);
    scannedDirs++;
    if (scannedDirs % 8 === 1) report("正在扫描目录", cur);

    let dirEntries;
    try {
      dirEntries = await fs.readdir(cur, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of dirEntries) {
      checkAbort(signal);
      if (entry.isSymbolicLink() || entry.name.startsWith("~$") || entry.name.endsWith(".tmp") || entry.name.includes(".kivo-backup-")) {
        continue;
      }
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        await walk(full, sourceRoot, sourceLabel);
        continue;
      }
      if (!entry.isFile() || entry.name.toLowerCase() !== "skill.md") continue;
      const absolute = path.resolve(full);
      const resolvedRoot = path.resolve(sourceRoot);
      if (absolute !== resolvedRoot && !isWithin(resolvedRoot, absolute)) continue;
      try {
        const raw = await fs.readFile(absolute, "utf8");
        const meta = parseSkillMd(raw, absolute);
        const skillDir = path.dirname(absolute);
        const digest = await digestDirectory(skillDir, signal);
        records.push({
          name: meta.name,
          description: meta.description,
          preview: meta.preview,
          sha256: digest.sha256,
          path: absolute,
          skillDir,
          source: resolvedRoot,
          sourceLabel: sourceLabel || inferSourceLabel(absolute, resolvedRoot, home),
          bundleBytes: digest.bundleBytes,
          files: digest.files,
          fileList: digest.fileList,
          updatedAt: digest.updatedAt,
        });
        report("发现 Skill", skillDir);
      } catch (err) {
        if (signal?.aborted) throw err;
      }
    }
  }

  const normalizedRoots = Array.isArray(roots) && roots.length > 0
    ? roots.map((r) => (typeof r === "string" ? { dir: r, label: "" } : { dir: r.dir, label: r.label || "" }))
    : defaults(home);

  for (const item of normalizedRoots) {
    checkAbort(signal);
    if (!item?.dir) continue;
    try {
      await walk(path.resolve(item.dir), path.resolve(item.dir), item.label);
    } catch (err) {
      if (signal?.aborted) throw err;
      if (err?.code !== "ENOENT" && err?.code !== "EACCES" && err?.code !== "EPERM") throw err;
    }
  }

  report("正在去重与冲突检测");
  const groups = new Map();
  for (const rec of records) {
    const k = `${rec.name}\0${rec.sha256}`;
    const existing = groups.get(k);
    if (!existing) {
      groups.set(k, {
        name: rec.name,
        description: rec.description,
        preview: rec.preview,
        sha256: rec.sha256,
        bundleBytes: rec.bundleBytes,
        files: rec.files,
        fileList: rec.fileList,
        updatedAt: rec.updatedAt,
        sources: [rec],
        sourceLabels: [rec.sourceLabel],
        conflict: false,
      });
    } else {
      existing.sources.push(rec);
      if (!existing.sourceLabels.includes(rec.sourceLabel)) existing.sourceLabels.push(rec.sourceLabel);
      if (rec.updatedAt > existing.updatedAt) existing.updatedAt = rec.updatedAt;
    }
  }

  const rows = [...groups.values()];
  for (const g of rows) {
    g.conflict = rows.some((other) => other !== g && other.name === g.name && other.sha256 !== g.sha256);
  }
  rows.sort((a, b) => Number(b.conflict) - Number(a.conflict) || a.name.localeCompare(b.name) || a.sha256.localeCompare(b.sha256));
  report("扫描完成");
  return rows;
}

async function copyTree(src, dst) {
  const st = await fs.lstat(src);
  if (!st.isDirectory() || st.isSymbolicLink()) throw Error("Skill 源路径必须是普通目录");
  await fs.mkdir(dst, { recursive: true });
  for (const entry of await fs.readdir(src, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name.startsWith("~$") || entry.name.endsWith(".tmp") || entry.isSymbolicLink()) {
      continue;
    }
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) await copyTree(from, to);
    else if (entry.isFile()) await fs.copyFile(from, to);
  }
}

const tx = transactions({ rootDir, backupsDir, receiptPath, targetDir, safeSkillSlug });
const previews = new Map();

async function catalog(home) {
  const rows = await readJson(path.join(rootDir(home), "catalog.json"));
  if (rows === null) return [];
  if (!Array.isArray(rows)) throw Error("Skill 托管目录清单已损坏");
  return rows;
}

async function saveCatalog(rows, home) {
  await fs.mkdir(rootDir(home), { recursive: true });
  await writeJson(path.join(rootDir(home), "catalog.json"), rows);
  previews.delete(home);
}

function managedPath(name, sha256, home) {
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw Error("Skill 内容摘要无效");
  return path.join(rootDir(home), "managed", safeSkillSlug(name) + "-" + sha256.slice(0, 12));
}

async function checkBundle(dir, expected) {
  const actual = await digestDirectory(dir);
  if (actual.sha256 !== expected) throw Error("Skill 内容摘要已变化，请重新扫描并预览：" + dir);
  return actual;
}

async function adopt(rows, home) {
  const existing = await catalog(home);
  const managedBase = path.join(rootDir(home), "managed");
  await directory(home, managedBase);
  await fs.mkdir(managedBase, { recursive: true });
  const adopted = [];

  for (const row of rows || []) {
    const sourceDir = row?.skillDir || row?.sources?.[0]?.skillDir;
    const finalName = safeSkillSlug(row?.aliasName || row?.name);
    if (!row?.sha256 || !sourceDir || !path.isAbsolute(sourceDir)) {
      throw Error("所选 Skill 缺少有效目录或内容摘要");
    }
    if (isWithin(sourceDir, managedBase) || path.resolve(sourceDir) === managedBase) {
      throw Error("Skill 源目录不能包含托管仓");
    }
    const target = managedPath(finalName, row.sha256, home);
    await checkBundle(sourceDir, row.sha256);
    if (!await directory(home, target)) {
      const temp = await fs.mkdtemp(path.join(managedBase, ".adopt-"));
      try {
        await copyTree(sourceDir, temp);
        await checkBundle(temp, row.sha256);
        await fs.rename(temp, target);
      } finally {
        await fs.rm(temp, { recursive: true, force: true });
      }
    }
    const digest = await checkBundle(target, row.sha256);
    adopted.push({
      name: finalName,
      originalName: row.name,
      description: row.description || "",
      preview: row.preview || "",
      sha256: digest.sha256,
      bundleBytes: digest.bundleBytes,
      files: digest.files,
      fileList: digest.fileList,
      updatedAt: row.updatedAt || digest.updatedAt,
      adoptedAt: new Date().toISOString(),
      managedPath: target,
      sourceLabels: Array.isArray(row.sourceLabels) ? row.sourceLabels : row.sources?.map((s) => s.sourceLabel).filter(Boolean) || [],
      sources: Array.isArray(row.sources) ? row.sources : [],
      conflict: false,
    });
  }

  const next = [
    ...existing.filter((item) => !adopted.some((a) => a.name === item.name)),
    ...adopted,
  ].sort((a, b) => a.name.localeCompare(b.name));
  await saveCatalog(next, home);
  return next;
}

async function removeManaged(name, home = os.homedir()) {
  const existing = await catalog(home);
  const target = existing.find((x) => x.name === name);
  const next = existing.filter((x) => x.name !== name);
  if (target && target.managedPath !== managedPath(target.name, target.sha256, home)) {
    throw Error("托管目录路径不匹配");
  }
  const exists = target && await directory(home, target.managedPath);
  if (exists) await checkBundle(target.managedPath, target.sha256);
  await saveCatalog(next, home);
  if (exists) await fs.rm(target.managedPath, { recursive: true, force: true });
  return next;
}

async function installed(home = os.homedir()) {
  const rows = [];
  for (const agent of Object.keys(CANONICAL_TARGETS)) {
    const dir = targetDir(agent, home);
    let entries;
    try {
      if (!await directory(home, dir)) continue;
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.includes(".kivo-backup-")) continue;
      const skillDir = path.join(dir, entry.name);
      const md = path.join(skillDir, "SKILL.md");
      const hasMd = await fs.lstat(md).then((s) => s.isFile()).catch(() => false);
      if (!hasMd) continue;
      try {
        const raw = await fs.readFile(md, "utf8");
        const meta = parseSkillMd(raw, md);
        const digest = await digestDirectory(skillDir);
        rows.push({
          agent,
          agentLabel: AGENT_LABELS[agent] || agent,
          dirName: entry.name,
          skill: meta.name,
          slug: safeSkillSlug(entry.name),
          sha256: digest.sha256,
          to: path.resolve(skillDir),
        });
      } catch {
        // ignore unreadable skill folder
      }
    }
  }
  return rows;
}

async function plan({ skills, bindings = [] }, home) {
  previews.delete(home);
  // Renderer state can be stale. It can select names but cannot supply paths,
  // authorize removal outside the catalog or attest to the installed state.
  const rows = await catalog(home);
  const managed = Array.isArray(skills) ? skills.map(s => {
    const row = rows.find(r => r.name === s.name && r.sha256 === s.sha256);
    if (!row) throw Error("托管仓已变更，请刷新后重新预览");
    return row;
  }) : rows;
  const current = await installed(home);
  const wanted = new Set();
  const changes = [];
  async function change(skill, agent, action, old) {
    const slug = safeSkillSlug(skill.name);
    const to = path.join(targetDir(agent, home), slug);
    const before = await snapshot(home, to);
    if (Boolean(before) !== Boolean(old)) throw Error("目标目录已存在或发生冲突：" + to);
    if (old) await checkBundle(to, old.sha256);
    const source = managedPath(skill.name, skill.sha256, home);
    if (skill.managedPath !== source || !await directory(home, source)) throw Error("托管源目录已变更：" + source);
    await checkBundle(source, skill.sha256);
    const from = action === "remove" ? "" : source;
    changes.push({
      id: crypto.randomUUID(), skill: skill.name, slug, agent, agentLabel: AGENT_LABELS[agent],
      sha256: from ? skill.sha256 : old.sha256, managedDigest: skill.sha256, from, to, action, hasExisting: Boolean(old), before,
    });
  }
  for (const b of bindings) {
    const agent = canonicalAgent(b.agent);
    const skill = managed.find(s => s.name === b.skill || s.name + "\0" + s.sha256 === b.skill);
    if (!Object.hasOwn(CANONICAL_TARGETS, agent) || !skill) throw Error("分发绑定已变更，请刷新后重新预览");
    const key = skill.name + "\0" + agent;
    if (wanted.has(key)) continue;
    wanted.add(key);
    const old = current.find(x => x.agent === agent && x.dirName === skill.name);
    if (old?.sha256 !== skill.sha256) await change(skill, agent, old ? "update" : "add", old);
  }
  for (const old of current) {
    const skill = managed.find(s => s.name === old.dirName);
    if (skill && !wanted.has(skill.name + "\0" + old.agent)) await change(skill, old.agent, "remove", old);
  }
  const now = Date.now();
  const preview = {
    id: crypto.randomUUID(),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 3 * 60 * 1000).toISOString(),
    changes,
    summary: {
      add: changes.filter(c => c.action === "add").length,
      update: changes.filter(c => c.action === "update").length,
      remove: changes.filter(c => c.action === "remove").length,
    },
  };
  previews.set(home, structuredClone(preview));
  return preview;
}

function consumePreview(payload, home) {
  if (payload?.confirmed !== true || !Array.isArray(payload.changes) || !payload.changes.length) {
    throw Error("请先核对变更预览再确认同步");
  }
  for (const change of payload.changes) {
    if (!isWithin(targetDir(change.agent, home), change.to)) throw Error("拒绝越界写入：" + change.to);
  }
  const expected = previews.get(home);
  // R102 callers only sent changes. Every operation must match the full
  // live preview, including its random per-item id, in the original order.
  if (!expected || Date.now() >= Date.parse(expected.expiresAt) ||
      ["id", "createdAt", "expiresAt", "summary", "changes"].some(key =>
        Object.hasOwn(payload, key) && !isDeepStrictEqual(expected[key], payload[key]))) {
    throw Error("预览已过期或内容不匹配，请重新生成变更预览");
  }
  previews.delete(home);
  return expected.changes;
}

async function sync(payload, home) {
  const changes = consumePreview(payload, home);
  await tx.lastReceipt(home);
  const id = crypto.randomUUID();
  const operations = [];
  const moves = [];
  const stages = [];
  const rows = await catalog(home);
  await directory(home, backupsDir(home));
  await fs.mkdir(backupsDir(home), { recursive: true });
  try {
    for (const [index, c] of changes.entries()) {
      const row = rows.find(s => s.name === c.skill);
      if (!row || row.sha256 !== c.managedDigest || row.managedPath !== managedPath(c.skill, c.managedDigest, home)) {
        throw Error("托管目录已变更，请重新预览");
      }
      if (!await directory(home, row.managedPath)) throw Error("托管源目录已缺失：" + row.managedPath);
      await checkBundle(row.managedPath, c.managedDigest);
      const { skill, agent, action, to: target, before } = c;
      if (await snapshot(home, target) !== before) throw Error("目标目录已变更，请重新预览：" + target);
      const backup = before ? tx.archive(home, id, index) : null;
      let incoming = null;
      let after = null;
      if (c.from) {
        incoming = await fs.mkdtemp(path.join(backupsDir(home), ".stage-"));
        stages.push(incoming);
        await copyTree(c.from, incoming);
        await checkBundle(incoming, c.sha256);
        after = await snapshot(home, incoming);
      }
      operations.push({ skill, agent, action, target, backup, existed: Boolean(before), before, after });
      moves.push({ agent, target, incoming, outgoing: backup, before, after });
    }
  } catch (error) {
    // Only our unpublished copies can exist here. Recovery owns all paths
    // after apply starts, including any changed or partially swapped trees.
    for (const stage of stages) await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  const receipt = { version: 2, id, syncedAt: new Date().toISOString(), operations, home };
  await tx.apply(home, moves, receipt);
  return { ok: true, receipt, operations, changes };
}

module.exports = {
  CANONICAL_TARGETS,
  AGENT_LABELS,
  canonicalAgent,
  safeSkillSlug,
  isWithin,
  isUnsafePath,
  rootDir,
  backupsDir,
  targetDir,
  defaults,
  listDrives,
  digestDirectory,
  scan,
  catalog: (home = os.homedir()) => tx.run(home, catalog),
  adopt: (rows, home = os.homedir()) => tx.run(home, key => adopt(rows, key)),
  removeManaged: (name, home = os.homedir()) => tx.run(home, key => removeManaged(name, key)),
  installed: (home = os.homedir()) => tx.run(home, installed),
  plan: (input = {}) => tx.run(input.home || os.homedir(), key => plan(input, key)),
  sync: (payload, home = os.homedir()) => tx.run(home, key => sync(payload, key)),
  recover: (home = os.homedir()) => tx.run(home, () => {}),
  rollback: (input, home = os.homedir()) => tx.run(home, key => {
    previews.delete(key);
    return tx.rollback(input, key);
  }),
  lastReceipt: (home = os.homedir()) => tx.run(home, tx.lastReceipt),
};
