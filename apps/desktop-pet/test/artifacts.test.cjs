const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const protocol = () => import("@kivo/protocol");
const rule = {output:"输出.bin",source:"source.bin"};
const request = {adapterType:"codex", nodeId:"B", requestId:"t", codexSandbox:"workspace-write", artifact:rule, prompt:"copy"};
test("a truncated Codex event stream cannot certify a successful run even with exit zero",async()=>{
  const {ManagedRuns,terminalSessions}=await protocol();
  const {codexEvent}=await import("../../../packages/adapters/codex/dist/events.js");
  const m=new ManagedRuns("codex");
  const r=await m.launch({...request,artifact:undefined},"s",process.execPath,
    ["-e","console.log(JSON.stringify({type:'thread.started',thread_id:'truncated'}))"],process.cwd(),{structured:true,onLine:codexEvent});
  if(r.child) await new Promise(resolve=>r.child.once("close",resolve));
  const proof=terminalSessions("B",m.snapshots("B")).get("t").execution;
  assert.equal(proof.exitCode,0);
  assert.equal(proof.state,"error");
  assert.equal(proof.failure,"incomplete");
});
test("a result for a different rule never certifies a delivery",async()=>{
  const {Deliveries}=await import("../../../packages/cloud-server/dist/src/deliveries.js");
  const {artifactKey}=await protocol();
  const list=new Deliveries();
  list.resolve(list.add(request,"host",true),{...request,dispatched:true,sessionId:"s",execution:{
    state:"done",exitCode:0,endedAt:new Date().toISOString(),artifact:{status:"verified",bytes:3,sha256:"f".repeat(64),ruleHash:artifactKey({output:"other.bin"})}
  }});
  assert.equal(list.list()[0].execution.artifact,undefined);
});
function dir(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"kivo-check-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:3}));
  fs.writeFileSync(path.join(root,rule.source),Buffer.from([255,0,7]));
  return root;
}
test("file checks bind a fresh change to the original source, not the agent reply",async t=>{
  const {prepareArtifact}=await protocol(),cwd=dir(t);
  const check=prepareArtifact({...request,workspacePath:cwd},cwd);
  const dest=path.join(cwd,rule.output),src=path.join(cwd,rule.source);
  assert.equal(check().status,"missing");
  fs.writeFileSync(dest,"");
  assert.equal(check().status,"empty");
  fs.writeFileSync(dest,"abc");
  assert.equal(check().status,"mismatch");
  fs.copyFileSync(src,dest);
  assert.equal(check().status,"verified");
  assert.equal(check().bytes,3);
  assert.equal(prepareArtifact({...request,workspacePath:cwd},cwd)().status,"unchanged");
  fs.writeFileSync(src,"other");
  fs.copyFileSync(src,dest);
  assert.equal(check().status,"source_changed");
});
test("reject path escapes, aliases, roots, sessions, missing inputs and links",async t=>{
  const {prepareArtifact,validateSandbox}=await protocol(),cwd=dir(t),outside=dir(t);
  const req={...request,workspacePath:cwd};
  for(const output of ["", "C:\\a", "/a", "../a", "dir\\..\\a", "dir/./b", "file:ads", "file.", "foo /a", "con.txt", "a\nb", "SOURCE.BIN", "x".repeat(241)])
    assert.throws(()=>validateSandbox({...req,artifact:{...rule,output}},true),output);
  for(const bad of [{workspacePath:path.parse(cwd).root},{sessionId:"s"},{codexSandbox:"read-only"},{artifact:null},{artifact:{...rule,more:"bad"}}])
    assert.throws(()=>validateSandbox({...req,...bad},true));
  assert.throws(()=>prepareArtifact({...req,artifact:{...rule,source:"missing"}},cwd));
  const check=prepareArtifact({...req,artifact:{output:"results/source.bin"}},cwd);
  fs.symlinkSync(outside,path.join(cwd,"results"),"junction");
  assert.equal(check().status,"unreadable");
  fs.linkSync(path.join(cwd,rule.source),path.join(cwd,rule.output));
  assert.throws(()=>prepareArtifact(req,cwd));
});
test("managed task checks the output on close, preserves a compact durable proof",async t=>{
  const {ManagedRuns,terminalSessions,cleanExecution}=await protocol(),cwd=dir(t);
  const runs=new ManagedRuns("codex");
  const run=await runs.launch({...request,workspacePath:cwd},"s",process.execPath,
    ["-e","require('fs').copyFileSync('source.bin','输出.bin')"],cwd);
  if(run.child) await new Promise(resolve=>run.child.once("close",resolve));
  const proof=terminalSessions("B",runs.snapshots("B")).get("t").execution;
  assert.equal(proof.artifact.status,"verified");
  assert.equal(proof.artifact.bytes,3);
  assert.match(proof.artifact.sha256,/^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(proof).includes(".bin"));
  assert.deepEqual(cleanExecution({...proof,artifact:{...proof.artifact,private:"secret"}}),proof);
  for(const bad of [{sha256:"x"},{bytes:0},{status:"fake"},{ruleHash:""}])
    assert.equal(cleanExecution({...proof,artifact:{...proof.artifact,...bad}}).artifact,undefined);
  assert.equal(cleanExecution({...proof,state:"error"}).artifact,undefined);
});
test("offline identity includes file expectations and older executors cannot silently ignore them",async()=>{
  const {signature,supports}=await import("../../../packages/cloud-server/dist/src/deliveries.js");
  const {fingerprint}=await import("../../../packages/local-daemon/dist/src/receipts.js");
  const capabilities={l2Dispatch:true,workspaceDispatch:true,codexSandbox:true};
  const node={adapters:[{type:"codex",installed:true,capabilities}]};
  assert.equal(supports(node,request),false);
  capabilities.artifactCheck=true;
  assert.equal(supports(node,request),true);
  for(const hash of [signature,x=>fingerprint(x,"allow")]){
    assert.notEqual(hash(request),hash({...request,artifact:{output:"other"}}));
    assert.equal(hash(request),hash({...request,artifact:{source:rule.source,output:rule.output}}));
  }
});
