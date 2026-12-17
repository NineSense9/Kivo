/**
 * Pure WebAudio 16 kHz mono PCM WAV recorder with pre-roll RMS Voice Activity Detection (VAD).
 * Works natively inside Electron and standard browsers with zero external WASM or Google API keys.
 */

export function downsampleTo16k(samples: Float32Array, inputRate: number): Int16Array {
  if (inputRate <= 0) return new Int16Array(0);
  const targetRate = 16000;
  if (inputRate === targetRate) {
    const out = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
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
    out[offsetResult] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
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
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // Linear PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // Byte rate
  view.setUint16(32, 2, true); // Block align
  view.setUint16(34, 16, true); // Bits per sample
  writeStr(36, "data");
  view.setUint32(40, pcm.length * 2, true);

  let pos = 44;
  for (let i = 0; i < pcm.length; i++) {
    view.setInt16(pos, pcm[i], true);
    pos += 2;
  }
  return new Blob([buf], { type: "audio/wav" });
}

export interface MicVadCallbacks {
  onLevel: (rms: number) => void;
  onSpeechStart: () => void;
  onUtterance: (wav: Blob) => void;
  onError?: (err: string) => void;
}

export class MicVadSession {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;

  private muted = false;
  private paused = false;
  private autoVad = true;
  private manualActive = false;

  private speaking = false;
  private speechStartMs = 0;
  private lastVoiceMs = 0;
  private preRoll: Float32Array[] = [];
  private captured: Float32Array[] = [];
  private sampleRate = 48000;

  // Adaptive RMS threshold for speech detection
  private readonly speechThreshold = 0.024;
  private readonly silenceHangMs = 950;
  private readonly minSpeechMs = 300;
  private readonly maxSpeechMs = 15_000;

  constructor(private readonly cb: MicVadCallbacks) {}

  async start(): Promise<boolean> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
      this.stream = stream;
      const ctx = new AudioContext();
      this.ctx = ctx;
      this.sampleRate = ctx.sampleRate || 48000;

      const source = ctx.createMediaStreamSource(stream);
      this.source = source;
      const processor = ctx.createScriptProcessor(2048, 1, 1);
      this.processor = processor;

      processor.onaudioprocess = (ev) => {
        const input = ev.inputBuffer.getChannelData(0);
        let sum = 0;
        for (let i = 0; i < input.length; i++) sum += input[i] * input[i];
        const rms = Math.sqrt(sum / input.length);
        this.cb.onLevel(this.muted || this.paused ? 0 : rms);

        if (this.muted || (this.paused && !this.manualActive)) {
          return;
        }

        const copy = new Float32Array(input.length);
        copy.set(input);
        const now = Date.now();

        if (this.manualActive) {
          this.captured.push(copy);
          if (now - this.speechStartMs >= this.maxSpeechMs) {
            this.stopManual();
          }
          return;
        }

        if (!this.autoVad) return;

        if (!this.speaking) {
          this.preRoll.push(copy);
          if (this.preRoll.length > 7) this.preRoll.shift();
          if (rms >= this.speechThreshold) {
            this.speaking = true;
            this.speechStartMs = now;
            this.lastVoiceMs = now;
            this.captured = [...this.preRoll];
            this.preRoll = [];
            this.cb.onSpeechStart();
          }
        } else {
          this.captured.push(copy);
          if (rms >= this.speechThreshold * 0.72) {
            this.lastVoiceMs = now;
          }
          const elapsed = now - this.speechStartMs;
          const silent = now - this.lastVoiceMs;
          if (silent >= this.silenceHangMs || elapsed >= this.maxSpeechMs) {
            const chunks = this.captured;
            this.captured = [];
            this.speaking = false;
            if (elapsed >= this.minSpeechMs && chunks.length > 0) {
              this.cb.onUtterance(encodeWav16k(chunks, this.sampleRate));
            }
          }
        }
      };

      source.connect(processor);
      processor.connect(ctx.destination);
      return true;
    } catch (err) {
      this.cb.onError?.(err instanceof Error ? err.message : "无法打开麦克风");
      return false;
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

  setAutoVad(enabled: boolean): void {
    this.autoVad = enabled;
    if (!enabled && !this.manualActive) this.resetCapture();
  }

  startManual(): void {
    if (!this.stream || this.muted) return;
    this.manualActive = true;
    this.speaking = true;
    this.speechStartMs = Date.now();
    this.captured = [...this.preRoll];
    this.preRoll = [];
    this.cb.onSpeechStart();
  }

  stopManual(): void {
    if (!this.manualActive) return;
    this.manualActive = false;
    this.speaking = false;
    const chunks = this.captured;
    this.captured = [];
    if (Date.now() - this.speechStartMs >= 200 && chunks.length > 0) {
      this.cb.onUtterance(encodeWav16k(chunks, this.sampleRate));
    }
  }

  private resetCapture(): void {
    this.speaking = false;
    this.manualActive = false;
    this.captured = [];
    this.preRoll = [];
  }

  stop(): void {
    this.resetCapture();
    try {
      this.processor?.disconnect();
      this.source?.disconnect();
      void this.ctx?.close();
    } catch {
      /* ignore */
    }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.processor = null;
    this.source = null;
    this.ctx = null;
    this.stream = null;
  }
}
