import type { RealtimeVoiceProvider, VoiceConfig, VoiceEotProfile } from "@kivo/protocol";
import { EOT_SILENCE_MS, Pcm16Resampler, validVoiceRate } from "@kivo/protocol";
import WebSocket from "ws";

export type RealtimeWireFlavor = "openai" | "gemini";

export interface RealtimeConnectionSpec {
  provider: RealtimeVoiceProvider;
  flavor: RealtimeWireFlavor;
  url: string;
  headers: Record<string, string>;
  model: string;
  voice: string;
  inputSampleRate: number;
  outputSampleRate: number;
}

export interface RealtimeToolDeclaration {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export type RealtimeBridgeEvent =
  | { type: "ready"; provider: RealtimeVoiceProvider; model: string; outputSampleRate: number }
  | { type: "user_speech_started" }
  | { type: "user_speech_stopped" }
  | { type: "user_transcript"; text: string; final: boolean }
  | { type: "assistant_text_delta"; text: string }
  | { type: "assistant_audio_delta"; pcm16Base64: string; sampleRate: number }
  | { type: "tool_call"; callId: string; name: string; args: Record<string, unknown> }
  | { type: "interrupted" }
  | { type: "response_done"; fullText: string }
  | { type: "error"; message: string; fatal: boolean }
  | { type: "closed"; reason: string };

export class RealtimeUnavailableError extends Error {
  constructor(
    message: string,
    public readonly code: "NO_CONFIG" | "NO_KEY" | "HANDSHAKE_FAILED" | "TIMEOUT" | "UPSTREAM_ERROR",
  ) {
    super(message);
    this.name = "RealtimeUnavailableError";
  }
}

export const KIVO_REALTIME_TOOLS: RealtimeToolDeclaration[] = [
  {
    name: "get_cluster_status",
    description: "查询当前所有已连接电脑、运行中 Agent 任务、空闲设备与待审批请求的最新实时状态。",
    parameters: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "dispatch_agent_task",
    description:
      "在用户明确口头要求派发任务给指定电脑上的编程 Agent 时调用。会严格经过 Kivo 权限策略与审批中心校验，绝不越权执行。",
    parameters: {
      type: "object",
      properties: {
        nodeId: { type: "string", description: "目标设备 nodeId 或设备名（如 Theresa、WIN-0U9MBD4ERIP）" },
        adapterType: {
          type: "string",
          enum: ["antigravity", "codex", "dsh", "claude-code", "cursor"],
          description: "目标 Agent 类型",
        },
        prompt: { type: "string", description: "具体任务描述" },
        workspacePath: { type: "string", description: "可选的目标工作目录绝对路径" },
      },
      required: ["adapterType", "prompt"],
    },
  },
  {
    name: "list_desktop_windows",
    description: "查看指定电脑上当前打开的可见桌面软件窗口（如微信、浏览器、记事本、创作发布工具等）。",
    parameters: {
      type: "object",
      properties: {
        nodeId: { type: "string", description: "目标电脑名称或 nodeId（留空则选当前唯一在线电脑）" },
      },
    },
  },
  {
    name: "start_cua_workflow",
    description:
      "在指定电脑的已打开窗口中执行受控桌面自动化（支持任意软件的自由多步 UIA+视觉操作，也支持微信文件传输助手、作品发布、草稿预填等模板）。任何发送/发布/删除等不可逆步骤在非完全访问模式下都会自动停在确认闸口等待用户批准。",
    parameters: {
      type: "object",
      properties: {
        nodeId: { type: "string", description: "目标电脑名称或 nodeId" },
        templateId: {
          type: "string",
          enum: ["autonomous", "wechat-file-transfer", "creator-publish-gate", "desktop-draft-fill", "gui-error-locator"],
          description: "可选工作流模板；任意自由操作请传 autonomous",
        },
        goal: { type: "string", description: "自由多步桌面操作目标（例如：点击右上角星标按钮并在输入框填入三行清单）" },
        windowTitleHint: { type: "string", description: "目标窗口标题或进程关键字（如 微信、记事本、创作中心）" },
        draftText: { type: "string", description: "需要预填的文字草稿" },
        draftTitle: { type: "string", description: "可选的作品标题" },
        attachmentPath: { type: "string", description: "可选的本地附件绝对路径" },
      },
      required: ["windowTitleHint"],
    },
  },
  {
    name: "emergency_stop_cua",
    description: "当用户口头要求停止、别动、急停或撤权桌面操控时立即调用，立刻冻结全部设备的桌面自动化并撤销窗口授权。",
    parameters: {
      type: "object",
      properties: {
        reason: { type: "string", description: "停止原因" },
      },
    },
  },
];

const DEFAULT_ENDPOINTS: Record<RealtimeVoiceProvider, { url: string; model: string; voice: string; flavor: RealtimeWireFlavor }> = {
  "qwen-omni-realtime": {
    url: "wss://dashscope.aliyuncs.com/api-ws/v1/realtime",
    model: "qwen3.8-omni-flash-realtime",
    voice: "Tina",
    flavor: "openai",
  },
  "openai-realtime": {
    url: "wss://api.openai.com/v1/realtime",
    model: "gpt-4o-realtime-preview",
    voice: "alloy",
    flavor: "openai",
  },
  "gemini-live": {
    url: "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
    model: "gemini-2.5-flash-native-audio-preview-09-2025",
    voice: "Aoede",
    flavor: "gemini",
  },
  "custom-realtime": {
    url: "",
    model: "gpt-4o-realtime-preview",
    voice: "alloy",
    flavor: "openai",
  },
};

/**
 * Resolve WebSocket URL, headers, model, voice, and wire flavor for any supported Realtime provider.
 * Throws RealtimeUnavailableError when required endpoint or key is missing so callers can cleanly fail over.
 */
export function buildRealtimeConnectionSpec(config: VoiceConfig["realtime"] | undefined): RealtimeConnectionSpec {
  if (!config) {
    throw new RealtimeUnavailableError("未配置 Realtime 实时语音引擎", "NO_CONFIG");
  }
  const provider: RealtimeVoiceProvider = config.provider || "qwen-omni-realtime";
  const preset = DEFAULT_ENDPOINTS[provider] ?? DEFAULT_ENDPOINTS["custom-realtime"];
  const rawEndpoint = (config.endpoint?.trim() || preset.url).trim();
  if (!rawEndpoint || !/^wss?:\/\//i.test(rawEndpoint)) {
    throw new RealtimeUnavailableError(`Realtime 地址无效（需要 ws:// 或 wss://）`, "NO_CONFIG");
  }

  const apiKey = config.apiKey?.trim() || "";
  const isLoopback = /^wss?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?/i.test(rawEndpoint);
  if (!apiKey && !isLoopback) {
    throw new RealtimeUnavailableError(`未填写 ${provider} 的 API Key`, "NO_KEY");
  }

  const model = config.model?.trim() || preset.model;
  const voice = config.voice?.trim() || preset.voice;
  const flavor: RealtimeWireFlavor = preset.flavor;
  const headers: Record<string, string> = {};
  let url = rawEndpoint;

  if (flavor === "gemini") {
    const parsed = new URL(rawEndpoint);
    if (apiKey && !parsed.searchParams.has("key")) {
      parsed.searchParams.set("key", apiKey);
    }
    url = parsed.toString();
  } else {
    const parsed = new URL(rawEndpoint);
    if (model && !parsed.searchParams.has("model")) {
      parsed.searchParams.set("model", model);
    }
    url = parsed.toString();
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    if (provider === "openai-realtime") {
      headers["OpenAI-Beta"] = "realtime=v1";
    }
  }

  return {
    provider,
    flavor,
    url,
    headers,
    model,
    voice,
    inputSampleRate: validVoiceRate(config.inputSampleRate)
      ? config.inputSampleRate
      : flavor === "gemini" || provider === "qwen-omni-realtime" ? 16000 : 24000,
    outputSampleRate: 24000,
  };
}

function validPcm16(data: string): boolean {
  if (typeof data !== "string" || !data || data.length % 4 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(data)) return false;
  const bytes = Buffer.byteLength(data, "base64");
  return bytes > 0 && bytes % 2 === 0;
}

export interface SocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: "open", listener: () => void): void;
  on(event: "message", listener: (data: WebSocket.RawData) => void): void;
  on(event: "error", listener: (err: Error) => void): void;
  on(event: "close", listener: (code: number, reason: Buffer) => void): void;
}

export type RealtimeSocketFactory = (url: string, headers: Record<string, string>) => SocketLike;

const defaultSocketFactory: RealtimeSocketFactory = (url, headers) =>
  new WebSocket(url, { headers, handshakeTimeout: 8000 });

export interface RealtimeBridgeOptions {
  spec: RealtimeConnectionSpec;
  instructions: string;
  eotProfile?: VoiceEotProfile;
  tools?: RealtimeToolDeclaration[];
  onEvent: (ev: RealtimeBridgeEvent) => void;
  socketFactory?: RealtimeSocketFactory;
}

/**
 * Unified Native Realtime WebSocket Bridge supporting:
 * - Qwen-Omni-Realtime (Alibaba DashScope, domestic low-latency)
 * - OpenAI Realtime API
 * - Gemini Live API (BidiGenerateContent)
 * - Custom OpenAI-Realtime-compatible relays
 */
export class RealtimeVoiceBridge {
  private ws: SocketLike | null = null;
  private closed = false;
  private sessionSetupSent = false;
  private sessionFallbackTried = false;
  private assistantTextBuf = "";
  private inputResampler?: Pcm16Resampler;
  private responseId?: string;
  private inputItemId?: string;
  private readonly cancelledIds = new Set<string>();
  private awaitingInput = false;
  private readonly spec: RealtimeConnectionSpec;
  private readonly instructions: string;
  private readonly eotProfile: VoiceEotProfile;
  private readonly tools: RealtimeToolDeclaration[];
  private readonly onEvent: (ev: RealtimeBridgeEvent) => void;
  private readonly socketFactory: RealtimeSocketFactory;

  constructor(opts: RealtimeBridgeOptions) {
    this.spec = opts.spec;
    this.instructions = opts.instructions;
    this.eotProfile = opts.eotProfile ?? "balanced";
    this.tools = opts.tools ?? KIVO_REALTIME_TOOLS;
    this.onEvent = opts.onEvent;
    this.socketFactory = opts.socketFactory ?? defaultSocketFactory;
  }

  async connect(timeoutMs = 8000): Promise<void> {
    if (this.closed) throw new RealtimeUnavailableError("连接已关闭", "HANDSHAKE_FAILED");
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) {
          this.closed = true;
          try {
            this.ws?.close();
          } catch {
            /* ignore */
          }
          this.ws = null;
          reject(err);
        } else {
          resolve();
        }
      };

      const timer = setTimeout(() => {
        this.close("timeout");
        done(new RealtimeUnavailableError(`Realtime 握手超时（${timeoutMs}ms）`, "TIMEOUT"));
      }, timeoutMs);

      let ws: SocketLike;
      try {
        ws = this.socketFactory(this.spec.url, this.spec.headers);
      } catch (err) {
        done(new RealtimeUnavailableError(err instanceof Error ? err.message : "无法建立 WebSocket", "HANDSHAKE_FAILED"));
        return;
      }
      this.ws = ws;

      ws.on("open", () => {
        try {
          if (this.spec.flavor === "gemini") {
            this.sendSessionSetup();
            return;
          }
          // Alibaba Bailian Qwen-Omni expects session.update right after session.created.
          // Send immediately for standard OpenAI/custom relays, or wait briefly for session.created on Qwen-Omni.
          if (this.spec.provider === "qwen-omni-realtime") {
            const fallbackTimer = setTimeout(() => {
              if (!this.closed && !this.sessionSetupSent) {
                this.sendSessionSetup();
                this.onEvent({
                  type: "ready",
                  provider: this.spec.provider,
                  model: this.spec.model,
                  outputSampleRate: this.spec.outputSampleRate,
                });
                done();
              }
            }, 350);
            fallbackTimer.unref?.();
          } else {
            this.sendSessionSetup();
            this.onEvent({
              type: "ready",
              provider: this.spec.provider,
              model: this.spec.model,
              outputSampleRate: this.spec.outputSampleRate,
            });
            done();
          }
        } catch (err) {
          done(new RealtimeUnavailableError(err instanceof Error ? err.message : "初始化会话失败", "HANDSHAKE_FAILED"));
        }
      });

      ws.on("message", (raw) => {
        if (this.closed) return;
        const text = typeof raw === "string" ? raw : Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw);
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(text) as Record<string, unknown>;
        } catch {
          return;
        }
        if (this.spec.flavor === "gemini") {
          if ("setupComplete" in msg && !settled) {
            this.onEvent({
              type: "ready",
              provider: this.spec.provider,
              model: this.spec.model,
              outputSampleRate: this.spec.outputSampleRate,
            });
            done();
          }
          this.handleGeminiMessage(msg);
        } else {
          const msgType = String(msg.type ?? "");
          if (msgType === "session.created" && !this.sessionSetupSent) {
            this.sendSessionSetup();
          } else if (msgType === "session.updated" && !settled) {
            this.onEvent({
              type: "ready",
              provider: this.spec.provider,
              model: this.spec.model,
              outputSampleRate: this.spec.outputSampleRate,
            });
            done();
          } else if (msgType === "error" && !settled) {
            const errObj = msg.error as Record<string, unknown> | undefined;
            const errMsg = String(errObj?.message ?? msg.message ?? "Realtime session rejected");
            if (this.spec.provider === "qwen-omni-realtime" && !this.sessionFallbackTried) {
              // Retry once with minimal Bailian session.update (in case a specific model/region rejects tools or audio fields)
              this.sessionFallbackTried = true;
              this.sendMinimalBailianSetup();
              return;
            }
            done(new RealtimeUnavailableError(errMsg, "HANDSHAKE_FAILED"));
            return;
          }
          this.handleOpenAiMessage(msg);
        }
      });

      ws.on("error", (err) => {
        if (!settled) {
          done(new RealtimeUnavailableError(`Realtime 连接失败：${err.message}`, "HANDSHAKE_FAILED"));
        } else if (!this.closed) {
          this.onEvent({ type: "error", message: err.message || "Realtime 连接异常", fatal: true });
        }
      });

      ws.on("close", (code, reasonBuf) => {
        const reason = reasonBuf?.toString("utf8") || `code=${code}`;
        if (!settled) {
          done(new RealtimeUnavailableError(`Realtime 远端关闭连接（${reason}）`, "HANDSHAKE_FAILED"));
        } else if (!this.closed) {
          this.closed = true;
          this.onEvent({ type: "closed", reason });
        }
      });
    });
  }

  private sendJson(payload: Record<string, unknown>): void {
    if (!this.ws || this.closed || this.ws.readyState !== 1) return;
    this.ws.send(JSON.stringify(payload));
  }

  private sendSessionSetup(): void {
    this.sessionSetupSent = true;
    const silenceMs = EOT_SILENCE_MS[this.eotProfile]?.baseMs ?? 1000;
    if (this.spec.flavor === "gemini") {
      const modelName = this.spec.model.startsWith("models/") ? this.spec.model : `models/${this.spec.model}`;
      this.sendJson({
        setup: {
          model: modelName,
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName: this.spec.voice,
                },
              },
            },
          },
          systemInstruction: {
            parts: [{ text: this.instructions }],
          },
          ...(this.tools.length
            ? {
                tools: [
                  {
                    functionDeclarations: this.tools.map((t) => ({
                      name: t.name,
                      description: t.description,
                      parameters: t.parameters,
                    })),
                  },
                ],
              }
            : {}),
        },
      });
      return;
    }

    if (this.spec.provider === "qwen-omni-realtime") {
      const isQwen35Or38 = /qwen3\.[58]/i.test(this.spec.model);
      this.sendJson({
        type: "session.update",
        session: {
          modalities: ["text", "audio"],
          instructions: this.instructions,
          voice: this.spec.voice,
          input_audio_format: isQwen35Or38 ? "pcm" : "pcm16",
          output_audio_format: isQwen35Or38 ? "pcm" : "pcm24",
          ...(isQwen35Or38
            ? {
                audio: {
                  input: { format: { type: "pcm", sample_rate: this.spec.inputSampleRate } },
                  output: { format: { type: "pcm", sample_rate: this.spec.outputSampleRate } },
                },
              }
            : {}),
          turn_detection: {
            type: "server_vad",
            threshold: 0.5,
            silence_duration_ms: silenceMs,
          },
          ...(this.tools.length
            ? {
                tools: this.tools.map((t) => ({
                  type: "function",
                  name: t.name,
                  description: t.description,
                  parameters: t.parameters,
                })),
              }
            : {}),
        },
      });
      return;
    }

    this.sendJson({
      type: "session.update",
      session: {
        modalities: ["text", "audio"],
        instructions: this.instructions,
        voice: this.spec.voice,
        input_audio_format: "pcm16",
        output_audio_format: "pcm16",
        turn_detection: {
          type: "server_vad",
          threshold: 0.5,
          prefix_padding_ms: 300,
          silence_duration_ms: silenceMs,
        },
        tools: this.tools.map((t) => ({
          type: "function",
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        })),
        tool_choice: "auto",
      },
    });
  }

  private sendMinimalBailianSetup(): void {
    const silenceMs = EOT_SILENCE_MS[this.eotProfile]?.baseMs ?? 1000;
    this.sendJson({
      type: "session.update",
      session: {
        modalities: ["text", "audio"],
        instructions: this.instructions,
        voice: this.spec.voice,
        turn_detection: {
          type: "server_vad",
          threshold: 0.5,
          silence_duration_ms: silenceMs,
        },
      },
    });
  }

  appendAudio(pcm16Base64: string, sampleRate?: number): void {
    if (!pcm16Base64 || this.closed) return;
    const rate = sampleRate === undefined ? this.spec.inputSampleRate : sampleRate;
    if (!validVoiceRate(rate) || !validPcm16(pcm16Base64)) return;
    if (this.spec.flavor === "gemini") {
      this.awaitingInput = false;
      this.sendJson({
        realtimeInput: {
          mediaChunks: [
            {
              mimeType: `audio/pcm;rate=${rate}`,
              data: pcm16Base64,
            },
          ],
        },
      });
      return;
    }
    // OpenAI-style append carries no rate. Convert legacy clients before sending it.
    if (rate !== this.spec.inputSampleRate) {
      if (this.inputResampler?.inputRate !== rate) {
        this.inputResampler = new Pcm16Resampler(rate, this.spec.inputSampleRate);
      }
      const bytes = Buffer.from(pcm16Base64, "base64");
      const pcm = this.inputResampler.push(new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2));
      if (!pcm.length) return;
      pcm16Base64 = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString("base64");
    } else {
      this.inputResampler = undefined;
    }
    this.sendJson({
      type: "input_audio_buffer.append",
      audio: pcm16Base64,
    });
  }

  commitAudio(): void {
    if (this.closed) return;
    this.inputResampler = undefined;
    this.awaitingInput = false;
    if (this.spec.flavor === "gemini") {
      this.sendJson({ clientContent: { turnComplete: true } });
      return;
    }
    this.sendJson({ type: "input_audio_buffer.commit" });
    this.sendJson({ type: "response.create" });
  }

  sendText(text: string): void {
    const clean = text.trim();
    if (!clean || this.closed) return;
    this.awaitingInput = false;
    if (this.spec.flavor === "gemini") {
      this.sendJson({
        clientContent: {
          turns: [{ role: "user", parts: [{ text: clean }] }],
          turnComplete: true,
        },
      });
      return;
    }
    this.sendJson({
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: clean }],
      },
    });
    this.sendJson({ type: "response.create" });
  }

  /**
   * Instant voice barge-in cancellation. Cancels ONLY the active spoken response,
   * never closing the WebSocket or touching background Agent tasks.
   */
  cancelResponse(): void {
    if (this.closed) return;
    this.discardResponse();
    this.inputResampler = undefined;
    if (this.spec.flavor === "openai") {
      this.sendJson({ type: "response.cancel" });
      this.sendJson({ type: "output_audio_buffer.clear" });
    } else {
      // Gemini Live handles barge-in natively on incoming speech or empty turn interruption
      this.sendJson({ clientContent: { turnComplete: false } });
    }
    this.onEvent({ type: "interrupted" });
  }

  sendToolResult(callId: string, name: string, result: Record<string, unknown>): void {
    if (this.closed) return;
    if (this.spec.flavor === "gemini") {
      this.sendJson({
        toolResponse: {
          functionResponses: [
            {
              id: callId,
              name,
              response: result,
            },
          ],
        },
      });
      return;
    }
    this.sendJson({
      type: "conversation.item.create",
      item: {
        type: "function_call_output",
        call_id: callId,
        output: JSON.stringify(result),
      },
    });
    this.sendJson({ type: "response.create" });
  }

  close(reason = "client_close"): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.ws?.close(1000, reason.slice(0, 60));
    } catch {
      /* ignore */
    }
    this.ws = null;
  }

  private discardResponse(): void {
    for (const id of [this.responseId, this.inputItemId]) {
      if (!id) continue;
      this.cancelledIds.add(id);
      if (this.cancelledIds.size > 64) this.cancelledIds.delete(this.cancelledIds.values().next().value!);
    }
    this.responseId = undefined;
    this.inputItemId = undefined;
    this.assistantTextBuf = "";
    this.awaitingInput = true;
  }

  private handleOpenAiMessage(msg: Record<string, unknown>): void {
    const type = String(msg.type ?? "");
    const itemId = typeof msg.item_id === "string" ? msg.item_id : undefined;
    if (itemId && this.cancelledIds.has(itemId)) return;
    if (type === "input_audio_buffer.speech_started") {
      this.discardResponse();
      this.inputItemId = itemId;
      this.onEvent({ type: "user_speech_started" });
      return;
    }
    if (type === "input_audio_buffer.speech_stopped") {
      this.inputItemId = itemId ?? this.inputItemId;
      this.awaitingInput = false;
      this.onEvent({ type: "user_speech_stopped" });
      return;
    }
    if (type === "input_audio_buffer.committed") {
      this.inputItemId = itemId ?? this.inputItemId;
      this.awaitingInput = false;
      return;
    }
    if (type === "conversation.item.input_audio_transcription.completed") {
      if ((this.awaitingInput && !this.inputItemId) || (this.inputItemId && itemId && itemId !== this.inputItemId)) return;
      this.inputItemId = itemId ?? this.inputItemId;
      const transcript = String(msg.transcript ?? "").trim();
      if (transcript) {
        this.awaitingInput = false;
        this.onEvent({ type: "user_transcript", text: transcript, final: true });
      }
      return;
    }
    if (type.startsWith("response.")) {
      const response = msg.response as { id?: string; status?: string } | undefined;
      const id = String(msg.response_id ?? response?.id ?? "");
      if (this.awaitingInput || (id && this.cancelledIds.has(id))) return;
      if (type === "response.done" && response?.status === "cancelled") {
        if (!id || id === this.responseId) this.assistantTextBuf = "";
        return;
      }
      if (id) this.responseId = id;
    }
    if (type === "response.audio.delta" || type === "response.output_audio.delta") {
      const delta = String(msg.delta ?? "");
      if (validPcm16(delta)) {
        this.onEvent({
          type: "assistant_audio_delta",
          pcm16Base64: delta,
          sampleRate: this.spec.outputSampleRate,
        });
      }
      return;
    }
    if (
      type === "response.audio_transcript.delta" ||
      type === "response.output_audio_transcript.delta" ||
      type === "response.text.delta"
    ) {
      const delta = String(msg.delta ?? "");
      if (delta) {
        this.assistantTextBuf += delta;
        this.onEvent({ type: "assistant_text_delta", text: delta });
      }
      return;
    }
    if (type === "response.function_call_arguments.done") {
      const callId = String(msg.call_id ?? msg.item_id ?? "");
      const name = String(msg.name ?? "");
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(String(msg.arguments ?? "{}")) as Record<string, unknown>;
      } catch {
        args = {};
      }
      if (callId && name) {
        this.onEvent({ type: "tool_call", callId, name, args });
      }
      return;
    }
    if (type === "response.done") {
      this.responseId = undefined;
      const respObj = msg.response as { output?: Array<{ type?: string }> } | undefined;
      const outputs = Array.isArray(respObj?.output) ? respObj!.output : [];
      if (outputs.some((item) => item?.type === "function_call")) {
        // A spoken preamble and tool call may be part of the same intermediate response.
        // Keep the turn alive until sendToolResult() elicits the final answer.
        return;
      }
      const fullText = this.assistantTextBuf.trim();
      this.assistantTextBuf = "";
      this.onEvent({ type: "response_done", fullText });
      return;
    }
    if (type === "error") {
      const errObj = msg.error as Record<string, unknown> | undefined;
      const errMsg = String(errObj?.message ?? msg.message ?? "Realtime upstream error");
      const code = String(errObj?.code ?? "");
      const fatal = !/cancel|active_response|no_active_response/i.test(code + " " + errMsg);
      this.onEvent({ type: "error", message: errMsg, fatal });
    }
  }

  private handleGeminiMessage(msg: Record<string, unknown>): void {
    const serverContent = msg.serverContent as Record<string, unknown> | undefined;
    if (this.awaitingInput && !serverContent?.inputTranscription) return;
    if (serverContent) {
      if (serverContent.interrupted) {
        this.assistantTextBuf = "";
        this.onEvent({ type: "interrupted" });
        return;
      }
      const inTx = serverContent.inputTranscription as { text?: string } | undefined;
      if (inTx?.text?.trim()) {
        this.awaitingInput = false;
        this.onEvent({ type: "user_transcript", text: inTx.text.trim(), final: true });
      }
      const outTx = serverContent.outputTranscription as { text?: string } | undefined;
      if (outTx?.text) {
        this.assistantTextBuf += outTx.text;
        this.onEvent({ type: "assistant_text_delta", text: outTx.text });
      }
      const modelTurn = serverContent.modelTurn as { parts?: Array<Record<string, unknown>> } | undefined;
      if (Array.isArray(modelTurn?.parts)) {
        for (const part of modelTurn.parts) {
          if (typeof part.text === "string" && part.text) {
            this.assistantTextBuf += part.text;
            this.onEvent({ type: "assistant_text_delta", text: part.text });
          }
          const inline = part.inlineData as { mimeType?: string; data?: string } | undefined;
          if (inline?.data && validPcm16(inline.data) && (!inline.mimeType || inline.mimeType.startsWith("audio/"))) {
            const rateMatch = inline.mimeType?.match(/rate=(\d+)/);
            this.onEvent({
              type: "assistant_audio_delta",
              pcm16Base64: inline.data,
              sampleRate: rateMatch ? Number(rateMatch[1]) : this.spec.outputSampleRate,
            });
          }
        }
      }
      if (serverContent.turnComplete) {
        const fullText = this.assistantTextBuf.trim();
        this.assistantTextBuf = "";
        this.onEvent({ type: "response_done", fullText });
      }
    }

    const toolCall = msg.toolCall as { functionCalls?: Array<{ id?: string; name?: string; args?: Record<string, unknown> }> } | undefined;
    if (Array.isArray(toolCall?.functionCalls)) {
      for (const fn of toolCall.functionCalls) {
        if (fn.name) {
          this.onEvent({
            type: "tool_call",
            callId: fn.id || `gem-${Date.now()}`,
            name: fn.name,
            args: fn.args ?? {},
          });
        }
      }
    }
  }
}

/**
 * Lightweight handshake test for Models.tsx "测试 Realtime 握手" button.
 */
export async function testRealtimeHandshake(
  config: VoiceConfig["realtime"] | undefined,
  socketFactory?: RealtimeSocketFactory,
): Promise<{ ok: boolean; provider?: string; model?: string; handshakeMs?: number; error?: string }> {
  const started = Date.now();
  try {
    const spec = buildRealtimeConnectionSpec(config);
    const bridge = new RealtimeVoiceBridge({
      spec,
      instructions: "Kivo connectivity check.",
      tools: [],
      onEvent: () => undefined,
      socketFactory,
    });
    await bridge.connect(7000);
    bridge.close("handshake_test_ok");
    return { ok: true, provider: spec.provider, model: spec.model, handshakeMs: Date.now() - started };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Realtime 握手失败" };
  }
}
