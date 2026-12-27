// Local-only, text-only history. No shell, model or network access.
const { DatabaseSync } = require("node:sqlite");
const { execFileSync } = require("node:child_process");
const { createReadStream, existsSync, readFileSync, statSync, promises: fs } = require("node:fs");
const { createZstdDecompress, zstdDecompressSync } = require("node:zlib");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { createInterface } = require("node:readline");
const { Readable } = require("node:stream");

const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const SUPPORTED_AGENTS = ["", "claude-code", "codex", "antigravity", "dsh", "workbuddy"];
const BATCH_SIZE = 50;
const MAX_HANDOFF_BYTES = 6000;

const iso = (s) => {
  if (typeof s === "number" && Number.isFinite(s)) {
    const ms = s > 1e12 ? s : s * 1000;
    return new Date(ms).toISOString();
  }
  return typeof s === "string" && Number.isFinite(Date.parse(s)) ? new Date(s).toISOString() : "";
};
const plain = (x) => (typeof x === "string" ? x : "");
const toText = (content) =>
  Array.isArray(content)
    ? content
        .filter((x) => ["text", "input_text", "output_text", undefined].includes(x?.type))
        .map((x) => plain(x?.text))
        .join("\n")
    : plain(content);
const maxFile = 512 * 1024 * 1024;

function decodeZstdFrames(buf) {
  if (typeof zstdDecompressSync !== "function") return "";
  const starts = [];
  let i = buf.indexOf(ZSTD_MAGIC);
  while (i !== -1) {
    starts.push(i);
    i = buf.indexOf(ZSTD_MAGIC, i + 4);
  }
  if (!starts.length) {
    return zstdDecompressSync(buf).toString("utf8");
  }
  const chunks = [];
  let totalBytes = 0;
  let k = 0;
  while (k < starts.length) {
    let decoded = false;
    let end = k + 1;
    while (end <= starts.length && end - k <= 6) {
      const seg = buf.subarray(starts[k], end < starts.length ? starts[end] : buf.length);
      try {
        const out = zstdDecompressSync(seg);
        totalBytes += out.length;
        if (totalBytes > maxFile) throw Error("oversize");
        chunks.push(out.toString("utf8"));
        decoded = true;
        break;
      } catch (err) {
        if (err && err.message === "oversize") throw err;
        end++;
      }
    }
    k = decoded ? end : k + 1;
  }
  return chunks.join("");
}

function cleanAgyUserContent(raw) {
  if (typeof raw !== "string" || !raw.trim()) return "";
  // Skip background system-only wakeup messages without a user request
  if (/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/i.test(raw) && !/<USER_REQUEST>/i.test(raw)) {
    const rest = raw.replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, "").trim();
    if (!rest) return "";
  }
  const ur = raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  const base = ur && ur[1] ? ur[1] : raw;
  return base
    .replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/gi, "")
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, "")
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, "")
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, "")
    .trim();
}

function isProbeSyntheticPrompt(body) {
  if (!body) return false;
  return (
    body.includes("分布式租约机初始状态：epoch=1, leader='N1'") ||
    body.includes("poisonedCacheCleanup") ||
    body.includes("kivo-probe-")
  );
}

function redactSecrets(raw) {
  if (!raw) return "";
  return String(raw)
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]")
    .replace(/(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, "$1[REDACTED]@")
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, "sk-[REDACTED]")
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, "AIza[REDACTED]")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "gh_[REDACTED]")
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, "AKIA[REDACTED]")
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{12,}\b/g, "xox-[REDACTED]")
    .replace(/\bBearer\s+[A-Za-z0-9._\-+/=]{12,}\b/gi, "Bearer [REDACTED]")
    .replace(
      /\b(api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|client[_-]?secret|shared[_-]?secret|cloud[_-]?token|secret|password|passwd)\s*([:=])\s*(["']?)[^\s"',;`]{6,}\3/gi,
      "$1$2$3[REDACTED]$3",
    );
}

function truncateUtf8(input, limitBytes) {
  if (Buffer.byteLength(input, "utf8") <= limitBytes) return input;
  const suffix = "\n…(已截断至 6KB 交接上限)";
  const maxBody = Math.max(32, limitBytes - Buffer.byteLength(suffix, "utf8"));
  let out = "";
  let used = 0;
  for (const ch of input) {
    const b = Buffer.byteLength(ch, "utf8");
    if (used + b > maxBody) break;
    out += ch;
    used += b;
  }
  return out.trimEnd() + suffix;
}

async function openLineReader(file) {
  if (/\.zstd?$/i.test(file)) {
    const buf = await fs.readFile(file);
    if (buf.length > 64 * 1024 * 1024) {
      const input = createReadStream(file);
      const stream = input.pipe(createZstdDecompress());
      input.on("error", (e) => stream.destroy(e));
      return {
        lines: createInterface({ input: stream, crlfDelay: Infinity }),
        cleanup: () => {
          stream.destroy();
          input.destroy();
        },
      };
    }
    const decoded = decodeZstdFrames(buf);
    const stream = Readable.from([decoded]);
    return {
      lines: createInterface({ input: stream, crlfDelay: Infinity }),
      cleanup: () => stream.destroy(),
    };
  }
  const input = createReadStream(file);
  return {
    lines: createInterface({ input, crlfDelay: Infinity }),
    cleanup: () => input.destroy(),
  };
}

async function parse(file, agent, stats, stop) {
  const { lines, cleanup } = await openLineReader(file);
  let dir = "",
    id = "",
    date = "",
    explicitTitle = "",
    bytes = 0;
  const turns = [];
  let model = "",
    totals = null,
    mixed = false;
  let sumIn = 0,
    sumCache = 0,
    sumOut = 0,
    hasSum = false;
  const wbSeenMsg = new Set();
  const last = new Map();

  if (agent === "antigravity") {
    // file is <brain>/<uuid>/.system_generated/logs/transcript.jsonl
    const uuidCandidate = path.basename(path.resolve(file, "..", "..", ".."));
    if (UUID_RE.test(uuidCandidate)) id = uuidCandidate;
  }

  try {
    for await (const line of lines) {
      if (stop()) throw Error("取消");
      bytes += Buffer.byteLength(line) + 1;
      if (bytes > maxFile) throw Error("oversize");
      if (!line.trim()) continue;
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        stats.invalid++;
        continue;
      }
      if (!row || typeof row !== "object") continue;
      let role,
        body,
        source = row.type;
      let time = iso(row.timestamp ?? row.created_at ?? row.time);

      if (agent === "codex") {
        const p = row.payload || {};
        if (source === "session_meta") {
          id = plain(p.id);
          dir = plain(p.cwd);
          continue;
        }
        if (source === "event_msg" && p.type === "token_count") {
          const u = p.info?.total_token_usage;
          if (u) totals = [u.input_tokens, u.cached_input_tokens, u.output_tokens];
        }
        if (source === "turn_context") {
          if (p.model && model && model !== p.model) mixed = true;
          model = plain(p.model) || model;
          dir = plain(p.cwd) || dir;
          continue;
        }
        if (source === "event_msg" && ["user_message", "agent_message"].includes(p.type)) {
          role = p.type === "user_message" ? "user" : "assistant";
          body = plain(p.message);
        } else if (
          source === "response_item" &&
          p.type === "message" &&
          ["user", "assistant"].includes(p.role)
        ) {
          role = p.role;
          body = toText(p.content);
        } else continue;
      } else if (agent === "claude-code") {
        if (row.isSidechain || row.isMeta || !["user", "assistant"].includes(row.type)) continue;
        dir = plain(row.cwd) || dir;
        id = plain(row.sessionId) || id;
        role = row.type;
        body = toText(row.message?.content);
      } else if (agent === "antigravity") {
        if (row.type === "USER_INPUT") {
          role = "user";
          body = cleanAgyUserContent(row.content);
          if (turns.length === 0 && isProbeSyntheticPrompt(body)) {
            return { tokens: null, turns: [], dir: "", id, date: "", title: "" };
          }
        } else if (row.type === "PLANNER_RESPONSE") {
          if (row.model) {
            if (model && model !== row.model) mixed = true;
            model = plain(row.model) || model;
          }
          const inTok = Number.isSafeInteger(row.input_tokens) && row.input_tokens >= 0 ? row.input_tokens : 0;
          const cacheTok = Number.isSafeInteger(row.cache_read_tokens) && row.cache_read_tokens >= 0 ? row.cache_read_tokens : 0;
          const outTok = Number.isSafeInteger(row.output_tokens) && row.output_tokens >= 0 ? row.output_tokens : 0;
          if (inTok || cacheTok || outTok) {
            sumIn += Math.max(inTok, cacheTok);
            sumCache += Math.min(inTok || cacheTok, cacheTok);
            sumOut += outTok;
            hasSum = true;
          }
          if (!dir && Array.isArray(row.tool_calls)) {
            for (const tc of row.tool_calls) {
              const p = plain(tc?.args?.Path || tc?.args?.AbsolutePath || tc?.args?.path);
              if (p && (/^[A-Za-z]:[\\/]/.test(p) || p.startsWith("/")) && !/\.gemini[\\/]antigravity/i.test(p)) {
                const segs = p.split(/[\\/]/).filter(Boolean);
                if (segs.length >= 2) {
                  dir = /^[A-Za-z]:$/.test(segs[0]) ? segs.slice(0, 3).join("\\") : "/" + segs.slice(0, 3).join("/");
                  break;
                }
              }
            }
          }
          if (typeof row.content === "string" && row.content.trim()) {
            role = "assistant";
            body = row.content;
          } else {
            continue;
          }
        } else {
          continue;
        }
      } else if (agent === "dsh") {
        if (row.type === "session") {
          id = plain(row.id) || id;
          dir = plain(row.cwd) || dir;
          if (!date && row.createdAt) date = iso(row.createdAt);
          continue;
        }
        if (row.type === "session/title" && typeof row.data?.title === "string") {
          explicitTitle = row.data.title.trim() || explicitTitle;
          continue;
        }
        if (row.type === "request/context" && typeof row.data?.model === "string") {
          if (model && model !== row.data.model) mixed = true;
          model = row.data.model || model;
          continue;
        }
        if (row.type === "user/message") {
          role = "user";
          body = toText(row.data?.content);
        } else if (row.type === "assistant/message") {
          const u = row.data?.usage;
          if (u && typeof u === "object") {
            const inT = Number(u.inputTokens ?? u.input_tokens ?? u.prompt_tokens ?? 0) || 0;
            const cT = Number(u.cacheReadTokens ?? u.cachedInputTokens ?? u.cache_read_input_tokens ?? 0) || 0;
            const oT = Number(u.outputTokens ?? u.output_tokens ?? u.completion_tokens ?? 0) || 0;
            if (inT >= 0 && cT >= 0 && oT >= 0 && (inT || oT)) {
              sumIn += Math.max(inT, cT);
              sumCache += Math.min(inT || cT, cT);
              sumOut += oT;
              hasSum = true;
            }
          }
          role = "assistant";
          body = toText(row.data?.message?.content ?? row.data?.content ?? row.data?.text);
        } else {
          continue;
        }
      } else if (agent === "workbuddy") {
        if (typeof row.cwd === "string" && row.cwd.trim()) dir = dir || row.cwd.trim();
        if (typeof row.sessionId === "string" && row.sessionId.trim()) id = id || row.sessionId.trim();
        if (row.type === "ai-title" && typeof row.aiTitle === "string" && row.aiTitle.trim()) {
          explicitTitle = row.aiTitle.trim();
        }
        const pd = row.providerData;
        if (pd?.requestModelName || pd?.model) {
          const m = plain(pd.requestModelName || pd.model);
          if (m && model && model !== m) mixed = true;
          model = m || model;
        }
        if (pd?.rawUsage) {
          const uKey = plain(pd.messageId) || `line-${bytes}`;
          if (!wbSeenMsg.has(uKey)) {
            wbSeenMsg.add(uKey);
            const u = pd.rawUsage;
            const inT = Number(u.prompt_tokens ?? 0) || 0;
            const cT = Number(u.prompt_cache_hit_tokens ?? u.cache_read_input_tokens ?? u.prompt_tokens_details?.cached_tokens ?? 0) || 0;
            const oT = Number(u.completion_tokens ?? 0) || 0;
            if (inT >= 0 && cT >= 0 && oT >= 0 && (inT || oT)) {
              sumIn += Math.max(inT, cT);
              sumCache += Math.min(inT || cT, cT);
              sumOut += oT;
              hasSum = true;
            }
          }
        }
        if (row.type === "message" && ["user", "assistant"].includes(row.role)) {
          role = row.role;
          body = toText(row.content);
          if (role === "user") {
            body = body.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "").trim();
          }
        } else {
          continue;
        }
      } else {
        continue;
      }

      if (
        !body ||
        !body.trim() ||
        (role === "user" &&
          /^\s*<(?:environment_context|permissions instructions|collaboration_mode|local-command-)/.test(
            body,
          ))
      )
        continue;
      // Codex may record the same visible message in event_msg and response_item.
      const prev = last.get(role);
      if (
        agent === "codex" &&
        prev &&
        prev.body === body &&
        prev.source !== source &&
        prev.index === turns.length - 1
      ) {
        last.delete(role);
        continue;
      }
      if (time > date) date = time;
      last.set(role, { body, source, index: turns.length });
      turns.push({ body, role, time });
    }
  } finally {
    lines.close();
    cleanup();
  }

  if (!totals && hasSum) {
    totals = [sumIn, sumCache, sumOut];
  }
  const fallbackTitle =
    (turns.find((x) => x.role === "user") || turns[0])?.body.trim().replace(/\s+/g, " ").slice(0, 112) || "";
  const title = (explicitTitle || fallbackTitle).slice(0, 112);
  const tokens =
    totals && totals.every((x) => Number.isSafeInteger(x) && x >= 0) && totals[0] >= totals[1]
      ? [totals[0] - totals[1], totals[1], totals[2], mixed ? "" : model]
      : null;
  const fallbackId = path.basename(file).replace(/\.jsonl(?:\.zstd?)?$/i, "");
  return { tokens, turns, dir, id: id || fallbackId, date, title };
}

async function* files(dir, agent, stats, stop, depth = 0) {
  if (agent === "antigravity") {
    // Strictly <brain>/<uuid>/.system_generated/logs/transcript.jsonl
    let entries;
    try {
      const st = await fs.lstat(dir);
      if (!st.isDirectory() || st.isSymbolicLink()) return;
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (e) {
      if (e.code !== "ENOENT") stats.unreadable++;
      return;
    }
    for (const item of entries) {
      if (stop()) throw Error("取消");
      if (!item.isDirectory() || item.isSymbolicLink() || !UUID_RE.test(item.name)) continue;
      const transcript = path.join(dir, item.name, ".system_generated", "logs", "transcript.jsonl");
      try {
        const st = await fs.lstat(transcript);
        if (st.isFile() && !st.isSymbolicLink()) yield transcript;
      } catch (e) {
        if (e.code !== "ENOENT") stats.unreadable++;
      }
    }
    return;
  }

  const maxDepth = agent === "codex" ? 5 : agent === "dsh" ? 3 : agent === "workbuddy" ? 2 : 1;
  if (depth > maxDepth) return;
  let entries;
  try {
    const st = await fs.lstat(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) return;
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (e) {
    if (e.code !== "ENOENT") stats.unreadable++;
    return;
  }
  const pattern =
    agent === "codex"
      ? /^rollout-.+\.jsonl(?:\.zstd?)?$/i
      : agent === "dsh"
        ? /\.jsonl(?:\.zstd?)?$/i
        : /\.jsonl$/i;
  for (const item of entries) {
    if (stop()) throw Error("取消");
    const file = path.join(dir, item.name);
    if (item.isDirectory()) yield* files(file, agent, stats, stop, depth + 1);
    if (item.isFile() && pattern.test(item.name)) yield file;
  }
}

function inspectGitSync(workspacePath) {
  if (!workspacePath || !existsSync(workspacePath)) return null;
  try {
    if (!statSync(workspacePath).isDirectory()) return null;
  } catch {
    return null;
  }
  const git = (args) => {
    try {
      return execFileSync("git", args, {
        cwd: workspacePath,
        timeout: 1500,
        windowsHide: true,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {
      return "";
    }
  };
  if (git(["rev-parse", "--is-inside-work-tree"]) !== "true") {
    return { isGitRepo: false, dirtyFiles: [], dirtyCount: 0 };
  }
  const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]);
  const commit = git(["rev-parse", "--short", "HEAD"]);
  const remoteRaw = git(["config", "--get", "remote.origin.url"]);
  const porcelain = git(["status", "--porcelain"]);
  const lines = porcelain
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return {
    isGitRepo: true,
    remoteUrl: remoteRaw ? redactSecrets(remoteRaw) : undefined,
    branch: branch || undefined,
    commit: commit || undefined,
    dirtyFiles: lines
      .slice(0, 12)
      .map((l) => l.replace(/^[MADRCU?!]{1,2}\s+/, "").trim())
      .filter(Boolean),
    dirtyCount: lines.length,
  };
}

const safeId = (id) => {
  if (typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id)) throw Error("会话编号无效");
  return id;
};
const offset = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : 0);

class Library {
  constructor(opts) {
    this.opts = opts;
    this.db = new DatabaseSync(opts.db);
    this.prices = {};
    this.db.function("estimate", (agent, model, i, c, o) => {
      const rate = model && this.prices?.[JSON.stringify([agent, model])];
      return Array.isArray(rate) && rate.length === 3 && rate.every((x) => Number.isFinite(x) && x >= 0 && x <= 1e6)
        ? (i * rate[0] + c * rate[1] + o * rate[2]) / 1e6
        : null;
    });
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS totals(id TEXT PRIMARY KEY,i INTEGER,c INTEGER,o INTEGER,model TEXT);" +
        "PRAGMA secure_delete=ON; PRAGMA temp_store=MEMORY; PRAGMA busy_timeout=1000;" +
        "CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,agent TEXT,stamp TEXT,sid TEXT,title TEXT,dir TEXT,updated TEXT,count INTEGER,star INTEGER DEFAULT 0);" +
        "CREATE TABLE IF NOT EXISTS turns(id TEXT,pos INTEGER,role TEXT,body TEXT,time TEXT,PRIMARY KEY(id,pos));" +
        "CREATE VIRTUAL TABLE IF NOT EXISTS text_index USING fts5(body,content='turns',content_rowid='rowid',tokenize='trigram');" +
        "CREATE TABLE IF NOT EXISTS flags(last TEXT);",
    );
  }
  close() {
    this.db.close();
  }
  info() {
    return this.db
      .prepare(
        "SELECT COUNT(*) total,coalesce(sum(count),0) messages,coalesce(sum(star),0) pinned,(SELECT last FROM flags LIMIT 1) last FROM sessions",
      )
      .get();
  }
  remove(id) {
    this.db
      .prepare(
        "INSERT INTO text_index(text_index,rowid,body) SELECT 'delete',rowid,body FROM turns WHERE id=?",
      )
      .run(id);
    this.db.prepare("DELETE FROM turns WHERE id=?").run(id);
    this.db.prepare("DELETE FROM totals WHERE id=?").run(id);
    this.db.prepare("DELETE FROM sessions WHERE id=?").run(id);
  }
  clear() {
    this.db.exec(
      "BEGIN; DELETE FROM totals; DELETE FROM turns;DELETE FROM sessions;DELETE FROM flags;INSERT INTO text_index(text_index) VALUES('delete-all');COMMIT; VACUUM;",
    );
    return this.info();
  }
  scanRoots() {
    const list = [];
    if (this.opts.codex) {
      list.push([path.join(this.opts.codex, "sessions"), "codex"]);
      list.push([path.join(this.opts.codex, "archived_sessions"), "codex"]);
    }
    if (this.opts.claude) {
      list.push([path.join(this.opts.claude, "projects"), "claude-code"]);
    }
    if (this.opts.antigravity) {
      list.push([path.join(this.opts.antigravity, "brain"), "antigravity"]);
    }
    if (this.opts.workbuddy) {
      list.push([path.join(this.opts.workbuddy, "projects"), "workbuddy"]);
    }
    if (this.opts.dsh) {
      const dshList = Array.isArray(this.opts.dsh) ? this.opts.dsh : [this.opts.dsh];
      const seenReal = new Set();
      for (const d of dshList) {
        if (!d) continue;
        let key = path.resolve(d).toLowerCase();
        try {
          if (existsSync(d)) key = require("node:fs").realpathSync(d).toLowerCase();
        } catch {
          /* ignore */
        }
        if (seenReal.has(key)) continue;
        seenReal.add(key);
        list.push([d, "dsh"]);
      }
    }
    return list;
  }
  async scan(stop = () => false, progress = () => {}) {
    const db = this.db,
      stats = { visited: 0, indexed: 0, unchanged: 0, removed: 0, unreadable: 0, invalid: 0, empty: 0 };
    const old = new Map(
      db
        .prepare("SELECT id,stamp,star FROM sessions")
        .all()
        .map((s) => [s.id, s]),
    );
    const row = db.prepare("INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?)");
    const turn = db.prepare("INSERT INTO turns VALUES(?,?,?,?,?)");
    const fts = db.prepare("INSERT INTO text_index(rowid,body) VALUES(?,?)");
    const upsertTotals = db.prepare("INSERT OR REPLACE INTO totals VALUES(?,?,?,?,?)");
    const upsertFlag = db.prepare("INSERT OR REPLACE INTO flags(rowid,last) VALUES(1,?)");

    let inTx = false;
    let pendingWrites = 0;
    const beginBatch = () => {
      if (!inTx) {
        db.exec("BEGIN IMMEDIATE");
        inTx = true;
        pendingWrites = 0;
      }
    };
    const commitBatch = () => {
      if (inTx) {
        upsertFlag.run(new Date().toISOString());
        db.exec("COMMIT");
        inTx = false;
        pendingWrites = 0;
      }
    };
    const rollbackBatch = () => {
      if (inTx) {
        try {
          db.exec("ROLLBACK");
        } catch {
          /* ignore */
        }
        inTx = false;
        pendingWrites = 0;
      }
    };

    beginBatch();
    try {
      for (const [root, agent] of this.scanRoots()) {
        for await (const file of files(root, agent, stats, stop)) {
          stats.visited++;
          if (stats.visited % 10 === 1) progress({ ...stats });
          const id = createHash("sha256").update(file).digest("hex");
          const prev = old.get(id);
          old.delete(id);
          let parsed, stamp, mtime;
          try {
            const st = await fs.lstat(file);
            if (!st.isFile() || st.isSymbolicLink() || st.size > maxFile) throw Error("skip");
            stamp = ["v3", st.size, st.mtimeMs, st.ctimeMs].join("/");
            mtime = st.mtime.toISOString();
            if (prev?.stamp === stamp) {
              stats.unchanged++;
              continue;
            }
            parsed = await parse(file, agent, stats, stop);
          } catch (e) {
            if (stop()) throw Error("取消");
            stats.unreadable++;
            continue;
          }
          beginBatch();
          if (prev) this.remove(id);
          if (!parsed.turns.length) {
            stats.empty++;
            pendingWrites++;
            if (pendingWrites >= BATCH_SIZE) commitBatch();
            continue;
          }
          if (parsed.tokens) upsertTotals.run(id, ...parsed.tokens);
          row.run(
            id,
            agent,
            stamp,
            parsed.id,
            parsed.title,
            parsed.dir,
            parsed.date || mtime,
            parsed.turns.length,
            prev?.star || 0,
          );
          for (const [i, t] of parsed.turns.entries()) {
            if (stop()) throw Error("取消");
            const { lastInsertRowid } = turn.run(id, i, t.role, t.body, t.time);
            fts.run(lastInsertRowid, t.body);
          }
          stats.indexed++;
          pendingWrites++;
          if (pendingWrites >= BATCH_SIZE) {
            commitBatch();
            progress({ ...stats });
          }
        }
      }
      if (stop()) throw Error("取消");
      beginBatch();
      if (!stats.unreadable) {
        for (const key of old.keys()) {
          this.remove(key);
          stats.removed++;
        }
      }
      commitBatch();
      return { ...stats, ...this.info() };
    } catch (e) {
      rollbackBatch();
      throw e;
    }
  }
  search({ by = "", asc = false, prices = {}, q = "", agent = "", star = false, page = 0, linear = false } = {}) {
    if (
      typeof q !== "string" ||
      q.length > 240 ||
      q.includes("\0") ||
      !SUPPORTED_AGENTS.includes(agent)
    )
      throw Error("搜索条件无效");
    q = q.trim();
    const bind = [],
      where = [];
    if (agent) {
      where.push("agent=?");
      bind.push(agent);
    }
    if (star) where.push("star=1");
    let matches = "";
    if (q) {
      if (!linear && Array.from(q).length >= 3) {
        matches =
          "SELECT t.id,min(t.pos) hit FROM text_index JOIN turns t ON t.rowid=text_index.rowid WHERE text_index MATCH ? AND instr(lower(t.body),lower(?))>0 GROUP BY t.id";
        bind.unshift('"' + q.replaceAll('"', '""') + '"', q);
      } else {
        matches = "SELECT id,min(pos) hit FROM turns WHERE instr(lower(body),lower(?))>0 GROUP BY id";
        bind.unshift(q);
      }
      where.push("(hit IS NOT NULL OR instr(lower(title||char(10)||dir||char(10)||sid),lower(?))>0)");
      bind.push(q);
    }
    this.prices = prices;
    const sort = ["updated", "tokens", "cost"].includes(by)
      ? by + " IS NULL," + by + (asc ? " ASC" : " DESC")
      : "star DESC,updated DESC";
    const base =
      (q ? "WITH hits AS (" + matches + ") " : "") +
      "SELECT s.id,agent,sid,title,dir,updated,count,star,i+c+o AS tokens,estimate(agent,model,i,c,o) AS cost," +
      (q ? "hit" : "NULL hit") +
      " FROM sessions s LEFT JOIN totals USING(id) " +
      (q ? "LEFT JOIN hits USING(id) " : "") +
      (where.length ? "WHERE " + where.join(" AND ") : "");
    const rows = this.db
      .prepare("SELECT *,count(*) OVER() AS matches FROM (" + base + ") ORDER BY " + sort + ",id LIMIT 40 OFFSET ?")
      .all(...bind, offset(page) * 40);
    const total =
      rows[0]?.matches ??
      (offset(page) > 0 ? this.db.prepare("SELECT count(*) n FROM (" + base + ")").get(...bind).n : 0);
    for (const row of rows) delete row.matches;
    if (q) {
      const snippet = this.db.prepare(
        "SELECT substr(body,max(1,instr(lower(body),lower(?))-32),120) excerpt FROM turns WHERE id=? AND pos=?",
      );
      for (const r of rows) if (r.hit != null) r.excerpt = snippet.get(q, r.id, r.hit)?.excerpt;
    }
    return { rows, total };
  }
  read(id, start = 0) {
    const doc = this.db
      .prepare("SELECT id,sid,title,dir,agent,updated,count,star FROM sessions WHERE id=?")
      .get(safeId(id));
    if (!doc) throw Error("记录不存在");
    const items = this.db
      .prepare("SELECT role,body,time,pos FROM turns WHERE id=? AND pos>=? ORDER BY pos LIMIT 80")
      .all(id, offset(start));
    return { ...doc, items };
  }
  handoff(id, nodeName = "本机") {
    const doc = this.db
      .prepare("SELECT id,sid,title,dir,agent,updated,count FROM sessions WHERE id=?")
      .get(safeId(id));
    if (!doc) throw Error("记录不存在");
    const firstUser = this.db
      .prepare("SELECT body,time FROM turns WHERE id=? AND role='user' ORDER BY pos ASC LIMIT 1")
      .get(id);
    const tail = this.db
      .prepare("SELECT role,body,time,pos FROM turns WHERE id=? ORDER BY pos DESC LIMIT 6")
      .all(id)
      .reverse();
    const git = inspectGitSync(doc.dir);
    const initialGoal = redactSecrets((firstUser?.body || doc.title || "").trim()).slice(0, 900);
    const cleanTitle = redactSecrets(doc.title || doc.sid).replace(/\s+/g, " ").slice(0, 100);
    const lines = [
      "# 跨设备 / 跨 Agent 续接交接卡",
      `- **原会话**: ${cleanTitle}`,
      `- **来源**: ${doc.agent} @ ${nodeName} (\`${String(doc.sid || "").slice(0, 16)}\`)`,
    ];
    if (doc.dir) lines.push(`- **原工作目录**: \`${doc.dir}\``);
    if (git?.isGitRepo) {
      const meta = [
        git.branch ? `分支 \`${git.branch}\`` : "",
        git.commit ? `提交 \`${git.commit}\`` : "",
        git.remoteUrl ? `远程 ${git.remoteUrl}` : "",
        git.dirtyCount > 0 ? `未提交改动 ${git.dirtyCount} 个文件` : "工作区干净",
      ]
        .filter(Boolean)
        .join(" · ");
      lines.push(`- **Git 状态**: ${meta}`);
      if (git.dirtyFiles.length) {
        lines.push(`- **原机未提交文件**: ${git.dirtyFiles.slice(0, 10).map((f) => `\`${f}\``).join(", ")}${git.dirtyCount > 10 ? " 等" : ""}`);
      }
    } else if (doc.dir) {
      lines.push("- **Git 状态**: 非 Git 仓库（若换到另一台电脑续接，请先通过 Kivo 文件中心或手动同步项目文件）");
    }
    lines.push("", "## 一、原始任务目标", initialGoal || cleanTitle);
    if (tail.length) {
      lines.push("", "## 二、最近关键对话与进展摘录");
      for (const t of tail) {
        lines.push(`### ${t.role === "user" ? "用户" : `原 Agent (${doc.agent})`}`);
        const txt = redactSecrets(String(t.body || "").trim());
        lines.push(txt.length > 680 ? txt.slice(0, 660).trimEnd() + "…" : txt);
      }
    }
    lines.push(
      "",
      "## 三、本次续接要求",
      "请基于以上交接上下文与当前工作目录中的实际代码状态继续推进（先快速核对当前目录代码状态，再接着完成后续工作）：",
      "",
    );
    const markdown = truncateUtf8(redactSecrets(lines.join("\n")), MAX_HANDOFF_BYTES);
    const repoBasename = doc.dir ? doc.dir.replace(/[\\/]+$/, "").split(/[\\/]/).pop() : undefined;
    return {
      cardId: `local:${doc.agent}:${doc.sid}`,
      nodeName,
      adapterType: doc.agent,
      sessionId: doc.sid,
      title: cleanTitle,
      workspacePath: doc.dir || undefined,
      repoBasename,
      updatedAt: doc.updated,
      generatedAt: new Date().toISOString(),
      git,
      markdown,
    };
  }
  pin(id, value) {
    this.db.prepare("UPDATE sessions SET star=? WHERE id=?").run(value === true ? 1 : 0, safeId(id));
    return this.info();
  }
}

module.exports = { Library, decodeZstdFrames, redactSecrets };
