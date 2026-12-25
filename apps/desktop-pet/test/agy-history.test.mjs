import {WebSocketServer} from "ws";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {randomUUID} from "node:crypto";
import {setTimeout as wait} from "node:timers/promises";
import {AntigravityAdapter} from "@kivo/adapter-antigravity";
import {UsageLedger} from "../../../packages/cloud-server/dist/src/usage.js";
import {KivoCloudServer} from "../../../packages/cloud-server/dist/src/server.js";
import {KivoLocalDaemon} from "../../../packages/local-daemon/dist/src/daemon.js";
const start=Date.now()-100000;
const line=(i,content="PRIVATE")=>JSON.stringify({type:"PLANNER_RESPONSE",created_at:new Date(start+i).toISOString(),
 model:"Model M535",input_tokens:i,output_tokens:32,cache_read_tokens:18,content})+"\n";
function fixture(t){
 const home=fs.mkdtempSync(path.join(os.tmpdir(),"kivo-usage-"));
 t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const add=(data,id=randomUUID())=>{
  const dir=path.join(home,"brain",id,".system_generated","logs");
  fs.mkdirSync(dir,{recursive:true});
  const p=path.join(dir,"transcript.jsonl");fs.writeFileSync(p,data);
  fs.writeFileSync(path.join(dir,"transcript_full.jsonl"),line(999));return {p,id};
 };
 const adapter=new AntigravityAdapter({appDataDir:home});
 return {home,add,adapter};
}
async function drain(read,n=16){
 const rows=[];for(let i=0;i<n;i++){const batch=await read();assert.ok(batch.length<=256);rows.push(...batch)}
 return rows;
}
test("R117C backfill past six sessions, 768KiB and 64 rows without leaking prompts or counting full log twice",async t=>{
 const {adapter,add}=fixture(t);
 add(Array.from({length:667},(_,i)=>line(i,"PRIVATE".repeat(500))).join(""));
 for(let i=0;i<8;i++)add(line(i));
 add(line(900),"not-an-id");
 const read=adapter.openUsageReader(),rows=await drain(read);
 assert.equal(rows.length,675);assert.equal(new Set(rows.map(r=>r.sessionId)).size,9);
 assert.equal(rows.reduce((s,r)=>s+r.input+r.cache+r.output,0),667*333+28+675*50);
 assert.equal(rows[0].model,"Model M535");assert.doesNotMatch(JSON.stringify(rows),/PRIVATE|brain/);
 assert.deepEqual(await read(),[]);
});
test("R117C prioritizes the most recently modified transcripts during cold backfill",async t=>{
 const {adapter,add}=fixture(t);
 const older=add(line(21)),newer=add(line(22));
 fs.utimesSync(older.p,new Date(1000),new Date(1000));
 fs.utimesSync(newer.p,new Date(3000),new Date(3000));
 const rows=await adapter.openUsageReader()();
 assert.deepEqual(rows.map(x=>x.input),[22,21]);
});
test("R117C partial append, damaged line, stale record, oversize body and replacement",async t=>{
 const {adapter,add}=fixture(t);
 const {p}=add(line(-40*86400000)+"broken\n"+line(12,"大".repeat(400000))+line(13).slice(0,-5));
 const read=adapter.openUsageReader();
 assert.deepEqual((await drain(read)).map(x=>x.input),[12]);
 fs.appendFileSync(p,line(13).slice(-5));assert.deepEqual((await drain(read)).map(x=>x.input),[13]);
 fs.writeFileSync(p,line(14));assert.deepEqual((await drain(read)).map(x=>x.input),[14]);
 fs.renameSync(p,p+".old");fs.writeFileSync(p,line(15));assert.deepEqual((await drain(read)).map(x=>x.input),[15]);
});
test("R117C ledger distinguishes negotiated adapter types, replays and snapshots",t=>{
 const {home}=fixture(t),db=new UsageLedger(path.join(home,"cloud")),id=randomUUID();
 const r={sessionId:id,at:start,input:42,cache:1,output:22};
 try{
  assert.equal(db.captureHistory("A",[r],"antigravity"),true);
  db.captureHistory("A",[r],"antigravity");db.captureHistory("A",[r]);
  assert.equal(db.captureHistory("A",[r],"other"),false);
  assert.deepEqual(db.read(0).rows.map(r=>r.agent).sort(),["antigravity","codex"]);
  db.capture("A",[{sessionId:id,adapterType:"antigravity",usage:[r]}]);db.close();
  assert.equal(db.read(0).rows.length,2);
 }finally{db.close()}
});
const endpoint=a=>"http://127.0.0.1:"+a.port+"/api/usage?since=0";
async function expectRows(url,n){
 for(let i=0;i<80;i++){
  const res=await fetch(url);assert.equal(res.status,200);
  const data=await res.json();if(data.rows.length>=n){
   assert.equal(data.mode,"sqlite");assert.equal(data.rows.length,n);
   assert.ok(data.rows.every(r=>r.agent==="antigravity"&&r.nodeId==="synthetic"));
   assert.doesNotMatch(JSON.stringify(data),/PRIVATE/);return data.rows;
  }
  await wait(100);
 }
 assert.fail("backfill did not converge");
}
test("R117C real daemon + control plane backfill, direct-only restart and origin boundary",async t=>{
 const {home,adapter,add}=fixture(t);
 const {p}=add(Array.from({length:310},(_,i)=>line(i)).join(""));
 const cloud=new KivoCloudServer({host:"127.0.0.1",port:0,configFilePath:path.join(home,"cloud.json")});
 const options={port:0,nodeConfigFilePath:path.join(home,"node.json"),pollIntervalMs:0,nodeId:"synthetic"};
 let daemon;
 try{
  const ca=await cloud.start();
  const fake={type:"antigravity",listSessions:async()=>[],discover:async()=>({type:"antigravity",capabilities:{}}),
   openUsageReader:()=>adapter.openUsageReader()};
  daemon=new KivoLocalDaemon({...options,adapters:[fake],cloudUrl:"ws://127.0.0.1:"+ca.port+"/ws/node"});
  const local=endpoint(await daemon.start());
  const [a,b]=await Promise.all([expectRows(local,310),expectRows(endpoint(ca),310)]);
  assert.deepEqual(a,b);
  assert.equal((await fetch(local,{headers:{origin:"https://unrelated.invalid"}})).status,403);
  fs.appendFileSync(p,line(310));await expectRows(local,311);await expectRows(endpoint(ca),311);
  await daemon.stop();daemon=new KivoLocalDaemon(options);
  assert.equal((await expectRows(endpoint(await daemon.start()),311))[0].input,310);
 }finally{await daemon?.stop();await cloud.stop()}
});
test("R117C complete final JSON without LF is counted once, split JSON waits",async t=>{
 const {adapter,add}=fixture(t);
 const {p}=add(line(71).trimEnd());
 const read=adapter.openUsageReader();
 assert.deepEqual((await drain(read,3)).map(x=>x.input),[71]);
 fs.appendFileSync(p,"\r\n"+line(72).slice(0,-3));
 assert.deepEqual(await read(),[]);
 fs.appendFileSync(p,line(72).slice(-3));
 assert.deepEqual((await drain(read,3)).map(x=>x.input),[72]);
});

test("R117C usage reader parses planner records larger than one scan block",async t=>{
 const {adapter,add}=fixture(t);
 add(line(81,"x".repeat(9*1024*1024)));
 const read=adapter.openUsageReader();
 const rows=await drain(read,3);
 assert.equal(rows.length,1);
 assert.equal(rows[0].input,81);
});

test("R117C reader skips one pathological oversized row and resumes at the next record",async t=>{
 const {adapter,add}=fixture(t);
 add(line(82,"x".repeat(17*1024*1024))+line(83));
 const read=adapter.openUsageReader();
 const rows=await drain(read,5);
 assert.deepEqual(rows.map(x=>x.input),[83]);
});

test("R117C old control plane receives Codex only",async()=>{
 const server=new WebSocketServer({host:"127.0.0.1",port:0});
 await new Promise(r=>server.once("listening",r));
 const batches=[],opened=[],sentAt=[];
 server.on("connection",ws=>ws.on("message",raw=>{
  const msg=JSON.parse(raw.toString());
  if(msg.type==="hello")ws.send(JSON.stringify({type:"usage_ready"}));
  if(msg.type==="usage_history"){
    batches.push(msg);sentAt.push(Date.now());ws.send(JSON.stringify({type:"usage_ack",seq:msg.seq}));
  }
 }));
 const adapters=["antigravity","codex"].map(type=>({type,discover:async()=>({type,capabilities:{}}),listSessions:async()=>[],
   openUsageReader(){opened.push(type);return async()=>[{sessionId:randomUUID(),at:start,input:7,output:1}]}}));
 const d=new KivoLocalDaemon({port:0,pollIntervalMs:0,adapters,cloudUrl:"ws://127.0.0.1:"+server.address().port+"/ws/node"});
 try{
  await d.start();for(let i=0;i<80&&batches.length<2;i++)await wait(30);
  assert.deepEqual(opened,["codex"]);assert.ok(batches.length&&batches.every(b=>b.adapter==="codex"));
  assert.ok(sentAt.length>=2&&sentAt[1]-sentAt[0]<850,"ACK-driven history pump should not wait for the 1s interval");
 }finally{await d.stop();for(const ws of server.clients)ws.terminate();await new Promise(r=>server.close(r))}
});

test("R117C CLI totals and transcript join only on complete per-turn evidence in either arrival order",t=>{
 const {home}=fixture(t),db=new UsageLedger(path.join(home,"join")),sessionId=randomUUID();
 const row=(i,input)=>({sessionId,at:start+i,input,cache:10,output:5});
 const session={adapterType:"antigravity",sessionId,metadata:{source:"agy-cli"},
   usage:[{...row(5,60),cache:20,output:10,turnStart:start+1}]};
 try{
  for(const node of ["a","b","c"]){
   if(node==="a")db.capture(node,[session]);
   db.captureHistory(node,[row(0,75),row(2,20),row(4,node==="c"?41:40)],"antigravity");
   if(node!=="a")db.capture(node,[session]);
   const values=()=>db.read(0).rows.filter(x=>x.nodeId===node).map(x=>x.input);
   assert.deepEqual(values(),node==="c"?[60,41,20,75]:[60,75]);
   db.captureHistory(node,[row(3,70)],"antigravity");
   assert.equal(values().length,5,"late conflicting log restores raw counters");
  }
 }finally{db.close()}
});
