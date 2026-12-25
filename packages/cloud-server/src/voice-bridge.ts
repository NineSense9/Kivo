import crypto from "node:crypto";
import {
  createInitialVoiceControlState,
  reduceVoiceControl,
  type VoiceActionNotice,
  type VoiceClientMessage,
  type VoiceConfig,
  type VoiceControlState,
  type VoiceEngineKind,
  type VoiceEotProfile,
  type VoiceServerMessage,
  type VoiceTurnMetrics,
} from "@kivo/protocol";
import {
  buildRealtimeConnectionSpec,
  CascadeVoiceSession,
  KIVO_REALTIME_TOOLS,
  RealtimeVoiceBridge,
  type RealtimeBridgeEvent,
  type RealtimeSocketFactory,
} from "@kivo/voice";
import { WebSocket } from "ws";

export interface BackgroundVoiceNotice {
  summary: string;
  taskId?: string;
  state?: string;
}

export interface VoiceBridgeHost {
  getVoiceConfig: () => VoiceConfig;
  getVoiceSystemPrompt: () => string;
  getClusterContext: () => string;
  executeVoiceTool: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ result: Record<string, unknown>; notice?: VoiceActionNotice; speculativeSavedMs?: number }>;
  onVoicePartialTranscript?: (text: string, final: boolean) => void;
  executeCascadeActions: (
    rawReply: string,
    utterance: string,
  ) => Promise<{ cleanReply: string; actions: VoiceActionNotice[] }>;
  getActiveBackgroundTaskIds: () => string[];
  appendCompanionTurn: (userText: string, assistantText: string) => Promise<void>;
  subscribeBackgroundNotice: (cb: (notice: BackgroundVoiceNotice) => void) => () => void;
  socketFactory?: RealtimeSocketFactory;
}

/**
 * Full-duplex WebSocket call controller for /ws/voice.
 * Manages:
 * - Native Realtime primary engine (Qwen-Omni / OpenAI / Gemini Live / Custom)
 * - Automatic seamless failover to Universal Cloud Cascade engine
 * - Strict 3-way decoupling (barge-in != hangup != cancel background Agent task)
 * - Structured turn latency telemetry (asrMs / llmTtftMs / ttfaMs / bargeInCancelMs)
 * - Gentle idle-only background task completion announcements
 */
export class VoiceCallBridge {
  private readonly ws: WebSocket;
  private readonly host: VoiceBridgeHost;
  private cascadeSession: CascadeVoiceSession;
  private realtimeBridge: RealtimeVoiceBridge | null = null;
  private unsubscribeNotices?: () => void;

  private activeEngine: VoiceEngineKind = "cascade";
  private activeProvider = "openai-chat";
  private failoverFrom?: VoiceEngineKind;
  private eotProfile: VoiceEotProfile = "balanced";
  private controlState: VoiceControlState;
  private closed = false;

  private activeTurnId: string | null = null;
  private turnStartedAt = 0;
  private timingOrigin?: VoiceTurnMetrics["timingOrigin"];
  private sessionVersion = 0;
  private firstTokenAt: number | null = null;
  private firstAudioAt: number | null = null;
  private lastUserTranscript = "";
  private pendingAsrMs?: number;
  private turnActionsCount = 0;
  private turnSpeculativeSavedMs = 0;
  private lastPartialPrefetchAt = 0;
  private queuedNotices: BackgroundVoiceNotice[] = [];

  constructor(ws: WebSocket, host: VoiceBridgeHost) {
    this.ws = ws;
    this.host = host;
    const cfg = host.getVoiceConfig();
    this.cascadeSession = new CascadeVoiceSession(cfg);
    this.activeProvider = cfg.llm.protocol;
    this.eotProfile = cfg.eotProfile ?? "balanced";
    this.controlState = createInitialVoiceControlState(host.getActiveBackgroundTaskIds());

    this.unsubscribeNotices = host.subscribeBackgroundNotice((notice) => {
      if (this.closed) return;
      if (this.activeTurnId) {
        if (this.queuedNotices.length < 3) this.queuedNotices.push(notice);
        return;
      }
      this.send({ type: "background_notice", ...notice });
    });

    ws.on("message", (raw) => {
      void this.handleClientRaw(raw);
    });
    ws.on("close", () => this.close("client_disconnected"));
    ws.on("error", () => this.close("client_error"));
  }

  private send(msg: VoiceServerMessage): void {
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify(msg));
    } catch {
      /* ignore write-after-close */
    }
  }

  private flushQueuedNotices(): void {
    if (this.closed || this.activeTurnId || this.queuedNotices.length === 0) return;
    const pending = this.queuedNotices.splice(0, this.queuedNotices.length);
    for (const notice of pending) {
      this.send({ type: "background_notice", ...notice });
    }
  }

  private beginTurn(userText?: string, asrMs?: number, origin?: VoiceTurnMetrics["timingOrigin"]): string {
    const turnId = `vt-${crypto.randomUUID().slice(0, 8)}`;
    this.activeTurnId = turnId;
    this.turnStartedAt = Date.now();
    this.timingOrigin = origin;
    this.firstTokenAt = null;
    this.firstAudioAt = null;
    this.turnActionsCount = 0;
    this.turnSpeculativeSavedMs = 0;
    this.pendingAsrMs = asrMs;
    this.lastUserTranscript = userText ?? "";
    this.controlState = reduceVoiceControl(this.controlState, { type: "TURN_START", turnId });
    return turnId;
  }

  private async handleClientRaw(raw: unknown): Promise<void> {
    if (this.closed) return;
    const text = typeof raw === "string" ? raw : Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw);
    let msg: VoiceClientMessage;
    try {
      msg = JSON.parse(text) as VoiceClientMessage;
    } catch {
      this.send({ type: "error", message: "无效的语音控制帧", recoverable: true });
      return;
    }

    if (msg.type === "start") {
      await this.handleStart(msg.preferredMode, msg.eotProfile);
    } else if (msg.type === "audio_chunk") {
      if (this.activeEngine === "realtime" && this.realtimeBridge) {
        this.realtimeBridge.appendAudio(msg.pcm16Base64, msg.sampleRate);
      }
    } else if (msg.type === "audio_commit") {
      if (this.activeEngine === "realtime" && this.realtimeBridge) {
        if (!this.activeTurnId) this.beginTurn(undefined, undefined, "audio_commit");
        else if (!this.timingOrigin) {
          this.timingOrigin = "audio_commit";
          this.turnStartedAt = Date.now();
        }
        this.realtimeBridge.commitAudio();
      }
    } else if (msg.type === "partial_transcript") {
      const now = Date.now();
      if (now - this.lastPartialPrefetchAt >= 180) {
        this.lastPartialPrefetchAt = now;
        this.host.onVoicePartialTranscript?.(msg.text, false);
      }
    } else if (msg.type === "text_turn") {
      this.host.onVoicePartialTranscript?.(msg.text, true);
      await this.handleTextTurn(msg.text, msg.asrMs);
    } else if (msg.type === "barge_in") {
      this.handleBargeIn();
    } else if (msg.type === "hangup") {
      this.close("hangup");
    }
  }

  private async handleStart(
    preferredMode?: VoiceConfig["mode"],
    eotProfile?: VoiceEotProfile,
  ): Promise<void> {
    const cfg = this.host.getVoiceConfig();
    const version = ++this.sessionVersion;
    this.activeTurnId = null;
    this.cascadeSession.interrupt();
    this.cascadeSession = new CascadeVoiceSession(cfg);
    this.eotProfile = eotProfile ?? cfg.eotProfile ?? "balanced";
    this.controlState = reduceVoiceControl(this.controlState, { type: "CALL_START" });

    // Clean any previous realtime connection on re-start
    if (this.realtimeBridge) {
      this.realtimeBridge.close("restart");
      this.realtimeBridge = null;
    }

    const mode = preferredMode ?? cfg.mode ?? "auto";
    const allowFallback = cfg.autoFallback !== false;
    const hasRealtimeConfigured = Boolean(
      cfg.realtime &&
        (cfg.realtime.endpoint?.trim() || cfg.realtime.apiKey?.trim() || mode === "realtime"),
    );

    if (mode === "realtime" || (mode === "auto" && hasRealtimeConfigured)) {
      try {
        const spec = buildRealtimeConnectionSpec(cfg.realtime);
        const bridge = new RealtimeVoiceBridge({
          spec,
          instructions: this.host.getVoiceSystemPrompt(),
          eotProfile: this.eotProfile,
          tools: KIVO_REALTIME_TOOLS,
          onEvent: (ev) => {
            if (version === this.sessionVersion && this.realtimeBridge === bridge) {
              this.handleRealtimeEvent(ev, spec.provider);
            }
          },
          socketFactory: this.host.socketFactory,
        });
        await bridge.connect(7000);
        if (this.closed || version !== this.sessionVersion) {
          bridge.close("already_closed");
          return;
        }
        this.realtimeBridge = bridge;
        this.activeEngine = "realtime";
        this.activeProvider = spec.provider;
        this.failoverFrom = undefined;
        this.send({
          type: "session_ready",
          activeEngine: "realtime",
          provider: spec.provider,
          model: spec.model,
          sampleRate: spec.outputSampleRate,
          inputSampleRate: spec.inputSampleRate,
          outputSampleRate: spec.outputSampleRate,
        });
        return;
      } catch (err) {
        if (this.closed || version !== this.sessionVersion) return;
        const reason = err instanceof Error ? err.message : "Realtime 连接不可用";
        if (mode === "realtime" && !allowFallback) {
          this.send({ type: "error", message: reason, recoverable: true });
          return;
        }
        this.switchToCascade(cfg, reason, true);
        return;
      }
    }

    this.switchToCascade(cfg, undefined, false);
  }

  private switchToCascade(cfg: VoiceConfig, failoverReason?: string, emitFailover = false): void {
    if (this.realtimeBridge) {
      this.realtimeBridge.close("failover_to_cascade");
      this.realtimeBridge = null;
    }
    this.activeEngine = "cascade";
    this.activeProvider = cfg.llm.protocol;
    if (emitFailover && failoverReason) {
      this.failoverFrom = "realtime";
      this.send({
        type: "failover",
        from: "realtime",
        to: "cascade",
        reason: failoverReason,
      });
    } else {
      this.failoverFrom = undefined;
    }
    this.send({
      type: "session_ready",
      activeEngine: "cascade",
      provider: cfg.llm.protocol,
      model: cfg.llm.model,
      sampleRate: 24000,
      inputSampleRate: 16000,
      ...(failoverReason ? { failoverReason } : {}),
    });
  }

  private handleRealtimeEvent(ev: RealtimeBridgeEvent, provider: string): void {
    if (this.closed) return;

    if (ev.type === "user_speech_stopped") {
      if (!this.activeTurnId) this.beginTurn(undefined, undefined, "speech_stopped");
      else if (!this.timingOrigin) {
        this.timingOrigin = "speech_stopped";
        this.turnStartedAt = Date.now();
      }
      return;
    }

    if (ev.type === "user_speech_started" || ev.type === "interrupted") {
      if (this.activeTurnId) {
        this.send({ type: "turn_interrupted", turnId: this.activeTurnId });
        this.activeTurnId = null;
        this.controlState = reduceVoiceControl(this.controlState, { type: "BARGE_IN" });
      }
      return;
    }

    if (ev.type === "user_transcript") {
      const turnId = this.activeTurnId ?? this.beginTurn(ev.text);
      this.lastUserTranscript = ev.text;
      const now = Date.now();
      if (ev.final || now - this.lastPartialPrefetchAt >= 180) {
        this.lastPartialPrefetchAt = now;
        this.host.onVoicePartialTranscript?.(ev.text, ev.final);
      }
      this.send({ type: "user_transcript", text: ev.text, final: ev.final, turnId });
      return;
    }

    if (ev.type === "assistant_text_delta") {
      const turnId = this.activeTurnId ?? this.beginTurn();
      if (this.firstTokenAt === null && ev.text.trim()) this.firstTokenAt = Date.now();
      this.send({ type: "assistant_text_delta", text: ev.text, turnId });
      return;
    }

    if (ev.type === "assistant_audio_delta") {
      const turnId = this.activeTurnId ?? this.beginTurn();
      if (this.firstAudioAt === null) this.firstAudioAt = Date.now();
      this.controlState = reduceVoiceControl(this.controlState, { type: "SPEECH_STATE", speechState: "speaking" });
      this.send({
        type: "assistant_audio_delta",
        pcm16Base64: ev.pcm16Base64,
        sampleRate: ev.sampleRate,
        turnId,
      });
      return;
    }

    if (ev.type === "tool_call") {
      const turnId = this.activeTurnId ?? this.beginTurn();
      void this.handleRealtimeToolCall(turnId, ev.callId, ev.name, ev.args);
      return;
    }

    if (ev.type === "response_done") {
      const turnId = this.activeTurnId;
      if (!turnId) return;
      const elapsed = (at: number | null) =>
        this.timingOrigin && at !== null && at >= this.turnStartedAt ? at - this.turnStartedAt : undefined;
      const totalMs = elapsed(Date.now());
      const llmTtftMs = elapsed(this.firstTokenAt);
      const firstAudioPacketMs = elapsed(this.firstAudioAt);

      const metrics: VoiceTurnMetrics = {
        turnId,
        engine: "realtime",
        provider,
        ...(this.failoverFrom ? { failoverFrom: this.failoverFrom } : {}),
        ...(this.pendingAsrMs !== undefined ? { asrMs: this.pendingAsrMs } : {}),
        ...(llmTtftMs !== undefined ? { llmTtftMs } : {}),
        ...(firstAudioPacketMs !== undefined ? { firstAudioPacketMs, ttfaMs: firstAudioPacketMs } : {}),
        ...(this.timingOrigin ? { timingOrigin: this.timingOrigin, totalMs } : {}),
        interrupted: false,
        actionsCount: this.turnActionsCount,
        ...(this.turnSpeculativeSavedMs > 0 ? { speculativeHit: true, speculativeSavedMs: this.turnSpeculativeSavedMs } : {}),
      };
      const userSnap = this.lastUserTranscript;
      this.activeTurnId = null;
      this.lastUserTranscript = "";
      this.controlState = reduceVoiceControl(this.controlState, { type: "SPEECH_STATE", speechState: "listening" });
      this.send({ type: "turn_done", turnId, fullText: ev.fullText, metrics });
      if (userSnap && ev.fullText) {
        void this.host.appendCompanionTurn(userSnap, ev.fullText).catch(() => undefined);
      }
      this.flushQueuedNotices();
      return;
    }

    if (ev.type === "error" || ev.type === "closed") {
      const fatal = ev.type === "closed" || ev.fatal;
      const reason = ev.type === "closed" ? `Realtime 通道断开（${ev.reason}）` : ev.message;
      if (!fatal) {
        this.send({ type: "error", message: reason, recoverable: true });
        return;
      }
      const cfg = this.host.getVoiceConfig();
      if (cfg.autoFallback !== false && this.activeEngine === "realtime") {
        this.activeTurnId = null;
        this.switchToCascade(cfg, reason, true);
      } else {
        this.send({ type: "error", message: reason, recoverable: false });
      }
    }
  }

  private async handleRealtimeToolCall(
    turnId: string,
    callId: string,
    name: string,
    args: Record<string, unknown>,
  ): Promise<void> {
    try {
      const { result, notice, speculativeSavedMs } = await this.host.executeVoiceTool(name, args);
      if (this.closed || this.activeTurnId !== turnId) return;
      if (speculativeSavedMs && speculativeSavedMs > 0) {
        this.turnSpeculativeSavedMs += speculativeSavedMs;
      }
      if (notice) {
        this.turnActionsCount++;
        this.send({ type: "action", action: notice, turnId });
      }
      this.realtimeBridge?.sendToolResult(callId, name, result);
    } catch (err) {
      if (this.closed || this.activeTurnId !== turnId) return;
      this.realtimeBridge?.sendToolResult(callId, name, {
        ok: false,
        error: err instanceof Error ? err.message : "工具执行失败",
      });
    }
  }

  private async handleTextTurn(rawText: string, asrMs?: number): Promise<void> {
    const text = String(rawText ?? "").trim();
    if (!text) return;

    if (this.activeTurnId && this.realtimeBridge) this.realtimeBridge.cancelResponse();
    const turnId = this.beginTurn(text, asrMs, "text_turn");
    this.send({ type: "user_transcript", text, final: true, turnId });

    if (this.activeEngine === "realtime" && this.realtimeBridge) {
      this.realtimeBridge.sendText(text);
      return;
    }

    const cfg = this.host.getVoiceConfig();
    let llmTtftMs: number | undefined;
    let finalFullText = "";
    let wasInterrupted = false;

    try {
      for await (const ev of this.cascadeSession.streamTurn(text, this.host.getClusterContext(), {
        systemPromptOverride: this.host.getVoiceSystemPrompt(),
        actionHandler: (rawReply, utterance) => this.host.executeCascadeActions(rawReply, utterance),
      })) {
        if (this.closed || this.activeTurnId !== turnId) {
          wasInterrupted = true;
          break;
        }
        if (ev.type === "token" && ev.text) {
          if (llmTtftMs === undefined && ev.text.trim()) llmTtftMs = Date.now() - this.turnStartedAt;
          this.send({ type: "assistant_text_delta", text: ev.text, turnId });
        } else if (ev.type === "sentence" && ev.text) {
          if (llmTtftMs === undefined && ev.text.trim()) llmTtftMs = Date.now() - this.turnStartedAt;
          this.controlState = reduceVoiceControl(this.controlState, { type: "SPEECH_STATE", speechState: "speaking" });
          this.send({
            type: "assistant_sentence",
            text: ev.text,
            turnId,
            ...(llmTtftMs !== undefined ? { ttftMs: llmTtftMs } : {}),
          });
        } else if (ev.type === "action" && ev.action) {
          this.turnActionsCount++;
          this.send({ type: "action", action: ev.action, turnId });
        } else if (ev.type === "barge_in") {
          wasInterrupted = true;
          break;
        } else if (ev.type === "error") {
          this.send({ type: "error", message: ev.error || "语音模型调用失败", recoverable: true });
          break;
        } else if (ev.type === "done") {
          finalFullText = ev.fullText ?? "";
        }
      }
    } catch (err) {
      if (!this.closed && this.activeTurnId === turnId) {
        this.send({
          type: "error",
          message: err instanceof Error ? err.message : "级联语音会话异常",
          recoverable: true,
        });
      }
    }

    if (this.closed || wasInterrupted || this.activeTurnId !== turnId) return;

    const totalMs = Math.max(0, Date.now() - this.turnStartedAt);
    const metrics: VoiceTurnMetrics = {
      turnId,
      engine: "cascade",
      provider: this.activeProvider || cfg.llm.protocol,
      ...(this.failoverFrom ? { failoverFrom: this.failoverFrom } : {}),
      ...(asrMs !== undefined ? { asrMs } : {}),
      ...(llmTtftMs !== undefined ? { llmTtftMs } : {}),
      timingOrigin: "text_turn",
      totalMs,
      interrupted: false,
      actionsCount: this.turnActionsCount,
    };

    this.activeTurnId = null;
    this.lastUserTranscript = "";
    this.controlState = reduceVoiceControl(this.controlState, { type: "SPEECH_STATE", speechState: "listening" });
    this.send({ type: "turn_done", turnId, fullText: finalFullText, metrics });

    if (text && finalFullText) {
      void this.host.appendCompanionTurn(text, finalFullText).catch(() => undefined);
    }
    this.flushQueuedNotices();
  }

  /**
   * 3-Way Decoupling Guarantee:
   * Barge-in cancels ONLY the currently spoken voice turn.
   * Background dispatched Agent tasks are NEVER stopped or cancelled here.
   */
  private handleBargeIn(): void {
    const started = Date.now();
    const cancelledTurnId = this.activeTurnId;
    this.activeTurnId = null;

    if (this.realtimeBridge) {
      this.realtimeBridge.cancelResponse();
    }
    this.cascadeSession.interrupt();

    this.controlState = reduceVoiceControl(this.controlState, { type: "BARGE_IN" });
    const bgCount = this.host.getActiveBackgroundTaskIds().length;
    this.send({
      type: "barge_in_ack",
      ...(cancelledTurnId ? { turnId: cancelledTurnId } : {}),
      cancelMs: Math.max(0, Date.now() - started),
      backgroundTasksUntouched: bgCount,
    });
  }

  close(reason = "closed"): void {
    if (this.closed) return;
    this.closed = true;
    this.activeTurnId = null;
    this.controlState = reduceVoiceControl(this.controlState, { type: "HANGUP" });
    this.unsubscribeNotices?.();
    this.unsubscribeNotices = undefined;
    this.cascadeSession.interrupt();
    if (this.realtimeBridge) {
      this.realtimeBridge.close(reason);
      this.realtimeBridge = null;
    }
    try {
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.close(1000, reason.slice(0, 60));
      }
    } catch {
      /* ignore */
    }
  }
}
