import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, Keyboard, Mic, MicOff, Phone, PhoneOff, Send, Volume2, VolumeX } from "lucide-react";
import { type BotMood } from "./KivoBot";
import { KivoAvatar } from "./ui";
import { fmtClock } from "../lib/format";
import { useKivo } from "../lib/store";

type Phase = "ready" | "listening" | "thinking" | "speaking" | "ended";

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}

function getRecognizer(): SpeechRecognitionLike | null {
  const w = window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike; webkitSpeechRecognition?: new () => SpeechRecognitionLike };
  const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  return Ctor ? new Ctor() : null;
}

const PHASE_LABEL: Record<Phase, string> = {
  ready: "点击绿色按钮开始通话",
  listening: "正在聆听…",
  thinking: "正在思考…",
  speaking: "正在说话",
  ended: "通话已结束",
};

export function CallView({ onClose, compact }: { onClose?: () => void; compact?: boolean }) {
  const { settings, voiceTurn, voiceInterrupt, llmProfile } = useKivo();
  const [phase, setPhase] = useState<Phase>("ready");
  const [seconds, setSeconds] = useState(0);
  const [muted, setMuted] = useState(false);
  const [speakerOn, setSpeakerOn] = useState(true);
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState("");
  const [you, setYou] = useState("");
  const [reply, setReply] = useState("");
  const [amp, setAmp] = useState(0);
  const [asrNote, setAsrNote] = useState<string | null>(null);

  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const phaseRef = useRef<Phase>("ready");
  const micLevel = useRef(0);
  const speakingPulse = useRef(0);
  const streamRef = useRef<MediaStream | null>(null);
  phaseRef.current = phase;

  // call timer
  useEffect(() => {
    if (phase === "ready" || phase === "ended") return;
    const iv = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(iv);
  }, [phase]);

  // amplitude loop for the bot eyes
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      const p = phaseRef.current;
      if (p === "speaking") {
        speakingPulse.current *= 0.9;
        const wave = 0.35 + Math.abs(Math.sin(Date.now() / 95)) * 0.35 + speakingPulse.current;
        setAmp(Math.min(1, wave));
      } else if (p === "listening") {
        setAmp(Math.min(1, micLevel.current * 3));
      } else {
        setAmp(0);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  const startMicMeter = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      streamRef.current = stream;
      const ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);
      const buf = new Uint8Array(analyser.fftSize);
      const tick = () => {
        if (!streamRef.current) {
          void ctx.close();
          return;
        }
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) sum += ((v - 128) / 128) ** 2;
        micLevel.current = Math.sqrt(sum / buf.length);
        requestAnimationFrame(tick);
      };
      tick();
    } catch {
      micLevel.current = 0;
    }
  }, []);

  const speak = useCallback(
    (sentence: string) => {
      if (!speakerOn || !("speechSynthesis" in window)) return;
      const u = new SpeechSynthesisUtterance(sentence);
      u.lang = "zh-CN";
      u.rate = 1.06;
      u.onboundary = () => {
        speakingPulse.current = 0.35;
      };
      window.speechSynthesis.speak(u);
    },
    [speakerOn]
  );

  const waitSpeechDone = () =>
    new Promise<void>((resolve) => {
      const check = () => {
        if (!("speechSynthesis" in window) || (!window.speechSynthesis.speaking && !window.speechSynthesis.pending)) resolve();
        else setTimeout(check, 150);
      };
      setTimeout(check, 200);
    });

  const listen = useCallback(() => {
    if (muted || phaseRef.current === "ended") return;
    setPhase("listening");
    try {
      recRef.current?.start();
    } catch {
      /* already started */
    }
  }, [muted]);

  const ask = useCallback(
    async (utterance: string) => {
      const t = utterance.trim();
      if (!t) return;
      try {
        recRef.current?.abort();
      } catch {
        /* ignore */
      }
      window.speechSynthesis?.cancel();
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setYou(t);
      setReply("");
      setPhase("thinking");
      let started = false;
      try {
        await voiceTurn(
          t,
          (ev) => {
            if (ev.type === "sentence" && ev.text) {
              if (!started) {
                started = true;
                setPhase("speaking");
              }
              setReply((r) => r + ev.text);
              speak(ev.text);
            } else if (ev.type === "error") {
              setReply(`（${ev.error ?? "出错了"}）`);
            }
          },
          controller.signal
        );
      } catch {
        /* aborted or network */
      }
      if (controller.signal.aborted) return;
      await waitSpeechDone();
      if (phaseRef.current !== "ended") {
        if (recRef.current && !typing) listen();
        else setPhase("listening");
      }
    },
    [voiceTurn, speak, listen, typing]
  );

  const start = useCallback(async () => {
    setSeconds(0);
    setReply("");
    setYou("");
    const rec = getRecognizer();
    recRef.current = rec;
    if (rec) {
      rec.lang = "zh-CN";
      rec.continuous = false;
      rec.interimResults = true;
      rec.onresult = (e) => {
        let interim = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i];
          if (r.isFinal) void ask(r[0].transcript);
          else interim += r[0].transcript;
        }
        if (interim) setYou(interim);
      };
      rec.onerror = (e) => {
        if (e.error === "network" || e.error === "not-allowed" || e.error === "service-not-allowed") {
          setAsrNote("当前环境的系统语音识别不可用，已切换为键盘输入。Kivo 仍会用语音回答你。");
          recRef.current = null;
          setTyping(true);
        }
      };
      rec.onend = () => {
        if (phaseRef.current === "listening" && recRef.current && !muted) {
          try {
            recRef.current.start();
          } catch {
            /* ignore */
          }
        }
      };
    } else {
      setAsrNote("当前环境不支持语音识别，已切换为键盘输入。Kivo 仍会用语音回答你。");
      setTyping(true);
    }
    void startMicMeter();
    const hello = settings.userName ? `${settings.userName}，你好，我在。` : "你好，我在，有什么需要？";
    setPhase("speaking");
    setReply(hello);
    speak(hello);
    await waitSpeechDone();
    if (rec) listen();
    else setPhase("listening");
  }, [ask, listen, speak, startMicMeter, settings.userName, muted]);

  const hangup = useCallback(() => {
    setPhase("ended");
    abortRef.current?.abort();
    window.speechSynthesis?.cancel();
    void voiceInterrupt();
    try {
      recRef.current?.abort();
    } catch {
      /* ignore */
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, [voiceInterrupt]);

  useEffect(() => () => hangup(), [hangup]);

  const bargeIn = () => {
    if (phase !== "speaking") return;
    window.speechSynthesis?.cancel();
    abortRef.current?.abort();
    void voiceInterrupt();
    listen();
  };

  const mood: BotMood = phase === "speaking" ? "speaking" : phase === "thinking" ? "thinking" : phase === "listening" ? "listening" : phase === "ended" ? "sleeping" : "idle";
  const live = phase !== "ready" && phase !== "ended";

  return (
    <div className={`call${live ? " is-live" : ""}`} style={{ ["--call-accent" as string]: settings.botAccent }}>
      <div className="call-top">
        <span className="tag" title="当前通话模型">
          <span className={`dot ${llmProfile && (llmProfile.hasKey || llmProfile.protocol === "ollama-native") ? "ok" : "warn"}`} />
          {llmProfile ? llmProfile.model : "未连接云端模型"}
        </span>
        {onClose && (
          <button className="btn ghost icon sm" onClick={() => { hangup(); onClose(); }} title="收起">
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
          {live && <span className={`dot ${phase === "speaking" ? "ok" : phase === "thinking" ? "think" : "run"}`} />}
          {PHASE_LABEL[phase]}
        </div>
        {phase !== "ready" && <div className="call-timer">{fmtClock(seconds)}</div>}
      </div>

      <div className="call-caption">
        {you && <div className="you">你：{you}</div>}
        <div>{reply || (phase === "ready" ? "像打电话一样和 Kivo 说话，随时可以打断它。" : asrNote ?? "…")}</div>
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
              if (e.key === "Enter" && text.trim()) {
                void ask(text);
                setText("");
              }
            }}
          />
          <button className="btn primary icon" onClick={() => { if (text.trim()) { void ask(text); setText(""); } }}>
            <Send />
          </button>
        </div>
      )}

      <div className="call-controls">
        {phase === "ready" || phase === "ended" ? (
          <div>
            <button className="call-btn start" onClick={() => void start()}>
              <Phone />
            </button>
            <div className="call-label">{phase === "ended" ? "重新呼叫" : "开始通话"}</div>
          </div>
        ) : (
          <>
            <div>
              <button className={`call-btn${muted ? " off" : ""}`} onClick={() => setMuted((m) => !m)}>
                {muted ? <MicOff /> : <Mic />}
              </button>
              <div className="call-label">{muted ? "已静音" : "麦克风"}</div>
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
