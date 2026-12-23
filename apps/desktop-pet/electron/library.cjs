// Local-only, text-only history. No shell, model or network access.
const { DatabaseSync } = require("node:sqlite");
const { createReadStream, promises: fs } = require("node:fs");
const { createZstdDecompress } = require("node:zlib");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { createInterface } = require("node:readline");
const iso = (s) => (typeof s === "string" && Number.isFinite(Date.parse(s)) ? new Date(s).toISOString() : "");
const plain = (x) => (typeof x === "string" ? x : "");
const toText = (content) =>
  Array.isArray(content)
    ? content
        .filter((x) => ["text", "input_text", "output_text", undefined].includes(x?.type))
        .map((x) => plain(x?.text))
        .join("\n")
    : plain(content);
const maxFile = 512 * 1024 * 1024;
async function parse(file, agent, stats, stop) {
  const input = createReadStream(file),
    compressed = file.endsWith(".zst");
  const stream = compressed ? input.pipe(createZstdDecompress()) : input;
  if (compressed) input.on("error", (e) => stream.destroy(e));
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  let dir = "",
    id = "",
    date = "",
    bytes = 0;
  const turns = [];
  let model="", totals=null, mixed=false;
  const last = new Map();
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
      const time = iso(row.timestamp);
      if (agent === "codex") {
        const p = row.payload || {};
        if (source === "session_meta") {
          id = plain(p.id);
          dir = plain(p.cwd);
          continue;
        }
        if (source==="event_msg" && p.type==="token_count") {
          const u=p.info?.total_token_usage;
          if(u) totals=[u.input_tokens,u.cached_input_tokens,u.output_tokens];
        }
        if (source === "turn_context") {
          if(p.model && model && model!==p.model)mixed=true;
          model=plain(p.model)||model;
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
      } else {
        if (row.isSidechain || row.isMeta || !["user", "assistant"].includes(row.type)) continue;
        dir = plain(row.cwd) || dir;
        id = plain(row.sessionId) || id;
        role = row.type;
        body = toText(row.message?.content);
      }
      if (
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
    stream.destroy();
    input.destroy();
  }
  const title =
    (turns.find((x) => x.role === "user") || turns[0])?.body.trim().replace(/\s+/g, " ").slice(0, 112) || "";
  const tokens=totals&&totals.every(x=>Number.isSafeInteger(x)&&x>=0)&&totals[0]>=totals[1]
    ? [totals[0]-totals[1],totals[1],totals[2],mixed?"":model] : null;
  return { tokens, turns, dir, id: id || path.basename(file).split(".jsonl")[0], date, title };
}
async function* files(dir, agent, stats, stop, depth = 0) {
  if (depth > (agent === "codex" ? 5 : 1)) return;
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
    const file = path.join(dir, item.name);
    if (item.isDirectory()) yield* files(file, agent, stats, stop, depth + 1);
    if (item.isFile() && (agent === "codex" ? /^rollout-.+\.jsonl(\.zst)?$/ : /\.jsonl$/).test(item.name))
      yield file;
  }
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
    this.prices={};
    this.db.function("estimate",(agent,model,i,c,o)=>{
      const rate=model&&this.prices?.[JSON.stringify([agent,model])];
      return Array.isArray(rate)&&rate.length===3&&rate.every(x=>Number.isFinite(x)&&x>=0&&x<=1e6)
        ?(i*rate[0]+c*rate[1]+o*rate[2])/1e6:null;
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
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const [root, agent] of [
        [path.join(this.opts.codex, "sessions"), "codex"],
        [path.join(this.opts.codex, "archived_sessions"), "codex"],
        [path.join(this.opts.claude, "projects"), "claude-code"],
      ]) {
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
            stamp = ["v2",st.size, st.mtimeMs, st.ctimeMs].join("/");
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
          if (prev) this.remove(id);
          if (!parsed.turns.length) {
            stats.empty++;
            continue;
          }
          if(parsed.tokens)db.prepare("INSERT OR REPLACE INTO totals VALUES(?,?,?,?,?)").run(id,...parsed.tokens);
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
        }
      }
      if (stop()) throw Error("取消");
      if (!stats.unreadable)
        for (const key of old.keys()) {
          this.remove(key);
          stats.removed++;
        }
      db.prepare("INSERT OR REPLACE INTO flags(rowid,last) VALUES(1,?)").run(new Date().toISOString());
      db.exec("COMMIT");
      return { ...stats, ...this.info() };
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  search({ by="",asc=false,prices={},q = "", agent = "", star = false, page = 0, linear = false } = {}) {
    if (
      typeof q !== "string" ||
      q.length > 240 ||
      q.includes("\0") ||
      !["", "claude-code", "codex"].includes(agent)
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
    this.prices=prices;
    const sort=["updated","tokens","cost"].includes(by)?by+" IS NULL,"+by+(asc?" ASC":" DESC"):"star DESC,updated DESC";
    const base =
      (q ? "WITH hits AS (" + matches + ") " : "") +
      "SELECT s.id,agent,sid,title,dir,updated,count,star,i+c+o AS tokens,estimate(agent,model,i,c,o) AS cost," +
      (q ? "hit" : "NULL hit") +
      " FROM sessions s LEFT JOIN totals USING(id) " +
      (q ? "LEFT JOIN hits USING(id) " : "") +
      (where.length ? "WHERE " + where.join(" AND ") : "");
    // Return the count and the first page in one pass. Avoid repeating the full-text query.
    const rows = this.db
      .prepare(
        "SELECT *,count(*) OVER() AS matches FROM (" +
          base +
          ") ORDER BY "+sort+",id LIMIT 40 OFFSET ?",
      )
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
  pin(id, value) {
    this.db.prepare("UPDATE sessions SET star=? WHERE id=?").run(value === true ? 1 : 0, safeId(id));
    return this.info();
  }
}
module.exports = { Library };
