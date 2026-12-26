import test from "node:test";
import assert from "node:assert/strict";
import { planTask, deliveryBlock } from "../web/src/lib/pilotPlan.ts";

const dir = String.raw`E:\Kivo-Test\R45`;
const task = "让另一台电脑上的 Codex 在 " + dir + " 根据 sales.csv 写一份报告 report.md 并取回本机";
const codex = { installed: true, type: "codex", displayName: "Codex", capabilities: { l2Dispatch: true } };
const machine = (nodeId, displayName, overrides) => ({
  nodeId, displayName, hostname: displayName, osPlatform: "win32", online: true, adapters: [codex], ...overrides,
});
const home = machine("home", "主控");
const target = machine("worker", "Lab-PC");
const project = { name: "季度结算", node: "worker", dir, agent: "codex", origin: "live" };
const plan = (body, overrides) => planTask(body, {
  nodes: [home, target], origin: "live", projects: [], localNodeId: "home",
  pairedDevices: [], hiddenAgents: [], ...overrides,
});

test("a local draft identifies the requested PC, workspace, agent and output, not the CSV input", () => {
  assert.equal(typeof planTask, "function");
  const p = plan(task);
  assert.deepEqual([p.node, p.agent, p.dir, p.output, p.wantsCollect],
    ["worker", "codex", dir, "report.md", true]);
  assert.match(p.reason, /另一台/);
  assert.equal("access" in p || "collect" in p, false);
});
test("remote needs a known local identity and a unique target, no first-device fallback", () => {
  for (const options of [{ nodes: [home] }, { nodes: [home, target, machine("two", "Lab2")] },
    { localNodeId: undefined }, { nodes: [home, { ...target, online: false }] },
    { pairedDevices: [{ nodeId: "worker", status: "revoked" }] }]) {
    assert.equal(plan(task, options).node, "");
  }
  for (const text of ["用 Codex 写报告", "让 Lab-PC2 上的 Codex 写报告", "在主控和 Lab-PC 执行"]) {
    assert.equal(plan(text).node, "");
  }
});
test("an unavailable agent never falls back to another installed agent", () => {
  const alt = { ...codex, type: "dsh", displayName: "DSH" };
  for (const bad of [{ installed: false }, { capabilities: { l2Dispatch: false } },
    { capabilities: { l2Dispatch: true, workspaceDispatch: false } }]) {
    assert.equal(plan(task, { nodes: [home, { ...target, adapters: [{ ...codex, ...bad }, alt] }] }).agent, "");
  }
  assert.equal(plan(task, { hiddenAgents: ["codex"] }).agent, "");
  assert.equal(plan(task + " 或 DSH", { nodes: [home, { ...target, adapters: [codex, alt] }] }).agent, "");
});
test("project lookup is exact and scoped to the current origin, conflicts stay unresolved", () => {
  const p = plan("在季度结算项目生成报告", { projects: [project] });
  assert.deepEqual([p.node, p.dir, p.agent], ["worker", dir, "codex"]);
  assert.match(p.reason, /季度结算/);
  assert.equal(plan("季度结算", { projects: [{ ...project, origin: "demo" }] }).node, "");
  assert.equal(plan("季度结算", { projects: [project, { ...project, node: "home" }] }).node, "");
  assert.equal(plan("在主控执行季度结算", { projects: [project] }).node, "");
  assert.equal(plan("在季度结算项目 D:\\other 执行", { projects: [project] }).dir, "");
});
test("absolute paths respect platform, quoting, traversal and multiple locations", () => {
  assert.equal(plan('用 lab-pc 的 Codex 在 "D:\\Sales Data\\Q4" 写报告').dir, "D:\\Sales Data\\Q4");
  assert.equal(plan("在本机用 Codex 在 /tmp/demo 执行", { nodes: [{ ...home, osPlatform: "linux" }] }).dir, "/tmp/demo");
  for (const path of ["D:\\A\\..\\B", "/tmp/demo", "D:\\A 和 D:\\B", "D:\\", "D:\\A\\input.csv"]) {
    assert.equal(plan("在 Lab-PC 用 Codex 在 " + path + " 执行").dir, "");
  }
});
test("only explicit unambiguous outputs are proposed, and negated collection stays off", () => {
  assert.equal(plan("根据 sales.csv 生成 reports/summary.md，不要取回").output, "reports/summary.md");
  assert.equal(plan("生成 report.md 不要取回").wantsCollect, false);
  for (const text of ["读取 sales.csv", "根据 sales.csv 写一份报告", "生成 a.md 和 b.md", "生成 ../out.md", "生成 NUL.md", "生成 /tmp/out.md", "生成 D:\\out.md"]) {
    assert.equal(plan(text).output, "");
  }
});
test("delivery stays blocked until explicit write, file check and requested collection", () => {
  assert.equal(typeof deliveryBlock, "function");
  const state = { codex: true, supportsAccess: true, writing: false, canCheck: false, check: "off", canCollect: true, collect: false };
  const delivery = { output: "report.md", wantsCollect: true };
  assert.match(deliveryBlock(delivery, state), /工作区写入/);
  assert.match(deliveryBlock(delivery, { ...state, supportsAccess: false }), /不支持/);
  const ready = { ...state, writing: true, canCheck: true, check: "file" };
  assert.match(deliveryBlock(delivery, { ...ready, check: "off" }), /核验/);
  assert.match(deliveryBlock(delivery, ready), /允许取回文件到本机/);
  assert.match(deliveryBlock(delivery, { ...ready, canCollect: false }), /无法取回/);
  assert.equal(deliveryBlock(delivery, { ...ready, collect: true }), "");
  assert.equal(deliveryBlock(undefined, state), "");
});

test("unquoted spaces or an incomplete folder do not propose the wrong parent", () => {
  for (const path of ["D:\\Sales Data\\Q4", "D:\\Sales?data", "D:\\A\\B:stream"]) {
    assert.equal(plan("在 Lab-PC 用 Codex 在 " + path + " 执行").dir, "");
  }
});
test("an unconfirmed identifier is not guessed from unrelated text", () => {
  assert.equal(plan("让 Ghost-PC 上的 Codex 在季度结算项目写报告", { projects: [project] }).node, "");
  assert.equal(plan("用 GhostAgent 在季度结算项目写报告", { projects: [project] }).agent, "");
  assert.equal(plan("在季度结算项目写一份报告", { projects: [project] }).agent, "codex");
  assert.equal(plan("生成 2 份报告", { nodes: [machine("2", "Lab")] }).node, "");
});
test("reject filenames containing unsafe separators and ambiguous inputs", () => {
  for (const text of ["生成 a.md和b.md", "生成报告，参照 sales.csv", "生成 a.md、b.md"]) {
    assert.equal(plan(text).output, "");
  }
});

test("unquoted Chinese continuations and ambiguous remote devices stay unresolved", () => {
  assert.equal(plan("让 Lab-PC 上的 Codex 在 D:\\销售 数据\\四季 写报告").dir, "");
  assert.equal(plan("让 Lab-PC 上的 Codex 在 D:\\销售根据 sales.csv 生成报告").dir, "");
  assert.equal(plan("让 Lab-PC 上的 Codex 在「D:\\销售 数据\\四季」写报告").dir, "D:\\销售 数据\\四季");
  assert.equal(plan("让另一台电脑上的 Codex 写报告", {
    nodes: [home, target], pairedDevices: [{ nodeId: "third", status: "allowed" }]
  }).node, "");
});

test("recommend one idle agent on the requested host, with a reason and no inferred permissions",()=>{
 const alt={...codex,type:"dsh",displayName:"DeepSeek Harness"};
 const host={...target,adapters:[alt,codex],sessions:[{adapterType:"dsh",state:"running"}]};
 const p=plan("让 Lab-PC 在 "+dir+" 执行单元测试",{nodes:[home,host]});
 assert.equal(p.agent,"codex");assert.match(p.reason,/空闲/);
 assert.equal(plan("在 Lab-PC 检查项目",{nodes:[home,{...host,sessions:[]}]}).agent,"");
 assert.equal(plan("在 Lab-PC 用 DSH 检查项目",{nodes:[home,host]}).agent,"dsh");
 assert.equal(plan("在 Lab-PC 用 NoSuchAgent 检查项目",{nodes:[home,host]}).agent,"");
 assert.equal(plan("在 Lab-PC 检查项目",{nodes:[home,host],hiddenAgents:["codex"]}).agent,"");
});
test("verified collection requires compatible capabilities, never moves a task to another device",()=>{
 const worker={...target,adapters:[codex,{...codex,type:"dsh",displayName:"DSH",capabilities:{l2Dispatch:true,artifactCheck:true,artifactCollect:true}}]};
 const opts={nodes:[home,worker],pairedDevices:[{nodeId:"worker",status:"allowed"}]};
 const p=plan("在 Lab-PC 生成 report.md 并取回",opts);
 assert.equal(plan("在 Lab-PC 生成 report.md 并取回",{...opts,controllerCollect:false}).agent,"");
 assert.equal(p.agent,"dsh");assert.equal(p.node,"worker");assert.match(p.reason,/取回/);
 const no=plan("在 Lab-PC 生成 report.md 并取回");
 assert.equal(no.agent,"");assert.equal(no.node,"worker");
 assert.equal(plan("在 Lab-PC 不要用 Codex 检查项目").agent,"");
});

test("quoted report names and natural transfer phrases keep the output separate from the source",()=>{
  for(const text of ['帮我在 Lab-PC 用 Codex 根据 sales.csv 导出“销售 汇总.md”并拿回来',
    '在 Lab-PC 上生成报告，文件名为「销售 汇总.md」，把它传到本机',
    '在 Lab-PC 将结果保存为 "销售 汇总.md" 并带回来']){
    const p=plan(text);
    assert.equal(p.output,"销售 汇总.md");assert.equal(p.wantsCollect,true);
  }
  assert.equal(plan("生成 report.md，不需要 帮我取回").wantsCollect,false);
  assert.equal(plan("不要生成 report.md").output,"");
  assert.equal(plan("生成 report.md 和 “销售 汇总.md”").output,"");
  assert.equal(plan("生成 “../秘密.md”").output,"");
  assert.equal(plan("生成 report.md，不用拿回来").wantsCollect,false);
});
test("negated devices and excluded agents do not create executable suggestions",()=>{
  assert.equal(plan("别在 Lab-PC 上运行 Codex").node,"");
  assert.equal(plan("在 Lab-PC 不要使用 Codex 检查").agent,"");
  assert.equal(plan("在 Lab-PC 不要让 Codex 动手").agent,"");
  assert.equal(plan("不要在另一台电脑上生成 report.md").node,"");
  assert.equal(plan("在 Lab-PC 不要 用 Codex 检查").agent,"");
});

test("R71 collection eligibility matches protocol at draft, including verify-only HTML",async()=>{
  const planner=await import("../web/src/lib/pilotPlan.ts");
  const {canCollect}=await import("../../../packages/protocol/dist/src/artifact.js");
  assert.equal(typeof planner.collectionHint,"function");
  for(const output of ["","销售 简报.md","x.pdf","assets/首页.PNG","data.XLSX","ok.docx","report.html","NUL.txt",".hidden/result.csv","a/\u202es.md","demo.exe"]){
    assert.equal(!planner.collectionHint(output),canCollect(output),output);
  }
  assert.equal(planner.draftIssue({output:"report.html",wantsCollect:false}),"");
  assert.match(planner.draftIssue({output:"report.html",wantsCollect:true}),/HTML.*取回/);
  assert.match(planner.draftIssue({output:"",wantsCollect:true}),/文件名/);
});
test("R71 explicit auto-return intent is not permission, do not infer it for negations",()=>{
  for(const phrase of ["自动取回","自动发到我这台电脑上","自动传回本机","自动保存到主控"]){
    const q=plan("让另一台电脑上的 Codex 生成「销售简报.md」，完成后"+phrase);
    assert.equal(q.wantsCollect,true,phrase);
    assert.equal(q.suggestAuto,true,phrase);
    assert.equal("autoCollect" in q,false);
    assert.equal(q.node,"worker");
    assert.equal(plan("生成 a.md，不要"+phrase).wantsCollect,false);
  }
  assert.equal(plan("生成 report.md，发给张三").wantsCollect,false);
  assert.ok(!plan("生成 report.md，手动取回").suggestAuto);
});
test("R71 visible Windows instructions work with the PowerShell 5.1 pipeline",async t=>{
  const planner=await import("../web/src/lib/pilotPlan.ts");
  assert.equal(typeof planner.windowsAdvice,"function");
  const hint=planner.windowsAdvice("win32","codex","D:\\数据","result.md","");
  assert.match(hint,/\$OutputEncoding/);
  assert.equal(planner.windowsAdvice("linux","codex","/目录","销售.md",""),"");
  assert.equal(planner.windowsAdvice("win32","codex","D:\\docs","a.md",""),"");
  assert.equal(planner.windowsAdvice("win32","codex","D:\\数据","a.md",hint),"");
  if(process.platform!=="win32")return;
  const {spawnSync}=await import("node:child_process");
  const command=hint.match(/\$OutputEncoding = \[System\.Text\.UTF8Encoding\]::new\(\$false\)/)?.[0];
  assert.ok(command);
  const result=spawnSync("powershell.exe",["-NoProfile","-NonInteractive","-Command",
    command+"\n'销售简报.md' | & '"+process.execPath.replaceAll("'","''")+"' -e \"process.stdin.pipe(process.stdout)\""],{encoding:"utf8",windowsHide:true});
  assert.equal(result.stdout.trim(),"销售简报.md");
});
