import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { KivoLocalDaemon } from "../src/daemon.js";

const req = { requestId: "A", nodeId: "test", adapterType: "codex", prompt: "private prompt fixture", workspacePath: undefined };
function setup(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kivo-receipts-"));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const calls: string[] = [];
  const make = (id="test", fail=false) => new KivoLocalDaemon({
    nodeConfigFilePath:path.join(dir,"node.json"),nodeId:id,port:0,pollIntervalMs:0,
    adapters:[{type:"codex",displayName:"fixture",listSessions:async()=>[],
      discover:async()=>({type:"codex",installed:true,running:true,displayName:"mock",
        capabilities:{l1Watch:true,l2Dispatch:true,l2Abort:true,l2Approve:false,l2FocusWindow:false}}),
      dispatchTask:async request=>{
        calls.push(request.requestId!);
        if (fail) throw Error("after effect");
        return {sessionId:"session-"+calls.length,message:request.prompt};
      }}]
  });
  return {dir,calls,make};
}

test("completed dispatch survives daemon restart without storing task text or adapter output",async t=>{
  const {make,calls,dir}=setup(t);
  const a=await make().dispatchTask(req);
  const b=await make().dispatchTask(req);
  assert.equal(b.sessionId,a.sessionId);
  assert.equal(calls.length,1);
  const files=fs.readdirSync(dir,{recursive:true,encoding:"utf8"}).filter(n=>n.endsWith(".json"));
  assert.equal(files.length,1);
  assert.ok(!fs.readFileSync(path.join(dir,files[0]),"utf8").includes(req.prompt));
});
test("a reused id with different payload stays rejected across restarts",async t=>{
  const {make,calls}=setup(t);
  await make().dispatchTask(req);
  assert.equal((await make().dispatchTask({...req,prompt:"changed"})).dispatched,false);
  assert.equal(calls.length,1);
});
test("two daemon instances cannot both accept the same attempt",async t=>{
  const {make,calls}=setup(t);
  await Promise.all([make().dispatchTask(req),make().dispatchTask(req)]);
  assert.equal(calls.length,1);
  assert.equal((await make("other").dispatchTask({...req,nodeId:"other"})).dispatched,true);
  assert.equal(calls.length,2);
});
test("a damaged receipt blocks dispatch rather than recreating the key",async t=>{
  const {make,calls,dir}=setup(t);
  await make().dispatchTask(req);
  const p=fs.readdirSync(dir,{recursive:true,encoding:"utf8"}).find(n=>n.endsWith(".json"));
  assert.ok(p);
  fs.writeFileSync(path.join(dir,p),"{");
  assert.equal((await make().dispatchTask(req)).uncertain,true);
  assert.equal(calls.length,1);
});
test("an unavailable receipt directory blocks side effects before dispatch",async t=>{
  const {make,calls,dir}=setup(t);
  const daemon=make();
  fs.rmdirSync(dir);
  fs.writeFileSync(dir,"unwritable");
  assert.equal((await daemon.dispatchTask(req)).dispatched,false);
  assert.equal(calls.length,0);
});
test("a thrown adapter outcome cannot be replayed as a fresh launch",async t=>{
  const {make,calls}=setup(t);
  assert.equal((await make("test",true).dispatchTask(req)).uncertain,true);
  assert.equal((await make().dispatchTask(req)).uncertain,true);
  assert.equal(calls.length,1);
});
for(const mode of ["approved","denied","expired","pending"]) {
  test("recover "+mode+" approval without reopening it",async t=>{
    const {make,calls}=setup(t);
    const d=make();
    if(mode==="expired")await d.updatePolicy({approvalTimeoutSec:-1});
    const a=await d.dispatchTask(req,"require_approval");
    assert.ok(a.approvalId);
    if(mode!=="pending")await d.resolveApproval(a.approvalId,mode!=="denied");
    if(mode==="pending")await d.stop();
    for(const next of mode==="pending"?[make()]:[d,make()]){
      const r=await next.dispatchTask(req,"require_approval");
      assert.equal(Boolean(r.requiresApproval),false);
      assert.equal(r.dispatched,mode==="approved");
      if(r.dispatched)assert.equal(r.sessionId,"session-1");
    }
    assert.equal(calls.length,mode==="approved"?1:0);
  });
}
test("policy changes during approval can revoke the dispatch",async t=>{
  const {make,calls}=setup(t);
  const d=make(),a=await d.dispatchTask(req,"require_approval");
  await d.updatePolicy({tier:"observer"});
  assert.equal((await d.resolveApproval(a.approvalId!,true)).approval?.status,"denied");
  assert.equal(calls.length,0);
});

test("a request addressed to another device never runs locally",async t=>{
  const {make,calls}=setup(t);
  const r=await make().dispatchTask({...req,nodeId:"another"});
  assert.equal(r.dispatched,false);
  assert.equal(r.requiresApproval,undefined);
  assert.deepEqual(calls,[]);
});
