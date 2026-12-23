import test from "node:test";
import assert from "node:assert/strict";
import * as P from "../web/src/lib/pilotPlan.ts";
const node = nodeId=>({nodeId, displayName:"PC-"+nodeId,osPlatform:"win32", online:true,
 adapters:[{installed:true,displayName:"Codex",type:"codex",capabilities:{l2Dispatch:true,codexSandbox:true,artifactCheck:true}}]});
const nodes=[node("a"),node("b")],origin="k";
const aliases=[{node:"a",name:"主力机",origin},{node:"a",name:"实验室",origin},{node:"b",name:"副机",origin}];
const projects=[{node:"a",name:"毕设",dir:"D:\\lab",agent:"codex",origin}];
const ctx={nodes,origin,projects,aliases,hiddenAgents:[],pairedDevices:[]};
test("alias plus project resolves only in this workspace",()=>{
 for(const a of aliases)assert.equal(P.planTask("让"+a.name+"用 Codex 测试",ctx).node,a.node);
 assert.equal(P.planTask("让主力机处理毕设",ctx).dir,projects[0].dir);
 assert.equal(P.planTask("让副机处理毕设",ctx).node,"");
 assert.equal(P.planTask("主力机", {...ctx,origin:"x"}).node,"");
 assert.equal(P.planTask("主力机", {...ctx,pairedDevices:[{nodeId:"a",status:"revoked"}]}).node,"");
});
test("read intent never forwards a directory or selects ambiguous source",()=>{
 for(const name of ["主力机","毕设"])assert.deepEqual(P.pullIntent("把"+name+"最新的开题报告拿过来",nodes,ctx),{nodeId:"a",query:"开题报告"});
 assert.equal(P.pullIntent("从副机把毕设最新的简报拿回来",nodes,ctx).nodeId,"");
});
test("rank using load and quota without selecting a default",()=>{
 assert.equal(typeof P.recommend,"function");
 const order=(options,q)=>P.recommend("整理资料",{...ctx,...options},q).map(r=>r.node);
 const q={"a:codex":0.1,"b:codex":0.8};
 assert.deepEqual(order({},q),["b","a"]);
 assert.deepEqual(order({nodes:[nodes[0],{...nodes[1],sessions:[{state:"running",adapterType:"codex"}]}]},q),["a","b"]);
 assert.deepEqual(order({hiddenAgents:["codex"]},q),[]);
 assert.deepEqual(order({pairedDevices:[{nodeId:"b",status:"revoked"}]},q),["a"]);
 assert.deepEqual(order({nodes:[{...nodes[0],online:false},nodes[1]]},q),["b"]);
 assert.equal(P.planTask("整理资料",ctx).node,"");
});
test("two-stage review is a draft with approval per worker",()=>{
 assert.equal(typeof P.reviewDraft,"function");
 const h=P.reviewDraft("写报告","a","codex","d:/lab","dsh");
 assert.equal(h.autoPlan,false);assert.equal(h.approvalEach,true);
 assert.deepEqual(h.workers[1].dependsOn,[h.workers[0].workerId]);
 assert.equal(h.workers[1].workspacePath,h.workers[0].workspacePath);
 assert.equal(h.workers[1].adapterType,"dsh");
});

test("numbers never select a device, projects require an explicit authorized root",()=>{
 const selection=P.pullIntent("把最新的2份资料拿过来",[node("2")],ctx);
 assert.equal(selection.nodeId,"");
 assert.equal(P.projectRootHint("把毕设最新的开题报告拿过来",ctx),"毕设");
 assert.equal(P.projectRootHint("把主力机上的文件拿过来",ctx),"");
});
test("respect explicit agent even when the host is missing",()=>{
 const other={...nodes[0].adapters[0],type:"dsh",displayName:"DeepSeek Harness"};
 const options={...ctx,nodes:[{...nodes[0],adapters:[...nodes[0].adapters,other]}]};
 assert.deepEqual(P.recommend("让 Codex 整理资料",options).map(x=>x.agent),["codex"]);
});
