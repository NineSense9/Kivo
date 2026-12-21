const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  z = require("node:zlib");
const { Library } = require("../electron/library.cjs");
function env(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "library-test-"));
  const opts = {
    db: path.join(root, "kivo.db"),
    codex: path.join(root, "codex"),
    claude: path.join(root, "claude"),
  };
  const open = () => new Library(opts);
  let db = open();
  const put = (p, rows) => {
    const file = path.join(root, p);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const text = rows.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join("\n");
    fs.writeFileSync(file, file.endsWith(".zst") ? z.zstdCompressSync(Buffer.from(text)) : text);
    return file;
  };
  t.after(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return {
    put,
    get db() {
      return db;
    },
    reopen() {
      db.close();
      db = open();
    },
  };
}
const stamp = "2026-12-15T13:05:12.000Z";
const user = (text) => ({
  type: "event_msg",
  timestamp: stamp,
  payload: { type: "user_message", message: text },
});
const response = (role, text) => ({
  type: "response_item",
  timestamp: stamp,
  payload: { type: "message", role, content: [{ text }] },
});
const cfile = "codex/sessions/2026/rollout-x.jsonl";
const claude = (text) => ({
  type: "user",
  timestamp: stamp,
  cwd: "/work/site",
  sessionId: "c1",
  message: { content: text },
});
test("realistic formats and private events excluded, existing plus compressed archive", async (t) => {
  const e = env(t);
  e.put(cfile, [
    { type: "session_meta", payload: { id: "S", cwd: "E:\\site" } },
    response("developer", "private directive"),
    "broken",
    user("重启结论"),
    response("user", "重启结论"),
    response("assistant", "Fix on host A"),
    { type: "event_msg", payload: { type: "agent_message", message: "Fix on host A" } },
    { type: "response_item", payload: { type: "reasoning", text: "private thoughts" } },
  ]);
  e.put("codex/archived_sessions/rollout-z.jsonl.zst", [response("user", "历史归档")]);
  e.put("claude/projects/p/c1.jsonl", [
    claude("迭代检查"),
    { ...claude([{ type: "text", text: "REPORT/成功" }]), type: "assistant" },
    claude([{ type: "tool_result", content: "private tool" }]),
  ]);
  e.put("claude/projects/p/c1/subagents/ignore.jsonl", [claude("private ignored")]);
  const r = await e.db.scan();
  assert.equal(r.indexed, 3);
  assert.equal(r.invalid, 1);
  assert.equal(e.db.search().total, 3);
  assert.equal(e.db.search({ q: "private" }).total, 0);
  assert.equal(e.db.search({ q: "归档" }).total, 1);
  assert.equal(e.db.search({ q: "report/", agent: "claude-code" }).total, 1);
  const one = e.db.search({ q: "HOST a" }).rows[0];
  assert.equal(one.count, 2);
  assert.equal(one.hit, 1);
  assert.equal(one.dir, "E:\\site");
  assert.equal(e.db.read(one.id).items[0].body, "重启结论");
  assert.equal(e.db.search({ q: "site", agent: "codex" }).total, 1);
});
test("restart, pin, incremental edits and deletion, clear never modifies source", async (t) => {
  const e = env(t);
  const f = e.put(cfile, [user("旧任务")]);
  await e.db.scan();
  const id = e.db.search().rows[0].id;
  e.db.pin(id, true);
  e.reopen();
  assert.equal((await e.db.scan()).unchanged, 1);
  e.put(cfile, [user("新任务内容")]);
  assert.equal((await e.db.scan()).indexed, 1);
  assert.equal(e.db.search({ q: "旧任务" }).total, 0);
  assert.equal(e.db.search({ star: true }).total, 1);
  fs.unlinkSync(f);
  assert.equal((await e.db.scan()).removed, 1);
  assert.equal(e.db.search().total, 0);
  e.put(cfile, [user("保留原文件")]);
  await e.db.scan();
  e.db.clear();
  assert.equal(e.db.search().total, 0);
  assert.ok(fs.existsSync(f));
});
test("literal FTS, two-character CJK, titles, paging, repeated legitimate user turns", async (t) => {
  const e = env(t);
  e.put(cfile, [
    user('a * "b%c"'),
    user('a * "b%c"'),
    ...Array.from({ length: 155 }, (_, i) => user("样例" + i)),
    response("assistant", "No-ellipsis 独有 test"),
  ]);
  await e.db.scan();
  const d = e.db.search({ q: '* "b%c"' });
  assert.equal(d.total, 1);
  const row = e.db.search({ q: "独有" }).rows[0];
  assert.equal(row.hit, 157);
  assert.equal(e.db.read(row.id, 150).items[7].body, "No-ellipsis 独有 test");
  assert.equal(e.db.search({ q: "' OR 1=1; --" }).total, 0);
  assert.throws(() => e.db.read("../../secrets"));
  assert.throws(() => e.db.search({ agent: "dsh" }));
  assert.throws(() => e.db.search({ q: "a".repeat(300) }));
});
test("cancel rolls back scan and excludes symlink paths", async (t) => {
  const e = env(t);
  e.put(cfile, [user("keep")]);
  await e.db.scan();
  const external = e.put("elsewhere/rollout-private.jsonl", [user("linked")]);
  fs.symlinkSync(
    path.dirname(external),
    path.join(path.dirname(e.put("codex/sessions/rollout-other.jsonl", [user("normal")])), "link"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await assert.rejects(
    e.db.scan(() => true),
    /取消/,
  );
  assert.equal(e.db.search().total, 1);
  await e.db.scan();
  assert.equal(e.db.search({ q: "linked" }).total, 0);
  assert.equal(e.db.search().total, 2);
});
