import test from "node:test";
import assert from "node:assert/strict";
import {cleanExecution,validateSandbox} from "@kivo/protocol";
import {codexEvent} from "../../../packages/adapters/codex/dist/events.js";
import * as env from "../../../packages/adapters/codex/dist/env.js";
import {supports,signature} from "../../../packages/cloud-server/dist/src/deliveries.js";
const base={adapterType:"codex",workspacePath:"D:/test",prompt:"x"};
test("light mode is bound, requires explicit node support, cannot attach to existing sessions",()=>{
 const lean={...base,lean:true};
 assert.notEqual(signature(base),signature(lean));
 assert.throws(()=>validateSandbox({...lean,adapterType:"dsh"}));
 assert.throws(()=>validateSandbox({...lean,sessionId:"old"}));
 assert.throws(()=>validateSandbox({...lean,lean:"yes"}));
 assert.equal(supports({adapters:[{type:"codex",installed:true,capabilities:{l2Dispatch:true}}]},lean),false);
});
test("per-process overrides disable each MCP, never include configuration values",async()=>{
 assert.equal(typeof env.leanArgs,"function");
 const calls=[];
 const args=await env.leanArgs(async flags=>{
   calls.push(flags);
   return JSON.stringify([{name:"test_mcp",enabled:calls.length===1,transport:{token:"SENSITIVE"}}]);
 });
 assert.equal(calls.length,2);
 assert.ok(args.includes("mcp_servers.test_mcp.enabled=false"));
 assert.ok(!args.join(" ").includes("SENSITIVE"));
 await assert.rejects(env.leanArgs(async()=>JSON.stringify([{name:"bad.key",enabled:true}])));
 await assert.rejects(env.leanArgs(async()=>JSON.stringify([{name:"persist",enabled:true}])));
});
test("MCP identity is structured and raw errors, command and file details stay private",()=>{
 const startedAt=new Date().toISOString(), run={};
 for(const [id,item] of [
   ["one",{type:"command_execution",command:"SENSITIVE"}],
   ["two",{type:"file_change",changes:[]}],
   ["three",{type:"mcp_tool_call",server:"catalog",tool:"lookup",arguments:"SENSITIVE",status:"failed",error:{message:"timeout token=SENSITIVE"}}],
   ["four",{type:"mcp_tool_call",server:"sk-abcdefghijklmno",tool:"C:/SENSITIVE",status:"failed"}]
 ])for(const type of ["item.started","item.completed"])codexEvent(run,JSON.stringify({type,item:{...item,id}}));
 const proof=cleanExecution({state:"done",exitCode:0,startedAt,endedAt:new Date().toISOString(),toolSpans:run.toolSpans});
 assert.deepEqual(proof.toolSpans.map(x=>x.kind),["command","file","mcp","mcp"]);
 assert.equal(proof.toolSpans[2].name,"catalog/lookup");
 assert.equal(proof.toolSpans[2].reason,"timeout");
 assert.doesNotMatch(JSON.stringify([run.steps,proof]),/SENSITIVE|sk-/);
});
