const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const protocol=()=>import("@kivo/protocol");
async function run(adapterType,events){
 const {ManagedRuns,terminalSessions}=await protocol();
 const {codexEvent}=await import("../../../packages/adapters/codex/dist/events.js");
 const onLine=adapterType==="codex"?codexEvent:(await import("../../../packages/adapters/claude-code/dist/src/events.js")).claudeEvent;
 const m=new ManagedRuns(adapterType);
 const r=await m.launch({requestId:"r",adapterType,prompt:"hidden"},"s",process.execPath,
   ["-e","for (const e of "+JSON.stringify(events)+")console.log(JSON.stringify(e))"],process.cwd(),{structured:true,onLine});
 if(r.child)await new Promise(resolve=>r.child.once("close",resolve));
 return {proof:terminalSessions("B",m.snapshots("B")).get("r").execution,s:m.snapshots("B")[0],detail:m.detail("B","s")};
}
test("Codex unfinished tools and failed file changes block a successful exit",async()=>{
 const start={type:"item.started",item:{id:"x",type:"command_execution"}};
 const finish={type:"turn.completed"};
 const done={type:"item.completed",item:{id:"z",type:"command_execution",exit_code:0}};
 assert.equal((await run("codex",[start,done,finish])).proof.failure,"incomplete");
 const bad={type:"item.completed",item:{id:"patch",type:"file_change",status:"failed"}};
 assert.equal((await run("codex",[bad,done,finish])).proof.state,"error");
});
test("Codex file summaries stay relative and restricted to live sessions",async()=>{
 const changes=["README.md",path.resolve("src/a.ts"),"../outside",".env",".git/key","README.md"].map(path=>({path,kind:"update"}));
 const a=await run("codex",[{type:"item.completed",item:{id:"x",type:"file_change",changes}},{type:"turn.completed"}]);
 assert.deepEqual(a.s.metadata.changedFiles,["README.md","src/a.ts"]);
 assert.ok(!JSON.stringify(a.proof).includes("README"));
});
test("Claude result required, failed turns and failed tool results override exit zero",async()=>{
 const event={type:"result",subtype:"success",is_error:false,result:"已完成",usage:{input_tokens:12,output_tokens:7}};
 const use={type:"assistant",message:{content:[{type:"tool_use",id:"id_1",name:"Read",input:"PRIVATE"}]}};
 const error={type:"user",message:{content:[{type:"tool_result",tool_use_id:"id_1",is_error:true,content:"PRIVATE"}]}};
 assert.equal((await run("claude-code",[use])).proof.failure,"incomplete");
 assert.equal((await run("claude-code",[{...event,is_error:true,result:"PRIVATE"}])).proof.failure,"turn");
 assert.equal((await run("claude-code",[use,error,event])).proof.failure,"tools");
 const a=await run("claude-code",[use,{...error,message:{content:[{...error.message.content[0],is_error:false}]}},event]);
 assert.equal(a.proof.state,"done");assert.equal(a.proof.toolCalls,1);assert.equal(a.proof.outputTokens,7);
 assert.equal(a.s.summary,"已完成");assert.ok(!JSON.stringify(a).includes("PRIVATE"));
});
test("collect is opt-in and changes the rule identity, excludes executables and hidden paths",async()=>{
 const {artifactKey,validateArtifact}=await protocol(),a={output:"成果.md",collect:true};
 const req={nodeId:"B",requestId:"id",workspacePath:process.cwd(),adapterType:"codex",codexSandbox:"workspace-write"};
 assert.notEqual(artifactKey(a),artifactKey({output:a.output}));
 validateArtifact({...req,artifact:a});
 for(const output of [".key.txt","secret.ps1","file.exe","a/.git/report.txt","a/\u202Eexe.txt","../a.md"])
   assert.throws(()=>validateArtifact({...req,artifact:{...a,output}}));
});
test("receiver rejects tampering, changed proof and rotation",async()=>{
 const {FileReceiver,fileRecipient}=await protocol(),hub=new FileReceiver(),buf=Buffer.from("fixture");
 const proof={status:"verified",bytes:buf.length,ruleHash:"f".repeat(64),sha256:require("node:crypto").createHash("sha256").update(buf).digest("hex")};
 const sealed=await fileRecipient(hub.address)(buf,proof.ruleHash);
 assert.ok(buf.equals(await hub.open(sealed,proof)));
 await assert.rejects(new FileReceiver().open(sealed,proof));
 await assert.rejects(hub.open(sealed,{...proof,ruleHash:"a".repeat(64)}));
 await assert.rejects(hub.open(sealed,{...proof,sha256:"0".repeat(64)}));
 await assert.rejects(hub.open(sealed.slice(0,-4)+"AB",proof));
});
test("retrieval rechecks the approved digest, size, fresh bytes and file handle",async t=>{
 const {prepareArtifact,readDeliveryFile}=await protocol();
 const root=fs.mkdtempSync(path.join(os.tmpdir(),"kivo-file-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const req={nodeId:"B",requestId:"id",workspacePath:root,adapterType:"codex",codexSandbox:"workspace-write",artifact:{output:"a.md",collect:true}};
 const check=prepareArtifact(req,root),file=path.join(root,"a.md");
 fs.writeFileSync(file,"abc");const proof=check();
 assert.equal(readDeliveryFile(root,req.artifact,proof).toString(),"abc");
 fs.writeFileSync(file,"def");
 assert.throws(()=>readDeliveryFile(root,req.artifact,proof));
 fs.writeFileSync(file,Buffer.alloc(4*1024*1024+1));
 assert.throws(()=>readDeliveryFile(root,req.artifact,check()));
});
