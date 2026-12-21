const { test } = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const root = "../../../packages/";
const protocol = () => import(root + "protocol/dist/src/index.js");
const cloud = () => import(root + "cloud-server/dist/src/deliveries.js");
const journal = () => import(root + "local-daemon/dist/src/receipts.js");
const temp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kivo-proof-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const r = {
  nodeId: "target",
  adapterType: "codex",
  requestId: "attempt",
  prompt: "private-prompt",
};
const ack = { ...r, sessionId: "s", dispatched: true };
const endedAt = new Date().toISOString();
const session = {
  ...ack,
  state: "done",
  outputTokens: 13,
  summary: "private-result",
  metadata: {
    managedByKivo: true,
    exitCode: 0,
    endedAt,
    toolCalls: 2,
    requestId: r.requestId,
  },
};
const expected = {
  state: "done",
  exitCode: 0,
  endedAt,
  toolCalls: 2,
  outputTokens: 13,
};
test("sandbox explicitly binds the request and refuses unsupported targets, resumes and roots", async (t) => {
  const { validateSandbox } = await protocol(),
    { signature, supports } = await cloud(),
    { fingerprint } = await journal();
  const dir = temp(t),
    write = { ...r, codexSandbox: "workspace-write", workspacePath: dir };
  validateSandbox(write, true);
  for (const bad of [
    { workspacePath: undefined },
    { workspacePath: path.parse(dir).root },
    { workspacePath: dir + "/.." },
    { adapterType: "other" },
    { sessionId: "1" },
    { codexSandbox: "all" },
  ])
    assert.throws(() => validateSandbox({ ...write, ...bad }, true));
  const node = {
    adapters: [{ type: "codex", installed: true, capabilities: { l2Dispatch: true } }],
  };
  assert.equal(supports(node, r), true);
  assert.equal(supports(node, write), false);
  node.adapters[0].capabilities.codexSandbox = true;
  assert.equal(supports(node, write), true);
  for (const hash of [signature, (x) => fingerprint(x, "allow")]) {
    assert.notEqual(hash(r), hash({ ...r, codexSandbox: "read-only" }));
    assert.equal(hash(r), hash({ ...r, codexSandbox: undefined }));
  }
});
test("only unique matching managed terminal evidence survives restart on cloud and node", async (t) => {
  const { Deliveries } = await cloud(),
    { DispatchJournal, fingerprint } = await journal();
  const dir = temp(t),
    file = path.join(dir, "hub"),
    list = new Deliveries(file),
    j = new DispatchJournal(dir, r.nodeId);
  const item = list.add(r, "device", true);
  list.resolve(item, ack);
  j.claim(r.requestId, r.adapterType, fingerprint(r, "allow"));
  j.advance(r.requestId, "launching");
  j.advance(r.requestId, "accepted", undefined, "s");
  for (const sessions of [
    [session, session],
    ...[
      { sessionId: "other" },
      { nodeId: "wrong" },
      { adapterType: "other" },
      { metadata: { ...session.metadata, requestId: "other" } },
      { state: "running" },
      { metadata: { ...session.metadata, managedByKivo: false } },
      { metadata: { ...session.metadata, endedAt: "bad" } },
      { metadata: { ...session.metadata, exitCode: 2 } },
    ].map((x) => [{ ...session, ...x }]),
  ]) {
    list.observe({ nodeId: r.nodeId, sessions }, "device");
    j.observe(sessions);
    assert.equal(list.list()[0].execution, undefined);
    assert.equal(j.lookup(r.requestId, "codex", () => false).execution, undefined);
  }
  list.observe({ nodeId: r.nodeId, sessions: [session] }, "replaced");
  assert.equal(list.list()[0].execution, undefined);
  list.observe({ nodeId: r.nodeId, sessions: [session] }, "device");
  j.observe([session]);
  const row = new Deliveries(file).list()[0];
  assert.equal(row.status, "accepted");
  assert.deepEqual(row.execution, expected);
  assert.deepEqual(
    new DispatchJournal(dir, r.nodeId).lookup("attempt", "codex", () => false).execution,
    expected,
  );
  for (const f of fs.readdirSync(dir))
    assert.doesNotMatch(fs.readFileSync(path.join(dir, f), "utf8"), /private-/);
});
test("reconciliation only adds sanitized proof for the acknowledged session", async () => {
  const { Deliveries } = await cloud(),
    list = new Deliveries(),
    item = list.resolve(list.add(r, "device", true), ack);
  for (const bad of [
    { sessionId: "other" },
    { uncertain: true },
    { nodeId: "other" },
    { requiresApproval: true },
    { adapterType: "other" },
    { dispatched: false },
  ])
    list.resolve(item, { ...ack, ...bad, execution: expected });
  assert.equal(list.list()[0].execution, undefined);
  list.resolve(item, {
    ...ack,
    execution: { ...expected, secret: "private-result" },
  });
  assert.deepEqual(list.list()[0].execution, expected);
});
test("CLI events merge by item, preserve answer, distinguish missing usage and catch failed turns even with exit 0", async () => {
  const { ManagedRuns } = await protocol(),
    { codexEvent } = await import(root + "adapters/codex/dist/events.js");
  for (const fail of [true, false]) {
    const m = new ManagedRuns("codex"),
      lines = [
        { type: "thread.started", thread_id: "abc" },
        {
          type: "item.started",
          item: {
            id: "c",
            type: "command_execution",
            command: "private-command",
          },
        },
        {
          type: "item.completed",
          item: { id: "c", type: "command_execution", exit_code: 0 },
        },
        {
          type: "item.completed",
          item: {
            id: "a",
            type: "agent_message",
            text: "完整回复".repeat(100),
          },
        },
        fail
          ? { type: "turn.failed", error: { message: "private-error" } }
          : {
              type: "turn.completed",
              usage: {
                input_tokens: 42,
                cached_input_tokens: 20,
                output_tokens: 13,
              },
            },
      ];
    const run = await m.launch(
      r,
      "s",
      process.execPath,
      [
        "-e",
        "for(const ev of " +
          JSON.stringify(lines) +
          ")console.log(JSON.stringify(ev));console.error('private-error')",
      ],
      process.cwd(),
      { onLine: codexEvent, structured: true },
    );
    if (run.child) await new Promise((resolve) => run.child.once("close", resolve));
    const d = m.detail("target", "s");
    assert.equal(d.state, fail ? "error" : "done");
    assert.equal(d.metrics.usageReported, !fail);
    assert.equal(d.metrics.toolCalls, 1);
    assert.equal(d.steps.filter((x) => x.kind === "tool").length, 1);
    assert.doesNotMatch(JSON.stringify(d), /private-/);
    if (!fail) {
      assert.equal(d.metrics.outputTokens, 13);
      assert.equal(d.metrics.cacheReadTokens, 20);
      assert.equal(d.steps.at(-1).detail.length, 400);
    }
  }
});

test("Antigravity delayed conversation ID keeps the original delivery identity and turn counters", async () => {
  const { Deliveries } = await cloud(),
    { sessionBlocker } = await protocol();
  const list = new Deliveries();
  const entry = { ...r, adapterType: "antigravity" };
  list.resolve(list.add(entry, "device", true), {
    ...ack,
    adapterType: "antigravity",
    sessionId: "agy-pending-x",
  });
  const msg = {
    ...session,
    adapterType: "antigravity",
    sessionId: "real",
    outputTokens: 150,
    metadata: {
      ...session.metadata,
      source: "agy-cli",
      managedByKivo: undefined,
      turnOutputTokens: 13,
      deliverySessionId: "agy-pending-x",
      turnStartedAt: endedAt,
    },
  };
  const node = { nodeId: r.nodeId, sessions: [msg], pendingApprovals: [] };
  assert.ok(
    sessionBlocker({ ...node, sessions: [{ ...msg, metadata: { ...msg.metadata, endedAt: undefined } }] }),
  );
  assert.equal(sessionBlocker(node), null);
  list.observe(node, "device");
  assert.deepEqual(list.list()[0].execution, { ...expected, startedAt: endedAt });
});
