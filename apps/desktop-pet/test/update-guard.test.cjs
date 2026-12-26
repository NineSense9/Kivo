const { test } = require("node:test"),
  assert = require("node:assert/strict");
const cloud = () =>
  import("../../../packages/cloud-server/dist/src/server.js").then(
    ({ KivoCloudServer }) =>
      new KivoCloudServer({
        configFilePath: false,
        host: "127.0.0.1",
        port: 0,
      }),
  );
const daemon = () =>
  import("../../../packages/local-daemon/dist/src/daemon.js").then(
    ({ KivoLocalDaemon }) =>
      new KivoLocalDaemon({
        host: "127.0.0.1",
        port: 0,
        cloudUrl: "",
        pollIntervalMs: 0,
      }),
  );
test("guard rejects changes during final hold, unlock re-enables HTTP", async (t) => {
  for (const service of [await cloud(), await daemon()]) {
    assert.equal(typeof service.updateBlocker, "function");
    const { port } = await service.start();
    t.after(() => service.stop());
    const submit = () =>
      fetch("http://127.0.0.1:" + port + "/api/dispatch", {
        method: "POST",
        body: JSON.stringify({ adapterType: "missing", prompt: "sample" }),
      });
    assert.equal(service.updateBlocker(true), null);
    assert.equal((await submit()).status, 503);
    const result = await service.dispatchTask({
      prompt: "sample",
      adapterType: "missing",
    });
    assert.match(result.message, /更新/);
    assert.equal(result.dispatched, false);
    service.releaseUpdate();
    assert.notEqual((await submit()).status, 503);
  }
});
test("agent processes, approval and in-flight sends block local update, idle observers do not", async () => {
  const d = await daemon();
  assert.equal(typeof d.updateBlocker, "function");
  d.adapters.set("test", { hasActiveWork: () => true });
  assert.ok(d.updateBlocker());
  d.adapters.clear();
  d.pendingApprovals.set("a", { status: "pending" });
  assert.ok(d.updateBlocker());
  d.pendingApprovals.clear();
  d.dispatchReceipts.set("1", { settled: false });
  assert.ok(d.updateBlocker());
  d.dispatchReceipts.clear();
  d.polledSessions = [{ state: "thinking", metadata: {} }];
  assert.equal(d.updateBlocker(), null);
  d.polledSessions[0].metadata.source = "agy-cli";
  assert.ok(d.updateBlocker());
  d.polledSessions = [];
  d.cloudUrl = "ws://127.0.0.1:1";
  assert.equal(d.updateBlocker(), "关联控制面连接中断，等待恢复");
  // Explicit user offline bypass clears ONLY the disconnected cloud check when local is completely idle
  assert.equal(d.updateBlocker(false, true), null);
  // Real local active work MUST still block even when allowOfflineCloud=true!
  d.adapters.set("test", { hasActiveWork: () => true });
  assert.equal(d.updateBlocker(false, true), "本机 Agent 正在执行任务");
  assert.equal(d.updateBlocker(false, false), "本机 Agent 正在执行任务");
  d.adapters.clear();
  d.pendingApprovals.set("a", { status: "pending" });
  assert.equal(d.updateBlocker(false, true), "等待任务审批");
  d.pendingApprovals.clear();
});
test("cloud guard protects non-terminal deliveries, active hive and offline running session", async () => {
  const c = await cloud();
  assert.equal(typeof c.updateBlocker, "function");
  for (const status of ["approval", "sending", "queued", "unknown"]) {
    c.deliveries.items = [{ status }];
    assert.ok(c.updateBlocker(), status);
  }
  c.deliveries.items = [];
  c.hiveManager.hives.set("h", { status: "running", workers: [] });
  assert.ok(c.updateBlocker());
  c.hiveManager.hives.clear();
  const node = {
    nodeId: "n",
    online: false,
    sessions: [
      {
        sessionId: "s",
        adapterType: "codex",
        state: "running",
        metadata: { managedByKivo: true },
      },
    ],
    pendingApprovals: [],
  };
  c.nodes.set("n", node);
  assert.ok(c.updateBlocker());
  node.sessions[0].state = "done";
  assert.equal(c.updateBlocker(), null);
  c.deliveries.items = [
    {
      targetNodeId: "n",
      adapterType: "codex",
      status: "accepted",
      requestId: "r",
      sessionId: "s",
      updatedAt: new Date().toISOString(),
    },
  ];
  node.sessions[0].metadata.requestId = "r";
  node.sessions[0].state = "running";
  assert.ok(c.updateBlocker());
  node.sessions[0].state = "done";
  assert.equal(c.updateBlocker(), null);
});
