import test from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";

const source = buildSync({
  entryPoints: [fileURLToPath(new URL("../web/src/lib/audio.ts", import.meta.url))],
  bundle: true, format: "esm", write: false,
}).outputFiles[0].contents;
const audio = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));

for (const [input, target] of [[48000, 16000], [44100, 16000], [48000, 24000], [44100, 24000]]) {
  test("one second fragmented PCM preserves sample count " + input + " -> " + target, t => {
    let count = 0;
    const mic = new audio.MicVadSession({
      onLevel() {}, onSpeechStart() {}, onUtterance() {},
      onPcm16Chunk(data, rate) {
        assert.equal(rate, target);
        const pcm = Buffer.from(data, "base64");
        count += pcm.length / 2;
        assert.equal(pcm.readInt16LE(0), -16384);
      },
    });
    mic.sampleRate = input;
    mic.setRealtimeStreaming(true, target);
    for (let i = 0; i < input; i += 2048) mic.handleFrame(new Float32Array(Math.min(input - i, 2048)).fill(-0.5));
    t.diagnostic(JSON.stringify({ input, target, count }));
    assert.equal(count, target);
  });
}

test("legacy Qwen handshakes report the output rate, explicit input settings win", () => {
  assert.equal(typeof audio.captureSampleRate, "function");
  const legacy = { provider: "qwen-omni-realtime", sampleRate: 24000 };
  assert.equal(audio.captureSampleRate(legacy), 16000);
  assert.equal(audio.captureSampleRate({ ...legacy, provider: "gemini-live" }), 16000);
  assert.equal(audio.captureSampleRate({ ...legacy, provider: "openai-realtime" }), 24000);
  assert.equal(audio.captureSampleRate({ ...legacy, inputSampleRate: 32000 }), 32000);
});

test("speech end uses the last voiced frame before the silence timeout", t => {
  let now = 1000;
  t.mock.method(performance, "now", () => now);
  t.mock.method(Date, "now", () => now);
  let ended;
  const mic = new audio.MicVadSession({
    onLevel() {}, onSpeechStart() {}, onUtterance(_wav, at) { ended = at; },
  });
  mic.handleFrame(new Float32Array(2048).fill(0.5));
  now += 380;
  mic.handleFrame(new Float32Array(2048).fill(0.25));
  now += 1010;
  mic.handleFrame(new Float32Array(2048));
  assert.equal(ended, 1380);
});

test("playback is observed on the output clock, never on scheduling, mute or flush", t => {
  const original = globalThis.AudioContext;
  t.after(() => { if (original) globalThis.AudioContext = original; else delete globalThis.AudioContext; });
  const callbacks = new Map();
  let next = 0;
  t.mock.method(globalThis, "setTimeout", fn => { callbacks.set(++next, fn); return next; });
  t.mock.method(globalThis, "clearTimeout", id => callbacks.delete(id));
  const poll = () => { for (const [id, fn] of [...callbacks]) { callbacks.delete(id); fn(); } };
  let at = 0;
  globalThis.AudioContext = class {
    state = "running";
    currentTime = 0;
    createGain() { return { gain: { setValueAtTime() {} }, connect() {} }; }
    createBuffer(_n, size, rate) { return { duration: size / rate, getChannelData: () => new Float32Array(size) }; }
    createBufferSource() { return { connect() {}, start() {}, stop() {}, disconnect() {} }; }
    getOutputTimestamp() { return { contextTime: at, performanceTime: 1000 + at * 1000 }; }
  };
  const events = [];
  const player = new audio.PcmStreamPlayer();
  const enqueue = () => player.enqueueBase64(Buffer.alloc(4800, 1).toString("base64"), 24000, time => events.push(time));
  enqueue();
  assert.deepEqual(events, []);
  poll();
  assert.deepEqual(events, []);
  at = 0.014;
  poll();
  assert.deepEqual(events, [1014]);
  enqueue();
  player.flush();
  at = 0.25;
  poll();
  player.setMuted(true);
  enqueue();
  poll();
  assert.deepEqual(events, [1014]);
  assert.equal(callbacks.size, 0);
});

test("local playback may arrive before or after turn_done and cannot cross turn boundaries", () => {
  assert.equal(typeof audio.VoicePlaybackTiming, "function");
  const timing = new audio.VoicePlaybackTiming();
  timing.begin("speech_end", 100);
  timing.bind("a");
  timing.played("a", 455);
  timing.played("a", 500);
  assert.deepEqual(timing.metrics("a"), { playbackOrigin: "speech_end", playbackMs: 355 });
  timing.begin("text_send", 700);
  timing.bind("b");
  timing.played("a", 740);
  assert.deepEqual(timing.metrics("b"), {});
  timing.played("b", 800);
  assert.deepEqual(timing.metrics("b"), { playbackOrigin: "text_send", playbackMs: 100 });
  timing.reset();
  timing.played("b", 900);
  assert.deepEqual(timing.metrics("b"), {});
});

test("a legacy server's inferred ttfa value is never presented as a measured first packet", () => {
  assert.equal(typeof audio.voiceMetricLabel, "function");
  const packet = { timingOrigin: "speech_stopped", llmTtftMs: 112, firstAudioPacketMs: 175 };
  assert.equal(audio.voiceMetricLabel({ ttfaMs: 100 }), undefined);
  assert.equal(audio.voiceMetricLabel({ ttfaMs: 100, llmTtftMs: 100 }), "首字 100 ms");
  assert.equal(audio.voiceMetricLabel(packet), "首包 175 ms");
  assert.equal(audio.voiceMetricLabel({ ...packet, playbackMs: 345, playbackOrigin: "speech_end" }), "播放 345 ms");
  assert.equal(audio.voiceMetricLabel({ playbackOrigin: "text_send", playbackMs: 0 }), "播放 0 ms");
});

test("push to talk commits only once at the actual release of an active recording", t => {
  const commits = [];
  t.mock.method(performance, "now", () => 800);
  const mic = new audio.MicVadSession({
    onLevel() {}, onSpeechStart() {}, onUtterance() {}, onRealtimeCommit(at) { commits.push(at); },
  });
  mic.stream = {};
  mic.setRealtimeStreaming(true, 16000);
  mic.startManual();
  mic.handleFrame(new Float32Array(2048).fill(0.3));
  mic.stopManual();
  mic.stopManual();
  assert.deepEqual(commits, [800]);
});

test("a delayed microphone grant after hangup is released without activating capture", async t => {
  const grant = Promise.withResolvers();
  let stops = 0;
  const previous = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: () => grant.promise } });
  t.after(() => { if (previous) Object.defineProperty(navigator, "mediaDevices", previous); else delete navigator.mediaDevices; });
  const mic = new audio.MicVadSession({ onLevel() {}, onSpeechStart() {}, onUtterance() {} });
  const started = mic.start();
  mic.stop();
  grant.resolve({ getTracks: () => [{ stop() { stops++; } }] });
  assert.equal(await started, false);
  assert.equal(stops, 1);
});

test("non-integral durations retain PCM values and sample count across arbitrary splits", () => {
  const input = Float32Array.from({ length: 17173 }, (_, i) => ((i % 173) - 86) / 100);
  function convert(size) {
    const chunks = [];
    const mic = new audio.MicVadSession({
      onLevel() {}, onSpeechStart() {}, onUtterance() {},
      onPcm16Chunk(data) { chunks.push(Buffer.from(data, "base64")); },
    });
    mic.sampleRate = 44100;
    mic.setRealtimeStreaming(true, 16000);
    for (let i = 0; i < input.length; i += size) mic.handleFrame(input.subarray(i, i + size));
    return Buffer.concat(chunks);
  }
  const expected = convert(input.length);
  assert.equal(expected.length / 2, Math.floor(input.length * 16000 / 44100));
  for (const size of [5, 127, 2048]) assert.deepEqual(convert(size), expected);
});
