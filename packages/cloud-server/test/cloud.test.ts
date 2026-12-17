import test from "node:test";
import assert from "node:assert/strict";
import { createDefaultPolicyConfig, type AgentAdapter } from "@kivo/protocol";
import { KivoLocalDaemon } from "@kivo/daemon";
import { KivoCloudServer } from "../src/server.js";

function createTestAdapter(label: string): AgentAdapter & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    type: "dsh",
    displayName: label,
    prompts,
    async discover() {
      return {
        type: "dsh",
        displayName: label,
        installed: true,
        running: prompts.length > 0,
        capabilities: {
          l1Watch: true,
          l2Dispatch: true,
          l2Approve: false,
          l2Abort: true,
          l2FocusWindow: false,
        },
      };
    },
    async listSessions(nodeId: string) {
      return prompts.map((p, idx) => ({
        sessionId: `${nodeId}-s-${idx + 1}`,
        nodeId,
        adapterType: "dsh",
        title: p,
        state: "running" as const,
        updatedAt: new Date().toISOString(),
      }));
    },
    async dispatchTask(req) {
      prompts.push(req.prompt);
      return { sessionId: `${req.nodeId ?? "n"}-s-${prompts.length}` };
    },
  };
}

async function waitFor(fn: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("Condition timed out");
}

test("multi-machine online tracking, offline task queueing, and automatic flush on reconnect", async () => {
  const cloud = new KivoCloudServer({
    port: 0,
    authToken: "secret-kivo-token",
    initialPolicy: createDefaultPolicyConfig("autopilot"),
  });
  const cloudAddr = await cloud.start();
  const wsUrl = `ws://${cloudAddr.host}:${cloudAddr.port}/ws/node`;
  const httpUrl = `http://${cloudAddr.host}:${cloudAddr.port}`;

  const homeAdapter = createTestAdapter("Home DSH");
  const laptopAdapter = createTestAdapter("Laptop DSH");

  const homeDaemon = new KivoLocalDaemon({
    port: 0,
    pollIntervalMs: 0,
    nodeId: "home-win",
    displayName: "Home PC",
    tags: ["windows", "gpu"],
    initialPolicy: createDefaultPolicyConfig("autopilot"),
    adapters: [homeAdapter],
    cloudUrl: wsUrl,
    cloudToken: "secret-kivo-token",
  });

  let laptopDaemon = new KivoLocalDaemon({
    port: 0,
    pollIntervalMs: 0,
    nodeId: "mac-laptop",
    displayName: "MacBook",
    tags: ["macos"],
    initialPolicy: createDefaultPolicyConfig("autopilot"),
    adapters: [laptopAdapter],
    cloudUrl: wsUrl,
    cloudToken: "secret-kivo-token",
  });

  try {
    await homeDaemon.start();
    await laptopDaemon.start();

    await waitFor(() => cloud.getClusterSnapshot().visual.onlineNodes === 2);

    // 1. Dispatch directly to online Home PC via tag routing
    const r1 = await fetch(`${httpUrl}/api/dispatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nodeTag: "gpu", adapterType: "dsh", prompt: "Run benchmark" }),
    });
    assert.equal(r1.status, 200);
    assert.equal(homeAdapter.prompts.length, 1);

    // 2. Laptop goes offline
    await laptopDaemon.stop();
    await waitFor(() => cloud.getClusterSnapshot().visual.onlineNodes === 1);

    // 3. Dispatch task to offline MacBook -> queued
    const r2 = await fetch(`${httpUrl}/api/dispatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nodeId: "mac-laptop", adapterType: "dsh", prompt: "Sync notes on wake" }),
    });
    const r2Json = (await r2.json()) as { queued?: boolean };
    assert.equal(r2Json.queued, true);
    assert.equal(laptopAdapter.prompts.length, 0);

    // 4. MacBook reconnects -> offline queue automatically flushes and dispatches!
    laptopDaemon = new KivoLocalDaemon({
      port: 0,
      pollIntervalMs: 0,
      nodeId: "mac-laptop",
      displayName: "MacBook",
      tags: ["macos"],
      initialPolicy: createDefaultPolicyConfig("autopilot"),
      adapters: [laptopAdapter],
      cloudUrl: wsUrl,
      cloudToken: "secret-kivo-token",
    });
    await laptopDaemon.start();

    await waitFor(() => laptopAdapter.prompts.length === 1);
    assert.equal(laptopAdapter.prompts[0], "Sync notes on wake");

    // 5. Standalone native chat & alert test work with zero big-tech IM dependency
    const chatRes = await fetch(`${httpUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "现在几台机子在线？" }),
    });
    assert.equal(chatRes.status, 200);
    const chatJson = (await chatRes.json()) as { reply: string };
    assert.ok(chatJson.reply.includes("2 台在线"));

    const alertRes = await fetch(`${httpUrl}/api/alerts/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subject: "Test Alert" }),
    });
    assert.equal(alertRes.status, 200);
    const alertJson = (await alertRes.json()) as { ok: boolean; sent: unknown[] };
    assert.equal(alertJson.ok, true);
    assert.ok(alertJson.sent.length >= 1);
  } finally {
    await homeDaemon.stop();
    await laptopDaemon.stop();
    await cloud.stop();
  }
});
