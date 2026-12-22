import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync,writeFileSync,appendFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {UsageLedger} from "../../../packages/cloud-server/dist/src/usage.js";
import * as meter from "../web/src/lib/meter.ts";
import {CodexAdapter} from "../../../packages/adapters/codex/dist/index.js";

const id="21112222-1111-4444-aaaa-666677778888", at=Date.now()-5000;
function fixture(t){
 const root=mkdtempSync(join(tmpdir(),"kivo-history-"));
 const db=new UsageLedger(join(root,"hub"));
 t.after(()=>{db.close();rmSync(root,{recursive:true,force:true});});
 return {root,db};
}
const event=n=>({at:at+n,input:10,cache:40,output:5,model:"alpha"});
const start={type:"event_msg",payload:{type:"task_started"}};
const token=n=>({type:"event_msg",timestamp:new Date(at+n).toISOString(),payload:{type:"token_count",info:{
  last_token_usage:{input_tokens:50,cached_input_tokens:40,output_tokens:5},total_token_usage:{input_tokens:n*50,output_tokens:n*5}}}});
const line=v=>JSON.stringify(v)+"\n";
const batch=(rows)=>rows.map(x=>({sessionId:id,...x}));
test("incremental reader crosses large records, resumes partial lines and only emits counts",async t=>{
 const {root}=fixture(t);
 const {mkdirSync}=await import("node:fs");mkdirSync(join(root,"sessions"));
 const file=join(root,"sessions","rollout-"+id+".jsonl");
 writeFileSync(file,line({type:"turn_context",payload:{model:"alpha",cwd:"PRIVATE"}})+
  line({type:"response_item",payload:{text:"PRIVATE".repeat(410000)}})+
  Array.from({length:300},(_,i)=>line(token(i+1))).join("")+line(token(300))+line(start)+line(token(301)).slice(0,-2));
 const adapter=new CodexAdapter({codexHome:root});
 const read=adapter.openUsageReader(), events=[];
 for(let i=0;i<6;i++){const rows=await read();assert.ok(rows.length<=256);events.push(...rows);}
 assert.equal(events.length,300);assert.deepEqual(events[299],{sessionId:id,...event(300)});
 assert.doesNotMatch(JSON.stringify(events),/PRIVATE/);
 appendFileSync(file,"}\n");
 assert.deepEqual(JSON.parse(JSON.stringify(await read())),batch([{...event(301),model:undefined}]).map(({model,...e})=>e));
 assert.deepEqual(await read(),[]);
 writeFileSync(file,line(token(401)));
 assert.equal((await read())[0].at,at+401);
});
test("exact managed totals enrich once in both arrival orders, mismatches stay unknown",t=>{
 const {db}=fixture(t);
 for(const [node,match] of [["A",true],["B",true],["C",false],["D",false]]){
  const source=batch([event(1),{...event(2),model:node==="D"?"beta":"alpha"}]);
  const managed={adapterType:"codex",sessionId:node==="B"?id:"kivo",startedAt:new Date(at).toISOString(),
   usage:[{at:at+100,input:node==="C"?21:20,output:10,cache:80}],metadata:{usageThread:id,managedByKivo:true}};
  if(node==="A")db.capture("A",[managed]);
  assert.equal(db.captureHistory(node,source),true);
  db.capture(node,[managed]);db.captureHistory(node,source);
  const found=db.read(0),rows=found.rows.filter(e=>e.nodeId===node);
  assert.equal(rows.length,1);assert.equal(rows[0].model,match?"alpha":null);
  assert.equal(meter.mergeUsage(rows,source.map(e=>({...e,agent:"codex",nodeId:node})),found.turns).length,1);
 }
 db.close();assert.equal(db.read(0).rows.length,4);
 db.remove("B");assert.equal(db.read(0).rows.length,3);
});
test("history ignores forged node, unrelated metadata, excessive batches and invalid identities",t=>{
 const {db}=fixture(t);
 assert.equal(db.captureHistory("N",batch([{...event(0),nodeId:"forged",agent:"other",prompt:"PRIVATE"}])),true);
 assert.equal(db.captureHistory("N",Array(257).fill(batch([event(1)])[0])),false);
 assert.equal(db.captureHistory("N",[{sessionId:"fake",...event(2)}]),false);
 const rows=db.read(0).rows;
 assert.equal(rows.length,1);assert.equal(rows[0].nodeId,"N");assert.equal(rows[0].agent,"codex");
 assert.doesNotMatch(JSON.stringify(rows),/PRIVATE|forged/);
});
test("CSV order is reproducible across equal timestamps and reordered sources",()=>{
 const rows=[1,2,3].map(input=>({...event(0),nodeId:"A",sessionId:id,agent:"codex",input}));
 assert.equal(meter.usageCsv([...rows].sort(meter.byUsageTime),{}),meter.usageCsv([...rows].reverse().sort(meter.byUsageTime),{}));
});
