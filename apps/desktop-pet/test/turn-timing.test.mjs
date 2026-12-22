import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { ManagedRuns, sessionBlocker, terminalSessions } from "@kivo/protocol";
import { codexEvent } from "../../../packages/adapters/codex/dist/events.js";
import { claudeEvent } from "../../../packages/adapters/claude-code/dist/src/events.js";
import * as tasks from "../web/src/lib/taskRows.ts";

const reply = {type:"item.completed",item:{type:"agent_message",id:"reply",text:"样例回复"}};
const done = {type:"turn.completed"};
const result = {type:"result",subtype:"success",is_error:false,result:"样例回复"};
const node = (session) => ({nodeId:"A",online:true,sessions:[session],pendingApprovals:[]});
const row = (session) => tasks.taskRows([node(session)],[],[])[0];

// Observe each real JSONL event before the fixture exits. No provider, network or credentials.
async function replay(adapterType, events, exitCode=0) {
  const parse = adapterType === "codex" ? codexEvent : claudeEvent;
  const runs = new ManagedRuns(adapterType);
  const frames = [];
  const script = 'for(const e of '+JSON.stringify(events)+') console.log(JSON.stringify(e));' +
    'setTimeout(()=>{process.exitCode='+exitCode+'},150)';
  const run = await runs.launch({adapterType,requestId:"r",prompt:"private"}, "s", process.execPath,
    ["-e",script], process.cwd(), {structured:true, onLine(r,line) {
      parse(r,line);
      const [s] = runs.snapshots("A");
      frames.push({s, phase:row(s).phase, active:runs.active, blocker:sessionBlocker(node(s)),
        receipts:terminalSessions("A",[s]).size, step:runs.detail("A","s").currentStep});
    }});
  await once(run.child, "close");
  const [s] = runs.snapshots("A");
  assert.equal(sessionBlocker(node(s)),null);
  return {frames,s,proof:terminalSessions("A",[s]).get("r").execution};
}

for (const [agent,events] of [
  ["codex",[reply,done]],
  ["claude-code",[{type:"assistant",message:{content:[{type:"text",text:"private"}]}},result]],
]) test(agent+" requires an explicit terminal event and keeps the update lock until close", async t => {
  const {frames:[early,terminal],s,proof} = await replay(agent,events);
  assert.equal(early.phase,"running");
  assert.equal(early.s.metadata.turnEndedAt,undefined);
  assert.equal(terminal.phase,"finishing");
  assert.equal(tasks.bucket(terminal.phase),"live");
  assert.equal(terminal.s.state,"running");
  assert.equal(terminal.s.summary,"样例回复");
  assert.match(terminal.step,/已回复.*等待 CLI 退出/);
  assert.equal(terminal.s.currentStep,terminal.step);
  assert.ok(terminal.active && terminal.blocker && terminal.s.pid);
  assert.equal(terminal.receipts,0);
  assert.equal(proof.state,"done");
  assert.equal(s.currentStep,"样例回复");
  assert.equal(s.metadata.turnEndedAt,terminal.s.metadata.turnEndedAt);
  assert.ok(s.metadata.replyAt <= s.metadata.turnEndedAt && s.metadata.turnEndedAt <= s.metadata.endedAt);
  assert.doesNotMatch(JSON.stringify(proof),/样例回复|private/);
  t.diagnostic(JSON.stringify({agent,reply:s.metadata.replyAt,terminal:s.metadata.turnEndedAt,
    close:s.metadata.endedAt,waitMs:Date.parse(s.metadata.endedAt)-Date.parse(s.metadata.turnEndedAt)}));
});

test("nonzero exit, failed turn and a new unfinished turn override previous responses",async()=>{
  const late = await replay("codex",[reply,done],7);
  assert.equal(late.proof.failure,"exit");
  for (const [agent,event] of [["codex",{type:"turn.failed"}],["claude-code",{...result,is_error:true}]]) {
    const fail = await replay(agent,[event]);
    assert.match(fail.frames[0].step,/失败.*等待 CLI 退出/);
    assert.equal(fail.proof.failure,"turn");
  }
  const again = await replay("codex",[reply,done,{type:"turn.started"}]);
  assert.equal(again.frames.at(-1).phase,"running");
  assert.equal(again.proof.failure,"incomplete");
  const tool = {type:"item.completed",item:{type:"command_execution",id:"tool",exit_code:0}};
  const after = await replay("codex",[reply,tool,done]);
  assert.equal(after.s.metadata.replyAt,undefined);
  assert.doesNotMatch(after.frames.at(-1).step,/已回复/);
});

test("elapsed times freeze at close, ignore invalid metadata and stay conservative offline",()=>{
  const s = {nodeId:"A",adapterType:"codex",sessionId:"s",state:"running",
    startedAt:"2026-12-22T05:12:37.021Z",metadata:{managedByKivo:true,replyAt:"2026-12-22T05:13:24.227Z",
      turnEndedAt:"2026-12-22T05:13:25.227Z",canStop:true,runId:"id"}};
  const end = "2026-12-22T05:13:38.726Z";
  assert.equal(row(s).phase,"finishing");
  assert.equal(row(s).stopId,"id");
  assert.equal(tasks.taskRows([{...node(s),online:false}],[],[])[0].phase,"unknown");
  const patch = props => ({...s,metadata:{...s.metadata,...props}});
  assert.equal(row(patch({stopRequested:true})).phase,"stopping");
  assert.equal(row(patch({managedByKivo:false})).phase,"observed");
  assert.equal(row(patch({turnEndedAt:"bad"})).phase,"running");
  assert.equal(tasks.turnTiming(s,Date.parse(end)).waitMs,13499);
  const closed = {...patch({endedAt:end}),state:"done"};
  assert.equal(row(closed).phase,"done");
  assert.equal(tasks.turnTiming(closed,Date.parse(end)+19000).replyToExitMs,14499);
  assert.equal(tasks.turnTiming(closed,Date.parse(end)+19000).waitMs,13499);
});

test("new work invalidates an earlier terminal event even if the process later exits zero",async()=>{
  const codex = await replay("codex",[reply,done,{type:"item.completed",item:{type:"agent_message",text:"新进度",id:"next"}}]);
  assert.equal(codex.frames.at(-1).phase,"running");
  assert.equal(codex.proof.failure,"incomplete");
  const claude = await replay("claude-code",[result,{type:"assistant",message:{content:[{type:"text",text:"新进度"}]}}]);
  assert.equal(claude.frames.at(-1).phase,"running");
  assert.equal(claude.proof.failure,"incomplete");
});

test("the CLI may exit before inherited output closes, without releasing the update lock or verifying early", async t=>{
  const runs=new ManagedRuns("codex");
  const script=`const child=require("node:child_process").spawn(process.execPath,["-e","setTimeout(()=>{},380)"],{windowsHide:true,stdio:["ignore",1,2]});
    child.unref();console.log(JSON.stringify(${JSON.stringify(reply)}));console.log(JSON.stringify(${JSON.stringify(done)}));
    setTimeout(()=>process.exit(0),80)`;
  const run=await runs.launch({adapterType:"codex",requestId:"r",prompt:"test"},"s",process.execPath,
    ["-e",script],process.cwd(),{structured:true,onLine:codexEvent});
  const closed=once(run.child,"close");
  const s=await new Promise(resolve=>run.child.once("exit",()=>resolve(runs.snapshots("A")[0])));
  await closed;
  const [final]=runs.snapshots("A");
  assert.ok(s.metadata.processExitedAt);
  assert.equal(s.metadata.canStop,false);
  assert.equal(s.metadata.endedAt,undefined);
  assert.ok(sessionBlocker(node(s)));
  assert.equal(terminalSessions("A",[s]).size,0);
  assert.match(s.currentStep,/输出流/);
  const timing=tasks.turnTiming(final);
  assert.ok(timing.drainMs>=0);
  assert.equal(timing.processWaitMs+timing.drainMs,timing.waitMs);
  // Windows may close inherited handles immediately. Inject a delayed close on the host clock too.
  const later={...final,metadata:{...final.metadata,endedAt:new Date(Date.parse(s.metadata.processExitedAt)+754).toISOString()}};
  assert.equal(tasks.turnTiming(later).drainMs,754);
  assert.match(tasks.turnDuration(tasks.turnTiming(later)),/输出流/);
  assert.equal(final.state,"done");assert.equal(sessionBlocker(node(final)),null);
  t.diagnostic(JSON.stringify(timing));
});
test("only a validated structured model identifier labels the executed turn",()=>{
 const run={};
 const send=model=>codexEvent(run,JSON.stringify({type:"turn.completed",model}));
 send("bad\nPRIVATE");assert.equal(run.model,undefined);
 send("gpt-6.3-astra");assert.equal(run.model,"gpt-6.3-astra");
});

test("Codex first message survives subsequent tool calls and receipt compaction",async()=>{
  const {frames,s,proof}=await replay("codex",[
    {type:"thread.started",thread_id:"demo"},{type:"turn.started"},
    {type:"item.completed",item:{type:"reasoning",text:"private"}},
    {type:"item.completed",item:{type:"agent_message",id:"zero",text:"  "}},
    {type:"item.completed",item:{type:"command_execution",id:"t",exit_code:0}},
    reply,{...reply,item:{...reply.item,id:"again"}},done]);
  assert.ok(frames[0].s.metadata.threadReadyAt);
  assert.ok(frames[1].s.metadata.responseStartedAt);
  assert.equal(frames[3].s.metadata.firstMessageAt,undefined);
  assert.ok(frames[4].s.metadata.firstToolAt);
  assert.equal(frames[4].s.metadata.firstMessageAt,undefined);
  assert.ok(frames[5].s.metadata.firstMessageAt);
  assert.equal(s.metadata.firstMessageAt,frames[5].s.metadata.firstMessageAt);
  assert.equal(proof.firstMessageAt,s.metadata.firstMessageAt);
  assert.equal(proof.firstToolAt,s.metadata.firstToolAt);
  assert.equal(proof.turnEndedAt,s.metadata.turnEndedAt);
  assert.equal(proof.processExitedAt,s.metadata.processExitedAt);
  assert.doesNotMatch(JSON.stringify(proof),/private|样例|demo/);
});
test("Codex wait hints are evidence based, not shown for offline, stopped, finished or old sessions",()=>{
  const start=Date.now()-300000,startedAt=new Date(start).toISOString();
  const s={state:"running",adapterType:"codex",pid:1,startedAt,metadata:{managedByKivo:true,progressVersion:1}};
  const hint=(patch={},dt=300000)=>tasks.runProgress({...s,metadata:{...s.metadata,...patch}},start+dt);
  assert.equal(hint().slow,true);assert.equal(hint({},5000).slow,false);
  assert.match(hint().label,/会话/);
  assert.match(hint({responseStartedAt:startedAt}).label,/首条/);
  assert.match(hint({firstToolAt:startedAt}).label,/工具/);
  for(const patch of [{turnEndedAt:startedAt},{processExitedAt:startedAt},{stopRequested:true},{progressVersion:undefined},{firstMessageAt:startedAt}])
    assert.equal(hint(patch),undefined);
  for(const state of ["offline","done","error"])assert.equal(tasks.runProgress({...s,state}),undefined);
  assert.equal(hint({},-1),undefined);
  assert.equal(tasks.runProgress({...s,pid:undefined}),undefined);
});
test("invalid timestamps do not invalidate an existing good receipt",async()=>{
  const {cleanExecution}=await import("@kivo/protocol");
  const stamp=new Date().toISOString();
  const proof=cleanExecution({state:"done",startedAt:stamp,endedAt:stamp,exitCode:0,firstMessageAt:stamp,
    firstToolAt:"private",turnEndedAt:new Date(Date.now()+5000).toISOString(),processExitedAt:new Date(0).toISOString()});
  assert.equal(proof.firstMessageAt,stamp);
  assert.equal(proof.firstToolAt,undefined);assert.equal(proof.turnEndedAt,undefined);assert.equal(proof.processExitedAt,undefined);
});

test("R71 pushes turn completion before CLI exit without unlocking updates or publishing a receipt",async()=>{
  const runs=new ManagedRuns("codex"), seen=[], closed=[];
  const script="for(const e of "+JSON.stringify([reply,done])+")console.log(JSON.stringify(e));setTimeout(()=>process.exit(7),350)";
  const run=await runs.launch({adapterType:"codex",nodeId:"A",requestId:"r",prompt:"private"},"s",process.execPath,
    ["-e",script],process.cwd(),{structured:true,onLine:codexEvent,
      onProgress:s=>seen.push({s,active:runs.active}),onSettled:s=>closed.push(s)});
  await once(run.child,"close");
  const frame=seen.find(x=>x.s.metadata.turnEndedAt);
  assert.ok(frame?.active,"must publish the turn while still running");
  assert.equal(row(frame.s).phase,"finishing");
  assert.ok(sessionBlocker(node(frame.s)));
  assert.equal(terminalSessions("A",[frame.s]).size,0);
  assert.equal(closed.length,1);
  assert.equal(closed[0].state,"error");
  assert.equal(closed[0].metadata.exitCode,7);
});
test("R71 live tool failures stay visible on the timeline while the job continues",async()=>{
  const cmd=(id,exit_code)=>({type:"item.completed",item:{id,type:"command_execution",exit_code}});
  const {frames,s,proof}=await replay("codex",[cmd("x",1),cmd("y",0),reply,done]);
  assert.match(frames[0].step,/未成功.*仍在执行/);
  assert.equal(frames[0].s.state,"running");
  assert.match(frames[1].step,/后续.*成功/);
  assert.equal(s.summary,"样例回复");
  assert.equal(proof.failedTools,1);
  assert.equal(proof.state,"done");
});
test("R71 failed step count is contextual and never marks later work as recovered without proof",()=>{
  const note=tasks.toolNote;
  assert.equal(typeof note,"function");
  assert.match(note({state:"running",metadata:{managedByKivo:true,failedTools:1,toolCalls:3}}),/仍在执行/);
  assert.match(note(undefined,{state:"done",failedTools:1,toolCalls:4,artifact:{status:"verified"}}),/1.*核验通过/);
  assert.doesNotMatch(note(undefined,{state:"done",failedTools:1,toolCalls:4}),/恢复|核验通过/);
  assert.equal(note(undefined,{state:"error",failedTools:1,toolCalls:1}),"");
  assert.equal(note({state:"running",metadata:{failedTools:1,toolCalls:2}}),"");
});

test("a final Codex reply ending in the progress hint stays verbatim",async()=>{
  const text="最后的说明未成功，任务仍在执行";
  const {s}=await replay("codex",[{...reply,item:{...reply.item,text}},done]);
  assert.equal(s.summary,text);
});
