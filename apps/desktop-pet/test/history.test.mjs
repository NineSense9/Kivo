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

const legacyId="kivo-codex-1234abcd";
const oldReceipt={adapterType:"codex",status:"accepted",targetNodeId:"N",sessionId:legacyId,
  execution:{state:"done",exitCode:0,startedAt:new Date(at).toISOString(),endedAt:new Date(at+100).toISOString(),outputTokens:10}};
const managed={...event(100),sessionId:legacyId,model:undefined,input:20,cache:80,output:10};
const legacyRows=(more=[],events=[event(1),event(2)])=>meter.mergeUsage(
  [managed,...batch(events),...more].map(e=>({nodeId:"N",agent:"codex",...e})),[]);
test("legacy receipt overlaps only one complete native thread, preserving replay and raw counters",t=>{
  const {db}=fixture(t);
  db.capture("N",[{sessionId:legacyId,adapterType:"codex",usage:[managed]}]);
  const raw=batch([event(1),event(2)]);
  db.captureHistory("N",raw);
  for(const pass of [1,2]){
    const h=db.read(0);
    const all=meter.mergeUsage(h.rows,raw.map(e=>({...e,nodeId:"N",agent:"codex"})),h.turns);
    const view=meter.reconcileUsage(all,[oldReceipt]);
    assert.equal(view.rows.length,1);
    assert.equal(view.rows[0].model,"alpha");
    assert.equal(view.merged,1);assert.equal(view.review,0);
    assert.equal(meter.aggregateUsage(view.rows,{}).tokens,110);
    assert.equal(meter.aggregateUsage(all,{}).tokens,220);
    assert.equal(all.find(r=>r.sessionId===legacyId).model,"未上报");
    db.close();db.captureHistory("N",raw.slice().reverse());
  }
  db.captureHistory("N",batch([event(1),event(2)]).map(e=>({...e,sessionId:id.replace(/^2/,"1")})));
  const changed=meter.reconcileUsage(meter.mergeUsage(db.read(0).rows,[]),[oldReceipt]);
  assert.equal(changed.rows.length,5);assert.equal(changed.review,1);
});
test("ambiguous, partial, cross-model and concurrent evidence never removes readings",()=>{
  const alt=id.replace(/^2/,"3");
  for(const [rows,receipts] of [
    [legacyRows(),[]],[legacyRows(),[oldReceipt,oldReceipt]],
    [legacyRows(),[{...oldReceipt,targetNodeId:"X"}]],
    [legacyRows(),[{...oldReceipt,execution:{...oldReceipt.execution,outputTokens:5}}]],
    [legacyRows(),[{...oldReceipt,execution:{...oldReceipt.execution,startedAt:new Date(at+2).toISOString()}}]],
    [legacyRows([],[event(1),{...event(2),model:"beta"}]),[oldReceipt]],
    [legacyRows([],[event(1),{...event(2),cache:undefined}]),[oldReceipt]],
    [legacyRows([],[event(1),{...event(2),cache:41,input:9}]),[oldReceipt]],
    [legacyRows([],[{...event(1),cache:80,input:20,output:10}]),[oldReceipt]],
    [legacyRows([{...managed,sessionId:"kivo-codex-88880000"}]),[oldReceipt]],
    [legacyRows(batch([event(3),event(4)]).map(e=>({...e,sessionId:alt}))),[oldReceipt]],
    [legacyRows(),[oldReceipt,{...oldReceipt,sessionId:"kivo-codex-12345678"}]],
    [legacyRows([],[{...event(1),model:undefined},event(2)]),[oldReceipt]],
  ]){
    const view=meter.reconcileUsage(rows,receipts);
    assert.equal(view.merged,0);
    assert.deepEqual(view.rows.map(({reconciliation,...r})=>r),rows);
    assert.equal(view.rows.filter(r=>r.reconciliation==="review").length,view.review);
  }
});
test("keep other devices, unrelated traffic and other turns on the same thread",()=>{
  const before={...event(-1),sessionId:id};
  const rows=legacyRows([before,{...before,at:at+101},{...event(2),nodeId:"other",sessionId:id},
    {...event(3),agent:"antigravity",sessionId:id}]);
  const x=meter.reconcileUsage(rows,[oldReceipt]);
  assert.equal(x.rows.length,5);
  assert.equal(x.rows.filter(r=>r.sessionId===id).length,4);
  const truncated=meter.reconcileUsage(rows,[oldReceipt],true);
  assert.equal(truncated.review,1);assert.equal(truncated.merged,0);
  assert.deepEqual(truncated.rows.map(({reconciliation,...r})=>r),rows);
});
test("explicit linkage is authoritative even with missing model and an unrelated identical thread",t=>{
  const {db}=fixture(t);
  db.capture("N",[{sessionId:legacyId,adapterType:"codex",startedAt:oldReceipt.execution.startedAt,
    metadata:{managedByKivo:true,usageThread:"real"},usage:[managed]}]);
  db.captureHistory("N",batch([event(1),event(2)]));
  const h=db.read(0);
  const rows=meter.mergeUsage(h.rows,[{...managed,nodeId:"N",agent:"codex"}],h.turns);
  assert.equal(rows.find(r=>r.sessionId===legacyId).linked,true);
  assert.equal(meter.reconcileUsage(rows,[oldReceipt]).rows.length,3);
});

test("a query starting inside a turn keeps the original rows even if visible counters match",()=>{
  const rows=legacyRows();
  assert.equal(meter.reconcileUsage(rows,[oldReceipt],false,at+1).merged,0);
  assert.equal(meter.reconcileUsage(rows,[oldReceipt],false,at).merged,1);
});
