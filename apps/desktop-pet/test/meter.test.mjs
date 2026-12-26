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
test("official reference prices match supported model ids without guessing unknown models",async()=>{
 const {officialReferencePrice}=await import("../web/src/lib/meter.ts");
 assert.deepEqual(officialReferencePrice("gemini-3.1-pro-preview"),[2,0.2,12]);
 assert.deepEqual(officialReferencePrice("gpt-6.3-astra"),[8,0.4,40]);
 assert.deepEqual(officialReferencePrice("deepseek-v4.1-flash"),[0.3,0.006,1.2]);
 assert.deepEqual(officialReferencePrice("claude-sonnet-5-5-high"),[2,0.1,10]);
 assert.deepEqual(officialReferencePrice("qwen3.8-27b"),[0.424,0.085,1.696]);
 assert.equal(officialReferencePrice("custom-local-model"),undefined);
});
test("date boundaries use local time and sum buckets once",async()=>{
 const {bucketUsage}=await import("../web/src/lib/meter.ts");
 const now=new Date(2026,11,22,10,15),day=new Date(2026,11,22).valueOf();
 const data=[day-1,day,day+3600000,+now+1000].map(at=>({at,input:2,cache:8,output:5}));
 const today=bucketUsage(data,1,+now),week=bucketUsage(data,7,+now);
 assert.equal(today.length,11);assert.equal(today.flat().length,2);
 assert.equal(today[0].length,1);assert.equal(week.length,7);assert.equal(week.flat().length,3);
});

test("reference price presets expose source and caveats for each provider",async()=>{
 const {officialReferencePriceInfo}=await import("../web/src/lib/meter.ts");
 for (const model of ["gemini-2.5-flash-lite","gpt-4.1","deepseek-flash","claude-sonnet-4-5","qwen-plus"]) {
   const info=officialReferencePriceInfo(model);
   assert.ok(info, model+" should have a preset");
   assert.equal(info.rates.length,3);
   assert.ok(info.sourceUrl.startsWith("https://"));
  assert.match(info.checkedOn,/^\d{4}-\d{2}-\d{2}$/);
   assert.match(info.note,/参考|context|region|上下文|地区/i);
 }
 assert.equal(officialReferencePriceInfo("custom-local-model"),undefined);
});

test("reference price presets keep GPT-4.1 and Claude Opus model generations distinct",async()=>{
 const {officialReferencePriceInfo}=await import("../web/src/lib/meter.ts");
 assert.deepEqual(officialReferencePriceInfo("gpt-4.1")?.rates,[2,0.5,8]);
 assert.deepEqual(officialReferencePriceInfo("claude-opus-5.5")?.rates,[4,0.2,20]);
 assert.deepEqual(officialReferencePriceInfo("claude-opus-5")?.rates,[5,0.5,25]);
});

test("reference price presets never present cache-read as ordinary input",async()=>{
 const {officialReferencePriceInfo}=await import("../web/src/lib/meter.ts");
 const qwen=officialReferencePriceInfo("qwen-plus");
 assert.ok(qwen);
 assert.deepEqual(qwen.rates,[0.4,0,1.2]);
 assert.match(qwen.note,/缓存|cache/i);
 assert.match(qwen.note,/thinking/i);
});

test("Gemini Lite and DeepSeek presets match their input, cache and output columns",async()=>{
 const {officialReferencePriceInfo}=await import("../web/src/lib/meter.ts");
 assert.deepEqual(officialReferencePriceInfo("gemini-2.5-flash-lite")?.rates,[0.1,0.01,0.4]);
 assert.deepEqual(officialReferencePriceInfo("deepseek-flash")?.rates,[0.3,0.006,1.2]);
 assert.match(officialReferencePriceInfo("deepseek-flash")?.note??"",/峰时/);
});


test("Antigravity Gemini 4 and Codex 6.1 presets match real local model ids and bulk fill preserves overrides",async()=>{
 const {officialReferencePriceInfo,fillOfficialReferencePrices,priceKey}=await import("../web/src/lib/meter.ts");
 assert.deepEqual(officialReferencePriceInfo("gemini-4-neon-xhigh")?.rates,[2,0.2,12]);
 assert.deepEqual(officialReferencePriceInfo("gemini-4-carbon-high")?.rates,[3,0.3,15]);
 assert.deepEqual(officialReferencePriceInfo("gemini-4-hydrogen-tiered-high")?.rates,[0.5,0.05,3]);
 assert.deepEqual(officialReferencePriceInfo("gpt-6.1-sol")?.rates,[1.5,0.075,7.5]);
 const existingKey=priceKey({agent:"antigravity",model:"gemini-4-neon-xhigh"});
 const res=fillOfficialReferencePrices([
   {agent:"antigravity",model:"gemini-4-neon-xhigh"},
   {agent:"antigravity",model:"gemini-4-carbon-high"},
   {agent:"codex",model:"gpt-6.3-astra"},
   {agent:"antigravity",model:"unknown-model"},
   {agent:"antigravity",model:"未上报"},
 ],{[existingKey]:[9,1,99]},false);
 assert.equal(res.added,2);
 assert.equal(res.skippedExisting,1);
 assert.deepEqual(res.unmatched,["unknown-model"]);
 assert.deepEqual(res.next[existingKey],[9,1,99]);
 assert.deepEqual(res.next[priceKey({agent:"antigravity",model:"gemini-4-carbon-high"})],[3,0.3,15]);
 assert.deepEqual(res.next[priceKey({agent:"codex",model:"gpt-6.3-astra"})],[8,0.4,40]);
});

test("resolveEffectivePrices prices known models out-of-the-box while preserving user overrides and opt-out",async()=>{
 const {resolveEffectivePrices,aggregateUsage,priceKey,officialReferencePrice}=await import("../web/src/lib/meter.ts");
 assert.deepEqual(officialReferencePrice("claude-opus-4-6"),[5,0.5,25]);
 assert.deepEqual(officialReferencePrice("deepseek-reasoner"),[1.32,0.044,3.96]);
 assert.deepEqual(officialReferencePrice("model-m535"),[2,0.2,12]);
 const rows=[
   {at,agent:"antigravity",model:"gemini-4-neon-xhigh",input:1000,cache:10000,output:500},
   {at,agent:"claude-code",model:"claude-opus-4-6",input:1000,cache:0,output:200},
 ];
 const auto=resolveEffectivePrices(rows,{},true);
 assert.equal(auto.autoModels,2);
 const summary=aggregateUsage(rows,auto.effective);
 assert.equal(summary.priced,2);
 assert.ok((summary.cost??0)>0);
 const customKey=priceKey(rows[0]);
 const overridden=resolveEffectivePrices(rows,{[customKey]:[10,1,50]},true);
 assert.deepEqual(overridden.effective[customKey],[10,1,50]);
 const disabled=resolveEffectivePrices(rows,{},false);
 assert.equal(disabled.autoModels,0);
 assert.equal(aggregateUsage(rows,disabled.effective).cost,undefined);
});
