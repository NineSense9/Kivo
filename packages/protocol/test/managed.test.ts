import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { ManagedRuns } from "../src/index.js";

const req = { adapterType: "cursor", requestId: "demo", prompt: "sensitive prompt" };
const start = (m: ManagedRuns, id: string, js: string) =>
  m.launch(req, id, process.execPath, ["-e", js], process.cwd());
async function ended(m: ManagedRuns, id: string) {
  for (let i = 0; i < 200; i++) {
    const s = m.get(id);
    if (s?.endedAt) return s;
    await sleep(20);
  }
  throw Error("child did not exit");
}
test("managed runs reject missing executables without publishing phantom sessions", async () => {
  const m = new ManagedRuns("cursor");
  await assert.rejects(m.launch(req, "a", "kivo-no-such-fixture-345627", [], process.cwd()));
  assert.equal(m.snapshots("A").length, 0);
});
test("keep request, directory, exit evidence and bounded output without leaking the prompt", async () => {
  const m = new ManagedRuns("cursor");
  await start(m, "a", "console.log('z'.repeat(900)); process.exitCode=7");
  const r = await ended(m, "a");
  assert.equal(r.state, "error");
  assert.equal(r.exitCode, 7);
  const [s] = m.snapshots("B");
  assert.equal(s.metadata?.requestId, "demo");
  assert.equal(s.workspacePath, process.cwd());
  assert.equal(s.nodeId, "B");
  assert.equal(s.metadata?.canStop, false);
  assert.ok((s.summary?.length ?? 999) <= 240);
  assert.ok(!JSON.stringify(s).includes(req.prompt));
  assert.equal(m.detail("B", "a")?.state, "error");
});
test("reject concurrent resume, stale and foreign stop, and wait for process exit", async () => {
  const m = new ManagedRuns("cursor");
  await start(m, "r", "setTimeout(()=>{},5000)");
  const id = m.get("r")!.runId;
  await assert.rejects(start(m, "r", "process.exit(5)"));
  await assert.rejects(m.stop("r", "stale"));
  await assert.rejects(m.stop("external"));
  assert.equal(m.snapshots("a")[0].metadata?.canStop, true);
  await m.stop("r", id);
  assert.equal(m.get("r")?.state, "paused");
  assert.ok(m.get("r")?.endedAt);
  await start(m, "r", "console.log('second')");
  await assert.rejects(m.stop("r", id));
  assert.notEqual(m.get("r")?.runId, id);
  assert.equal((await ended(m, "r")).state, "done");
});
test("bound retained history without dropping active jobs", async () => {
  const m = new ManagedRuns("cursor", 1);
  await start(m, "a", "setTimeout(()=>{},5000)");
  try {
    for (const id of ["b", "c"]) {
      await start(m, id, "");
      await ended(m, id);
    }
    assert.deepEqual(
      m
        .snapshots("A")
        .map((x) => x.sessionId)
        .sort(),
      ["a", "c"],
    );
  } finally {
    await m.stop("a");
  }
});

test("Windows shim accepts quoted directories and never claims direct process control", async (t) => {
  if (process.platform !== "win32") return;
  const { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "kivo shim "));
  const file = join(dir, "echo test.cmd");
  writeFileSync(file, "@echo off\r\necho %~1\r\n");
  t.after(() => {
    unlinkSync(file);
    rmdirSync(dir);
  });
  const m = new ManagedRuns("cursor");
  await assert.rejects(m.launch(req, "no", file, ["p & q"], dir));
  const r = await m.launch(req, "ok", file, ["one two"], dir);
  assert.equal(r.wrapper, true);
  assert.equal(m.snapshots("A")[0].metadata?.canStop, false);
  assert.equal((await ended(m, "ok")).summary, "one two");
});
