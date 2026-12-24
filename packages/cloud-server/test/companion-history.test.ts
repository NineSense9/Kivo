import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CompanionContext } from "@kivo/protocol";
import { KivoCloudServer } from "../src/server.js";

test("two offline devices, late replay and voice append converge across control plane restart", async t => {
  const dir = await mkdtemp(join(tmpdir(), "kivo-companion-"));
  const options = { port: 0, host: "127.0.0.1", configFilePath: join(dir, "cloud.json"), downloadDir: dir, consoleToken: "synthetic-companion" };
  let cloud = new KivoCloudServer(options);
  t.after(async () => {
    await cloud.stop();
    await rm(dir, { recursive: true, force: true });
  });
  const request = async (payload?: unknown) => {
    const res = await fetch("http://127.0.0.1:" + cloud.getAddress().port + (payload ? "/api/preferences" : "/api/cluster"), {
      method: payload ? "PUT" : "GET",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + options.consoleToken },
      body: payload ? JSON.stringify({ companion: payload }) : undefined,
    });
    assert.equal(res.status, 200);
    const body = await res.json() as { companion: CompanionContext, preferences: { companion: CompanionContext } };
    return payload ? body.companion : body.preferences.companion;
  };
  const device = (id: string, v: number) => ({
    version: v, updatedAt: 100 - v, threadId: "main", anchor: "anchor-" + id, anchorVersion: v,
    recent: ["user", "assistant"].map((role, i) => ({ role, id: id + i, createdAt: 50, content: "same " + role })),
  });
  await cloud.start();
  const a = device("a", 10), b = device("b", 1);
  await request(b);
  await request(a);
  await request(b);
  const both = await request();
  assert.deepEqual(both.recent.map(m => m.id), ["a0", "a1", "b0", "b1"]);
  assert.equal(both.anchor, "anchor-a");
  assert.equal(both.anchorVersion, 10);
  const voice = cloud as unknown as { appendVoiceCompanionTurn(user: string, reply: string): Promise<void> };
  await voice.appendVoiceCompanionTurn("voice user token=not-public", "voice response");
  await voice.appendVoiceCompanionTurn("voice user token=not-public", "voice response");
  const after = await request(a);
  assert.equal(after.recent.length, 8);
  assert.equal(new Set(after.recent.map(m => m.id)).size, 8);
  assert.deepEqual(after.recent.slice(0, 4), both.recent);
  assert.deepEqual(after.recent.slice(-4).map(m => m.role), ["user", "assistant", "user", "assistant"]);
  assert.equal(after.anchorVersion, both.anchorVersion);
  assert.doesNotMatch(JSON.stringify(after), /not-public/);
  await cloud.stop();
  cloud = new KivoCloudServer(options);
  await cloud.start();
  assert.deepEqual(await request(), after);
});
