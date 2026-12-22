import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDefaultPolicyConfig, type MachineNode, type DispatchTaskRequest } from "@kivo/protocol";
import { KivoCloudServer } from "../src/index.js";
import type { WebSocket } from "ws";

const req: DispatchTaskRequest = {
  nodeId: "B",
  adapterType: "codex",
  prompt: "PRIVATE-TEXT",
  workspacePath: "E:\\Sample",
  requestId: "test-1",
};
function fixture(t: test.TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kivo-delivery-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const load = () =>
    new KivoCloudServer({
      host: "127.0.0.1",
      port: 0,
      configFilePath: path.join(dir, "cloud.json"),
      initialPolicy: createDefaultPolicyConfig("autopilot"),
    });
  const hub = load();
  const node = {
    nodeId: "B",
    displayName: "B",
    hostname: "B",
    osPlatform: "win32",
    tags: [],
    online: false,
    adapters: [
      { type: "codex", installed: true, capabilities: { l2Dispatch: true, workspaceDispatch: true } },
    ],
    sessions: [],
    pendingApprovals: [],
  } as unknown as MachineNode;
  hub["nodes"].set("B", node);
  const live = (h: KivoCloudServer) => {
    h["nodes"].set("B", { ...node, online: true });
    h["nodeSockets"].set("B", { readyState: 1 } as WebSocket);
  };
  return { hub, dir, load, live, node };
}
test("ordinary requests survive restart, dedupe and never expose queued text to console snapshots", async (t) => {
  const { hub, load } = fixture(t);
  assert.ok((await hub.dispatchTask(req)).queued);
  assert.ok((await hub.dispatchTask(req)).queued);
  assert.equal(hub.getClusterSnapshot().offlineQueue.length, 1);
  assert.ok(!JSON.stringify(hub.getClusterSnapshot().offlineQueue).includes(req.prompt));
  assert.equal(load().getClusterSnapshot().offlineQueue.length, 1);
  assert.equal((await hub.dispatchTask({ ...req, prompt: "changed" })).queued, undefined);
});
test("cancel is authenticated, durable and never cancels an accepted attempt", async (t) => {
  const { hub, load } = fixture(t);
  const { port } = await hub.start();
  t.after(() => hub.stop());
  await hub.dispatchTask(req);
  const item = hub.getClusterSnapshot().offlineQueue[0];
  const url = "http://127.0.0.1:" + port + "/api/deliveries/" + item.taskId + "/cancel";
  Object.assign(hub, { consoleToken: "test-only" });
  assert.equal((await fetch(url, { method: "POST" })).status, 401);
  const post = () => fetch(url, { method: "POST", headers: { Authorization: "Bearer test-only" } });
  assert.equal((await post()).status, 200);
  assert.equal((await post()).status, 409);
  assert.equal(load().getClusterSnapshot().offlineQueue.length, 0);
  assert.ok(!(await hub.dispatchTask(req)).queued);
});
test("a changed device capability or permission prevents release on reconnect", async (t) => {
  const { hub, node, live } = fixture(t);
  await hub.dispatchTask(req);
  let calls = 0;
  node.adapters[0].capabilities.workspaceDispatch = false;
  live(hub);
  hub["sendDispatchOverSocket"] = async () => {
    calls++;
    return { nodeId: "B", adapterType: "codex", message: "fixture", dispatched: true };
  };
  await hub["flushOfflineQueueForNode"]("B");
  assert.equal(calls, 0);
  assert.equal(hub.getClusterSnapshot().offlineQueue.length, 0);
});
test("a lost receipt never launches another copy after recovery", async (t) => {
  const { hub, load, live } = fixture(t);
  let calls = 0;
  const send = async () => {
    calls++;
    return { nodeId: "B", adapterType: "codex", message: "lost", dispatched: false, uncertain: true };
  };
  live(hub);
  hub["sendDispatchOverSocket"] = send;
  await hub.dispatchTask(req);
  const next = load();
  live(next);
  next["sendDispatchOverSocket"] = send;
  assert.ok((await next.dispatchTask(req)).uncertain);
  assert.equal(calls, 1);
});
test("invalid request ids and persistence errors refuse admission", async (t) => {
  const { hub, dir } = fixture(t);
  assert.ok(!(await hub.dispatchTask({ ...req, requestId: " " })).queued);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.writeFileSync(dir, "unavailable");
  assert.ok(!(await hub.dispatchTask(req)).queued);
  assert.equal(hub.getClusterSnapshot().offlineQueue.length, 0);
});
test("new ids are propagated, resolved once, and a repeated submission does not change the target", async (t) => {
  const { hub, live } = fixture(t);
  live(hub);
  const ids: string[] = [];
  hub["sendDispatchOverSocket"] = async (_, __, nodeId, r) => {
    ids.push(r.requestId ?? "");
    return { nodeId, adapterType: "codex", message: "ok", dispatched: true, sessionId: "S" };
  };
  await hub.dispatchTask({ ...req, requestId: undefined });
  assert.ok(ids[0]);
  await Promise.all([hub.dispatchTask(req), hub.dispatchTask(req)]);
  assert.equal(ids.length, 2);
  assert.equal((await hub.dispatchTask(req)).sessionId, "S");
});

test("unreadable control configuration never opens a fresh unprotected service", (t) => {
  const { dir, load } = fixture(t);
  fs.writeFileSync(path.join(dir, "cloud.json"), "{");
  assert.throws(load);
});
test("damaged journal rejects new work and preserves the original bytes", async (t) => {
  const { dir, load, hub } = fixture(t);
  await hub.dispatchTask(req);
  const file = path.join(dir, "cloud.json.deliveries-v1.json");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(req.prompt, "changed"));
  const after = load();
  assert.equal(after.getClusterSnapshot().deliveryMode, "error");
  assert.ok(!(await after.dispatchTask(req)).queued);
  assert.match(fs.readFileSync(file, "utf8"), /changed/);
});
test("stricter policy or replaced identity closes a previously valid queue entry", async (t) => {
  for (const changed of ["policy", "identity"]) {
    const { hub, live, node } = fixture(t);
    await hub.dispatchTask(req);
    if (changed === "policy") hub["policy"].tier = "observer";
    else node.hostname = "not-B";
    live(hub);
    let calls = 0;
    hub["sendDispatchOverSocket"] = async () => {
      calls++;
      throw Error("forbidden");
    };
    await hub["flushOfflineQueueForNode"]("B");
    assert.equal(calls, 0);
    assert.equal(hub.getClusterSnapshot().deliveries[0].status, "closed");
  }
});
test("a crash between send and ack recovers only from a matching journal receipt", async (t) => {
  const { hub, live, load } = fixture(t);
  live(hub);
  hub["sendDispatchOverSocket"] = () => new Promise(() => {});
  void hub.dispatchTask(req);
  const h = load();
  live(h);
  const item = h["deliveries"].find(req.requestId!)!;
  assert.equal(item.status, "unknown");
  const receipt = { nodeId: "B", adapterType: "codex", message: "ok", dispatched: true, sessionId: "s" };
  for (const attemptId of ["wrong", req.requestId]) {
    h["requestNodeRpc"] = async () => ({ result: { attemptId, receipt } });
    await h["reconcile"](item);
    assert.equal(h.getClusterSnapshot().deliveries[0].status, attemptId === "wrong" ? "unknown" : "accepted");
  }
  assert.equal(load().getClusterSnapshot().deliveries[0].sessionId, "s");
});

test("lost ack on a healthy socket is reconciled without resending, with per-device limits", async t => {
  const {hub,live,load}=fixture(t);
  live(hub);
  let sends=0;
  hub["sendDispatchOverSocket"]=async()=>{
    sends++;
    return {nodeId:"B",adapterType:"codex",uncertain:true,dispatched:false,message:"timeout"};
  };
  for(let i=0;i<9;i++) await hub.dispatchTask({...req,requestId:"gap-"+i});
  const reads:string[]=[];
  hub["requestNodeRpc"]=async(id,method,p)=>{
    assert.equal(method,"dispatch_receipt");
    reads.push(p.attemptId!);
    return {result:{attemptId:p.attemptId,receipt:{nodeId:id,adapterType:"codex",dispatched:true,sessionId:"s-"+p.attemptId,
      execution:{state:"done",exitCode:0,endedAt:new Date().toISOString()}}}};
  };
  const now=Date.now()+40_000;
  await Promise.all([hub["recoverReceipts"]("B",now),hub["recoverReceipts"]("B",now)]);
  assert.equal(reads.length,4);
  for(const n of [1,2])await hub["recoverReceipts"]("B",now+n*15000);
  assert.equal(new Set(reads).size,9);
  assert.equal(sends,9);
  assert.equal(load().getClusterSnapshot().deliveries.filter(x=>x.execution?.exitCode===0).length,9);
});

test("a missing receipt is backed off and a swapped device is never queried",async t=>{
  const {hub,live}=fixture(t);
  live(hub);
  hub["sendDispatchOverSocket"]=async()=>({nodeId:"B",adapterType:"codex",dispatched:true,sessionId:"s",message:"ok"});
  await hub.dispatchTask(req);
  let calls=0;
  hub["requestNodeRpc"]=async()=>{calls++;return {error:"unavailable"}};
  const now=Date.now()+60_000;
  await hub["recoverReceipts"]("B",now);
  await hub["recoverReceipts"]("B",now+15000);
  assert.equal(calls,1);
  hub["nodes"].get("B")!.hostname="other";
  await hub["recoverReceipts"]("B",now+100000);
  assert.equal(calls,1);
  assert.equal(hub.getClusterSnapshot().deliveries[0].status,"accepted");
});

test("managed service stays on loopback until both access controls are present", () => {
  for (const consoleToken of ["", "console-test"]) {
    for (const authToken of ["", "node-test"]) {
      const h = new KivoCloudServer({ managed: true, consoleToken, authToken, configFilePath: false });
      const local = !(consoleToken && authToken);
      assert.equal(h.getClusterSnapshot().serverInfo.localOnly, local);
      assert.equal(h["host"], local ? "127.0.0.1" : "0.0.0.0");
      if (local) assert.deepEqual(h.getClusterSnapshot().serverInfo.lanUrls, []);
    }
  }
});

test("silent peers time out while healthy sockets can answer pings", async (t) => {
  const { hub } = fixture(t);
  const { WebSocket: Client } = await import("ws");
  const { port } = await hub.start();
  t.after(() => hub.stop());
  const sockets = [true, false].map(
    (autoPong) => new Client("ws://127.0.0.1:" + port + "/ws/node", { autoPong }),
  );
  t.after(() => sockets.forEach((socket) => socket.terminate()));
  await Promise.all(sockets.map((ws) => new Promise((resolve) => ws.once("open", resolve))));
  const pong = new Promise((resolve) => [...hub["nodeWss"]!.clients][0].once("pong", resolve));
  const closed = new Promise((resolve) => sockets[1].once("close", resolve));
  hub["probeConnections"]();
  await pong;
  hub["probeConnections"]();
  await closed;
  assert.equal(sockets[0].readyState, 1);
});
test("malformed positive acknowledgements stay uncertain", async (t) => {
  const { hub, live } = fixture(t);
  live(hub);
  hub["sendDispatchOverSocket"] = async () => ({
    nodeId: "B",
    adapterType: "codex",
    message: "broken",
    dispatched: true,
    sessionId: "   ",
  });
  const res = await hub.dispatchTask(req);
  assert.equal(res.uncertain, true);
  assert.equal(res.dispatched, false);
});

test("cold Codex registration keeps queued work until discovery finishes on the same socket", async (t) => {
  const { hub, node, load } = fixture(t);
  await hub.dispatchTask(req);
  const { WebSocket: Client } = await import("ws");
  const { port } = await hub.start();
  const ws = new Client("ws://127.0.0.1:" + port + "/ws/node");
  t.after(async () => { ws.terminate(); await hub.stop(); });
  const sends: string[] = [];
  ws.on("message", (raw) => {
    const msg = JSON.parse(String(raw));
    if (msg.type !== "dispatch_task") return;
    sends.push(msg.request.requestId);
    ws.send(JSON.stringify({ type:"dispatch_result", taskId:msg.taskId,
      result:{ nodeId:"B", adapterType:"codex", dispatched:true, sessionId:"s", message:"ok" } }));
  });
  await new Promise<void>((resolve) => ws.once("open", resolve));
  async function until(fn: () => boolean) {
    for (let i=0; i<150 && !fn(); i++) await new Promise(r=>setTimeout(r,10));
    assert.ok(fn());
  }
  const state = (codexCliStatus: string) => ({
    ...node, adapters:[{...node.adapters[0], codexCliStatus,
      capabilities:{...node.adapters[0].capabilities, l2Dispatch:codexCliStatus==="ready"}}],
  });
  ws.send(JSON.stringify({type:"hello", node:state("pending"), token:"", lastSeq:0}));
  await until(()=>hub.getClusterSnapshot().nodes[0]?.online);
  assert.equal(hub.getClusterSnapshot().deliveries[0].status, "queued");
  assert.equal(load().getClusterSnapshot().offlineQueue.length, 1);
  for (const status of ["failed","pending"]) {
    ws.send(JSON.stringify({...state(status),type:"state_sync"}));
    await until(()=>hub.getClusterSnapshot().nodes[0].adapters[0].codexCliStatus===status);
    assert.equal(hub.getClusterSnapshot().deliveries[0].status,"queued");
    assert.equal(sends.length,0);
  }
  for (let i=0;i<3;i++) ws.send(JSON.stringify({...state("ready"),type:"state_sync"}));
  await until(()=>hub.getClusterSnapshot().deliveries[0]?.status==="accepted");
  assert.deepEqual(sends,[req.requestId]);
  assert.equal(load().getClusterSnapshot().deliveries[0].sessionId,"s");
});

test("deferred discovery respects cancellation, changed policy, identity and missing CLI", async (t) => {
  for (const reason of ["cancel","policy","identity","missing","scope"]) {
    const { hub, node, live } = fixture(t);
    await hub.dispatchTask(req);
    live(hub);
    const a=node.adapters[0];
    a.codexCliStatus="pending";
    a.capabilities.l2Dispatch=false;
    let sends=0;
    hub["sendDispatchOverSocket"]=async()=>{ sends++; throw Error("unexpected dispatch"); };
    await hub["flushOfflineQueueForNode"]("B");
    assert.equal(hub.getClusterSnapshot().offlineQueue.length,1);
    if(reason==="cancel") assert.ok(hub["deliveries"].cancel(hub.getClusterSnapshot().offlineQueue[0].taskId));
    if(reason==="policy") hub["policy"].tier="observer";
    if(reason==="identity") hub["nodes"].get("B")!.hostname="other";
    if(reason==="scope") a.capabilities.workspaceDispatch=false;
    a.codexCliStatus=reason==="missing"?"missing":"ready";
    a.capabilities.l2Dispatch=reason!=="missing";
    await hub["flushOfflineQueueForNode"]("B");
    assert.equal(hub.getClusterSnapshot().deliveries[0].status,reason==="cancel"?"cancelled":"closed");
    assert.equal(sends,0);
  }
});

test("checking an old acknowledgment distinguishes missing proof, offline and a recovered exit", async (t) => {
  const {hub,live} = fixture(t);
  const {port} = await hub.start();
  t.after(()=>hub.stop());
  live(hub);
  let sends=0;
  const ack={nodeId:"B",adapterType:"codex",dispatched:true,sessionId:"s",message:"ok"};
  hub["sendDispatchOverSocket"]=async()=>{sends++;return ack};
  const task = await hub.dispatchTask(req);
  const check = async () => {
    const r=await fetch("http://127.0.0.1:"+port+"/api/deliveries/"+task.taskId+"/check",{method:"POST"});
    assert.equal(r.status,200);
    return await r.json() as {status:string,check:string,executionState?:string};
  };
  hub["nodeSockets"].delete("B");
  assert.equal((await check()).check,"offline");
  live(hub);
  hub["requestNodeRpc"]=async()=>({error:"timeout"});
  assert.equal((await check()).check,"unavailable");
  const prove=async(receipt:object)=> {
    hub["requestNodeRpc"]=async()=>({result:{attemptId:req.requestId,receipt}});
    return check();
  };
  assert.equal((await prove(ack)).check,"acknowledged");
  const execution={state:"done",endedAt:new Date().toISOString(),exitCode:0};
  const wrong=await prove({...ack,sessionId:"other",execution});
  assert.equal(wrong.executionState,undefined);
  assert.equal(wrong.check,"unavailable");
  const recovered=await prove({...ack,execution});
  assert.equal(recovered.status,"accepted");
  assert.equal(recovered.check,"recorded");
  assert.equal(recovered.executionState,"done");
  assert.equal(sends,1);
});
