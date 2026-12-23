import test from "node:test";
import assert from "node:assert/strict";
import type { AgentSessionSnapshot, DispatchTaskRequest, DispatchTaskResult, MachineNode } from "@kivo/protocol";
import { createDefaultPolicyConfig } from "@kivo/protocol";
import { KivoLocalDaemon } from "@kivo/daemon";
import { HiveManager, KivoCloudServer } from "../src/index.js";

const worker = (workerId: string, dependsOn: string[] = []) => ({
  workerId, dependsOn, nodeId: "N", adapterType: "codex" as const, title: workerId, prompt: "fixture",
});
const chain = [worker("A"), worker("B", ["A"])];
const queen = { mode: "agent" as const };
const node = (nodeId = "N"): MachineNode => ({
  nodeId, displayName: nodeId, hostname: "test", osPlatform: "test", arch: "test",
  lastHeartbeatAt: new Date().toISOString(), tags: [], online: true, sessions: [], pendingApprovals: [],
  adapters: [{ type: "codex", installed: true, running: true, displayName: "test",
    capabilities: { l1Watch: true, l2Dispatch: true, l2Abort: true, l2Approve: false, l2FocusWindow: false } }],
});
const session = (sessionId: string, state: AgentSessionSnapshot["state"]): AgentSessionSnapshot => ({
  nodeId: "N", adapterType: "codex", sessionId, title: "unrelated", state, updatedAt: new Date().toISOString(),
});
const receipt = (sessionId: string): DispatchTaskResult => ({
  nodeId: "N", adapterType: "codex", dispatched: true, sessionId, message: "sent",
});

function fixture(dispatch?: (req: DispatchTaskRequest) => Promise<DispatchTaskResult>) {
  const n = node();
  const calls: DispatchTaskRequest[] = [];
  const mgr = new HiveManager({
    getNodes: () => [n, node("other")], onChange: () => {}, getVoiceConfig: () => { throw Error("not used"); },
    notifyMajorEvent: async () => {}, fetchSessionDetail: async () => null, abortSession: async () => false,
    dispatchTask: async (req) => {
      calls.push(req);
      return dispatch ? dispatch(req) : receipt("s" + calls.length);
    },
  });
  const create = (workers = chain, maxConcurrency = 2) => mgr.createHive({ goal: "test", workers, queen, maxConcurrency });
  return { mgr, n, calls, create };
}

for (const [name, plan] of Object.entries({
  missing: [worker("B", ["absent"])], duplicate: [worker("A"), worker("A")],
  self: [worker("A", ["A"])], cycle: [worker("A", ["B"]), worker("B", ["A"])],
  oversized: Array.from({ length: 17 }, (_, i) => worker(String(i))),
})) {
  test("reject invalid plan before registration: " + name, async () => {
    const { mgr, create } = fixture();
    await assert.rejects(create(plan), /依赖|重复|16/);
    assert.equal(mgr.listHives().length, 0);
  });
}

test("manual import and update reject invalid graphs atomically", async () => {
  const { mgr, create } = fixture();
  const h = await create();
  const before = structuredClone(h);
  const bad = { title: "mutated", workers: [worker("A", ["bad"])] };
  assert.equal(mgr.applyManualPlan(h.hiveId, JSON.stringify(bad)).ok, false);
  await assert.rejects(mgr.updateHive(h.hiveId, { title: "mutated", workers: [{ ...h.workers[1] }] }));
  assert.deepEqual(h, before);
});

test("one-off starts respect dependencies and concurrency even during duplicate launch", async () => {
  const { mgr, calls, create, n } = fixture();
  const h = await create([...chain, worker("C")], 1);
  await mgr.launchHive(h.hiveId);
  await mgr.launchSingleWorker(h.hiveId, "B");
  await mgr.launchSingleWorker(h.hiveId, "C");
  await mgr.launchSingleWorker(h.hiveId, "A");
  assert.equal(calls.length, 1);
  n.sessions = [session("s1", "done")];
  await mgr.tick();
  assert.deepEqual(h.workers.map(w => w.status), ["done", "running", "queued"]);
});

test("offline target stays pinned, attempts remain stable, reconnection dispatches once", async () => {
  const { mgr, n, create, calls } = fixture();
  n.online = false;
  const h = await create([worker("A")]);
  await mgr.launchHive(h.hiveId);
  for (let i = 0; i < 10; i++) await mgr.tick();
  assert.equal(h.workers[0].nodeId, "N");
  assert.equal(calls.length, 0);
  n.online = true;
  await mgr.tick();
  await mgr.tick();
  assert.equal(calls.length, 1);
  assert.ok(calls[0].requestId);
  n.sessions = [session("s1", "error")];
  await mgr.tick();
  await mgr.launchSingleWorker(h.hiveId, "A");
  assert.notEqual(calls[1].requestId, calls[0].requestId);
  assert.equal(h.workers[0].sessionId, "s2");
});

test("unrelated recent session cannot complete two workers", async () => {
  const { mgr, n, create } = fixture();
  const h = await create([worker("A"), worker("B")]);
  await mgr.launchHive(h.hiveId);
  n.sessions = [session("other", "done")];
  await mgr.tick();
  assert.deepEqual(h.workers.map(w => w.sessionId), ["s1", "s2"]);
  assert.equal(h.status, "running");
});

test("a matching attempt permits explicit session id migration, never a different attempt", async () => {
  const { mgr, n, create, calls } = fixture();
  const h = await create();
  await mgr.launchHive(h.hiveId);
  n.sessions = [{ ...session("s1", "done"), metadata: { requestId: "wrong" } }];
  await mgr.tick();
  assert.equal(calls.length, 1);
  n.sessions = [{ ...session("real", "done"), metadata: { requestId: calls[0].requestId } }];
  await mgr.tick();
  assert.equal(h.workers[0].sessionId, "real");
  assert.equal(h.workers[1].status, "running");
});

test("idle after 19s does not release downstream, explicit completion does", async () => {
  const { mgr, n, create, calls } = fixture();
  const h = await create();
  await mgr.launchHive(h.hiveId);
  h.workers[0].startedAt = new Date(Date.now() - 19000).toISOString();
  n.sessions = [session("s1", "idle")];
  await mgr.tick();
  assert.equal(calls.length, 1);
  n.sessions = [session("s1", "done")];
  await mgr.tick();
  n.sessions.push(session("s2", "done"));
  await mgr.tick();
  assert.equal(h.status, "completed");
});

test("failed dependency leaves a failed hive even after review request", async () => {
  const { mgr, n, create, calls } = fixture();
  const h = await create();
  await mgr.launchHive(h.hiveId);
  n.sessions = [session("s1", "error")];
  await mgr.tick();
  assert.deepEqual(h.workers.map(w => w.status), ["error", "aborted"]);
  assert.equal(h.status, "error");
  await assert.rejects(mgr.reviewHive(h.hiveId));
  assert.equal(calls.length, 1);
});

test("a rejected stop stays unconfirmed and cannot be relaunched", async () => {
  const { mgr, create, calls } = fixture();
  const h = await create();
  await mgr.launchHive(h.hiveId);
  await mgr.abortHive(h.hiveId);
  assert.equal(h.workers[0].status, "stop_unconfirmed");
  assert.equal(h.status, "error");
  await assert.rejects(mgr.launchHive(h.hiveId));
  assert.equal(calls.length, 1);
});

test("a late dispatch response cannot resurrect an aborted worker or launch its sibling", async () => {
  let reply!: (res: DispatchTaskResult) => void;
  const { mgr, create, calls } = fixture(() => new Promise(resolve => { reply = resolve; }));
  const h = await create([worker("A"), worker("C")]);
  const launching = mgr.launchHive(h.hiveId);
  await mgr.abortHive(h.hiveId);
  reply(receipt("late"));
  await launching;
  assert.equal(h.workers[0].status, "stop_unconfirmed");
  assert.equal(calls.length, 1);
});

test("cloud owns no duplicate offline Hive work after cancellation and reconnect", async () => {
  const cloud = new KivoCloudServer({host: "127.0.0.1", initialPolicy: createDefaultPolicyConfig("autopilot")});
  const mgr = cloud["hiveManager"];
  const n = node();
  cloud["nodes"].set("N", n);
  const h = await mgr.createHive({ goal: "test", workers: [worker("A")], queen });
  n.online = false;
  await mgr.launchHive(h.hiveId);
  const counts = [cloud.getClusterSnapshot().offlineQueue.length];
  for (let i = 0; i < 3; i++) {
    await mgr.tick();
    counts.push(cloud.getClusterSnapshot().offlineQueue.length);
  }
  await mgr.abortHive(h.hiveId);
  const after = cloud.getClusterSnapshot().offlineQueue.length;
  n.online = true;
  const offered: string[] = [];
  cloud["nodeSockets"].set("N", { readyState: 1 } as never);
  cloud["sendDispatchOverSocket"] = async (_, id) => { offered.push(id); return receipt(id); };
  await cloud["flushOfflineQueueForNode"]("N");
  await mgr.tick();
  assert.deepEqual({counts, after, offers: offered.length}, { counts: [0, 0, 0, 0], after: 0, offers: 0 });
});

test("concurrent dispatch replay with the same request cannot run the adapter twice", async () => {
  let executions = 0;
  const daemon = new KivoLocalDaemon({ nodeId: "N", port: 0, pollIntervalMs: 0, adapters: [{
    type: "codex", displayName: "test", discover: async () => node().adapters[0], listSessions: async () => [],
    dispatchTask: async () => ({ sessionId: "s" + (++executions) }),
  }] });
  const req = { nodeId: "N", adapterType: "codex" as const, prompt: "fixture", requestId: "test-1" };
  const [first, second] = await Promise.all([daemon.dispatchTask(req), daemon.dispatchTask(req)]);
  assert.equal(executions, 1);
  assert.deepEqual(first, second);
  assert.equal((await daemon.dispatchTask({ ...req, prompt: "conflict" })).dispatched, false);
  assert.equal(executions, 1);
});

for (const cancel of [false, true]) {
  test("loopback approval " + (cancel ? "is withdrawn on Hive stop" : "binds actual adapter session id"), async () => {
    const cloud = new KivoCloudServer({ port: 0, host: "127.0.0.1" });
    const addr = await cloud.start();
    let count = 0;
    const daemon = new KivoLocalDaemon({ nodeId: "N", port: 0, pollIntervalMs: 0,
      cloudUrl: "ws://127.0.0.1:" + addr.port + "/ws/node", adapters: [{
        type: "codex", displayName: "test", discover: async () => node().adapters[0], listSessions: async () => [],
        dispatchTask: async () => ({ sessionId: "approved-" + (++count) }),
      }] });
    try {
      await daemon.start();
      for (let i = 0; i < 80 && !cloud.getClusterSnapshot().visual.onlineNodes; i++)
        await new Promise(resolve => setTimeout(resolve, 25));
      const mgr = cloud["hiveManager"];
      const h = await mgr.createHive({ goal: "test", workers: chain, queen, maxConcurrency: 1 });
      await mgr.launchHive(h.hiveId);
      const w = h.workers[0];
      assert.equal(w.status, "waiting_approval");
      const id = w.approvalId!;
      if (cancel) await mgr.abortHive(h.hiveId);
      await daemon.resolveApproval(id, true);
      for (let i = 0; i < 40 && !cancel && !w.sessionId; i++) {
        await new Promise(resolve => setTimeout(resolve, 25));
        await mgr.tick();
      }
      assert.equal(count, cancel ? 0 : 1);
      if (!cancel) assert.equal(w.sessionId, "approved-1");
    } finally {
      await daemon.stop();
      await cloud.stop();
    }
  });
}


test("a queen pinned to an unavailable node never moves to another host", async () => {
  const { mgr, create, n, calls } = fixture();
  n.online = false;
  const h = await create();
  h.queen = { mode: "agent", nodeId: "N", adapterType: "codex" };
  await mgr.requestQueenPlan(h.hiveId);
  assert.equal(calls.length, 0);
  assert.equal(h.status, "error");
  n.online = true;
  await mgr.requestQueenPlan(h.hiveId);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].nodeId, "N");
});

test("a planning approval must be withdrawn on emergency stop", async () => {
  const { mgr, create } = fixture(async () => ({
    nodeId: "N", adapterType: "codex", dispatched: false, requiresApproval: true, approvalId: "qa", message: "pending",
  }));
  const h = await create();
  await mgr.requestQueenPlan(h.hiveId);
  await mgr.abortHive(h.hiveId);
  assert.equal(h.status, "error", "without a withdrawal receipt the stop must be unconfirmed");
});

test("unconfirmed stop cannot leave sibling workers unmonitored", async () => {
  const { mgr, create, n } = fixture();
  const h = await create([worker("A"), worker("B")]);
  await mgr.launchHive(h.hiveId);
  await mgr.abortSingleWorker(h.hiveId, "A");
  await mgr.tick();
  n.sessions = [session("s2", "done")];
  await mgr.tick();
  assert.equal(h.workers[1].status, "done");
  assert.equal(h.status, "error");
});

test("a restored legacy queue with no attempt key never auto-dispatches", async () => {
  const fs = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await fs.mkdtemp(join(tmpdir(), "kivo-restore-"));
  const path = join(dir, "hives.json");
  const { create, mgr, calls } = fixture();
  try {
    const h = await create([worker("A")]);
    h.status = "running";
    h.workers[0].status = "queued";
    await fs.writeFile(path, JSON.stringify({hives:[h]}));
    const restored = new HiveManager({...mgr["deps"], persistPath: path});
    await restored.tick();
    assert.equal(calls.length, 0);
    assert.equal(restored.getHive(h.hiveId)?.status, "error");
  } finally { await fs.rm(dir, { recursive:true, force:true }); }
});

test("a queued attempt survives restart and its cancellation survives another restart", async () => {
  const fs = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await fs.mkdtemp(join(tmpdir(), "kivo-save-"));
  const path = join(dir, "hives.json");
  const { mgr, calls, n } = fixture();
  const make = () => new HiveManager({ ...mgr["deps"], persistPath: path });
  try {
    n.online = false;
    const a = make();
    const h = await a.createHive({goal:"test", queen, workers:[worker("A")]});
    await a.launchHive(h.hiveId);
    await a.stop();
    const b = make();
    const saved = b.getHive(h.hiveId);
    assert.ok(saved);
    assert.equal(saved.workers[0].status, "queued");
    assert.ok(saved.workers[0].attemptId);
    assert.equal(saved.workers[0].attemptId, h.workers[0].attemptId);
    await b.abortHive(h.hiveId);
    await b.stop();
    n.online = true;
    const c = make();
    await c.tick();
    assert.equal(c.getHive(h.hiveId)?.status, "aborted");
    assert.equal(calls.length, 0);
    await c.stop();
  } finally { await fs.rm(dir,{recursive:true,force:true,maxRetries:3}); }
});

test("a completed upstream worker cannot be rerun during downstream execution", async () => {
  const { mgr, create, calls, n } = fixture();
  const h = await create();
  await mgr.launchHive(h.hiveId);
  n.sessions = [session("s1","done")];
  await mgr.tick();
  await assert.rejects(mgr.launchSingleWorker(h.hiveId,"A"), /执行/);
  assert.equal(calls.length, 2);
});

// Reconnect probes deliberately provide evidence independently of dispatchTask.
const missingAck = { ...receipt(""), sessionId:undefined, dispatched:false, uncertain:true };
function reconnect(lookup: (id:string)=>Promise<DispatchTaskResult|null>, wait=false) {
  const f=fixture(async req=>req.title?.startsWith("[A]") ?
    (wait ? {...missingAck,uncertain:false,requiresApproval:true,approvalId:"initial"} : missingAck) : receipt("second"));
  const deps = { ...f.mgr["deps"], lookupDispatch:async (id:string,adapter:string,attempt:string) => {
    assert.equal(id,"N"); assert.equal(adapter,"codex");
    return lookup(attempt);
  }};
  return {...f,mgr:new HiveManager(deps)};
}
test("a lost ACK is reconciled by attempt, without an early downstream launch", async()=>{
  let queried="";
  const {mgr,calls,n}=reconnect(async attempt=>{queried=attempt;return receipt("session-from-receipt")});
  const h=await mgr.createHive({goal:"fixture",workers:chain,queen});
  await mgr.launchHive(h.hiveId);
  await mgr.tick();
  assert.equal(queried,h.workers[0].attemptId);
  assert.equal(h.workers[0].sessionId,"session-from-receipt");
  assert.equal(h.workers[0].status,"running");
  assert.equal(h.workers[1].status,"queued");
  assert.equal(calls.length,1);
  n.sessions=[session("session-from-receipt","done")];
  await mgr.tick();
  assert.equal(calls.length,2);
});
test("a missing approval after restart can be closed without executing downstream", async()=>{
  const {mgr,calls}=reconnect(async()=>({...missingAck,uncertain:false,message:"closed"}),true);
  const h=await mgr.createHive({goal:"fixture",workers:chain,queen});
  await mgr.launchHive(h.hiveId);
  await mgr.tick();
  assert.deepEqual(h.workers.map(w=>w.status),["aborted","aborted"]);
  assert.equal(calls.length,1);
});
test("missing, uncertain or mismatched evidence cannot dispatch or fail the dependency",async()=>{
  for (const evidence of [null,missingAck,{...receipt("wrong"),nodeId:"other"},{...receipt("wrong"),adapterType:"dsh"}]){
    const {mgr,calls,n}=reconnect(async()=>evidence);
    const h=await mgr.createHive({goal:"fixture",workers:chain,queen});
    await mgr.launchHive(h.hiveId);
    n.sessions=[session("wrong","done")];
    await mgr.tick();
    assert.equal(h.workers[1].status,"queued");
    assert.equal(h.workers[0].sessionId,undefined);
    assert.equal(calls.length,1);
    await assert.rejects(mgr.launchHive(h.hiveId));
  }
});
test("a stop during receipt lookup cannot resurrect the worker",async()=>{
  let release!:(res:DispatchTaskResult)=>void;
  let probes=0;
  const {mgr,calls}=reconnect(async()=>probes++ ? null : new Promise(r=>{release=r}));
  const h=await mgr.createHive({goal:"fixture",workers:chain,queen});
  await mgr.launchHive(h.hiveId);
  const tick=mgr.tick();
  await Promise.resolve();
  await mgr.abortHive(h.hiveId);
  release(receipt("late"));
  await tick;
  assert.equal(h.workers[0].status,"stop_unconfirmed");
  assert.equal(calls.length,1);
});
test("an approved request with lost dispatch evidence stays under review",async()=>{
  const {mgr,n,calls}=reconnect(async()=>null,true);
  const h=await mgr.createHive({goal:"fixture",workers:chain,queen});
  await mgr.launchHive(h.hiveId);
  n.pendingApprovals.push({approvalId:"initial",status:"approved",dispatchResult:missingAck} as MachineNode["pendingApprovals"][number]);
  await mgr.tick();
  assert.equal(h.workers[1].status,"queued");
  assert.equal(h.status,"running");
  assert.equal(calls.length,1);
});

test("a configured daemon can supply the real dispatch receipt over WebSocket after restart",async t=>{
  const fs=await import("node:fs/promises");
  const {tmpdir}=await import("node:os");
  const {join}=await import("node:path");
  const dir=await fs.mkdtemp(join(tmpdir(),"receipt-rpc-"));
  const hub=new KivoCloudServer({port:0,host:"127.0.0.1",configFilePath:false});
  const {port}=await hub.start();
  let launches=0;
  const make=()=>new KivoLocalDaemon({port:0,host:"127.0.0.1",nodeId:"N",nodeConfigFilePath:join(dir,"node.json"),
    cloudUrl:"ws://127.0.0.1:"+port+"/ws/node",pollIntervalMs:0,adapters:[{
      type:"codex",displayName:"fixture",discover:async()=>node().adapters[0],listSessions:async()=>[],
      dispatchTask:async()=>({sessionId:"rpc-"+(++launches)})}]});
  const first=make(), next=make();
  t.after(async()=>{await next.stop();await hub.stop();await fs.rm(dir,{recursive:true,force:true,maxRetries:3})});
  await first.dispatchTask({requestId:"rpc-attempt",nodeId:"N",adapterType:"codex",prompt:"fixture"});
  await first.stop();
  await next.start();
  for(let i=0;i<80&&!hub.getClusterSnapshot().nodes.some(n=>n.nodeId==="N"&&n.online);i++)await new Promise(r=>setTimeout(r,25));
  const lookup=hub["hiveManager"]["deps"].lookupDispatch!;
  assert.equal((await lookup("N","codex","rpc-attempt"))?.sessionId,"rpc-1");
  assert.equal(await lookup("N","codex","other"),null);
  assert.equal(await lookup("N","dsh","rpc-attempt"),null);
  assert.equal(launches,1);
});

test("Kivo asks for a target if two hosts can dispatch the same agent",async ()=>{
  const hub=new KivoCloudServer({configFilePath:false});
  hub["nodes"].set("one",node("one"));
  hub["nodes"].set("two",node("two"));
  const out=await hub["executeChatActions"]('<kivo_action>{"type":"dispatch","adapterType":"codex","prompt":"fixture"}</kivo_action>');
  assert.equal(out.actions[0]?.status,"denied");
  assert.equal(hub["offlineQueue"].length,0);
});

test("controlled pilot draft carries explicit per-step approvals without eager dispatch", async () => {
  const { mgr, calls } = fixture();
  const input = { goal:"fixture",workers:chain,queen,approvalEach:true };
  const hive = await mgr.createHive(input);
  assert.equal(calls.length,0);
  await mgr.launchHive(hive.hiveId);
  assert.equal(calls.length,1);
  assert.equal(Reflect.get(calls[0],"approvalEach"),true);
});
