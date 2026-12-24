import { localAction } from "../lib/localActions";
import { transfer } from "../lib/studio";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Brain,
  ChevronDown,
  Keyboard,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  Radio,
  Send,
  ShieldCheck,
  Sparkles,
  Volume2,
  VolumeX,
  Waves,
} from "lucide-react";
import { type BotMood } from "./KivoBot";
import { KivoAvatar } from "./ui";
import { MicVadSession, PcmStreamPlayer } from "../lib/audio";
import { fmtClock } from "../lib/format";
import { useKivo } from "../lib/store";
import {
  evaluateSemanticEot,
  type VoiceActionNotice,
  type VoiceClientMessage,
  type VoiceEngineKind,
  type VoiceServerMessage,
  type VoiceTurnMetrics,
} from "../../../../../packages/protocol/src/voice";
import type { VoiceEotProfile } from "../../../../../packages/protocol/src/types";
import { extractMemoryCandidates } from "../../../../../packages/protocol/src/memory";

type Phase = "ready" | "connecting" | "listening" | "hearing" | "transcribing" | "thinking" | "speaking" | "ended";

interface CallTranscriptItem {
  id: string;
  kind: "user" | "kivo" | "action" | "notice" | "failover";
  text: string;
  turnId?: string;
  approvalId?: string;
  ok?: boolean;
}

const PHASE_LABEL: Record<Phase, string> = {
  ready: "点击绿色按钮发起实时语音通话",
  connecting: "正在建立双引擎语音通道…",
  listening: "正在聆听…（直接开口说话即可）",
  hearing: "正在听你说话…",
  transcribing: "云端识别语音中…",
  thinking: "正在思考并核对设备状态…",
  speaking: "正在说话（直接开口或点击画面可打断）",
  ended: "通话已结束",
};

const EOT_LABELS: Array<{ id: VoiceEotProfile; label: string }> = [
  { id: "fast", label: "极速" },
  { id: "balanced", label: "平衡" },
  { id: "patient", label: "从容" },
];

function providerShortLabel(engine: VoiceEngineKind, provider: string, model: string): string {
  if (engine === "realtime") {
    if (provider === "qwen-omni-realtime") return `Realtime · Qwen-Omni`;
    if (provider === "openai-realtime") return `Realtime · OpenAI`;
    if (provider === "gemini-live") return `Realtime · Gemini Live`;
    return `Realtime · ${model || "自定义"}`;
  }
  return `云端级联 · ${model || provider}`;
}

function pickBestChineseVoice(): SpeechSynthesisVoice | null {
  if (!("speechSynthesis" in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  const zh = voices.filter((v) => v.lang.toLowerCase().startsWith("zh"));
  return (
    zh.find((v) => /natural|neural|xiaoxiao|yunxi|xiaoyi/i.test(v.name)) ??
    zh.find((v) => /huihui|yaoyao|kangkang|tingting|sinji/i.test(v.name)) ??
    zh[0] ??
    null
  );
}

export function CallView({
  onClose,
  compact,
  onNavigate,
}: {
  onClose?: () => void;
  compact?: boolean;
  onNavigate?: (path: string) => void;
}) {
  const ctx = useKivo();
  const ctxRef = useRef({ ctx, onNavigate });
  ctxRef.current = { ctx, onNavigate };
  const {
    settings,
    voiceTurn,
    voiceInterrupt,
    voiceWsUrl,
    transcribeWav,
    fetchTtsAudio,
    llmProfile,
    voiceProfile,
    nodes,
    deliveries,
    cloudMemory,
    link,
  } = ctx;

  const [phase, setPhase] = useState<Phase>("ready");
  const [seconds, setSeconds] = useState(0);
  const [muted, setMuted] = useState(false);
  const [speakerOn, setSpeakerOn] = useState(true);
  const [autoVad, setAutoVad] = useState(true);
  const [bargeInEnabled, setBargeInEnabled] = useState(voiceProfile?.bargeInEnabled !== false);
  const [eotProfile, setEotProfile] = useState<VoiceEotProfile>(voiceProfile?.eotProfile ?? "balanced");
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState("");
  const [amp, setAmp] = useState(0);
  const [holdingPtt, setHoldingPtt] = useState(false);

  const [activeEngine, setActiveEngine] = useState<VoiceEngineKind>(
    voiceProfile?.mode === "realtime" ? "realtime" : "cascade",
  );
  const [activeProvider, setActiveProvider] = useState<string>(
    voiceProfile?.mode === "realtime"
      ? voiceProfile.realtimeProvider || "qwen-omni-realtime"
      : llmProfile?.protocol || "openai-chat",
  );
  const [activeModel, setActiveModel] = useState<string>(
    voiceProfile?.mode === "realtime"
      ? voiceProfile.realtimeModel || "qwen-omni-turbo-realtime"
      : llmProfile?.model || "",
  );
  const [failoverNote, setFailoverNote] = useState<string | null>(null);
  const [lastMetrics, setLastMetrics] = useState<VoiceTurnMetrics | null>(null);
  const [lastBargeInInfo, setLastBargeInInfo] = useState<string | null>(null);
  const [items, setItems] = useState<CallTranscriptItem[]>([]);

  const micRef = useRef<MicVadSession | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const wsReadyRef = useRef(false);
  const pcmPlayerRef = useRef<PcmStreamPlayer | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const phaseRef = useRef<Phase>("ready");
  const speakerRef = useRef(speakerOn);
  const bargeInRef = useRef(bargeInEnabled);
  const eotRef = useRef<VoiceEotProfile>(eotProfile);
  const activeEngineRef = useRef<VoiceEngineKind>(activeEngine);
  const micLevel = useRef(0);
  const speakingPulse = useRef(0);
  const audioQueueRef = useRef<Array<{ sentence: string; blobPromise: Promise<Blob | null> }>>([]);
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);
  const playingLoopRef = useRef(false);
  const playIdleWaiters = useRef<Array<() => void>>([]);
  const turnSeqRef = useRef(0);
  const transcriptBoxRef = useRef<HTMLDivElement | null>(null);

  phaseRef.current = phase;
  speakerRef.current = speakerOn;
  bargeInRef.current = bargeInEnabled;
  eotRef.current = eotProfile;
  activeEngineRef.current = activeEngine;

  // Background task & approval counts for the 3-way decoupling safety strip
  const runningTasksCount = useMemo(() => {
    const activeDeliveries = deliveries.filter(
      (d) => !d.execution && ["sending", "approval", "accepted"].includes(d.status),
    ).length;
    const activeSessions = nodes
      .flatMap((n) => n.sessions)
      .filter((s) => s.state === "running" || s.state === "thinking").length;
    return Math.max(activeDeliveries, activeSessions);
  }, [deliveries, nodes]);

  const pendingApprovalsCount = useMemo(
    () => nodes.flatMap((n) => n.pendingApprovals).filter((a) => a.status === "pending").length,
    [nodes],
  );

  // Extract long-term memory candidates from user utterances in this call
  const memoryCandidates = useMemo(() => {
    const turns = items
      .filter((x) => x.kind === "user" || x.kind === "kivo")
      .map((x) => ({ role: x.kind === "user" ? "user" : "assistant", content: x.text }));
    return extractMemoryCandidates(turns, cloudMemory?.entries ?? []);
  }, [items, cloudMemory?.entries]);

  // Keep transcript auto-scrolled
  useEffect(() => {
    const el = transcriptBoxRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [items]);

  // Call duration timer
  useEffect(() => {
    if (phase === "ready" || phase === "ended") return;
    const iv = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(iv);
  }, [phase]);

  // Sync runtime audio controls
  useEffect(() => {
    micRef.current?.setMuted(muted);
  }, [muted]);

  useEffect(() => {
    micRef.current?.setAutoVad(autoVad);
  }, [autoVad]);

  useEffect(() => {
    micRef.current?.setBargeInEnabled(bargeInEnabled);
  }, [bargeInEnabled]);

  useEffect(() => {
    micRef.current?.setEotProfile(eotProfile);
  }, [eotProfile]);

  useEffect(() => {
    pcmPlayerRef.current?.setMuted(!speakerOn);
  }, [speakerOn]);

  // Sync full-duplex playback flag into MicVadSession (keeps mic live for barge-in guard!)
  useEffect(() => {
    const isSpeakingOrThinking = phase === "speaking";
    micRef.current?.setPlaybackActive(isSpeakingOrThinking);
  }, [phase]);

  // Smooth amplitude loop driving Kivo's puffball eyes & voice rings
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      const p = phaseRef.current;
      if (p === "speaking") {
        const pcmAmp = pcmPlayerRef.current?.getAmplitude() ?? 0;
        speakingPulse.current *= 0.9;
        const wave = pcmAmp > 0.02
          ? Math.min(1, 0.22 + pcmAmp * 0.85)
          : 0.34 + Math.abs(Math.sin(Date.now() / 90)) * 0.36 + speakingPulse.current;
        setAmp(Math.min(1, wave));
      } else if (p === "listening" || p === "hearing") {
        setAmp(Math.min(1, micLevel.current * 6.5));
      } else {
        setAmp(0);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  const appendItem = useCallback((item: CallTranscriptItem) => {
    setItems((prev) => [...prev.slice(-24), item]);
  }, []);

  const appendAssistantDelta = useCallback((turnId: string, delta: string) => {
    if (!delta) return;
    setItems((prev) => {
      const last = prev[prev.length - 1];
      if (last && last.kind === "kivo" && last.turnId === turnId) {
        const copy = prev.slice();
        copy[copy.length - 1] = { ...last, text: last.text + delta };
        return copy;
      }
      return [...prev.slice(-24), { id: `k-${turnId}-${Date.now()}`, kind: "kivo", turnId, text: delta }];
    });
  }, []);

  const sendWs = useCallback((msg: VoiceClientMessage): boolean => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }, []);

  const stopPlayback = useCallback(() => {
    turnSeqRef.current += 1;
    audioQueueRef.current = [];
    pcmPlayerRef.current?.flush();
    if (activeAudioRef.current) {
      try {
        activeAudioRef.current.pause();
        activeAudioRef.current.src = "";
      } catch {
        /* ignore */
      }
      activeAudioRef.current = null;
    }
    window.speechSynthesis?.cancel();
    playingLoopRef.current = false;
    for (const resolve of playIdleWaiters.current.splice(0)) resolve();
  }, []);

  const speakBrowser = useCallback(
    (sentence: string, seq: number): Promise<void> =>
      new Promise((resolve) => {
        if (!speakerRef.current || !("speechSynthesis" in window) || turnSeqRef.current !== seq) {
          resolve();
          return;
        }
        const u = new SpeechSynthesisUtterance(sentence);
        const voice = pickBestChineseVoice();
        if (voice) u.voice = voice;
        u.lang = "zh-CN";
        u.rate = voiceProfile?.ttsSpeed ?? 1.06;
        u.onboundary = () => {
          speakingPulse.current = 0.36;
        };
        u.onend = () => resolve();
        u.onerror = () => resolve();
        window.speechSynthesis.speak(u);
      }),
    [voiceProfile?.ttsSpeed],
  );

  const playBlobAudio = useCallback((blob: Blob, seq: number): Promise<boolean> => {
    return new Promise((resolve) => {
      if (!speakerRef.current || turnSeqRef.current !== seq) {
        resolve(true);
        return;
      }
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      activeAudioRef.current = audio;
      const cleanup = (ok: boolean) => {
        URL.revokeObjectURL(url);
        if (activeAudioRef.current === audio) activeAudioRef.current = null;
        resolve(ok);
      };
      audio.onended = () => cleanup(true);
      audio.onerror = () => cleanup(false);
      audio.onplay = () => {
        speakingPulse.current = 0.42;
      };
      audio.play().catch(() => cleanup(false));
    });
  }, []);

  const pumpQueue = useCallback(
    async (seq: number) => {
      if (playingLoopRef.current) return;
      playingLoopRef.current = true;
      try {
        while (audioQueueRef.current.length > 0 && turnSeqRef.current === seq) {
          const item = audioQueueRef.current.shift()!;
          const blob = await item.blobPromise;
          if (turnSeqRef.current !== seq) break;
          if (blob && blob.size > 64) {
            const ok = await playBlobAudio(blob, seq);
            if (!ok && turnSeqRef.current === seq) {
              await speakBrowser(item.sentence, seq);
            }
          } else {
            await speakBrowser(item.sentence, seq);
          }
        }
      } finally {
        playingLoopRef.current = false;
        if (audioQueueRef.current.length === 0) {
          for (const resolve of playIdleWaiters.current.splice(0)) resolve();
        }
      }
    },
    [playBlobAudio, speakBrowser],
  );

  const enqueueSentence = useCallback(
    (sentence: string, seq: number, signal?: AbortSignal) => {
      if (!speakerRef.current || turnSeqRef.current !== seq) return;
      const useNeuralTts = Boolean(
        voiceProfile &&
          voiceProfile.ttsProvider !== "browser-speech" &&
          (voiceProfile.ttsEndpoint || voiceProfile.ttsProvider === "dashscope-tts"),
      );
      const blobPromise = useNeuralTts ? fetchTtsAudio(sentence, signal) : Promise.resolve(null);
      audioQueueRef.current.push({ sentence, blobPromise });
      void pumpQueue(seq);
    },
    [voiceProfile, fetchTtsAudio, pumpQueue],
  );

  const waitPlaybackIdle = async () => {
    await new Promise<void>((resolve) => {
      if (!playingLoopRef.current && audioQueueRef.current.length === 0) {
        resolve();
        return;
      }
      playIdleWaiters.current.push(resolve);
    });
    if (pcmPlayerRef.current?.isPlaying()) {
      await pcmPlayerRef.current.waitIdle();
    }
  };

  /**
   * 3-way decoupling barge-in:
   * Cancels ONLY the active spoken voice output (< 5 ms local flush) and notifies /ws/voice.
   * NEVER cancels or touches any background Agent tasks!
   */
  const bargeIn = useCallback(() => {
    if (phaseRef.current !== "speaking" && phaseRef.current !== "thinking") return;
    const t0 = performance.now();
    abortRef.current?.abort();
    stopPlayback();
    const sent = sendWs({ type: "barge_in", clientTs: Date.now() });
    if (!sent) void voiceInterrupt();
    micRef.current?.setPlaybackActive(false);
    micRef.current?.setPaused(false);
    setPhase("listening");
    const localFlushMs = Math.max(1, Math.round(performance.now() - t0));
    setLastBargeInInfo(`已打断（本机清音 ${localFlushMs}ms · 后台任务不受影响）`);
  }, [stopPlayback, sendWs, voiceInterrupt]);

  const ask = useCallback(
    async (utterance: string, asrMs?: number, asrProvider?: string) => {
      const t = utterance.trim();
      if (!t || phaseRef.current === "ended") return;

      // Semantic EoT backchannel guard: ignore brief "嗯嗯 / 好的" if Kivo is actively talking
      const eot = evaluateSemanticEot(t, 1000, eotRef.current);
      if (eot.ignoreAsBargeIn && phaseRef.current === "speaking") {
        return;
      }

      abortRef.current?.abort();
      stopPlayback();
      const seq = turnSeqRef.current;

      const { ctx: current, onNavigate: open } = ctxRef.current;
      const local = localAction(t, current);
      if (local) {
        appendItem({ id: `u-${Date.now()}`, kind: "user", text: t });
        if (open && local.page !== undefined) {
          open("/" + local.page);
          return;
        }
        if (open && local.draft) {
          transfer(open, "dispatch", local.draft);
          return;
        }
        const answer =
          local.page !== undefined || local.draft
            ? "请在工作室通话中使用这个指令，本次未发送任务。"
            : local.text;
        setPhase("speaking");
        appendItem({ id: `k-local-${Date.now()}`, kind: "kivo", text: answer });
        if (!current.isDemo) {
          enqueueSentence(answer, seq);
          await waitPlaybackIdle();
        }
        if ((phaseRef.current as Phase) !== "ended" && turnSeqRef.current === seq) {
          setPhase("listening");
        }
        return;
      }

      setPhase("thinking");

      // Prefer full-duplex /ws/voice session when connected
      if (wsReadyRef.current && sendWs({ type: "text_turn", text: t, asrMs, asrProvider })) {
        return;
      }

      // Graceful fallback to HTTP SSE /api/voice/turn if WS unavailable
      appendItem({ id: `u-${Date.now()}`, kind: "user", text: t });
      const controller = new AbortController();
      abortRef.current = controller;
      const fallbackTurnId = `http-${Date.now()}`;
      let started = false;
      try {
        await voiceTurn(
          t,
          (ev) => {
            if (turnSeqRef.current !== seq) return;
            if (ev.type === "sentence" && ev.text) {
              if (!started) {
                started = true;
                setPhase("speaking");
              }
              appendAssistantDelta(fallbackTurnId, ev.text);
              enqueueSentence(ev.text, seq, controller.signal);
            } else if (ev.type === "action" && ev.action) {
              appendItem({
                id: `act-${Date.now()}`,
                kind: "action",
                text: ev.action.summary,
                approvalId: ev.action.approvalId,
                ok: ev.action.ok,
              });
            } else if (ev.type === "error") {
              appendItem({ id: `err-${Date.now()}`, kind: "notice", text: ev.error ?? "通话出错" });
            }
          },
          controller.signal,
        );
      } catch {
        /* aborted */
      }

      if (controller.signal.aborted || turnSeqRef.current !== seq) return;
      await waitPlaybackIdle();
      if ((phaseRef.current as Phase) !== "ended" && turnSeqRef.current === seq) {
        setPhase("listening");
      }
    },
    [stopPlayback, appendItem, appendAssistantDelta, sendWs, voiceTurn, enqueueSentence],
  );

  const handleWavUtterance = useCallback(
    async (wav: Blob) => {
      if (phaseRef.current === "ended") return;
      micRef.current?.setPaused(true);
      setPhase("transcribing");
      const res = await transcribeWav(wav);
      if ((phaseRef.current as Phase) === "ended") return;
      micRef.current?.setPaused(false);
      if (!res.ok) {
        appendItem({
          id: `asr-err-${Date.now()}`,
          kind: "notice",
          text: res.error ?? "云端语音识别暂不可用，已开启键盘输入兜底。",
        });
        setTyping(true);
        setPhase("listening");
        return;
      }
      const recognized = (res.text ?? "").trim();
      if (!recognized) {
        setPhase("listening");
        return;
      }
      await ask(recognized, res.ms, res.provider);
    },
    [transcribeWav, appendItem, ask],
  );

  const handleServerMessage = useCallback(
    (msg: VoiceServerMessage) => {
      if (phaseRef.current === "ended") return;

      if (msg.type === "session_ready") {
        wsReadyRef.current = true;
        setActiveEngine(msg.activeEngine);
        setActiveProvider(msg.provider);
        setActiveModel(msg.model);
        if (msg.failoverReason) setFailoverNote(msg.failoverReason);
        micRef.current?.setRealtimeStreaming(msg.activeEngine === "realtime", msg.sampleRate === 24000 ? 24000 : 16000);
        if (phaseRef.current === "connecting") {
          setPhase("listening");
        }
        return;
      }

      if (msg.type === "failover") {
        setFailoverNote(msg.reason);
        setActiveEngine(msg.to);
        micRef.current?.setRealtimeStreaming(false);
        appendItem({
          id: `fo-${Date.now()}`,
          kind: "failover",
          text: `Realtime 暂不可用，已无缝切至全云端级联：${msg.reason}`,
        });
        return;
      }

      if (msg.type === "user_transcript") {
        if (msg.final && msg.text.trim()) {
          appendItem({ id: `u-${msg.turnId}-${Date.now()}`, kind: "user", turnId: msg.turnId, text: msg.text });
        }
        return;
      }

      if (msg.type === "assistant_text_delta") {
        if (activeEngineRef.current === "realtime") {
          appendAssistantDelta(msg.turnId, msg.text);
        }
        return;
      }

      if (msg.type === "assistant_sentence") {
        if (phaseRef.current !== "speaking") setPhase("speaking");
        appendAssistantDelta(msg.turnId, msg.text);
        enqueueSentence(msg.text, turnSeqRef.current);
        return;
      }

      if (msg.type === "assistant_audio_delta") {
        if (phaseRef.current !== "speaking") setPhase("speaking");
        if (!pcmPlayerRef.current) pcmPlayerRef.current = new PcmStreamPlayer();
        pcmPlayerRef.current.setMuted(!speakerRef.current);
        pcmPlayerRef.current.enqueueBase64(msg.pcm16Base64, msg.sampleRate);
        return;
      }

      if (msg.type === "action") {
        const act: VoiceActionNotice = msg.action;
        appendItem({
          id: `act-${msg.turnId}-${Date.now()}`,
          kind: "action",
          turnId: msg.turnId,
          text: act.summary,
          approvalId: act.approvalId,
          ok: act.ok,
        });
        return;
      }

      if (msg.type === "barge_in_ack") {
        setLastBargeInInfo(
          `已打断（${msg.cancelMs}ms · 后台 ${msg.backgroundTasksUntouched} 个任务继续运行）`,
        );
        return;
      }

      if (msg.type === "background_notice") {
        appendItem({
          id: `bg-${Date.now()}`,
          kind: "notice",
          text: msg.summary,
        });
        if (phaseRef.current === "listening" && speakerRef.current) {
          enqueueSentence(msg.summary, turnSeqRef.current);
        }
        return;
      }

      if (msg.type === "turn_done") {
        setLastMetrics(msg.metrics);
        const seq = turnSeqRef.current;
        void waitPlaybackIdle().then(() => {
          if (phaseRef.current !== "ended" && turnSeqRef.current === seq) {
            setPhase("listening");
          }
        });
        return;
      }

      if (msg.type === "error") {
        appendItem({
          id: `err-${Date.now()}`,
          kind: "notice",
          text: msg.message,
        });
        if (phaseRef.current === "thinking" || phaseRef.current === "connecting") {
          setPhase("listening");
        }
      }
    },
    [appendItem, appendAssistantDelta, enqueueSentence],
  );

  const start = useCallback(async () => {
    if (ctxRef.current.ctx.isDemo) {
      setTyping(true);
      setPhase("listening");
      setItems([
        {
          id: "demo-hello",
          kind: "kivo",
          text: "当前为演示模式，不开启麦克风；你可以直接用下方键盘试试本机语音调度体验。",
        },
      ]);
      return;
    }

    setSeconds(0);
    setItems([]);
    setFailoverNote(null);
    setLastMetrics(null);
    setLastBargeInInfo(null);
    stopPlayback();

    if (!pcmPlayerRef.current) pcmPlayerRef.current = new PcmStreamPlayer();
    pcmPlayerRef.current.setMuted(!speakerRef.current);

    setPhase("connecting");

    const mic = new MicVadSession({
      onLevel: (rms) => {
        micLevel.current = rms;
      },
      onSpeechStart: () => {
        if (phaseRef.current === "listening") setPhase("hearing");
      },
      onUtterance: (wav) => {
        void handleWavUtterance(wav);
      },
      onBargeIn: () => {
        if (bargeInRef.current && (phaseRef.current === "speaking" || phaseRef.current === "thinking")) {
          bargeIn();
        }
      },
      onPcm16Chunk: (pcm16Base64, sampleRate) => {
        if (wsReadyRef.current && activeEngineRef.current === "realtime") {
          sendWs({ type: "audio_chunk", pcm16Base64, sampleRate });
        }
      },
      onError: (err) => {
        appendItem({
          id: `mic-err-${Date.now()}`,
          kind: "notice",
          text: `麦克风不可用（${err}），已自动开启键盘输入。`,
        });
        setTyping(true);
      },
    });
    mic.setMuted(muted);
    mic.setAutoVad(autoVad);
    mic.setBargeInEnabled(bargeInRef.current);
    mic.setEotProfile(eotRef.current);
    micRef.current = mic;

    const micOk = await mic.start();
    if (!micOk) setTyping(true);

    // Connect full-duplex /ws/voice when cloud control plane is online
    wsReadyRef.current = false;
    if (link.cloud === "online") {
      try {
        const ws = new WebSocket(voiceWsUrl);
        wsRef.current = ws;
        ws.onopen = () => {
          if (wsRef.current !== ws) return;
          ws.send(
            JSON.stringify({
              type: "start",
              preferredMode: voiceProfile?.mode ?? "auto",
              eotProfile: eotRef.current,
            } satisfies VoiceClientMessage),
          );
        };
        ws.onmessage = (ev) => {
          try {
            handleServerMessage(JSON.parse(String(ev.data)) as VoiceServerMessage);
          } catch {
            /* ignore malformed frame */
          }
        };
        ws.onerror = () => {
          wsReadyRef.current = false;
        };
        ws.onclose = () => {
          wsReadyRef.current = false;
          if (wsRef.current === ws) wsRef.current = null;
        };
      } catch {
        wsReadyRef.current = false;
      }
    }

    const seq = turnSeqRef.current;
    const hello = settings.userName ? `${settings.userName}，我在，直接说就好。` : "你好，我在，有什么需要随时说。";
    setPhase("speaking");
    appendItem({ id: `hello-${Date.now()}`, kind: "kivo", text: hello });
    enqueueSentence(hello, seq);
    await waitPlaybackIdle();
    if (phaseRef.current !== "ended" && turnSeqRef.current === seq) {
      setPhase("listening");
    }
  }, [
    stopPlayback,
    handleWavUtterance,
    bargeIn,
    sendWs,
    appendItem,
    muted,
    autoVad,
    link.cloud,
    voiceWsUrl,
    voiceProfile?.mode,
    handleServerMessage,
    settings.userName,
    enqueueSentence,
  ]);

  const hangup = useCallback(() => {
    setPhase("ended");
    abortRef.current?.abort();
    stopPlayback();
    if (wsRef.current) {
      try {
        if (wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: "hangup" } satisfies VoiceClientMessage));
        }
        wsRef.current.close(1000, "hangup");
      } catch {
        /* ignore */
      }
      wsRef.current = null;
    }
    wsReadyRef.current = false;
    void voiceInterrupt();
    micRef.current?.stop();
    micRef.current = null;
    pcmPlayerRef.current?.close();
    pcmPlayerRef.current = null;
  }, [voiceInterrupt, stopPlayback]);

  useEffect(() => () => hangup(), [hangup]);

  // Hold Spacebar for Push-to-Talk when not typing in an input
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (phaseRef.current === "ready" || phaseRef.current === "ended") return;
      e.preventDefault();
      if (phaseRef.current === "speaking" || phaseRef.current === "thinking") bargeIn();
      setHoldingPtt(true);
      micRef.current?.startManual();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== "Space" || !holdingPtt) return;
      setHoldingPtt(false);
      micRef.current?.stopManual();
      if (activeEngineRef.current === "realtime" && wsReadyRef.current) {
        sendWs({ type: "audio_commit" });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [bargeIn, holdingPtt, sendWs]);

  const mood: BotMood =
    phase === "speaking"
      ? "speaking"
      : phase === "thinking" || phase === "transcribing" || phase === "connecting"
        ? "thinking"
        : phase === "listening" || phase === "hearing"
          ? "listening"
          : phase === "ended"
            ? "sleeping"
            : "idle";
  const live = phase !== "ready" && phase !== "ended";

  const engineBadgeClass =
    failoverNote
      ? "call-engine-pill is-failover"
      : activeEngine === "realtime"
        ? "call-engine-pill is-realtime"
        : "call-engine-pill";

  return (
    <div
      className={`call${live ? " is-live" : ""}${compact ? " is-compact" : ""}`}
      style={{ ["--call-accent" as string]: settings.botAccent }}
    >
      <div className="call-top">
        <div className="call-top-badges">
          <span className={engineBadgeClass} title={failoverNote || "当前云端双引擎语音通道"}>
            <Waves style={{ width: 13, height: 13, flexShrink: 0 }} />
            <span className="truncate">
              {link.cloud === "online" || ctx.isDemo
                ? providerShortLabel(activeEngine, activeProvider, activeModel)
                : "未连接云端"}
            </span>
          </span>
          {lastMetrics && (
            <span className="call-metric-pill" title="本轮端到端首声延迟（TTFA）">
              <Activity style={{ width: 11, height: 11 }} />
              首声 {lastMetrics.ttfaMs}ms
            </span>
          )}
        </div>
        {onClose && (
          <button
            className="btn ghost icon sm"
            onClick={() => {
              hangup();
              onClose();
            }}
            title="收起通话"
          >
            <ChevronDown />
          </button>
        )}
      </div>

      <div className="call-stage" onClick={bargeIn} title={phase === "speaking" ? "点击立即打断（不影响后台任务）" : undefined}>
        <span className="call-ring" />
        <span className="call-ring" />
        <span className="call-ring" />
        <KivoAvatar mood={mood} size={compact ? 104 : 132} amplitude={amp} />
      </div>

      <div className="call-header-meta">
        <div className="call-name">Kivo</div>
        <div className="call-status">
          {live && (
            <span
              className={`dot ${
                phase === "speaking"
                  ? "ok"
                  : phase === "thinking" || phase === "transcribing" || phase === "connecting"
                    ? "think"
                    : "run"
              }`}
            />
          )}
          {holdingPtt ? "按住说话中（松开发送）…" : PHASE_LABEL[phase]}
        </div>
        <div className="call-timer-row">
          {phase !== "ready" && <span className="call-timer">{fmtClock(seconds)}</span>}
          {lastBargeInInfo && <span className="call-metric-pill">{lastBargeInInfo}</span>}
        </div>
      </div>

      {!compact && (
        <div className="call-safety-strip">
          <span className="hstack" style={{ gap: 6, minWidth: 0 }}>
            <ShieldCheck style={{ width: 13, height: 13, color: "var(--ok)", flexShrink: 0 }} />
            <span className="truncate">
              {runningTasksCount > 0
                ? `${runningTasksCount} 个后台任务运行中 · 打断或挂断不影响任务`
                : "全双工安全隔离 · 打断或挂断仅影响当前语音"}
            </span>
          </span>
          {pendingApprovalsCount > 0 && onNavigate && (
            <button onClick={() => onNavigate("/approvals")}>待审批 ({pendingApprovalsCount}) →</button>
          )}
        </div>
      )}

      <div className="call-transcript" ref={transcriptBoxRef}>
        {items.length === 0 ? (
          <div className="call-empty-hint">
            {phase === "ready"
              ? ctx.isDemo
                ? "演示模式使用键盘输入，不开启麦克风。"
                : "支持原生 Realtime 低延迟通话与全云端级联自动兜底；通话中随时可开口打断。"
              : "直接开口说话，或按住空格键对讲…"}
          </div>
        ) : (
          items.map((item) => {
            if (item.kind === "user") {
              return (
                <div key={item.id} className="call-line is-user">
                  <div className="call-bubble">{item.text}</div>
                </div>
              );
            }
            if (item.kind === "kivo") {
              return (
                <div key={item.id} className="call-line is-kivo">
                  <div className="call-bubble">{item.text}</div>
                </div>
              );
            }
            if (item.kind === "action") {
              return (
                <div key={item.id} className={`call-line-notice${item.ok === false ? " is-warn" : ""}`}>
                  <span className="hstack" style={{ gap: 6, minWidth: 0 }}>
                    <Sparkles style={{ width: 13, height: 13, flexShrink: 0 }} />
                    <span className="truncate">{item.text}</span>
                  </span>
                  {item.approvalId && onNavigate && (
                    <button
                      className="btn sm"
                      style={{ padding: "2px 8px", minHeight: 22, fontSize: 11 }}
                      onClick={() => onNavigate("/approvals")}
                    >
                      去审批
                    </button>
                  )}
                </div>
              );
            }
            return (
              <div
                key={item.id}
                className={`call-line-notice ${item.kind === "failover" ? "is-warn" : "is-info"}`}
              >
                <span>{item.text}</span>
              </div>
            );
          })
        )}
      </div>

      {!compact && memoryCandidates.length > 0 && onNavigate && (
        <button className="call-memory-pill" onClick={() => onNavigate("/memory")}>
          <span className="hstack" style={{ gap: 6 }}>
            <Brain style={{ width: 13, height: 13 }} />
            检测到 {memoryCandidates.length} 条个人习惯可写入长期备忘录
          </span>
          <span>去整理 →</span>
        </button>
      )}

      {!compact && live && (
        <div className="call-tune-row">
          <div className="call-seg" title="语义判停容忍度（防思考停顿被抢话）">
            {EOT_LABELS.map((opt) => (
              <button
                key={opt.id}
                className={eotProfile === opt.id ? "on" : ""}
                onClick={() => setEotProfile(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <button
            className={`call-toggle-pill${bargeInEnabled ? " on" : ""}`}
            onClick={() => setBargeInEnabled((v) => !v)}
            title="开启后，Kivo 说话时直接开口即可自然打断"
          >
            <Waves style={{ width: 12, height: 12 }} />
            {bargeInEnabled ? "开口打断：开" : "开口打断：关"}
          </button>
        </div>
      )}

      {typing && live && (
        <div className="call-input">
          <input
            className="input"
            autoFocus
            placeholder={phase === "speaking" ? "输入并回车可直接打断插话…" : "输入要说的话，回车发送"}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && text.trim()) {
                void ask(text);
                setText("");
              }
            }}
          />
          <button
            className="btn primary icon"
            onClick={() => {
              if (text.trim()) {
                void ask(text);
                setText("");
              }
            }}
          >
            <Send />
          </button>
        </div>
      )}

      <div className="call-controls">
        {phase === "ready" || phase === "ended" ? (
          <div>
            <button
              aria-label={phase === "ended" ? "重新呼叫" : "开始通话"}
              className="call-btn start"
              onClick={() => void start()}
            >
              <Phone />
            </button>
            <div className="call-label">{phase === "ended" ? "重新呼叫" : "开始通话"}</div>
          </div>
        ) : (
          <>
            <div>
              <button
                className={`call-btn${muted ? " off" : ""}`}
                onClick={() => setMuted((m) => !m)}
                onMouseDown={() => {
                  if (!autoVad && !muted) {
                    if (phase === "speaking" || phase === "thinking") bargeIn();
                    setHoldingPtt(true);
                    micRef.current?.startManual();
                  }
                }}
                onMouseUp={() => {
                  if (holdingPtt) {
                    setHoldingPtt(false);
                    micRef.current?.stopManual();
                    if (activeEngineRef.current === "realtime" && wsReadyRef.current) {
                      sendWs({ type: "audio_commit" });
                    }
                  }
                }}
                title={autoVad ? "切换麦克风静音" : "按住说话"}
              >
                {muted ? <MicOff /> : <Mic />}
              </button>
              <div className="call-label">{muted ? "已静音" : autoVad ? "麦克风" : "按住说"}</div>
            </div>
            <div>
              <button
                className={`call-btn${autoVad ? "" : " off"}`}
                onClick={() => setAutoVad((v) => !v)}
                title="自动检测开口与停顿"
              >
                <Radio />
              </button>
              <div className="call-label">{autoVad ? "免提VAD" : "对讲模式"}</div>
            </div>
            <div>
              <button className={`call-btn${typing ? " off" : ""}`} onClick={() => setTyping((t) => !t)} title="键盘输入">
                <Keyboard />
              </button>
              <div className="call-label">键盘</div>
            </div>
            <div>
              <button className={`call-btn${speakerOn ? "" : " off"}`} onClick={() => setSpeakerOn((s) => !s)} title="扬声器">
                {speakerOn ? <Volume2 /> : <VolumeX />}
              </button>
              <div className="call-label">扬声器</div>
            </div>
            <div>
              <button className="call-btn hang" onClick={hangup} title="挂断通话（后台任务不受影响）">
                <PhoneOff />
              </button>
              <div className="call-label">挂断</div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
