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
module.exports = { get, save, sync, sanitize, merge, documentOf };
