import test from "node:test";
import assert from "node:assert/strict";
import WebSocket, { WebSocketServer } from "ws";
import {
  createDefaultPolicyConfig,
  type AgentAdapter,
  type VoiceServerMessage,
} from "@kivo/protocol";
import { KivoLocalDaemon } from "@kivo/daemon";
import { KivoCloudServer } from "../src/index.js";

function createVoiceTestAdapter(): AgentAdapter & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    type: "dsh",
    displayName: "Voice DSH",
    prompts,
    async discover() {
      return {
        type: "dsh",
        displayName: "Voice DSH",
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
        sessionId: `${nodeId}-v-${idx + 1}`,
        nodeId,
        adapterType: "dsh",
        title: p,
        state: "running" as const,
        updatedAt: new Date().toISOString(),
      }));
    },
    async dispatchTask(req) {
      prompts.push(req.prompt);
      return { sessionId: `${req.nodeId ?? "n"}-v-${prompts.length}` };
    },
  };
}

async function waitFor(fn: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error("Timed out waiting for condition");
}

async function startWss(): Promise<{ wss: WebSocketServer; port: number }> {
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((resolve, reject) => {
    wss.once("listening", () => resolve());
    wss.once("error", reject);
  });
  const port = (wss.address() as { port: number }).port;
  return { wss, port };
}

async function stopWss(wss: WebSocketServer): Promise<void> {
  for (const client of wss.clients) client.terminate();
  await new Promise<void>((resolve) => wss.close(() => resolve()));
}

test("/ws/voice Realtime primary: audio stream, PolicyEngine tool dispatch, 3-way barge-in/hangup isolation, and companion sync", async () => {
  // Local mock Realtime API server
  const { wss: rtWss, port: rtPort } = await startWss();
  let cancelSeen = false;

  rtWss.on("connection", (ws) => {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
      if (msg.type === "response.cancel") {
        cancelSeen = true;
      } else if (msg.type === "conversation.item.create") {
        const item = msg.item as Record<string, unknown>;
        if (item.type === "message") {
          // Invoke Kivo's dispatch tool -> must go through PolicyEngine approval!
          ws.send(
            JSON.stringify({
              type: "response.function_call_arguments.done",
              call_id: "rt-dispatch-1",
              name: "dispatch_agent_task",
              arguments: JSON.stringify({
                nodeId: "Theresa",
                adapterType: "dsh",
                prompt: "生成周报摘要",
              }),
            }),
          );
        } else if (item.type === "function_call_output") {
          ws.send(JSON.stringify({ type: "response.audio_transcript.delta", delta: "已经提交给审批中心了，请确认。" }));
          ws.send(JSON.stringify({ type: "response.audio.delta", delta: Buffer.from([12, 0, 34, 0]).toString("base64") }));
          ws.send(JSON.stringify({ type: "response.done" }));
        }
      }
    });
  });

  const cloud = new KivoCloudServer({
    port: 0,
    consoleToken: "console-secret-070",
    authToken: "node-secret-070",
    // Copilot tier requires explicit approval for cross-machine dispatches
    initialPolicy: createDefaultPolicyConfig("copilot"),
    voiceConfig: {
      mode: "auto",
      autoFallback: true,
      eotProfile: "balanced",
      realtime: {
        provider: "qwen-omni-realtime",
        endpoint: `ws://127.0.0.1:${rtPort}/realtime`,
        apiKey: "sk-qwen-secret-1234567890",
        model: "qwen-omni-turbo-realtime",
        voice: "Chelsie",
      },
    },
  });
  const addr = await cloud.start();
  const httpBase = `http://${addr.host}:${addr.port}`;

  const adapter = createVoiceTestAdapter();
  const daemon = new KivoLocalDaemon({
    port: 0,
    pollIntervalMs: 0,
    nodeId: "win-theresa-win32",
    displayName: "Theresa",
    initialPolicy: createDefaultPolicyConfig("copilot"),
    adapters: [adapter],
    cloudUrl: `ws://${addr.host}:${addr.port}/ws/node`,
    cloudToken: "node-secret-070",
  });

  try {
    await daemon.start();
    await waitFor(() => cloud.getClusterSnapshot().nodes.some((n) => n.online && n.displayName === "Theresa"));

    // 1. Secret hygiene: snapshot never leaks raw realtime apiKey
    const snapJson = JSON.stringify(cloud.getClusterSnapshot());
    assert.equal(snapJson.includes("sk-qwen-secret-1234567890"), false);
    assert.equal(cloud.getClusterSnapshot().voiceProfile.hasRealtimeKey, true);
    assert.ok(cloud.getClusterSnapshot().voiceProfile.realtimeKeyHint?.startsWith("sk-qwe"));

    // 2. Unauthorized /ws/voice must be rejected (401)
    await assert.rejects(
      () =>
        new Promise<void>((resolve, reject) => {
          const bad = new WebSocket(`ws://${addr.host}:${addr.port}/ws/voice`);
          bad.on("open", () => {
            bad.close();
            resolve();
          });
          bad.on("error", (err) => reject(err));
        }),
    );

    // 3. Test /api/voice/test-realtime reusing persisted key
    const testRes = await fetch(`${httpBase}/api/voice/test-realtime`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer console-secret-070" },
      body: JSON.stringify({ realtime: { provider: "qwen-omni-realtime", endpoint: `ws://127.0.0.1:${rtPort}/realtime` } }),
    });
    const testJson = (await testRes.json()) as { ok: boolean; handshakeMs?: number };
    assert.equal(testJson.ok, true);
    assert.ok(typeof testJson.handshakeMs === "number");

    // 4. Full-duplex /ws/voice session
    const messages: VoiceServerMessage[] = [];
    const client = new WebSocket(`ws://${addr.host}:${addr.port}/ws/voice?token=console-secret-070`);
    await new Promise<void>((resolve, reject) => {
      client.on("open", () => resolve());
      client.on("error", reject);
    });
    client.on("message", (raw) => {
      messages.push(JSON.parse(raw.toString("utf8")) as VoiceServerMessage);
    });

    client.send(JSON.stringify({ type: "start", preferredMode: "auto", eotProfile: "balanced" }));
    await waitFor(() => messages.some((m) => m.type === "session_ready"));
    const ready = messages.find((m) => m.type === "session_ready");
    assert.ok(ready && ready.type === "session_ready" && ready.activeEngine === "realtime");

    // Send a voice turn containing a simulated secret to verify companion redaction too
    client.send(JSON.stringify({ type: "text_turn", text: "让 Theresa 跑周报摘要，别记 sk-leaktest1234567890" }));
    await waitFor(() => messages.some((m) => m.type === "turn_done"));

    // Verify tool dispatch hit real PolicyEngine approval (never bypassed!)
    const actionMsg = messages.find((m) => m.type === "action");
    assert.ok(actionMsg && actionMsg.type === "action");
    assert.equal(actionMsg.action.status, "requires_approval");
    assert.ok(actionMsg.action.approvalId);
    assert.equal(adapter.prompts.length, 0); // Still awaiting explicit approval!

    const doneMsg = messages.find((m) => m.type === "turn_done");
    assert.ok(doneMsg && doneMsg.type === "turn_done");
    assert.equal(doneMsg.metrics.engine, "realtime");
    assert.equal(doneMsg.metrics.actionsCount, 1);
    assert.ok(messages.some((m) => m.type === "assistant_audio_delta"));

    // 5. Voice barge-in MUST cancel only voice, leaving the background approval task untouched!
    client.send(JSON.stringify({ type: "barge_in", clientTs: Date.now() }));
    await waitFor(() => messages.some((m) => m.type === "barge_in_ack"));
    const ack = messages.find((m) => m.type === "barge_in_ack");
    assert.ok(ack && ack.type === "barge_in_ack");
    assert.ok(ack.backgroundTasksUntouched >= 1);
    assert.equal(cancelSeen, true);

    // 6. Voice hangup MUST leave background tasks & approvals untouched AND persist redacted companion history!
    client.send(JSON.stringify({ type: "hangup" }));
    await new Promise((r) => setTimeout(r, 80));

    const postSnap = cloud.getClusterSnapshot();
    assert.ok(postSnap.deliveries.some((d) => d.status === "approval"));
    const companion = postSnap.preferences.companion;
    assert.ok(companion && companion.recent.length >= 2);
    const companionText = JSON.stringify(companion);
    assert.equal(companionText.includes("sk-leaktest1234567890"), false);
    assert.ok(companionText.includes("已省略敏感内容"));
  } finally {
    await daemon.stop();
    await cloud.stop();
    await stopWss(rtWss);
  }
});

test("/ws/voice auto mode seamlessly fails over from unreachable Realtime to Cloud Cascade", async () => {
  const cloud = new KivoCloudServer({
    port: 0,
    voiceConfig: {
      mode: "auto",
      autoFallback: true,
      realtime: {
        provider: "qwen-omni-realtime",
        endpoint: "ws://127.0.0.1:1/unreachable",
      },
      llm: {
        protocol: "openai-chat",
        baseUrl: "https://api.deepseek.com/v1",
        model: "deepseek-chat",
        apiKey: "",
      },
    },
  });
  const addr = await cloud.start();
  const messages: VoiceServerMessage[] = [];
  const client = new WebSocket(`ws://${addr.host}:${addr.port}/ws/voice`);

  try {
    await new Promise<void>((resolve, reject) => {
      client.on("open", () => resolve());
      client.on("error", reject);
    });
    client.on("message", (raw) => {
      messages.push(JSON.parse(raw.toString("utf8")) as VoiceServerMessage);
    });

    client.send(JSON.stringify({ type: "start", preferredMode: "auto" }));
    await waitFor(() => messages.some((m) => m.type === "session_ready"));

    const fo = messages.find((m) => m.type === "failover");
    assert.ok(fo && fo.type === "failover" && fo.from === "realtime" && fo.to === "cascade");

    const ready = messages.find((m) => m.type === "session_ready");
    assert.ok(ready && ready.type === "session_ready" && ready.activeEngine === "cascade");

    // Complete a cascade turn cleanly right after failover
    client.send(JSON.stringify({ type: "text_turn", text: "现在状态怎么样", asrMs: 145 }));
    await waitFor(() => messages.some((m) => m.type === "turn_done"));

    const done = messages.find((m) => m.type === "turn_done");
    assert.ok(done && done.type === "turn_done");
    assert.equal(done.metrics.engine, "cascade");
    assert.equal(done.metrics.failoverFrom, "realtime");
    assert.equal(done.metrics.asrMs, 145);
    assert.ok(messages.some((m) => m.type === "assistant_sentence"));
  } finally {
    client.close();
    await cloud.stop();
  }
});

test("/ws/voice in Turbo mode dispatches directly without approval prompts", async () => {
  const { wss: rtWss, port: rtPort } = await startWss();
  rtWss.on("connection", (ws) => {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
      if (msg.type === "conversation.item.create") {
        const item = msg.item as Record<string, unknown>;
        if (item.type === "message") {
          ws.send(
            JSON.stringify({
              type: "response.function_call_arguments.done",
              call_id: "turbo-dispatch-1",
              name: "dispatch_agent_task",
              arguments: JSON.stringify({
                nodeId: "Theresa",
                adapterType: "dsh",
                prompt: "直接执行打包测试",
              }),
            }),
          );
        } else if (item.type === "function_call_output") {
          ws.send(JSON.stringify({ type: "response.audio_transcript.delta", delta: "已经直接派发开跑了。" }));
          ws.send(JSON.stringify({ type: "response.done" }));
        }
      }
    });
  });

  const turboPolicy = { ...createDefaultPolicyConfig("autopilot"), mode: "turbo" as const };
  const cloud = new KivoCloudServer({
    port: 0,
    authToken: "node-turbo-070",
    initialPolicy: turboPolicy,
    voiceConfig: {
      mode: "auto",
      realtime: {
        provider: "qwen-omni-realtime",
        endpoint: `ws://127.0.0.1:${rtPort}/realtime`,
      },
    },
  });
  const addr = await cloud.start();
  const adapter = createVoiceTestAdapter();
  const daemon = new KivoLocalDaemon({
    port: 0,
    pollIntervalMs: 0,
    nodeId: "win-theresa-win32",
    displayName: "Theresa",
    initialPolicy: turboPolicy,
    adapters: [adapter],
    cloudUrl: `ws://${addr.host}:${addr.port}/ws/node`,
    cloudToken: "node-turbo-070",
  });

  const messages: VoiceServerMessage[] = [];
  let client: WebSocket | undefined;

  try {
    await daemon.start();
    await waitFor(() => cloud.getClusterSnapshot().nodes.some((n) => n.online && n.displayName === "Theresa"));
    client = new WebSocket(`ws://${addr.host}:${addr.port}/ws/voice`);
    await new Promise<void>((resolve, reject) => {
      client!.on("open", () => resolve());
      client!.on("error", reject);
    });
    client.on("message", (raw) => messages.push(JSON.parse(raw.toString("utf8")) as VoiceServerMessage));

    client.send(JSON.stringify({ type: "start", preferredMode: "auto" }));
    await waitFor(() => messages.some((m) => m.type === "session_ready"));

    client.send(JSON.stringify({ type: "text_turn", text: "让 Theresa 直接跑打包测试" }));
    await waitFor(() => messages.some((m) => m.type === "turn_done"));

    const actionMsg = messages.find((m) => m.type === "action");
    assert.ok(actionMsg && actionMsg.type === "action");
    assert.equal(actionMsg.action.status, "dispatched");
    assert.equal(actionMsg.action.approvalId, undefined);
    assert.equal(adapter.prompts.length, 1);
    assert.equal(adapter.prompts[0], "直接执行打包测试");
  } finally {
    client?.close();
    await daemon.stop();
    await cloud.stop();
    await stopWss(rtWss);
  }
});
