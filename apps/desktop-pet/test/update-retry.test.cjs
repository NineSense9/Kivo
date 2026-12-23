const {test}=require("node:test"),assert=require("node:assert/strict"),{lookup}=require("../electron/updates.cjs");
const tag="v0.5.11",name="Kivo-Portable-0.5.11-x64.exe",digest="a".repeat(64);
const manifest=digest+"  "+name+"\n"+digest+"  "+name+".sig\n";
test("4 parallel portable lookups recover independently, retry only the interrupted stage",async()=>{
 await Promise.all([0,1,2,3].map(async i=>{
   const seen=[],trace=[];
   const r=await lookup("0.5.10",true,async (url,opts)=>{
     seen.push(url);
     if(url.startsWith("https://api."))return new Response(null,{status:503});
     if(url.endsWith("/latest"))return Response.redirect("https://github.com/NineSense9/Kivo/releases/tag/"+tag);
     if(url.endsWith(".txt")){
       if(seen.length===3&&i%2===0)return new Response(null,{status:502});
       return new Response(manifest);
     }
     if(opts.method==="HEAD"&&seen.length===4&&i%2===1)throw new TypeError("private network detail");
     return new Response(null,{headers:{"content-length":"230000"}});
   },{trace:e=>trace.push(e)});
   console.log(i,JSON.stringify(trace));assert.equal(r.asset.name,name);assert.equal(seen.length,5);
   assert.deepEqual(trace.filter(e=>e.attempt===2).map(e=>e.stage),[i%2?"asset":"manifest"]);assert.ok(trace.some(e=>e.backoffMs>0));
 }));
});
test("bounded timeout, safe structured diagnostic and no retry for permanent failures",async()=>{
 let attempts=0;
 await assert.rejects(lookup("0.5.10",true,async(url,opts)=>{
   if(url.startsWith("https://api."))return new Response(null,{status:503});
   attempts++;return new Promise((_,reject)=>{opts.signal.addEventListener("abort",()=>reject(opts.signal.reason))});
 },{attemptMs:25,backoffMs:10}),e=>{console.log(e.diagnostic);return e.diagnostic?.stage==="tag"&&e.diagnostic.reason==="timeout"&&e.diagnostic.attempt===3});
 assert.equal(attempts,3);
});
