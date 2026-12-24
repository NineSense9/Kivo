import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { VoiceConfig } from "@kivo/protocol";

const execFileAsync = promisify(execFile);

export type AsrConfig = NonNullable<VoiceConfig["asr"]>;
export type TtsConfig = NonNullable<VoiceConfig["tts"]>;

export interface TranscribeResult {
  text: string;
  provider: string;
  ms: number;
}

export interface SynthesizeResult {
  audio: Buffer;
  contentType: string;
  provider: string;
  ms: number;
}

export function buildTtsHttpRequest(
  text: string,
  tts: TtsConfig
): { url: string; headers: Record<string, string>; body: Record<string, unknown> } | null {
  if (!tts.endpoint?.trim()) return null;
  if (tts.provider === "browser-speech") return null;

  const base = tts.endpoint.trim().replace(/\/+$/, "");
  const url = base.endsWith("/audio/speech") || base.endsWith("/speech") ? base : `${base}/audio/speech`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (tts.apiKey?.trim()) {
    headers.Authorization = `Bearer ${tts.apiKey.trim()}`;
  }

  const defaultModel =
    tts.provider === "cosyvoice"
      ? "FunAudioLLM/CosyVoice2-0.5B"
      : tts.provider === "dashscope-tts"
        ? "cosyvoice-v2"
        : tts.provider === "kokoro-local"
          ? "kokoro"
          : "tts-1";

  const defaultVoice =
    tts.provider === "cosyvoice"
      ? "FunAudioLLM/CosyVoice2-0.5B:alex"
      : tts.provider === "dashscope-tts"
        ? "longxiaochun"
        : tts.provider === "kokoro-local"
          ? "zf_xiaoxiao"
          : "alloy";

  return {
    url,
    headers,
    body: {
      model: tts.model?.trim() || defaultModel,
      voice: tts.voice?.trim() || defaultVoice,
      input: text,
      response_format: "mp3",
      speed: typeof tts.speed === "number" && tts.speed > 0.5 && tts.speed < 2.0 ? tts.speed : 1.06,
    },
  };
}

export async function synthesizeSpeech(
  text: string,
  tts: TtsConfig | undefined,
  signal?: AbortSignal
): Promise<SynthesizeResult | null> {
  const clean = text.trim();
  if (!clean || !tts || tts.provider === "browser-speech") return null;

  const built = buildTtsHttpRequest(clean, tts);
  if (!built) return null;

  const started = Date.now();
  const timeoutSig = AbortSignal.timeout(20_000);
  const combinedSig = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
  const res = await fetch(built.url, {
    method: "POST",
    headers: built.headers,
    body: JSON.stringify(built.body),
    signal: combinedSig,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => `HTTP ${res.status}`);
    throw new Error(`TTS failed (${tts.provider}, HTTP ${res.status}): ${errText.slice(0, 180)}`);
  }

  const arr = await res.arrayBuffer();
  return {
    audio: Buffer.from(arr),
    contentType: res.headers.get("content-type") || "audio/mpeg",
    provider: tts.provider,
    ms: Date.now() - started,
  };
}

export function resolveAsrEndpoint(endpoint: string): string {
  const base = endpoint.trim().replace(/\/+$/, "");
  if (base.endsWith("/transcriptions") || base.endsWith("/audio/transcriptions")) return base;
  return `${base}/audio/transcriptions`;
}

async function transcribeWithWindowsSapi(wavBuffer: Buffer, language = "zh-CN"): Promise<TranscribeResult> {
  if (process.platform !== "win32") {
    throw new Error("Windows SAPI speech recognition is only available on Windows");
  }
  const started = Date.now();
  const tmpFile = path.join(os.tmpdir(), `kivo-asr-${crypto.randomUUID()}.wav`);
  await fsp.writeFile(tmpFile, wavBuffer);

  const safePath = tmpFile.replace(/'/g, "''");
  const safeLang = language.replace(/[^a-zA-Z0-9-]/g, "") || "zh-CN";
  const psScript = [
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    "Add-Type -AssemblyName System.Speech",
    "$installed = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()",
    "if ($installed.Count -eq 0) { Write-Error 'No Windows speech recognizer installed'; exit 2 }",
    `$match = $installed | Where-Object { $_.Culture.Name -ieq '${safeLang}' } | Select-Object -First 1`,
    "if (-not $match) { $match = $installed[0] }",
    "$rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine($match.Culture)",
    "$rec.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))",
    "$rec.InitialSilenceTimeout = [TimeSpan]::FromSeconds(2)",
    "$rec.BabbleTimeout = [TimeSpan]::FromSeconds(3)",
    "$rec.EndSilenceTimeout = [TimeSpan]::FromMilliseconds(600)",
    `$rec.SetInputToWaveFile('${safePath}')`,
    "$r = $rec.Recognize()",
    "$rec.Dispose()",
    "if ($null -ne $r -and $r.Text) { Write-Output $r.Text }",
  ].join("; ");

  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", psScript],
      { timeout: 15_000, windowsHide: true, encoding: "utf8" }
    );
    return {
      text: stdout.trim(),
      provider: "windows-sapi",
      ms: Date.now() - started,
    };
  } finally {
    await fsp.unlink(tmpFile).catch(() => undefined);
  }
}

export async function transcribeAudio(
  audioBuffer: Buffer,
  asr: AsrConfig | undefined,
  mimeType = "audio/wav"
): Promise<TranscribeResult> {
  const cfg: AsrConfig = asr ?? {
    provider: process.platform === "win32" ? "windows-sapi" : "browser-webspeech",
    language: "zh-CN",
  };

  if (
    (cfg.provider === "openai-whisper" || cfg.provider === "funasr-local" || cfg.provider === "dashscope-asr") &&
    cfg.endpoint?.trim()
  ) {
    const started = Date.now();
    const url = resolveAsrEndpoint(cfg.endpoint);
    const form = new FormData();
    const ext = mimeType.includes("webm") ? "webm" : mimeType.includes("mp3") ? "mp3" : "wav";
    const blob = new Blob([new Uint8Array(audioBuffer)], { type: mimeType });
    form.append("file", blob, `utterance.${ext}`);
    form.append("model", cfg.model?.trim() || "whisper-1");
    if (cfg.language) {
      form.append("language", cfg.language.split("-")[0]);
    }
    const headers: Record<string, string> = {};
    if (cfg.apiKey?.trim()) {
      headers.Authorization = `Bearer ${cfg.apiKey.trim()}`;
    }

    const res = await fetch(url, {
      method: "POST",
      headers,
      body: form,
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => `HTTP ${res.status}`);
      throw new Error(`ASR failed (${cfg.provider}, HTTP ${res.status}): ${errText.slice(0, 180)}`);
    }
    const contentType = res.headers.get("content-type") ?? "";
    let text = "";
    if (contentType.includes("application/json")) {
      const data = (await res.json()) as { text?: string };
      text = (data.text ?? "").trim();
    } else {
      text = (await res.text()).trim();
    }
    return { text, provider: cfg.provider, ms: Date.now() - started };
  }

  if (process.platform === "win32" && (cfg.provider === "windows-sapi" || cfg.provider === "browser-webspeech")) {
    return transcribeWithWindowsSapi(audioBuffer, cfg.language ?? "zh-CN");
  }

  throw new Error("未配置可用的云端语音转写服务（请在模型接入 → 语音通话引擎中配置 Whisper / SenseVoice / 本地 FunASR）");
}
