import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import {join} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {KivoCloudServer} from "../../../packages/cloud-server/dist/src/server.js";
import {KivoLocalDaemon} from "../../../packages/local-daemon/dist/src/daemon.js";
import {createDefaultPolicyConfig,prepareArtifact,ManagedRuns} from "@kivo/protocol";

async function until(fn){
  for(let i=0;i<130;i++){if(fn())return;await wait(30)}
  assert.fail("timeout: "+fn);
}
const name="销售 汇总.md", auth="test-only-controller", device="test-only-device";
async function lab(t){
  const root=fs.mkdtempSync(join(os.tmpdir(),"delivery-")), configFilePath=join(root,"hub.json"),downloadDir=join(root,"saved");
  let hub,node,port,launched=0;
  const row=id=>hub.getClusterSnapshot().deliveries.find(d=>d.requestId===id);
  async function stop(){await node?.stop();await hub?.stop()}
  t.after(async()=>{await stop();fs.rmSync(root,{recursive:true,force:true})});
  async function boot(){
    const host="127.0.0.1",initialPolicy=createDefaultPolicyConfig("autopilot"), sessions=[];
    hub=new KivoCloudServer({consoleToken:auth,requirePairing:true,host,port:0,initialPolicy,configFilePath,downloadDir});
    hub.requirePairing=true;
    hub.pairedDevices.set("B",{nodeId:"B",status:"allowed",displayName:"B",pairedAt:new Date().toISOString(),tokenHash:createHash("sha256").update(device).digest("hex")});
    port=(await hub.start()).port;
    const adapter={type:"dsh",displayName:"DSH",async discover(){return {type:"dsh",installed:true,capabilities:{l2Dispatch:true,workspaceDispatch:true,artifactCheck:true}}},
      async listSessions(){return sessions},async dispatchTask(req){
        const check=prepareArtifact(req,req.workspacePath), sessionId="s"+(++launched);
        fs.writeFileSync(join(req.workspacePath,name),req.requestId);
        const now=new Date().toISOString();
        sessions.push({nodeId:"B",sessionId,adapterType:"dsh",state:"done",title:"test",updatedAt:now,startedAt:now,metadata:{managedByKivo:true,requestId:req.requestId,endedAt:now,exitCode:0,artifact:check()}});
        return {sessionId};
      }};
    node=new KivoLocalDaemon({host,port:0,initialPolicy,pollIntervalMs:120,cloudToken:device,cloudUrl:"ws://127.0.0.1:"+port+"/ws/node",nodeId:"B",nodeConfigFilePath:join(root,"node.json"),adapters:[adapter]});
    await node.start();await until(()=>hub.getClusterSnapshot().nodes.some(n=>n.online));
  }
  async function run(id,autoCollect){
    const workspacePath=join(root,id);fs.mkdirSync(workspacePath);
    const result=await hub.dispatchTask({nodeId:"B",requestId:id,adapterType:"dsh",workspacePath,prompt:"fixture",artifact:{collect:true,output:name},autoCollect});
    assert.ok(result.requiresApproval,result.message);
    if(autoCollect)assert.match(hub.getClusterSnapshot().nodes[0].pendingApprovals.find(a=>a.approvalId===result.approvalId)?.detail??"",/自动保存/);
    await node.resolveApproval(result.approvalId,true,"ui");
    await until(()=>row(id)?.execution?.artifact?.status==="verified");
  }
  await boot();
  return {root,downloadDir,row,run,hub:()=>hub,node:()=>node,count:()=>launched,reboot:async()=>{await stop();await boot()},
    approve:(id,allow)=>node.resolveApproval(id,allow,"ui"),
    post:(id,action,token=auth)=>fetch("http://127.0.0.1:"+port+"/api/deliveries/"+row(id).taskId+"/"+action,{method:"POST",headers:{Authorization:"Bearer "+token}})};
}
test("restart invalidates access; renew uses separate approval, original receipt and no relaunch",async t=>{
  const x=await lab(t);await x.run("A");
  assert.equal((await x.post("A","file")).status,200);
  await x.reboot();assert.equal((await x.post("A","file")).status,409);
  assert.ok([401,403].includes((await x.post("A","renew","wrong")).status));
  const renew=async()=>{const r=await x.post("A","renew");assert.equal(r.status,202);return (await r.json()).approvalId};
  const first=await renew();assert.equal(await renew(),first);
  assert.equal((await x.post("A","file")).status,409);
  await x.approve(first,false);await until(()=>!x.row("A").renewalId);
  const second=await renew();assert.notEqual(first,second);
  const file=join(x.root,"A",name);
  fs.writeFileSync(file,"B");await x.approve(second,true);
  await until(()=>!x.row("A").renewalId);
  assert.equal((await x.post("A","file")).status,409);
  fs.writeFileSync(file,"A");await x.approve(await renew(),true);
  await until(()=>Date.parse(x.row("A").collectionUntil)>Date.now()+1790000);
  assert.equal(await (await x.post("A","file")).text(),"A");
  fs.writeFileSync(file,"B");assert.equal((await x.post("A","file")).status,409);
  assert.equal(x.count(),1);assert.ok(!fs.existsSync(x.downloadDir));
});
test("explicit auto save without dashboard, same names never collide and reboot never replays",async t=>{
  const x=await lab(t);
  for(const id of ["A","B"]){
    await x.run(id,true);
    await until(()=>x.row(id)?.autoSave==="saved");
    assert.equal(fs.readFileSync(join(x.downloadDir,x.row(id).taskId,name),"utf8"),id);
  }
  const saved=join(x.downloadDir,x.row("A").taskId,name);
  fs.writeFileSync(saved,"kept");await x.reboot();await wait(250);
  assert.equal(x.row("A").autoSave,"saved");assert.equal(fs.readFileSync(saved,"utf8"),"kept");
  assert.equal(x.count(),2);
});
test("managed run emits verified terminal snapshot once, only after close",async t=>{
  const dir=fs.mkdtempSync(join(os.tmpdir(),"run-"));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const runs=new ManagedRuns("dsh"),seen=[];
  await runs.launch({requestId:"run",adapterType:"dsh",prompt:"x",workspacePath:dir,nodeId:"B",artifact:{output:"a.txt"}},"id",process.execPath,["-e","setTimeout(()=>require('fs').writeFileSync('a.txt','hi'),100)"],dir,{onSettled:s=>seen.push(s)});
  assert.equal(seen.length,0);await until(()=>!runs.active);
  assert.equal(seen.length,1);assert.equal(seen[0].metadata.artifact.status,"verified");
});

test("expiry without restart, simultaneous requests, fresh approval and revoked pairing",async t=>{
  const x=await lab(t);await x.run("A");
  assert.equal((await x.post("A","renew")).status,409);
  const real=Date.now;
  t.mock.method(Date,"now",()=>real()+1801000);
  assert.equal((await x.post("A","file")).status,409);
  const responses=await Promise.all(Array.from({length:5},()=>x.post("A","renew")));
  assert.ok(responses.every(r=>[202,409].includes(r.status)));
  const ids=await Promise.all(responses.filter(r=>r.ok).map(async r=>(await r.json()).approvalId));
  assert.equal(new Set(ids).size,1);
  await x.approve(ids[0],true);await until(()=>x.row("A").collectionUntil);
  assert.equal(await (await x.post("A","file")).text(),"A");
  x.hub().pairedDevices.get("B").status="revoked";
  assert.equal((await x.post("A","file")).status,409);
  assert.equal(x.count(),1);
});
test("auto save fails closed on an occupied folder and still permits manual retrieval",async t=>{
  const x=await lab(t);
  fs.writeFileSync(x.downloadDir,"user");
  await x.run("A",true);await until(()=>x.row("A").autoSave==="failed");
  assert.equal(fs.readFileSync(x.downloadDir,"utf8"),"user");
  assert.equal(await (await x.post("A","file")).text(),"A");
  assert.equal(x.count(),1);
});
test("pre-0.5.9 receipt with no workspace digest remains renewable after both services restart",async t=>{
  const x=await lab(t);await x.run("A");
  const folder=join(x.root,"receipts-v1"), file=join(folder,fs.readdirSync(folder)[0]);
  const entry=JSON.parse(fs.readFileSync(file));
  assert.equal(entry.workspaceHash,createHash("sha256").update(join(x.root,"A")).digest("hex"));
  delete entry.workspaceHash;fs.writeFileSync(file,JSON.stringify(entry));
  await x.reboot();const response=await x.post("A","renew");assert.equal(response.status,202);
  await x.approve((await response.json()).approvalId,true);await until(()=>x.row("A").collectionUntil);
  assert.equal(await (await x.post("A","file")).text(),"A");assert.equal(x.count(),1);
});
