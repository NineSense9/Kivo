import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {randomBytes,randomUUID} from "node:crypto";
import {FileRoots,FileSource} from "../../../packages/local-daemon/dist/src/source-files.js";
import {sealPull,openPull} from "@kivo/protocol";
async function setup(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"Kivo-R85-")),config=path.join(dir,"node.json"),folder=path.join(dir,"R85"),up={cloudToken:"test",cloudUrl:"ws://127.0.0.1/"};
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.mkdirSync(folder);fs.writeFileSync(config,JSON.stringify(up));fs.writeFileSync(path.join(folder,"a"),Buffer.alloc(2097152,65));
  const key=randomBytes(32).toString("base64url"),reg=new FileRoots(config),rootId=await reg.add(folder,key);
  let now=0;
  const src=new FileSource(config,()=>up,()=>now);
  const transferId="task-"+randomUUID();
  const run=(op,args)=>src.handle({op,rootId,transferId,nodeId:"B",...args});
  const search=await run("search");
  const plan=await run("plan",{searchId:search.searchId,fileRefs:[search.items[0].fileRef]});
  return {run,plan,src,key,step:ms=>now+=ms,reg,rootId,transferId};
}
const check=(name,fn)=>test(name,{skip:process.platform!=="win32"},async t=>fn(await setup(t)));
check("only an approved session can read, plan expires at exactly 180 s",async({run,plan,step})=>{
  const {planId}=plan;
  await assert.rejects(run("chunk",{planId,index:0,offset:0}),/SESSION/);
  assert.equal(plan.ttlMs,180000);
  step(180000);await assert.rejects(run("start",{planId}),/PLAN_EXPIRED/);
});
check("session binds transfer/device/root and checks continuous offset",async({run,plan,step,reg,rootId})=>{
  const {sessionId,sessionTtlMs,idleTtlMs}=await run("start",{planId:plan.planId});
  assert.ok(sessionId);assert.equal(sessionTtlMs,1800000);assert.equal(idleTtlMs,600000);
  await assert.rejects(run("start",{planId:plan.planId,transferId:"task-"+randomUUID()}),/PLAN_EXPIRED/);
  const a={sessionId,index:0,offset:0};
  for(const changes of [{transferId:"task-"+randomUUID()},{nodeId:"A"},{rootId:"x"},{offset:1048576}])
    await assert.rejects(run("chunk",{...a,...changes}),/SESSION|REVOKED|OFFSET/);
  step(181000);assert.equal((await run("chunk",a)).offset,0);
  step(100000);assert.equal((await run("chunk",a)).idleTtlMs,500000);
  await assert.rejects(run("resume",{sessionId,confirmed:1}),/OFFSET/);
  assert.equal((await run("resume",{sessionId,confirmed:1048576})).idleTtlMs,500000);
  reg.remove(rootId);await assert.rejects(run("chunk",a),/ROOT_REVOKED/);
});
check("probes do not extend idle deadline",async({run,plan,step})=>{
  const {sessionId}=await run("start",{planId:plan.planId});
  step(599999);assert.equal((await run("probe",{sessionId})).idleTtlMs,1);
  step(1);await assert.rejects(run("probe",{sessionId}),/SESSION_EXPIRED/);
});
check("nonce bound clock challenge never authorizes stale or replayed reads",async({src,key})=>{
  const send=async packet=>openPull(key,await src.receive("B",packet));
  const req={nodeId:"B",nonce:randomUUID(),kind:"clock",ts:Date.now()+240000};
  const stamp=await send(await sealPull(key,req));
  assert.equal(stamp.nonce,req.nonce);assert.ok(Math.abs(stamp.ts-Date.now())<10000);
  const payload={...req,kind:"read",nonce:randomUUID(),args:{op:"roots"},challenge:stamp.challenge,ts:stamp.ts};
  const packet=await sealPull(key,payload);await send(packet);
  await assert.rejects(send(packet),/CHANNEL/);
  await assert.rejects(send(await sealPull(key,{...payload,nonce:randomUUID()})),/CHANNEL/);
  const fresh=await send(await sealPull(key,{...req,nonce:randomUUID()}));
  await assert.rejects(send(await sealPull(key,{...payload,challenge:fresh.challenge,nonce:randomUUID(),ts:fresh.ts-61000})),/CHANNEL/);
});

check("piggyback credentials expire at 60s and cannot be consumed twice",async({src,key,step})=>{
  const send=async args=>openPull(key,await src.receive("B",await sealPull(key,{nodeId:"B",nonce:randomUUID(),...args})));
  const read=c=>send({kind:"read",challenge:c.challenge,ts:c.ts,wantNext:true,args:{op:"roots"}});
  const a=await read(await send({kind:"clock"}));
  assert.equal(a.nextChallenge?.ttlMs,60000);
  const b=await read(a.nextChallenge);
  await assert.rejects(read(a.nextChallenge),/CHANNEL/);
  step(60000);
  await assert.rejects(read(b.nextChallenge),/CHANNEL/);
});
check("old controllers do not accumulate unused challenges",async({src,key})=>{
  for(let i=0;i<70;i++){
    const send=async args=>openPull(key,await src.receive("B",await sealPull(key,{nodeId:"B",nonce:randomUUID(),...args})));
    const {challenge,ts}=await send({kind:"clock"});
    assert.equal((await send({kind:"read",challenge,ts,args:{op:"roots"}})).nextChallenge,undefined);
  }
});
