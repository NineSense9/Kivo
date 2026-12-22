import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {UsageLedger} from "../../../packages/cloud-server/dist/src/usage.js";
import {mergeUsage,aggregateUsage,usageCsv} from "../web/src/lib/meter.ts";
const at=Date.now()-1000, sample={at,input:154,cache:464,output:33,model:"alpha"};
const session=(usage,id="a")=>({nodeId:"forged",adapterType:"codex",sessionId:id,summary:"PRIVATE",usage});
function fixture(t){
 const root=mkdtempSync(join(tmpdir(),"kivo-meter-")),path=join(root,"hub");
 const db=new UsageLedger(path);
 t.after(()=>{db.close();rmSync(root,{recursive:true,force:true});});
 return {db,path};
}
test("ledger survives rolling windows, weaker replays, restart and deletion",{skip:+process.versions.node.split(".")[0]<22},t=>{
 const {db,path}=fixture(t);
 const events=Array.from({length:160},(_,i)=>({...sample,at:at-160+i,content:"PRIVATE"}));
 for(const i of [0,48,96])db.capture("local",[session(events.slice(i,i+64))]);
 db.capture("local",[session([{...events[0],model:undefined}])]);
 db.capture("remote",[session([events[0]])]);
 db.close();
 const again=new UsageLedger(path);
 try{
  const data=again.read(0);
  assert.equal(data.mode,"sqlite");assert.equal(data.rows.length,161);
  assert.ok(data.rows.every(e=>e.model==="alpha"));
  assert.doesNotMatch(JSON.stringify(data),/PRIVATE|forged/);
  assert.equal(again.read(at-10).rows.length,10);
  again.remove("local");assert.equal(again.read(0).rows.length,1);
 }finally{again.close();}
});
test("preserve distinct events, reject malformed and stale records, enrich model",{skip:+process.versions.node.split(".")[0]<22},t=>{
 const {db}=fixture(t);
 db.capture("n",[session([{...sample,model:undefined},{...sample,output:65},{...sample,input:"1"},{...sample,at:at-32*86400000}])]);
 db.capture("n",[session([sample])]);
 const result=db.read(0);
 assert.equal(result.rows.length,2);
 assert.ok(result.rows.every(e=>e.model==="alpha"));
});
test("managed turn supersedes overlapping native events without erasing earlier turns",{skip:+process.versions.node.split(".")[0]<22},t=>{
 const {db}=fixture(t);
 const source=session([sample,{...sample,at:at-10000}]);
 db.capture("n",[source]);
 db.capture("n",[{...session([{...sample,at:at+100}],"managed"),metadata:{managedByKivo:true,usageThread:"a"},startedAt:new Date(at-500).toISOString()}]);
 db.capture("n",[source]);
 assert.deepEqual(db.read(0).rows.map(x=>x.at),[at+100,at-10000]);
});
test("storage unavailable falls back to snapshots",t=>{
 const {db,path}=fixture(t);
 writeFileSync(path+".usage.sqlite","not sqlite");
 db.capture("n",[session([sample])]);
 assert.equal(db.read(0).mode,"snapshot");
 assert.equal(new UsageLedger().read(0).mode,"snapshot");
});
test("same sample in history and live stream counts once, CSV preserves missing model and exact counts",()=>{
 const e={...sample,nodeId:"n",agent:"codex",sessionId:"a"};
 const rows=mergeUsage([e],[{...e,model:undefined},{...e,at:at-1,model:undefined}]);
 assert.equal(rows.length,2);assert.equal(aggregateUsage(rows,{}).tokens,1302);
 const csv=usageCsv(rows,{});
 assert.match(csv,/,alpha,154,464,33,/);assert.match(csv,/,unreported,/);
 assert.doesNotMatch(usageCsv([{...e,model:"=1+1"}],{}),/=1/);
});

test("Codex model comes from preceding context or an identical event, never a later turn",async()=>{
 const {parseCodexRollout}=await import("../../../packages/adapters/codex/dist/rollout.js");
 const token=n=>({type:"event_msg",timestamp:new Date(at+n).toISOString(),payload:{type:"token_count",
   info:{last_token_usage:{input_tokens:618,cached_input_tokens:464,output_tokens:33},
   total_token_usage:{input_tokens:6000+n,output_tokens:300+n}}}});
 const context=model=>({type:"turn_context",payload:{model}});
 const parse=(lines,previous)=>parseCodexRollout(lines.map(x=>JSON.stringify(x)).join("\n"),{previous}).usage;
 const prior=parse([context("alpha"),token(0)]);
 assert.deepEqual(parse([token(0),token(1),context("beta"),token(2)],prior).map(e=>e.model),["alpha","alpha","beta"]);
 assert.deepEqual(parse([token(1),context("beta"),token(2)],prior).map(e=>e.model),[undefined,"beta"]);
 assert.equal(parse([token(0),{type:"event_msg",payload:{type:"task_started"}},token(1)],prior)[1].model,undefined);
 assert.equal(parse([context("model"),...Array.from({length:100},(_,i)=>token(i))]).length,100);
});
