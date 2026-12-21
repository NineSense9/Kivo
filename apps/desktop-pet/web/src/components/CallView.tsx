import {localAction} from "../lib/localActions";
import {transfer} from "../lib/studio";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, Keyboard, Mic, MicOff, Phone, PhoneOff, Radio, Send, Volume2, VolumeX } from "lucide-react";
import { type BotMood } from "./KivoBot";
import { KivoAvatar } from "./ui";
import { MicVadSession } from "../lib/audio";
import { fmtClock } from "../lib/format";
import { useKivo } from "../lib/store";

type Phase = "ready" | "listening" | "hearing" | "transcribing" | "thinking" | "speaking" | "ended";

const PHASE_LABEL: Record<Phase, string> = {
  ready: "点击绿色按钮开始通话",
  listening: "正在聆听…（直接说话即可）",
  hearing: "正在听你说话…",
  transcribing: "识别语音中…",
  thinking: "正在思考…",
  speaking: "正在说话（点击画面可打断）",
  ended: "通话已结束",
};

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

export function CallView({ onClose, compact,onNavigate }: { onClose?: () => void; compact?: boolean; onNavigate?:(path:string)=>void }) {
  const ctx=useKivo();
  const ctxRef=useRef({ctx,onNavigate});
  ctxRef.current={ctx,onNavigate};
  const { settings, voiceTurn, voiceInterrupt, transcribeWav, fetchTtsAudio, llmProfile, voiceProfile } = ctx;
  const [phase, setPhase] = useState<Phase>("ready");
  const [seconds, setSeconds] = useState(0);
  const [muted, setMuted] = useState(false);
  const [speakerOn, setSpeakerOn] = useState(true);
  const [autoVad, setAutoVad] = useState(true);
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState("");
  const [you, setYou] = useState("");
  const [reply, setReply] = useState("");
  const [amp, setAmp] = useState(0);
  const [statusHint, setStatusHint] = useState<string | null>(null);
  const [holdingPtt, setHoldingPtt] = useState(false);

  const micRef = useRef<MicVadSession | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const phaseRef = useRef<Phase>("ready");
  const speakerRef = useRef(speakerOn);
  const micLevel = useRef(0);
  const speakingPulse = useRef(0);
  const audioQueueRef = useRef<Array<{ sentence: string; blobPromise: Promise<Blob | null> }>>([]);
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);
  const playingLoopRef = useRef(false);
  const playIdleWaiters = useRef<Array<() => void>>([]);
  const turnSeqRef = useRef(0);

  phaseRef.current = phase;
  speakerRef.current = speakerOn;

  // Call duration timer
  useEffect(() => {
    if (phase === "ready" || phase === "ended") return;
    const iv = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(iv);
  }, [phase]);

  // Smooth amplitude loop driving Kivo's puffball eyes & voice rings
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      const p = phaseRef.current;
      if (p === "speaking") {
        speakingPulse.current *= 0.9;
        const wave = 0.35 + Math.abs(Math.sin(Date.now() / 90)) * 0.38 + speakingPulse.current;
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

  // Sync mute & VAD flags into MicVadSession
  useEffect(() => {
    micRef.current?.setMuted(muted);
  }, [muted]);

  useEffect(() => {
    micRef.current?.setAutoVad(autoVad);
  }, [autoVad]);

  const stopPlayback = useCallback(() => {
    turnSeqRef.current += 1;
    audioQueueRef.current = [];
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

  const speakBrowser = useCallback((sentence: string, seq: number): Promise<void> => {
    return new Promise((resolve) => {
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
    });
  }, [voiceProfile?.ttsSpeed]);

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
    [playBlobAudio, speakBrowser]
  );

  const enqueueSentence = useCallback(
    (sentence: string, seq: number, signal?: AbortSignal) => {
      if (!speakerRef.current || turnSeqRef.current !== seq) return;
      const useNeuralTts = Boolean(voiceProfile && voiceProfile.ttsProvider !== "browser-speech" && voiceProfile.ttsEndpoint);
      // Prefetch sentence audio immediately so sentence N+1 is ready before sentence N finishes!
      const blobPromise = useNeuralTts ? fetchTtsAudio(sentence, signal) : Promise.resolve(null);
      audioQueueRef.current.push({ sentence, blobPromise });
      void pumpQueue(seq);
    },
    [voiceProfile, fetchTtsAudio, pumpQueue]
  );

  const waitPlaybackIdle = () =>
    new Promise<void>((resolve) => {
      if (!playingLoopRef.current && audioQueueRef.current.length === 0) {
        resolve();
        return;
      }
      playIdleWaiters.current.push(resolve);
    });

  const ask = useCallback(
    async (utterance: string) => {
      const t = utterance.trim();
      if (!t || phaseRef.current === "ended") return;
      micRef.current?.setPaused(true);
      abortRef.current?.abort();
      stopPlayback();

      const seq = turnSeqRef.current;
      const controller = new AbortController();
      abortRef.current = controller;
      setYou(t);
      setReply("");
      setPhase("thinking");
      let started = false;

      try {
        const {ctx:current,onNavigate:open}=ctxRef.current;
        const local=localAction(t,current);
        if(local){
          if(open&&local.page!==undefined){open("/"+local.page);return}
          if(open&&local.draft){transfer(open,"dispatch",local.draft);return}
          const answer=local.page!==undefined||local.draft?"请在工作室通话中使用这个指令。没有发送任务。":local.text;
          setPhase("speaking");
          setReply(answer);
          if (!current.isDemo) enqueueSentence(answer,seq,controller.signal);
        }else await voiceTurn(
          t,
          (ev) => {
            if (turnSeqRef.current !== seq) return;
            if (ev.type === "sentence" && ev.text) {
              if (!started) {
                started = true;
                setPhase("speaking");
              }
              setReply((r) => r + ev.text);
              enqueueSentence(ev.text, seq, controller.signal);
            } else if (ev.type === "error") {
              setReply(`（${ev.error ?? "出错了"}）`);
            }
          },
          controller.signal
        );
      } catch {
        /* aborted or network */
      }

      if (controller.signal.aborted || turnSeqRef.current !== seq) return;
      await waitPlaybackIdle();
      if ((phaseRef.current as Phase) !== "ended" && turnSeqRef.current === seq) {
        micRef.current?.setPaused(false);
        setPhase("listening");
      }
    },
    [voiceTurn, stopPlayback, enqueueSentence]
  );

  const handleWavUtterance = useCallback(
    async (wav: Blob) => {
      if (phaseRef.current === "ended") return;
      micRef.current?.setPaused(true);
      setPhase("transcribing");
      setYou("正在识别…");
      const res = await transcribeWav(wav);
      if ((phaseRef.current as Phase) === "ended") return;
      if (!res.ok) {
        setStatusHint(res.error ?? "语音识别暂不可用，可切换键盘输入或配置 Whisper / SenseVoice。");
        setTyping(true);
        micRef.current?.setPaused(false);
        setPhase("listening");
        return;
      }
      const recognized = (res.text ?? "").trim();
      if (!recognized) {
        setYou("");
        micRef.current?.setPaused(false);
        setPhase("listening");
        return;
      }
      setStatusHint(res.provider ? `已通过 ${res.provider} 识别 (${res.ms ?? 0}ms)` : null);
      await ask(recognized);
    },
    [transcribeWav, ask]
  );

  const start = useCallback(async () => {
    if (ctxRef.current.ctx.isDemo) {
      setTyping(true);
      setPhase("listening");
      setReply("演示模式仅支持本机指令，请使用键盘输入。");
      return;
    }
    setSeconds(0);
    setReply("");
    setYou("");
    setStatusHint(null);
    stopPlayback();

    const mic = new MicVadSession({
      onLevel: (rms) => {
        micLevel.current = rms;
      },
      onSpeechStart: () => {
        if (phaseRef.current === "listening") {
          setPhase("hearing");
        }
      },
      onUtterance: (wav) => {
        void handleWavUtterance(wav);
      },
      onError: (err) => {
        setStatusHint(`麦克风不可用（${err}），已自动开启键盘输入。`);
        setTyping(true);
      },
    });
    mic.setMuted(muted);
    mic.setAutoVad(autoVad);
    mic.setPaused(true);
    micRef.current = mic;
    const micOk = await mic.start();
    if (!micOk) setTyping(true);

    const seq = turnSeqRef.current;
    const hello = settings.userName ? `${settings.userName}，你好，我在。` : "你好，我在，有什么需要？";
    setPhase("speaking");
    setReply(hello);
    enqueueSentence(hello, seq);
    await waitPlaybackIdle();
    if (phaseRef.current !== "ended") {
      mic.setPaused(false);
      setPhase("listening");
    }
  }, [stopPlayback, handleWavUtterance, muted, autoVad, settings.userName, enqueueSentence]);

  const hangup = useCallback(() => {
    setPhase("ended");
    abortRef.current?.abort();
    stopPlayback();
    void voiceInterrupt();
    micRef.current?.stop();
    micRef.current = null;
  }, [voiceInterrupt, stopPlayback]);

  useEffect(() => () => hangup(), [hangup]);

  const bargeIn = useCallback(() => {
    if (phaseRef.current !== "speaking" && phaseRef.current !== "thinking") return;
    abortRef.current?.abort();
    stopPlayback();
    void voiceInterrupt();
    micRef.current?.setPaused(false);
    setPhase("listening");
  }, [stopPlayback, voiceInterrupt]);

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
      micRef.current?.setPaused(false);
      micRef.current?.startManual();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== "Space" || !holdingPtt) return;
      setHoldingPtt(false);
      micRef.current?.stopManual();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [bargeIn, holdingPtt]);

  const mood: BotMood =
    phase === "speaking"
      ? "speaking"
      : phase === "thinking" || phase === "transcribing"
        ? "thinking"
        : phase === "listening" || phase === "hearing"
          ? "listening"
          : phase === "ended"
            ? "sleeping"
            : "idle";
  const live = phase !== "ready" && phase !== "ended";
  const asrTag =
    voiceProfile?.asrProvider === "windows-sapi"
      ? "离线中文"
      : voiceProfile?.asrProvider === "openai-whisper"
        ? "Whisper"
        : voiceProfile?.asrProvider === "funasr-local"
          ? "FunASR"
          : "语音";
  const ttsTag = voiceProfile?.ttsProvider && voiceProfile.ttsProvider !== "browser-speech" ? "神经声带" : "系统语音";

  return (
    <div className={`call${live ? " is-live" : ""}`} style={{ ["--call-accent" as string]: settings.botAccent }}>
      <div className="call-top">
        <span className="tag" title="当前通话大脑与语音栈">
          <span className={`dot ${llmProfile && (llmProfile.hasKey || llmProfile.protocol === "ollama-native") ? "ok" : "warn"}`} />
          {llmProfile ? `${llmProfile.model} · ${asrTag} · ${ttsTag}` : "未连接云端模型"}
        </span>
        {onClose && (
          <button
            className="btn ghost icon sm"
            onClick={() => {
              hangup();
              onClose();
            }}
            title="收起"
          >
            <ChevronDown />
          </button>
        )}
      </div>

      <div className="call-stage" onClick={bargeIn} title={phase === "speaking" ? "点击打断" : undefined}>
        <span className="call-ring" />
        <span className="call-ring" />
        <span className="call-ring" />
        <KivoAvatar mood={mood} size={compact ? 128 : 160} amplitude={amp} />
      </div>

      <div style={{ textAlign: "center" }}>
        <div className="call-name">Kivo</div>
        <div className="call-status">
          {live && <span className={`dot ${phase === "speaking" ? "ok" : phase === "thinking" || phase === "transcribing" ? "think" : "run"}`} />}
          {holdingPtt ? "按住说话中（松开发送）…" : PHASE_LABEL[phase]}
        </div>
        {phase !== "ready" && <div className="call-timer">{fmtClock(seconds)}</div>}
      </div>

      <div className="call-caption">
        {you && <div className="you">你：{you}</div>}
        <div>
          {reply ||
            (phase === "ready"
              ? (ctx.isDemo ? "演示模式使用键盘输入，不开启麦克风。" : "像打电话一样直接开口说话，或按住空格键对讲，随时可点击打断。")
              : statusHint ?? "直接开口说，或按住空格键说话…")}
        </div>
      </div>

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
            <button aria-label={phase === "ended" ? "重新呼叫" : "开始通话"} className="call-btn start" onClick={() => void start()}>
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
                    micRef.current?.setPaused(false);
                    micRef.current?.startManual();
                  }
                }}
                onMouseUp={() => {
                  if (holdingPtt) {
                    setHoldingPtt(false);
                    micRef.current?.stopManual();
                  }
                }}
                title={autoVad ? "切换麦克风静音" : "按住说话"}
              >
                {muted ? <MicOff /> : <Mic />}
              </button>
              <div className="call-label">{muted ? "已静音" : autoVad ? "麦克风" : "按住说"}</div>
            </div>
            <div>
              <button className={`call-btn${autoVad ? "" : " off"}`} onClick={() => setAutoVad((v) => !v)} title="自动检测开口/停顿">
                <Radio />
              </button>
              <div className="call-label">{autoVad ? "免提VAD" : "对讲模式"}</div>
            </div>
            <div>
              <button className={`call-btn${typing ? " off" : ""}`} onClick={() => setTyping((t) => !t)}>
                <Keyboard />
              </button>
              <div className="call-label">键盘</div>
            </div>
            <div>
              <button className={`call-btn${speakerOn ? "" : " off"}`} onClick={() => setSpeakerOn((s) => !s)}>
                {speakerOn ? <Volume2 /> : <VolumeX />}
              </button>
              <div className="call-label">扬声器</div>
            </div>
            <div>
              <button className="call-btn hang" onClick={hangup}>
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
