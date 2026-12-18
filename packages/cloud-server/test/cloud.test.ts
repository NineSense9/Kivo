import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDefaultPolicyConfig, type AgentAdapter } from "@kivo/protocol";
import { KivoLocalDaemon } from "@kivo/daemon";
import { extractHivePlanFromText, KivoCloudServer } from "../src/index.js";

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

test("cloud config persists voiceConfig, policy, alerts across restarts and streams chat SSE", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-cloud-test-"));
  const cfgPath = path.join(tmpDir, "cloud-config.json");

  const cloud1 = new KivoCloudServer({ port: 0, configFilePath: cfgPath });
  const addr1 = await cloud1.start();
  const base1 = `http://${addr1.host}:${addr1.port}`;

  try {
    const vcRes = await fetch(`${base1}/api/voice/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "cascade",
        llm: {
          protocol: "openai-chat",
          baseUrl: "https://api.deepseek.com/v1",
          model: "deepseek-chat",
          apiKey: "sk-test-1234567890abcdef",
        },
      }),
    });
    assert.equal(vcRes.status, 200);
    const vcJson = (await vcRes.json()) as { ok: boolean; hasKey: boolean; keyHint?: string };
    assert.equal(vcJson.ok, true);
    assert.equal(vcJson.hasKey, true);
    assert.equal(vcJson.keyHint, "sk-tes…cdef");

    // Re-updating model name without resending key should keep saved apiKey on same endpoint
    const vcRes2 = await fetch(`${base1}/api/voice/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        llm: {
          protocol: "openai-chat",
          baseUrl: "https://api.deepseek.com/v1",
          model: "deepseek-reasoner",
          apiKey: "",
        },
      }),
    });
    const vcJson2 = (await vcRes2.json()) as { hasKey: boolean; model: string };
    assert.equal(vcJson2.hasKey, true);
    assert.equal(vcJson2.model, "deepseek-reasoner");

    await fetch(`${base1}/api/policy`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tier: "autopilot" }),
    });
    await fetch(`${base1}/api/alerts/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ntfyUrl: "https://ntfy.sh/kivo-unit-test" }),
    });
    await fetch(`${base1}/api/preferences`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        hiddenAgents: ["cursor", "claude-code"],
        sessionMeta: {
          "antigravity:conv-123": { alias: "核心重构任务", pinned: true },
        },
      }),
    });
  } finally {
    await cloud1.stop();
  }

  // Restart a fresh KivoCloudServer pointing to the same configFilePath
  const cloud2 = new KivoCloudServer({ port: 0, configFilePath: cfgPath });
  const addr2 = await cloud2.start();
  const base2 = `http://${addr2.host}:${addr2.port}`;
  try {
    const snap = cloud2.getClusterSnapshot();
    assert.equal(snap.llmProfile.model, "deepseek-reasoner");
    assert.equal(snap.llmProfile.hasKey, true);
    assert.equal(snap.llmProfile.keyHint, "sk-tes…cdef");
    assert.equal(snap.policy.tier, "autopilot");
    assert.equal(snap.alertsConfigured.ntfy, true);
    assert.deepEqual(snap.preferences.hiddenAgents, ["cursor", "claude-code"]);
    assert.deepEqual(snap.preferences.sessionMeta, {
      "antigravity:conv-123": { alias: "核心重构任务", pinned: true },
    });

    // Clear key and verify streaming SSE fallback + reset endpoint
    await fetch(`${base2}/api/voice/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clearApiKey: true }),
    });
    const streamRes = await fetch(`${base2}/api/chat/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "状态如何？" }),
    });
    assert.equal(streamRes.status, 200);
    const sseText = await streamRes.text();
    assert.ok(sseText.includes('"type":"token"'));
    assert.ok(sseText.includes('"type":"done"'));

    const resetRes = await fetch(`${base2}/api/chat/reset`, { method: "POST" });
    assert.equal(resetRes.status, 200);
  } finally {
    await cloud2.stop();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("6-digit pairing code mints device token, supports revocation, and password lock protects console API", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-auth-test-"));
  const cfgPath = path.join(tmpDir, "cloud-config.json");

  const cloud = new KivoCloudServer({ port: 0, authToken: "master-only-fallback", configFilePath: cfgPath });
  const addr = await cloud.start();
  const base = `http://${addr.host}:${addr.port}`;

  const daemon = new KivoLocalDaemon({
    port: 0,
    pollIntervalMs: 0,
    nodeId: "laptop-pair-test",
    displayName: "My Laptop",
    nodeConfigFilePath: path.join(tmpDir, "node-config.json"),
    adapters: [createTestAdapter("Laptop DSH")],
  });

  try {
    await daemon.start();

    // 1. Main PC generates 6-digit pairing code
    const genRes = await fetch(`${base}/api/pairing/code`, { method: "POST" });
    assert.equal(genRes.status, 200);
    const genJson = (await genRes.json()) as { ok: boolean; code: string };
    assert.equal(genJson.ok, true);
    assert.match(genJson.code, /^\d{6}$/);

    // 2. Laptop daemon pairs via 6-digit code (no shared master token needed!)
    const paired = await daemon.pairWithCode({ cloudUrl: base, code: genJson.code, displayName: "Office Laptop" });
    assert.equal(paired.ok, true);
    await waitFor(() => cloud.getClusterSnapshot().visual.onlineNodes === 1);

    // 2b. Remote directory browsing RPC lists real directories on the target machine
    const subA = path.join(tmpDir, "alpha-proj");
    const subB = path.join(tmpDir, "beta-proj");
    await fs.mkdir(subA, { recursive: true });
    await fs.mkdir(subB, { recursive: true });
    const dirRes = await fetch(`${base}/api/nodes/laptop-pair-test/fs/dirs?path=${encodeURIComponent(tmpDir)}`);
    assert.equal(dirRes.status, 200);
    const dirJson = (await dirRes.json()) as {
      currentPath: string;
      entries: Array<{ name: string; path: string }>;
    };
    assert.equal(path.resolve(dirJson.currentPath), path.resolve(tmpDir));
    const names = dirJson.entries.map((e) => e.name);
    assert.ok(names.includes("alpha-proj"));
    assert.ok(names.includes("beta-proj"));

    // Code is single-use: second claim must fail
    const replayRes = await fetch(`${base}/api/pairing/claim`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: genJson.code, nodeId: "intruder-pc" }),
    });
    assert.equal(replayRes.status, 403);

    // 3. Revoke laptop access -> immediately kicked offline!
    const revRes = await fetch(`${base}/api/devices/laptop-pair-test/revoke`, { method: "POST" });
    assert.equal(revRes.status, 200);
    await waitFor(() => cloud.getClusterSnapshot().visual.onlineNodes === 0);

    // 4. Enable self-hosted console password lock
    const pwdRes = await fetch(`${base}/api/auth/password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ newPassword: "kivo-secret-pass" }),
    });
    assert.equal(pwdRes.status, 200);

    // Unauthenticated API access now returns 401
    const unauthCluster = await fetch(`${base}/api/cluster`);
    assert.equal(unauthCluster.status, 401);

    // Login with password returns sessionToken -> unlocks API
    const loginRes = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "kivo-secret-pass" }),
    });
    assert.equal(loginRes.status, 200);
    const loginJson = (await loginRes.json()) as { ok: boolean; sessionToken: string };
    assert.equal(loginJson.ok, true);
    const authedCluster = await fetch(`${base}/api/cluster`, {
      headers: { Authorization: `Bearer ${loginJson.sessionToken}` },
    });
    assert.equal(authedCluster.status, 200);
  } finally {
    await daemon.stop();
    await cloud.stop();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("Hive mode supports client-agent Queen Bee planning, DAG worker launch, blackboard, and emergency abort", async () => {
  const samplePlan = extractHivePlanFromText(
    '分析完成：\n```kivo-hive-plan\n{"title":"重构计划","workers":[{"workerId":"w-1","role":"后端","title":"修接口","prompt":"fix api"}]}\n```'
  );
  assert.ok(samplePlan);
  assert.equal(samplePlan.title, "重构计划");
  assert.equal(samplePlan.workers?.length, 1);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-hive-test-"));
  const cfgPath = path.join(tmpDir, "cloud-config.json");
  const cloud = new KivoCloudServer({ port: 0, configFilePath: cfgPath, initialPolicy: createDefaultPolicyConfig("autopilot") });
  const addr = await cloud.start();
  const base = `http://${addr.host}:${addr.port}`;

  const dispatchedPrompts: string[] = [];
  const abortedSessions: string[] = [];
  const testAdapter: AgentAdapter = {
    type: "dsh",
    displayName: "Hive Test DSH",
    async discover() {
      return {
        type: "dsh",
        displayName: "Hive Test DSH",
        installed: true,
        running: true,
        capabilities: { l1Watch: true, l2Dispatch: true, l2Approve: false, l2Abort: true, l2FocusWindow: false },
      };
    },
    async listSessions() {
      return [];
    },
    async dispatchTask(req) {
      dispatchedPrompts.push(req.prompt);
      return { sessionId: `hive-sess-${dispatchedPrompts.length}`, message: "dispatched" };
    },
    async abortSession(sessionId) {
      abortedSessions.push(sessionId);
    },
  };

  const daemon = new KivoLocalDaemon({
    port: 0,
    pollIntervalMs: 0,
    nodeId: "hive-node-1",
    displayName: "Hive PC",
    cloudUrl: `ws://${addr.host}:${addr.port}/ws/node`,
    initialPolicy: createDefaultPolicyConfig("autopilot"),
    adapters: [testAdapter],
  });

  try {
    await daemon.start();
    await waitFor(() => cloud.getClusterSnapshot().visual.onlineNodes === 1);

    // 1. Create Hive with Client Agent Queen Bee + autoPlan
    const createRes = await fetch(`${base}/api/hives`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        goal: "并行修复接口并补充测试",
        queen: { mode: "agent", nodeId: "hive-node-1", adapterType: "dsh", model: "gemini-4-neon-xhigh" },
        maxConcurrency: 2,
        autoPlan: true,
      }),
    });
    assert.equal(createRes.status, 200);
    const created = (await createRes.json()) as { ok: boolean; hive: { hiveId: string; status: string; planFilePath?: string } };
    assert.equal(created.ok, true);
    assert.equal(created.hive.status, "planning");
    assert.equal(dispatchedPrompts.length, 1);

    // 2. Simulate Queen Bee applying plan (or writing plan JSON)
    const applyRes = await fetch(`${base}/api/hives/${created.hive.hiveId}/apply-plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: JSON.stringify({
          title: "并行接口与单测蜂巢",
          workers: [
            { workerId: "w-1", role: "后端工蜂", title: "修复鉴权接口", nodeId: "hive-node-1", adapterType: "dsh", prompt: "Fix auth" },
            { workerId: "w-2", role: "单测工蜂", title: "跑完整单测", nodeId: "hive-node-1", adapterType: "dsh", dependsOn: ["w-1"], prompt: "Run tests" },
          ],
        }),
      }),
    });
    assert.equal(applyRes.status, 200);
    const applied = (await applyRes.json()) as { ok: boolean; hive: { status: string; workers: Array<{ workerId: string }> } };
    assert.equal(applied.ok, true);
    assert.equal(applied.hive.status, "ready");
    assert.equal(applied.hive.workers.length, 2);

    // 3. Post a user rule onto Shared Blackboard
    const bbRes = await fetch(`${base}/api/hives/${created.hive.hiveId}/blackboard`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "所有接口统一返回 camelCase" }),
    });
    assert.equal(bbRes.status, 200);

    // 4. Launch Hive -> w-1 starts immediately with blackboard context, w-2 stays queued waiting on dependsOn w-1
    const launchRes = await fetch(`${base}/api/hives/${created.hive.hiveId}/launch`, { method: "POST" });
    assert.equal(launchRes.status, 200);
    const launched = (await launchRes.json()) as { ok: boolean; hive: { status: string; workers: Array<{ workerId: string; status: string }> } };
    assert.equal(launched.hive.status, "running");
    assert.equal(launched.hive.workers.find((w) => w.workerId === "w-1")?.status, "running");
    assert.equal(launched.hive.workers.find((w) => w.workerId === "w-2")?.status, "queued");
    assert.ok(dispatchedPrompts[1].includes("所有接口统一返回 camelCase"));

    // 5. Emergency Abort stops running worker & marks hive aborted
    const abortRes = await fetch(`${base}/api/hives/${created.hive.hiveId}/abort`, { method: "POST" });
    assert.equal(abortRes.status, 200);
    const aborted = (await abortRes.json()) as { ok: boolean; hive: { status: string; workers: Array<{ status: string }> } };
    assert.equal(aborted.hive.status, "aborted");
    assert.ok(aborted.hive.workers.every((w) => w.status === "aborted"));
    await waitFor(() => abortedSessions.length >= 1);
  } finally {
    await daemon.stop();
    await cloud.stop();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
