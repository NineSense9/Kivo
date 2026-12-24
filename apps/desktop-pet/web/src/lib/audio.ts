import { EOT_SILENCE_MS, Pcm16Resampler, validVoiceRate, type VoiceTurnMetrics } from "../../../../../packages/protocol/src/voice";
import type { VoiceEotProfile } from "../../../../../packages/protocol/src/types";

/**
 * Full-duplex WebAudio engine for Kivo v0.7.0:
 * - Zero heavy local WASM/ONNX models; lean browser/Electron native WebAudio + WebRTC AEC
 * - AudioWorklet primary capture with seamless ScriptProcessorNode fallback
 * - Adaptive ambient noise floor + echo-safe Barge-In Guard during assistant speech
 * - Streaming PCM16 base64 frames for Realtime API + 16 kHz WAV encoder for Cloud Cascade ASR
 * - Gapless PcmStreamPlayer with < 5 ms instant barge-in flush
 */

export function captureSampleRate(msg: { provider: string; inputSampleRate?: number; sampleRate: number }): number {
  if (validVoiceRate(msg.inputSampleRate)) return msg.inputSampleRate;
  // Older servers only sent output rate, even when the model accepts 16 kHz input.
  if (msg.provider === "qwen-omni-realtime" || msg.provider === "gemini-live") return 16000;
  return validVoiceRate(msg.sampleRate) ? msg.sampleRate : 16000;
}

export function voiceMetricLabel(metrics: VoiceTurnMetrics): string | undefined {
  if (metrics.playbackMs !== undefined) return `播放 ${metrics.playbackMs} ms`;
  if (metrics.firstAudioPacketMs !== undefined) return `首包 ${metrics.firstAudioPacketMs} ms`;
  if (metrics.llmTtftMs !== undefined) return `首字 ${metrics.llmTtftMs} ms`;
  return undefined;
}

export function voiceMetricDetail(metrics: VoiceTurnMetrics): string {
  const origin = metrics.timingOrigin === "speech_stopped" ? "上游检测到语音结束"
    : metrics.timingOrigin === "audio_commit" ? "服务端收到音频提交" : "服务端收到文本";
  const local = metrics.playbackOrigin === "text_send" ? "发送文本"
    : metrics.playbackOrigin === "ptt_release" ? "松开对讲" : "最后一帧语音";
  const ms = (value?: number) => value === undefined ? "未测" : `${value} ms`;
  return [
    metrics.timingOrigin ? `从${origin}计时` : "服务端计时起点未上报",
    `首字 ${ms(metrics.llmTtftMs)} · 音频首包 ${ms(metrics.firstAudioPacketMs)}`,
    metrics.playbackOrigin ? `本机从${local}到播放开始 ${ms(metrics.playbackMs)}` : "本机播放未测",
  ].join("\n");
}

type PlaybackMetrics = Pick<VoiceTurnMetrics, "playbackOrigin" | "playbackMs">;

/** Local monotonic clock only. A server turn may finish before its first audio is played. */
export class VoicePlaybackTiming {
  private origin?: PlaybackMetrics["playbackOrigin"];
  private startedAt = 0;
  private turnId?: string;
  private playbackMs?: number;

  reset(): void {
    this.origin = undefined;
    this.turnId = undefined;
    this.playbackMs = undefined;
  }

  begin(origin: NonNullable<PlaybackMetrics["playbackOrigin"]>, at: number): void {
    this.reset();
    this.origin = origin;
    this.startedAt = at;
  }

  bind(turnId: string): void {
    if (this.turnId && this.turnId !== turnId) this.reset();
    this.turnId = turnId;
  }

  isBound(turnId: string): boolean {
    return this.turnId === turnId;
  }

  awaitingPlayback(turnId: string): boolean {
    return this.turnId === turnId && !!this.origin && this.playbackMs === undefined;
  }

  played(turnId: string, at: number): boolean {
    if (turnId !== this.turnId || !this.origin || this.playbackMs !== undefined || !Number.isFinite(at) || at < this.startedAt) return false;
    this.playbackMs = Math.round(at - this.startedAt);
    return true;
  }

  metrics(turnId: string): PlaybackMetrics {
    return turnId === this.turnId && this.playbackMs !== undefined
      ? { playbackOrigin: this.origin, playbackMs: this.playbackMs }
      : {};
  }
}

export function downsampleToRate(samples: Float32Array, inputRate: number, targetRate: number): Int16Array {
  if (inputRate <= 0 || targetRate <= 0 || samples.length === 0) return new Int16Array(0);
  if (inputRate === targetRate) {
    const out = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
    }
    return out;
  }
  const ratio = inputRate / targetRate;
  const newLength = Math.max(1, Math.round(samples.length / ratio));
  const out = new Int16Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < newLength) {
    const nextOffsetBuffer = Math.min(samples.length, Math.round((offsetResult + 1) * ratio));
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i++) {
      accum += samples[i];
      count++;
    }
    const avg = count > 0 ? accum / count : 0;
    const clamped = Math.max(-1, Math.min(1, avg));
    out[offsetResult] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return out;
}

export function downsampleTo16k(samples: Float32Array, inputRate: number): Int16Array {
  return downsampleToRate(samples, inputRate, 16000);
}

export function int16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const len = binary.length - (binary.length % 2);
  const out = new Float32Array(len / 2);
  for (let i = 0; i < len; i += 2) {
    const lo = binary.charCodeAt(i);
    const hi = binary.charCodeAt(i + 1);
    let val = (hi << 8) | lo;
    if (val >= 0x8000) val -= 0x10000;
    out[i / 2] = val / 32768;
  }
  return out;
}

export function encodeWav16k(chunks: Float32Array[], inputSampleRate: number): Blob {
  let totalLen = 0;
  for (const c of chunks) totalLen += c.length;
  const merged = new Float32Array(totalLen);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.length;
  }

  const pcm = downsampleTo16k(merged, inputSampleRate);
  const sampleRate = 16000;
  const byteLength = 44 + pcm.length * 2;
  const buf = new ArrayBuffer(byteLength);
  const view = new DataView(buf);

  const writeStr = (pos: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(pos + i, str.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + pcm.length * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, pcm.length * 2, true);

  let pos = 44;
  for (let i = 0; i < pcm.length; i++) {
    view.setInt16(pos, pcm[i], true);
    pos += 2;
  }
  return new Blob([buf], { type: "audio/wav" });
}

/**
 * Gapless streaming PCM16 player for Native Realtime audio deltas.
 * flush() cancels every active & scheduled audio node in < 5 ms for clean voice barge-in.
 */
export class PcmStreamPlayer {
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private nextTime = 0;
  private activeSources = new Set<AudioBufferSourceNode>();
  private lastRms = 0;
  private muted = false;
  private idleWaiters: Array<() => void> = [];
  private outputPoll?: ReturnType<typeof setTimeout>;

  private cancelOutputPoll(): void {
    clearTimeout(this.outputPoll);
    this.outputPoll = undefined;
  }

  private observeOutput(ctx: AudioContext, startAt: number, onPlayback: (at: number) => void): void {
    if (this.muted || this.outputPoll !== undefined || typeof ctx.getOutputTimestamp !== "function") return;
    // Scheduling (and even onended) can precede device output. Wait for an output-clock
    // observation, then publish the observation time. A missing clock leaves timing blank.
    const deadline = performance.now() + 5000;
    const poll = () => {
      this.outputPoll = undefined;
      if (this.ctx !== ctx || this.muted || ctx.state === "closed" || performance.now() >= deadline) return;
      if (ctx.state === "running") {
        const stamp = ctx.getOutputTimestamp();
        if (stamp.contextTime !== undefined && stamp.contextTime >= startAt && stamp.performanceTime !== undefined) {
          onPlayback(stamp.performanceTime);
          return;
        }
      }
      this.outputPoll = setTimeout(poll, 8);
    };
    this.outputPoll = setTimeout(poll, 8);
  }

  private ensureContext(): AudioContext {
    if (!this.ctx || this.ctx.state === "closed") {
      this.ctx = new AudioContext();
      this.gain = this.ctx.createGain();
      this.gain.gain.value = this.muted ? 0 : 1;
      this.gain.connect(this.ctx.destination);
      this.nextTime = 0;
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => undefined);
    }
    return this.ctx;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) this.cancelOutputPoll();
    if (this.gain && this.ctx) {
      this.gain.gain.setValueAtTime(muted ? 0 : 1, this.ctx.currentTime);
    }
  }

  enqueueBase64(pcm16Base64: string, sampleRate = 24000, onPlayback?: (at: number) => void): void {
    if (!pcm16Base64 || !validVoiceRate(sampleRate)) return;
    let samples: Float32Array;
    try {
      samples = base64ToFloat32(pcm16Base64);
    } catch {
      return;
    }
    if (samples.length === 0) return;

    let sum = 0;
    for (let i = 0; i < samples.length; i += 4) sum += samples[i] * samples[i];
    this.lastRms = Math.min(1, Math.sqrt(sum / Math.max(1, samples.length / 4)) * 3.2);

    const ctx = this.ensureContext();
    const buffer = ctx.createBuffer(1, samples.length, sampleRate);
    buffer.getChannelData(0).set(samples);

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.gain!);

    const startAt = Math.max(ctx.currentTime + 0.012, this.nextTime);
    this.nextTime = startAt + buffer.duration;
    this.activeSources.add(src);

    src.onended = () => {
      this.activeSources.delete(src);
      if (this.activeSources.size === 0) {
        this.lastRms = 0;
        for (const resolve of this.idleWaiters.splice(0)) resolve();
      }
    };

    try {
      src.start(startAt);
      if (onPlayback) this.observeOutput(ctx, startAt, onPlayback);
    } catch {
      this.activeSources.delete(src);
    }
  }

  isPlaying(): boolean {
    return this.activeSources.size > 0;
  }

  getAmplitude(): number {
    return this.activeSources.size > 0 ? this.lastRms : 0;
  }

  waitIdle(): Promise<void> {
    if (this.activeSources.size === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  /** Instant (< 5ms) playback flush for voice barge-in. */
  flush(): void {
    this.cancelOutputPoll();
    for (const src of this.activeSources) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        /* ignore */
      }
    }
    this.activeSources.clear();
    this.nextTime = this.ctx ? this.ctx.currentTime : 0;
    this.lastRms = 0;
    for (const resolve of this.idleWaiters.splice(0)) resolve();
  }

  close(): void {
    this.flush();
    try {
      void this.ctx?.close();
    } catch {
      /* ignore */
    }
    this.ctx = null;
    this.gain = null;
  }
}

const WORKLET_CODE = `
class KivoMicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(2048);
    this.offset = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    let i = 0;
    while (i < ch.length) {
      const take = Math.min(ch.length - i, this.buf.length - this.offset);
      this.buf.set(ch.subarray(i, i + take), this.offset);
      this.offset += take;
      i += take;
      if (this.offset >= this.buf.length) {
        this.port.postMessage(this.buf.slice(0));
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('kivo-mic-capture', KivoMicProcessor);
`;

export interface MicVadCallbacks {
  onLevel: (rms: number) => void;
  onSpeechStart: () => void;
  onUtterance: (wav: Blob, speechEndAt: number, origin: "speech_end" | "ptt_release") => void;
  onVoicedFrame?: (at: number) => void;
  onRealtimeCommit?: (at: number) => void;
  onBargeIn?: () => void;
  onPcm16Chunk?: (pcm16Base64: string, sampleRate: number) => void;
  onError?: (err: string) => void;
}

export class MicVadSession {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private muteGain: GainNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;

  private muted = false;
  private paused = false;
  private playbackActive = false;
  private bargeInEnabled = true;
  private autoVad = true;
  private manualActive = false;
  private realtimeStreaming = false;
  private realtimeTargetRate = 16000;
  private resampler?: Pcm16Resampler;
  private captureVersion = 0;

  private speaking = false;
  private speechStartMs = 0;
  private lastVoiceMs = 0;
  private bargeInFramesMs = 0;
  private noiseFloor = 0.008;
  private preRoll: Float32Array[] = [];
  private captured: Float32Array[] = [];
  private sampleRate = 48000;

  private silenceHangMs = EOT_SILENCE_MS.balanced.baseMs;
  private readonly minSpeechMs = 280;
  private readonly maxSpeechMs = 16_000;

  constructor(private readonly cb: MicVadCallbacks) {}

  async start(): Promise<boolean> {
    const version = ++this.captureVersion;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
      if (version !== this.captureVersion) {
        stream.getTracks().forEach(track => track.stop());
        return false;
      }
      this.stream = stream;
      const ctx = new AudioContext();
      this.ctx = ctx;
      this.sampleRate = ctx.sampleRate || 48000;

      const source = ctx.createMediaStreamSource(stream);
      this.source = source;

      // Silent sink avoids audible loopback while keeping graph active across Chromium builds
      const muteGain = ctx.createGain();
      muteGain.gain.value = 0;
      muteGain.connect(ctx.destination);
      this.muteGain = muteGain;

      let workletReady = false;
      if (ctx.audioWorklet && typeof AudioWorkletNode !== "undefined") {
        const blobUrl = URL.createObjectURL(new Blob([WORKLET_CODE], { type: "application/javascript" }));
        try {
          await ctx.audioWorklet.addModule(blobUrl);
          if (version !== this.captureVersion) return false;
          const node = new AudioWorkletNode(ctx, "kivo-mic-capture");
          node.port.onmessage = (ev) => {
            if (version === this.captureVersion && ev.data instanceof Float32Array) this.handleFrame(ev.data);
          };
          source.connect(node);
          node.connect(muteGain);
          this.workletNode = node;
          workletReady = true;
        } catch {
          workletReady = false;
        } finally {
          URL.revokeObjectURL(blobUrl);
        }
      }

      if (version !== this.captureVersion) return false;
      if (!workletReady) {
        const processor = ctx.createScriptProcessor(2048, 1, 1);
        this.processor = processor;
        processor.onaudioprocess = (ev) => {
          if (version !== this.captureVersion) return;
          const input = ev.inputBuffer.getChannelData(0);
          const copy = new Float32Array(input.length);
          copy.set(input);
          this.handleFrame(copy);
        };
        source.connect(processor);
        processor.connect(muteGain);
      }

      return true;
    } catch (err) {
      if (version !== this.captureVersion) return false;
      this.stop();
      this.cb.onError?.(err instanceof Error ? err.message : "无法打开麦克风");
      return false;
    }
  }

  private handleFrame(frame: Float32Array): void {
    let sum = 0;
    for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
    const rms = Math.sqrt(sum / Math.max(1, frame.length));
    const frameMs = (frame.length / Math.max(8000, this.sampleRate)) * 1000;
    const now = performance.now();

    if (this.muted) {
      this.cb.onLevel(0);
      return;
    }

    // Full-duplex Barge-In Guard while assistant is speaking
    if (this.playbackActive && !this.manualActive) {
      this.cb.onLevel(rms * 0.6);
      if (!this.bargeInEnabled) {
        this.bargeInFramesMs = 0;
        return;
      }
      const bargeThreshold = Math.max(0.044, this.noiseFloor * 3.9);
      if (rms >= bargeThreshold) {
        this.bargeInFramesMs += frameMs;
        if (this.bargeInFramesMs >= 220) {
          this.bargeInFramesMs = 0;
          this.playbackActive = false;
          this.paused = false;
          this.cb.onBargeIn?.();
        }
      } else {
        this.bargeInFramesMs = Math.max(0, this.bargeInFramesMs - frameMs * 0.7);
      }
      return;
    }

    this.bargeInFramesMs = 0;
    this.cb.onLevel(this.paused && !this.manualActive ? 0 : rms);
    if (this.paused && !this.manualActive) return;

    // Stream raw PCM16 continuously when Realtime engine is active
    if (this.realtimeStreaming && (this.autoVad || this.manualActive)) {
      this.resampler ??= new Pcm16Resampler(this.sampleRate, this.realtimeTargetRate);
      const pcm = this.resampler.push(downsampleToRate(frame, this.sampleRate, this.sampleRate));
      if (pcm.length) this.cb.onPcm16Chunk?.(int16ToBase64(pcm), this.realtimeTargetRate);
      if (!this.speaking && rms >= Math.max(0.022, this.noiseFloor * 2.5)) {
        this.speaking = true;
        this.lastVoiceMs = now;
        this.cb.onSpeechStart();
      } else if (this.speaking && rms >= Math.max(0.016, this.noiseFloor * 1.9)) {
        this.lastVoiceMs = now;
      } else if (this.speaking && now - this.lastVoiceMs >= this.silenceHangMs) {
        this.speaking = false;
      }
      if (this.speaking && this.lastVoiceMs === now && !this.manualActive) this.cb.onVoicedFrame?.(now);
      return;
    }

    if (this.manualActive) {
      this.captured.push(frame);
      if (now - this.speechStartMs >= this.maxSpeechMs) {
        this.stopManual();
      }
      return;
    }

    if (!this.autoVad) return;

    const speechThreshold = Math.max(0.02, this.noiseFloor * 2.6);
    if (!this.speaking) {
      // Gently track ambient floor when quiet
      if (rms < speechThreshold) {
        this.noiseFloor = Math.max(0.004, Math.min(0.02, this.noiseFloor * 0.96 + rms * 0.04));
      }
      this.preRoll.push(frame);
      if (this.preRoll.length > 7) this.preRoll.shift();
      if (rms >= speechThreshold) {
        this.speaking = true;
        this.speechStartMs = now;
        this.lastVoiceMs = now;
        this.captured = [...this.preRoll];
        this.preRoll = [];
        this.cb.onSpeechStart();
      }
    } else {
      this.captured.push(frame);
      if (rms >= speechThreshold * 0.72) {
        this.lastVoiceMs = now;
      }
      const elapsed = now - this.speechStartMs;
      const silent = now - this.lastVoiceMs;
      if (silent >= this.silenceHangMs || elapsed >= this.maxSpeechMs) {
        const chunks = this.captured;
        this.captured = [];
        this.speaking = false;
        if (elapsed >= this.minSpeechMs && chunks.length > 0) {
          this.cb.onUtterance(encodeWav16k(chunks, this.sampleRate), this.lastVoiceMs, "speech_end");
        }
      }
    }
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (m) this.resetCapture();
  }

  setPaused(p: boolean): void {
    this.paused = p;
    if (p) this.resetCapture();
  }

  setPlaybackActive(active: boolean): void {
    this.playbackActive = active;
    if (active) {
      this.speaking = false;
      this.captured = [];
      this.bargeInFramesMs = 0;
    }
  }

  setBargeInEnabled(enabled: boolean): void {
    this.bargeInEnabled = enabled;
    if (!enabled) this.bargeInFramesMs = 0;
  }

  setRealtimeStreaming(enabled: boolean, targetSampleRate = 16000): void {
    this.realtimeStreaming = enabled;
    this.realtimeTargetRate = validVoiceRate(targetSampleRate) ? targetSampleRate : 16000;
    this.resetCapture();
  }

  setEotProfile(profile: VoiceEotProfile): void {
    this.silenceHangMs = EOT_SILENCE_MS[profile]?.baseMs ?? EOT_SILENCE_MS.balanced.baseMs;
  }

  setAutoVad(enabled: boolean): void {
    this.autoVad = enabled;
    if (!enabled && !this.manualActive) this.resetCapture();
  }

  startManual(): void {
    if (!this.stream || this.muted) return;
    this.playbackActive = false;
    this.paused = false;
    this.manualActive = true;
    this.speaking = true;
    this.speechStartMs = performance.now();
    this.captured = [...this.preRoll];
    this.preRoll = [];
    this.cb.onSpeechStart();
  }

  stopManual(): void {
    if (!this.manualActive) return;
    this.manualActive = false;
    this.speaking = false;
    const now = performance.now();
    if (this.realtimeStreaming) {
      this.cb.onRealtimeCommit?.(now);
      this.resampler = undefined;
      return;
    }
    const chunks = this.captured;
    this.captured = [];
    if (now - this.speechStartMs >= 200 && chunks.length > 0) {
      this.cb.onUtterance(encodeWav16k(chunks, this.sampleRate), now, "ptt_release");
    }
  }

  private resetCapture(): void {
    this.resampler = undefined;
    this.speaking = false;
    this.manualActive = false;
    this.captured = [];
    this.preRoll = [];
    this.bargeInFramesMs = 0;
  }

  stop(): void {
    this.captureVersion++;
    this.resetCapture();
    try {
      this.workletNode?.disconnect();
      this.processor?.disconnect();
      this.muteGain?.disconnect();
      this.source?.disconnect();
      void this.ctx?.close();
    } catch {
      /* ignore */
    }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.workletNode = null;
    this.processor = null;
    this.muteGain = null;
    this.source = null;
    this.ctx = null;
    this.stream = null;
  }
}
