import test from "node:test";
import assert from "node:assert/strict";
import * as p from "../web/src/lib/pilotPlan.ts";
test("active retrieval never goes to dispatch, even with ambiguous devices",()=>{
 const nodes=[{nodeId:"a",displayName:"Lab",hostname:"WIN-0U9MBD4ERIP"},{nodeId:"b",displayName:"Lab",hostname:"B"}];
 assert.deepEqual(p.pullIntent("把 WIN-0U9MBD4ERIP 上某授权目录里最新的开题报告拿过来",nodes),{nodeId:"a",query:"开题报告"});
 assert.equal(p.pullIntent("请取回 Lab 上的预算.xlsx",nodes).nodeId,"");
 assert.equal(p.pullIntent("用 Codex 生成 report.md 并取回本机",nodes),undefined);
 assert.equal(p.pullIntent("帮我把已有的 report.md 下载到主控",nodes).query,"report.md");
 assert.equal(p.pullIntent("请把 Lab 上最新的测试报告发给我",nodes).query,"测试报告");
});
test("UTF-8 is a visible, default-on suggestion, never duplicates or overrides opt-out",()=>{
 const text="只读取销售数据",name="结果.csv";
 const hint=p.windowsAdvice("win32","antigravity","",name,"run");
 assert.ok(hint.includes("$OutputEncoding"));
 assert.equal(p.reviewedPrompt(text,hint),text+"\n\n"+hint);
 assert.equal(p.reviewedPrompt(text,hint,false),text);
 assert.equal(p.reviewedPrompt(text+"\n\n"+hint,hint),text+"\n\n"+hint);
 assert.equal(p.reviewedPrompt(text,p.windowsAdvice("linux","codex","",name,text)),text);
});
