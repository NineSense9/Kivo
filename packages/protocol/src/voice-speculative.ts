/**
 * Pillar 2: Voice Streaming "Think-While-Listening" Side-Effect-Free Speculative Prefetcher
 *
 * Inspired by Speculative Execution in Voice Agents (arXiv:2610.07641) and
 * Heartbeat Thinking (arXiv:2610.26233):
 *   - Analyzes partial streaming ASR transcripts (< 1ms local predictor, zero extra LLM calls)
 *   - Dispatches STRICTLY READ-ONLY cross-device prefetches while the user is still speaking
 *   - Deduplicates in-flight promises so tool calls join an already-running RPC instead of re-issuing it
 *   - Detects mid-utterance user self-corrections ("不对/换成/算了") and safely discards stale cache entries
 */

export type ReadOnlyPrefetchKind = "cua_windows" | "node_snapshot" | "workspace_files";

export interface KnownVoiceNodeRef {
  nodeId: string;
  displayName: string;
  aliases?: string[];
  online?: boolean;
  isLocal?: boolean;
}

export interface SpeculativePrefetchIntent {
  nodeId: string;
  kind: ReadOnlyPrefetchKind;
  windowHint?: string;
  confidence: number;
  reason: string;
}

export interface SpeculativeSelfCorrectionResult {
  corrected: boolean;
  marker?: string;
  invalidatedNodeIds: string[];
}

export interface SpeculativePrefetchTelemetry {
  prefetchesIssued: number;
  cacheHits: number;
  inFlightJoins: number;
  cacheMisses: number;
  selfCorrectionRollbacks: number;
  savedLatencyMsTotal: number;
}

const DESKTOP_CUA_HINT_RE =
  /(微信|wechat|weixin|文件传输助手|记事本|notepad|浏览器|edge|chrome|创作者|发布|小红书|视频号|b站|bilibili|公众号|窗口|桌面|\b(?:desktop|window|browser)\b)/i;

const FILE_HINT_RE =
  /(文件|报告|拉取|取回|下载|pdf|docx|xlsx|csv|实验记录|代码|目录|产物|\b(?:files?|reports?|documents?|folders?|artifacts?|logs?)\b)/i;

const STATUS_HINT_RE =
  /(进度|跑完|完成|状态|卡住|报错|codex|antigravity|claude|dsh|workbuddy|agent|额度|\b(?:status|progress|quota)\b)/i;

const ACTION_VERB_RE =
  /(?:帮我|请|看看|看下|看一下|查一下|查下|查看|拉一下|拉取|取回|发给|发送到|填到|填入|打开|切到|切换|检查|找一下|找到|同步|传给|截一下|操控|操作|控制|跑完没|怎么样了|好了吗|还在跑|有没有|list|check|open|send|pull|fetch|show|find)/i;

const QA_EXCLUSION_RE =
  /(?:什么是|为什么|怎么实现|原理是什么|区别是什么|介绍一下|解释一下|帮我写一篇|写个论文|翻译一下|对比一下|what\s+is|how\s+does|explain\s+why|difference\s+between)/i;

const SELF_CORRECTION_RE =
  /(?:不对|等等|算了|换成|改为|改去|不是这台|别用|换一台|说错了|wait\s+no|actually\s+use|scratch\s+that|instead\s+of)/i;

function matchExplicitNodes(text: string, knownNodes: KnownVoiceNodeRef[]): string[] {
  const lower = text.toLowerCase();
  const matched: string[] = [];
  for (const node of knownNodes) {
    if (node.online === false) continue;
    const names = [node.displayName, node.nodeId, ...(node.aliases ?? [])]
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.length >= 2);
    if (names.some((n) => lower.includes(n))) {
      matched.push(node.nodeId);
    }
  }
  return matched;
}

function matchMentionedNodes(text: string, knownNodes: KnownVoiceNodeRef[]): string[] {
  const matched = matchExplicitNodes(text, knownNodes);
  if (matched.length === 0) {
    const online = knownNodes.filter((n) => n.online !== false);
    if (online.length === 1) matched.push(online[0].nodeId);
    else {
      const local = online.find((n) => n.isLocal);
      if (local) matched.push(local.nodeId);
    }
  }
  return matched;
}

/**
 * Predict strictly read-only cross-device prefetches from a partial streaming ASR transcript.
 * NEVER predicts mutating operations (dispatch, send, click, delete, write).
 * Guards against non-action chitchat and conceptual Q&A to keep spurious RPC rate near 0%.
 */
export function predictSpeculativePrefetches(
  partialTranscript: string,
  knownNodes: KnownVoiceNodeRef[],
): SpeculativePrefetchIntent[] {
  const text = String(partialTranscript ?? "").trim();
  if (text.length < 4 || knownNodes.length === 0) return [];
  if (QA_EXCLUSION_RE.test(text) && !matchExplicitNodes(text, knownNodes).length) return [];

  // If the trailing clause contains an active self-correction, only parse text AFTER the last repair marker!
  const repairMatches = [...text.matchAll(new RegExp(SELF_CORRECTION_RE.source, "gi"))];
  const activeClause =
    repairMatches.length > 0
      ? text.slice((repairMatches[repairMatches.length - 1].index ?? 0) + repairMatches[repairMatches.length - 1][0].length).trim()
      : text;
  if (activeClause.length < 2) return [];
  if (QA_EXCLUSION_RE.test(activeClause)) return [];

  const explicitNodes = matchExplicitNodes(activeClause, knownNodes);
  const hasActionVerb = ACTION_VERB_RE.test(text);
  // Require either an actionable verb OR an explicit target device name to prevent chitchat false positives
  if (!hasActionVerb && explicitNodes.length === 0) return [];

  const targetNodes = explicitNodes.length > 0 ? explicitNodes : matchMentionedNodes(activeClause, knownNodes);
  if (targetNodes.length === 0) return [];

  const intents: SpeculativePrefetchIntent[] = [];
  const cuaMatch = activeClause.match(DESKTOP_CUA_HINT_RE);
  if (cuaMatch) {
    for (const nodeId of targetNodes) {
      intents.push({
        nodeId,
        kind: "cua_windows",
        windowHint: cuaMatch[1],
        confidence: 0.88,
        reason: `流式语音提及桌面窗口关键词「${cuaMatch[1]}」`,
      });
    }
  }
  if (FILE_HINT_RE.test(activeClause)) {
    for (const nodeId of targetNodes) {
      intents.push({
        nodeId,
        kind: "workspace_files",
        confidence: 0.78,
        reason: "流式语音提及文件/产物检索",
      });
    }
  }
  if (STATUS_HINT_RE.test(activeClause)) {
    for (const nodeId of targetNodes) {
      intents.push({
        nodeId,
        kind: "node_snapshot",
        confidence: 0.82,
        reason: "流式语音提及设备或 Agent 状态",
      });
    }
  }
  return intents;
}

/**
 * Detect whether the user self-corrected mid-utterance between partial and final transcript,
 * identifying any node prefetches that must be discarded.
 */
export function detectVoiceSelfCorrection(
  previousPartial: string,
  latestText: string,
  knownNodes: KnownVoiceNodeRef[],
): SpeculativeSelfCorrectionResult {
  const m = latestText.match(SELF_CORRECTION_RE);
  if (!m) return { corrected: false, invalidatedNodeIds: [] };
  const prevNodes = matchMentionedNodes(previousPartial, knownNodes);
  const afterRepair = latestText.slice((m.index ?? 0) + m[0].length);
  const nextNodes = new Set(matchMentionedNodes(afterRepair, knownNodes));
  const invalidatedNodeIds = prevNodes.filter((id) => !nextNodes.has(id));
  return {
    corrected: true,
    marker: m[0],
    invalidatedNodeIds: invalidatedNodeIds.length > 0 ? invalidatedNodeIds : prevNodes,
  };
}

interface CacheEntry<T> {
  key: string;
  nodeId: string;
  kind: ReadOnlyPrefetchKind;
  startedAt: number;
  completedAt?: number;
  durationMs?: number;
  expiresAt: number;
  promise: Promise<T>;
  resolved?: { ok: true; value: T } | { ok: false };
}

/**
 * Read-only speculative prefetch cache with in-flight promise joining and TTL expiry.
 */
export class SpeculativePrefetchCache {
  private readonly entries = new Map<string, CacheEntry<unknown>>();
  private readonly ttlMs: number;
  private readonly stats: SpeculativePrefetchTelemetry = {
    prefetchesIssued: 0,
    cacheHits: 0,
    inFlightJoins: 0,
    cacheMisses: 0,
    selfCorrectionRollbacks: 0,
    savedLatencyMsTotal: 0,
  };

  constructor(ttlMs = 4500) {
    this.ttlMs = ttlMs;
  }

  private static makeKey(nodeId: string, kind: ReadOnlyPrefetchKind): string {
    return `${nodeId}::${kind}`;
  }

  /**
   * Launch a read-only speculative fetch if not already warm or in-flight.
   */
  speculate<T>(nodeId: string, kind: ReadOnlyPrefetchKind, fetcher: () => Promise<T>, now = Date.now()): boolean {
    const key = SpeculativePrefetchCache.makeKey(nodeId, kind);
    const existing = this.entries.get(key);
    if (existing && existing.expiresAt > now) {
      return false;
    }
    this.stats.prefetchesIssued++;
    const entry: CacheEntry<T> = {
      key,
      nodeId,
      kind,
      startedAt: now,
      expiresAt: now + this.ttlMs,
      promise: Promise.resolve() as Promise<T>,
    };
    entry.promise = fetcher().then(
      (value) => {
        const doneAt = Date.now();
        entry.completedAt = doneAt;
        entry.durationMs = Math.max(0, doneAt - entry.startedAt);
        entry.expiresAt = doneAt + this.ttlMs;
        entry.resolved = { ok: true, value };
        return value;
      },
      (err) => {
        entry.resolved = { ok: false };
        this.entries.delete(key);
        throw err;
      },
    );
    // Prevent unhandled rejection if speculative task fails before consumer arrives
    entry.promise.catch(() => undefined);
    this.entries.set(key, entry as CacheEntry<unknown>);
    return true;
  }

  /**
   * Consume a warm result or join an already-in-flight speculative RPC.
   * Returns `{ hit: false }` if no valid speculative entry exists.
   */
  async consume<T>(
    nodeId: string,
    kind: ReadOnlyPrefetchKind,
    now = Date.now(),
  ): Promise<{ hit: true; value: T; savedMs: number; joinedInFlight: boolean } | { hit: false }> {
    const key = SpeculativePrefetchCache.makeKey(nodeId, kind);
    const entry = this.entries.get(key) as CacheEntry<T> | undefined;
    if (!entry || entry.expiresAt <= now) {
      if (entry) this.entries.delete(key);
      this.stats.cacheMisses++;
      return { hit: false };
    }
    this.entries.delete(key);
    if (entry.resolved?.ok) {
      const savedMs = entry.durationMs ?? 0;
      this.stats.cacheHits++;
      this.stats.savedLatencyMsTotal += savedMs;
      return { hit: true, value: entry.resolved.value, savedMs, joinedInFlight: false };
    }
    const waitStart = Date.now();
    try {
      const value = await entry.promise;
      const waitedMs = Math.max(0, Date.now() - waitStart);
      const totalRpcMs = entry.durationMs ?? Math.max(waitedMs, Date.now() - entry.startedAt);
      const savedMs = Math.max(0, totalRpcMs - waitedMs);
      this.stats.inFlightJoins++;
      this.stats.savedLatencyMsTotal += savedMs;
      return { hit: true, value, savedMs, joinedInFlight: true };
    } catch {
      this.stats.cacheMisses++;
      return { hit: false };
    }
  }

  invalidateNode(nodeId: string, bySelfCorrection = false): number {
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (entry.nodeId === nodeId) {
        this.entries.delete(key);
        removed++;
      }
    }
    if (bySelfCorrection && removed > 0) this.stats.selfCorrectionRollbacks += removed;
    return removed;
  }

  clear(): void {
    this.entries.clear();
  }

  getTelemetry(): SpeculativePrefetchTelemetry {
    return { ...this.stats };
  }
}
