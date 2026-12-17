import test from "node:test";
import assert from "node:assert/strict";
import {
  CascadeVoiceSession,
  StreamingSentenceChunker,
  buildProviderHttpRequest,
  buildTtsHttpRequest,
  createDefaultVoiceConfig,
  extractTokenFromStreamLine,
  resolveAsrEndpoint,
} from "../src/index.js";

test("StreamingSentenceChunker splits early at Chinese punctuation and strips markdown", () => {
  const chunker = new StreamingSentenceChunker({ minSoftBreakChars: 8 });
  const out: string[] = [];

  out.push(...chunker.push("**好的**，我帮你看了一下家里台式机，"));
  out.push(...chunker.push("Antigravity 正在跑测试。"));
  out.push(...chunker.push("DSH 目前空闲"));
  out.push(...chunker.flush());

  assert.equal(out.length, 3);
  assert.equal(out[0], "好的，我帮你看了一下家里台式机，");
  assert.equal(out[1], "Antigravity 正在跑测试。");
  assert.equal(out[2], "DSH 目前空闲");
});

test("multi-protocol HTTP builder & stream parser support all 5 protocols", () => {
  const messages = [
    { role: "system" as const, content: "Be brief" },
    { role: "user" as const, content: "Hello" },
  ];

  // 1. OpenAI Chat Compatible
  const oai = buildProviderHttpRequest({
    protocol: "openai-chat",
    baseUrl: "https://api.deepseek.com/v1",
    apiKey: "sk-test",
    model: "deepseek-chat",
    messages,
  });
  assert.equal(oai.url, "https://api.deepseek.com/v1/chat/completions");
  assert.equal(
    extractTokenFromStreamLine("openai-chat", 'data: {"choices":[{"delta":{"content":"你好"}}]}'),
    "你好"
  );

  // 2. OpenAI Responses
  const resp = buildProviderHttpRequest({
    protocol: "openai-responses",
    baseUrl: "https://api.openai.com/v1",
    apiKey: "sk-test",
    model: "gpt-4.1-mini",
    messages,
  });
  assert.equal(resp.url, "https://api.openai.com/v1/responses");
  assert.equal(
    extractTokenFromStreamLine("openai-responses", 'data: {"type":"response.output_text.delta","delta":"Hi"}'),
    "Hi"
  );

  // 3. Anthropic Messages
  const ant = buildProviderHttpRequest({
    protocol: "anthropic-messages",
    baseUrl: "https://api.anthropic.com/v1",
    apiKey: "sk-ant",
    model: "claude-sonnet-4-5",
    messages,
  });
  assert.equal(ant.url, "https://api.anthropic.com/v1/messages");
  assert.equal(ant.headers["x-api-key"], "sk-ant");
  assert.equal(
    extractTokenFromStreamLine(
      "anthropic-messages",
      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"收到"}}'
    ),
    "收到"
  );

  // 4. Gemini Native
  const gem = buildProviderHttpRequest({
    protocol: "gemini-generate",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    apiKey: "AIza-test",
    model: "gemini-2.5-flash",
    messages,
  });
  assert.equal(
    gem.url,
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse"
  );
  assert.equal(
    extractTokenFromStreamLine(
      "gemini-generate",
      'data: {"candidates":[{"content":{"parts":[{"text":"在线"}]}}]}'
    ),
    "在线"
  );

  // 5. Ollama Native
  const oll = buildProviderHttpRequest({
    protocol: "ollama-native",
    baseUrl: "http://127.0.0.1:11434",
    model: "qwen2.5:7b",
    messages,
  });
  assert.equal(oll.url, "http://127.0.0.1:11434/api/chat");
  assert.equal(
    extractTokenFromStreamLine("ollama-native", '{"message":{"role":"assistant","content":"本地已就绪"}}'),
    "本地已就绪"
  );
});

test("CascadeVoiceSession returns graceful spoken summary without API key", async () => {
  const session = new CascadeVoiceSession(
    createDefaultVoiceConfig({
      llm: {
        protocol: "openai-chat",
        baseUrl: "https://api.deepseek.com/v1",
        model: "deepseek-chat",
        apiKey: "",
      },
    })
  );
  const events = [];
  for await (const ev of session.streamTurn("汇报状态", "2台机子在线，1个任务运行中")) {
    events.push(ev);
  }
  assert.ok(events.some((e) => e.type === "sentence"));
  assert.ok(events.some((e) => e.type === "done"));
});

test("speech TTS and ASR request builders format OpenAI/SiliconFlow/Kokoro endpoints", () => {
  const ttsReq = buildTtsHttpRequest("你好世界", {
    provider: "cosyvoice",
    endpoint: "https://api.siliconflow.cn/v1",
    apiKey: "sk-sf",
    voice: "FunAudioLLM/CosyVoice2-0.5B:anna",
  });
  assert.ok(ttsReq);
  assert.equal(ttsReq.url, "https://api.siliconflow.cn/v1/audio/speech");
  assert.equal(ttsReq.headers.Authorization, "Bearer sk-sf");
  assert.equal(ttsReq.body.model, "FunAudioLLM/CosyVoice2-0.5B");
  assert.equal(ttsReq.body.voice, "FunAudioLLM/CosyVoice2-0.5B:anna");

  assert.equal(buildTtsHttpRequest("test", { provider: "browser-speech" }), null);
  assert.equal(
    resolveAsrEndpoint("https://api.groq.com/openai/v1"),
    "https://api.groq.com/openai/v1/audio/transcriptions"
  );
  assert.equal(
    resolveAsrEndpoint("http://127.0.0.1:8080/v1/audio/transcriptions"),
    "http://127.0.0.1:8080/v1/audio/transcriptions"
  );
});
