import {evaluatePolicy,createDefaultPolicyConfig} from "@kivo/protocol";
import test from "node:test";
import assert from "node:assert/strict";
for(const mode of ["strict","smart","turbo"])test("policy boundary "+mode,()=>{
 const p={...createDefaultPolicyConfig(),mode,workspaceWhitelist:["E:/lab"]};
 const check=(command,actionClass="cross_machine",workspacePath="E:/lab/sub")=>evaluatePolicy(p,{nodeId:"B",adapterType:"codex",actionClass,command,workspacePath}).decision;
 const ask="require_approval";
 assert.equal(check("生成销售简报"),mode==="strict"?ask:"allow");
 assert.equal(check("查看","read_logs"),"allow");
 for(const cmd of ["删除副本","发布到网站","send externally","git push","运行命令","执行任意脚本","生成报告并上传","powershell","curl x","copy && del *","生成简报，随后传给联系人","整理后清除原件","写入 ../outside"])
   assert.equal(check(cmd),mode==="turbo"?"allow":ask,cmd);
 for(const path of ["E:/labs","E:/lab/../other","E:/lab/.. /other","E:/lab/x:stream"])assert.equal(check("copy","dispatch_task",path),mode==="turbo"?"allow":ask);
 assert.equal(check("shutdown"),"deny");
 if(mode==="smart"){p.workspaceWhitelist=[];assert.equal(check("copy"),ask)}
 p.rules=[{scopeNode:"*",scopeAgent:"*",actionClass:"*",decision:"deny"}];assert.equal(check("copy"),"deny");
});
test("quick switch changes only mode and checks each independent acknowledgement", async ()=>{
 const {savePolicyTargets}=await import("../web/src/lib/policySave.ts");
 const local=createDefaultPolicyConfig("copilot"), cloud={...local,workspaceWhitelist:["D:/cloud"],commandBlacklist:["block-private"]};
 const settings={localUrl:"http://a",cloudUrl:"http://b",cloudHeaders:{},localOnline:true,cloudOnline:true,modeOnly:true,demo:false};
 let updates=[];
 const result=await savePolicyTargets({...local,mode:"strict"},settings,async(url,init)=>{
   const change=JSON.parse(init.body);updates.push(change);
   return Response.json({...url.startsWith("http://a")?local:cloud,...change});
 });
 assert.deepEqual(updates,[{mode:"strict"},{mode:"strict"}]);
 assert.deepEqual(result,{cloud:"saved",local:"saved"});
 const stale=await savePolicyTargets({...local,mode:"strict"},settings,async()=>Response.json(cloud));
 assert.deepEqual(stale,{cloud:"failed",local:"failed"});
});
