import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KivoCloudServer } from "../src/server.js";

test("R103 cross-device memory & companion sync merges offline edits, strips secrets, and survives LLM provider switch", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kivo-r103-sync-"));
  const receivedPrompts: string[] = [];
  const fakeLlm = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.from(c));
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const sys = parsed.messages?.find((m: { role: string }) => m.role === "system")?.content ?? "";
    receivedPrompts.push(String(sys));
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "收到，已按你的备忘录偏好处理。" } }] })}\n\n`);
    res.write("data: [DONE]\n\n");
    res.end();
  });
  await new Promise<void>((resolve) => fakeLlm.listen(0, "127.0.0.1", resolve));
  const llmPort = (fakeLlm.address() as { port: number }).port;

  const cloud = new KivoCloudServer({
    port: 0,
    host: "127.0.0.1",
    configFilePath: join(dir, "cloud.json"),
    consoleToken: "r103-token",
  });
  await cloud.start();
  const cloudPort = (cloud as unknown as { server: http.Server }).server.address() as { port: number };
  const base = `http://127.0.0.1:${cloudPort.port}`;
  const headers = {
    "Content-Type": "application/json",
    Authorization: "Bearer r103-token",
  };

  t.after(async () => {
    await cloud.stop();
    fakeLlm.close();
    await rm(dir, { recursive: true, force: true });
  });

  // Device A writes memo (including secret attempt!) and companion main-thread context
  const resA = await fetch(`${base}/api/preferences`, {
    method: "PUT",
    headers,
    body: JSON.stringify({
      memory: {
        version: 1,
        updatedAt: 1000,
        anchor: "PC 先行推进 v0.6.2，密钥 api_key=sk-supersecret1234567890",
        entries: [
          {
            id: "rule-doc",
            category: "文档与代码规范",
            text: "所有表格使用三线表规范，不要出现第三方产品名",
            enabled: true,
            version: 1,
            updatedAt: 1000,
          },
          {
            id: "rule-disabled",
            category: "偏好与禁忌",
            text: "这条已停用，绝不应注入模型上下文",
            enabled: false,
            version: 2,
            updatedAt: 1000,
          },
        ],
      },
      companion: {
        version: 1,
        updatedAt: 1000,
        anchor: "正在打磨 v0.6.2",
        recent: [
          { role: "user", content: "记住我的主力台式机叫 WIN，Bearer eyJhbGciOiJIUzI1NiJ9.secretpayload" },
          { role: "assistant", content: "好的，已记住你的主力台式机分工。" },
        ],
      },
    }),
  });
  assert.equal(resA.status, 200);
  const bodyA = (await resA.json()) as any;
  assert.equal(bodyA.memory.anchor.includes("sk-supersecret"), false);
  assert.equal(bodyA.companion.recent[0].content.includes("secretpayload"), false);

  // Device B edits a different entry offline and pushes -> server merges BOTH without dropping Device A's entry!
  const resB = await fetch(`${base}/api/preferences`, {
    method: "PUT",
    headers,
    body: JSON.stringify({
      memory: {
        version: 1,
        updatedAt: 2000,
        entries: [
          {
            id: "device-split",
            category: "常用设备与 Agent 分工",
            text: "主力台式机跑重任务，笔记本 Theresa 负责便携巡检",
            enabled: true,
            version: 1,
            updatedAt: 2000,
          },
        ],
      },
    }),
  });
  assert.equal(resB.status, 200);

  // Verify cluster snapshot exposes merged memory + synced companion to Device B
  const snapRes = await fetch(`${base}/api/cluster`, { headers });
  const snap = (await snapRes.json()) as any;
  assert.equal(snap.preferences.memory.entries.length, 3);
  assert.ok(snap.preferences.memory.entries.some((e: any) => e.id === "rule-doc"));
  assert.ok(snap.preferences.memory.entries.some((e: any) => e.id === "device-split"));
  assert.equal(snap.preferences.companion.recent.length, 2);

  // Configure LLM #1 -> chat -> switch to LLM #2 -> chat again; memory MUST survive and be injected both times!
  await fetch(`${base}/api/voice/config`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      llm: { protocol: "openai-chat", baseUrl: `http://127.0.0.1:${llmPort}/v1`, apiKey: "test-key-1", model: "model-alpha" },
    }),
  });
  const chat1 = await fetch(`${base}/api/chat/stream`, {
    method: "POST",
    headers,
    body: JSON.stringify({ message: "帮我检查当前进度" }),
  });
  await chat1.text();

  // Switch to a completely different LLM model & key
  await fetch(`${base}/api/voice/config`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      llm: { protocol: "openai-chat", baseUrl: `http://127.0.0.1:${llmPort}/v1`, apiKey: "test-key-2", model: "model-beta" },
    }),
  });
  const chat2 = await fetch(`${base}/api/chat/stream`, {
    method: "POST",
    headers,
    body: JSON.stringify({ message: "刚才说的规范你还记得吗？" }),
  });
  await chat2.text();

  assert.equal(receivedPrompts.length, 2);
  for (const sysPrompt of receivedPrompts) {
    assert.match(sysPrompt, /PC 先行推进 v0\.6\.2/);
    assert.match(sysPrompt, /所有表格使用三线表规范/);
    assert.match(sysPrompt, /主力台式机跑重任务/);
    assert.equal(sysPrompt.includes("这条已停用"), false, "disabled memo entry must NOT be injected");
    assert.equal(sysPrompt.includes("sk-supersecret"), false, "secret must never reach LLM prompt");
  }

  // R108/v0.6.3: Cross-device deletion tombstone propagates cleanly and is NOT resurrected by stale device pushes!
  const delRes = await fetch(`${base}/api/preferences`, {
    method: "PUT",
    headers,
    body: JSON.stringify({
      memory: {
        version: 4,
        updatedAt: 5000,
        entries: [
          {
            id: "rule-doc",
            category: "文档与代码规范",
            text: "",
            enabled: false,
            deleted: true,
            deletedAt: 5000,
            version: 2,
            updatedAt: 5000,
          },
        ],
      },
    }),
  });
  assert.equal(delRes.status, 200);
  const delBody = (await delRes.json()) as any;
  const tomb = delBody.memory.entries.find((e: any) => e.id === "rule-doc");
  assert.equal(tomb?.deleted, true);
  assert.equal(tomb?.enabled, false);
  assert.equal(tomb?.text, "");

  // Simulate stale Device B (e.g. offline v0.6.2 client) pushing old v1 live copy of rule-doc -> tombstone MUST win!
  const staleRes = await fetch(`${base}/api/preferences`, {
    method: "PUT",
    headers,
    body: JSON.stringify({
      memory: {
        version: 2,
        updatedAt: 3000,
        entries: [
          {
            id: "rule-doc",
            category: "文档与代码规范",
            text: "所有表格使用三线表规范，不要出现第三方产品名",
            enabled: true,
            version: 1,
            updatedAt: 1000,
          },
        ],
      },
    }),
  });
  assert.equal(staleRes.status, 200);
  const afterStale = (await staleRes.json()) as any;
  const stillDeleted = afterStale.memory.entries.find((e: any) => e.id === "rule-doc");
  assert.equal(stillDeleted?.deleted, true, "stale push must NEVER resurrect a deleted memo entry");

  // Confirm deleted entry is excluded from LLM prompt injection
  const chat3 = await fetch(`${base}/api/chat/stream`, {
    method: "POST",
    headers,
    body: JSON.stringify({ message: "再核对一下当前备忘录" }),
  });
  await chat3.text();
  assert.equal(receivedPrompts.length, 3);
  assert.equal(receivedPrompts[2].includes("所有表格使用三线表规范"), false, "deleted tombstone must NOT be injected");
  assert.match(receivedPrompts[2], /主力台式机跑重任务/, "remaining active entries stay intact");
});
