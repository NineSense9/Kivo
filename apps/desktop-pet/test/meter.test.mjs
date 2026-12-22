import {test} from "node:test";
import assert from "node:assert/strict";
import {parseCodexRollout} from "../../../packages/adapters/codex/dist/rollout.js";
import {parseAntigravityTranscript} from "../../../packages/adapters/antigravity/dist/src/transcript.js";
const timestamp="2026-05-02T02:00:00.000Z", at=Date.parse(timestamp);
const lines = rows=>rows.map(x=>JSON.stringify(x)).join("\n");
test("usage is per event, not cumulative or duplicated Codex totals",()=>{
 const msg={type:"event_msg",timestamp,payload:{type:"token_count",info:{
   last_token_usage:{input_tokens:100,cached_input_tokens:80,output_tokens:9},
   total_token_usage:{input_tokens:5000,output_tokens:1000}}}};
 const {usage}=parseCodexRollout(lines([{type:"turn_context",timestamp,payload:{model:"alpha",cwd:"PRIVATE"}},msg,msg]));
 assert.deepEqual(usage,[{at,input:20,cache:80,output:9,model:"alpha"}]);
 assert.equal(parseCodexRollout(lines([{...msg,timestamp:"invalid"}])).usage.length,0);
});
test("Antigravity usage never copies prompts, missing counts are not zero",()=>{
 const event={type:"PLANNER_RESPONSE",created_at:timestamp,output_tokens:13,model:"beta",content:"PRIVATE"};
 const {usage}=parseAntigravityTranscript(lines([event,{...event,step_index:2,input_tokens:12,cache_read_tokens:70}]),{running:false});
 assert.equal(usage.length,2);
 assert.equal(usage[0].input,undefined);
 assert.equal(usage[1].cache,70);
 assert.equal(usage[1].input,12);
 assert.ok(!JSON.stringify(usage).includes("PRIVATE"));
});
test("weighted cache hit and user rates use disjoint buckets, not session average",async()=>{
 const {aggregateUsage,priceKey}=await import("../web/src/lib/meter.ts");
 const row={at,agent:"A",model:"m",input:20,cache:80,output:10};
 const rows=[row,{...row,input:100,cache:0}];
 const a=aggregateUsage(rows,{[priceKey(row)]:[1,0.5,2]});
 assert.equal(a.cacheRate,0.4);assert.equal(a.tokens,220);
 assert.ok(Math.abs(a.cost-0.0002)<1e-9);
 assert.equal(aggregateUsage(rows,{}).cost,undefined);
 assert.equal(aggregateUsage([...rows,{...row,output:undefined}],{}).complete,2);
});
test("date boundaries use local time and sum buckets once",async()=>{
 const {bucketUsage}=await import("../web/src/lib/meter.ts");
 const now=new Date(2026,11,22,10,15),day=new Date(2026,11,22).valueOf();
 const data=[day-1,day,day+3600000,+now+1000].map(at=>({at,input:2,cache:8,output:5}));
 const today=bucketUsage(data,1,+now),week=bucketUsage(data,7,+now);
 assert.equal(today.length,11);assert.equal(today.flat().length,2);
 assert.equal(today[0].length,1);assert.equal(week.length,7);assert.equal(week.flat().length,3);
});
