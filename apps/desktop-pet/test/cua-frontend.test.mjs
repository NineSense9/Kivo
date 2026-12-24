import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const read = name=>fs.readFileSync(new URL("../"+name,import.meta.url),"utf8");
test("R114 single hotkey handler with registration status and remote feedback",()=>{
 assert.ok(read("electron/main.cjs").includes("kivo:cua-hotkey-stop"));
 assert.ok(read("web/src/views/ConsoleApp.tsx").includes("onCuaHotkey"));
 assert.ok(!read("web/src/pages/CuaStudio.tsx").includes('e.key === "Escape"'));
 assert.ok(!read("web/src/views/CuaOverlayView.tsx").includes("/api/cua/revoke"));
});
test("R114 stop both transports without waiting, unique node totals",async()=>{
 const {stopDesktop}=await import("../web/src/lib/cuaStop.ts");
 const started=[];let done;
 const p=stopDesktop("a",()=>new Promise(r=>{started.push(1);done=r}),async()=>{started.push(2);return {perNode:{a:0,b:2},unconfirmed:["c"]}});
 await Promise.resolve();assert.deepEqual(started,[1,2]);done({stopped:1});
 const r=await p;assert.equal(r.totalStopped,3);assert.deepEqual(r.unconfirmed,["c"]);assert.equal(r.ok,false);assert.match(r.message,/未确认/);
});
test("R114 stop transport errors, offline and malformed do not report success",async()=>{
 const {stopDesktop}=await import("../web/src/lib/cuaStop.ts");
 for(const run of [undefined,async()=>{throw Error()},async()=>({}),async()=>({stopped:-1})]){
   assert.equal((await stopDesktop("a",run)).ok,false);
 }
 const valid=await stopDesktop("a",async()=>({stopped:0}));
 assert.equal(valid.ok,true);assert.match(valid.message,/无在途/);
});
test("R114 desktop approval binds current ID and phase",()=>{
 assert.ok(read("web/src/lib/store.tsx").includes("JSON.stringify({ allow, approvalId })"));
 for(const p of ["views/CuaOverlayView.tsx","pages/CuaStudio.tsx"])assert.ok(read("web/src/"+p).includes('phase === "start"'));
});
test("R114 diagnostic requires explicit selection before inspection",()=>{
 const page=read("web/src/pages/CuaStudio.tsx");
 assert.equal(page.includes("winRes.windows?.[0]"),false);
 assert.equal(page.includes("setAttachmentPath"),false);
 assert.ok(page.includes("title: selectedWin.title"));
});

test("R114 hotkey reuses main process revocation result and starts controller stop immediately",()=>{
  assert.ok(read("electron/main.cjs").includes('"kivo:cua-hotkey-local"'));
  assert.ok(read("web/src/lib/store.tsx").includes("localReceipt"));
  assert.ok(read("web/src/views/CuaOverlayView.tsx").includes("requestAnimationFrame"));
});
test("R114 private resident channel delivers a HUD receipt to the synthetic node only",async()=>{
  const os=await import("node:os"),path=await import("node:path"),net=await import("node:net");
  const {randomUUID}=await import("node:crypto");
  const {createServices}=await import("../electron/resident.cjs");
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),"hud-test-"));
  const ports=await Promise.all([0,1].map(()=>new Promise(resolve=>{
    const s=net.createServer().listen(0,"127.0.0.1",()=>resolve(s));
  })));
  const keys=["KIVO_CLOUD_PORT","KIVO_DAEMON_PORT"],old=keys.map(k=>process.env[k]);
  const services=createServices({profile,root:profile,version:"test",cloud:"cloud.cjs",node:"node.cjs"});
  try{
    for(let i=0;i<ports.length;i++){
      const name=i?"node":"cloud",port=ports[i].address().port;
      process.env[keys[i]]=String(port);
      fs.writeFileSync(path.join(profile,name+".cjs"),`
        require("node:http").createServer((_,res)=>res.end(JSON.stringify({ok:true,service:"kivo-${name}",protocol:1,pid:process.pid}))).listen(${port},"127.0.0.1");
        process.on("message",m=>{if(m==="kivo:stop") process.exit(0);require("node:fs").writeFileSync("${name}.log",m)});
        setTimeout(()=>process.exit(1),15000);
      `);
      await new Promise(resolve=>ports[i].close(resolve));
    }
    assert.equal((await services.start()).node.state,"running");
    const id=randomUUID();
    assert.equal(await services.confirmCuaPaint("bad"),false);
    assert.equal(await services.confirmCuaPaint(id),true);
    const log=path.join(profile,"node.log");
    for(let i=0;i<100 && !fs.existsSync(log);i++)await new Promise(r=>setTimeout(r,10));
    assert.equal(fs.readFileSync(log,"utf8"),"hud:"+id);
    assert.equal(fs.existsSync(path.join(profile,"cloud.log")),false);
  }finally{
    keys.forEach((key,i)=>{if(old[i]===undefined)delete process.env[key];else process.env[key]=old[i]});
    await services.stop();
    fs.rmSync(profile,{force:true,recursive:true,maxRetries:4});
  }
});
