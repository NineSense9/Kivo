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
  updatedAt: new Date().toISOString(),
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

test("after 2 minutes a signed task without a matching run needs verification, not a retry", () => {
  const now = Date.parse("2026-12-22T02:00:00Z");
  const ack = { ...receipt, updatedAt: new Date(now - 120000).toISOString() };
  for (const nodes of [[], [node([])], [{ ...node([]), online: false }]]) {
    const [fresh] = taskRows(nodes, [ack], [], now - 1);
    const [old] = taskRows(nodes, [ack], [], now);
    assert.equal(fresh.phase, "accepted");
    assert.equal(old.phase, "unverified");
    assert.equal(old.delivery.status, "accepted");
    assert.ok(!old.stopId);
    const [recovered] = taskRows(nodes, [{ ...ack, execution: {state:"done", exitCode:0, endedAt:ack.updatedAt} }], [], now);
    assert.equal(recovered.phase, "done");
  }
  assert.equal(taskRows([node()], [ack], [], now)[0].phase, "running");
  assert.equal(taskRows([node([])], [{...ack,status:"queued"}], [], now)[0].phase, "queued");
});

test("task queue explains Codex detection and retry without changing the underlying record", () => {
  const queued = { ...receipt, status: "queued" };
  for (const [status, expected] of [["pending", "detecting"],["failed","retrying"],["ready","queued"]]) {
    const n = { ...node([]), adapters:[{type:"codex",codexCliStatus:status}] };
    assert.equal(taskRows([n], [queued], [])[0].phase, expected);
    assert.equal(taskRows([{...n, online:false}], [queued], [])[0].phase, "queued");
    assert.equal(taskRows([n], [{...queued,adapterType:"dsh"}], [])[0].phase, "queued");
    assert.equal(queued.status, "queued");
  }
});

test("verified files, missing files, and plain exits remain distinguishable after session eviction",async()=>{
  const {bucket}=await import("../web/src/lib/taskRows.ts");
  const execution={state:"done",exitCode:0,endedAt:receipt.updatedAt};
  const rule={output:"r.txt"};
  for(const [status,phase] of [["verified","verified"],["missing","invalidFile"],["source_changed","invalidFile"],[undefined,"invalidFile"]]){
    const artifact=status && {status,sha256:"f".repeat(64),bytes:10,ruleHash:"e".repeat(64)};
    const [r]=taskRows([], [{...receipt,artifact:rule,execution:{...execution,artifact}}],[]);
    assert.equal(r.phase,phase);
    assert.equal(bucket(r.phase),status==="verified"?"ended":"attention");
    assert.equal(r.updated,execution.endedAt);
  }
  assert.equal(taskRows([],[{...receipt,execution}],[])[0].phase,"done");
  assert.equal(taskRows([],[{...receipt,artifact:rule,execution:{...execution,state:"error"}}],[])[0].phase,"error");
});

test("receipt query messages distinguish partial proof, full proof and older controllers", async () => {
  const { receiptMessage } = await import("../web/src/lib/taskRows.ts");
  assert.match(receiptMessage({status:"accepted",check:"acknowledged"}), /仅.*签收/);
  assert.match(receiptMessage({status:"accepted",check:"recorded",executionState:"done"}), /已结束/);
  assert.match(receiptMessage({status:"accepted",check:"offline"}), /离线/);
  assert.match(receiptMessage({status:"accepted",check:"unavailable"}), /核实/);
  assert.doesNotMatch(receiptMessage({status:"accepted"}), /完成|已结束|查询成功/);
});

test("file tasks describe the output even after a restart",()=>{
 const [task]=taskRows([],[{...receipt,artifact:{output:"reports/weekly.md",collect:true}}],[]);
 assert.equal(task.title,"交付 weekly.md");
});
