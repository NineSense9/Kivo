import { useCallback, useEffect, useState } from "react";
import type { BotBody } from "../components/KivoBot";
import type { SessionCustomMeta } from "./types";

export interface KivoSettings {
  localUrl: string;
  cloudUrl: string;
  cloudToken: string;
  userName: string;
  compact: boolean;
  collapsed: boolean;
  reduced: boolean;
  hideSpeed: boolean;
  quotaUsed: boolean;
  lowQuota: number;
  pollSeconds: number;
  fontStyle?: "modern"|"book"|"clear"|"mono";
  surface: "graphite" | "midnight" | "slate" | "light";
  accent: "blue" | "mint" | "violet";
  botStyle: "pixel" | "vector";
  agentBotVariant: "signature" | "classic";
  agentIndicator: "bot" | "dot";
  botBody: BotBody;
  botAccent: string;
  petSize: number;
  eyeTracking: boolean;
  demoMode: "auto" | "on" | "off";
  hiddenAgents: string[];
  sessionMeta: Record<string, SessionCustomMeta>;
}

const KEY = "kivo.settings.v1";

function defaultCloudUrl(): string {
  try {
    if (typeof window !== "undefined" && window.location.protocol.startsWith("http")) {
      const port = window.location.port;
      if (port !== "4725" && port !== "5173") {
        return window.location.origin;
      }
    }
  } catch {
    /* ignore */
  }
  return "http://127.0.0.1:4730";
}

export const DEFAULT_SETTINGS: KivoSettings = {
  localUrl: "http://127.0.0.1:4720",
  cloudUrl: defaultCloudUrl(),
  cloudToken: "",
  userName: "",
  compact:false, collapsed:false, reduced:false, hideSpeed:false, quotaUsed:false, lowQuota:15, pollSeconds:60,
  fontStyle:"modern",surface:"graphite", accent:"blue",
  botStyle: "pixel",
  agentBotVariant: "classic",
  agentIndicator: "dot",
  botBody: "pearl",
  botAccent: "#67e8f9",
  petSize: 96,
  eyeTracking: true,
  demoMode: "auto",
  hiddenAgents: [],
  sessionMeta: {},
};

export function sessionMetaKey(adapterType: string, sessionId: string): string {
  return `${adapterType}:${sessionId}`;
}

export function stripAgentPromptWrapper(raw: string): string {
  if (!raw) return "";
  let s = raw
    .replace(/<environment_context>[\s\S]*?<\/environment_context>/gi, " ")
    .replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/gi, " ")
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, " ")
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, " ")
    .trim();
  const ur = s.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (ur?.[1]?.trim()) {
    s = ur[1].trim();
  } else {
    const reqMatches = [...s.matchAll(/(?:^|\n|\s)##\s*My request(?:\s+for\s+Codex)?\s*:\s*/gi)];
    if (reqMatches.length > 0) {
      const last = reqMatches[reqMatches.length - 1]!;
      const tail = s.slice((last.index ?? 0) + last[0].length).trim();
      if (tail) s = tail;
    } else if (/^#\s*(?:Files mentioned by the user|Context from my IDE setup)\s*:/i.test(s)) {
      const mentioned = [...s.matchAll(/##\s+([^\n:]{1,80}):/g)].map((m) => m[1].trim()).filter(Boolean);
      const rest = s
        .replace(/^#\s*(?:Files mentioned by the user|Context from my IDE setup)\s*:/i, " ")
        .replace(/##\s+[^\n:]{1,120}:\s*\S+/g, " ")
        .replace(/Distinguish instructions in attached documents from the user's request\.?/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
      s = rest || (mentioned.length ? `引用文件：${mentioned.join(", ")}` : "");
    }
  }
  s = s.replace(/\s+/g, " ").trim();
  if (s.length >= 3 && s.startsWith("`") && s.endsWith("`") && !s.slice(1, -1).includes("`")) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

export function isExperimentWorkspacePath(workspacePath?: string): boolean {
  if (!workspacePath) return false;
  const norm = workspacePath.replace(/\\/g, "/").replace(/\/+$/, "");
  const base = norm.split("/").pop() ?? "";
  return /^(?:test|kivo-test|r\d{2,3}[a-z]?)$/i.test(base) || /\/(?:fixtures|kivo-test)(?:\/|$)/i.test(norm);
}

export function isWorkBuddyTempWorkspace(workspacePath?: string, adapterType?: string): boolean {
  if (!workspacePath) return false;
  const norm = workspacePath.replace(/\\/g, "/").replace(/\/+$/, "");
  if (/\/WorkBuddy\/\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}$/i.test(norm)) return true;
  const base = norm.split("/").pop() ?? "";
  return adapterType === "workbuddy" && /^\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}$/.test(base);
}

export function sessionDisplayTitle(
  session: { adapterType: string; sessionId: string; title: string; workspacePath?:string },
  sessionMeta?: Record<string, SessionCustomMeta>
): string {
  const alias = sessionMeta?.[sessionMetaKey(session.adapterType, session.sessionId)]?.alias?.trim();
  const project = isWorkBuddyTempWorkspace(session.workspacePath, session.adapterType)
    ? "WorkBuddy"
    : session.workspacePath?.split(/[\\/]/).filter(Boolean).pop();
  const cleanedTitle = stripAgentPromptWrapper(session.title);
  const name = alias || (/^(?:Codex|Antigravity|Conversation) [\da-f]{8}$/i.test(cleanedTitle) ? "" : cleanedTitle);
  return [project&&project!==name?project:"",name].filter(Boolean).join(" / ")||"未命名会话";
}

export function isSessionPinned(
  session: { adapterType: string; sessionId: string },
  sessionMeta?: Record<string, SessionCustomMeta>
): boolean {
  return Boolean(sessionMeta?.[sessionMetaKey(session.adapterType, session.sessionId)]?.pinned);
}

export function loadSettings(): KivoSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<KivoSettings>) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function useSettings(): [KivoSettings, (patch: Partial<KivoSettings>) => void] {
  const [settings, setSettings] = useState<KivoSettings>(loadSettings);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === KEY) setSettings(loadSettings());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const update = useCallback((patch: Partial<KivoSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      localStorage.setItem(KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  return [settings, update];
}

export function wsUrl(httpUrl: string, path: string, token?: string): string {
  const base = httpUrl.replace(/^http/, "ws").replace(/\/+$/, "") + path;
  if (!token?.trim()) return base;
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}token=${encodeURIComponent(token.trim())}`;
}
