const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const os = require("node:os");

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
  const resolver = CANONICAL_TARGETS[canonical];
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
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name.startsWith("~$") || entry.isSymbolicLink()) {
      continue;
    }
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) await copyTree(from, to);
    else if (entry.isFile()) await fs.copyFile(from, to);
  }
}

async function catalog(home = os.homedir()) {
  try {
    const raw = JSON.parse(await fs.readFile(path.join(rootDir(home), "catalog.json"), "utf8"));
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

async function saveCatalog(rows, home = os.homedir()) {
  await fs.mkdir(rootDir(home), { recursive: true });
  await fs.writeFile(path.join(rootDir(home), "catalog.json"), JSON.stringify(rows, null, 2), "utf8");
}

async function lastReceipt(home = os.homedir()) {
  try {
    return JSON.parse(await fs.readFile(receiptPath(home), "utf8"));
  } catch {
    return null;
  }
}

async function saveReceipt(receipt, home = os.homedir()) {
  await fs.mkdir(rootDir(home), { recursive: true });
  if (!receipt) {
    await fs.rm(receiptPath(home), { force: true }).catch(() => {});
    return;
  }
  await fs.writeFile(receiptPath(home), JSON.stringify(receipt, null, 2), "utf8");
}

async function adopt(rows, home = os.homedir()) {
  const existing = await catalog(home);
  const managedBase = path.join(rootDir(home), "managed");
  await fs.mkdir(managedBase, { recursive: true });
  const adopted = [];

  for (const row of rows || []) {
    const sourceDir = row?.skillDir || row?.sources?.[0]?.skillDir;
    const finalName = safeSkillSlug(row?.aliasName || row?.name);
    if (!row?.sha256 || !sourceDir || !path.isAbsolute(sourceDir)) {
      throw Error("所选 Skill 缺少有效目录或内容摘要");
    }
    const target = path.join(managedBase, `${finalName}-${String(row.sha256).slice(0, 12)}`);
    if (!isWithin(managedBase, target)) throw Error("纳管目标路径超出托管仓边界");
    await fs.rm(target, { recursive: true, force: true });
    await copyTree(sourceDir, target);
    const digest = await digestDirectory(target);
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
  if (target?.managedPath && isWithin(rootDir(home), target.managedPath)) {
    await fs.rm(target.managedPath, { recursive: true, force: true }).catch(() => {});
  }
  await saveCatalog(next, home);
  return next;
}

async function installed(home = os.homedir()) {
  const rows = [];
  for (const agent of Object.keys(CANONICAL_TARGETS)) {
    const dir = targetDir(agent, home);
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.includes(".kivo-backup-")) continue;
      const skillDir = path.join(dir, entry.name);
      const md = path.join(skillDir, "SKILL.md");
      const hasMd = await fs.stat(md).then((s) => s.isFile()).catch(() => false);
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

async function plan({ skills = [], bindings = [], current, home = os.homedir() } = {}) {
  const currentInstalled = Array.isArray(current) ? current : await installed(home);
  const managedSkills = skills.filter((s) => s?.name && (s.managedPath || s.skillDir || s.sources?.[0]?.skillDir));
  const managedNames = new Set(managedSkills.map((s) => safeSkillSlug(s.name)));
  const desiredKeys = new Set();
  const changes = [];

  for (const b of bindings) {
    const agent = canonicalAgent(b.agent);
    if (!CANONICAL_TARGETS[agent]) continue;
    const skillObj = managedSkills.find(
      (s) => s.name === b.skill || `${s.name}\0${s.sha256}` === b.skill || safeSkillSlug(s.name) === b.skill,
    );
    if (!skillObj) continue;
    const slug = safeSkillSlug(skillObj.name);
    const agentRoot = targetDir(agent, home);
    const to = path.join(agentRoot, slug);
    if (!isWithin(agentRoot, to)) throw Error(`同步路径越界：${to}`);
    const from = skillObj.managedPath || skillObj.skillDir || skillObj.sources?.[0]?.skillDir;
    if (!from || !path.isAbsolute(from)) throw Error(`缺少有效托管源目录：${skillObj.name}`);
    desiredKeys.add(`${slug}\0${agent}`);
    const old = currentInstalled.find((x) => canonicalAgent(x.agent) === agent && (x.to === to || x.slug === slug || x.skill === skillObj.name));
    if (old && old.sha256 === skillObj.sha256) continue;
    changes.push({
      id: crypto.randomUUID(),
      skill: skillObj.name,
      slug,
      sha256: skillObj.sha256,
      agent,
      agentLabel: AGENT_LABELS[agent] || agent,
      from: path.resolve(from),
      to: path.resolve(to),
      action: old ? "update" : "add",
      hasExisting: Boolean(old),
    });
  }

  // Only propose removal for skills managed in Kivo's catalog (never touch unmanaged Agent skills!)
  for (const old of currentInstalled) {
    const agent = canonicalAgent(old.agent);
    const slug = safeSkillSlug(old.dirName || old.slug || old.skill);
    if (!managedNames.has(slug)) continue;
    if (!desiredKeys.has(`${slug}\0${agent}`)) {
      const agentRoot = targetDir(agent, home);
      const to = path.resolve(old.to || path.join(agentRoot, slug));
      if (!isWithin(agentRoot, to)) continue;
      changes.push({
        id: crypto.randomUUID(),
        skill: old.skill || slug,
        slug,
        sha256: old.sha256,
        agent,
        agentLabel: AGENT_LABELS[agent] || agent,
        from: "",
        to,
        action: "remove",
        hasExisting: true,
      });
    }
  }

  return {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    changes,
    summary: {
      add: changes.filter((c) => c.action === "add").length,
      update: changes.filter((c) => c.action === "update").length,
      remove: changes.filter((c) => c.action === "remove").length,
    },
    expiresAt: new Date(Date.now() + 3 * 60 * 1000).toISOString(),
  };
}

async function sync(payload = {}, home = os.homedir()) {
  if (!payload.confirmed || !Array.isArray(payload.changes)) {
    throw Error("请先核对变更预览再确认同步");
  }
  const backupBase = backupsDir(home);
  await fs.mkdir(backupBase, { recursive: true });
  const operations = [];

  for (const c of payload.changes) {
    const agent = canonicalAgent(c.agent);
    const agentRoot = targetDir(agent, home);
    const to = path.resolve(c.to);
    if (!isWithin(agentRoot, to)) throw Error(`拒绝越界写入：${to}`);

    const existingStat = await fs.lstat(to).catch(() => null);
    if (existingStat?.isSymbolicLink()) throw Error(`拒绝覆盖符号链接目录：${to}`);
    const existed = Boolean(existingStat?.isDirectory());
    let backup = null;

    if (existed) {
      backup = path.join(backupBase, `${agent}-${safeSkillSlug(c.slug || c.skill)}-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`);
      await copyTree(to, backup);
      await fs.rm(to, { recursive: true, force: true });
    }

    if (c.action === "remove") {
      operations.push({
        skill: c.skill,
        agent,
        action: "remove",
        target: to,
        backup,
        existed,
      });
      continue;
    }

    if (!c.from || !path.isAbsolute(c.from)) throw Error(`缺少有效源目录：${c.skill}`);
    await fs.mkdir(path.dirname(to), { recursive: true });
    await copyTree(c.from, to);
    operations.push({
      skill: c.skill,
      agent,
      action: c.action,
      target: to,
      backup,
      existed,
    });
  }

  const receipt = {
    id: crypto.randomUUID(),
    syncedAt: new Date().toISOString(),
    operations,
    home,
  };
  await saveReceipt(receipt, home);
  return {
    ok: true,
    receipt,
    operations,
    changes: payload.changes,
  };
}

async function rollback(input, home = os.homedir()) {
  const receipt = input?.operations ? input : await lastReceipt(home);
  if (!receipt || !Array.isArray(receipt.operations) || receipt.operations.length === 0) {
    return { ok: true, restored: 0 };
  }
  const effectiveHome = receipt.home || home;
  let restored = 0;

  for (const op of [...receipt.operations].reverse()) {
    const agentRoot = targetDir(op.agent, effectiveHome);
    const target = path.resolve(op.target || op.to);
    if (!isWithin(agentRoot, target)) continue;

    await fs.rm(target, { recursive: true, force: true }).catch(() => {});
    if (op.backup) {
      const b = path.resolve(op.backup);
      if (isWithin(backupsDir(effectiveHome), b)) {
        const exists = await fs.stat(b).then((s) => s.isDirectory()).catch(() => false);
        if (exists) {
          await fs.mkdir(path.dirname(target), { recursive: true });
          await copyTree(b, target);
          await fs.rm(b, { recursive: true, force: true }).catch(() => {});
        }
      }
    }
    restored++;
  }

  await saveReceipt(null, effectiveHome);
  return { ok: true, restored };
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
  catalog,
  adopt,
  removeManaged,
  installed,
  plan,
  sync,
  rollback,
  lastReceipt,
};
