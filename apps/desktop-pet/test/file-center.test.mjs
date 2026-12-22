import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as files from "../web/src/lib/collect.ts";

const url = "http://127.0.0.1:9001";
const data = Buffer.from("周报 <img src=x onerror=alert(1)>\n");
function delivery(bytes = data, output = "reports/weekly.md") {
  return {
    taskId: "task-001", requestId: "req-001", targetNodeId: "desk", status: "accepted",
    artifact: { collect: true, output },
    execution: { state: "done", endedAt: new Date().toISOString(), artifact: {
      status: "verified", bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"),
    } },
  };
}
const ctx = {
  controllerCollect: true, nodes: [{ nodeId: "desk", online: true }],
  pairedDevices: [{nodeId: "desk", status: "allowed"}],
};
const fake = (t, body = data, length = body.length) =>
  t.mock.method(globalThis, "fetch", async () => new Response(body, {headers: {"Content-Length": length}}));

test("only approved, completed and verified output appears in file center", () => {
  const d = delivery();
  for (const item of [d, {...d, status:"queued"}, {...d, artifact:{...d.artifact, collect:false}},
    {...d, execution:{...d.execution, state:"error"}},
    {...d, execution:{...d.execution, artifact:{status:"missing"}}}]) {
    assert.equal(files.isCollectedFile({phase:"verified", delivery:item}), item === d);
  }
  assert.equal(files.isCollectedFile({phase:"running", delivery:d}), false);
});

test("availability reflects expiry even offline, pairing, lock and size", () => {
  const d = delivery();
  const expiry = Date.parse(d.execution.endedAt) + 1800000;
  assert.equal(files.collectionState(d,ctx,expiry-1).status,"ready");
  assert.equal(files.collectionState(d,{...ctx,nodes:[]},expiry).status,"expired");
  for (const changed of [{controllerCollect:false},{authLocked:true},{nodes:[]},
    {pairedDevices:[{nodeId:"desk",status:"revoked"}]}]) {
    assert.equal(files.collectionState(d,{...ctx,...changed}).status,"blocked");
  }
  d.execution.artifact.bytes = 4194304;
  assert.equal(files.collectionState(d,ctx).status,"ready");
  d.execution.artifact.bytes++;
  assert.match(files.collectionState(d,ctx).reason,/4 MiB/);
});

test("locked, expired, malformed and over-limit transfers never send credentials", async t => {
  const spy = fake(t);
  const expired = delivery();
  expired.execution.endedAt = new Date(Date.now()-1800001).toISOString();
  for (const [origin,token,d] of [[url,"",delivery()],["https://example.org","key",delivery()],
    [url,"key",expired],[url,"key",delivery(data,"../file.txt")],
    [url,"key",delivery(data,".hidden/file.txt")],[url,"key",delivery(data,"bad.exe")],
    [url,"key",delivery(Buffer.alloc(4194305))]]) {
    await assert.rejects(files.downloadDelivery(origin,token,d));
  }
  assert.equal(spy.mock.callCount(),0);
});

test("text preview uses only loopback task ID, streams progress and leaves HTML as plain text", async t => {
  const spy = fake(t);
  const progress = [];
  const result = await files.downloadDelivery(url+"/","key",delivery(),{
    preview:true, progress:n=>progress.push(n),
  });
  assert.equal(result.text,data.toString());
  assert.equal(progress.at(-1),data.length);
  const [target,opts] = spy.mock.calls[0].arguments;
  assert.equal(target,url+"/api/deliveries/task-001/file");
  assert.equal(opts.method,"POST");
  assert.equal(opts.redirect,"error");
  assert.equal(opts.cache,"no-store");
});

test("preview rejects binary, malformed UTF-8, active formats and text over 64 KiB", async t => {
  const spy = fake(t);
  for (const d of [delivery(data,"file.pdf"), delivery(data,"file.html"), delivery(Buffer.alloc(65537))])
    await assert.rejects(files.downloadDelivery(url,"key",d,{preview:true}));
  assert.equal(spy.mock.callCount(),0);
  for (const body of [Buffer.from([255]),Buffer.from("a\0b")]) {
    spy.mock.mockImplementation(async()=>new Response(body,{headers:{"Content-Length":body.length}}));
    await assert.rejects(files.downloadDelivery(url,"key",delivery(body),{preview:true}),/UTF-8/);
  }
});

test("truncated, inflated and substituted contents are rejected before save", async t => {
  const spy = fake(t);
  for (const body of [data.subarray(1),Buffer.concat([data,data]),Buffer.alloc(data.length)]) {
    spy.mock.mockImplementation(async()=>new Response(body,{headers:{"Content-Length":data.length}}));
    await assert.rejects(files.downloadDelivery(url,"key",delivery()),/大小|回执/);
  }
});

test("cancellation while verifying prevents late save, fresh retry can preview", async t => {
  fake(t);
  const controller = new AbortController();
  await assert.rejects(files.downloadDelivery(url,"key",delivery(),{
    signal:controller.signal,progress:()=>controller.abort(),
  }),{name:"AbortError"});
  assert.equal((await files.downloadDelivery(url,"key",delivery(),{preview:true})).text,data.toString());
});

test("bundle verifies each file before making one ZIP and disambiguates equal names",async t=>{
 const spy=fake(t);
 const ds=[delivery(),{...delivery(data,"other/weekly.md"),taskId:"task-002"}];
 const progress=[];
 const blob=await files.collectBundle(url,"key",ds,{progress:n=>progress.push(n)});
 assert.equal(spy.mock.callCount(),2);assert.equal(progress.at(-1),data.length*2);
 const archive=Buffer.from(await blob.arrayBuffer());
 assert.equal(archive.readUInt32LE(),0x04034b50);
 assert.equal(archive.readUInt32LE(archive.length-22),0x06054b50);
 assert.equal(archive.readUInt16LE(archive.length-12),2);
 assert.equal(archive.includes(Buffer.from("01-weekly.md")),true);
 assert.equal(archive.includes(Buffer.from("02-weekly.md")),true);
 assert.equal(archive.includes(Buffer.from("reports/")),false);
});
test("bundle rejects invalid selection before network, aborts on mismatch and cancellation",async t=>{
 const spy=fake(t);
 const d=delivery(),other={...delivery(),taskId:"two"};
 for(const items of [[d,d],[d,{...other,artifact:{...other.artifact,collect:false}}],Array(9).fill(d),[]])
   await assert.rejects(files.collectBundle(url,"key",items));
 assert.equal(spy.mock.callCount(),0);
 const controller=new AbortController();
 await assert.rejects(files.collectBundle(url,"key",[d,other],{signal:controller.signal,progress:()=>controller.abort()}),{name:"AbortError"});
 assert.equal(spy.mock.callCount(),1);
 spy.mock.mockImplementation(async()=>new Response(Buffer.alloc(data.length),{headers:{"Content-Length":data.length}}));
 await assert.rejects(files.collectBundle(url,"key",[d,other]),/不一致/);
 assert.equal(spy.mock.callCount(),2);
});

test("receipts remain visible after an authorization reset, but cannot be downloaded",async t=>{
 const d={...delivery(),collectionReset:true};
 assert.equal(files.isCollectedFile({phase:"verified",delivery:d}),true);
 assert.equal(files.collectionState(d,ctx).status,"expired");
 const spy=fake(t);await assert.rejects(files.collectBundle(url,"key",[d]),/授权/);
 assert.equal(spy.mock.callCount(),0);
});

test("ZIP preview mirrors selection order without exporting device or directory names",async t=>{
  fake(t);
  const ds=["B","A"].map(s=>({...delivery(),taskId:s,workspacePath:"D:\\private\\run"+s}));
  const names=ds.map(files.bundleName);
  assert.deepEqual(names,["01-weekly.md","02-weekly.md"]);
  const steps=[];
  const bytes=Buffer.from(await (await files.collectBundle(url,"key",ds,{onFile:(i,phase)=>steps.push([i,phase])})).arrayBuffer());
  assert.ok(names.every(n=>bytes.includes(n)));assert.ok(!bytes.includes("private"));
  assert.deepEqual(steps,[[0,"reading"],[0,"verified"],[1,"reading"],[1,"verified"]]);
});
test("batch identifies failed file and never requests remaining entries",async t=>{
 const spy=fake(t);
 spy.mock.mockImplementationOnce(async()=>new Response(data,{headers:{"Content-Length":data.length}}));
 spy.mock.mockImplementation(async()=>new Response(null,{status:409}));
 const ds=[delivery(),{...delivery(),taskId:"two"},{...delivery(),taskId:"three"}];
 await assert.rejects(files.collectBundle(url,"key",ds),/02-weekly.md/);
 assert.equal(spy.mock.callCount(),2);
});

test("renewal deadline replaces original, five-minute alerts deduplicate by grant",()=>{
  const now=Date.now(), d=delivery();
  d.execution.endedAt=new Date(now-3600000).toISOString();
  d.collectionUntil=new Date(now+300000).toISOString();
  assert.equal(files.collectionState(d,ctx,now).status,"ready");
  assert.equal(files.collectionState(d,ctx,now+300000).status,"expired");
  assert.equal(files.deadlineAlert(d,now-1),undefined);
  const key=files.deadlineAlert(d,now);assert.ok(key);
  assert.equal(files.deadlineAlert(d,now+299999),key);
  assert.equal(files.deadlineAlert(d,now+300000),undefined);
  for(const change of [{collectionReset:true},{autoSave:"saved"},{collectionUntil:"bad"}])
    assert.equal(files.deadlineAlert({...d,...change},now),undefined);
  d.collectionUntil=new Date(now+200000).toISOString();
  assert.notEqual(files.deadlineAlert(d,now),key);
});

test("R71 saved receipt maps the basename only after auto-save with intact proof",()=>{
  const d=delivery(data,"reports/销售 简报.md");
  assert.equal(typeof files.savedEntry,"function");
  assert.equal(files.savedEntry(d),undefined);
  d.autoCollect=true;d.autoSave="saved";d.collectionReset=true;
  assert.equal(files.savedEntry(d).name,"销售 简报.md");
  assert.equal(files.savedEntry({...d,autoSave:"failed"}),undefined);
  assert.equal(files.savedEntry({...d,artifact:{collect:true,output:"../report.md"}}),undefined);
});
test("preview renders bounded GFM tables and quoted CSV without interpreting HTML or formulas",()=>{
  assert.equal(typeof files.readingBlocks,"function");
  const md=files.readingBlocks("report.md","# 标题\n\n| 商品 | 金额 |\n|:---|---:|\n| <b>键盘</b> | 10 |\n\n## 异常\n文本");
  assert.deepEqual(md.map(x=>x.kind),["heading","table","heading","text"]);
  assert.deepEqual(md[1].rows,[["商品","金额"],["<b>键盘</b>","10"]]);
  const csv=files.readingBlocks("a.CSV",'名称,值\r\n"纸,笔","a""b"\r\n"折\n行",=1+2\r\n');
  assert.deepEqual(csv[0].rows,[["名称","值"],["纸,笔",'a"b'],["折\n行","=1+2"]]);
  for(const x of ['a,b\n"bad', 'a,b\nc', "a,b\n"+"c,d\n".repeat(250)])assert.equal(files.readingBlocks("a.csv",x)[0].kind,"text");
  assert.equal(files.readingBlocks("a.txt","<script>bad</script>")[0].kind,"text");
});
