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