import test from "node:test";
import assert from "node:assert/strict";
import {LocalCuaController} from "../../../packages/local-daemon/dist/src/cua.js";
import {KivoLocalDaemon} from "../../../packages/local-daemon/dist/src/daemon.js";
import {KivoCloudServer} from "../../../packages/cloud-server/dist/src/server.js";
import {runAutonomousCuaLoop} from "../../../packages/cloud-server/dist/src/cua-planner.js";
import {createDefaultPolicyConfig} from "@kivo/protocol";

const w={title:"Synthetic",hwnd:"01",pid:10,processName:"test"};
const live={desktopLocked:false,windows:[w]};
const step={stepId:"1",kind:"read_text",label:"inspect"};
const commit={...step,kind:"invoke",irreversible:true,label:"mock"};
const success={ok:true,changed:true,windowIdentityValid:true};
const fake=(action=async()=>success)=>({listWindows:async()=>live,performAction:action});
const client=executor=>new LocalCuaController({nodeId:"n",executor});
const policy={...createDefaultPolicyConfig(),mode:"strict"};
const daemon=executor=>new KivoLocalDaemon({nodeId:"n",displayName:"Synthetic",port:0,pollIntervalMs:0,initialPolicy:policy,cuaExecutor:executor});
const server=(rpc)=>Object.assign(Object.create(KivoCloudServer.prototype),{
  nodes:new Map([["n",{nodeId:"n",online:true,displayName:"Test"}]]),policy,nodeSockets:new Map([["n",{}]]),requestNodeRpc:rpc
});
const start=(cloud,hint="Synthetic")=>cloud.executeVoiceTool("start_cua_workflow",{windowTitleHint:hint,templateId:"desktop-draft-fill",draftText:"ok"});

for(const autonomous of [false,true])test("R114 stop while resolving window "+autonomous,async()=>{
  let release, actions=0;
  const c=client({...fake(async()=>{actions++;return success}),listWindows:()=>new Promise(r=>release=r)});
  const p=autonomous?c.beginAutonomousRun({...w,goal:"test"}):c.startRun({...w,steps:[step]});
  const count=c.emergencyStopAll();release(live);
  const state=await p.then(x=>x.state,e=>e.message);
  assert.equal(actions,0);assert.equal(count,1);assert.equal(c.hasActiveRun(),false);assert.match(state,/STOP|ABORT|stopped/);
});
test("R114 cloud stop while matching",async()=>{
  let release,started=false;
  const cloud=server(async(_,method)=>{if(method==="cua_windows")return new Promise(r=>release=r);if(method==="cua_start")started=true;return {result:{stopped:0}}});
  const p=start(cloud);await cloud.emergencyStopAllCua();release({result:live});await p;
  assert.equal(started,false);
});
for(const hint of ["","Synthetic"])test("R114 ambiguous or empty window hint "+hint,async()=>{
  let called=false;
  const cloud=server(async(_,method)=>{if(method==="cua_windows")return {result:{...live,windows:[w,{...w,hwnd:"02",title:"Synthetic B"}]}};
    called=true;return {result:{state:"completed"}}});
  const r=await start(cloud,hint);assert.equal(called,false);assert.equal(r.result.ok,false);
});
for(const state of ["failed","stopped","completed","waiting_commit_approval"]) test("R114 honest outcome "+state, async()=>{
  const r=await start(server(async(_,m)=>({result:m==="cua_windows"?live:{state,runId:"r"}})));
  const ok=["completed","waiting_commit_approval"].includes(state);
  assert.equal(r.result.ok,ok);assert.equal(r.notice.ok,ok);if(!ok)assert.doesNotMatch(r.notice.summary,/已完成|完成受控/);
});
test("R114 missing stop receipt stays unknown",async()=>{
  const r=await server(async()=>({error:"timeout"})).executeVoiceTool("emergency_stop_cua",{});
  assert.equal(r.notice.ok,false);assert.match(r.notice.summary,/未核实|未确认/);
});
test("R114 strict local policy before writing even if upstream is turbo",async()=>{
  let actions=0;
  const d=daemon(fake(async()=>{actions++;return success}));
  const {host,port}=await d.start();
  try{
    const res=await fetch(`http://${host}:${port}/api/cua/run`,{method:"POST",body:JSON.stringify({...w,autoCommit:true,steps:[{...step,kind:"set_value",value:"x"},{...commit,stepId:"2"}]})});
    const {run}=await res.json();assert.equal(actions,0);assert.equal(run.state,"waiting_commit_approval");
    const pending=()=>d.getNodeSnapshot().pendingApprovals.find(x=>x.status==="pending");
    const id=pending().approvalId;
    await d.resolveApproval(id,true);assert.equal(actions,1);assert.notEqual(pending().approvalId,id);
    await d.resolveApproval(id,true);assert.equal(actions,1);
    await d.resolveApproval(pending().approvalId,true);assert.equal(actions,2);
  }finally{await d.stop()}
});
test("R114 expired approval ends run",async()=>{
  const d=daemon(fake());const r=await d.cua.startRun({...w,steps:[commit]});
  const a=d.getNodeSnapshot().pendingApprovals[0];a.expiresAt=r.grant.expiresAt=new Date(0).toISOString();
  await d.resolveApproval(a.approvalId,true);
  assert.equal(a.status,"expired");assert.equal(d.cua.hasActiveRun(),false);assert.equal(r.grant.revoked,true);
});
test("R114 two approvals are not interchangeable",async()=>{
  const d=daemon(fake());const r=await d.cua.startRun({...w,steps:[commit,{...commit,stepId:"2"}]});
  const a=d.getNodeSnapshot().pendingApprovals[0];
  await d.resolveApproval(a.approvalId,true);const b=d.getNodeSnapshot().pendingApprovals.find(x=>x.status==="pending");
  assert.ok(b);assert.notEqual(b.approvalId,a.approvalId);await d.resolveApproval(b.approvalId,true);
  assert.equal(r.state,"completed");
});
test("R114 changed=false is not a verified write",async()=>{
  const r=await client(fake(async()=>({...success,changed:false}))).startRun({...w,steps:[{...step,kind:"set_value",value:"a"}]});
  assert.equal(r.state,"failed");
});
for(const which of ["budget","unknown","capture failed","malformed","done","outside","lost step","cancel"]) test("R115 planner "+which,async()=>{
 const c=client(fake());let executed=0;
 const r=await runAutonomousCuaLoop({...w,maxSteps:1,goal:"synthetic",
 beginRun:p=>c.beginAutonomousRun(p),
 capture:async()=>{if(which==="capture failed")throw Error("timeout");return {...w,controls:[],desktopLocked:false}},
 decideFn:async()=>{
   if(which==="cancel"){c.emergencyStopAll();return {done:true}}
   if(which==="done")return {done:true};
   if(which==="malformed")return {done:"false"};
   if(which==="outside")return {step:{kind:"click_point",rx:-1,ry:12,label:"x"}};
   return {step:{kind:which==="unknown"?"noop":"read_text",label:"test"}};
 },
 execStep:async p=>{executed++;if(which==="lost step")throw Error("timeout");return c.executeAutonomousStep(p.runId,p.step)},
 finishRun:p=>c.completeAutonomousRun(p.runId,p.summary,p.failed)
 });
 assert.equal(r.state,which==="done"?"completed":which==="cancel"?"stopped":"failed");
 assert.equal(executed,["budget","lost step"].includes(which)?1:0);
 assert.equal(c.hasActiveRun(),false);
});

test("R115 window changes during authorization block first input",async()=>{
 let actions=0;
 const c=client({...fake(async()=>{actions++;return success}),listWindows:async()=>({...live,windows:[{...w,title:actions?"new":w.title}]})});
 const r=await c.startRun({...w,steps:[commit]});
 actions=1;
 await c.approveCommit(r.runId,true);
 assert.equal(actions,1);assert.equal(r.state,"failed");
});
test("R115 expected readback requires affirmative comparison",async()=>{
 const r=await client(fake()).startRun({...w,steps:[{...step,expectedValue:"exact"}]});
 assert.equal(r.state,"failed");
});
test("R115 no frame before approval, wrong window, after stop or in flight",async()=>{
 let release, captures=0;
 const c=client({...fake(),captureWindow:async()=>{captures++;if(captures===1&&c.listRuns()[0].pendingCommitStep)return {};return new Promise(r=>release=r)}});
 const r=await c.beginAutonomousRun({...w,goal:"fixture",requireStartApproval:true});
 const cap=(pid=10)=>c.captureWindow(w.hwnd,pid,{runId:r.runId});
 await assert.rejects(cap());await c.approveCommit(r.runId,true);await assert.rejects(cap(11));
 assert.equal(captures,0);const p=cap();c.emergencyStopAll();release({...w,controls:[]});
 await assert.rejects(p);await assert.rejects(cap());
});

test("R114 chat cannot start from a question or invented node, body, recipient",()=>{
 const c=server(()=>{});
 const tag=(overrides={})=>"<kivo_action>"+JSON.stringify({type:"cua",nodeId:"Test",windowTitleHint:"微信",templateId:"wechat-file-transfer",draftText:"周报",...overrides})+"</kivo_action>";
 const msg="请把周报发给 Test 的微信文件传输助手";
 for (const [text,cmd] of [["微信窗口怎么使用？",tag()],[msg,tag({draftText:"other"})],[msg,tag({nodeId:"Other"})],
   [msg,tag({attachmentPath:"notes.txt"})],["请不要把周报发给 Test 的微信文件传输助手",tag()],["请把周报发给 Test 的微信好友",tag()]])
   assert.ok(!c.authorizedReply(cmd,text).includes("<kivo_action>"));
 assert.equal(c.authorizedReply(tag(),msg),tag());
});
test("R114 reject old selection before starting and reject unverifiable attachment before UI actions",async()=>{
 let actions=0;
 const c=client(fake(async()=>{actions++;return success}));
 await assert.rejects(c.startRun({...w,title:"other",steps:[step]}));
 await assert.rejects(c.startRun({...w,attachmentPath:"fixture",templateId:"wechat-file-transfer"}));
 assert.equal(actions,0);
});
test("R115 failed cloud stop when no devices confirmed",async()=>{
 const c=server(()=>{});c.nodes.clear();c.nodeSockets.clear();
 const r=await c.executeVoiceTool("emergency_stop_cua",{});
 assert.equal(r.notice.ok,false);
});

test("R114 controller waits for active desktop operation even without a pending approval",()=>{
 const hub=new KivoCloudServer({host:"127.0.0.1",port:0,configFilePath:false});
 hub.nodes.set("n",{online:true,cuaActive:true,nodeId:"n",pendingApprovals:[],sessions:[],adapters:[]});
 assert.ok(hub.updateBlocker());
 hub.nodes.get("n").cuaActive=false;
 assert.equal(hub.updateBlocker(),null);
});
test("R114 update hold does not disable stop",async()=>{
 const c =new KivoCloudServer({host:"127.0.0.1",port:0,configFilePath:false,consoleToken:"fixture",authToken:"test"});
 const d=daemon(fake());
 for (const [server,url] of [[c,"/api/cua/emergency-stop"],[d,"/api/cua/revoke"]]){
  const a=await server.start();
  try{
   assert.equal(server.updateBlocker(true),null);
   const res=await fetch("http://"+a.host+":"+a.port+url,{method:"POST",body:"{}",headers:{authorization:"Bearer fixture"}});
   assert.equal(res.status,200);
  }finally{server.releaseUpdate();await server.stop()}
 }
});

test("R115 HTTP screenshot needs a live autonomous session",async()=>{
 let frames=0;
 const d=daemon({...fake(),captureWindow:async()=>{frames++;return {...w,controls:[]}}});
 const a=await d.start();
 try{
  const r=await fetch("http://"+a.host+":"+a.port+"/api/cua/capture",{method:"POST",body:JSON.stringify(w)});
  assert.equal(frames,0);assert.ok([403,409].includes(r.status));
 }finally{await d.stop()}
});
test("R115 a stopped planner cannot reclassify completed work or run a stale action",async()=>{
 const c=client(fake());const r=await c.beginAutonomousRun({...w,goal:"demo"});
 c.completeAutonomousRun(r.runId,"finished");
 const after=await c.executeAutonomousStep(r.runId,step);
 assert.equal(after.state,"completed");
});

const hudClient=(executor,ms=1500)=>new LocalCuaController({nodeId:"n",executor,hudTimeoutMs:ms});
const turn=()=>new Promise(resolve=>setImmediate(resolve));
test("R114 first action and next action require distinct painted HUD receipts",async()=>{
  let count=0;
  const c=hudClient(fake(async()=>{count++;return success}));
  const result=c.startRun({...w,steps:[step,{...step,stepId:"2"}]});
  await turn();
  assert.equal(count,0);
  const first=c.getActiveHudSnapshot().paintId;
  assert.ok(first);
  assert.equal(c.confirmPaint("stale"),false);
  await assert.rejects(c.startRun({...w,steps:[step]}),/BUSY/);
  assert.equal(c.confirmPaint(first),true);
  await turn();
  assert.equal(count,1);
  assert.equal(c.confirmPaint(first),false);
  assert.equal(c.confirmPaint(c.getActiveHudSnapshot().paintId),true);
  assert.equal((await result).state,"completed");
  assert.equal(count,2);
});
test("R114 no HUD timeout or stop while waiting cannot issue actions",async()=>{
  for(const stop of [false,true]){
    let count=0;
    const c=hudClient(fake(async()=>{count++;return success}),stop?1500:60);
    const p=c.startRun({...w,steps:[step]});
    await turn();
    const id=c.getActiveHudSnapshot().paintId;
    if(stop)c.emergencyStopAll();
    const r=await p;
    assert.equal(count,0);assert.equal(r.state,"stopped");assert.equal(c.hasActiveRun(),false);
    assert.equal(c.confirmPaint(id),false);
    if(!stop)assert.match(r.stopReason,/悬浮/);
  }
});
test("R114 screenshot cannot precede visible HUD",async()=>{
  let frames=0;
  const c=hudClient({...fake(),captureWindow:async()=>{frames++;return {...w,snapshotId:"s"}}},70);
  const run=await c.beginAutonomousRun({...w,goal:"inspect"});
  await assert.rejects(c.captureWindow(w.hwnd,w.pid,{runId:run.runId}),/HUD/);
  assert.equal(frames,0);assert.equal(c.hasActiveRun(),false);
});
test("R114 background templates do not request foreground focus",async()=>{
  const {buildCuaWorkflowPlan}=await import("@kivo/protocol");
  for(const templateId of ["creator-publish-gate","desktop-draft-fill","wechat-file-transfer","gui-error-locator"])
    assert.equal(buildCuaWorkflowPlan({templateId}).steps[0].kind,"show_background");
});
test("R115 append without complete draft cannot automatically submit",async()=>{
  let commits=0;
  const c=client(fake(async(_h,_p,s)=>{if(s.kind==="invoke")commits++;return success}));
  const r=await c.startRun({...w,steps:[{...step,kind:"type_text",value:"append"},commit],autoCommit:true});
  assert.equal(commits,0);assert.equal(r.state,"failed");
});
