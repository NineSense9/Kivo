import {stopDesktop} from "./cuaStop";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { demoDetail, demoNodes, demoQuota } from "./demo";
import { sessionMetaKey, useSettings, wsUrl, type KivoSettings } from "./settings";
import { hashQuery } from "./router";
import type {
  AgentEvent,
  AgentQuota,
  ChatStreamEvent,
  DirListResult,
  Delivery,
  DispatchTaskRequest,
  DispatchTaskResult,
  HiveQueenConfig,
  HiveSession,
  HiveWorkerTask,
  LlmApiProtocol,
  MachineNode,
  NotificationRecord,
  PolicyConfig,
  SessionCustomMeta,
  SessionDetail,
  VoiceStreamEvent,
} from "./types";
import { desktop } from "./desktop";
import { deadlineAlert } from "./collect";
import type { ReceiptResult } from "./taskRows";
import { savePolicyTargets, type PolicySaveResult } from "./policySave";
import {
  mergePromptLibrary,
  sanitizePromptLibrary,
  type PromptLibraryDocument,
} from "../../../../../packages/protocol/src/memory";

const PROMPT_DOC_KEY = "kivo.prompts.doc.v1";
const LEGACY_NOTES_KEY = "kivo.desk.notes";

function readLocalPromptDocForSync(): PromptLibraryDocument {
  try {
    const raw = localStorage.getItem(PROMPT_DOC_KEY);
    if (raw) {
      const parsed = sanitizePromptLibrary(JSON.parse(raw) as PromptLibraryDocument);
      if (parsed.items.length > 0 || parsed.version > 0) return parsed;
    }
  } catch {
    /* fall through */
  }
  try {
    const legacyRaw = localStorage.getItem(LEGACY_NOTES_KEY);
    const legacy = legacyRaw ? (JSON.parse(legacyRaw) as Array<Record<string, unknown>>) : [];
    if (Array.isArray(legacy) && legacy.length > 0) {
      const now = Date.now();
      const migrated = sanitizePromptLibrary({
        version: 1,
        updatedAt: now,
        items: legacy.map((n, idx) => ({
          id: typeof n?.id === "string" && n.id ? n.id : crypto.randomUUID(),
          title: typeof n?.title === "string" ? n.title : "",
          body: typeof n?.body === "string" ? n.body : "",
          category: typeof n?.category === "string" ? n.category : undefined,
          star: Boolean(n?.star),
          version: 1,
          updatedAt: now - idx,
        })),
      });
      localStorage.setItem(PROMPT_DOC_KEY, JSON.stringify(migrated));
      return migrated;
    }
  } catch {
    /* ignore */
  }
  return { version: 0, updatedAt: 0, items: [] };
}

function writeLocalPromptDocFromSync(doc: PromptLibraryDocument): void {
  try {
    localStorage.setItem(PROMPT_DOC_KEY, JSON.stringify(doc));
    const activeNotes = doc.items
      .filter((x) => !x.deleted)
      .map((x) => ({
        id: x.id,
        title: x.title,
        body: x.body,
        ...(x.category ? { category: x.category } : {}),
        ...(x.star ? { star: true } : {}),
      }));
    localStorage.setItem(LEGACY_NOTES_KEY, JSON.stringify(activeNotes));
    window.dispatchEvent(new CustomEvent("kivo:prompts-synced", { detail: { syncedAt: Date.now() } }));
  } catch {
    /* ignore */
  }
}

function promptSyncFp(doc?: PromptLibraryDocument): string {
  if (!doc) return "";
  return JSON.stringify(
    doc.items.map((x) => [x.id, x.version, x.updatedAt, Boolean(x.deleted), Boolean(x.star), x.category ?? "", x.title, x.body.length]),
  );
}

type LinkState = "connecting" | "online" | "offline";

export interface VoiceEngineProfile {
  mode?: "auto" | "cascade" | "realtime";
  autoFallback?: boolean;
  eotProfile?: "fast" | "balanced" | "patient";
  bargeInEnabled?: boolean;
  realtimeProvider?: "qwen-omni-realtime" | "openai-realtime" | "gemini-live" | "custom-realtime";
  realtimeEndpoint?: string;
  realtimeModel?: string;
  realtimeVoice?: string;
  hasRealtimeKey?: boolean;
  realtimeKeyHint?: string;
  asrProvider: string;
  asrEndpoint: string;
  asrModel: string;
  asrLanguage: string;
  hasAsrKey: boolean;
  asrKeyHint?: string;
  ttsProvider: string;
  ttsEndpoint: string;
  ttsModel: string;
  ttsVoice: string;
  ttsSpeed: number;
  hasTtsKey: boolean;
  ttsKeyHint?: string;
}

export interface PairedDeviceInfo {
  nodeId: string;
  displayName: string;
  status: "allowed" | "revoked";
  pairedAt: string;
  lastSeenAt?: string;
  osPlatform?: string;
}

export interface CloudAuthInfo {
  passwordEnabled: boolean;
  requirePairing: boolean;
  activePairingCode?: { code: string; expiresAt: string };
}

interface CloudSnapshot {
  nodes: MachineNode[];
  notifications?: NotificationRecord[];
  majorEvents?: AgentEvent[];
  policy?: PolicyConfig;
  llmProfile?: { protocol: LlmApiProtocol; baseUrl: string; model: string; hasKey: boolean; keyHint?: string };
  voiceProfile?: VoiceEngineProfile;
  serverInfo?: {
    localOnly?: boolean;
    requiresNodeToken: boolean;
    requiresConsoleToken: boolean;
    uiHosted: boolean;
    lanUrls?: string[];
    lanEndpoints?: Array<{ url: string; kind: "lan" | "tailscale" | "zerotier"; label: string }>;
    peerClusterId?: string;
  };
  authInfo?: CloudAuthInfo;
  peerLinks?: import("@kivo/protocol").PeerLinkSummary[];
  pairedDevices?: PairedDeviceInfo[];
  preferences?: {
    hiddenAgents?: string[];
    sessionMeta?: Record<string, SessionCustomMeta>;
    deviceNames?: Record<string, { name: string; updatedAt: number }>;
    memory?: import("@kivo/protocol").MemoryDocument;
    companion?: { version: number; updatedAt: number; anchor?: string; recent: import("@kivo/protocol").Dialogue[] };
    prompts?: import("@kivo/protocol").PromptLibraryDocument;
    shareHandoffCards?: boolean;
  };
  peerSkills?: PeerSharedSkillItem[];
  inboxFiles?: InboxFileItem[];
  cachedHandoffsCount?: number;
  hives?: HiveSession[];
  alertsConfigured?: { ntfy: boolean; bark: boolean; email: boolean; webhook: boolean };
  offlineQueue?: unknown[];
  deliveryMode?:"disk"|"memory"|"error";
  artifactCheck?:boolean;
  artifactCollect?:boolean;
  autoCollectNodes?:string[];
  deliveries?:Delivery[];
}

interface LocalSnapshot {
  node: MachineNode;
  policy?: PolicyConfig;
  cloudConnected?: boolean;
  recentEvents?: AgentEvent[];
}

export interface InboxFileItem {
  transferId: string;
  senderPeerId: string;
  senderNodeId: string;
  senderName: string;
  fileName: string;
  savedPath: string;
  savedDir: string;
  bytes: number;
  sha256: string;
  receivedAt: string;
  elapsedMs: number;
}

export interface HandoffCardData {
  cardId: string;
  nodeId?: string;
  nodeName: string;
  adapterType: string;
  sessionId: string;
  title: string;
  workspacePath?: string;
  repoBasename?: string;
  updatedAt: string;
  generatedAt: string;
  initialGoal?: string;
  touchedFiles?: string[];
  git?: {
    isGitRepo: boolean;
    remoteUrl?: string;
    branch?: string;
    commit?: string;
    dirtyFiles: string[];
    dirtyCount: number;
  } | null;
  markdown: string;
}

export interface PeerSharedSkillItem {
  name: string;
  originalName?: string;
  version?: string;
  description: string;
  preview?: string;
  sha256: string;
  bundleBytes?: number;
  files?: number;
  fileList?: string[];
  updatedAt?: string;
  adoptedAt?: string;
  sourceLabels?: string[];
  originPeerId?: string;
  originNodeId?: string;
  originDisplayName?: string;
}

export interface LlmProfileInput {
  protocol: LlmApiProtocol;
  baseUrl: string;
  model: string;
  apiKey?: string;
}

export interface KivoContextValue {
  settings: KivoSettings;
  updateSettings: (patch: Partial<KivoSettings>) => void;
  setHiddenAgents: (hidden: string[]) => Promise<void>;
  setAgentVisible: (type: string, visible: boolean) => Promise<void>;
  updateSessionMeta: (adapterType: string, sessionId: string, patch: SessionCustomMeta) => Promise<void>;
  listNodeDirs: (nodeId: string, dirPath?: string) => Promise<DirListResult>;
  nodes: MachineNode[];
  localNodeId?: string;
  policy?: PolicyConfig;
  events: AgentEvent[];
  notifications: NotificationRecord[];
  llmProfile?: CloudSnapshot["llmProfile"];
  voiceProfile?: VoiceEngineProfile;
  serverInfo?: CloudSnapshot["serverInfo"];
  authInfo?: CloudAuthInfo;
  peerLinks: import("@kivo/protocol").PeerLinkSummary[];
  pairedDevices: PairedDeviceInfo[];
  renameDevice: (nodeId: string, displayName: string) => Promise<{ ok: boolean; error?: string }>;
  unpairPeer: (peerId: string) => Promise<boolean>;
  reconcilePeersNow: () => Promise<{ ok: boolean; onlineCount?: number; error?: string }>;
  probePeerEndpoint: (idOrNodeId: string, targetUrl: string) => Promise<{ ok: boolean; endpoint?: string; error?: string }>;
  hives: HiveSession[];
  cloudMemory?: import("@kivo/protocol").MemoryDocument;
  cloudCompanion?: import("@kivo/protocol").CompanionContext;
  cloudPrompts?: import("@kivo/protocol").PromptLibraryDocument;
  peerSkills: PeerSharedSkillItem[];
  inboxFiles: InboxFileItem[];
  latestInboxFile: InboxFileItem | null;
  dismissLatestInboxFile: () => void;
  pushFileToPeer: (targetNodeId: string, filePath: string) => Promise<{ ok: boolean; receipt?: InboxFileItem; error?: string }>;
  shareHandoffCards: boolean;
  setShareHandoffCards: (enabled: boolean) => Promise<boolean>;
  fetchSessionHandoff: (
    nodeId: string,
    adapterType: string,
    sessionId: string,
  ) => Promise<{
    ok: boolean;
    cached?: boolean;
    cachedAt?: string;
    sourceOffline?: boolean;
    card?: HandoffCardData;
    error?: string;
  }>;
  fetchCachedHandoffs: () => Promise<Array<HandoffCardData & { cachedAt: string; peerOnline: boolean }>>;
  notifySkillsChanged: () => Promise<void>;
  pullPeerSkill: (item: { peerId?: string; originNodeId?: string; name: string; sha256: string; aliasName?: string }) => Promise<{ ok: boolean; adoptedName?: string; error?: string }>;
  authLocked: boolean;
  alertsConfigured?: CloudSnapshot["alertsConfigured"];
  link: { local: LinkState; cloud: LinkState };
  source: "cloud" | "local" | "demo" | "offline";
  isDemo: boolean;
  tick: number;
  refresh: () => Promise<void>;
  fetchDetail: (nodeId: string, adapterType: string, sessionId: string) => Promise<SessionDetail | null>;
  fetchQuota: (nodeId: string, adapterType: string, refresh?: boolean) => Promise<AgentQuota | null>;
  deliveries:Delivery[];
  deliveryMode:CloudSnapshot["deliveryMode"];
  controllerChecks:boolean;
  controllerCollect:boolean;
  autoCollectNodes:string[];
  deliveryAction:(id:string,action:"cancel"|"check"|"renew")=>Promise<ReceiptResult>;
  dispatch: (req: DispatchTaskRequest) => Promise<DispatchTaskResult>;
  abortSession: (nodeId: string, adapterType: string, sessionId: string, runId?:string) => Promise<boolean>;
  focusSession: (nodeId: string, adapterType: string, sessionId: string) => Promise<boolean>;
  resolveApproval: (nodeId: string, approvalId: string, allow: boolean) => Promise<"sent" | "resolved" | "demo" | "failed">;
  savePolicy: (policy: PolicyConfig,confirmTurbo?:boolean,modeOnly?:boolean) => Promise<PolicySaveResult>;
  controllerPolicy?: PolicyConfig;
  chat: (message: string) => Promise<string>;
  chatStream: (message: string, onEvent: (ev: ChatStreamEvent) => void, signal?: AbortSignal, history?:import("@kivo/protocol").Dialogue[], memory?: import("@kivo/protocol").MemoryDocument) => Promise<void>;
  resetChat: () => Promise<void>;
  voiceTurn: (text: string, onEvent: (ev: VoiceStreamEvent) => void, signal?: AbortSignal) => Promise<void>;
  voiceInterrupt: () => Promise<void>;
  voiceWsUrl: string;
  transcribeWav: (wav: Blob) => Promise<{ ok: boolean; text?: string; provider?: string; ms?: number; error?: string }>;
  fetchTtsAudio: (text: string, signal?: AbortSignal) => Promise<Blob | null>;
  applyModel: (p: LlmProfileInput) => Promise<boolean>;
  saveVoiceEngines: (patch: {
    mode?: "auto" | "cascade" | "realtime";
    autoFallback?: boolean;
    eotProfile?: "fast" | "balanced" | "patient";
    bargeInEnabled?: boolean;
    realtime?: Record<string, unknown>;
    asr?: Record<string, unknown>;
    tts?: Record<string, unknown>;
    clearRealtimeKey?: boolean;
  }) => Promise<boolean>;
  testRealtimeVoice: (realtime: Record<string, unknown>) => Promise<{
    ok: boolean;
    provider?: string;
    model?: string;
    handshakeMs?: number;
    error?: string;
  }>;
  testModel: (p: LlmProfileInput) => Promise<{ ok: boolean; firstTokenMs?: number; sample?: string; error?: string }>;
  getAlerts: () => Promise<Record<string, unknown> | null>;
  saveAlerts: (cfg: Record<string, string>) => Promise<boolean>;
  testAlerts: () => Promise<number>;
  getLocalUplink: () => Promise<{ nodeId: string; displayName: string; cloudUrl: string; hasToken: boolean; cloudConnected: boolean } | null>;
  pairLocalNode: (cfg: { cloudUrl: string; cloudToken?: string; displayName?: string }) => Promise<boolean>;
  pairWithCodeOnLocalNode: (cfg: { cloudUrl: string; code: string; displayName?: string }) => Promise<{ ok: boolean; error?: string }>;
  generatePairingCode: () => Promise<{ ok: boolean; code?: string; expiresAt?: string; lanUrls?: string[]; error?: string }>;
  setRequirePairing: (enabled: boolean) => Promise<boolean>;
  setDeviceAccess: (nodeId: string, action: "allow" | "revoke" | "remove") => Promise<boolean>;
  loginCloud: (password: string) => Promise<{ ok: boolean; error?: string }>;
  setCloudPassword: (newPassword: string, currentPassword?: string) => Promise<{ ok: boolean; passwordEnabled?: boolean; error?: string }>;
  createHive: (input: {
    title?: string;
    goal: string;
    queen: HiveQueenConfig;
    maxConcurrency?: number;
    workers?: Array<Partial<HiveWorkerTask>>;
    autoPlan?: boolean;
    approvalEach?: boolean;
  }) => Promise<{ ok: boolean; hive?: HiveSession; error?: string }>;
  updateHive: (hiveId: string, patch: Partial<Pick<HiveSession, "title" | "goal" | "maxConcurrency" | "queen" | "workers">>) => Promise<boolean>;
  deleteHive: (hiveId: string) => Promise<boolean>;
  planHive: (hiveId: string) => Promise<{ ok: boolean; hive?: HiveSession; error?: string }>;
  applyHivePlan: (hiveId: string, text: string) => Promise<{ ok: boolean; hive?: HiveSession; error?: string }>;
  launchHive: (hiveId: string) => Promise<boolean>;
  abortHive: (hiveId: string) => Promise<boolean>;
  reviewHive: (hiveId: string) => Promise<boolean>;
  addHiveBlackboard: (hiveId: string, content: string, author?: string) => Promise<boolean>;
  hiveWorkerAction: (hiveId: string, workerId: string, action: "launch" | "abort") => Promise<boolean>;
  cuaWindows: (nodeId: string) => Promise<import("../../../../../packages/protocol/src/cua").CuaWindowListResult>;
  cuaInspect: (nodeId: string, hwnd: string, pid: number) => Promise<import("../../../../../packages/protocol/src/cua").CuaTreeSnapshot>;
  cuaRuns: (nodeId: string) => Promise<import("../../../../../packages/protocol/src/cua").CuaRunSnapshot[]>;
  cuaStartRun: (nodeId: string, payload: Record<string, unknown>) => Promise<{ ok: boolean; run?: import("../../../../../packages/protocol/src/cua").CuaRunSnapshot; error?: string }>;
  cuaApproveCommit: (nodeId: string, runId: string, allow: boolean, approvalId?:string) => Promise<{ ok: boolean; run?: import("../../../../../packages/protocol/src/cua").CuaRunSnapshot; error?: string }>;
  cuaStopRun: (nodeId: string, runId: string, reason?: string) => Promise<{ ok: boolean; run?: import("../../../../../packages/protocol/src/cua").CuaRunSnapshot; error?: string }>;
  cuaEmergencyStop: (reason?: string, hotkeyId?: string) => ReturnType<typeof stopDesktop>;
}

const Ctx = createContext<KivoContextValue | null>(null);

async function jsonFetch<T>(url: string, init?: RequestInit, timeoutMs = 8000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
      signal: init?.signal ?? controller.signal,
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : {};
    if (!res.ok && res.status >= 500) throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
    return data as T;
  } finally {
    clearTimeout(timer);
  }
}

function useSocket(url: string, onMessage: (data: unknown) => void, enabled = true): LinkState {
  const [state, setState] = useState<LinkState>("connecting");
  const handler = useRef(onMessage);
  handler.current = onMessage;

  useEffect(() => {
    if (!enabled) {
      setState("offline");
      return;
    }
    let ws: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    let attempt = 0;

    const connect = () => {
      if (closed) return;
      try {
        ws = new WebSocket(url);
      } catch {
        setState("offline");
        timer = setTimeout(connect, 3000);
        return;
      }
      ws.onopen = () => {
        if (closed) return;
        attempt = 0;
        setState("online");
      };
      ws.onmessage = (ev) => {
        if (closed) return;
        try {
          handler.current(JSON.parse(String(ev.data)));
        } catch {
          /* ignore */
        }
      };
      ws.onclose = () => {
        if (closed) return;
        setState("offline");
        attempt++;
        timer = setTimeout(connect, Math.min(1500 * attempt, 8000));
      };
      ws.onerror = () => ws?.close();
    };
    connect();
    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
      ws?.close();
    };
  }, [url, enabled]);

  return state;
}

export function KivoProvider({ children }: { children: ReactNode }) {
  const [settings, updateSettings] = useSettings();
  const [local, setLocal] = useState<LocalSnapshot | null>(null);
  const [cloud, setCloud] = useState<CloudSnapshot | null>(null);
  const [localEvents, setLocalEvents] = useState<AgentEvent[]>([]);
  const [tick, setTick] = useState(0);
  const [bootGrace, setBootGrace] = useState(true);
  const [authLocked, setAuthLocked] = useState(false);
  const [latestInboxFile, setLatestInboxFile] = useState<InboxFileItem | null>(null);
  const [demoDeviceNames, setDemoDeviceNames] = useState<Record<string, string>>({});

  useEffect(() => {
    const t = setTimeout(() => setBootGrace(false), 1800);
    const iv = setInterval(() => setTick((n) => n + 1), 1000);
    return () => {
      clearTimeout(t);
      clearInterval(iv);
    };
  }, []);

  const seenEventIds = useRef<Set<string>>(new Set());
  const eventSeeded = useRef(false);

  const hiddenAgentsRef = useRef<string[]>(settings.hiddenAgents ?? []);
  hiddenAgentsRef.current = settings.hiddenAgents ?? [];
  const sessionMetaRef = useRef<Record<string, SessionCustomMeta>>(settings.sessionMeta ?? {});
  sessionMetaRef.current = settings.sessionMeta ?? {};

  const maybeNotifyEvent = useCallback((ev: AgentEvent) => {
    if (!desktop?.notify) return;
    if (hiddenAgentsRef.current.includes(ev.adapterType)) return;
    // Only the always-resident pet window dispatches OS toasts so Console + Popover never duplicate them.
    if (!window.location.hash.startsWith("#/pet")) return;
    if (seenEventIds.current.has(ev.eventId)) return;
    seenEventIds.current.add(ev.eventId);
    if (!eventSeeded.current) return;
    if (ev.kind === "approval_requested" || ev.state === "waiting_approval") {
      desktop.notify({
        title: `需要你审批 · ${ev.adapterType}`,
        body: ev.title ?? ev.summary ?? "有 Agent 正在等待你确认操作",
        route: "/approvals",
      });
    } else if (ev.severity === "critical" || ev.state === "error") {
      desktop.notify({
        title: `Agent 执行异常 · ${ev.adapterType}`,
        body: ev.title ?? ev.summary ?? "请检查任务执行详情",
        route: `/agent/${ev.adapterType}`,
      });
    }
  }, []);

  useEffect(()=>{setLocal(null);setLocalEvents([])},[settings.localUrl]);
  useEffect(()=>{setCloud(null)},[settings.cloudUrl,settings.cloudToken]);

  const localLink = useSocket(wsUrl(settings.localUrl, "/ws"), (data) => {
    const msg = data as { type?: string; node?: MachineNode; policy?: PolicyConfig; cloudConnected?: boolean; event?: AgentEvent };
    if (msg.type === "snapshot" && msg.node) {
      setLocal({ node: msg.node, policy: msg.policy, cloudConnected: msg.cloudConnected });
    } else if (msg.type === "event" && msg.event) {
      setLocalEvents((prev) => [...prev.slice(-79), msg.event!]);
      maybeNotifyEvent(msg.event);
    }
  });

  const cloudHeaders = useMemo<Record<string, string>>(() => {
    const h: Record<string, string> = {};
    const t = settings.cloudToken?.trim();
    if (t) h.Authorization = `Bearer ${t}`;
    return h;
  }, [settings.cloudToken]);

  const cloudLink = useSocket(wsUrl(settings.cloudUrl, "/ws/console", settings.cloudToken), (data) => {
    const msg = data as { type?: string; receipt?: InboxFileItem } & CloudSnapshot;
    if (msg.type === "peer_file_received" && msg.receipt) {
      setLatestInboxFile(msg.receipt);
      if (desktop?.notify && window.location.hash.startsWith("#/pet")) {
        desktop.notify({
          title: `收到来自 ${msg.receipt.senderName} 的文件`,
          body: `${msg.receipt.fileName} · 已保存至 下载/Kivo`,
          route: "/devices",
        });
      }
      return;
    }
    if (msg.type === "cluster_snapshot") {
      setAuthLocked(false);
      setCloud(msg);
      if (Array.isArray(msg.preferences?.hiddenAgents)) {
        const incoming = msg.preferences!.hiddenAgents!;
        const current = hiddenAgentsRef.current;
        if (incoming.length !== current.length || incoming.some((x, idx) => x !== current[idx])) {
          updateSettings({ hiddenAgents: incoming });
        }
      }
      if (msg.preferences?.sessionMeta && typeof msg.preferences.sessionMeta === "object") {
        const incomingMeta = msg.preferences.sessionMeta;
        if (JSON.stringify(incomingMeta) !== JSON.stringify(sessionMetaRef.current)) {
          updateSettings({ sessionMeta: incomingMeta });
        }
      }
    }
  });

  // Probe cloud auth lock status when cloudUrl/token changes or console WS is disconnected
  useEffect(() => {
    if (cloudLink === "online") {
      setAuthLocked(false);
      return;
    }
    let alive = true;
    fetch(`${settings.cloudUrl.replace(/\/+$/, "")}/api/auth/status`, { headers: cloudHeaders })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { locked?: boolean } | null) => {
        if (alive && d) setAuthLocked(Boolean(d.locked));
      })
      .catch(() => {
        if (alive) setAuthLocked(false);
      });
    return () => {
      alive = false;
    };
  }, [cloudLink, settings.cloudUrl, cloudHeaders]);

  // v0.9.0 de-controllerization:
  // 1) If desktop client had a legacy 0.8.x remote controller IP saved in settings.cloudUrl that is offline,
  //    transparently heal back to the local 127.0.0.1:4730 control plane supervised by resident.cjs.
  useEffect(() => {
    if (!desktop?.services) return;
    const isLoopback = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/*$/i.test(settings.cloudUrl);
    if (isLoopback) return;
    if (localStorage.getItem("kivo.v090.peer.migrated") === "1" && cloudLink === "online") return;
    let alive = true;
    fetch("http://127.0.0.1:4730/api/health")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { ok?: boolean; service?: string } | null) => {
        if (alive && d?.ok && d.service === "kivo-cloud") {
          localStorage.setItem("kivo.v090.peer.migrated", "1");
          updateSettings({ cloudUrl: "http://127.0.0.1:4730" });
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [settings.cloudUrl, cloudLink, updateSettings]);

  // 2) Auto-provision loopback session token when unlocked on 127.0.0.1 so local file retrieval works out-of-the-box.
  useEffect(() => {
    if (cloudLink !== "online" || authLocked || settings.cloudToken?.trim()) return;
    if (!/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/*$/i.test(settings.cloudUrl)) return;
    let alive = true;
    fetch(`${settings.cloudUrl.replace(/\/+$/, "")}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "" }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { ok?: boolean; sessionToken?: string } | null) => {
        if (alive && d?.ok && d.sessionToken) {
          updateSettings({ cloudToken: d.sessionToken });
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [cloudLink, authLocked, settings.cloudUrl, settings.cloudToken, updateSettings]);

  // Seed recent events from the local REST endpoint once it's reachable.
  useEffect(() => {
    if (localLink !== "online") return;
    jsonFetch<{ recentEvents?: AgentEvent[] }>(`${settings.localUrl}/api/state`)
      .then((s) => {
        if (s.recentEvents) {
          for (const ev of s.recentEvents) seenEventIds.current.add(ev.eventId);
          setLocalEvents(s.recentEvents);
        }
        eventSeeded.current = true;
      })
      .catch(() => {
        eventSeeded.current = true;
      });
  }, [localLink, settings.localUrl]);

  const anyOnline = localLink === "online" || cloudLink === "online";
  const isDemo = hashQuery().get("demo") === "1" || settings.demoMode === "on" || (settings.demoMode === "auto" && !desktop?.services && !anyOnline && !bootGrace);

  const alerts=useRef(new Set<string>());
  useEffect(()=>{
    if(!desktop?.notify || !window.location.hash.startsWith("#/pet") || authLocked ||
        isDemo || cloudLink!=="online" || !cloud?.artifactCollect || !settings.cloudToken ||
        !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/*$/i.test(settings.cloudUrl))return;
    const now=Date.now();
    const due=cloud.deliveries?.filter(d=>{
      const key=deadlineAlert(d,now);
      if(!key || alerts.current.has(key) || cloud.pairedDevices?.find(p=>p.nodeId===d.targetNodeId)?.status!=="allowed")return false;
      if(alerts.current.size>=1024)alerts.current.delete(alerts.current.values().next().value!);
      alerts.current.add(key);
      return true;
    })??[];
    if(!due.length)return;
    desktop.notify({title:"文件取回授权将在 5 分钟内到期",
      body:due.length>1 ? `${due.length} 份交付文件即将到期，点击进入文件中心` :
        (due[0].artifact?.output??"交付文件")+" · 到期后可重新申请授权",
      route:"/tasks?view=files"+(due.length===1?"&file="+encodeURIComponent(due[0].taskId):"")});
  },[tick,cloud,authLocked,isDemo,cloudLink,settings.cloudUrl,settings.cloudToken]);

  const nodes = useMemo<MachineNode[]>(() => {
    if (isDemo) {
      return demoNodes().map((n) => (demoDeviceNames[n.nodeId] ? { ...n, displayName: demoDeviceNames[n.nodeId] } : n));
    }
    const nameOverrides = cloud?.preferences?.deviceNames ?? {};
    const applyName = (n: MachineNode): MachineNode => {
      const custom = nameOverrides[n.nodeId]?.name;
      return custom ? { ...n, displayName: custom } : n;
    };
    const cloudNodes = cloudLink === "online" ? (cloud?.nodes ?? []) : [];
    if (cloudNodes.length > 0) {
      if (local && localLink === "online" && !cloudNodes.some((n) => n.nodeId === local.node.nodeId)) {
        return [applyName(local.node), ...cloudNodes.map(applyName)];
      }
      return cloudNodes.map((n) =>
        applyName(local && localLink === "online" && n.nodeId === local.node.nodeId ? local.node : n),
      );
    }
    return local && localLink === "online" ? [applyName(local.node)] : [];
    // tick keeps demo data animated
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDemo, demoDeviceNames, cloud, local, cloudLink, localLink, isDemo ? tick : 0]);

  const source: KivoContextValue["source"] = isDemo
    ? "demo"
    : cloudLink === "online" && cloud != null
      ? "cloud"
      : localLink === "online"
        ? "local"
        : "offline";

  const localNodeId = isDemo ? "studio-win32" : local?.node.nodeId;
  const policy = local?.policy ?? cloud?.policy;
  const promptPushBusyRef = useRef(false);
  const promptLastPushedRef = useRef("");

  // App-wide background Prompt Library bidirectional sync:
  // Ensures pre-upgrade or offline localStorage prompts automatically push to the local control plane
  // (and out to paired peers) as soon as cloudToken is ready, even without visiting #/prompts.
  useEffect(() => {
    if (isDemo || cloudLink !== "online" || authLocked || !settings.cloudToken.trim() || !cloud) return;
    const localDoc = readLocalPromptDocForSync();
    const remoteDoc = cloud.preferences?.prompts;
    if (!remoteDoc && localDoc.items.length === 0) return;

    const merged = remoteDoc ? mergePromptLibrary(localDoc, remoteDoc) : localDoc;
    const localFp = promptSyncFp(localDoc);
    const remoteFp = promptSyncFp(remoteDoc);
    const mergedFp = promptSyncFp(merged);

    if (mergedFp !== localFp) {
      writeLocalPromptDocFromSync(merged);
    }
    if (mergedFp !== remoteFp && mergedFp !== promptLastPushedRef.current && !promptPushBusyRef.current) {
      promptPushBusyRef.current = true;
      void fetch(`${settings.cloudUrl.replace(/\/+$/, "")}/api/preferences`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...cloudHeaders },
        body: JSON.stringify({ prompts: merged }),
      })
        .then(async (res) => {
          if (!res.ok) return;
          const body = (await res.json().catch(() => ({}))) as { prompts?: PromptLibraryDocument };
          if (body.prompts) {
            const finalMerged = mergePromptLibrary(merged, body.prompts);
            promptLastPushedRef.current = promptSyncFp(finalMerged);
            if (promptLastPushedRef.current !== mergedFp) {
              writeLocalPromptDocFromSync(finalMerged);
            }
          } else {
            promptLastPushedRef.current = mergedFp;
          }
        })
        .catch(() => {})
        .finally(() => {
          promptPushBusyRef.current = false;
        });
    } else if (mergedFp === remoteFp) {
      promptLastPushedRef.current = mergedFp;
    }
  }, [isDemo, cloudLink, authLocked, settings.cloudUrl, settings.cloudToken, cloud, cloud?.preferences?.prompts, cloudHeaders]);

  const events = useMemo(() => {
    const merged = [...localEvents, ...(cloud?.majorEvents ?? [])];
    const seen = new Set<string>();
    return merged
      .filter((e) => (seen.has(e.eventId) ? false : (seen.add(e.eventId), true)))
      .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
      .slice(0, 60);
  }, [localEvents, cloud?.majorEvents]);

  const localNodeIdRaw = local?.node.nodeId;
  const isLocalNode = useCallback(
    (nodeId: string) => localLink === "online" && localNodeIdRaw === nodeId,
    [localLink, localNodeIdRaw]
  );

  const refresh = useCallback(async () => {
    if (localLink === "online") {
      await jsonFetch(`${settings.localUrl}/api/discover`, { method: "POST" }).catch(() => undefined);
    }
    if (cloudLink === "online") {
      const snap = await jsonFetch<CloudSnapshot>(`${settings.cloudUrl}/api/cluster`, { headers: cloudHeaders }).catch(() => null);
      if (Array.isArray(snap?.nodes)) setCloud(snap);
    }
  }, [localLink, cloudLink, settings.localUrl, settings.cloudUrl, cloudHeaders]);

  const fetchDetail = useCallback(
    async (nodeId: string, adapterType: string, sessionId: string) => {
      if (isDemo) return demoDetail(nodeId, adapterType, sessionId);
      const enc = encodeURIComponent;
      try {
        if (isLocalNode(nodeId)) {
          const d = await jsonFetch<SessionDetail & { error?: string }>(`${settings.localUrl}/api/sessions/${enc(adapterType)}/${enc(sessionId)}`);
          return d.error ? null : d;
        }
        if (cloudLink === "online") {
          const d = await jsonFetch<SessionDetail & { error?: string }>(
            `${settings.cloudUrl}/api/nodes/${enc(nodeId)}/sessions/${enc(adapterType)}/${enc(sessionId)}`,
            { headers: cloudHeaders }
          );
          return d.error ? null : d;
        }
      } catch {
        return null;
      }
      return null;
    },
    [isDemo, isLocalNode, cloudLink, settings.localUrl, settings.cloudUrl, cloudHeaders]
  );

  const fetchQuota = useCallback(
    async (nodeId: string, adapterType: string, refreshNow = false) => {
      if (isDemo) return demoQuota(adapterType);
      const enc = encodeURIComponent;
      try {
        if (isLocalNode(nodeId)) {
          const q = await jsonFetch<AgentQuota & { error?: string }>(`${settings.localUrl}/api/quota/${enc(adapterType)}${refreshNow ? "?refresh=1" : ""}`, undefined, 15000);
          return (q as { items?: unknown }).items ? q : null;
        }
        if (cloudLink === "online") {
          const q = await jsonFetch<AgentQuota>(
            `${settings.cloudUrl}/api/nodes/${enc(nodeId)}/quota/${enc(adapterType)}`,
            { headers: cloudHeaders },
            15000
          );
          return (q as { items?: unknown }).items ? q : null;
        }
      } catch {
        return null;
      }
      return null;
    },
    [isDemo, isLocalNode, cloudLink, settings.localUrl, settings.cloudUrl, cloudHeaders]
  );

  const dispatch = useCallback(
    async (req: DispatchTaskRequest): Promise<DispatchTaskResult> => {
      if (isDemo) {
        return { dispatched: false, requiresApproval: true, nodeId: req.nodeId ?? "", adapterType: req.adapterType, message: "演示模式：任务已进入审批队列（未真正执行）" };
      }
      const useLocal = req.nodeId ? isLocalNode(req.nodeId) : cloudLink !== "online";
      const base = useLocal ? settings.localUrl : settings.cloudUrl;
      return jsonFetch<DispatchTaskResult>(
        `${base}/api/dispatch`,
        { method: "POST", headers: useLocal ? undefined : cloudHeaders, body: JSON.stringify(req) },
        15000
      );
    },
    [isDemo, isLocalNode, cloudLink, settings.localUrl, settings.cloudUrl, cloudHeaders]
  );

  const abortSession = useCallback(
    async (nodeId: string, adapterType: string, sessionId: string, runId?:string) => {
      if (isDemo) return false;
      const enc=encodeURIComponent;
      const local=isLocalNode(nodeId);
      if (!local && cloudLink!=="online") return false;
      const base=local?settings.localUrl+"/api":settings.cloudUrl+"/api/nodes/"+enc(nodeId);
      const url=base+"/sessions/"+enc(adapterType)+"/"+enc(sessionId)+"/abort"+(runId?"?run="+enc(runId):"");
      try {
        const ack=await jsonFetch<{ok?:boolean;forwarded?:boolean}>(url, {method:"POST",headers:local?undefined:cloudHeaders},10000);
        await refresh();
        return ack.ok===true&&!ack.forwarded;
      } catch {return false}
    }, [isDemo, isLocalNode, cloudLink, settings.localUrl, settings.cloudUrl, cloudHeaders, refresh]
  );

  const focusSession = useCallback(
    async (nodeId: string, adapterType: string, sessionId: string) => {
      if (isDemo || !isLocalNode(nodeId)) return false;
      const enc = encodeURIComponent;
      try {
        const res = await fetch(`${settings.localUrl}/api/sessions/${enc(adapterType)}/${enc(sessionId)}/focus`, { method: "POST" });
        return res.ok;
      } catch {
        return false;
      }
    },
    [isDemo, isLocalNode, settings.localUrl]
  );

  const resolveApproval = useCallback(
    async (nodeId: string, approvalId: string, allow: boolean) => {
      if (isDemo) return "demo" as const;
      const enc = encodeURIComponent;
      const body = JSON.stringify({ allow, resolvedBy: "kivo-console" });
      try {
        if (isLocalNode(nodeId)) {
          const out = await jsonFetch<{ approval?: { status: string } }>(
            settings.localUrl + "/api/approvals/" + enc(approvalId) + "/resolve", { method: "POST", body });
          if (out.approval?.status !== (allow ? "approved" : "denied")) return "failed" as const;
          await refresh();
          return "resolved" as const;
        }
        const out = await jsonFetch<{ forwarded?: boolean }>(
          settings.cloudUrl + "/api/approvals/" + enc(nodeId) + "/" + enc(approvalId) + "/resolve",
          { method: "POST", headers: cloudHeaders, body });
        // The live node snapshot is authoritative. HTTP only acknowledges forwarding.
        return out.forwarded ? "sent" as const : "failed" as const;
      } catch {
        return "failed" as const;
      }
    },
    [isDemo, isLocalNode, settings.localUrl, settings.cloudUrl, cloudHeaders, refresh]
  );

  const setHiddenAgents = useCallback(
    async (hidden: string[]) => {
      const next = [...new Set(hidden.filter(Boolean))];
      hiddenAgentsRef.current = next;
      updateSettings({ hiddenAgents: next });
      if (cloudLink === "online") {
        await jsonFetch(`${settings.cloudUrl}/api/preferences`, {
          method: "PUT",
          headers: cloudHeaders,
          body: JSON.stringify({ hiddenAgents: next }),
        }).catch(() => undefined);
      }
    },
    [updateSettings, cloudLink, settings.cloudUrl, cloudHeaders]
  );

  const setAgentVisible = useCallback(
    async (type: string, visible: boolean) => {
      const cur = new Set(hiddenAgentsRef.current);
      if (visible) cur.delete(type);
      else cur.add(type);
      await setHiddenAgents([...cur]);
    },
    [setHiddenAgents]
  );

  const updateSessionMeta = useCallback(
    async (adapterType: string, sessionId: string, patch: SessionCustomMeta) => {
      const k = sessionMetaKey(adapterType, sessionId);
      const prev = sessionMetaRef.current;
      const merged: SessionCustomMeta = { ...(prev[k] ?? {}), ...patch };
      const alias = merged.alias?.trim().slice(0, 80) ?? "";
      const pinned = Boolean(merged.pinned);
      const next = { ...prev };
      if (alias || pinned) {
        next[k] = { ...(alias ? { alias } : {}), ...(pinned ? { pinned: true } : {}) };
      } else {
        delete next[k];
      }
      sessionMetaRef.current = next;
      updateSettings({ sessionMeta: next });
      if (cloudLink === "online") {
        await jsonFetch(`${settings.cloudUrl}/api/preferences`, {
          method: "PUT",
          headers: cloudHeaders,
          body: JSON.stringify({ sessionMeta: next }),
        }).catch(() => undefined);
      }
    },
    [updateSettings, cloudLink, settings.cloudUrl, cloudHeaders]
  );

  const listNodeDirs = useCallback(
    async (nodeId: string, dirPath?: string): Promise<DirListResult> => {
      if (isDemo && nodeId!=="studio-win32") {
        const base=nodeId==="macbook-air"?"/Users/studio/Projects":"/home/lab";
        return {currentPath:dirPath||base,roots:[{label:"项目",path:base}],parentPath:dirPath?base:undefined,
          entries:dirPath===base+"/Kivo"?[]:[{name:"Kivo",path:base+"/Kivo"}],platform:nodeId==="macbook-air"?"darwin":"linux"};
      }
      if (isDemo) {
        const cur = dirPath || "D:\\";
        return {
          currentPath: cur,
          parentPath: cur === "D:\\" ? "" : "D:\\",
          roots: [
            { label: "D:", path: "D:\\" },
            { label: "C:", path: "C:\\" },
          ],
          entries: [
            { name: "Kivo", path: "D:\\Kivo" },
            { name: "projects", path: "D:\\projects" },
          ],
          platform: "win32",
        };
      }
      const enc = encodeURIComponent;
      const q = dirPath ? `?path=${enc(dirPath)}` : "";
      try {
        if (isLocalNode(nodeId)) {
          return await jsonFetch<DirListResult>(`${settings.localUrl}/api/fs/dirs${q}`, undefined, 10000);
        }
        if (cloudLink === "online") {
          const data = await jsonFetch<DirListResult & { error?: string }>(
            `${settings.cloudUrl}/api/nodes/${enc(nodeId)}/fs/dirs${q}`,
            { headers: cloudHeaders },
            10000
          );
          if (data.error && !Array.isArray(data.entries)) {
            return { currentPath: dirPath ?? "", roots: [], entries: [], platform: "unknown", error: data.error };
          }
          return data;
        }
        return { currentPath: dirPath ?? "", roots: [], entries: [], platform: "unknown", error: "云端控制面未在线，无法浏览远程设备目录" };
      } catch (e) {
        return {
          currentPath: dirPath ?? "",
          roots: [],
          entries: [],
          platform: "unknown",
          error: e instanceof Error ? e.message : "读取目录失败",
        };
      }
    },
    [isDemo, isLocalNode, cloudLink, settings.localUrl, settings.cloudUrl, cloudHeaders]
  );

  const savePolicy = useCallback(
    (p: PolicyConfig,confirmTurbo=false,modeOnly=false) => savePolicyTargets(p, {
      confirmTurbo,modeOnly,
      localUrl: settings.localUrl,
      cloudUrl: settings.cloudUrl,
      cloudHeaders,
      localOnline: localLink === "online",
      cloudOnline: cloudLink === "online",
      demo: isDemo,
    }),
    [isDemo, localLink, cloudLink, settings.localUrl, settings.cloudUrl, cloudHeaders]
  );

  const chat = useCallback(
    async (message: string) => {
      if (isDemo) return "演示模式仅支持本机指令。";
      if (cloudLink !== "online") {
        return "Kivo 本地控制面暂未就绪，请稍候或在「派发记录与后台」检查后台服务状态。";
      }
      const r = await jsonFetch<{ reply?: string; error?: string }>(`${settings.cloudUrl}/api/chat`, { method: "POST", headers: cloudHeaders, body: JSON.stringify({ message }) }, 60000);
      return r.reply ?? r.error ?? "（无回复）";
    },
    [isDemo, cloudLink, settings.cloudUrl, cloudHeaders]
  );

  const chatStream = useCallback(
    async (message: string, onEvent: (ev: ChatStreamEvent) => void, signal?: AbortSignal, history?:import("@kivo/protocol").Dialogue[], memory?: import("@kivo/protocol").MemoryDocument) => {
      if (isDemo) {
        onEvent({ type: "done", reply: "演示模式仅支持本机指令。请试试「汇总当前状态」。", actions: [] });
        return;
      }
      if (cloudLink !== "online") {
        const msg = "Kivo 本地控制面暂未就绪，请稍候或在「派发记录与后台」检查后台服务状态。";
        onEvent({ type: "token", text: msg });
        onEvent({ type: "done", reply: msg, actions: [] });
        return;
      }
      const res = await fetch(`${settings.cloudUrl}/api/chat/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...cloudHeaders },
        body: JSON.stringify({ message,history,memory }),
        signal,
      });
      if (!res.ok) {
        onEvent({ type: "error", error: `HTTP ${res.status}` });
        return;
      }
      if (!res.body) {
        onEvent({ type: "error", error: "服务未返回内容" });
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          try {
            onEvent(JSON.parse(line.slice(5).trim()) as ChatStreamEvent);
          } catch {
            /* ignore */
          }
        }
      }
    },
    [isDemo, cloudLink, settings.cloudUrl, cloudHeaders]
  );

  const resetChat = useCallback(async () => {
    if (isDemo || cloudLink !== "online") return;
    await jsonFetch(`${settings.cloudUrl}/api/chat/reset`, { method: "POST", headers: cloudHeaders }).catch(() => undefined);
  }, [isDemo, cloudLink, settings.cloudUrl, cloudHeaders]);

  const voiceTurn = useCallback(
    async (text: string, onEvent: (ev: VoiceStreamEvent) => void, signal?: AbortSignal) => {
      if (isDemo) {
        onEvent({ type: "sentence", text: "演示模式仅支持本机指令。" });
        onEvent({ type: "done" });
        return;
      }
      if (cloudLink !== "online") {
        onEvent({ type: "sentence", text: "云端服务还没有启动，我暂时只能听，不能回答你。" });
        onEvent({ type: "done" });
        return;
      }
      const res = await fetch(`${settings.cloudUrl}/api/voice/turn`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...cloudHeaders },
        body: JSON.stringify({ text }),
        signal,
      });
      if (!res.ok || !res.body) {
        onEvent({ type: "error", error: "通话服务不可用（HTTP " + res.status + "）" });
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          try {
            onEvent(JSON.parse(line.slice(5).trim()) as VoiceStreamEvent);
          } catch {
            /* ignore */
          }
        }
      }
    },
    [isDemo, cloudLink, settings.cloudUrl, cloudHeaders]
  );

  const voiceInterrupt = useCallback(async () => {
    if (isDemo || cloudLink !== "online") return;
    await jsonFetch(`${settings.cloudUrl}/api/voice/interrupt`, { method: "POST", headers: cloudHeaders }).catch(() => undefined);
  }, [isDemo, cloudLink, settings.cloudUrl, cloudHeaders]);

  const transcribeWav = useCallback(
    async (wav: Blob) => {
      if (isDemo || cloudLink !== "online") return { ok: false, error: "云端服务未连接" };
      try {
        const res = await fetch(`${settings.cloudUrl}/api/voice/transcribe`, {
          method: "POST",
          headers: { "Content-Type": wav.type || "audio/wav", ...cloudHeaders },
          body: wav,
        });
        return (await res.json()) as { ok: boolean; text?: string; provider?: string; ms?: number; error?: string };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "语音识别请求失败" };
      }
    },
    [isDemo, cloudLink, settings.cloudUrl, cloudHeaders]
  );

  const fetchTtsAudio = useCallback(
    async (text: string, signal?: AbortSignal): Promise<Blob | null> => {
      if (isDemo || cloudLink !== "online") return null;
      try {
        const res = await fetch(`${settings.cloudUrl}/api/voice/tts`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...cloudHeaders },
          body: JSON.stringify({ text }),
          signal,
        });
        if (res.status === 204 || !res.ok) return null;
        return await res.blob();
      } catch {
        return null;
      }
    },
    [isDemo, cloudLink, settings.cloudUrl, cloudHeaders]
  );

  const applyModel = useCallback(
    async (p: LlmProfileInput) => {
      if (cloudLink !== "online") return false;
      const r = await jsonFetch<{ ok?: boolean }>(`${settings.cloudUrl}/api/voice/config`, {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({ llm: { protocol: p.protocol, baseUrl: p.baseUrl, model: p.model, apiKey: p.apiKey } }),
      }).catch(() => ({ ok: false }));
      return Boolean(r.ok);
    },
    [cloudLink, settings.cloudUrl, cloudHeaders]
  );

  const saveVoiceEngines = useCallback(
    async (patch: {
      mode?: "auto" | "cascade" | "realtime";
      autoFallback?: boolean;
      eotProfile?: "fast" | "balanced" | "patient";
      bargeInEnabled?: boolean;
      realtime?: Record<string, unknown>;
      asr?: Record<string, unknown>;
      tts?: Record<string, unknown>;
      clearRealtimeKey?: boolean;
    }) => {
      if (cloudLink !== "online") return false;
      const r = await jsonFetch<{ ok?: boolean }>(`${settings.cloudUrl}/api/voice/config`, {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify(patch),
      }).catch(() => ({ ok: false }));
      return Boolean(r.ok);
    },
    [cloudLink, settings.cloudUrl, cloudHeaders]
  );

  const testRealtimeVoice = useCallback(
    async (realtime: Record<string, unknown>) => {
      if (cloudLink !== "online") return { ok: false, error: "云端服务未连接" };
      return jsonFetch<{ ok: boolean; provider?: string; model?: string; handshakeMs?: number; error?: string }>(
        `${settings.cloudUrl}/api/voice/test-realtime`,
        { method: "POST", headers: cloudHeaders, body: JSON.stringify({ realtime }) },
        15000
      ).catch((e: Error) => ({ ok: false, error: e.message }));
    },
    [cloudLink, settings.cloudUrl, cloudHeaders]
  );

  const voiceWsUrl = useMemo(
    () => wsUrl(settings.cloudUrl, "/ws/voice", settings.cloudToken),
    [settings.cloudUrl, settings.cloudToken]
  );

  const testModel = useCallback(
    async (p: LlmProfileInput) => {
      if (cloudLink !== "online") return { ok: false, error: "本地控制面暂未连接" };
      return jsonFetch<{ ok: boolean; firstTokenMs?: number; sample?: string; error?: string }>(
        `${settings.cloudUrl}/api/llm/test`,
        { method: "POST", headers: cloudHeaders, body: JSON.stringify({ llm: p }) },
        30000
      ).catch((e: Error) => ({ ok: false, error: e.message }));
    },
    [cloudLink, settings.cloudUrl, cloudHeaders]
  );

  const getAlerts = useCallback(async () => {
    if (cloudLink !== "online") return null;
    return jsonFetch<Record<string, unknown>>(`${settings.cloudUrl}/api/alerts/config`, {
      headers: cloudHeaders,
    }).catch(() => null);
  }, [cloudLink, settings.cloudUrl, cloudHeaders]);

  const saveAlerts = useCallback(
    async (cfg: Record<string, string>) => {
      if (cloudLink !== "online") return false;
      const r = await jsonFetch<{ ok?: boolean }>(`${settings.cloudUrl}/api/alerts/config`, {
        method: "PUT",
        headers: cloudHeaders,
        body: JSON.stringify(cfg),
      }).catch(() => ({ ok: false }));
      return Boolean(r.ok);
    },
    [cloudLink, settings.cloudUrl, cloudHeaders]
  );

  const testAlerts = useCallback(async () => {
    if (cloudLink !== "online") return 0;
    const r = await jsonFetch<{ sent?: unknown[] }>(`${settings.cloudUrl}/api/alerts/test`, {
      method: "POST",
      headers: cloudHeaders,
      body: JSON.stringify({ subject: "来自 Kivo 控制台的测试告警" }),
    }).catch(() => ({ sent: [] }));
    return r.sent?.length ?? 0;
  }, [cloudLink, settings.cloudUrl, cloudHeaders]);

  const getLocalUplink = useCallback(async () => {
    if (localLink !== "online") return null;
    return jsonFetch<{ nodeId: string; displayName: string; cloudUrl: string; hasToken: boolean; cloudConnected: boolean }>(
      `${settings.localUrl}/api/uplink`
    ).catch(() => null);
  }, [localLink, settings.localUrl]);

  const pairLocalNode = useCallback(
    async (cfg: { cloudUrl: string; cloudToken?: string; displayName?: string }) => {
      const cleanHttp = cfg.cloudUrl
        .trim()
        .replace(/^ws(s?):\/\//i, "http$1://")
        .replace(/\/ws\/node\/?$/i, "")
        .replace(/\/+$/, "");
      if (!cleanHttp) return false;
      updateSettings({ cloudUrl: cleanHttp });
      if (localLink !== "online") return true;
      const wsTarget = `${cleanHttp.replace(/^http/i, "ws")}/ws/node`;
      const r = await jsonFetch<{ ok?: boolean }>(`${settings.localUrl}/api/uplink`, {
        method: "PUT",
        body: JSON.stringify({
          cloudUrl: wsTarget,
          cloudToken: cfg.cloudToken?.trim() || undefined,
          displayName: cfg.displayName?.trim() || undefined,
        }),
      }).catch(() => ({ ok: false }));
      return Boolean(r.ok);
    },
    [localLink, settings.localUrl, updateSettings]
  );

  const pairWithCodeOnLocalNode = useCallback(
    async (cfg: { cloudUrl: string; code: string; displayName?: string }) => {
      const isLocalControlPlane =
        cloudLink === "online" &&
        /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/*$/i.test(settings.cloudUrl);
      if (isLocalControlPlane) {
        const res = await fetch(`${settings.cloudUrl.replace(/\/+$/, "")}/api/peers/pair`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...cloudHeaders },
          body: JSON.stringify({
            targetUrl: cfg.cloudUrl,
            code: cfg.code,
            displayName: cfg.displayName,
          }),
        }).catch((e: Error) => new Response(JSON.stringify({ ok: false, error: e.message }), { status: 500 }));
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          sessionToken?: string;
          error?: string;
        };
        if (data.ok) {
          if (data.sessionToken && !settings.cloudToken?.trim()) {
            updateSettings({ cloudToken: data.sessionToken });
          }
          if (localLink === "online" && cfg.displayName?.trim()) {
            await jsonFetch(`${settings.localUrl}/api/node/name`, {
              method: "PUT",
              body: JSON.stringify({ displayName: cfg.displayName.trim() }),
            }).catch(() => undefined);
          }
          await refresh();
          return { ok: true };
        }
        return { ok: false, error: data.error ?? "关联失败" };
      }

      if (localLink !== "online") return { ok: false, error: "本机 Kivo 节点未启动，无法执行关联" };
      const res = await fetch(`${settings.localUrl}/api/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cfg),
      }).catch((e: Error) => new Response(JSON.stringify({ ok: false, error: e.message }), { status: 500 }));
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; httpBase?: string; error?: string };
      if (data.ok && data.httpBase) {
        updateSettings({ cloudUrl: data.httpBase });
        return { ok: true };
      }
      return { ok: false, error: data.error ?? "关联失败" };
    },
    [cloudLink, localLink, settings.cloudUrl, settings.cloudToken, settings.localUrl, cloudHeaders, updateSettings, refresh]
  );

  const generatePairingCode = useCallback(async () => {
    if (cloudLink !== "online") return { ok: false, error: "本机控制面未在线" };
    const r = await jsonFetch<{
      ok?: boolean;
      code?: string;
      expiresAt?: string;
      lanUrls?: string[];
      sessionToken?: string;
      error?: string;
    }>(
      `${settings.cloudUrl}/api/pairing/code`,
      { method: "POST", headers: cloudHeaders }
    ).catch((e: Error) => ({ ok: false, error: e.message }));
    if (r.ok && "sessionToken" in r && r.sessionToken && !settings.cloudToken?.trim()) {
      updateSettings({ cloudToken: r.sessionToken });
    }
    return { ok: Boolean(r.ok), ...r };
  }, [cloudLink, settings.cloudUrl, settings.cloudToken, cloudHeaders, updateSettings]);

  const renameDevice = useCallback(
    async (nodeId: string, displayName: string) => {
      const clean = displayName.trim().slice(0, 48);
      if (!clean) return { ok: false, error: "设备名称不能为空" };
      if (isDemo) {
        setDemoDeviceNames((prev) => ({ ...prev, [nodeId]: clean }));
        return { ok: true };
      }
      let ok = false;
      let lastError: string | undefined;
      if (isLocalNode(nodeId)) {
        const lr = await jsonFetch<{ ok?: boolean; error?: string }>(`${settings.localUrl}/api/node/name`, {
          method: "PUT",
          body: JSON.stringify({ displayName: clean }),
        }).catch((e: Error) => ({ ok: false, error: e.message }));
        if (lr.ok) ok = true;
        else lastError = lr.error;
      }
      if (cloudLink === "online") {
        const cr = await jsonFetch<{ ok?: boolean; error?: string }>(
          `${settings.cloudUrl}/api/devices/${encodeURIComponent(nodeId)}/name`,
          {
            method: "PUT",
            headers: cloudHeaders,
            body: JSON.stringify({ displayName: clean }),
          }
        ).catch((e: Error) => ({ ok: false, error: e.message }));
        if (cr.ok) ok = true;
        else lastError = cr.error ?? lastError;
      }
      if (ok) await refresh();
      return ok ? { ok: true } : { ok: false, error: lastError ?? "重命名失败" };
    },
    [isDemo, isLocalNode, cloudLink, settings.localUrl, settings.cloudUrl, cloudHeaders, refresh]
  );

  const unpairPeer = useCallback(
    async (peerId: string) => {
      if (cloudLink !== "online") return false;
      const r = await jsonFetch<{ ok?: boolean }>(
        `${settings.cloudUrl}/api/peers/${encodeURIComponent(peerId)}`,
        { method: "DELETE", headers: cloudHeaders }
      ).catch(() => ({ ok: false }));
      if (r.ok) await refresh();
      return Boolean(r.ok);
    },
    [cloudLink, settings.cloudUrl, cloudHeaders, refresh]
  );

  const reconcilePeersNow = useCallback(async () => {
    if (isDemo) return { ok: true, onlineCount: 1 };
    if (cloudLink !== "online") return { ok: false, error: "本机控制面暂未连接" };
    try {
      const r = await jsonFetch<{ ok?: boolean; peers?: Array<{ online?: boolean }>; error?: string }>(
        `${settings.cloudUrl.replace(/\/+$/, "")}/api/peers/reconcile`,
        { method: "POST", headers: { "Content-Type": "application/json", ...cloudHeaders }, body: "{}" },
        15_000,
      );
      await refresh();
      const onlineCount = Array.isArray(r.peers) ? r.peers.filter((p) => p.online).length : undefined;
      return { ok: Boolean(r.ok), onlineCount, error: r.error };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "寻址重连请求失败" };
    }
  }, [isDemo, cloudLink, settings.cloudUrl, cloudHeaders, refresh]);

  const probePeerEndpoint = useCallback(
    async (idOrNodeId: string, targetUrl: string) => {
      if (isDemo) return { ok: true, endpoint: targetUrl };
      if (cloudLink !== "online") return { ok: false, error: "本机控制面暂未连接" };
      try {
        const r = await jsonFetch<{ ok?: boolean; endpoint?: string; error?: string }>(
          `${settings.cloudUrl.replace(/\/+$/, "")}/api/peers/${encodeURIComponent(idOrNodeId)}/probe`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", ...cloudHeaders },
            body: JSON.stringify({ targetUrl }),
          },
          10_000,
        );
        if (r.ok) await refresh();
        return { ok: Boolean(r.ok), endpoint: r.endpoint, error: r.error };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "探测对端地址失败" };
      }
    },
    [isDemo, cloudLink, settings.cloudUrl, cloudHeaders, refresh],
  );

  const setRequirePairing = useCallback(
    async (enabled: boolean) => {
      if (cloudLink !== "online") return false;
      const r = await jsonFetch<{ ok?: boolean }>(`${settings.cloudUrl}/api/auth/settings`, {
        method: "PUT",
        headers: cloudHeaders,
        body: JSON.stringify({ requirePairing: enabled }),
      }).catch(() => ({ ok: false }));
      return Boolean(r.ok);
    },
    [cloudLink, settings.cloudUrl, cloudHeaders]
  );

  const setDeviceAccess = useCallback(
    async (nodeId: string, action: "allow" | "revoke" | "remove") => {
      if (cloudLink !== "online") return false;
      const enc = encodeURIComponent(nodeId);
      const url = action === "remove" ? `${settings.cloudUrl}/api/devices/${enc}` : `${settings.cloudUrl}/api/devices/${enc}/${action}`;
      const r = await jsonFetch<{ ok?: boolean }>(url, {
        method: action === "remove" ? "DELETE" : "POST",
        headers: cloudHeaders,
      }).catch(() => ({ ok: false }));
      return Boolean(r.ok);
    },
    [cloudLink, settings.cloudUrl, cloudHeaders]
  );

  const loginCloud = useCallback(
    async (password: string) => {
      try {
        const res = await fetch(`${settings.cloudUrl.replace(/\/+$/, "")}/api/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password }),
        });
        const data = (await res.json().catch(() => ({}))) as { ok?: boolean; sessionToken?: string; error?: string };
        if (res.ok && data.ok && data.sessionToken) {
          updateSettings({ cloudToken: data.sessionToken });
          setAuthLocked(false);
          return { ok: true };
        }
        return { ok: false, error: data.error ?? "密码不正确" };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "连接失败" };
      }
    },
    [settings.cloudUrl, updateSettings]
  );

  const setCloudPassword = useCallback(
    async (newPassword: string, currentPassword?: string) => {
      if (cloudLink !== "online") return { ok: false, error: "云端控制面未在线" };
      try {
        const res = await fetch(`${settings.cloudUrl.replace(/\/+$/, "")}/api/auth/password`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...cloudHeaders },
          body: JSON.stringify({ newPassword, currentPassword }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          passwordEnabled?: boolean;
          sessionToken?: string;
          error?: string;
        };
        if (res.ok && data.ok) {
          if (data.sessionToken) updateSettings({ cloudToken: data.sessionToken });
          else if (!data.passwordEnabled) updateSettings({ cloudToken: "" });
          return { ok: true, passwordEnabled: data.passwordEnabled };
        }
        return { ok: false, error: data.error ?? "设置密码失败" };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "请求失败" };
      }
    },
    [cloudLink, settings.cloudUrl, cloudHeaders, updateSettings]
  );

  const createHive = useCallback(
    async (input: {
      title?: string;
      goal: string;
      queen: HiveQueenConfig;
      maxConcurrency?: number;
      workers?: Array<Partial<HiveWorkerTask>>;
      autoPlan?: boolean;
    }) => {
      if (cloudLink !== "online") return { ok: false, error: "本地控制面暂未在线，请检查本机后台服务状态" };
      try {
        const data = await jsonFetch<{ ok?: boolean; hive?: HiveSession; error?: string }>(
          `${settings.cloudUrl}/api/hives`,
          { method: "POST", headers: cloudHeaders, body: JSON.stringify(input) },
          60_000
        );
        return { ok: Boolean(data.ok), hive: data.hive, error: data.error };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "创建蜂巢失败" };
      }
    },
    [cloudLink, settings.cloudUrl, cloudHeaders]
  );

  const updateHive = useCallback(
    async (hiveId: string, patch: Partial<Pick<HiveSession, "title" | "goal" | "maxConcurrency" | "queen" | "workers">>) => {
      if (cloudLink !== "online") return false;
      const r = await jsonFetch<{ ok?: boolean }>(
        `${settings.cloudUrl}/api/hives/${encodeURIComponent(hiveId)}`,
        { method: "PUT", headers: cloudHeaders, body: JSON.stringify(patch) }
      ).catch(() => ({ ok: false }));
      return Boolean(r.ok);
    },
    [cloudLink, settings.cloudUrl, cloudHeaders]
  );

  const deleteHive = useCallback(
    async (hiveId: string) => {
      if (cloudLink !== "online") return false;
      const r = await jsonFetch<{ ok?: boolean }>(
        `${settings.cloudUrl}/api/hives/${encodeURIComponent(hiveId)}`,
        { method: "DELETE", headers: cloudHeaders }
      ).catch(() => ({ ok: false }));
      return Boolean(r.ok);
    },
    [cloudLink, settings.cloudUrl, cloudHeaders]
  );

  const planHive = useCallback(
    async (hiveId: string) => {
      if (cloudLink !== "online") return { ok: false, error: "云端控制面未在线" };
      try {
        const data = await jsonFetch<{ ok?: boolean; hive?: HiveSession; error?: string }>(
          `${settings.cloudUrl}/api/hives/${encodeURIComponent(hiveId)}/plan`,
          { method: "POST", headers: cloudHeaders },
          60_000
        );
        return { ok: Boolean(data.ok), hive: data.hive, error: data.error };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "蜂后拆单失败" };
      }
    },
    [cloudLink, settings.cloudUrl, cloudHeaders]
  );

  const applyHivePlan = useCallback(
    async (hiveId: string, text: string) => {
      if (cloudLink !== "online") return { ok: false, error: "云端控制面未在线" };
      try {
        const data = await jsonFetch<{ ok?: boolean; hive?: HiveSession; error?: string }>(
          `${settings.cloudUrl}/api/hives/${encodeURIComponent(hiveId)}/apply-plan`,
          { method: "POST", headers: cloudHeaders, body: JSON.stringify({ text }) }
        );
        return { ok: Boolean(data.ok), hive: data.hive, error: data.error };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "导入计划失败" };
      }
    },
    [cloudLink, settings.cloudUrl, cloudHeaders]
  );

  const launchHive = useCallback(
    async (hiveId: string) => {
      if (cloudLink !== "online") return false;
      const r = await jsonFetch<{ ok?: boolean }>(
        `${settings.cloudUrl}/api/hives/${encodeURIComponent(hiveId)}/launch`,
        { method: "POST", headers: cloudHeaders },
        30_000
      ).catch(() => ({ ok: false }));
      return Boolean(r.ok);
    },
    [cloudLink, settings.cloudUrl, cloudHeaders]
  );

  const abortHive = useCallback(
    async (hiveId: string) => {
      if (cloudLink !== "online") return false;
      const r = await jsonFetch<{ ok?: boolean }>(
        `${settings.cloudUrl}/api/hives/${encodeURIComponent(hiveId)}/abort`,
        { method: "POST", headers: cloudHeaders },
        20_000
      ).catch(() => ({ ok: false }));
      return Boolean(r.ok);
    },
    [cloudLink, settings.cloudUrl, cloudHeaders]
  );

  const reviewHive = useCallback(
    async (hiveId: string) => {
      if (cloudLink !== "online") return false;
      const r = await jsonFetch<{ ok?: boolean }>(
        `${settings.cloudUrl}/api/hives/${encodeURIComponent(hiveId)}/review`,
        { method: "POST", headers: cloudHeaders },
        60_000
      ).catch(() => ({ ok: false }));
      return Boolean(r.ok);
    },
    [cloudLink, settings.cloudUrl, cloudHeaders]
  );

  const addHiveBlackboard = useCallback(
    async (hiveId: string, content: string, author?: string) => {
      if (cloudLink !== "online") return false;
      const r = await jsonFetch<{ ok?: boolean }>(
        `${settings.cloudUrl}/api/hives/${encodeURIComponent(hiveId)}/blackboard`,
        { method: "POST", headers: cloudHeaders, body: JSON.stringify({ content, author }) }
      ).catch(() => ({ ok: false }));
      return Boolean(r.ok);
    },
    [cloudLink, settings.cloudUrl, cloudHeaders]
  );

  const hiveWorkerAction = useCallback(
    async (hiveId: string, workerId: string, action: "launch" | "abort") => {
      if (cloudLink !== "online") return false;
      const r = await jsonFetch<{ ok?: boolean }>(
        `${settings.cloudUrl}/api/hives/${encodeURIComponent(hiveId)}/workers/${encodeURIComponent(workerId)}/${action}`,
        { method: "POST", headers: cloudHeaders },
        20_000
      ).catch(() => ({ ok: false }));
      return Boolean(r.ok);
    },
    [cloudLink, settings.cloudUrl, cloudHeaders]
  );

  const cuaWindows = useCallback(
    async (nodeId: string) => {
      if (isDemo) {
        return {
          nodeId,
          desktopLocked: false,
          capturedAt: new Date().toISOString(),
          windows: [
            { hwnd: "0x1a02f4", pid: 4820, processName: "WeChat.exe", title: "微信", bounds: { x: 180, y: 120, width: 980, height: 680 }, isForeground: true, isMinimized: false },
            { hwnd: "0x2b04c8", pid: 9120, processName: "msedge.exe", title: "创作者中心 - 发布作品", bounds: { x: 120, y: 80, width: 1280, height: 820 }, isForeground: false, isMinimized: false },
            { hwnd: "0x3c08a0", pid: 6304, processName: "notepad.exe", title: "实验周报草稿.md - 记事本", bounds: { x: 260, y: 160, width: 840, height: 560 }, isForeground: false, isMinimized: false },
          ],
        };
      }
      const enc = encodeURIComponent;
      try {
        if (isLocalNode(nodeId)) {
          return await jsonFetch<import("../../../../../packages/protocol/src/cua").CuaWindowListResult>(`${settings.localUrl}/api/cua/windows`, undefined, 12000);
        }
        if (cloudLink === "online") {
          return await jsonFetch<import("../../../../../packages/protocol/src/cua").CuaWindowListResult>(`${settings.cloudUrl}/api/nodes/${enc(nodeId)}/cua/windows`, { headers: cloudHeaders }, 15000);
        }
        return { nodeId, desktopLocked: false, capturedAt: new Date().toISOString(), windows: [], error: "目标设备未在线" };
      } catch (e) {
        return { nodeId, desktopLocked: false, capturedAt: new Date().toISOString(), windows: [], error: e instanceof Error ? e.message : "读取窗口失败" };
      }
    },
    [isDemo, isLocalNode, cloudLink, settings.localUrl, settings.cloudUrl, cloudHeaders]
  );

  const cuaInspect = useCallback(
    async (nodeId: string, hwnd: string, pid: number) => {
      if (isDemo) {
        return {
          hwnd,
          pid,
          processName: hwnd === "0x1a02f4" ? "WeChat.exe" : "msedge.exe",
          title: hwnd === "0x1a02f4" ? "微信" : "创作者中心 - 发布作品",
          desktopLocked: false,
          capturedAt: new Date().toISOString(),
          totalNodes: 28,
          redactedPasswords: 1,
          controls: [
            { refId: "c-1", controlType: "Edit", name: "搜索", automationId: "search_box", bounds: { x: 210, y: 150, width: 200, height: 28 }, enabled: true, focused: false, patterns: ["value"], depth: 2 },
            { refId: "c-2", controlType: "ListItem", name: "文件传输助手", automationId: "session_filehelper", bounds: { x: 210, y: 200, width: 220, height: 56 }, enabled: true, focused: false, patterns: ["invoke", "selection"], depth: 3 },
            { refId: "c-3", controlType: "Edit", name: "文件传输助手", automationId: "chat_input", bounds: { x: 460, y: 610, width: 640, height: 110 }, enabled: true, focused: true, patterns: ["value"], depth: 3 },
            { refId: "c-4", controlType: "Button", name: "发送(S)", automationId: "send_btn", bounds: { x: 1020, y: 740, width: 82, height: 32 }, enabled: true, focused: false, patterns: ["invoke"], depth: 3 },
          ],
        };
      }
      const enc = encodeURIComponent;
      const body = JSON.stringify({ hwnd, pid, maxNodes: 100 });
      try {
        if (isLocalNode(nodeId)) {
          return await jsonFetch<import("../../../../../packages/protocol/src/cua").CuaTreeSnapshot>(`${settings.localUrl}/api/cua/inspect`, { method: "POST", body }, 20000);
        }
        if (cloudLink === "online") {
          return await jsonFetch<import("../../../../../packages/protocol/src/cua").CuaTreeSnapshot>(`${settings.cloudUrl}/api/nodes/${enc(nodeId)}/cua/inspect`, { method: "POST", headers: cloudHeaders, body }, 25000);
        }
        return { hwnd, pid, processName: "", title: "", desktopLocked: false, capturedAt: new Date().toISOString(), totalNodes: 0, redactedPasswords: 0, controls: [], error: "设备未在线" };
      } catch (e) {
        return { hwnd, pid, processName: "", title: "", desktopLocked: false, capturedAt: new Date().toISOString(), totalNodes: 0, redactedPasswords: 0, controls: [], error: e instanceof Error ? e.message : "控件树读取失败" };
      }
    },
    [isDemo, isLocalNode, cloudLink, settings.localUrl, settings.cloudUrl, cloudHeaders]
  );

  const cuaRuns = useCallback(
    async (nodeId: string) => {
      if (isDemo) return [];
      const enc = encodeURIComponent;
      try {
        if (isLocalNode(nodeId)) {
          const r = await jsonFetch<{ runs?: import("../../../../../packages/protocol/src/cua").CuaRunSnapshot[] }>(`${settings.localUrl}/api/cua/runs`, undefined, 10000);
          return r.runs ?? [];
        }
        if (cloudLink === "online") {
          const r = await jsonFetch<{ runs?: import("../../../../../packages/protocol/src/cua").CuaRunSnapshot[] }>(`${settings.cloudUrl}/api/nodes/${enc(nodeId)}/cua/runs`, { headers: cloudHeaders }, 12000);
          return r.runs ?? [];
        }
      } catch {
        /* ignore */
      }
      return [];
    },
    [isDemo, isLocalNode, cloudLink, settings.localUrl, settings.cloudUrl, cloudHeaders]
  );

  const cuaStartRun = useCallback(
    async (nodeId: string, payload: Record<string, unknown>) => {
      if (isDemo) return { ok: false, error: "演示模式不执行真实桌面点击" };
      const enc = encodeURIComponent;
      try {
        if (isLocalNode(nodeId)) {
          const r = await jsonFetch<{ ok?: boolean; run?: import("../../../../../packages/protocol/src/cua").CuaRunSnapshot; error?: string }>(
            `${settings.localUrl}/api/cua/run`,
            { method: "POST", body: JSON.stringify(payload) },
            25000
          );
          return { ok: Boolean(r.ok && r.run), run: r.run, error: r.error };
        }
        if (cloudLink === "online") {
          const r = await jsonFetch<{ ok?: boolean; run?: import("../../../../../packages/protocol/src/cua").CuaRunSnapshot; error?: string }>(
            `${settings.cloudUrl}/api/nodes/${enc(nodeId)}/cua/run`,
            { method: "POST", headers: cloudHeaders, body: JSON.stringify(payload) },
            28000
          );
          return { ok: Boolean(r.ok && r.run), run: r.run, error: r.error };
        }
        return { ok: false, error: "目标设备未在线" };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "启动桌面操控失败" };
      }
    },
    [isDemo, isLocalNode, cloudLink, settings.localUrl, settings.cloudUrl, cloudHeaders]
  );

  const cuaApproveCommit = useCallback(
    async (nodeId: string, runId: string, allow: boolean, approvalId?:string) => {
      if (isDemo) return { ok: false, error: "演示模式不支持提交" };
      const enc = encodeURIComponent;
      try {
        if (isLocalNode(nodeId)) {
          const r = await jsonFetch<{ ok?: boolean; run?: import("../../../../../packages/protocol/src/cua").CuaRunSnapshot; error?: string }>(
            `${settings.localUrl}/api/cua/runs/${enc(runId)}/approve`,
            { method: "POST", body: JSON.stringify({ allow, approvalId }) },
            25000
          );
          return { ok: Boolean(r.ok && r.run), run: r.run, error: r.error };
        }
        if (cloudLink === "online") {
          const r = await jsonFetch<{ ok?: boolean; run?: import("../../../../../packages/protocol/src/cua").CuaRunSnapshot; error?: string }>(
            `${settings.cloudUrl}/api/nodes/${enc(nodeId)}/cua/runs/${enc(runId)}/approve`,
            { method: "POST", headers: cloudHeaders, body: JSON.stringify({ allow, approvalId }) },
            28000
          );
          return { ok: Boolean(r.ok && r.run), run: r.run, error: r.error };
        }
        return { ok: false, error: "设备未在线" };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "确认提交失败" };
      }
    },
    [isDemo, isLocalNode, cloudLink, settings.localUrl, settings.cloudUrl, cloudHeaders]
  );

  const cuaStopRun = useCallback(
    async (nodeId: string, runId: string, reason = "用户急停") => {
      if (isDemo) return { ok: true };
      const enc = encodeURIComponent;
      try {
        if (isLocalNode(nodeId)) {
          const r = await jsonFetch<{ ok?: boolean; run?: import("../../../../../packages/protocol/src/cua").CuaRunSnapshot; error?: string }>(
            `${settings.localUrl}/api/cua/runs/${enc(runId)}/stop`,
            { method: "POST", body: JSON.stringify({ reason }) },
            10000
          );
          return { ok: Boolean(r.ok), run: r.run, error: r.error };
        }
        if (cloudLink === "online") {
          const r = await jsonFetch<{ ok?: boolean; run?: import("../../../../../packages/protocol/src/cua").CuaRunSnapshot; error?: string }>(
            `${settings.cloudUrl}/api/nodes/${enc(nodeId)}/cua/runs/${enc(runId)}/stop`,
            { method: "POST", headers: cloudHeaders, body: JSON.stringify({ reason }) },
            10000
          );
          return { ok: Boolean(r.ok), run: r.run, error: r.error };
        }
        return { ok: false, error: "设备未在线" };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "停止失败" };
      }
    },
    [isDemo, isLocalNode, cloudLink, settings.localUrl, settings.cloudUrl, cloudHeaders]
  );

  const cuaEmergencyStop = useCallback(
    async (reason = "全局一键急停", hotkeyId?: string) => {
      if (isDemo) return {...await stopDesktop("演示"),message:"演示模式未连接真实设备"};
      const request = { method:"POST", body:JSON.stringify({reason}) };
      const expected = (cloud?.nodes || []).filter(n=>n.online || n.cuaActive).map(n=>n.nodeId);
      if (localNodeId) expected.push(localNodeId);
      const readStop = desktop?.localStopReceipt;
      const localReceipt = hotkeyId && readStop
        ? async () => await readStop(hotkeyId) ?? {}
        : undefined;
      return stopDesktop(localNodeId || "本机",
        localReceipt ?? (localLink==="online" || localNodeId ? () => jsonFetch(settings.localUrl+"/api/cua/revoke",request,3500) : undefined),
        cloudLink==="online" || cloud ? () => jsonFetch(settings.cloudUrl+"/api/cua/emergency-stop",{...request,headers:cloudHeaders},9500) : undefined,
        expected);
    },
    [isDemo, localLink, cloudLink, settings.localUrl, settings.cloudUrl, cloudHeaders,localNodeId,cloud]
  );

  const notifySkillsChanged = useCallback(async () => {
    if (isDemo || cloudLink !== "online" || !settings.cloudToken.trim()) return;
    await fetch(`${settings.cloudUrl.replace(/\/+$/, "")}/api/skills/notify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...cloudHeaders },
      body: "{}",
    }).catch(() => {});
  }, [isDemo, cloudLink, settings.cloudUrl, settings.cloudToken, cloudHeaders]);

  const pullPeerSkill = useCallback(
    async (item: { peerId?: string; originNodeId?: string; name: string; sha256: string; aliasName?: string }) => {
      if (isDemo) return { ok: true, adoptedName: item.aliasName || item.name };
      if (cloudLink !== "online" || !settings.cloudToken.trim()) {
        return { ok: false, error: "本地控制面暂未连接" };
      }
      try {
        const res = await jsonFetch<{ ok?: boolean; adoptedName?: string; error?: string }>(
          `${settings.cloudUrl.replace(/\/+$/, "")}/api/peers/skills/pull`,
          { method: "POST", headers: { "Content-Type": "application/json", ...cloudHeaders }, body: JSON.stringify(item) },
          25_000,
        );
        if (res.ok) await refresh();
        return { ok: Boolean(res.ok), adoptedName: res.adoptedName, error: res.error };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "拉取远程 Skill 失败" };
      }
    },
    [isDemo, cloudLink, settings.cloudUrl, settings.cloudToken, cloudHeaders, refresh],
  );

  const stableLlmProfileJson = cloud?.llmProfile ? JSON.stringify(cloud.llmProfile) : "";
  const stableLlmProfile = useMemo(
    () => (stableLlmProfileJson ? (JSON.parse(stableLlmProfileJson) as CloudSnapshot["llmProfile"]) : undefined),
    [stableLlmProfileJson],
  );
  const stableVoiceProfileJson = cloud?.voiceProfile ? JSON.stringify(cloud.voiceProfile) : "";
  const stableVoiceProfile = useMemo(
    () => (stableVoiceProfileJson ? (JSON.parse(stableVoiceProfileJson) as CloudSnapshot["voiceProfile"]) : undefined),
    [stableVoiceProfileJson],
  );

  const value: KivoContextValue = {
    settings,
    updateSettings,
    setHiddenAgents,
    setAgentVisible,
    updateSessionMeta,
    listNodeDirs,
    nodes,
    localNodeId,
    policy: isDemo ? demoPolicy : policy,
    controllerPolicy: isDemo || cloudLink !== "online" ? undefined : cloud?.policy,
    events,
    notifications: cloud?.notifications ?? [],
    llmProfile: stableLlmProfile,
    voiceProfile: stableVoiceProfile,
    serverInfo: cloud?.serverInfo,
    authInfo: cloud?.authInfo,
    peerLinks: cloud?.peerLinks ?? [],
    pairedDevices: cloud?.pairedDevices ?? [],
    renameDevice,
    unpairPeer,
    reconcilePeersNow,
    probePeerEndpoint,
    hives: cloud?.hives ?? [],
    cloudMemory: cloud?.preferences?.memory,
    cloudCompanion: cloud?.preferences?.companion,
    cloudPrompts: cloud?.preferences?.prompts,
    peerSkills: cloud?.peerSkills ?? [],
    notifySkillsChanged,
    pullPeerSkill,
    authLocked,
    alertsConfigured: cloud?.alertsConfigured,
    link: { local: localLink, cloud: cloudLink },
    source,
    isDemo,
    tick,
    refresh,
    fetchDetail,
    fetchQuota,
    deliveries:isDemo||cloudLink!=="online"?[]:cloud?.deliveries??[],
    deliveryMode:isDemo||cloudLink!=="online"?undefined:cloud?.deliveryMode,
    controllerCollect:!isDemo && cloudLink==="online" && cloud?.artifactCollect===true &&
      !!settings.cloudToken?.trim() && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/*$/i.test(settings.cloudUrl),
    autoCollectNodes:cloud?.autoCollectNodes??[],
    controllerChecks:cloudLink==="online" && cloud?.artifactCheck===true,
    async deliveryAction(id,action){
      if(isDemo||cloudLink!=="online"||!cloud?.deliveryMode)throw Error("本机控制面未连接");
      const r=await jsonFetch<ReceiptResult & {ok:boolean}>(settings.cloudUrl+"/api/deliveries/"+encodeURIComponent(id)+"/"+action,{method:"POST",headers:cloudHeaders},11000);
      if(!r.ok)throw Error("记录已变化");
      return r;
    },
    dispatch,
    abortSession,
    focusSession,
    resolveApproval,
    inboxFiles: cloud?.inboxFiles ?? [],
    latestInboxFile,
    dismissLatestInboxFile: () => setLatestInboxFile(null),
    pushFileToPeer: async (targetNodeId: string, filePath: string) => {
      if (isDemo) {
        const fake: InboxFileItem = {
          transferId: "demo-transfer",
          senderPeerId: "demo",
          senderNodeId: localNodeId ?? "local",
          senderName: "此电脑",
          fileName: filePath.split(/[\\/]/).pop() || "demo.txt",
          savedPath: filePath,
          savedDir: filePath,
          bytes: 1024,
          sha256: "0".repeat(64),
          receivedAt: new Date().toISOString(),
          elapsedMs: 18,
        };
        return { ok: true, receipt: fake };
      }
      try {
        const res = await fetch(`${settings.cloudUrl.replace(/\/+$/, "")}/api/peers/files/push`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...cloudHeaders },
          body: JSON.stringify({ targetNodeId, filePath }),
        });
        const d = (await res.json().catch(() => ({}))) as { ok?: boolean; receipt?: InboxFileItem; error?: string };
        return res.ok && d.ok ? { ok: true, receipt: d.receipt } : { ok: false, error: d.error || `HTTP ${res.status}` };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "投递文件失败" };
      }
    },
    shareHandoffCards: cloud?.preferences?.shareHandoffCards !== false,
    setShareHandoffCards: async (enabled: boolean) => {
      if (isDemo) return true;
      try {
        const res = await fetch(`${settings.cloudUrl.replace(/\/+$/, "")}/api/handoff/settings`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", ...cloudHeaders },
          body: JSON.stringify({ shareHandoffCards: enabled }),
        });
        await refresh();
        return res.ok;
      } catch {
        return false;
      }
    },
    fetchSessionHandoff: async (nodeId: string, adapterType: string, sessionId: string) => {
      const enc = encodeURIComponent;
      if (isDemo) {
        return {
          ok: true,
          cached: false,
          card: {
            cardId: `${nodeId}:${adapterType}:${sessionId}`,
            nodeId,
            nodeName: nodes.find((n) => n.nodeId === nodeId)?.displayName || nodeId,
            adapterType,
            sessionId,
            title: "演示会话续接",
            updatedAt: new Date().toISOString(),
            generatedAt: new Date().toISOString(),
            markdown: `# 跨设备 / 跨 Agent 续接交接卡\n- **原会话**: 演示会话 (${sessionId})\n\n## 三、本次续接要求\n请继续推进：\n`,
          },
        };
      }
      try {
        const url = isLocalNode(nodeId)
          ? `${settings.localUrl.replace(/\/+$/, "")}/api/sessions/${enc(adapterType)}/${enc(sessionId)}/handoff`
          : `${settings.cloudUrl.replace(/\/+$/, "")}/api/nodes/${enc(nodeId)}/sessions/${enc(adapterType)}/${enc(sessionId)}/handoff`;
        const res = await fetch(url, { headers: isLocalNode(nodeId) ? undefined : cloudHeaders });
        const d = (await res.json().catch(() => ({}))) as any;
        if (!res.ok || !d?.ok) {
          return { ok: false, error: d?.error || `HTTP ${res.status}` };
        }
        return {
          ok: true,
          cached: Boolean(d.cached),
          cachedAt: d.cachedAt,
          sourceOffline: Boolean(d.sourceOffline),
          card: d.card as HandoffCardData,
        };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "读取会话交接卡失败" };
      }
    },
    fetchCachedHandoffs: async () => {
      if (isDemo || cloudLink !== "online") return [];
      try {
        const res = await fetch(`${settings.cloudUrl.replace(/\/+$/, "")}/api/handoff/cached`, {
          headers: cloudHeaders,
        });
        if (!res.ok) return [];
        const d = (await res.json().catch(() => ({}))) as { cards?: Array<HandoffCardData & { cachedAt: string; peerOnline: boolean }> };
        return Array.isArray(d.cards) ? d.cards : [];
      } catch {
        return [];
      }
    },
    savePolicy,
    chat,
    chatStream,
    resetChat,
    voiceTurn,
    voiceInterrupt,
    voiceWsUrl,
    transcribeWav,
    fetchTtsAudio,
    applyModel,
    saveVoiceEngines,
    testRealtimeVoice,
    testModel,
    getAlerts,
    saveAlerts,
    testAlerts,
    getLocalUplink,
    pairLocalNode,
    pairWithCodeOnLocalNode,
    generatePairingCode,
    setRequirePairing,
    setDeviceAccess,
    loginCloud,
    setCloudPassword,
    createHive,
    updateHive,
    deleteHive,
    planHive,
    applyHivePlan,
    launchHive,
    abortHive,
    reviewHive,
    addHiveBlackboard,
    hiveWorkerAction,
    cuaWindows,
    cuaInspect,
    cuaRuns,
    cuaStartRun,
    cuaApproveCommit,
    cuaStopRun,
    cuaEmergencyStop,
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

const demoPolicy: PolicyConfig = {
  tier: "copilot",
  approvalTimeoutSec: 180,
  escalateToIm: true,
  escalateToEmail: true,
  workspaceWhitelist: ["D:\\Kivo", "D:\\projects"],
  commandBlacklist: ["rm -rf /", "git push --force", "format "],
  rules: [],
};

export function useKivo(): KivoContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useKivo must be used inside <KivoProvider>");
  return v;
}
