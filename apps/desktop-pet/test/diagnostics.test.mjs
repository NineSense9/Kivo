import test from "node:test";
import assert from "node:assert/strict";
import {KivoCloudServer} from "../../../packages/cloud-server/dist/src/server.js";
import {createRequire} from "node:module";
import {randomUUID} from "node:crypto";
const require=createRequire(import.meta.url);
test("unlocked loopback exports exact ledger metrics, no secrets, paths or tool contents",async t=>{
 const sentinel="SENSITIVE",consoleToken=randomUUID(),hub=new KivoCloudServer({port:0,host:"127.0.0.1",consoleToken});
 const base="http://127.0.0.1:"+(await hub.start()).port;
 t.after(()=>hub.stop());
 const now=Date.now(),sha="f".repeat(64),when=new Date(now).toISOString();
 const row={transferId:"task-"+randomUUID(),state:"received",code:sentinel,nodeId:sentinel,requestId:sentinel,planId:sentinel,
   createdAt:now-850,firstByteAt:now-700,bytesTotal:1024,bytesConfirmed:1024,
   files:[{name:sentinel,relativeDir:sentinel,sha256:sha,bytes:1024}],receipt:{at:now,secret:sentinel},
   metrics:{clockCount:1,clockMs:3.125,chunkMs:11,verifyMs:44,chunkCount:1,proofs:[{source:sha,received:sha,auth:sentinel}],privateKey:sentinel}};
 hub.pulls.ledger.rows=[row,{...row,transferId:"task-"+randomUUID(),createdAt:now-100000000}];
 hub.deliveries.list=()=>[{taskId:"task-"+randomUUID(),createdAt:when,workspacePath:sentinel,request:{prompt:sentinel},
   execution:{state:"done",startedAt:when,endedAt:when,exitCode:0,output:sentinel,toolSpans:[{kind:"mcp",startedAt:when,endedAt:when,name:"server/"+sentinel,params:sentinel}]}}];
 const get=(token=consoleToken,origin=base)=>fetch(base+"/api/v1/diagnostics",{headers:{Authorization:"Bearer "+token,Origin:origin}});
 assert.ok([401,403].includes((await get("wrong")).status));
 assert.equal((await get(consoleToken,"https://invalid.example")).status,403);
 const res=await get();assert.equal(res.status,200);
 const text=await res.text();assert.doesNotMatch(text,/SENSITIVE|cloudToken|privateKey|prompt|workspacePath|nonce|requestId|secret|authorization|process.env/i);
 assert.ok(!text.includes(consoleToken)&&!text.includes(row.transferId));
 const {transfers,tasks}=JSON.parse(text);
 assert.equal(transfers.length,1);assert.equal(tasks.length,1);
 const item=transfers[0];assert.equal(item.totalMs,850);assert.equal(item.firstMs,150);
 assert.equal(item.partial,false);assert.equal(item.clockMs,3.125);assert.equal(item.chunkMs,11);assert.equal(item.verifyMs,44);
 assert.deepEqual(item.files,[{bytes:1024,plan:sha,source:sha,received:sha}]);
 assert.equal(tasks[0].execution.toolSpans[0].kind,"mcp");
 assert.equal(hub.pulls.ledger.rows[0],row);
});
test("clear only the matching 43-character key; clipboard errors never fail an established link",()=>{
 const clear=require("../electron/file-clipboard.cjs");
 const key="A".repeat(43);let value="other";
 const clip={readText:()=>value,clear:()=>value=""};
 assert.equal(clear(clip,key),false);assert.equal(value,"other");
 assert.equal(clear(clip,"other"),false);
 value=key;assert.equal(clear(clip,key),true);assert.equal(value,"");
 assert.equal(clear({readText(){throw Error("busy")}},key),false);
});
