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
  const rawVersion = get("version").slice(0, 48);
  return {
    name: rawName,
    ...(rawVersion ? { version: rawVersion } : {}),
    description: (get("description") || body.split("\n").find((l) => l.trim() && !l.startsWith("#")) || "").slice(0, 400),
    preview: body.slice(0, 260),
  };
}

function compareSemverLoose(a, b) {
  if (!a || !b || a === b) return 0;
  const pa = String(a).replace(/^v/i, "").split(/[.-]/);
  const pb = String(b).replace(/^v/i, "").split(/[.-]/);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const na = Number(pa[i]);
    const nb = Number(pb[i]);
    if (Number.isFinite(na) && Number.isFinite(nb)) {
      if (na !== nb) return na > nb ? 1 : -1;
    } else {
      const sa = pa[i] ?? "";
      const sb = pb[i] ?? "";
      if (sa !== sb) return sa.localeCompare(sb);
    }
  }
  return 0;
}

function sourcePriorityTier(labels = []) {
  // 3 = user/custom folder, 2 = native agent skills folder, 1 = plugin bundled copy
  let best = 1;
  const nativeSet = new Set(["Codex", "Claude Code", "Antigravity", "DeepSeek Harness", "Cursor", "WorkBuddy"]);
  for (const lbl of labels) {
    if (!lbl || lbl === "Antigravity 插件") best = Math.max(best, 1);
    else if (nativeSet.has(lbl)) best = Math.max(best, 2);
    else best = Math.max(best, 3);
  }
  return best;
}

function annotateConflictRecommendations(rows) {
  const byName = new Map();
  for (const r of rows) {
    if (!r.conflict) continue;
    if (!byName.has(r.name)) byName.set(r.name, []);
    byName.get(r.name).push(r);
  }
  for (const variants of byName.values()) {
    const ranked = [...variants].sort((a, b) => {
      if (a.version && b.version) {
        const cmp = compareSemverLoose(b.version, a.version);
        if (cmp !== 0) return cmp;
      }
      const ta = Date.parse(a.updatedAt || "") || 0;
      const tb = Date.parse(b.updatedAt || "") || 0;
      if (Math.abs(tb - ta) >= 60_000) return tb - ta;
      const pa = sourcePriorityTier(a.sourceLabels);
      const pb = sourcePriorityTier(b.sourceLabels);
      if (pb !== pa) return pb - pa;
      return (b.bundleBytes || 0) - (a.bundleBytes || 0);
    });
    const top = ranked[0];
    const second = ranked[1];
    let reason = "";
    let ambiguous = false;
    if (top && second) {
      if (top.version && second.version && compareSemverLoose(top.version, second.version) > 0) {
        reason = `版本号较新 (v${top.version.replace(/^v/i, "")})`;
      } else {
        const t1 = Date.parse(top.updatedAt || "") || 0;
        const t2 = Date.parse(second.updatedAt || "") || 0;
        if (t1 - t2 >= 60_000) {
          reason = "文件更新时间较新";
        } else {
          const p1 = sourcePriorityTier(top.sourceLabels);
          const p2 = sourcePriorityTier(second.sourceLabels);
          if (p1 > p2) {
            reason = p1 === 3 ? "用户自定义目录优先" : "Agent 原生目录优先于插件副本";
          } else {
            ambiguous = true;
            reason = "时间接近且同级来源，请比对确认";
          }
        }
      }
    }
    for (const v of variants) {
      v.recommended = !ambiguous && v === top;
      v.recommendAmbiguous = ambiguous;
      if (v === top) v.recommendReason = reason;
    }
  }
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
          ...(meta.version ? { version: meta.version } : {}),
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
        ...(rec.version ? { version: rec.version } : {}),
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
  annotateConflictRecommendations(rows);
  rows.sort((a, b) => Number(b.conflict) - Number(a.conflict) || a.name.localeCompare(b.name) || Number(Boolean(b.recommended)) - Number(Boolean(a.recommended)) || a.sha256.localeCompare(b.sha256));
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
      ...(row.version ? { version: row.version } : {}),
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

async function diffSkillFiles(payload = {}) {
  const leftPath = path.resolve(String(payload.leftPath || ""));
  const rightPath = path.resolve(String(payload.rightPath || ""));
  if (path.basename(leftPath).toLowerCase() !== "skill.md" || path.basename(rightPath).toLowerCase() !== "skill.md") {
    throw Error("仅支持对比 SKILL.md 文件");
  }
  const [stL, stR] = await Promise.all([fs.lstat(leftPath), fs.lstat(rightPath)]);
  if (!stL.isFile() || stL.isSymbolicLink() || !stR.isFile() || stR.isSymbolicLink()) {
    throw Error("待对比的 SKILL.md 必须是普通文件");
  }
  if (stL.size > 2 * 1024 * 1024 || stR.size > 2 * 1024 * 1024) {
    throw Error("SKILL.md 超过 2 MiB 预览上限");
  }
  const [leftRaw, rightRaw] = await Promise.all([fs.readFile(leftPath, "utf8"), fs.readFile(rightPath, "utf8")]);
  const leftLines = leftRaw.replace(/\r\n/g, "\n").split("\n");
  const rightLines = rightRaw.replace(/\r\n/g, "\n").split("\n");
  const maxLines = Math.max(leftLines.length, rightLines.length);
  const rows = [];
  let diffCount = 0;
  for (let i = 0; i < Math.min(maxLines, 400); i++) {
    const l = leftLines[i];
    const r = rightLines[i];
    const same = l === r;
    if (!same) diffCount++;
    rows.push({
      line: i + 1,
      left: l ?? "",
      right: r ?? "",
      same,
    });
  }
  return {
    leftPath,
    rightPath,
    leftTotalLines: leftLines.length,
    rightTotalLines: rightLines.length,
    diffCount,
    truncated: maxLines > 400,
    rows,
  };
}

// --- Cross-Agent MCP Server Discovery & Atomic Sync (JSON + Codex TOML + DSH YAML) ---
const MCP_TARGETS = {
  codex: {
    label: "Codex",
    format: "toml",
    file: (home) => path.join(home, ".codex", "config.toml"),
    display: "~/.codex/config.toml",
  },
  "claude-code": {
    label: "Claude Code",
    format: "json",
    file: (home) => path.join(home, ".claude.json"),
    display: "~/.claude.json",
  },
  antigravity: {
    label: "Antigravity",
    format: "json",
    file: (home) => path.join(home, ".gemini", "antigravity", "mcp_config.json"),
    display: "~/.gemini/antigravity/mcp_config.json",
  },
  dsh: {
    label: "DeepSeek Harness",
    format: "dsh-yaml",
    file: (home) => path.join(home, ".dsh", "profiles", "desktop", "cordis.patch.yml"),
    display: "~/.dsh/profiles/desktop/cordis.patch.yml",
  },
  cursor: {
    label: "Cursor",
    format: "json",
    file: (home) => path.join(home, ".cursor", "mcp.json"),
    display: "~/.cursor/mcp.json",
  },
  workbuddy: {
    label: "WorkBuddy",
    format: "json",
    file: (home) => path.join(home, ".workbuddy", "mcp.json"),
    display: "~/.workbuddy/mcp.json",
  },
};

function redactEnvPreview(envObj) {
  if (!envObj || typeof envObj !== "object") return undefined;
  const out = {};
  for (const [k, v] of Object.entries(envObj)) {
    const s = String(v ?? "");
    const sensitive = /key|token|secret|password|auth|credential/i.test(k) || /^sk-[a-z0-9_-]{10,}/i.test(s) || /^!!js\b/i.test(s);
    out[k] = sensitive ? (s.length > 6 ? `${s.slice(0, 3)}•••${s.slice(-2)}` : "•••") : s;
  }
  return out;
}

function normalizeMcpSpec(spec) {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) return null;
  const clean = {};
  if (typeof spec.command === "string" && spec.command.trim()) clean.command = spec.command.trim();
  if (Array.isArray(spec.args)) clean.args = spec.args.map(String);
  if (typeof spec.url === "string" && spec.url.trim()) clean.url = spec.url.trim();
  if (typeof spec.serverUrl === "string" && spec.serverUrl.trim()) clean.serverUrl = spec.serverUrl.trim();
  if (typeof spec.type === "string" && spec.type.trim()) clean.type = spec.type.trim();
  if (spec.env && typeof spec.env === "object" && !Array.isArray(spec.env)) {
    const env = {};
    for (const [k, v] of Object.entries(spec.env)) {
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") env[k] = String(v);
    }
    if (Object.keys(env).length) clean.env = env;
  }
  if (!clean.command && !clean.url && !clean.serverUrl) return null;
  return clean;
}

function mcpSpecFingerprint(spec) {
  const canonicalUrl = spec.url || spec.serverUrl || "";
  return crypto
    .createHash("sha256")
    .update(JSON.stringify({ command: spec.command || "", args: spec.args || [], url: canonicalUrl, env: spec.env || {} }))
    .digest("hex")
    .slice(0, 12);
}

// --- Surgical TOML [mcp_servers.*] helpers for Codex config.toml ---
function unquoteTomlScalar(raw) {
  const s = raw.trim();
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) return s.slice(1, -1);
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1);
    }
  }
  return s;
}

function stripTomlInlineComment(line) {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inDouble && ch === "\\") {
      escaped = true;
      continue;
    }
    if (!inDouble && ch === "'") inSingle = !inSingle;
    else if (!inSingle && ch === '"') inDouble = !inDouble;
    else if (!inSingle && !inDouble && ch === "#") return line.slice(0, i);
  }
  return line;
}

function parseTomlKeyPath(headerBody) {
  const parts = [];
  let i = 0;
  const s = headerBody.trim();
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i >= s.length) break;
    if (s[i] === '"' || s[i] === "'") {
      const q = s[i];
      let j = i + 1;
      let esc = false;
      while (j < s.length) {
        if (esc) {
          esc = false;
          j++;
          continue;
        }
        if (q === '"' && s[j] === "\\") {
          esc = true;
          j++;
          continue;
        }
        if (s[j] === q) break;
        j++;
      }
      parts.push(unquoteTomlScalar(s.slice(i, j + 1)));
      i = j + 1;
    } else {
      let j = i;
      while (j < s.length && s[j] !== ".") j++;
      parts.push(s.slice(i, j).trim());
      i = j;
    }
    while (i < s.length && /\s/.test(s[i])) i++;
    if (s[i] === ".") i++;
  }
  return parts.filter(Boolean);
}

function parseTomlStringArray(text) {
  const inner = text.trim().replace(/^\[/, "").replace(/\]$/, "");
  const out = [];
  let i = 0;
  while (i < inner.length) {
    while (i < inner.length && /[\s,]/.test(inner[i])) i++;
    if (i >= inner.length) break;
    if (inner[i] === '"' || inner[i] === "'") {
      const q = inner[i];
      let j = i + 1;
      let esc = false;
      while (j < inner.length) {
        if (esc) {
          esc = false;
          j++;
          continue;
        }
        if (q === '"' && inner[j] === "\\") {
          esc = true;
          j++;
          continue;
        }
        if (inner[j] === q) break;
        j++;
      }
      out.push(unquoteTomlScalar(inner.slice(i, j + 1)));
      i = j + 1;
    } else {
      let j = i;
      while (j < inner.length && inner[j] !== ",") j++;
      const token = inner.slice(i, j).trim();
      if (token) out.push(token);
      i = j + 1;
    }
  }
  return out;
}

function parseCodexTomlMcp(raw) {
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw.split(/\r?\n/);
  const sections = [];
  let current = { path: [], start: 0, end: lines.length };
  for (let i = 0; i < lines.length; i++) {
    const clean = stripTomlInlineComment(lines[i]).trim();
    const m = clean.match(/^\[([^\[\]]+)\]$/);
    if (m) {
      current.end = i;
      sections.push(current);
      current = { path: parseTomlKeyPath(m[1]), start: i, end: lines.length };
    }
  }
  current.end = lines.length;
  sections.push(current);

  const rawByServer = new Map();
  const spansByServer = new Map();
  for (const sec of sections) {
    if (sec.path[0] !== "mcp_servers" || sec.path.length < 2) continue;
    const serverName = sec.path[1];
    const sub = sec.path[2] || "";
    if (!spansByServer.has(serverName)) spansByServer.set(serverName, []);
    spansByServer.get(serverName).push([sec.start, sec.end]);
    if (!rawByServer.has(serverName)) rawByServer.set(serverName, { env: {} });
    const target = rawByServer.get(serverName);

    for (let i = sec.start + 1; i < sec.end; i++) {
      const clean = stripTomlInlineComment(lines[i]).trim();
      if (!clean) continue;
      const eq = clean.indexOf("=");
      if (eq <= 0) continue;
      const k = unquoteTomlScalar(clean.slice(0, eq));
      let val = clean.slice(eq + 1).trim();
      if (val.startsWith("[") && !val.endsWith("]")) {
        const buf = [val];
        while (i + 1 < sec.end) {
          i++;
          const nxt = stripTomlInlineComment(lines[i]).trim();
          buf.push(nxt);
          if (nxt.endsWith("]")) break;
        }
        val = buf.join(" ");
      }
      if (sub === "env") {
        target.env[k] = unquoteTomlScalar(val);
      } else if (!sub) {
        if (k === "command") target.command = unquoteTomlScalar(val);
        else if (k === "url") target.url = unquoteTomlScalar(val);
        else if (k === "args" && val.startsWith("[")) target.args = parseTomlStringArray(val);
        else if (k === "enabled") target.enabled = val !== "false";
        else if (k === "env" && val.startsWith("{") && val.endsWith("}")) {
          const inner = val.slice(1, -1);
          for (const pair of inner.split(",")) {
            const peq = pair.indexOf("=");
            if (peq > 0) {
              target.env[unquoteTomlScalar(pair.slice(0, peq))] = unquoteTomlScalar(pair.slice(peq + 1));
            }
          }
        }
      }
    }
  }

  const servers = {};
  for (const [name, entry] of rawByServer.entries()) {
    if (entry.enabled === false) continue;
    const norm = normalizeMcpSpec(entry);
    if (norm) servers[name] = norm;
  }
  return { eol, lines, sections, spansByServer, servers };
}

function formatTomlKey(k) {
  return /^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k);
}

function formatCodexTomlBlock(name, spec, eol) {
  const key = formatTomlKey(name);
  const out = [`[mcp_servers.${key}]`];
  if (spec.command) {
    out.push(`command = ${JSON.stringify(spec.command)}`);
    out.push(`args = [${(spec.args || []).map((a) => JSON.stringify(String(a))).join(", ")}]`);
  } else if (spec.url || spec.serverUrl) {
    out.push(`url = ${JSON.stringify(spec.url || spec.serverUrl)}`);
  }
  if (spec.env && Object.keys(spec.env).length > 0) {
    out.push("");
    out.push(`[mcp_servers.${key}.env]`);
    for (const [ek, ev] of Object.entries(spec.env)) {
      out.push(`${formatTomlKey(ek)} = ${JSON.stringify(String(ev))}`);
    }
  }
  return out.join(eol);
}

function patchCodexTomlMcp(raw, parsed, toRemoveSet, toAddEntries) {
  const eol = parsed.eol || "\n";
  const removeLineSet = new Set();
  for (const name of toRemoveSet) {
    const spans = parsed.spansByServer.get(name) || [];
    for (const [s, e] of spans) {
      for (let idx = s; idx < e; idx++) removeLineSet.add(idx);
    }
  }

  // Find insertion line right after the last remaining mcp_servers section (if any)
  let insertBeforeOrigIdx = -1;
  for (const sec of parsed.sections) {
    if (sec.path[0] === "mcp_servers") {
      const serverName = sec.path[1];
      if (!serverName || !toRemoveSet.has(serverName)) {
        insertBeforeOrigIdx = sec.end;
      }
    }
  }

  const addBlocks = toAddEntries.map(([name, spec]) => formatCodexTomlBlock(name, spec, eol));
  const outLines = [];
  let inserted = false;

  for (let i = 0; i < parsed.lines.length; i++) {
    if (i === insertBeforeOrigIdx && addBlocks.length > 0 && !inserted) {
      if (outLines.length > 0 && outLines[outLines.length - 1].trim() !== "") outLines.push("");
      outLines.push(...addBlocks.join(eol + eol).split(eol));
      outLines.push("");
      inserted = true;
    }
    if (!removeLineSet.has(i)) outLines.push(parsed.lines[i]);
  }
  if (!inserted && addBlocks.length > 0) {
    while (outLines.length > 0 && outLines[outLines.length - 1].trim() === "") outLines.pop();
    if (outLines.length > 0) outLines.push("");
    outLines.push(...addBlocks.join(eol + eol).split(eol));
  }
  let joined = outLines.join(eol).replace(/(?:\r?\n){3,}/g, eol + eol);
  if (!joined.endsWith(eol)) joined += eol;
  return Buffer.from(joined, "utf8");
}

// --- Surgical YAML patcher for DeepSeek Harness cordis.patch.yml ---
function unquoteYamlScalar(raw) {
  const s = raw.trim();
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
    if (s.startsWith('"')) {
      try {
        return JSON.parse(s);
      } catch {
        return s.slice(1, -1);
      }
    }
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s;
}

function parseDshCordisMcp(raw) {
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw.split(/\r?\n/);
  const itemStarts = [];
  let emptyArrayLine = -1;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === "[]") emptyArrayLine = i;
    if (/^-\s+id:\s*/.test(lines[i])) itemStarts.push(i);
  }
  const items = itemStarts.map((start, idx) => ({
    start,
    end: idx + 1 < itemStarts.length ? itemStarts[idx + 1] : lines.length,
  }));

  const servers = {};
  const spansByServer = new Map();
  for (const item of items) {
    const slice = lines.slice(item.start, item.end);
    const nameLine = slice.find((l) => /^\s{2}name:\s*/.test(l));
    if (!nameLine) continue;
    const pkg = unquoteYamlScalar(nameLine.replace(/^\s{2}name:\s*/, ""));
    if (pkg !== "@deepseek-ai/dsh-mcp-client") continue;

    let serverName = "";
    let command = "";
    let url = "";
    const args = [];
    const env = {};
    let mode = "";
    for (const l of slice) {
      if (/^\s{4}serverName:\s*/.test(l)) {
        serverName = unquoteYamlScalar(l.replace(/^\s{4}serverName:\s*/, ""));
        mode = "";
      } else if (/^\s{4}command:\s*/.test(l)) {
        command = unquoteYamlScalar(l.replace(/^\s{4}command:\s*/, ""));
        mode = "";
      } else if (/^\s{4}url:\s*/.test(l)) {
        url = unquoteYamlScalar(l.replace(/^\s{4}url:\s*/, ""));
        mode = "";
      } else if (/^\s{4}args:\s*/.test(l)) {
        const rest = l.replace(/^\s{4}args:\s*/, "").trim();
        if (rest.startsWith("[") && rest.endsWith("]")) {
          args.push(...parseTomlStringArray(rest));
          mode = "";
        } else {
          mode = "args";
        }
      } else if (/^\s{4}env:\s*$/.test(l)) {
        mode = "env";
      } else if (/^\s{4}[A-Za-z0-9_-]+:/.test(l)) {
        mode = "";
      } else if (mode === "args" && /^\s{6}-\s+/.test(l)) {
        args.push(unquoteYamlScalar(l.replace(/^\s{6}-\s+/, "")));
      } else if (mode === "env" && /^\s{6}[A-Za-z0-9_.-]+:\s*/.test(l)) {
        const m = l.match(/^\s{6}([A-Za-z0-9_.-]+):\s*(.*)$/);
        if (m) env[m[1]] = unquoteYamlScalar(m[2]);
      }
    }
    if (!serverName) continue;
    const norm = normalizeMcpSpec({ command, args, url, env });
    if (norm) {
      servers[serverName] = norm;
      spansByServer.set(serverName, [item.start, item.end]);
    }
  }
  return { eol, lines, items, emptyArrayLine, spansByServer, servers };
}

function safeDshServerName(name) {
  const cleaned = String(name || "").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 32);
  return cleaned || "mcp_server";
}

function formatDshYamlEntry(name, spec, eol) {
  const sName = safeDshServerName(name);
  const transport = spec.url || spec.serverUrl ? "streamable-http" : "stdio";
  const out = [
    `- id: mcp-${sName}`,
    `  name: "@deepseek-ai/dsh-mcp-client"`,
    `  config:`,
    `    serverName: ${JSON.stringify(sName)}`,
    `    transport: ${JSON.stringify(transport)}`,
  ];
  if (transport === "stdio") {
    out.push(`    command: ${JSON.stringify(spec.command)}`);
    out.push(`    args: [${(spec.args || []).map((a) => JSON.stringify(String(a))).join(", ")}]`);
  } else {
    out.push(`    url: ${JSON.stringify(spec.url || spec.serverUrl)}`);
  }
  if (spec.env && Object.keys(spec.env).length > 0) {
    out.push(`    env:`);
    for (const [ek, ev] of Object.entries(spec.env)) {
      const sVal = String(ev);
      out.push(`      ${ek}: ${sVal.startsWith("!!js ") ? sVal : JSON.stringify(sVal)}`);
    }
  }
  return out.join(eol);
}

function patchDshCordisMcp(parsed, toRemoveSet, toAddEntries) {
  const eol = parsed.eol || "\n";
  const removeLineSet = new Set();
  for (const name of toRemoveSet) {
    const span = parsed.spansByServer.get(name);
    if (span) {
      for (let i = span[0]; i < span[1]; i++) removeLineSet.add(i);
    }
  }
  if (toAddEntries.length > 0 && parsed.emptyArrayLine >= 0) {
    removeLineSet.add(parsed.emptyArrayLine);
  }

  const outLines = [];
  for (let i = 0; i < parsed.lines.length; i++) {
    if (!removeLineSet.has(i)) outLines.push(parsed.lines[i]);
  }
  while (outLines.length > 0 && outLines[outLines.length - 1].trim() === "") outLines.pop();

  if (toAddEntries.length > 0) {
    for (const [name, spec] of toAddEntries) {
      outLines.push(...formatDshYamlEntry(name, spec, eol).split(eol));
    }
  } else {
    const hasRemainingItem = outLines.some((l) => /^-\s+id:\s*/.test(l));
    const hasEmptyBracket = outLines.some((l) => l.trim() === "[]");
    if (!hasRemainingItem && !hasEmptyBracket) outLines.push("[]");
  }
  return Buffer.from(outLines.join(eol) + eol, "utf8");
}

async function readAgentMcpMap(agent, home = os.homedir()) {
  const def = MCP_TARGETS[agent];
  if (!def) return { filePath: "", format: "json", exists: false, doc: {}, servers: {} };
  const filePath = def.file(home);
  try {
    const st = await fs.lstat(filePath);
    if (st.isSymbolicLink() || !st.isFile()) return { filePath, format: def.format, exists: false, doc: {}, servers: {} };
    const rawBytes = await fs.readFile(filePath);
    const raw = rawBytes.toString("utf8");
    if (def.format === "toml") {
      const parsed = parseCodexTomlMcp(raw);
      return { filePath, format: def.format, exists: true, rawBytes, raw, parsed, servers: parsed.servers };
    }
    if (def.format === "dsh-yaml") {
      const parsed = parseDshCordisMcp(raw);
      return { filePath, format: def.format, exists: true, rawBytes, raw, parsed, servers: parsed.servers };
    }
    const doc = JSON.parse(raw);
    const rawServers = doc && typeof doc.mcpServers === "object" && !Array.isArray(doc.mcpServers) ? doc.mcpServers : {};
    const servers = {};
    for (const [name, val] of Object.entries(rawServers)) {
      const norm = normalizeMcpSpec(val);
      if (norm) servers[name] = norm;
    }
    return { filePath, format: def.format, exists: true, rawBytes, raw, doc, servers };
  } catch {
    return { filePath, format: def.format, exists: false, doc: {}, servers: {} };
  }
}

async function mcpScan(home = os.homedir()) {
  const agents = Object.keys(MCP_TARGETS);
  const perAgent = {};
  for (const a of agents) {
    perAgent[a] = await readAgentMcpMap(a, home);
  }
  const serverMap = new Map();
  for (const a of agents) {
    for (const [name, spec] of Object.entries(perAgent[a].servers)) {
      if (!serverMap.has(name)) {
        serverMap.set(name, {
          name,
          transport: spec.url || spec.serverUrl ? "http/sse" : "stdio",
          commandOrUrl: spec.command ? [spec.command, ...(spec.args || [])].join(" ").slice(0, 140) : (spec.url || spec.serverUrl || ""),
          envPreview: redactEnvPreview(spec.env),
          primaryAgent: a,
          fingerprint: mcpSpecFingerprint(spec),
          installedIn: [a],
          conflict: false,
        });
      } else {
        const entry = serverMap.get(name);
        if (!entry.installedIn.includes(a)) entry.installedIn.push(a);
        if (mcpSpecFingerprint(spec) !== entry.fingerprint) entry.conflict = true;
      }
    }
  }
  let hasLastBackup = false;
  try {
    await fs.access(path.join(rootDir(home), "mcp-backups", "last-backup.json"));
    hasLastBackup = true;
  } catch {
    /* none */
  }
  return {
    agents: agents.map((a) => ({
      agent: a,
      label: MCP_TARGETS[a].label,
      display: MCP_TARGETS[a].display,
      exists: perAgent[a].exists,
      count: Object.keys(perAgent[a].servers).length,
    })),
    servers: [...serverMap.values()].sort((a, b) => a.name.localeCompare(b.name)),
    hasLastBackup,
  };
}

async function mcpPreview(payload = {}, home = os.homedir()) {
  const bindings = Array.isArray(payload.bindings) ? payload.bindings : [];
  const agents = Object.keys(MCP_TARGETS);
  const perAgent = {};
  for (const a of agents) perAgent[a] = await readAgentMcpMap(a, home);

  const canonicalSpec = new Map();
  for (const a of agents) {
    for (const [name, spec] of Object.entries(perAgent[a].servers)) {
      if (!canonicalSpec.has(name)) canonicalSpec.set(name, { spec, fromAgent: a });
    }
  }

  const wantedByAgent = new Map(agents.map((a) => [a, new Set()]));
  for (const b of bindings) {
    if (wantedByAgent.has(b?.agent) && canonicalSpec.has(b?.server)) {
      wantedByAgent.get(b.agent).add(b.server);
    }
  }

  const changes = [];
  for (const a of agents) {
    const wanted = wantedByAgent.get(a);
    const cur = perAgent[a].servers;
    for (const name of wanted) {
      const targetName = a === "dsh" ? safeDshServerName(name) : name;
      if (!cur[name] && !cur[targetName]) {
        changes.push({
          agent: a,
          agentLabel: MCP_TARGETS[a].label,
          display: MCP_TARGETS[a].display,
          server: name,
          action: "add",
        });
      }
    }
    for (const name of Object.keys(cur)) {
      if (canonicalSpec.has(name) && !wanted.has(name)) {
        changes.push({
          agent: a,
          agentLabel: MCP_TARGETS[a].label,
          display: MCP_TARGETS[a].display,
          server: name,
          action: "remove",
        });
      }
    }
  }
  return {
    changes,
    summary: {
      add: changes.filter((c) => c.action === "add").length,
      remove: changes.filter((c) => c.action === "remove").length,
    },
  };
}

async function mcpApply(payload = {}, home = os.homedir()) {
  const bindings = Array.isArray(payload.bindings) ? payload.bindings : [];
  const agents = Object.keys(MCP_TARGETS);
  const perAgent = {};
  for (const a of agents) perAgent[a] = await readAgentMcpMap(a, home);

  const canonicalSpec = new Map();
  for (const a of agents) {
    for (const [name, spec] of Object.entries(perAgent[a].servers)) {
      if (!canonicalSpec.has(name)) canonicalSpec.set(name, spec);
    }
  }
  const wantedByAgent = new Map(agents.map((a) => [a, new Set()]));
  for (const b of bindings) {
    if (wantedByAgent.has(b?.agent) && canonicalSpec.has(b?.server)) {
      wantedByAgent.get(b.agent).add(b.server);
    }
  }

  const backupId = `mcp-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const backupBase = path.join(rootDir(home), "mcp-backups", backupId);
  await fs.mkdir(backupBase, { recursive: true });
  const backupRecords = [];
  let appliedChanges = 0;

  for (const a of agents) {
    const info = perAgent[a];
    const wanted = wantedByAgent.get(a);
    const toAdd = [];
    const toRemove = new Set();

    for (const name of wanted) {
      const targetName = a === "dsh" ? safeDshServerName(name) : name;
      if (!info.servers[name] && !info.servers[targetName]) {
        toAdd.push([name, canonicalSpec.get(name)]);
      }
    }
    for (const name of Object.keys(info.servers)) {
      if (canonicalSpec.has(name) && !wanted.has(name)) {
        toRemove.add(name);
      }
    }
    if (!toAdd.length && !toRemove.size) continue;
    appliedChanges += toAdd.length + toRemove.size;

    const ext = info.format === "toml" ? "toml" : info.format === "dsh-yaml" ? "yml" : "json";
    const bakName = `${a}.${ext}.bak`;
    if (info.exists && info.rawBytes) {
      await fs.writeFile(path.join(backupBase, bakName), info.rawBytes);
    }

    let nextBytes;
    if (info.format === "toml") {
      const baseRaw = info.exists && typeof info.raw === "string" ? info.raw : "";
      const parsed = info.parsed || parseCodexTomlMcp(baseRaw);
      nextBytes = patchCodexTomlMcp(baseRaw, parsed, toRemove, toAdd);
    } else if (info.format === "dsh-yaml") {
      const baseRaw =
        info.exists && typeof info.raw === "string"
          ? info.raw
          : "# Your patch layer for this dsh profile, applied after every bundle layer:\n[]\n";
      const parsed = info.parsed || parseDshCordisMcp(baseRaw);
      nextBytes = patchDshCordisMcp(parsed, toRemove, toAdd);
    } else {
      const prevDoc = info.doc && typeof info.doc === "object" && !Array.isArray(info.doc) ? { ...info.doc } : {};
      const prevServers =
        prevDoc.mcpServers && typeof prevDoc.mcpServers === "object" && !Array.isArray(prevDoc.mcpServers)
          ? { ...prevDoc.mcpServers }
          : {};
      for (const [name, spec] of toAdd) {
        const jsonSpec = { ...spec };
        if (a === "antigravity" && jsonSpec.url && !jsonSpec.serverUrl) {
          jsonSpec.serverUrl = jsonSpec.url;
          delete jsonSpec.url;
        } else if (a !== "antigravity" && jsonSpec.serverUrl && !jsonSpec.url) {
          jsonSpec.url = jsonSpec.serverUrl;
          delete jsonSpec.serverUrl;
        }
        prevServers[name] = jsonSpec;
      }
      for (const name of toRemove) delete prevServers[name];
      prevDoc.mcpServers = prevServers;
      nextBytes = Buffer.from(JSON.stringify(prevDoc, null, 2) + "\n", "utf8");
    }

    await fs.mkdir(path.dirname(info.filePath), { recursive: true });
    const tmp = `${info.filePath}.kivo-tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(tmp, nextBytes);
    await fs.rename(tmp, info.filePath);
    backupRecords.push({
      agent: a,
      filePath: info.filePath,
      existed: info.exists,
      backupFile: info.exists ? bakName : null,
      beforeSha256: info.exists && info.rawBytes ? crypto.createHash("sha256").update(info.rawBytes).digest("hex") : null,
      afterSha256: crypto.createHash("sha256").update(nextBytes).digest("hex"),
    });
  }

  if (!backupRecords.length) {
    await fs.rm(backupBase, { recursive: true, force: true }).catch(() => {});
    return { ok: true, changed: 0 };
  }
  const manifest = { backupId, createdAt: new Date().toISOString(), files: backupRecords };
  await fs.writeFile(path.join(backupBase, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  await fs.writeFile(path.join(rootDir(home), "mcp-backups", "last-backup.json"), JSON.stringify(manifest, null, 2), "utf8");
  return { ok: true, changed: appliedChanges, backupId };
}

async function mcpRollback(home = os.homedir()) {
  const lastFile = path.join(rootDir(home), "mcp-backups", "last-backup.json");
  const last = JSON.parse(await fs.readFile(lastFile, "utf8"));
  const backupBase = path.join(rootDir(home), "mcp-backups", last.backupId);
  for (const f of last.files || []) {
    if (!f.existed) {
      await fs.rm(f.filePath, { force: true });
    } else {
      const bakBytes = await fs.readFile(path.join(backupBase, f.backupFile));
      const tmp = `${f.filePath}.kivo-tmp-${process.pid}-${Date.now()}`;
      await fs.writeFile(tmp, bakBytes);
      await fs.rename(tmp, f.filePath);
    }
  }
  await fs.rm(lastFile, { force: true }).catch(() => {});
  return { ok: true, restored: (last.files || []).length };
}

async function resolveKivoStdioBridge(payload = {}) {
  const bridgeCommand =
    typeof payload.bridgeCommand === "string" && payload.bridgeCommand.trim()
      ? payload.bridgeCommand.trim()
      : process.execPath;
  if (typeof payload.bridgeScript === "string" && payload.bridgeScript.trim()) {
    return { bridgeCommand, bridgeScript: payload.bridgeScript.trim() };
  }
  if (process.resourcesPath) {
    const packagedBridge = path.join(process.resourcesPath, "runtime", "kivo-mcp-bridge.cjs");
    try {
      await fs.access(packagedBridge);
      return { bridgeCommand, bridgeScript: packagedBridge };
    } catch {
      /* fall back to local electron dir */
    }
  }
  return { bridgeCommand, bridgeScript: path.join(__dirname, "kivo-mcp-bridge.cjs") };
}

async function mcpKivoStatus(home = os.homedir()) {
  const targetAgents = ["codex", "claude-code", "antigravity", "cursor"];
  const installedAgents = {};
  const agentTransports = {};
  for (const a of targetAgents) {
    if (!MCP_TARGETS[a]) continue;
    const info = await readAgentMcpMap(a, home);
    const spec = info.servers["kivo-orchestrator"];
    const installed = Boolean(spec && (spec.url || spec.serverUrl || spec.command));
    installedAgents[a] = installed;
    if (installed) {
      agentTransports[a] = spec.command ? "stdio" : "http";
    }
  }
  let hasBackup = false;
  try {
    await fs.access(path.join(rootDir(home), "mcp-backups", "last-backup.json"));
    hasBackup = true;
  } catch {
    hasBackup = false;
  }
  return { installedAgents, agentTransports, hasBackup };
}

async function mcpKivoConfigure(payload = {}, home = os.homedir()) {
  const agentUrls = payload && typeof payload.agentUrls === "object" ? payload.agentUrls : {};
  const transport = payload && payload.transport === "stdio" ? "stdio" : "http";
  const targetAgents = ["codex", "claude-code", "antigravity", "cursor"].filter((a) =>
    Object.prototype.hasOwnProperty.call(agentUrls, a),
  );
  if (!targetAgents.length) return { ok: true, changed: 0, transport };

  const { bridgeCommand, bridgeScript } =
    transport === "stdio" ? await resolveKivoStdioBridge(payload) : { bridgeCommand: "", bridgeScript: "" };

  const backupId = `mcp-kivo-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const backupBase = path.join(rootDir(home), "mcp-backups", backupId);
  await fs.mkdir(backupBase, { recursive: true });
  const backupRecords = [];
  let changed = 0;

  for (const a of targetAgents) {
    if (!MCP_TARGETS[a]) continue;
    const info = await readAgentMcpMap(a, home);
    const rawUrl = typeof agentUrls[a] === "string" ? agentUrls[a].trim() : "";
    const wantInstall = Boolean(rawUrl);
    if (wantInstall && !/^http:\/\/127\.0\.0\.1:\d+\/mcp(?:\/[A-Za-z0-9_-]+)?$/i.test(rawUrl)) {
      throw new Error(`拒绝写入非本机回环 MCP 地址：${rawUrl}`);
    }
    const existing = info.servers["kivo-orchestrator"];
    const existingUrl = existing ? existing.url || existing.serverUrl || "" : "";
    if (wantInstall) {
      if (transport === "http" && !existing?.command && existingUrl === rawUrl) continue;
      if (
        transport === "stdio" &&
        existing?.command === bridgeCommand &&
        isDeepStrictEqual(existing?.args, [bridgeScript, rawUrl]) &&
        existing?.env?.ELECTRON_RUN_AS_NODE === "1"
      ) {
        continue;
      }
    }
    if (!wantInstall && !existing) continue;

    changed++;
    const ext = info.format === "toml" ? "toml" : "json";
    const bakName = `${a}.${ext}.bak`;
    if (info.exists && info.rawBytes) {
      await fs.writeFile(path.join(backupBase, bakName), info.rawBytes);
    }

    const stdioSpec =
      wantInstall && transport === "stdio"
        ? {
            command: bridgeCommand,
            args: [bridgeScript, rawUrl],
            env: { ELECTRON_RUN_AS_NODE: "1" },
          }
        : null;

    let nextBytes;
    if (info.format === "toml") {
      const baseRaw = info.exists && typeof info.raw === "string" ? info.raw : "";
      const parsed = info.parsed || parseCodexTomlMcp(baseRaw);
      const toRemove = existing ? new Set(["kivo-orchestrator"]) : new Set();
      const toAdd = wantInstall
        ? [["kivo-orchestrator", stdioSpec || { url: rawUrl }]]
        : [];
      nextBytes = patchCodexTomlMcp(baseRaw, parsed, toRemove, toAdd);
    } else {
      const prevDoc = info.doc && typeof info.doc === "object" && !Array.isArray(info.doc) ? { ...info.doc } : {};
      const prevServers =
        prevDoc.mcpServers && typeof prevDoc.mcpServers === "object" && !Array.isArray(prevDoc.mcpServers)
          ? { ...prevDoc.mcpServers }
          : {};
      if (wantInstall) {
        if (stdioSpec) {
          prevServers["kivo-orchestrator"] =
            a === "claude-code" ? { type: "stdio", ...stdioSpec } : stdioSpec;
        } else if (a === "antigravity") {
          prevServers["kivo-orchestrator"] = { serverUrl: rawUrl };
        } else if (a === "claude-code") {
          prevServers["kivo-orchestrator"] = { type: "http", url: rawUrl };
        } else {
          prevServers["kivo-orchestrator"] = { url: rawUrl };
        }
      } else {
        delete prevServers["kivo-orchestrator"];
      }
      prevDoc.mcpServers = prevServers;
      nextBytes = Buffer.from(JSON.stringify(prevDoc, null, 2) + "\n", "utf8");
    }

    await fs.mkdir(path.dirname(info.filePath), { recursive: true });
    const tmp = `${info.filePath}.kivo-tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(tmp, nextBytes);
    await fs.rename(tmp, info.filePath);
    backupRecords.push({
      agent: a,
      filePath: info.filePath,
      existed: info.exists,
      backupFile: info.exists ? bakName : null,
      beforeSha256: info.exists && info.rawBytes ? crypto.createHash("sha256").update(info.rawBytes).digest("hex") : null,
      afterSha256: crypto.createHash("sha256").update(nextBytes).digest("hex"),
    });
  }

  if (!backupRecords.length) {
    await fs.rm(backupBase, { recursive: true, force: true }).catch(() => {});
    return { ok: true, changed: 0, transport };
  }
  const manifest = { backupId, createdAt: new Date().toISOString(), files: backupRecords };
  await fs.writeFile(path.join(backupBase, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  await fs.writeFile(path.join(rootDir(home), "mcp-backups", "last-backup.json"), JSON.stringify(manifest, null, 2), "utf8");
  return { ok: true, changed, backupId, transport };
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
  diffSkillFiles,
  annotateConflictRecommendations,
  compareSemverLoose,
  mcpScan,
  mcpPreview,
  mcpApply,
  mcpRollback,
  mcpKivoStatus,
  mcpKivoConfigure,
};
