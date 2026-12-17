import { useCallback, useEffect, useState } from "react";
import type { LlmApiProtocol } from "./types";

export interface ModelProfile {
  id: string;
  name: string;
  provider: string;
  protocol: LlmApiProtocol;
  baseUrl: string;
  model: string;
  apiKey?: string;
}

export interface ProviderPreset {
  id: string;
  name: string;
  protocol: LlmApiProtocol;
  baseUrl: string;
  model: string;
  color: string;
  hint: string;
}

export const PROTOCOLS: Array<{ id: LlmApiProtocol; label: string; desc: string }> = [
  { id: "openai-chat", label: "OpenAI Chat 兼容", desc: "/chat/completions，绝大多数国产模型与中转站" },
  { id: "openai-responses", label: "OpenAI Responses", desc: "/responses，OpenAI 新一代接口" },
  { id: "anthropic-messages", label: "Anthropic Messages", desc: "/messages，Claude 原生协议" },
  { id: "gemini-generate", label: "Gemini 原生", desc: "streamGenerateContent，Google 原生协议" },
  { id: "ollama-native", label: "Ollama 本地", desc: "/api/chat，本地模型无需 Key" },
];

export const PRESETS: ProviderPreset[] = [
  { id: "deepseek", name: "DeepSeek", protocol: "openai-chat", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", color: "#4d6bfe", hint: "低价、首字快，适合语音通话" },
  { id: "qwen", name: "通义千问", protocol: "openai-chat", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus", color: "#615ced", hint: "阿里云百炼兼容模式" },
  { id: "kimi", name: "Kimi", protocol: "openai-chat", baseUrl: "https://api.moonshot.cn/v1", model: "kimi-k2-turbo-preview", color: "#16191e", hint: "月之暗面开放平台" },
  { id: "glm", name: "智谱 GLM", protocol: "openai-chat", baseUrl: "https://open.bigmodel.cn/api/paas/v4", model: "glm-4.6", color: "#3859ff", hint: "智谱开放平台" },
  { id: "doubao", name: "豆包", protocol: "openai-chat", baseUrl: "https://ark.cn-beijing.volces.com/api/v3", model: "doubao-seed-1-6", color: "#1f6bff", hint: "火山方舟，模型名填接入点 ID" },
  { id: "openai", name: "OpenAI", protocol: "openai-responses", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1-mini", color: "#10a37f", hint: "Responses API" },
  { id: "anthropic", name: "Claude", protocol: "anthropic-messages", baseUrl: "https://api.anthropic.com/v1", model: "claude-sonnet-4-5", color: "#d97757", hint: "Anthropic 原生 Messages" },
  { id: "gemini", name: "Gemini", protocol: "gemini-generate", baseUrl: "https://generativelanguage.googleapis.com/v1beta", model: "gemini-2.5-flash", color: "#4285f4", hint: "Google AI Studio Key" },
  { id: "openrouter", name: "OpenRouter", protocol: "openai-chat", baseUrl: "https://openrouter.ai/api/v1", model: "deepseek/deepseek-chat", color: "#6467f2", hint: "多模型聚合路由" },
  { id: "ollama", name: "Ollama", protocol: "ollama-native", baseUrl: "http://127.0.0.1:11434", model: "qwen2.5:7b", color: "#e5e7eb", hint: "本地运行，免费免 Key" },
  { id: "custom", name: "自定义", protocol: "openai-chat", baseUrl: "https://", model: "", color: "#64748b", hint: "任意兼容接口 / 中转站" },
];

const KEY = "kivo.models.v1";

interface Stored {
  profiles: ModelProfile[];
  activeId?: string;
}

function load(): Stored {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as Stored;
  } catch {
    /* ignore */
  }
  return { profiles: [] };
}

export function useModelProfiles() {
  const [state, setState] = useState<Stored>(load);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => e.key === KEY && setState(load());
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const persist = useCallback((next: Stored) => {
    localStorage.setItem(KEY, JSON.stringify(next));
    setState(next);
  }, []);

  const upsert = useCallback(
    (p: ModelProfile) => {
      const exists = state.profiles.some((x) => x.id === p.id);
      persist({
        profiles: exists ? state.profiles.map((x) => (x.id === p.id ? p : x)) : [...state.profiles, p],
        activeId: state.activeId ?? p.id,
      });
    },
    [state, persist]
  );

  const remove = useCallback(
    (id: string) => persist({ profiles: state.profiles.filter((p) => p.id !== id), activeId: state.activeId === id ? undefined : state.activeId }),
    [state, persist]
  );

  const setActive = useCallback((id: string) => persist({ ...state, activeId: id }), [state, persist]);

  return {
    profiles: state.profiles,
    activeId: state.activeId,
    active: state.profiles.find((p) => p.id === state.activeId),
    upsert,
    remove,
    setActive,
  };
}

export function protocolLabel(p: LlmApiProtocol): string {
  return PROTOCOLS.find((x) => x.id === p)?.label ?? p;
}
