import type { VoiceEotProfile, VoiceMode } from "./types.js";

export type VoiceEngineKind = "realtime" | "cascade";

export interface VoiceTurnMetrics {
  turnId: string;
  engine: VoiceEngineKind;
  provider: string;
  failoverFrom?: VoiceEngineKind;
  asrMs?: number;
  llmTtftMs?: number;
  ttsTtfaMs?: number;
  /** All server durations share this observed origin. Omitted for unsolicited output. */
  timingOrigin?: "text_turn" | "audio_commit" | "speech_stopped";
  firstAudioPacketMs?: number;
  /** Legacy wire alias for firstAudioPacketMs only. Never a playback measurement. */
  ttfaMs?: number;
  /** Client-only elapsed time, measured entirely on the client's monotonic clock. */
  playbackOrigin?: "speech_end" | "text_send" | "ptt_release";
  playbackMs?: number;
  bargeInCancelMs?: number;
  totalMs?: number;
  interrupted: boolean;
  actionsCount: number;
  /** Pillar 2: Read-only voice speculative prefetch telemetry */
  speculativeHit?: boolean;
  speculativeSavedMs?: number;
}

export interface VoiceActionNotice {
  type: string;
  ok: boolean;
  status: string;
  summary: string;
  detail?: string;
  approvalId?: string;
}

export type VoiceClientMessage =
  | {
      type: "start";
      preferredMode?: VoiceMode;
      eotProfile?: VoiceEotProfile;
    }
  | {
      type: "audio_chunk";
      pcm16Base64: string;
      sampleRate: number;
    }
  | {
      type: "audio_commit";
    }
  | {
      type: "partial_transcript";
      text: string;
    }
  | {
      type: "text_turn";
      text: string;
      asrMs?: number;
      asrProvider?: string;
    }
  | {
      type: "barge_in";
      clientTs?: number;
    }
  | {
      type: "hangup";
    };

export type VoiceServerMessage =
  | {
      type: "session_ready";
      activeEngine: VoiceEngineKind;
      provider: string;
      model: string;
      inputSampleRate?: number;
      outputSampleRate?: number;
      /** Legacy output rate. */
      sampleRate: number;
      failoverReason?: string;
    }
  | {
      type: "failover";
      from: VoiceEngineKind;
      to: VoiceEngineKind;
      reason: string;
    }
  | {
      type: "user_transcript";
      text: string;
      final: boolean;
      turnId: string;
    }
  | {
      type: "assistant_text_delta";
      text: string;
      turnId: string;
    }
  | {
      type: "assistant_sentence";
      text: string;
      turnId: string;
      ttftMs?: number;
    }
  | {
      type: "assistant_audio_delta";
      pcm16Base64: string;
      sampleRate: number;
      turnId: string;
    }
  | {
      type: "action";
      action: VoiceActionNotice;
      turnId: string;
    }
  | {
      type: "turn_interrupted";
      turnId: string;
    }
  | {
      type: "barge_in_ack";
      turnId?: string;
      cancelMs: number;
      backgroundTasksUntouched: number;
    }
  | {
      type: "background_notice";
      summary: string;
      taskId?: string;
      state?: string;
    }
  | {
      type: "turn_done";
      turnId: string;
      fullText: string;
      metrics: VoiceTurnMetrics;
    }
  | {
      type: "error";
      message: string;
      recoverable: boolean;
    };

export function validVoiceRate(rate: unknown): rate is number {
  return typeof rate === "number" && Number.isInteger(rate) && rate >= 8000 && rate <= 192000;
}

/** Integrate sample intervals using integer ticks. Partial windows survive frame boundaries. */
export class Pcm16Resampler {
  private ticks = 0;
  private sum = 0;

  constructor(readonly inputRate: number, readonly outputRate: number) {
    if (!validVoiceRate(inputRate) || !validVoiceRate(outputRate)) throw new RangeError("Invalid PCM rate");
  }

  push(input: Int16Array): Int16Array {
    if (this.inputRate === this.outputRate) return input;
    const out = new Int16Array(Math.floor((this.ticks + input.length * this.outputRate) / this.inputRate));
    let index = 0;
    for (const sample of input) {
      let remaining = this.outputRate;
      while (remaining > 0) {
        const take = Math.min(remaining, this.inputRate - this.ticks);
        this.sum += take * sample;
        this.ticks += take;
        remaining -= take;
        if (this.ticks === this.inputRate) {
          out[index++] = Math.round(this.sum / this.inputRate);
          this.ticks = this.sum = 0;
        }
      }
    }
    return out;
  }
}

// --- Semantic End-of-Turn (EoT) & Backchannel Classifier ---

export const EOT_SILENCE_MS: Record<VoiceEotProfile, { baseMs: number; incompleteGraceMs: number; maxHoldMs: number }> = {
  fast: { baseMs: 650, incompleteGraceMs: 500, maxHoldMs: 1450 },
  balanced: { baseMs: 1000, incompleteGraceMs: 650, maxHoldMs: 1900 },
  patient: { baseMs: 1450, incompleteGraceMs: 750, maxHoldMs: 2500 },
};

const BACKCHANNEL_RE =
  /^(?:嗯+|呃+|哦+|噢+|啊+|好|好的|好吧|行|行吧|对|对对|是的|明白|了解|收到|没事|可以|ok|okay|yeah|yep|uh[- ]?huh|mm[- ]?hmm|got it)[。！!，,.\s]*$/i;

const INCOMPLETE_TAIL_RE =
  /(?:然后|但是|不过|而且|并且|还有|以及|或者|就是|那个|这个|呃|嗯|等等|稍微|帮我把|让我|顺便|因为|所以|如果|虽然|除了|关于|把|给|向|对|让|and|but|so|or|because|if|um|uh|well|like|to|for|with|about)[，,、：:\s…]*$/i;

const COMPLETE_TAIL_RE = /(?:[。！？!?]|吗|呢|吧|么|了|呀|啦|完|状态|进度|结果)\s*$/;

export interface SemanticEotDecision {
  kind: "complete" | "incomplete" | "backchannel";
  shouldFinalize: boolean;
  recommendedWaitMs: number;
  ignoreAsBargeIn: boolean;
}

/**
 * Two-stage semantic end-of-turn evaluator inspired by AsyncVoice / VoxMind / FireRedChat.
 * Prevents cutting users off during mid-thought pauses while ignoring short listener backchannels
 * so they do not falsely interrupt assistant speech.
 */
export function evaluateSemanticEot(
  transcript: string,
  silenceMs: number,
  profile: VoiceEotProfile = "balanced",
): SemanticEotDecision {
  const clean = String(transcript ?? "").trim();
  const budget = EOT_SILENCE_MS[profile] ?? EOT_SILENCE_MS.balanced;

  if (!clean) {
    return {
      kind: "incomplete",
      shouldFinalize: silenceMs >= budget.maxHoldMs,
      recommendedWaitMs: budget.baseMs,
      ignoreAsBargeIn: true,
    };
  }

  if (BACKCHANNEL_RE.test(clean) && clean.length <= 8) {
    return {
      kind: "backchannel",
      shouldFinalize: silenceMs >= budget.baseMs,
      recommendedWaitMs: budget.baseMs,
      ignoreAsBargeIn: true,
    };
  }

  const hasIncompleteTail = INCOMPLETE_TAIL_RE.test(clean) || /[，,、：:（(]$/.test(clean);
  if (hasIncompleteTail) {
    const needed = Math.min(budget.maxHoldMs, budget.baseMs + budget.incompleteGraceMs);
    return {
      kind: "incomplete",
      shouldFinalize: silenceMs >= needed,
      recommendedWaitMs: needed,
      ignoreAsBargeIn: false,
    };
  }

  const clearlyComplete = COMPLETE_TAIL_RE.test(clean) && clean.length >= 2;
  const needed = clearlyComplete ? Math.max(450, budget.baseMs - 180) : budget.baseMs;
  return {
    kind: "complete",
    shouldFinalize: silenceMs >= needed,
    recommendedWaitMs: needed,
    ignoreAsBargeIn: false,
  };
}

// --- Three-Way Decoupling State Machine (barge-in != hangup != cancel task) ---

export type VoiceSpeechState = "idle" | "listening" | "hearing" | "transcribing" | "thinking" | "speaking";

export interface VoiceControlState {
  callConnected: boolean;
  speechState: VoiceSpeechState;
  activeTurnId: string | null;
  activeBackgroundTasks: string[];
  bargeInCount: number;
}

export type VoiceControlEvent =
  | { type: "CALL_START" }
  | { type: "TURN_START"; turnId: string }
  | { type: "SPEECH_STATE"; speechState: VoiceSpeechState }
  | { type: "BARGE_IN" }
  | { type: "HANGUP" }
  | { type: "TASK_STARTED"; taskId: string }
  | { type: "TASK_FINISHED"; taskId: string }
  | { type: "EXPLICIT_CANCEL_TASK"; taskId: string };

export function createInitialVoiceControlState(activeBackgroundTasks: string[] = []): VoiceControlState {
  return {
    callConnected: false,
    speechState: "idle",
    activeTurnId: null,
    activeBackgroundTasks: [...new Set(activeBackgroundTasks)],
    bargeInCount: 0,
  };
}

/**
 * Pure reducer guaranteeing the 3-way decoupling safety invariant:
 * 1. BARGE_IN cancels ONLY active spoken turn; call stays connected, background tasks remain untouched.
 * 2. HANGUP ends ONLY the voice call; background tasks remain untouched.
 * 3. EXPLICIT_CANCEL_TASK removes ONLY the explicitly targeted task; call stays connected.
 */
export function reduceVoiceControl(state: VoiceControlState, event: VoiceControlEvent): VoiceControlState {
  switch (event.type) {
    case "CALL_START":
      return {
        ...state,
        callConnected: true,
        speechState: "listening",
      };
    case "TURN_START":
      return {
        ...state,
        activeTurnId: event.turnId,
        speechState: "thinking",
      };
    case "SPEECH_STATE":
      return {
        ...state,
        speechState: state.callConnected ? event.speechState : "idle",
      };
    case "BARGE_IN":
      if (!state.callConnected) return state;
      return {
        ...state,
        callConnected: true,
        speechState: "listening",
        activeTurnId: null,
        // Background tasks MUST remain completely untouched on voice barge-in!
        activeBackgroundTasks: state.activeBackgroundTasks,
        bargeInCount: state.bargeInCount + 1,
      };
    case "HANGUP":
      return {
        ...state,
        callConnected: false,
        speechState: "idle",
        activeTurnId: null,
        // Background tasks MUST remain completely untouched on voice hangup!
        activeBackgroundTasks: state.activeBackgroundTasks,
      };
    case "TASK_STARTED":
      return {
        ...state,
        activeBackgroundTasks: state.activeBackgroundTasks.includes(event.taskId)
          ? state.activeBackgroundTasks
          : [...state.activeBackgroundTasks, event.taskId],
      };
    case "TASK_FINISHED":
    case "EXPLICIT_CANCEL_TASK":
      return {
        ...state,
        activeBackgroundTasks: state.activeBackgroundTasks.filter((id) => id !== event.taskId),
      };
  }
}

/** Shared UI and transport defaults. Keep explicitly configured model identifiers intact. */
export function realtimeModelName(provider?:string,override?:string){
  if(override?.trim())return override.trim();
  if(!provider||provider==="qwen-omni-realtime")return "qwen3.8-omni-flash-realtime";
  if(provider==="gemini-live")return "gemini-2.5-flash-native-audio-preview-09-2025";
  return "gpt-4o-realtime-preview";
}
