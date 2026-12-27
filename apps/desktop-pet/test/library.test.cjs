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
  assert.throws(() => e.db.search({ agent: "cursor" }));
  assert.throws(() => e.db.search({ q: "a".repeat(300) }));
});

test("v0.8.7: Antigravity, DSH (.jsonl.zstd multi-frame), WorkBuddy, 50-file batch commit, and secret-redacted handoff", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "library-v087-"));
  const opts = {
    db: path.join(root, "kivo.db"),
    codex: path.join(root, "codex"),
    claude: path.join(root, "claude"),
    antigravity: path.join(root, "agy"),
    workbuddy: path.join(root, "wb"),
    dsh: [path.join(root, "dsh-sessions")],
  };
  let db = new Library(opts);
  t.after(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  // 1. Antigravity UUID session + non-UUID tempmediaStorage (must be ignored)
  const uuid = "11112222-3333-4444-8888-99990000aaaa";
  const agyFile = path.join(root, "agy", "brain", uuid, ".system_generated", "logs", "transcript.jsonl");
  fs.mkdirSync(path.dirname(agyFile), { recursive: true });
  fs.writeFileSync(
    agyFile,
    [
      JSON.stringify({
        step_index: 1,
        type: "USER_INPUT",
        created_at: stamp,
        content: "<CONTEXT_SUMMARY>internal summary</CONTEXT_SUMMARY><USER_REQUEST>修复 Antigravity 索引并脱敏 sk-secretKey1234567890abcd</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 2,
        type: "PLANNER_RESPONSE",
        created_at: stamp,
        model: "gemini-4-neon",
        input_tokens: 1000,
        cache_read_tokens: 600,
        output_tokens: 200,
        thinking: "PRIVATE_THINKING_DO_NOT_INDEX",
        tool_calls: [{ name: "read_file", args: { Path: "E:\\Kivo-Dev\\Kivo\\package.json" } }],
      }),
      JSON.stringify({
        step_index: 3,
        type: "GENERIC",
        created_at: stamp,
        content: "PRIVATE_TOOL_OUTPUT_DO_NOT_INDEX",
      }),
      JSON.stringify({
        step_index: 4,
        type: "PLANNER_RESPONSE",
        created_at: stamp,
        model: "gemini-4-neon",
        input_tokens: 1200,
        cache_read_tokens: 800,
        output_tokens: 180,
        content: "已完成全 Agent 索引与脱敏校验。",
      }),
    ].join("\n"),
  );
  const fakeDir = path.join(root, "agy", "brain", "tempmediaStorage", ".system_generated", "logs", "transcript.jsonl");
  fs.mkdirSync(path.dirname(fakeDir), { recursive: true });
  fs.writeFileSync(fakeDir, JSON.stringify({ type: "USER_INPUT", content: "<USER_REQUEST>NOISE</USER_REQUEST>" }));

  // 2. DSH multi-frame .jsonl.zstd
  const dshFile = path.join(root, "dsh-sessions", "--E-Demo--", "session-abc", "session.v4.jsonl.zstd");
  fs.mkdirSync(path.dirname(dshFile), { recursive: true });
  const dshLines = [
    JSON.stringify({ type: "session", id: "dsh-abc", cwd: "E:\\Demo", createdAt: stamp }),
    JSON.stringify({ type: "session/title", time: Date.parse(stamp), data: { title: "DSH 压缩帧解析" } }),
    JSON.stringify({ type: "user/message", time: Date.parse(stamp), data: { content: [{ type: "text", text: "测试多帧 Zstd 读取" }] } }),
    JSON.stringify({ type: "tool/result", time: Date.parse(stamp), data: { message: "PRIVATE_DSH_TOOL" } }),
    JSON.stringify({
      type: "assistant/message",
      time: Date.parse(stamp),
      data: {
        message: { role: "assistant", content: [{ type: "text", text: "多帧 Zstd 解码正常" }] },
        usage: { inputTokens: 500, outputTokens: 120 },
      },
    }),
  ];
  fs.writeFileSync(dshFile, Buffer.concat(dshLines.map((l) => z.zstdCompressSync(Buffer.from(l + "\n")))));

  // 3. WorkBuddy projects JSONL
  const wbFile = path.join(root, "wb", "projects", "E-WBProj", "wb-sess-1.jsonl");
  fs.mkdirSync(path.dirname(wbFile), { recursive: true });
  fs.writeFileSync(
    wbFile,
    [
      JSON.stringify({ type: "ai-title", aiTitle: "WorkBuddy 项目检索", cwd: "E:\\WBProj", timestamp: Date.parse(stamp) }),
      JSON.stringify({ type: "message", role: "user", content: "检查 WorkBuddy 历史记录", timestamp: Date.parse(stamp) }),
      JSON.stringify({ type: "reasoning", content: "PRIVATE_WB_REASONING", timestamp: Date.parse(stamp) }),
      JSON.stringify({
        type: "message",
        role: "assistant",
        content: [{ type: "text", text: "WorkBuddy 已接入本机索引" }],
        providerData: { messageId: "m1", model: "deepseek-v3", rawUsage: { prompt_tokens: 400, completion_tokens: 90 } },
        timestamp: Date.parse(stamp),
      }),
    ].join("\n"),
  );

  const scanRes = await db.scan();
  assert.equal(scanRes.indexed, 3);
  assert.equal(db.search({ agent: "antigravity" }).total, 1);
  assert.equal(db.search({ agent: "dsh" }).total, 1);
  assert.equal(db.search({ agent: "workbuddy" }).total, 1);
  assert.equal(db.search({ q: "PRIVATE_" }).total, 0);
  assert.equal(db.search({ q: "internal summary" }).total, 0);
  assert.equal(db.search({ q: "NOISE" }).total, 0);
  assert.equal(db.search({ q: "多帧 Zstd", agent: "dsh" }).total, 1);

  // Verify handoff secret redaction
  const agyRow = db.search({ agent: "antigravity" }).rows[0];
  assert.equal(agyRow.dir, "E:\\Kivo-Dev\\Kivo");
  const card = db.handoff(agyRow.id, "NineSense");
  assert.doesNotMatch(card.markdown, /sk-secretKey1234567890abcd/);
  assert.match(card.markdown, /sk-\[REDACTED\]/);
  assert.ok(Buffer.byteLength(card.markdown, "utf8") <= 6000);

  // 4. Verify 50-file batch commit: add 62 Codex files and cancel at visited === 58 -> first 50 batch survives!
  for (let i = 0; i < 62; i++) {
    const cf = path.join(root, "codex", "sessions", `rollout-batch-${String(i).padStart(3, "0")}.jsonl`);
    fs.mkdirSync(path.dirname(cf), { recursive: true });
    fs.writeFileSync(cf, JSON.stringify(user(`批量提交会话 ${i}`)));
  }
  let cancelNow = false;
  await assert.rejects(
    db.scan(
      () => cancelNow,
      (p) => {
        if (p.indexed >= 50) cancelNow = true;
      },
    ),
    /取消/,
  );
  const partialCount = db.search().total;
  assert.ok(partialCount >= 53 && partialCount < 65, `Expected first 50-file batch preserved (53..64), got ${partialCount}`);
  const resumed = await db.scan();
  assert.ok(resumed.unchanged >= 53, `Expected >=53 unchanged on resume, got ${resumed.unchanged}`);
  assert.equal(db.search().total, 65);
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
