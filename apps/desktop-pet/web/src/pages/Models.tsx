import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Cpu,
  Mic,
  Pencil,
  Plug,
  Plus,
  Radio,
  Save,
  ShieldCheck,
  Trash2,
  Volume2,
  Waves,
  X,
  Zap,
} from "lucide-react";
import { Empty, useToast } from "../components/ui";
import { PRESETS, PROTOCOLS, protocolLabel, useModelProfiles, type ModelProfile } from "../lib/models";
import { useKivo } from "../lib/store";

type VoiceMode = "auto" | "realtime" | "cascade";
type EotProfile = "fast" | "balanced" | "patient";
type RealtimeProvider = "qwen-omni-realtime" | "openai-realtime" | "gemini-live" | "custom-realtime";

const REALTIME_PRESETS: Array<{
  id: RealtimeProvider;
  label: string;
  badge?: string;
  endpoint: string;
  model: string;
  voice: string;
  hint: string;
}> = [
  {
    id: "qwen-omni-realtime",
    label: "阿里云百炼 Qwen3.8-Omni",
    badge: "国内直连",
    endpoint: "wss://dashscope.aliyuncs.com/api-ws/v1/realtime",
    model: "qwen3.8-omni-flash-realtime",
    voice: "Tina",
    hint: "阿里云百炼新一代全双工实时语音（若控制台分配了专属业务空间域名，替换上方 wss 地址即可）",
  },
  {
    id: "openai-realtime",
    label: "OpenAI Realtime",
    endpoint: "wss://api.openai.com/v1/realtime",
    model: "gpt-4o-realtime-preview",
    voice: "alloy",
    hint: "OpenAI 原生全双工实时语音 API",
  },
  {
    id: "gemini-live",
    label: "Gemini Live",
    endpoint:
      "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
    model: "gemini-2.5-flash-native-audio-preview-09-2025",
    voice: "Aoede",
    hint: "Google Gemini 双向原生音频流",
  },
  {
    id: "custom-realtime",
    label: "自定义 Realtime 代理",
    endpoint: "",
    model: "gpt-4o-realtime-preview",
    voice: "alloy",
    hint: "兼容 OpenAI Realtime WebSocket 协议的自建中转或代理",
  },
];

const ASR_PRESETS = [
  { id: "win", label: "Windows 离线中文（免 Key）", provider: "windows-sapi", endpoint: "", model: "" },
  { id: "sf", label: "硅基流动 SenseVoice", provider: "openai-whisper", endpoint: "https://api.siliconflow.cn/v1", model: "FunAudioLLM/SenseVoiceSmall" },
  { id: "groq", label: "Groq Whisper Turbo", provider: "openai-whisper", endpoint: "https://api.groq.com/openai/v1", model: "whisper-large-v3-turbo" },
  { id: "ds", label: "阿里云百炼 ASR", provider: "dashscope-asr", endpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "paraformer-realtime-v2" },
  { id: "oai", label: "OpenAI Whisper", provider: "openai-whisper", endpoint: "https://api.openai.com/v1", model: "whisper-1" },
  { id: "local", label: "本地 Whisper / FunASR", provider: "funasr-local", endpoint: "http://127.0.0.1:8080/v1", model: "whisper-1" },
];

const TTS_PRESETS = [
  { id: "sys", label: "系统内置语音（免 Key）", provider: "browser-speech", endpoint: "", model: "", voice: "zh-CN" },
  { id: "sf", label: "硅基流动 CosyVoice2", provider: "cosyvoice", endpoint: "https://api.siliconflow.cn/v1", model: "FunAudioLLM/CosyVoice2-0.5B", voice: "FunAudioLLM/CosyVoice2-0.5B:anna" },
  { id: "ds", label: "阿里云百炼 CosyVoice", provider: "dashscope-tts", endpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "cosyvoice-v2", voice: "longxiaochun_v2" },
  { id: "oai", label: "OpenAI Neural TTS", provider: "openai-tts", endpoint: "https://api.openai.com/v1", model: "tts-1", voice: "alloy" },
  { id: "kokoro", label: "本地 Kokoro-FastAPI", provider: "kokoro-local", endpoint: "http://127.0.0.1:8880/v1", model: "kokoro", voice: "zf_xiaoxiao" },
];

function inferProviderId(baseUrl: string, protocol: string): string {
  const u = baseUrl.toLowerCase();
  if (u.includes("deepseek")) return "deepseek";
  if (u.includes("dashscope") || u.includes("aliyuncs")) return "qwen";
  if (u.includes("moonshot")) return "kimi";
  if (u.includes("bigmodel")) return "glm";
  if (u.includes("volces")) return "doubao";
  if (u.includes("api.openai.com")) return "openai";
  if (u.includes("anthropic")) return "anthropic";
  if (u.includes("generativelanguage")) return "gemini";
  if (u.includes("openrouter")) return "openrouter";
  if (protocol === "ollama-native" || u.includes("11434")) return "ollama";
  return "custom";
}

function Logo({ name, color }: { name: string; color: string }) {
  const light = ["#e5e7eb", "#e9edf5"].includes(color);
  return (
    <span className="provider-logo" style={{ background: color, color: light ? "#111" : "#fff" }}>
      {name.slice(0, 1)}
    </span>
  );
}

export function Models() {
  const { profiles, activeId, upsert, remove, setActive } = useModelProfiles();
  const { applyModel, testModel, llmProfile, voiceProfile, saveVoiceEngines, testRealtimeVoice, fetchTtsAudio, link } =
    useKivo();
  const [editing, setEditing] = useState<ModelProfile | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, string>>({});
  const [toast, showToast] = useToast();

  const [voiceMode, setVoiceMode] = useState<VoiceMode>("auto");
  const [autoFallback, setAutoFallback] = useState(true);
  const [eotProfile, setEotProfile] = useState<EotProfile>("balanced");
  const [voiceDirty, setVoiceDirty] = useState(false);
  const voiceDirtyRef = useRef(false);
  const lastVoiceFpRef = useRef("");
  const lastLlmFpRef = useRef("");

  const markVoiceDirty = () => {
    voiceDirtyRef.current = true;
    setVoiceDirty(true);
  };

  const [rt, setRt] = useState<{
    provider: RealtimeProvider;
    endpoint: string;
    model: string;
    voice: string;
    apiKey: string;
  }>({
    provider: "qwen-omni-realtime",
    endpoint: REALTIME_PRESETS[0].endpoint,
    model: REALTIME_PRESETS[0].model,
    voice: REALTIME_PRESETS[0].voice,
    apiKey: "",
  });
  const [testingRt, setTestingRt] = useState(false);
  const [rtTestMsg, setRtTestMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [asr, setAsr] = useState({ provider: "windows-sapi", endpoint: "", model: "", apiKey: "", language: "zh-CN" });
  const [tts, setTts] = useState({
    provider: "browser-speech",
    endpoint: "",
    model: "",
    voice: "zh-CN",
    apiKey: "",
    speed: 1.06,
  });
  const [testingTts, setTestingTts] = useState(false);
  const [savingVoice, setSavingVoice] = useState(false);

  const applyServerVoiceProfile = (vp: NonNullable<typeof voiceProfile>, clearSecrets = false) => {
    if (vp.mode) setVoiceMode(vp.mode);
    if (vp.autoFallback !== undefined) setAutoFallback(vp.autoFallback);
    if (vp.eotProfile) setEotProfile(vp.eotProfile);

    const rtProvider = (vp.realtimeProvider ?? "qwen-omni-realtime") as RealtimeProvider;
    const rtPreset = REALTIME_PRESETS.find((x) => x.id === rtProvider) ?? REALTIME_PRESETS[0];
    setRt((cur) => ({
      provider: rtProvider,
      endpoint: vp.realtimeEndpoint || rtPreset.endpoint,
      model: vp.realtimeModel || rtPreset.model,
      voice: vp.realtimeVoice || rtPreset.voice,
      apiKey: clearSecrets ? "" : cur.apiKey,
    }));

    setAsr((cur) => ({
      provider: vp.asrProvider || cur.provider,
      endpoint: vp.asrEndpoint ?? "",
      model: vp.asrModel ?? "",
      language: vp.asrLanguage || "zh-CN",
      apiKey: clearSecrets ? "" : cur.apiKey,
    }));
    setTts((cur) => ({
      provider: vp.ttsProvider || cur.provider,
      endpoint: vp.ttsEndpoint ?? "",
      model: vp.ttsModel ?? "",
      voice: vp.ttsVoice || "zh-CN",
      speed: vp.ttsSpeed ?? 1.06,
      apiKey: clearSecrets ? "" : cur.apiKey,
    }));
  };

  useEffect(() => {
    if (!voiceProfile) return;
    const fp = JSON.stringify(voiceProfile);
    // Never overwrite unsaved user edits on routine cluster_snapshot heartbeats
    if (fp === lastVoiceFpRef.current) return;
    if (lastVoiceFpRef.current && voiceDirtyRef.current) return;
    lastVoiceFpRef.current = fp;
    applyServerVoiceProfile(voiceProfile);
  }, [voiceProfile]);

  const discardVoiceDraft = () => {
    voiceDirtyRef.current = false;
    setVoiceDirty(false);
    if (voiceProfile) {
      lastVoiceFpRef.current = JSON.stringify(voiceProfile);
      applyServerVoiceProfile(voiceProfile, true);
    }
  };

  const saveVoice = async () => {
    if (savingVoice) return;
    setSavingVoice(true);
    try {
      const ok = await saveVoiceEngines({
        mode: voiceMode,
        autoFallback,
        eotProfile,
        bargeInEnabled: true,
        realtime: {
          provider: rt.provider,
          endpoint: rt.endpoint.trim() || undefined,
          model: rt.model.trim() || undefined,
          voice: rt.voice.trim() || undefined,
          ...(rt.apiKey.trim() ? { apiKey: rt.apiKey.trim() } : {}),
        },
        asr: {
          provider: asr.provider,
          endpoint: asr.endpoint.trim() || undefined,
          model: asr.model.trim() || undefined,
          language: asr.language || "zh-CN",
          ...(asr.apiKey.trim() ? { apiKey: asr.apiKey.trim() } : {}),
        },
        tts: {
          provider: tts.provider,
          endpoint: tts.endpoint.trim() || undefined,
          model: tts.model.trim() || undefined,
          voice: tts.voice.trim() || "zh-CN",
          speed: tts.speed,
          ...(tts.apiKey.trim() ? { apiKey: tts.apiKey.trim() } : {}),
        },
      });
      if (ok) {
        voiceDirtyRef.current = false;
        setVoiceDirty(false);
        setRt((cur) => ({ ...cur, apiKey: "" }));
        setAsr((cur) => ({ ...cur, apiKey: "" }));
        setTts((cur) => ({ ...cur, apiKey: "" }));
      }
      showToast(ok ? "双引擎语音配置已保存并同步至关联设备 ✓" : "保存失败（请确认本地控制面已连接）");
    } finally {
      setSavingVoice(false);
    }
  };

  const runTestRealtime = async () => {
    setTestingRt(true);
    setRtTestMsg(null);
    try {
      const r = await testRealtimeVoice({
        provider: rt.provider,
        endpoint: rt.endpoint.trim() || undefined,
        model: rt.model.trim() || undefined,
        voice: rt.voice.trim() || undefined,
        ...(rt.apiKey.trim() ? { apiKey: rt.apiKey.trim() } : {}),
      });
      setRtTestMsg(
        r.ok
          ? { ok: true, text: `握手成功 · ${r.model ?? rt.model} · ${r.handshakeMs ?? "—"}ms` }
          : { ok: false, text: r.error ?? "握手失败，请检查地址与 API Key" },
      );
    } finally {
      setTestingRt(false);
    }
  };

  const testVoiceTts = async () => {
    setTestingTts(true);
    try {
      await saveVoice();
      if (tts.provider === "browser-speech") {
        if ("speechSynthesis" in window) {
          window.speechSynthesis.cancel();
          const u = new SpeechSynthesisUtterance("你好，我是 Kivo，当前使用系统内置语音播报。");
          u.lang = "zh-CN";
          u.rate = tts.speed;
          window.speechSynthesis.speak(u);
          showToast("已通过系统语音试听");
        }
      } else {
        const blob = await fetchTtsAudio("你好，我是 Kivo，云端神经语音声带已就绪。");
        if (blob && blob.size > 64) {
          const url = URL.createObjectURL(blob);
          const audio = new Audio(url);
          audio.onended = () => URL.revokeObjectURL(url);
          await audio.play();
          showToast("神经语音试听成功 ✓");
        } else {
          showToast("TTS 未返回音频，请检查 Endpoint / API Key");
        }
      }
    } finally {
      setTestingTts(false);
    }
  };

  // Auto-sync a clean card from Cloud's persisted config when local browser storage doesn't have it yet
  useEffect(() => {
    if (!llmProfile || (!llmProfile.hasKey && llmProfile.protocol !== "ollama-native")) return;
    const fp = JSON.stringify(llmProfile);
    if (fp === lastLlmFpRef.current) return;
    lastLlmFpRef.current = fp;
    const match = profiles.find(
      (p) => p.protocol === llmProfile.protocol && p.baseUrl === llmProfile.baseUrl && p.model === llmProfile.model,
    );
    if (match) {
      if (activeId !== match.id) setActive(match.id);
      return;
    }
    const provider = inferProviderId(llmProfile.baseUrl, llmProfile.protocol);
    const preset = PRESETS.find((x) => x.id === provider);
    const synced: ModelProfile = {
      id: `cloud-${provider}-${llmProfile.model}`,
      name: preset?.name ?? "云端模型",
      provider,
      protocol: llmProfile.protocol,
      baseUrl: llmProfile.baseUrl,
      model: llmProfile.model,
      apiKey: "",
    };
    upsert(synced);
    setActive(synced.id);
  }, [llmProfile, profiles, activeId, upsert, setActive]);

  const activate = async (p: ModelProfile) => {
    setActive(p.id);
    const ok = await applyModel(p);
    showToast(ok ? `已切换到 ${p.name || p.model} · ${p.model}` : "已设为默认（云端未连接，连接后自动生效）");
  };

  const runTest = async (p: ModelProfile) => {
    setTesting(p.id);
    const r = await testModel(p);
    setResults((x) => ({
      ...x,
      [p.id]: r.ok ? `✓ 首字 ${r.firstTokenMs ?? "—"}ms · “${(r.sample ?? "").slice(0, 24)}”` : `✗ ${r.error ?? "失败"}`,
    }));
    setTesting(null);
  };

  return (
    <div className="page-inner">
      <div className="page-head">
        <div>
          <div className="page-title">模型与语音接入</div>
          <div className="page-desc">
            自带 API Key，任意模型、任意协议；语音通话采用全云端双引擎（原生 Realtime + 通用云端级联自动兜底），保持安装包轻巧。
          </div>
        </div>
        <div className="page-actions">
          <button
            className="btn primary"
            onClick={() =>
              setEditing({
                id: `m${Date.now()}`,
                name: "",
                provider: PRESETS[0].id,
                protocol: PRESETS[0].protocol,
                baseUrl: PRESETS[0].baseUrl,
                model: PRESETS[0].model,
                apiKey: "",
              })
            }
          >
            <Plus />
            添加模型
          </button>
        </div>
      </div>

      {llmProfile && (
        <div className="banner info">
          <Plug />
          <span className="grow">
            云端当前大脑：<b>{llmProfile.model}</b> · {protocolLabel(llmProfile.protocol)} · {llmProfile.baseUrl}
            {llmProfile.hasKey
              ? `（已持久化 Key${llmProfile.keyHint ? ` ${llmProfile.keyHint}` : ""}）`
              : llmProfile.protocol !== "ollama-native"
                ? "（缺少 API Key）"
                : "（本地免 Key）"}
          </span>
        </div>
      )}
      {link.cloud !== "online" && (
        <div className="banner">
          <Plug />
          <span className="grow">本地控制面暂未连接：模型配置会先保存在本机，服务就绪后点「设为当前」即可生效并自动同步至关联设备。</span>
        </div>
      )}

      {profiles.length === 0 ? (
        <div className="card">
          <Empty icon={<Cpu style={{ width: 38, height: 38, color: "var(--text-2)" }} />} title="还没有添加模型">
            支持 OpenAI Chat 兼容、OpenAI Responses、Anthropic Messages、Gemini 原生、Ollama 本地五种协议。
          </Empty>
        </div>
      ) : (
        <div className="grid g-3">
          {profiles.map((p) => {
            const preset = PRESETS.find((x) => x.id === p.provider) ?? PRESETS[PRESETS.length - 1];
            const isActive = p.id === activeId;
            const isCloudMatched = Boolean(
              llmProfile &&
                llmProfile.hasKey &&
                llmProfile.protocol === p.protocol &&
                llmProfile.baseUrl === p.baseUrl &&
                llmProfile.model === p.model,
            );
            const keyBadge = p.apiKey
              ? "Key 已填写"
              : isCloudMatched
                ? `云端已保存 Key${llmProfile?.keyHint ? ` (${llmProfile.keyHint})` : ""}`
                : p.protocol === "ollama-native"
                  ? "免 Key"
                  : "未填 Key";
            return (
              <div key={p.id} className={`card model-card${isActive ? " active" : ""}`}>
                <div className="hstack" style={{ gap: 12 }}>
                  <Logo name={preset.name} color={preset.color} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="hstack" style={{ gap: 8 }}>
                      <span style={{ fontWeight: 800 }} className="truncate">
                        {p.name || preset.name}
                      </span>
                      {isActive && (
                        <span className="pill sm ok">
                          <CheckCircle2 style={{ width: 12, height: 12 }} />
                          当前
                        </span>
                      )}
                    </div>
                    <div className="mono muted truncate" style={{ fontSize: 12 }}>
                      {p.model}
                    </div>
                  </div>
                </div>
                <div className="hstack" style={{ gap: 6, flexWrap: "wrap" }}>
                  <span className="tag">{protocolLabel(p.protocol)}</span>
                  <span className="tag">{keyBadge}</span>
                </div>
                <div className="mono dim truncate" style={{ fontSize: 11.5 }}>
                  {p.baseUrl}
                </div>
                {results[p.id] && (
                  <div style={{ fontSize: 12, color: results[p.id].startsWith("✓") ? "var(--ok)" : "var(--err)" }}>
                    {results[p.id]}
                  </div>
                )}
                <div className="hstack" style={{ gap: 6 }}>
                  {!isActive && (
                    <button className="btn sm primary" onClick={() => void activate(p)}>
                      设为当前
                    </button>
                  )}
                  <button className="btn sm" disabled={testing === p.id} onClick={() => void runTest(p)}>
                    <Zap />
                    {testing === p.id ? "测试中…" : "测试"}
                  </button>
                  <span style={{ flex: 1 }} />
                  <button className="btn sm ghost icon" onClick={() => setEditing(p)} title="编辑">
                    <Pencil />
                  </button>
                  <button className="btn sm ghost icon" onClick={() => remove(p.id)} title="删除">
                    <Trash2 />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Dual-Engine Cloud Voice Studio */}
      <div className="card" style={{ marginTop: 18 }}>
        <div className="card-head">
          <div className="card-title">
            <Waves />
            云端双引擎实时语音通话
            <span className="tag">零本地大模型臃肿</span>
          </div>
          <div className="hstack" style={{ gap: 8 }}>
            {voiceDirty && (
              <>
                <span className="pill sm warn">有未保存改动</span>
                <button className="btn sm ghost" disabled={savingVoice} onClick={discardVoiceDraft}>
                  撤销改动
                </button>
              </>
            )}
            <button
              className="btn sm"
              disabled={testingTts || link.cloud !== "online"}
              onClick={() => void testVoiceTts()}
            >
              <Volume2 />
              {testingTts ? "合成中…" : "试听声带"}
            </button>
            <button className="btn sm primary" disabled={savingVoice || link.cloud !== "online"} onClick={() => void saveVoice()}>
              <Save />
              {savingVoice ? "保存中…" : "保存语音配置"}
            </button>
          </div>
        </div>

        <div className="card-pad stack" style={{ gap: 16 }}>
          {/* 3-Way Voice Mode Selector */}
          <div className="voice-mode-grid">
            <button
              className={`voice-mode-card${voiceMode === "auto" ? " on" : ""}`}
              onClick={() => {
                markVoiceDirty();
                setVoiceMode("auto");
              }}
            >
              <strong>
                <Waves style={{ width: 14, height: 14, color: "var(--ok)" }} />
                自动双引擎（推荐）
              </strong>
              <small>优先原生 Realtime 极速通话；未配置、欠费或断线时无缝自动切换至全云端级联。</small>
            </button>
            <button
              className={`voice-mode-card${voiceMode === "realtime" ? " on" : ""}`}
              onClick={() => {
                markVoiceDirty();
                setVoiceMode("realtime");
              }}
            >
              <strong>
                <Zap style={{ width: 14, height: 14, color: "#60a5fa" }} />
                原生 Realtime 实时语音
              </strong>
              <small>端到端 WebSocket 语音直连，支持 Qwen-Omni、OpenAI Realtime 与 Gemini Live。</small>
            </button>
            <button
              className={`voice-mode-card${voiceMode === "cascade" ? " on" : ""}`}
              onClick={() => {
                markVoiceDirty();
                setVoiceMode("cascade");
              }}
            >
              <strong>
                <Radio style={{ width: 14, height: 14, color: "#3fd6b5" }} />
                通用全云端级联
              </strong>
              <small>任意大模型 + 云端高精度 ASR/TTS，流式逐句合成播报，无需 Realtime 渠道。</small>
            </button>
          </div>

          {/* Interactive Policy Bar: Semantic EoT + Full-duplex Barge-In + Auto Failover */}
          <div className="voice-policy-bar">
            <div className="hstack" style={{ gap: 8, flexWrap: "wrap" }}>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text-1)" }}>语义判停容忍度</span>
              <div className="chips">
                {(
                  [
                    { id: "fast", label: "极速 0.65s" },
                    { id: "balanced", label: "平衡 1.0s" },
                    { id: "patient", label: "从容 1.45s" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    className={`chip${eotProfile === opt.id ? " on" : ""}`}
                    onClick={() => {
                      markVoiceDirty();
                      setEotProfile(opt.id);
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="hstack" style={{ gap: 12, flexWrap: "wrap" }}>
              <label className="hstack" style={{ gap: 6, fontSize: 12.5, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={autoFallback}
                  onChange={(e) => {
                    markVoiceDirty();
                    setAutoFallback(e.target.checked);
                  }}
                />
                Realtime 不可用时自动降级
              </label>
            </div>
          </div>

          {/* Primary Engine: Native Realtime API */}
          <div className={`voice-engine-panel${voiceMode === "cascade" ? " is-dim" : ""}`}>
            <div className="hstack" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
              <div className="hstack" style={{ gap: 8 }}>
                <Waves style={{ width: 15, height: 15, color: "var(--ok)" }} />
                <span style={{ fontWeight: 700, fontSize: 13.5 }}>主引擎 · 原生 Realtime 实时语音（WebSocket）</span>
                {voiceProfile?.hasRealtimeKey && (
                  <span className="tag">Key {voiceProfile.realtimeKeyHint}</span>
                )}
              </div>
              <button
                className="btn sm"
                disabled={testingRt || link.cloud !== "online"}
                onClick={() => void runTestRealtime()}
              >
                <Zap />
                {testingRt ? "握手中…" : "测试 Realtime 握手"}
              </button>
            </div>

            <div className="chips">
              {REALTIME_PRESETS.map((pr) => (
                <button
                  key={pr.id}
                  className={`chip${rt.provider === pr.id ? " on" : ""}`}
                  title={pr.hint}
                  onClick={() => {
                    markVoiceDirty();
                    setRt((cur) => ({
                      ...cur,
                      provider: pr.id,
                      endpoint: pr.endpoint || cur.endpoint,
                      model: pr.model,
                      voice: pr.voice,
                    }));
                  }}
                >
                  {pr.label}
                  {pr.badge ? ` · ${pr.badge}` : ""}
                </button>
              ))}
            </div>

            <div className="grid g-2" style={{ gap: 8 }}>
              <input
                className="input mono"
                placeholder="WebSocket 地址（wss://...）"
                value={rt.endpoint}
                onChange={(e) => {
                  markVoiceDirty();
                  setRt((x) => ({ ...x, endpoint: e.target.value }));
                }}
              />
              <input
                className="input mono"
                type="password"
                placeholder={voiceProfile?.hasRealtimeKey ? "留空保留云端已存 Realtime Key" : "Realtime API Key"}
                value={rt.apiKey}
                onChange={(e) => {
                  markVoiceDirty();
                  setRt((x) => ({ ...x, apiKey: e.target.value }));
                }}
              />
            </div>
            <div className="grid g-2" style={{ gap: 8 }}>
              <input
                className="input mono"
                placeholder="模型名（如 qwen3.8-omni-flash-realtime）"
                value={rt.model}
                onChange={(e) => {
                  markVoiceDirty();
                  setRt((x) => ({ ...x, model: e.target.value }));
                }}
              />
              <input
                className="input mono"
                placeholder="音色（如 Tina / Cherry / Chelsie / alloy）"
                value={rt.voice}
                onChange={(e) => {
                  markVoiceDirty();
                  setRt((x) => ({ ...x, voice: e.target.value }));
                }}
              />
            </div>
            {rt.provider === "qwen-omni-realtime" && (
              <div className="muted" style={{ fontSize: 12, lineHeight: 1.5 }}>
                百炼提示：新版 <code>qwen3.8-omni-flash-realtime</code> 若控制台提供了业务空间域名（<code>wss://&lt;WorkspaceId&gt;.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime</code>），直接贴入上方地址栏即可；默认音色 <code>Tina</code>（旧版 <code>qwen-omni-turbo-realtime</code> 用 <code>Chelsie</code>）。
              </div>
            )}

            {rtTestMsg && (
              <div style={{ fontSize: 12.5, color: rtTestMsg.ok ? "var(--ok)" : "var(--err)", fontWeight: 600 }}>
                {rtTestMsg.ok ? "✓ " : "✗ "}
                {rtTestMsg.text}
              </div>
            )}
          </div>

          {/* Universal Fallback Engine: Cloud Cascade (ASR + Any LLM + Neural TTS) */}
          <div className="voice-engine-panel">
            <div className="hstack" style={{ gap: 8 }}>
              <ShieldCheck style={{ width: 15, height: 15, color: "#60a5fa" }} />
              <span style={{ fontWeight: 700, fontSize: 13.5 }}>通用兜底引擎 · 全云端级联（ASR 听觉 + 上方任意模型 + 神经 TTS 声带）</span>
            </div>

            <div className="grid g-2" style={{ gap: 18 }}>
              <div className="stack" style={{ gap: 10 }}>
                <div className="hstack" style={{ gap: 8 }}>
                  <Mic style={{ width: 14, height: 14, color: "#60a5fa" }} />
                  <span style={{ fontWeight: 700, fontSize: 13 }}>语音识别（ASR · 听你说话）</span>
                  {voiceProfile?.hasAsrKey && <span className="tag">Key {voiceProfile.asrKeyHint}</span>}
                </div>
                <div className="chips">
                  {ASR_PRESETS.map((pr) => (
                    <button
                      key={pr.id}
                      className={`chip${asr.provider === pr.provider && asr.endpoint === pr.endpoint ? " on" : ""}`}
                      onClick={() => {
                        markVoiceDirty();
                        setAsr((x) => ({ ...x, provider: pr.provider, endpoint: pr.endpoint, model: pr.model }));
                      }}
                    >
                      {pr.label}
                    </button>
                  ))}
                </div>
                {asr.provider !== "windows-sapi" && asr.provider !== "browser-webspeech" ? (
                  <div className="stack" style={{ gap: 8 }}>
                    <input
                      className="input mono"
                      placeholder="Base URL（例如 https://api.siliconflow.cn/v1）"
                      value={asr.endpoint}
                      onChange={(e) => {
                        markVoiceDirty();
                        setAsr((x) => ({ ...x, endpoint: e.target.value }));
                      }}
                    />
                    <div className="grid g-2" style={{ gap: 8 }}>
                      <input
                        className="input mono"
                        placeholder="模型名（如 FunAudioLLM/SenseVoiceSmall）"
                        value={asr.model}
                        onChange={(e) => {
                          markVoiceDirty();
                          setAsr((x) => ({ ...x, model: e.target.value }));
                        }}
                      />
                      <input
                        className="input mono"
                        type="password"
                        placeholder={voiceProfile?.hasAsrKey ? "留空保留云端已存 Key" : "API Key（本地可留空）"}
                        value={asr.apiKey}
                        onChange={(e) => {
                          markVoiceDirty();
                          setAsr((x) => ({ ...x, apiKey: e.target.value }));
                        }}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.6 }}>
                    默认使用 Windows 原生离线中文识别（免 Key、零费用）；需要更高识别率与降噪表现时，一键切换到硅基流动 SenseVoice、阿里云百炼或 Groq Whisper。
                  </div>
                )}
              </div>

              <div className="stack" style={{ gap: 10 }}>
                <div className="hstack" style={{ gap: 8 }}>
                  <Volume2 style={{ width: 14, height: 14, color: "#3fd6b5" }} />
                  <span style={{ fontWeight: 700, fontSize: 13 }}>语音合成（TTS · Kivo 说话声带）</span>
                  {voiceProfile?.hasTtsKey && <span className="tag">Key {voiceProfile.ttsKeyHint}</span>}
                </div>
                <div className="chips">
                  {TTS_PRESETS.map((pr) => (
                    <button
                      key={pr.id}
                      className={`chip${tts.provider === pr.provider && tts.endpoint === pr.endpoint ? " on" : ""}`}
                      onClick={() => {
                        markVoiceDirty();
                        setTts((x) => ({
                          ...x,
                          provider: pr.provider,
                          endpoint: pr.endpoint,
                          model: pr.model,
                          voice: pr.voice,
                        }));
                      }}
                    >
                      {pr.label}
                    </button>
                  ))}
                </div>
                {tts.provider !== "browser-speech" ? (
                  <div className="stack" style={{ gap: 8 }}>
                    <input
                      className="input mono"
                      placeholder="Base URL（例如 https://api.siliconflow.cn/v1）"
                      value={tts.endpoint}
                      onChange={(e) => {
                        markVoiceDirty();
                        setTts((x) => ({ ...x, endpoint: e.target.value }));
                      }}
                    />
                    <div className="grid g-2" style={{ gap: 8 }}>
                      <input
                        className="input mono"
                        placeholder="模型名（如 FunAudioLLM/CosyVoice2-0.5B）"
                        value={tts.model}
                        onChange={(e) => {
                          markVoiceDirty();
                          setTts((x) => ({ ...x, model: e.target.value }));
                        }}
                      />
                      <input
                        className="input mono"
                        placeholder="音色 Voice ID"
                        value={tts.voice}
                        onChange={(e) => {
                          markVoiceDirty();
                          setTts((x) => ({ ...x, voice: e.target.value }));
                        }}
                      />
                    </div>
                    <input
                      className="input mono"
                      type="password"
                      placeholder={voiceProfile?.hasTtsKey ? "留空保留云端已存 Key" : "API Key（本地可留空）"}
                      value={tts.apiKey}
                      onChange={(e) => {
                        markVoiceDirty();
                        setTts((x) => ({ ...x, apiKey: e.target.value }));
                      }}
                    />
                  </div>
                ) : (
                  <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.6 }}>
                    当前使用零延迟系统内置语音（免 Key）；接入硅基流动 CosyVoice2、阿里云百炼 CosyVoice 或 OpenAI TTS 后，通话中会自动逐句预取流式神经音色，失败自动兜底。
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {editing && (
        <ModelEditor
          initial={editing}
          onClose={() => setEditing(null)}
          onSave={async (p, makeActive) => {
            upsert(p);
            setEditing(null);
            if (makeActive) {
              setActive(p.id);
              const ok = await applyModel(p);
              showToast(ok ? `已保存并启用 ${p.name || p.model}（重启自动生效）` : "已保存到本地（云端未连接）");
            } else {
              showToast("已保存");
            }
          }}
        />
      )}
      {toast}
    </div>
  );
}

function ModelEditor({
  initial,
  onClose,
  onSave,
}: {
  initial: ModelProfile;
  onClose: () => void;
  onSave: (p: ModelProfile, makeActive: boolean) => void | Promise<void>;
}) {
  const [p, setP] = useState<ModelProfile>(initial);
  const set = (patch: Partial<ModelProfile>) => setP((x) => ({ ...x, ...patch }));
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="modal-title">{initial.name ? "编辑模型" : "添加模型"}</div>
          <button className="btn ghost icon sm" onClick={onClose}>
            <X />
          </button>
        </div>
        <div className="modal-body stack">
          <div className="field">
            <div className="field-label">选择服务商（自动填好协议与地址）</div>
            <div className="preset-grid">
              {PRESETS.map((pr) => (
                <button
                  key={pr.id}
                  className={`preset${p.provider === pr.id ? " on" : ""}`}
                  onClick={() =>
                    set({ provider: pr.id, protocol: pr.protocol, baseUrl: pr.baseUrl, model: pr.model, name: p.name || "" })
                  }
                  title={pr.hint}
                >
                  <Logo name={pr.name} color={pr.color} />
                  {pr.name}
                </button>
              ))}
            </div>
          </div>
          <div className="grid g-2">
            <div className="field">
              <div className="field-label">显示名称</div>
              <input
                className="input"
                placeholder={PRESETS.find((x) => x.id === p.provider)?.name}
                value={p.name}
                onChange={(e) => set({ name: e.target.value })}
              />
            </div>
            <div className="field">
              <div className="field-label">接口协议</div>
              <select
                className="select"
                value={p.protocol}
                onChange={(e) => set({ protocol: e.target.value as ModelProfile["protocol"] })}
              >
                {PROTOCOLS.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="field">
            <div className="field-label">Base URL</div>
            <input className="input mono" value={p.baseUrl} onChange={(e) => set({ baseUrl: e.target.value })} />
            <div className="field-hint">{PROTOCOLS.find((x) => x.id === p.protocol)?.desc}</div>
          </div>
          <div className="grid g-2">
            <div className="field">
              <div className="field-label">模型名称</div>
              <input className="input mono" placeholder="deepseek-chat" value={p.model} onChange={(e) => set({ model: e.target.value })} />
            </div>
            <div className="field">
              <div className="field-label">API Key</div>
              <input
                className="input mono"
                type="password"
                placeholder={p.protocol === "ollama-native" ? "本地模型可留空" : "sk-…"}
                value={p.apiKey ?? ""}
                onChange={(e) => set({ apiKey: e.target.value })}
              />
            </div>
          </div>
          <div className="field-hint">
            API Key 会持久化保存在本机用户目录 ~/.kivo/cloud-config.json（不会写入代码仓库或发送给第三方）。编辑现有模型时留空 Key 将保留云端已存密钥。
          </div>
        </div>
        <div className="modal-foot">
          <button className="btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn" disabled={!p.baseUrl || !p.model} onClick={() => void onSave(p, false)}>
            仅保存
          </button>
          <button className="btn primary" disabled={!p.baseUrl || !p.model} onClick={() => void onSave(p, true)}>
            保存并启用
          </button>
        </div>
      </div>
    </div>
  );
}
