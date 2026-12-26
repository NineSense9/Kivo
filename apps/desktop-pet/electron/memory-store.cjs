const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const file = () => path.join(os.homedir(), '.kivo', 'memory.json');
const SECRET_PATTERNS = [
  /(?:api[_ -]?key|token|password|secret|private[_ -]?key)\s*[:=]\s*[^\s,;]+/gi,
  /\bsk-[a-z0-9_-]{12,}\b/gi,
  /\b(?:ghp|github_pat|gho|ghs|ghu|ghr)_[a-z0-9_]{12,}\b/gi,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
];
function sanitize(v) {
  let out = String(v ?? ''), changed = false;
  for (const re of SECRET_PATTERNS) out = out.replace(re, () => { changed = true; return ''; });
  out = out.replace(/\s{2,}/g, ' ').trim();
  return changed ? `${out}${out ? ' ' : ''}（已省略敏感内容）` : out;
}
function clean(e) {
  if (!e || typeof e !== 'object') return null;
  const id = String(e.id ?? '').trim().slice(0, 120);
  if (!id) return null;
  const version = Number.isSafeInteger(e.version) && e.version >= 0 ? e.version : 0;
  const updatedAt = Number.isFinite(e.updatedAt) ? e.updatedAt : 0;
  const category = String(e.category || '其他').trim().slice(0, 40) || '其他';
  if (e.deleted === true) {
    const deletedAt = Number.isFinite(e.deletedAt) ? e.deletedAt : updatedAt;
    return { id, category, text: '', enabled: false, version, updatedAt: Math.max(updatedAt, deletedAt), deleted: true, deletedAt };
  }
  const text = sanitize(e.text).slice(0, 500);
  if (!text || text === '（已省略敏感内容）') return null;
  return { id, category, text, enabled: e.enabled !== false, version, updatedAt };
}
function merge(a, b) {
  const map = new Map();
  for (const raw of [...(a || []), ...(b || [])]) {
    const e = clean(raw); if (!e) continue;
    const old = map.get(e.id);
    if (!old || e.version > old.version || (e.version === old.version && e.updatedAt > old.updatedAt)) map.set(e.id, e);
    else if (old.version === e.version && old.updatedAt === e.updatedAt) {
      if (old.deleted || e.deleted) {
        const deletedAt = Math.max(old.deletedAt || 0, e.deletedAt || 0, old.updatedAt);
        map.set(e.id, { ...old, text: '', enabled: false, deleted: true, deletedAt, updatedAt: Math.max(old.updatedAt, deletedAt) });
      } else {
        map.set(e.id, { ...old, enabled: old.enabled && e.enabled });
      }
    }
  }
  return [...map.values()].sort((x, y) => x.category.localeCompare(y.category) || x.id.localeCompare(y.id));
}
function documentOf(raw) {
  const doc = raw && typeof raw === 'object' ? raw : {};
  return { version: Number.isSafeInteger(doc.version) && doc.version >= 0 ? doc.version : 0, updatedAt: Number.isFinite(doc.updatedAt) ? doc.updatedAt : 0, anchor: sanitize(doc.anchor || '').slice(0, 2000), entries: merge(doc.entries, []) };
}
async function get() { try { return documentOf(JSON.parse(await fs.readFile(file(), 'utf8'))); } catch { return documentOf(undefined); } }
async function save(doc) {
  const before = await get();
  const entries = merge(doc?.entries, []);
  const anchor = sanitize(doc?.anchor || '').slice(0, 2000);
  const changed = JSON.stringify({ anchor: before.anchor, entries: before.entries }) !== JSON.stringify({ anchor, entries });
  const out = { version: Math.max(before.version, Number.isSafeInteger(doc?.version) ? doc.version : 0) + (changed ? 1 : 0), updatedAt: changed ? Date.now() : before.updatedAt, entries, anchor };
  await fs.mkdir(path.dirname(file()), { recursive: true });
  await fs.writeFile(file(), JSON.stringify(out, null, 2), 'utf8');
  return out;
}
async function sync(remote) {
  const local = await get();
  const r = documentOf(remote);
  const entries = merge(local.entries, r.entries);
  return save({ version: Math.max(local.version, r.version), anchor: r.updatedAt >= local.updatedAt ? r.anchor : local.anchor, entries });
}
const crypto = require('node:crypto');

const GLOBAL_RULE_TARGETS = {
  codex: {
    agent: 'codex',
    label: 'Codex',
    relDisplay: '~/.codex/AGENTS.md',
    resolve: (home) => path.join(home, '.codex', 'AGENTS.md'),
  },
  'claude-code': {
    agent: 'claude-code',
    label: 'Claude Code',
    relDisplay: '~/.claude/CLAUDE.md',
    resolve: (home) => path.join(home, '.claude', 'CLAUDE.md'),
  },
  antigravity: {
    agent: 'antigravity',
    label: 'Antigravity / Gemini',
    relDisplay: '~/.gemini/GEMINI.md',
    resolve: (home) => path.join(home, '.gemini', 'GEMINI.md'),
  },
};

function safePromptId(rawId) {
  const cleaned = String(rawId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
  if (!cleaned) throw Error('提示词 ID 无效');
  return cleaned;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function markerStart(safeId) {
  return `<!-- KIVO:PROMPT:${safeId}:START -->`;
}

function markerEnd(safeId) {
  return `<!-- KIVO:PROMPT:${safeId}:END -->`;
}

function blockRegex(safeId) {
  return new RegExp(
    `${escapeRegExp(markerStart(safeId))}[\\s\\S]*?${escapeRegExp(markerEnd(safeId))}`,
    'g',
  );
}

function renderRuleBlock(safeId, title, body) {
  const cleanTitle = String(title || '未命名规范').replace(/\r?\n/g, ' ').trim().slice(0, 80);
  const cleanBody = sanitize(String(body || '').replace(/\r\n/g, '\n')).trim();
  // Preserve multi-line body formatting while redacting raw secrets
  let formattedBody = String(body || '').replace(/\r\n/g, '\n').trim();
  for (const re of SECRET_PATTERNS) {
    formattedBody = formattedBody.replace(re, '[REDACTED]');
  }
  if (!formattedBody || !cleanBody) throw Error('提示词内容为空');
  return `${markerStart(safeId)}\n## [Kivo 全局规范] ${cleanTitle}\n\n${formattedBody}\n${markerEnd(safeId)}`;
}

function upsertRuleContent(beforeText, safeId, block) {
  const normalized = String(beforeText || '').replace(/\r\n/g, '\n');
  const re = blockRegex(safeId);
  if (re.test(normalized)) {
    return normalized.replace(blockRegex(safeId), block).replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
  }
  const base = normalized.trimEnd();
  return (base ? `${base}\n\n${block}\n` : `${block}\n`);
}

function removeRuleContent(beforeText, safeId) {
  const normalized = String(beforeText || '').replace(/\r\n/g, '\n');
  if (!blockRegex(safeId).test(normalized)) return normalized;
  const next = normalized.replace(blockRegex(safeId), '').replace(/\n{3,}/g, '\n\n').trim();
  return next ? `${next}\n` : '';
}

function summarizeDiff(beforeText, afterText) {
  const b = String(beforeText || '').replace(/\r\n/g, '\n');
  const a = String(afterText || '').replace(/\r\n/g, '\n');
  if (b === a) return { changed: false, added: 0, removed: 0, preview: '（无内容变化）' };
  const bLines = b ? b.split('\n') : [];
  const aLines = a ? a.split('\n') : [];
  const bSet = new Set(bLines);
  const aSet = new Set(aLines);
  const removed = bLines.filter((l) => l && !aSet.has(l));
  const added = aLines.filter((l) => l && !bSet.has(l));
  const previewLines = [
    ...removed.slice(0, 12).map((l) => `- ${l}`),
    ...(removed.length > 12 ? [`- … 另有 ${removed.length - 12} 行移除`] : []),
    ...added.slice(0, 18).map((l) => `+ ${l}`),
    ...(added.length > 18 ? [`+ … 另有 ${added.length - 18} 行新增`] : []),
  ];
  return {
    changed: true,
    added: added.length,
    removed: removed.length,
    preview: previewLines.join('\n') || '（空白行格式更新）',
  };
}

function globalRulesBackupRoot(home = os.homedir()) {
  return path.join(home, '.kivo', 'global-rules-backups');
}

async function readOptionalUtf8(filePath) {
  try {
    const st = await fs.lstat(filePath);
    if (st.isSymbolicLink()) throw Error(`拒绝操作符号链接文件：${filePath}`);
    const raw = await fs.readFile(filePath);
    return { existed: true, text: raw.toString('utf8'), bytes: raw };
  } catch (err) {
    if (err && err.code === 'ENOENT') return { existed: false, text: '', bytes: Buffer.alloc(0) };
    throw err;
  }
}

async function globalRulesStatus(payload = {}, home = os.homedir()) {
  const hasId = Boolean(payload && payload.promptId);
  const safeId = hasId ? safePromptId(payload.promptId) : null;
  const expectedBlock =
    safeId && payload.title && payload.body
      ? renderRuleBlock(safeId, payload.title, payload.body)
      : null;
  const targets = [];
  for (const spec of Object.values(GLOBAL_RULE_TARGETS)) {
    const filePath = spec.resolve(home);
    const cur = await readOptionalUtf8(filePath);
    const match = safeId ? cur.text.replace(/\r\n/g, '\n').match(blockRegex(safeId)) : null;
    const installed = Boolean(match && match.length > 0);
    const upToDate = Boolean(installed && expectedBlock && match[0] === expectedBlock);
    targets.push({
      agent: spec.agent,
      label: spec.label,
      relDisplay: spec.relDisplay,
      filePath,
      fileExists: cur.existed,
      installed,
      upToDate,
    });
  }
  let lastBackup = null;
  try {
    lastBackup = JSON.parse(
      await fs.readFile(path.join(globalRulesBackupRoot(home), 'last-backup.json'), 'utf8'),
    );
  } catch {
    /* none */
  }
  return { targets, lastBackup };
}

async function globalRulesPreview(payload = {}, home = os.homedir()) {
  const safeId = safePromptId(payload.promptId);
  const mode = payload.mode === 'remove' ? 'remove' : 'apply';
  const selectedAgents = Array.isArray(payload.agents)
    ? payload.agents.filter((a) => Object.hasOwn(GLOBAL_RULE_TARGETS, a))
    : Object.keys(GLOBAL_RULE_TARGETS);
  if (!selectedAgents.length) throw Error('请至少选择一个目标 Agent');
  const block = mode === 'apply' ? renderRuleBlock(safeId, payload.title, payload.body) : '';
  const items = [];
  for (const agent of selectedAgents) {
    const spec = GLOBAL_RULE_TARGETS[agent];
    const filePath = spec.resolve(home);
    const cur = await readOptionalUtf8(filePath);
    const after = mode === 'apply' ? upsertRuleContent(cur.text, safeId, block) : removeRuleContent(cur.text, safeId);
    const diff = summarizeDiff(cur.text, after);
    items.push({
      agent,
      label: spec.label,
      relDisplay: spec.relDisplay,
      filePath,
      existed: cur.existed,
      action: !diff.changed ? 'unchanged' : !cur.existed ? 'create' : mode === 'remove' && !after ? 'clear' : 'update',
      ...diff,
    });
  }
  return { promptId: safeId, mode, items };
}

async function writeAtomicFile(filePath, contentBytes) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.kivo-tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tmp, contentBytes);
  await fs.rename(tmp, filePath);
}

async function mutateGlobalRules(payload = {}, mode = 'apply', home = os.homedir()) {
  const safeId = safePromptId(payload.promptId);
  const selectedAgents = Array.isArray(payload.agents)
    ? payload.agents.filter((a) => Object.hasOwn(GLOBAL_RULE_TARGETS, a))
    : [];
  if (!selectedAgents.length) throw Error('请至少选择一个目标 Agent');
  const block = mode === 'apply' ? renderRuleBlock(safeId, payload.title, payload.body) : '';

  const backupId = `gr-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const backupDir = path.join(globalRulesBackupRoot(home), backupId);
  await fs.mkdir(backupDir, { recursive: true });

  const backupFiles = [];
  const plannedWrites = [];
  for (const agent of selectedAgents) {
    const spec = GLOBAL_RULE_TARGETS[agent];
    const filePath = spec.resolve(home);
    const cur = await readOptionalUtf8(filePath);
    const afterText =
      mode === 'apply' ? upsertRuleContent(cur.text, safeId, block) : removeRuleContent(cur.text, safeId);
    if (cur.text.replace(/\r\n/g, '\n') === afterText) continue;
    const bakName = `${agent}.bak`;
    if (cur.existed) {
      await fs.writeFile(path.join(backupDir, bakName), cur.bytes);
    }
    const afterBytes = Buffer.from(afterText, 'utf8');
    backupFiles.push({
      agent,
      label: spec.label,
      filePath,
      existed: cur.existed,
      beforeSha256: crypto.createHash('sha256').update(cur.bytes).digest('hex'),
      afterSha256: crypto.createHash('sha256').update(afterBytes).digest('hex'),
      backupFile: cur.existed ? bakName : null,
    });
    plannedWrites.push({ filePath, afterBytes });
  }

  if (!plannedWrites.length) {
    await fs.rm(backupDir, { recursive: true, force: true }).catch(() => {});
    return { ok: true, changed: 0, backupId: null, status: await globalRulesStatus(payload, home) };
  }

  const manifest = {
    backupId,
    createdAt: new Date().toISOString(),
    mode,
    promptId: safeId,
    title: String(payload.title || '').slice(0, 80),
    files: backupFiles,
  };
  await writeAtomicFile(path.join(backupDir, 'manifest.json'), Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'));
  for (const w of plannedWrites) {
    await writeAtomicFile(w.filePath, w.afterBytes);
  }
  await writeAtomicFile(
    path.join(globalRulesBackupRoot(home), 'last-backup.json'),
    Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'),
  );
  return {
    ok: true,
    changed: plannedWrites.length,
    backupId,
    manifest,
    status: await globalRulesStatus(payload, home),
  };
}

async function globalRulesRollback(payload = {}, home = os.homedir()) {
  const root = globalRulesBackupRoot(home);
  let backupId = payload?.backupId ? String(payload.backupId).replace(/[^a-zA-Z0-9_-]/g, '') : '';
  if (!backupId) {
    const last = JSON.parse(await fs.readFile(path.join(root, 'last-backup.json'), 'utf8'));
    backupId = last.backupId;
  }
  const backupDir = path.join(root, backupId);
  const manifest = JSON.parse(await fs.readFile(path.join(backupDir, 'manifest.json'), 'utf8'));
  for (const item of manifest.files || []) {
    const spec = GLOBAL_RULE_TARGETS[item.agent];
    if (!spec) continue;
    const filePath = spec.resolve(home);
    const cur = await readOptionalUtf8(filePath);
    const curSha = crypto.createHash('sha256').update(cur.bytes).digest('hex');
    if (cur.existed && item.afterSha256 && curSha !== item.afterSha256) {
      throw Error(`${spec.label} 全局规则文件在写入后已被外部修改，为保护你的手写内容已拒绝覆盖回滚`);
    }
    if (!item.existed) {
      await fs.rm(filePath, { force: true });
    } else {
      const rawBak = await fs.readFile(path.join(backupDir, item.backupFile));
      const bakSha = crypto.createHash('sha256').update(rawBak).digest('hex');
      if (bakSha !== item.beforeSha256) throw Error('备份文件校验失败，已中止回滚');
      await writeAtomicFile(filePath, rawBak);
    }
  }
  await fs.rm(path.join(root, 'last-backup.json'), { force: true }).catch(() => {});
  return { ok: true, restored: (manifest.files || []).length, backupId };
}

module.exports = {
  get,
  save,
  sync,
  sanitize,
  merge,
  documentOf,
  GLOBAL_RULE_TARGETS,
  globalRulesStatus,
  globalRulesPreview,
  globalRulesApply: (payload, home) => mutateGlobalRules(payload, 'apply', home),
  globalRulesRemove: (payload, home) => mutateGlobalRules(payload, 'remove', home),
  globalRulesRollback,
};
