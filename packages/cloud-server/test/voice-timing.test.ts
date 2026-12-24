import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setImmediate as tick } from "node:timers/promises";
import type WebSocket from "ws";
import { createDefaultVoiceConfig, type RealtimeSocketFactory } from "@kivo/voice";
import type { VoiceServerMessage } from "@kivo/protocol";
import { VoiceCallBridge, type VoiceBridgeHost } from "../src/voice-bridge.js";

// Both ends of the bridge are in memory. No credentials, service, device or wall-clock waits.
async function call(overrides: Partial<VoiceBridgeHost> = {}, mode: "realtime" | "cascade" = "realtime") {
  const messages: VoiceServerMessage[] = [];
  const wire: Array<{ type: string; audio?: string; item?: { type: string } }> = [];
  const client = Object.assign(new EventEmitter(), {
    readyState: 1, send: (s: string) => messages.push(JSON.parse(s)), close() {},
  });
  const upstream = Object.assign(new EventEmitter(), {
    readyState: 1, send: (s: string) => wire.push(JSON.parse(s)), close() {},
  });
  const send = (msg: object) => client.emit("message", JSON.stringify(msg));
  const receive = (msg: object) => upstream.emit("message", JSON.stringify(msg));
  const config = createDefaultVoiceConfig({
    mode,
    realtime: { provider: "qwen-omni-realtime", endpoint: "ws://127.0.0.1:1" },
    llm: { protocol: "openai-chat", apiKey: "", model: "offline", baseUrl: "http://127.0.0.1:1" },
  });
  const bridge = new VoiceCallBridge(client as unknown as WebSocket, {
    getVoiceConfig: () => config, getVoiceSystemPrompt: () => "", getClusterContext: () => "",
    getActiveBackgroundTaskIds: () => [], subscribeBackgroundNotice: () => () => {},
    appendCompanionTurn: async () => {}, executeVoiceTool: async () => ({ result: {} }),
    executeCascadeActions: async () => ({ cleanReply: "", actions: [] }),
    socketFactory: (() => upstream) as RealtimeSocketFactory,
    ...overrides,
  });
  send({ type: "start" });
  receive({ type: "session.created" });
  receive({ type: "session.updated" });
  await tick();
  const done = () => {
    const result = messages.findLast((m) => m.type === "turn_done");
    assert.ok(result && result.type === "turn_done");
    return result;
  };
  return { bridge, send, receive, messages, wire, done };
}

test("Qwen advertises two rates and resamples fragmented legacy 24 kHz PCM to one second at 16 kHz", async (t) => {
  const { send, messages, wire } = await call();
  const ready = messages.find(m => m.type === "session_ready");
  assert.ok(ready?.type === "session_ready");
  const input = Buffer.alloc(24000 * 2);
  for (let i = 0; i < input.length; i += 2) input.writeInt16LE(-1234, i);
  for (let offset = 0; offset < input.length; offset += 2048) {
    send({ type: "audio_chunk", pcm16Base64: input.subarray(offset, offset + 2048).toString("base64"), sampleRate: 24000 });
  }
  const received = Buffer.concat(wire.flatMap(m => m.audio ? [Buffer.from(m.audio, "base64")] : []));
  t.diagnostic(JSON.stringify({ ready, input: input.length / 2, received: received.length / 2 }));
  assert.equal(received.length / 2, 16000);
  assert.equal(received.readInt16LE(0), -1234);
  assert.equal(ready.inputSampleRate, 16000);
  assert.equal(ready.outputSampleRate, 24000);
  assert.equal(ready.sampleRate, 24000);
});

test("malformed PCM and impossible rates do not reach the provider", async () => {
  const { send, wire } = await call();
  for (const [sampleRate, pcm16Base64] of [[1, "AAABAA=="], [16000, "AA=="], [24000, "not-pcm!"]]) {
    send({ type: "audio_chunk", pcm16Base64, sampleRate });
  }
  assert.equal(wire.filter(m => m.audio).length, 0);
});

test("text-only response does not manufacture audio from a 275 ms token or 590 ms completion", async (t) => {
  const { send, receive, done } = await call();
  let now = 100000;
  t.mock.method(Date, "now", () => now);
  send({ type: "text_turn", text: "offline" });
  now += 275;
  receive({ type: "response.text.delta", delta: "sample" });
  now += 315;
  receive({ type: "response.done" });
  const { metrics } = done();
  t.diagnostic(JSON.stringify(metrics));
  assert.equal(metrics.llmTtftMs, 275);
  assert.equal(metrics.totalMs, 590);
  assert.equal(metrics.ttfaMs, undefined);
  assert.equal(metrics.firstAudioPacketMs, undefined);
  assert.equal(metrics.timingOrigin, "text_turn");
  assert.equal(metrics.playbackMs, undefined);
});

test("provider speech stop anchors the first nonempty token and valid audio packet independently", async t => {
  const { receive, done } = await call();
  let now = 100000;
  t.mock.method(Date, "now", () => now);
  receive({ type: "input_audio_buffer.speech_started" });
  now += 600;
  receive({ type: "input_audio_buffer.speech_stopped" });
  now += 31;
  receive({ type: "response.audio.delta", delta: "AA==" });
  now += 81;
  receive({ type: "response.text.delta", delta: "first" });
  now += 63;
  receive({ type: "response.audio.delta", delta: "AQACAA==" });
  now += 23;
  receive({ type: "response.audio.delta", delta: "AQACAA==" });
  receive({ type: "response.done" });
  const { metrics } = done();
  t.diagnostic(JSON.stringify(metrics));
  assert.equal(metrics.timingOrigin, "speech_stopped");
  assert.equal(metrics.llmTtftMs, 112);
  assert.equal(metrics.firstAudioPacketMs, 175);
  assert.equal(metrics.ttfaMs, 175);
  assert.equal(metrics.playbackMs, undefined);
  assert.equal(metrics.totalMs, 198);
});

test("without an observed start, receiving audio first cannot give a zero-ms latency", async () => {
  const { receive, done } = await call();
  receive({ type: "response.audio.delta", delta: "AQACAA==" });
  receive({ type: "response.done" });
  const { metrics } = done();
  assert.equal(metrics.ttfaMs, undefined);
  assert.equal(metrics.totalMs, undefined);
  assert.equal(metrics.firstAudioPacketMs, undefined);
});

test("cascade text and ASR duration do not claim a measured audio packet or local playback", async () => {
  const { send, done } = await call({}, "cascade");
  send({ type: "text_turn", text: "offline", asrMs: 145 });
  await tick();
  const { metrics } = done();
  assert.equal(metrics.asrMs, 145);
  assert.equal(metrics.ttfaMs, undefined);
  assert.equal(metrics.firstAudioPacketMs, undefined);
  assert.equal(metrics.playbackMs, undefined);
});

for (const reject of [false, true]) {
  test("a late tool " + (reject ? "failure" : "result") + " cannot resume a cancelled turn", async () => {
    let resolve!: (value: Awaited<ReturnType<VoiceBridgeHost["executeVoiceTool"]>>) => void;
    let fail!: (error: Error) => void;
    const result = new Promise<Awaited<ReturnType<VoiceBridgeHost["executeVoiceTool"]>>>((ok, error) => {
      resolve = ok;
      fail = error;
    });
    const { send, receive, messages, wire, done } = await call({ executeVoiceTool: () => result });
    send({ type: "text_turn", text: "old" });
    receive({ type: "response.function_call_arguments.done", name: "get_cluster_status", call_id: "a" });
    send({ type: "barge_in" });
    send({ type: "text_turn", text: "next" });
    if (reject) fail(new Error("late"));
    else resolve({ result: {}, notice: { type: "status", status: "ok", ok: true, summary: "old" } });
    await tick();
    receive({ type: "response.text.delta", delta: "new" });
    receive({ type: "response.done" });
    assert.equal(messages.filter(m => m.type === "action").length, 0);
    assert.equal(wire.filter(m => m.item?.type === "function_call_output").length, 0);
    assert.equal(done().metrics.actionsCount, 0);
    assert.equal(done().fullText, "new");
  });
}

test("cancelled upstream deltas, tool calls and completion cannot leak into the next turn", async () => {
  let calls = 0;
  const { send, receive, messages, done } = await call({ executeVoiceTool: async () => { calls++; return { result: {} }; } });
  send({ type: "text_turn", text: "old" });
  receive({ type: "response.created", response: { id: "old" } });
  send({ type: "barge_in" });
  receive({ type: "response.audio.delta", response_id: "old", delta: "AQACAA==" });
  send({ type: "text_turn", text: "new" });
  receive({ type: "response.function_call_arguments.done", response_id: "old", name: "get_cluster_status", call_id: "a" });
  receive({ type: "response.text.delta", response_id: "old", delta: "stale" });
  receive({ type: "response.done", response: { id: "old", status: "cancelled" } });
  receive({ type: "response.text.delta", response_id: "new", delta: "valid" });
  receive({ type: "response.done", response: { id: "new" } });
  assert.equal(calls, 0);
  assert.equal(messages.filter(m => m.type === "assistant_audio_delta").length, 0);
  assert.equal(messages.filter(m => m.type === "turn_done").length, 1);
  assert.equal(done().fullText, "valid");
});

test("late provider transcripts from a cancelled input cannot hijack the next spoken turn", async () => {
  const stored: string[] = [];
  const { receive, send, messages } = await call({ appendCompanionTurn: async user => { stored.push(user); } });
  receive({ type: "input_audio_buffer.speech_started", item_id: "first" });
  receive({ type: "input_audio_buffer.speech_stopped", item_id: "first" });
  send({ type: "barge_in" });
  send({ type: "text_turn", text: "new" });
  receive({ type: "conversation.item.input_audio_transcription.completed", item_id: "first", transcript: "old" });
  receive({ type: "response.text.delta", delta: "answer" });
  receive({ type: "response.done" });
  assert.deepEqual(stored, ["new"]);
  assert.equal(messages.filter(m => m.type === "user_transcript").length, 1);
});

test("audio commit measures a first packet at zero without inventing a text latency", async t => {
  const { receive, send, done } = await call();
  t.mock.method(Date, "now", () => 800);
  send({ type: "audio_commit" });
  receive({ type: "response.audio.delta", delta: "AQACAA==" });
  receive({ type: "response.done" });
  assert.equal(done().metrics.timingOrigin, "audio_commit");
  assert.equal(done().metrics.firstAudioPacketMs, 0);
  assert.equal(done().metrics.llmTtftMs, undefined);
});

test("a replacement session discards the interrupted tool callback", async () => {
  let finish!: () => void;
  const pending = new Promise<void>(ok => { finish = ok; });
  const { receive, send, wire } = await call({ executeVoiceTool: async () => { await pending; return { result: {} }; } });
  send({ type: "text_turn", text: "old" });
  receive({ type: "response.function_call_arguments.done", name: "get_cluster_status", call_id: "a" });
  send({ type: "start", preferredMode: "cascade" });
  send({ type: "text_turn", text: "new" });
  finish();
  await tick();
  assert.equal(wire.filter(m => m.item?.type === "function_call_output").length, 0);
});

test("a spoken tool preamble is not the final response while its tool is still pending", async () => {
  const { send, receive, messages, wire, done } = await call();
  send({ type: "text_turn", text: "query" });
  receive({ type: "response.text.delta", response_id: "r1", delta: "checking " });
  receive({ type: "response.function_call_arguments.done", response_id: "r1", name: "get_cluster_status", call_id: "a" });
  receive({ type: "response.done", response: { id: "r1", output: [{ type: "message" }, { type: "function_call" }] } });
  await tick();
  assert.equal(messages.filter(m => m.type === "turn_done").length, 0);
  assert.equal(wire.filter(m => m.item?.type === "function_call_output").length, 1);
  receive({ type: "response.text.delta", response_id: "r2", delta: "ok" });
  receive({ type: "response.done", response: { id: "r2" } });
  assert.equal(done().fullText, "checking ok");
});

test("a provider interruption identifies the exact client playback to cancel", async () => {
  const { send, receive, messages } = await call();
  send({ type: "text_turn", text: "query" });
  receive({ type: "response.audio.delta", response_id: "r1", delta: "AQACAA==" });
  const playing = messages.find(m => m.type === "assistant_audio_delta");
  receive({ type: "input_audio_buffer.speech_started", item_id: "next" });
  const interrupted = messages.find(m => m.type === "turn_interrupted");
  assert.ok(interrupted && interrupted.type === "turn_interrupted");
  assert.equal(interrupted.turnId, playing?.turnId);
  receive({ type: "response.audio.delta", response_id: "r1", delta: "AQACAA==" });
  receive({ type: "input_audio_buffer.speech_stopped", item_id: "next" });
  receive({ type: "response.audio.delta", response_id: "r2", delta: "AQACAA==" });
  assert.equal(messages.filter(m => m.type === "assistant_audio_delta").length, 2);
});

test("a failed realtime channel cannot inject stale frames after a cascade failover", async () => {
  const { send, receive, messages, done } = await call();
  send({ type: "text_turn", text: "first" });
  receive({ type: "error", error: { message: "offline fixture" } });
  assert.ok(messages.some(m => m.type === "failover"));
  send({ type: "text_turn", text: "second" });
  receive({ type: "response.audio.delta", delta: "AQACAA==" });
  receive({ type: "response.done" });
  await tick();
  assert.equal(messages.filter(m => m.type === "assistant_audio_delta").length, 0);
  assert.equal(done().metrics.engine, "cascade");
  assert.equal(done().metrics.failoverFrom, "realtime");
  assert.equal(done().metrics.firstAudioPacketMs, undefined);
});
