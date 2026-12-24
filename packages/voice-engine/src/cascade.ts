import {compactContext,type Dialogue} from "@kivo/protocol";
import type { LlmApiProtocol, VoiceConfig } from "@kivo/protocol";
import { StreamingSentenceChunker } from "./chunker.js";
import { streamLlmTokens, type LlmStreamMessage } from "./llm-stream.js";

export interface VoiceActionOutcome {
  type: string;
  ok: boolean;
  status: string;
  summary: string;
  detail?: string;
  approvalId?: string;
}

export interface VoiceStreamEvent {
  type: "token" | "sentence" | "action" | "barge_in" | "done" | "error";
  text?: string;
  fullText?: string;
  ttftMs?: number;
  action?: VoiceActionOutcome;
  actions?: VoiceActionOutcome[];
  error?: string;
}

const ACTION_TAG_OPEN = "<kivo_action>";

function trailingPrefixLength(text: string, marker: string): number {
  const max = Math.min(text.length, marker.length - 1);
  for (let len = max; len > 0; len--) {
    if (text.endsWith(marker.slice(0, len))) return len;
  }
  return 0;
}

export const DEFAULT_VOICE_SYSTEM_PROMPT = [
  "你是 Kivo，用户的多机多 Agent 个人语音管家。",
  "你正在和用户进行实时语音通话：请使用自然口语化的短句回答，优先用 1 到 3 句话说清楚结论。",
  "严禁输出 Markdown 表格、代码块、井号或星号等不适合朗读的符号。",
  "如果需要查询状态或派发任务，直接用自然口语告诉用户结果；不要假装执行未经授权的操作。",
].join("");

export function createDefaultVoiceConfig(overrides: Partial<VoiceConfig> = {}): VoiceConfig {
  const protocol =
    (overrides.llm?.protocol ?? (process.env.KIVO_LLM_PROTOCOL as LlmApiProtocol | undefined)) ??
    "openai-chat";

  return {
    mode: overrides.mode ?? "auto",
    idleHangupSec: overrides.idleHangupSec ?? 120,
    bargeInEnabled: overrides.bargeInEnabled ?? true,
    autoFallback: overrides.autoFallback ?? true,
    eotProfile: overrides.eotProfile ?? "balanced",
    llm: {
      protocol,
      baseUrl: overrides.llm?.baseUrl ?? process.env.KIVO_LLM_BASE_URL ?? "https://api.deepseek.com/v1",
      apiKey: overrides.llm?.apiKey ?? process.env.KIVO_LLM_API_KEY,
      model: overrides.llm?.model ?? process.env.KIVO_LLM_MODEL ?? "deepseek-chat",
      extraHeaders: overrides.llm?.extraHeaders,
      systemPrompt: overrides.llm?.systemPrompt ?? DEFAULT_VOICE_SYSTEM_PROMPT,
    },
    providers: overrides.providers ?? [],
    activeProviderId: overrides.activeProviderId,
    asr: overrides.asr ?? {
      provider: process.platform === "win32" ? "windows-sapi" : "browser-webspeech",
      language: "zh-CN",
    },
    tts: overrides.tts ?? { provider: "browser-speech", voice: "zh-CN", speed: 1.06 },
    realtime: overrides.realtime,
  };
}

/**
 * Multi-protocol streaming voice session.
 * Works with any user-supplied API & protocol (OpenAI Chat, OpenAI Responses,
 * Anthropic Messages, Gemini Native, Ollama Native) with instant barge-in.
 */
export class CascadeVoiceSession {
  private readonly config: VoiceConfig;
  private readonly history: LlmStreamMessage[] = [];
  private activeAbort?: AbortController;

  constructor(config: VoiceConfig) {
    this.config = config;
    this.history.push({
      role: "system",
      content: config.llm.systemPrompt ?? DEFAULT_VOICE_SYSTEM_PROMPT,
    });
  }

  interrupt(): boolean {
    if (this.activeAbort && !this.activeAbort.signal.aborted) {
      this.activeAbort.abort(new Error("BARGE_IN"));
      this.activeAbort = undefined;
      return true;
    }
    return false;
  }

  async *streamTurn(
    userUtterance: string,
    contextNote?: string,
    options?: {
      systemPromptOverride?: string;
      actionHandler?: (rawReply: string, utterance: string) => Promise<{ cleanReply: string; actions: VoiceActionOutcome[] }>;
    },
  ): AsyncGenerator<VoiceStreamEvent, void, void> {
    this.interrupt();
    const controller = new AbortController();
    this.activeAbort = controller;

    const turnContent = contextNote
      ? `${userUtterance}\n\n[当前多机实时状态]\n${contextNote}`
      : userUtterance;
    const prior = compactContext(this.history.slice(1) as Dialogue[]);
    this.history.splice(1, this.history.length - 1, ...prior.items);
    this.history.push({ role: "user", content: userUtterance });

    const startedAt = Date.now();
    const chunker = new StreamingSentenceChunker();
    let rawFullText = "";
    let spokenText = "";
    let pendingBuf = "";
    let inActionTag = false;
    let ttftMs: number | undefined;

    const systemMessage: LlmStreamMessage = {
      role: "system",
      content: options?.systemPromptOverride || this.history[0].content,
    };

    try {
      if (this.config.llm.protocol !== "ollama-native" && !this.config.llm.apiKey) {
        const fallback = contextNote
          ? `我已收到你的指令。当前集群状态：${contextNote.slice(0, 140)}。如需自然语音深聊，请先添加任意模型 API 与协议配置。`
          : "我已收到，请先在语音设置中添加你自己的模型 API、选择协议后，即可开始实时语音对话。";
        for (const sentence of [...chunker.push(fallback), ...chunker.flush()]) {
          yield { type: "sentence", text: sentence };
          controller.signal.throwIfAborted();
        }
        this.history.push({ role: "assistant", content: fallback });
        yield { type: "done", fullText: fallback };
        return;
      }

      const tokenStream = streamLlmTokens({
        protocol: this.config.llm.protocol,
        baseUrl: this.config.llm.baseUrl,
        apiKey: this.config.llm.apiKey,
        model: this.config.llm.model,
        extraHeaders: this.config.llm.extraHeaders,
        messages: [systemMessage, ...this.history.slice(1, -1), { role: "user", content: turnContent }],
        signal: controller.signal,
      });

      for await (const token of tokenStream) {
        controller.signal.throwIfAborted();
        if (ttftMs === undefined) ttftMs = Date.now() - startedAt;
        rawFullText += token;
        if (inActionTag) continue;

        pendingBuf += token;
        const markerIdx = pendingBuf.indexOf(ACTION_TAG_OPEN);
        if (markerIdx >= 0) {
          const visible = pendingBuf.slice(0, markerIdx);
          if (visible) {
            spokenText += visible;
            yield { type: "token", text: visible, ttftMs };
            for (const sentence of chunker.push(visible)) {
              yield { type: "sentence", text: sentence, ttftMs };
            }
          }
          pendingBuf = "";
          inActionTag = true;
          continue;
        }

        const hold = trailingPrefixLength(pendingBuf, ACTION_TAG_OPEN);
        const safeLen = pendingBuf.length - hold;
        if (safeLen > 0) {
          const visible = pendingBuf.slice(0, safeLen);
          pendingBuf = pendingBuf.slice(safeLen);
          spokenText += visible;
          yield { type: "token", text: visible, ttftMs };
          for (const sentence of chunker.push(visible)) {
            yield { type: "sentence", text: sentence, ttftMs };
          }
        }
      }

      controller.signal.throwIfAborted();
      if (!inActionTag && pendingBuf) {
        spokenText += pendingBuf;
        yield { type: "token", text: pendingBuf, ttftMs };
        for (const sentence of chunker.push(pendingBuf)) {
          yield { type: "sentence", text: sentence, ttftMs };
        }
      }

      for (const tail of chunker.flush()) {
        controller.signal.throwIfAborted();
        yield { type: "sentence", text: tail, ttftMs };
      }

      controller.signal.throwIfAborted();
      let actions: VoiceActionOutcome[] = [];
      let finalReply = spokenText.trim();
      if (options?.actionHandler && rawFullText.includes(ACTION_TAG_OPEN)) {
        const executed = await options.actionHandler(rawFullText, userUtterance);
        controller.signal.throwIfAborted();
        actions = executed.actions;
        if (executed.cleanReply) finalReply = executed.cleanReply;
        for (const act of actions) {
          controller.signal.throwIfAborted();
          yield { type: "action", action: act };
          controller.signal.throwIfAborted();
          if (act.summary) {
            const spokenNotice = act.summary.endsWith("。") ? act.summary : `${act.summary}。`;
            finalReply = finalReply ? `${finalReply} ${spokenNotice}` : spokenNotice;
            yield { type: "sentence", text: spokenNotice, ttftMs };
          }
        }
      }

      controller.signal.throwIfAborted();
      this.history.push({ role: "assistant", content: finalReply || rawFullText });
      yield { type: "done", fullText: finalReply || rawFullText, ttftMs, actions };
    } catch (err) {
      if (controller.signal.aborted) {
        yield { type: "barge_in", fullText: spokenText };
        return;
      }
      yield { type: "error", error: err instanceof Error ? err.message : "Voice stream error" };
    } finally {
      if (this.activeAbort === controller) {
        this.activeAbort = undefined;
      }
    }
  }
}
