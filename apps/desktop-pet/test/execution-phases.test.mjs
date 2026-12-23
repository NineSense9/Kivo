import {test} from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {ManagedRuns,terminalSessions,cleanExecution} from "@kivo/protocol";
import {codexEvent} from "../../../packages/adapters/codex/dist/events.js";
import * as tasks from "../web/src/lib/taskRows.ts";
const fixture=async delay=>{
  const send=(type,item)=>console.log(JSON.stringify({type,item,thread_id:"fixture"}));
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  send("thread.started");await sleep(30);send("turn.started");
  await sleep(delay);send("item.completed",{type:"agent_message",id:"initial",text:"private"});
  for(const id of ["a","b"]){
    if(id==="b")await sleep(delay);
    const item={type:"command_execution",id,command:"private"};
    send("item.started",item);await sleep(50);
    send("item.completed",{...item,exit_code:id==="a"?1:0});
  }
  (await import("node:fs")).writeFileSync("out.txt","done");
  send("turn.completed");await sleep(80);
};
test("managed command spans, first output, verification and real close are independently measured",async t=>{
 const runs=new ManagedRuns("codex"),raw=[];
 for(let i=0;i<(process.env.PHASE_BENCH?6:1);i++){
   const dir=fs.mkdtempSync(path.join(os.tmpdir(),"Kivo-R87-"));
   t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
   const requestId="r"+i,delay=i%2?350:90;
   const frames=[];
   const r=await runs.launch({nodeId:"B",requestId,adapterType:"codex",prompt:"private",workspacePath:dir,codexSandbox:"workspace-write",artifact:{output:"out.txt"}},requestId,process.execPath,["-e","("+fixture+")("+delay+")"],dir,{
     structured:true,onLine:codexEvent,onProgress:s=>frames.push(s)
   });
   await once(r.child,"close");
   const proof=terminalSessions("B",runs.snapshots("B")).get(requestId).execution;
   console.log(JSON.stringify({delay,proof}));
   assert.equal(proof.artifact.status,"verified");
   assert.ok(proof.firstOutputAt<=proof.threadReadyAt);
   assert.ok(proof.turnEndedAt<=proof.processExitedAt&&proof.processExitedAt<=proof.endedAt&&proof.endedAt<=proof.verifiedAt);
   assert.equal(proof.toolSpans.length,2);
   assert.ok(proof.toolSpans[1].gapMs>=delay-25);
   assert.equal(proof.toolSpans[0].kind,"command");
   assert.equal(proof.toolSpans[0].failed,true);
   assert.doesNotMatch(JSON.stringify(proof),/private/);
   assert.ok(frames.some(s=>s.metadata.toolSpans?.some(x=>!x.endedAt)));
   assert.ok(frames.every(s=>!terminalSessions("B",[s]).size));
   assert.equal(tasks.stageDurations(proof).find(x=>x.label==="命令间等待").ms,proof.toolSpans[1].gapMs);
   raw.push({delay,proof,firstMs:Date.parse(proof.firstMessageAt)-Date.parse(proof.responseStartedAt),gapMs:proof.toolSpans[1].gapMs});
 }
 if(process.env.PHASE_BENCH){
   fs.writeFileSync(path.join(process.env.TRACE_DIR,"timings.json"),JSON.stringify(raw,null,2),{flag:"wx"});
   for(const key of ["firstMs","gapMs"]){
     const median=d=>raw.filter(x=>x.delay===d).map(x=>x[key]).sort((a,b)=>a-b)[1];
     assert.ok(median(350)-median(90)>150);
   }
 }
});
test("receipts project only ordered tool intervals, ignore provided gap and payload",()=>{
 const at=i=>new Date(1700000000000+i).toISOString();
 const proof=cleanExecution({startedAt:at(0),endedAt:at(1000),state:"done",exitCode:0,verifiedAt:at(-10),toolSpans:[
  {kind:"command",startedAt:at(100),endedAt:at(300),command:"private"},
  {kind:"command",startedAt:at(200),endedAt:at(400),gapMs:99},
  {kind:"command",startedAt:at(800),endedAt:at(900),gapMs:1000},
  {kind:"other",startedAt:at(800),endedAt:at(1)}
 ]});
 assert.deepEqual(proof.toolSpans?.map(x=>x.gapMs),[undefined,0,400]);
 assert.equal(proof.verifiedAt,undefined);assert.doesNotMatch(JSON.stringify(proof),/private/);
});
