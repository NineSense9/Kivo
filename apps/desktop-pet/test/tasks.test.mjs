import test from "node:test";
import assert from "node:assert/strict";
import { taskRows } from "../web/src/lib/taskRows.ts";
const receipt = {
  targetNodeId: "A",
  adapterType: "codex",
  requestId: "a",
  taskId: "t",
  status: "accepted",
  sessionId: "s",
  updatedAt: "2026-12-21",
};
const job = {
  nodeId: "A",
  sessionId: "s",
  adapterType: "codex",
  title: "A",
  state: "running",
  metadata: {
    requestId: "a",
    managedByKivo: true,
    canStop: true,
    runId: "live",
  },
};
const node = (sessions = [job], pendingApprovals = []) => ({
  nodeId: "A",
  online: true,
  sessions,
  pendingApprovals,
});
test("exact receipt joins one run, unrelated sessions and stale nodes cannot drive stop", () => {
  const x = taskRows([node()], [receipt], []);
  assert.equal(x.length, 1);
  assert.equal(x[0].phase, "running");
  assert.equal(x[0].stopId, "live");
  const other = { ...job, nodeId: "B" };
  const y = taskRows([{ ...node([other]), nodeId: "B" }], [receipt], []);
  assert.equal(y.length, 2);
  assert.equal(y.find((t) => t.delivery)?.phase, "accepted");
  const [z] = taskRows([{ ...node(), online: false }], [receipt], []);
  assert.equal(z.phase, "unknown");
  assert.ok(!z.stopId);
});
test("session reused for new turn never upgrades earlier receipt to done", () => {
  const x = taskRows(
    [node([{ ...job, state: "done" }])],
    [receipt, { ...receipt, requestId: "b", taskId: "t2" }],
    [],
  );
  assert.equal(x.length, 2);
  assert.equal(x.find((t) => t.delivery.taskId === "t2").phase, "accepted");
  assert.equal(x.find((t) => t.delivery.taskId === "t").phase, "done");
  assert.equal(
    taskRows([node([{ ...job, state: "done", metadata: {} }])], [receipt], [])[0].phase,
    "accepted",
  );
});
test("hive worker and its live evidence are counted once; stale receipt never implies approval", () => {
  const worker = {
    nodeId: "A",
    workerId: "W",
    adapterType: "codex",
    attemptId: "a",
    status: "running",
    title: "worker",
  };
  const h = { hiveId: "H", title: "team", workers: [worker] };
  const x = taskRows([node()], [receipt], [h]);
  assert.equal(x.length, 1);
  assert.equal(x[0].worker, worker);
  assert.ok(!x[0].stopId);
  const a = {
    nodeId: "A",
    adapterType: "codex",
    approvalId: "approve",
    status: "pending",
    title: "manual",
  };
  const [p] = taskRows([node([], [a])], [{ ...receipt, status: "approval", approvalId: "approve" }], []);
  assert.equal(p.approval, a);
  assert.equal(p.phase, "approval");
});
test("ambiguous evidence, queued and cancelled states cannot be marked successful", () => {
  const x = taskRows([node([job, { ...job, sessionId: "copy" }])], [receipt], []);
  assert.equal(x.find((t) => t.delivery).phase, "accepted");
  for (const status of ["cancelled", "queued", "closed", "unknown"]) {
    const y = taskRows([node()], [{ ...receipt, status }], []);
    assert.equal(y.find((t) => t.delivery).phase, status);
    assert.ok(!y.find((t) => t.delivery).stopId);
  }
});
test("raw observed activity never gets a stop action, paused never counts as done", () => {
  const x = taskRows([node([{ ...job, metadata: { canStop: true, runId: "fake" } }])], [], []);
  assert.ok(!x[0].stopId);
  assert.equal(taskRows([node([{ ...job, state: "paused" }])], [receipt], [])[0].phase, "paused");
});

test("persisted completion survives offline and eviction, same request on a different session cannot finish a task", () => {
  const proof = {
    ...receipt,
    execution: {
      state: "error",
      endedAt: "2026-12-22T00:00:00.000Z",
      exitCode: 1,
    },
  };
  for (const nodes of [[], [node([])], [{ ...node(), online: false }]]) {
    const [x] = taskRows(nodes, [proof], []);
    assert.equal(x.phase, "error");
    assert.equal(x.updated, proof.execution.endedAt);
    assert.ok(!x.stopId);
  }
  const other = { ...job, state: "done", sessionId: "different" };
  assert.equal(taskRows([node([other])], [receipt], []).find((x) => x.delivery)?.phase, "accepted");
});

test("late Antigravity binding matches only its initial acknowledgment and stays active until exit", () => {
  const d = { ...receipt, adapterType: "antigravity", sessionId: "agy-pending-x" };
  const agy = {
    ...job,
    sessionId: "real",
    adapterType: "antigravity",
    state: "done",
    metadata: {
      requestId: "a",
      source: "agy-cli",
      turnStartedAt: "2026-12-21",
      deliverySessionId: d.sessionId,
    },
  };
  const rows = taskRows([node([agy])], [d], []);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].phase, "running");
});
