import test from "node:test";
import assert from "node:assert/strict";
import * as rows from "../web/src/lib/taskRows.ts";
import {cleanExecution} from "@kivo/protocol";
const iso=n=>new Date(1800000000000+n).toISOString();
test("differentiate startup / silent wait / recovery / exit / close, skip missing clocks",()=>{
 const m={managedByKivo:true,approvedAt:iso(-104),threadReadyAt:iso(350),responseStartedAt:iso(800),firstMessageAt:iso(30169),firstToolAt:iso(39626),recoveredAt:iso(48000),turnEndedAt:iso(90000),processExitedAt:iso(108696),endedAt:iso(108700)};
 const proof=cleanExecution({...m,state:"done",startedAt:iso(0),exitCode:0});
 for(const key of ["approvedAt","responseStartedAt","threadReadyAt","recoveredAt"])assert.equal(proof[key],m[key]);
 assert.equal(typeof rows.stageDurations,"function");
 const out=rows.stageDurations(proof);
 assert.equal(out.find(e=>e.label==="批准至启动").ms,104);
 assert.equal(out.find(e=>e.label==="等待首条消息").ms,29369);
 assert.equal(out.find(e=>e.label==="CLI 收尾").ms,18696);
 assert.ok(!rows.stageDurations({...proof,approvedAt:iso(5)}).some(e=>e.label==="批准至启动"));
 assert.deepEqual(rows.stageDurations({}),[]);
});
