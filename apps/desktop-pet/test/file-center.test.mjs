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
