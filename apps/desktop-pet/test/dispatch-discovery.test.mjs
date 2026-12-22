import test from "node:test";
import assert from "node:assert/strict";
import { dispatchSummary, targetStatus } from "../web/src/lib/dispatchHosts.ts";
import { storeLookup } from "../../../packages/adapters/codex/src/storeLookup.ts";
const host = (online, l2Dispatch) => ({
  node: { online, displayName: "PC" },
  adapter: { capabilities: { l2Dispatch } },
});
test("online monitor-only device does not count as a dispatch target", () => {
  const a = host(true, false),
    b = host(true, true);
  assert.equal(dispatchSummary([a, b], 0), "可接单 1/2 台");
  assert.equal(dispatchSummary([a, host(false, true)], 0), "仅离线排队 · 1 台");
  assert.equal(dispatchSummary([a], 0), "仅监控 · 不可派发");
  assert.equal(dispatchSummary([a, b], 1), "1 任务运行中 · 可派发 1/2 台");
  assert.doesNotMatch(targetStatus(undefined, true), /离线/);
  assert.match(targetStatus(b.node, true), /在线/);
  assert.match(targetStatus(host(false, true).node, true), /离线/);
});
test("slow Store discovery survives 8.415s, is nonblocking and coalesces checks", async () => {
  let calls = 0,
    finish;
  const scan = storeLookup(
    (timeout) =>
      new Promise((resolve) => {
        calls++;
        assert.ok(timeout > 8415);
        finish = resolve;
      }),
  );
  assert.equal(scan.read(), undefined);
  assert.equal(scan.state(), "pending");
  assert.equal(scan.read(), undefined);
  assert.equal(calls, 1);
  finish("fixture.exe");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(scan.read(), "fixture.exe");
  assert.equal(calls, 1);
  assert.equal(scan.state(), "ready");
});
test("failed query retries after a bounded delay; no false CLI on timeout", async () => {
  let calls = 0,
    now = 0;
  const scan = storeLookup(
    async () => {
      calls++;
      if (calls === 1) throw Error("timeout");
      return "fixture.exe";
    },
    () => now,
  );
  assert.equal(scan.read(), undefined);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(scan.state(), "failed");
  now = 5000;
  assert.equal(scan.read(), undefined);
  assert.equal(calls, 1);
  now = 15000;
  assert.equal(scan.read(), undefined);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(scan.read(), "fixture.exe");
  assert.equal(calls, 2);
});
test("a genuinely missing Store package backs off; a removed CLI is rediscovered", async () => {
  let calls = 0,
    now = 0;
  const scan = storeLookup(
    async () => {
      calls++;
      return calls === 1 ? undefined : "ok" + calls;
    },
    () => now,
  );
  scan.read();
  await new Promise((resolve) => setImmediate(resolve));
  now = 15000;
  assert.equal(scan.read(), undefined);
  assert.equal(calls, 1);
  now = 60001;
  scan.read();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(scan.read(), "ok2");
  assert.equal(
    scan.read(() => false),
    undefined,
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(scan.read(), "ok3");
});

test("detecting or retrying is distinct from monitor-only even if the device is online", () => {
  const a = host(true, false);
  a.adapter.codexCliStatus = "pending";
  assert.match(dispatchSummary([a], 0), /检测/);
  a.adapter.codexCliStatus = "failed";
  assert.match(dispatchSummary([a], 0), /重试/);
});
test("explicit dispatch waits for the shared probe, then checks the file is still available", async () => {
  let finish,
    calls = 0;
  const scan = storeLookup(
    () =>
      new Promise((resolve) => {
        calls++;
        finish = resolve;
      }),
  );
  scan.read();
  const found = scan.resolve(() => true),
    removed = scan.resolve(() => false);
  finish("installed.exe");
  assert.equal(await found, "installed.exe");
  assert.equal(await removed, undefined);
  assert.equal(calls, 1);
});

test("a device that is still probing Codex must not look offline or monitor-only", () => {
  const a = host(true,false);
  a.adapter.codexCliStatus = "pending";
  assert.match(targetStatus(undefined,true,a),/检测/);
  a.adapter.codexCliStatus = "failed";
  assert.match(targetStatus(undefined,true,a),/重试/);
  a.node.online=false;
  assert.doesNotMatch(dispatchSummary([a],0), /重试|检测/);
});
