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

export function sessionDisplayTitle(
  session: { adapterType: string; sessionId: string; title: string; workspacePath?:string },
  sessionMeta?: Record<string, SessionCustomMeta>
): string {
  const alias = sessionMeta?.[sessionMetaKey(session.adapterType, session.sessionId)]?.alias?.trim();
  const project=session.workspacePath?.split(/[\\/]/).filter(Boolean).pop();
  const name=alias||(/^Codex [\da-f]{8}$/i.test(session.title)?"":session.title.trim());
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
