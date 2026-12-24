import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { WebSocketServer } from "ws";
import {
  buildRealtimeConnectionSpec,
  CascadeVoiceSession,
  createDefaultVoiceConfig,
  RealtimeUnavailableError,
  RealtimeVoiceBridge,
  testRealtimeHandshake,
  type RealtimeBridgeEvent,
} from "../src/index.js";

test("buildRealtimeConnectionSpec formats Qwen-Omni, OpenAI Realtime, and Gemini Live specs", () => {
  const qwen = buildRealtimeConnectionSpec({
    provider: "qwen-omni-realtime",
    apiKey: "sk-qwen-test",
  });
  assert.equal(qwen.flavor, "openai");
  assert.ok(qwen.url.includes("dashscope.aliyuncs.com/api-ws/v1/realtime"));
  assert.ok(qwen.url.includes("model=qwen3.8-omni-flash-realtime"));
  assert.equal(qwen.voice, "Tina");
  assert.equal(qwen.headers.Authorization, "Bearer sk-qwen-test");
  assert.equal(qwen.inputSampleRate, 16000);

  const oai = buildRealtimeConnectionSpec({
    provider: "openai-realtime",
    apiKey: "sk-oai-test",
  });
  assert.equal(oai.flavor, "openai");
  assert.equal(oai.headers["OpenAI-Beta"], "realtime=v1");
  assert.equal(oai.inputSampleRate, 24000);

  const gem = buildRealtimeConnectionSpec({
    provider: "gemini-live",
    apiKey: "AIza-test",
  });
  assert.equal(gem.flavor, "gemini");
  assert.ok(gem.url.includes("key=AIza-test"));
  assert.equal(gem.headers.Authorization, undefined);

  assert.throws(
    () => buildRealtimeConnectionSpec({ provider: "qwen-omni-realtime", apiKey: "" }),
    (err: unknown) => err instanceof RealtimeUnavailableError && err.code === "NO_KEY",
  );
  assert.throws(
    () => buildRealtimeConnectionSpec({ provider: "custom-realtime", endpoint: "http://not-ws" }),
    (err: unknown) => err instanceof RealtimeUnavailableError && err.code === "NO_CONFIG",
  );
});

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

test("RealtimeVoiceBridge handles OpenAI/Qwen-Omni wire audio, tool round-trip, and barge-in", async () => {
  const receivedFrames: Array<Record<string, unknown>> = [];
  const { wss, port } = await startWss();

  wss.on("connection", (ws) => {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
      receivedFrames.push(msg);
      if (msg.type === "conversation.item.create") {
        const item = msg.item as Record<string, unknown>;
        if (item.type === "message") {
          // Trigger a tool call + Bailian/OpenAI intermediate function_call-only response.done
          ws.send(
            JSON.stringify({
              type: "response.function_call_arguments.done",
              call_id: "call_1",
              name: "get_cluster_status",
              arguments: "{}",
            }),
          );
          ws.send(
            JSON.stringify({
              type: "response.done",
              response: { status: "completed", output: [{ type: "function_call" }] },
            }),
          );
        } else if (item.type === "function_call_output") {
          ws.send(JSON.stringify({ type: "response.audio_transcript.delta", delta: "两台电脑在线。" }));
          ws.send(JSON.stringify({ type: "response.audio.delta", delta: Buffer.from([1, 2, 3, 4]).toString("base64") }));
          ws.send(JSON.stringify({ type: "response.done" }));
        }
      }
    });
  });

  const events: RealtimeBridgeEvent[] = [];
  const spec = buildRealtimeConnectionSpec({
    provider: "qwen-omni-realtime",
    endpoint: `ws://127.0.0.1:${port}/realtime`,
    model: "qwen-omni-turbo-realtime",
    voice: "Chelsie",
  });

  const bridge = new RealtimeVoiceBridge({
    spec,
    instructions: "你是 Kivo。",
    eotProfile: "fast",
    onEvent: (ev) => {
      events.push(ev);
      if (ev.type === "tool_call") {
        bridge.sendToolResult(ev.callId, ev.name, { ok: true, summary: "2 台设备在线" });
      }
    },
  });

  try {
    await bridge.connect(4000);
    bridge.appendAudio(Buffer.from([0, 0, 10, 0]).toString("base64"), 16000);
    bridge.sendText("帮我看下状态");

    const deadline = Date.now() + 3000;
    while (!events.some((e) => e.type === "response_done") && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }

    assert.ok(events.some((e) => e.type === "ready"));
    assert.ok(events.some((e) => e.type === "tool_call" && e.name === "get_cluster_status"));
    assert.ok(events.some((e) => e.type === "assistant_audio_delta"));
    const done = events.find((e) => e.type === "response_done");
    assert.ok(done && done.type === "response_done" && done.fullText === "两台电脑在线。");

    bridge.cancelResponse();
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(receivedFrames.some((f) => f.type === "session.update"));
    assert.ok(receivedFrames.some((f) => f.type === "input_audio_buffer.append"));
    assert.ok(receivedFrames.some((f) => f.type === "response.cancel"));
    assert.ok(receivedFrames.some((f) => f.type === "output_audio_buffer.clear"));

    const probe = await testRealtimeHandshake({
      provider: "qwen-omni-realtime",
      endpoint: `ws://127.0.0.1:${port}/realtime`,
    });
    assert.equal(probe.ok, true);
    assert.ok(typeof probe.handshakeMs === "number");
  } finally {
    bridge.close("test_done");
    await stopWss(wss);
  }
});

test("RealtimeVoiceBridge handles Bailian session.created -> session.update -> session.updated and minimal fallback", async () => {
  const { wss, port } = await startWss();
  const seenUpdates: Array<Record<string, unknown>> = [];

  wss.on("connection", (ws) => {
    ws.send(JSON.stringify({ type: "session.created", session: { id: "s-bailian" } }));
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
      if (msg.type === "session.update") {
        seenUpdates.push(msg);
        if (seenUpdates.length === 1) {
          // Simulate a strict endpoint rejecting extended fields once -> bridge should retry minimal setup
          ws.send(JSON.stringify({ type: "error", error: { message: "unsupported field tools" } }));
        } else {
          ws.send(JSON.stringify({ type: "session.updated" }));
        }
      }
    });
  });

  const spec = buildRealtimeConnectionSpec({
    provider: "qwen-omni-realtime",
    endpoint: `ws://127.0.0.1:${port}/api-ws/v1/realtime`,
    model: "qwen3.8-omni-flash-realtime",
    voice: "Tina",
  });

  const events: RealtimeBridgeEvent[] = [];
  const bridge = new RealtimeVoiceBridge({
    spec,
    instructions: "你是 Kivo。",
    onEvent: (ev) => events.push(ev),
  });

  try {
    await bridge.connect(4000);
    assert.equal(seenUpdates.length, 2);
    const firstSession = seenUpdates[0].session as Record<string, unknown>;
    assert.equal(firstSession.input_audio_format, "pcm");
    assert.equal(firstSession.output_audio_format, "pcm");
    assert.ok(firstSession.audio);
    assert.ok(events.some((e) => e.type === "ready" && e.model === "qwen3.8-omni-flash-realtime"));
  } finally {
    bridge.close("bailian_test_done");
    await stopWss(wss);
  }
});

test("RealtimeVoiceBridge handles Gemini Live setupComplete, inline audio, and toolCall", async () => {
  const received: Array<Record<string, unknown>> = [];
  const { wss, port } = await startWss();

  wss.on("connection", (ws) => {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
      received.push(msg);
      if ("setup" in msg) {
        ws.send(JSON.stringify({ setupComplete: {} }));
      } else if ("clientContent" in msg) {
        ws.send(
          JSON.stringify({
            toolCall: {
              functionCalls: [{ id: "g-call-1", name: "get_cluster_status", args: {} }],
            },
          }),
        );
      } else if ("toolResponse" in msg) {
        ws.send(
          JSON.stringify({
            serverContent: {
              outputTranscription: { text: "全部空闲。" },
              modelTurn: {
                parts: [
                  {
                    inlineData: {
                      mimeType: "audio/pcm;rate=24000",
                      data: Buffer.from([5, 6, 7, 8]).toString("base64"),
                    },
                  },
                ],
              },
              turnComplete: true,
            },
          }),
        );
      }
    });
  });

  const events: RealtimeBridgeEvent[] = [];
  const spec = buildRealtimeConnectionSpec({
    provider: "gemini-live",
    endpoint: `ws://127.0.0.1:${port}/gemini`,
    model: "gemini-2.5-flash-native-audio-preview-09-2025",
  });
  const bridge = new RealtimeVoiceBridge({
    spec,
    instructions: "Kivo Gemini Live",
    onEvent: (ev) => {
      events.push(ev);
      if (ev.type === "tool_call") {
        bridge.sendToolResult(ev.callId, ev.name, { ok: true });
      }
    },
  });

  try {
    await bridge.connect(4000);
    bridge.sendText("设备忙吗");
    const deadline = Date.now() + 3000;
    while (!events.some((e) => e.type === "response_done") && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }

    assert.ok(received.some((m) => "setup" in m));
    assert.ok(received.some((m) => "toolResponse" in m));
    assert.ok(events.some((e) => e.type === "assistant_audio_delta" && e.sampleRate === 24000));
    const done = events.find((e) => e.type === "response_done");
    assert.ok(done && done.type === "response_done" && done.fullText === "全部空闲。");
  } finally {
    bridge.close("test_done");
    await stopWss(wss);
  }
});

test("CascadeVoiceSession suppresses <kivo_action> tags while streaming and speaks action outcomes", async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
    const chunks = [
      "好的，这就帮你提交。",
      "<kivo_",
      'action>{"type":"dispatch","adapterType":"dsh","nodeId":"n1","prompt":"run tests"}</kivo_action>',
    ];
    for (const c of chunks) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`);
    }
    res.write("data: [DONE]\n\n");
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as { port: number }).port;

  try {
    const session = new CascadeVoiceSession(
      createDefaultVoiceConfig({
        mode: "cascade",
        llm: {
          protocol: "openai-chat",
          baseUrl: `http://127.0.0.1:${port}/v1`,
          apiKey: "sk-local-test",
          model: "test-fast",
        },
      }),
    );

    const sentences: string[] = [];
    const actions: string[] = [];
    for await (const ev of session.streamTurn("帮我派发给 n1 的 dsh 执行 run tests", undefined, {
      actionHandler: async () => ({
        cleanReply: "好的，这就帮你提交。",
        actions: [{ type: "dispatch", ok: true, status: "requires_approval", summary: "任务已进入审批队列", approvalId: "apr-1" }],
      }),
    })) {
      if (ev.type === "sentence" && ev.text) sentences.push(ev.text);
      if (ev.type === "action" && ev.action) actions.push(ev.action.summary);
    }

    assert.equal(sentences.some((s) => s.includes("<kivo_action>")), false);
    assert.ok(sentences.some((s) => s.includes("好的，这就帮你提交")));
    assert.ok(sentences.some((s) => s.includes("任务已进入审批队列")));
    assert.deepEqual(actions, ["任务已进入审批队列"]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("cascade interruption after tool execution starts does not speak or persist the late result", async (t) => {
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    requests.push(String(init.body));
    const content = requests.length === 1 ? "<kivo_action>{}</kivo_action>" : "valid";
    const payload = JSON.stringify({ choices: [{ delta: { content } }] });
    return new Response("data: " + payload + "\n\n");
  });
  const session = new CascadeVoiceSession(createDefaultVoiceConfig({
    llm: { protocol: "openai-chat", apiKey: "offline", model: "test", baseUrl: "http://127.0.0.1:1" },
  }));
  const results: string[] = [];
  for await (const event of session.streamTurn("old", undefined, {
    actionHandler: async () => {
      session.interrupt();
      return { cleanReply: "late-result", actions: [{ type: "query", ok: true, status: "ok", summary: "late-result" }] };
    },
  })) results.push(event.type);
  const next = [];
  for await (const event of session.streamTurn("next")) next.push(event);
  assert.deepEqual(results, ["barge_in"]);
  assert.doesNotMatch(requests[1], /late-result/);
  assert.equal(next.at(-1)?.fullText, "valid");
});

test("cascade interruption during the final sentence blocks subsequent tool invocation", async (t) => {
  const payload = JSON.stringify({ choices: [{ delta: { content: "ok<kivo_action>{}</kivo_action>" } }] });
  t.mock.method(globalThis, "fetch", async () => new Response("data: " + payload + "\n\n"));
  const session = new CascadeVoiceSession(createDefaultVoiceConfig({
    llm: { protocol: "openai-chat", apiKey: "offline", model: "test", baseUrl: "http://127.0.0.1:1" },
  }));
  let calls = 0;
  const results = [];
  for await (const event of session.streamTurn("old", undefined, {
    actionHandler: async () => { calls++; return { cleanReply: "late", actions: [] }; },
  })) {
    results.push(event.type);
    if (event.type === "sentence") session.interrupt();
  }
  assert.equal(calls, 0);
  assert.equal(results.at(-1), "barge_in");
});
