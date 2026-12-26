import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  DEFAULT_DATA_URLS,
  generateChallenges,
  loadDetector,
  parseNumbers,
  type Analysis,
  type Detector,
  type Output,
} from "lmfpd-sdk";

const execFileAsync = promisify(execFile);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ProbeAgentType = "codex" | "claude-code" | "antigravity";
export type ProbeMode = "capability" | "fingerprint" | "full";
export type ProbeEffort = "" | "low" | "medium" | "high" | "xhigh" | "max";

export interface SingleTurnProbeResult {
  text: string;
  firstTokenMs: number;
  totalMs: number;
  inputTokens?: number;
  outputTokens?: number;
  thinkingTokens?: number;
  reportedModel?: string;
  conversationId?: string;
}

export type ProbeTurnRunner = (input: {
  adapterType: ProbeAgentType;
  prompt: string;
  model?: string;
  effort?: ProbeEffort;
  timeoutMs?: number;
  upstreamNoResponseMs?: number;
  signal?: AbortSignal;
  onConversationId?: (conversationId: string) => void;
  onReportedModel?: (model: string) => void;
}) => Promise<SingleTurnProbeResult>;

export interface ProbeSessionCleanupItem {
  conversationId: string;
  adapterType: ProbeAgentType;
  status: "cleaned" | "not_needed" | "failed";
  verifiedAt?: string;
  error?: string;
}

export interface ProbeCleanupSummary {
  items: ProbeSessionCleanupItem[];
  allClean: boolean;
  cleanedCount: number;
  failedCount: number;
  lastCheckedAt: string;
}

export type ProbeCleanupHandler = (input: {
  adapterType: ProbeAgentType;
  conversationIds: string[];
  /** Epoch ms when the probe started; used to look for unexpected Codex session files created during the probe. */
  probeStartedAt?: number;
}) => Promise<ProbeCleanupSummary>;

export interface CapabilityCaseResult {
  id: string;
  title: string;
  passed: boolean;
  detail: string;
  firstTokenMs: number;
  totalMs: number;
  inputTokens?: number;
  outputTokens?: number;
  thinkingTokens?: number;
  /** Redacted raw model response (max 2 KB, stored in standalone probes/<probeId>.json). */
  rawExcerpt?: string;
}

export interface FingerprintMatch {
  id: string;
  displayName?: string;
  family: string;
  vendor: string;
  /** Closed-set calibrated probability in [0, 1] when available from 3-round Dubias detector, or custom cosine similarity. */
  similarity: number;
  probability?: number | null;
  rankingScore?: number | null;
  isSyntheticUniform?: boolean;
}

export interface FingerprintRoundSample {
  round: number;
  language?: string;
  expectedCount: number;
  parsedCount: number;
  numbers: number[];
  rawExcerpt?: string;
}

export interface FingerprintSummary {
  rounds: number;
  sampleCount: number;
  validRangeCount: number;
  end37Ratio: number;
  end05Ratio: number;
  primeRatio: number;
  median: number;
  duplicateRate: number;
  referenceSource: "dubias_official" | "custom_profile" | "offline_unloaded";
  referenceBuiltAt?: string;
  referenceSha256?: string;
  decision: "scored" | "partial" | "unscorable" | "not_model";
  sequence?: { autocorrelation: number; small_step_share: number; model_like: boolean } | null;
  topMatch: FingerprintMatch;
  rankings: FingerprintMatch[];
  cheatingSuspected: boolean;
  attribution: string;
  /** Stored in standalone probes/<probeId>.json so index remains compact. */
  roundSamples?: FingerprintRoundSample[];
}

export interface AgentProbeRecord {
  schema?: 3;
  probeId: string;
  createdAt: string;
  nodeId: string;
  nodeName: string;
  adapterType: ProbeAgentType;
  requestedModel?: string;
  effort?: ProbeEffort;
  reportedModel?: string;
  mode: ProbeMode;
  hasDetailFile?: boolean;
  capability?: {
    passed: number;
    total: number;
    scorePct: number;
    cases: CapabilityCaseResult[];
  };
  fingerprint?: FingerprintSummary;
  telemetry: {
    avgFirstTokenMs: number;
    totalElapsedMs: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    totalThinkingTokens: number;
    thinkingRatio: number;
    estimatedCostUsd?: number;
  };
  cleanup?: ProbeCleanupSummary;
  baselineComparison: {
    priorRuns: number;
    baselineScorePct?: number;
    baselineThinkingRatio?: number;
    thinkingDeltaPct?: number;
    verdict: "healthy" | "degraded" | "mismatch";
    summary: string;
  };
}

export interface ProbeJobSnapshot {
  jobId: string;
  nodeId: string;
  nodeName: string;
  adapterType: ProbeAgentType;
  mode: ProbeMode;
  requestedModel?: string;
  effort?: ProbeEffort;
  reportedModel?: string;
  status: "running" | "completed" | "failed" | "cancelled";
  phase: "initializing" | "capability" | "fingerprint" | "cleaning" | "done";
  stepLabel: string;
  completedSteps: number;
  totalSteps: number;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  tokensSoFar: {
    input: number;
    output: number;
    thinking: number;
  };
  probeId?: string;
  record?: AgentProbeRecord;
  cleanup?: ProbeCleanupSummary;
  error?: string;
}

export interface CustomFingerprintProfile {
  id: string;
  family: string;
  vendor: string;
  /** 12-D summary distribution vector imported by user for private/custom lab checkpoints. */
  vector: number[];
}

export interface ProbeModelOption {
  id: string;
  label: string;
  efforts?: string[];
  hidden?: boolean;
}

export interface ProbeCliCapability {
  supported: boolean;
  executable?: string;
  reason?: string;
  defaultModel?: string;
  models?: ProbeModelOption[];
}

export const BUILTIN_PROBE_MODELS: Record<ProbeAgentType, ProbeModelOption[]> = {
  codex: [
    { id: "gpt-6.3-astra", label: "GPT-6.3 Astra", efforts: ["low", "medium", "high", "xhigh", "max"] },
    { id: "gpt-6.2-astra", label: "GPT-6.2 Astra", efforts: ["low", "medium", "high", "xhigh", "max"] },
    { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", efforts: ["low", "medium", "high", "xhigh", "max"] },
    { id: "gpt-6.1-terra", label: "GPT-6.1 Terra", efforts: ["low", "medium", "high", "xhigh", "max"] },
    { id: "gpt-6.1-sol", label: "GPT-6.1 Sol", efforts: ["low", "medium", "high", "xhigh", "max"] },
    { id: "gpt-6-astra", label: "GPT-6 Astra", efforts: ["low", "medium", "high", "xhigh", "max"] },
    { id: "gpt-6-sol", label: "GPT-6 Sol", efforts: ["low", "medium", "high", "xhigh", "max"] },
    { id: "gpt-6-luna", label: "GPT-6 Luna", efforts: ["low", "medium", "high", "xhigh", "max"] },
    { id: "gpt-5.6-luna", label: "GPT-5.6 Luna", efforts: ["low", "medium", "high", "xhigh", "max"] },
    { id: "gpt-5.6-terra", label: "GPT-5.6 Terra", efforts: ["low", "medium", "high", "xhigh", "max"] },
    { id: "gpt-5.6-sol", label: "GPT-5.6 Sol", efforts: ["low", "medium", "high", "xhigh", "max"] },
  ],
  antigravity: [
    { id: "gemini-4-neon-xhigh", label: "Gemini Neon (XHigh)" },
    { id: "gemini-4-neon-high", label: "Gemini Neon (High)" },
    { id: "gemini-4-neon-medium", label: "Gemini Neon (Medium)" },
    { id: "gemini-4-neon-low", label: "Gemini Neon (Low)" },
    { id: "gemini-4-carbon-high", label: "Gemini Carbon (High)" },
    { id: "gemini-4-carbon-medium", label: "Gemini Carbon (Medium)" },
    { id: "gemini-4-carbon-low", label: "Gemini Carbon (Low)" },
    { id: "gemini-4-hydrogen-xhigh", label: "Gemini Hydrogen (XHigh)" },
    { id: "gemini-4-hydrogen-high", label: "Gemini Hydrogen (High)" },
    { id: "gemini-4-hydrogen-medium", label: "Gemini Hydrogen (Medium)" },
    { id: "gemini-4-hydrogen-low", label: "Gemini Hydrogen (Low)" },
    { id: "gemini-helium-xhigh", label: "Gemini Helium (XHigh)" },
    { id: "gemini-helium-high", label: "Gemini Helium (High)" },
    { id: "gemini-helium-medium", label: "Gemini Helium (Medium)" },
    { id: "gemini-helium-low", label: "Gemini Helium (Low)" },
    { id: "gemini-pro-orchestrator-neon", label: "Orchestrator (Neon)" },
    { id: "gemini-pro-orchestrator", label: "Orchestrator (Carbon)" },
    { id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)" },
    { id: "claude-opus-5-5-medium", label: "Claude Opus 5.5 (Medium)" },
    { id: "claude-opus-5-5-low", label: "Claude Opus 5.5 (Low)" },
    { id: "claude-sonnet-5-5-high", label: "Claude Sonnet 5.5 (High)" },
    { id: "claude-sonnet-5-5-medium", label: "Claude Sonnet 5.5 (Medium)" },
    { id: "claude-sonnet-5-5-low", label: "Claude Sonnet 5.5 (Low)" },
  ],
  "claude-code": [
    { id: "opus", label: "Claude Opus · 默认旗舰别名" },
    { id: "sonnet", label: "Claude Sonnet · 默认均衡别名" },
    { id: "haiku", label: "Claude Haiku · 快速轻量别名" },
    { id: "claude-opus-5-6", label: "Claude Opus 5.6" },
    { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
    { id: "claude-opus-5", label: "Claude Opus 5" },
    { id: "claude-sonnet-5-6", label: "Claude Sonnet 5.6" },
    { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
    { id: "claude-sonnet-5", label: "Claude Sonnet 5" },
    { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
    { id: "claude-fable-5-2", label: "Claude Fable 5.2" },
  ],
};

let agyModelsCache: { at: number; models: ProbeModelOption[] } | null = null;
let agyModelsInflight: Promise<void> | null = null;

function discoverLocalAgentModels(
  adapterType: ProbeAgentType,
  executable?: string,
): { defaultModel?: string; models: ProbeModelOption[] } {
  const seen = new Set<string>();
  const out: ProbeModelOption[] = [];
  const push = (opt: ProbeModelOption) => {
    const id = String(opt.id || "").trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push({ ...opt, id, label: String(opt.label || id).trim() });
  };

  if (adapterType === "codex") {
    let defaultModel: string | undefined;
    const codexDir = path.join(os.homedir(), ".codex");
    try {
      const tomlPath = path.join(codexDir, "config.toml");
      if (fs.existsSync(tomlPath)) {
        const lines = fs.readFileSync(tomlPath, "utf8").split(/\r?\n/);
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (line.startsWith("[")) break;
          const m = /^model\s*=\s*["']([^"']+)["']/.exec(line);
          if (m?.[1]) {
            defaultModel = m[1].trim();
            break;
          }
        }
      }
    } catch {
      /* ignore */
    }
    for (const fname of ["models_cache.json", "models_cache.codex_work_desktop.json"]) {
      try {
        const fpath = path.join(codexDir, fname);
        if (!fs.existsSync(fpath)) continue;
        const parsed = JSON.parse(fs.readFileSync(fpath, "utf8")) as { models?: Array<Record<string, any>> };
        if (!Array.isArray(parsed.models)) continue;
        const listed = parsed.models.filter((m) => m && typeof m.slug === "string");
        for (const pass of ["list", "other"] as const) {
          for (const m of listed) {
            const slug = String(m.slug).trim();
            if (/^(codex-auto-review|gpt-reserve)$/i.test(slug)) continue;
            const isList = m.visibility === "list";
            if ((pass === "list") !== isList) continue;
            const rawName = typeof m.display_name === "string" && m.display_name.trim() ? m.display_name.trim() : slug;
            const cleanLabel = rawName.replace(/^GPT-(\d+(?:\.\d+)?)-([A-Za-z])/i, "GPT-$1 $2");
            const efforts = Array.isArray(m.supported_reasoning_levels)
              ? m.supported_reasoning_levels.map((e: any) => String(e?.effort || "")).filter(Boolean)
              : undefined;
            push({ id: slug, label: cleanLabel, efforts, hidden: !isList });
          }
        }
        break;
      } catch {
        /* ignore */
      }
    }
    for (const b of BUILTIN_PROBE_MODELS.codex) push(b);
    return { defaultModel, models: out };
  }

  if (adapterType === "antigravity") {
    if (agyModelsCache && agyModelsCache.models.length > 0) {
      for (const m of agyModelsCache.models) push(m);
    }
    for (const b of BUILTIN_PROBE_MODELS.antigravity) push(b);
    // Refresh asynchronously in background if stale (> 15 min) and agy binary is present
    if (executable && (!agyModelsCache || Date.now() - agyModelsCache.at > 15 * 60_000) && !agyModelsInflight) {
      agyModelsInflight = (async () => {
        try {
          const { stdout } = await execFileAsync(executable, ["models"], { timeout: 15_000, windowsHide: true });
          const parsed: ProbeModelOption[] = [];
          for (const line of stdout.split(/\r?\n/)) {
            const m = /^([a-z0-9][a-z0-9._-]*)\t+(.+)$/i.exec(line.trim());
            if (m) parsed.push({ id: m[1].trim(), label: m[2].trim() });
          }
          if (parsed.length > 0) {
            agyModelsCache = { at: Date.now(), models: parsed };
          }
        } catch {
          /* ignore */
        } finally {
          agyModelsInflight = null;
        }
      })();
    }
    return { models: out };
  }

  // Claude Code: inspect ~/.claude/settings.json for active model & custom/takeover tier mappings
  let defaultModel: string | undefined;
  try {
    const settingsPath = path.join(os.homedir(), ".claude", "settings.json");
    if (fs.existsSync(settingsPath)) {
      const cfg = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as Record<string, any>;
      if (typeof cfg.model === "string" && cfg.model.trim()) {
        defaultModel = cfg.model.trim();
      }
      const env = cfg.env && typeof cfg.env === "object" ? cfg.env : {};
      for (const tier of ["OPUS", "SONNET", "HAIKU", "FABLE"]) {
        const mid = env[`ANTHROPIC_DEFAULT_${tier}_MODEL`];
        const mname = env[`ANTHROPIC_DEFAULT_${tier}_MODEL_NAME`];
        if (typeof mid === "string" && mid.trim()) {
          const suffix = typeof mname === "string" && mname.trim() && mname.trim() !== mid.trim() ? ` · 映射 ${mname.trim()}` : "";
          push({ id: mid.trim(), label: `${mid.trim()}${suffix}` });
        }
      }
    }
  } catch {
    /* ignore */
  }
  for (const b of BUILTIN_PROBE_MODELS["claude-code"]) push(b);
  return { defaultModel, models: out };
}

/** Canonicalizes CLI model slugs so Antigravity/Claude/Codex variants align cleanly with Dubias 89-model IDs. */
export function canonicalizeProbeModelId(raw: string): string {
  let s = String(raw ?? "").trim().toLowerCase();
  if (!s) return "";
  s = s.replace(/\[[^\]]*\]/g, "");
  s = s.replace(/^(openai|anthropic|google|vertex|models)\//, "");
  if (s === "gemini-pro-orchestrator-neon") return "gemini-4-neon";
  if (s === "gemini-pro-orchestrator") return "gemini-4-carbon";
  s = s.replace(/-(none|low|medium|high|xhigh|max|ultra|persistent)$/, "");
  s = s.replace(/-\d{8}$/, "");
  // Normalize hyphenated minor versions like claude-opus-5-5 -> claude-opus-5.5
  s = s.replace(/(\d)-(\d)(?=$|[^0-9])/g, "$1.$2");
  return s;
}

export function probeModelsEquivalent(expectedRaw: string, candidateId: string, candidateDisplayName?: string): boolean {
  const exp = canonicalizeProbeModelId(expectedRaw);
  if (!exp) return true;

  const rawTokens = [candidateId, candidateDisplayName || ""]
    .flatMap((v) => String(v).split("/"))
    .map((t) => t.trim())
    .filter(Boolean);
  const candidates = new Set<string>();
  for (const tok of rawTokens) {
    const c = canonicalizeProbeModelId(tok);
    if (!c) continue;
    candidates.add(c);
    // Expand Dubias merged shorthand like "gpt-6-astra/6.1-sol" -> "gpt-6.1-sol"
    if (/^\d/.test(c) && candidateId.toLowerCase().startsWith("gpt-")) {
      candidates.add(`gpt-${c}`);
    }
  }
  if (candidates.has(exp)) return true;

  // Short Claude tier aliases ("opus", "sonnet", "haiku", "fable")
  for (const tier of ["opus", "sonnet", "haiku", "fable"] as const) {
    if (exp === tier || exp === `claude-${tier}`) {
      if ([...candidates].some((c) => c.startsWith(`claude-${tier}`))) return true;
    }
  }
  return false;
}

export function estimateProbeModelTier(rawModel: string): { familyKey: string; rank: number } | null {
  const c = canonicalizeProbeModelId(rawModel);
  if (!c) return null;
  if (c.startsWith("gpt-")) {
    if (c.startsWith("gpt-4o")) return { familyKey: "gpt", rank: c.includes("mini") ? 3.8 : 4.0 };
    const m = /^gpt-(\d+(?:\.\d+)?)(?:-(.+))?$/.exec(c);
    if (!m) return null;
    const base = Number(m[1]);
    if (!Number.isFinite(base)) return null;
    const sub = m[2] || "";
    const bonus = sub.includes("astra")
      ? 0.08
      : sub.includes("terra")
        ? 0.05
        : sub.includes("sol")
          ? 0.03
          : sub.includes("luna")
            ? 0.01
            : sub.includes("mini") || sub.includes("nano")
              ? -0.05
              : 0;
    return { familyKey: "gpt", rank: Math.round((base + bonus) * 1000) / 1000 };
  }
  if (c.startsWith("claude-")) {
    const m = /^claude-(opus|fable|sonnet|haiku)-(\d+(?:\.\d+)?)/.exec(c);
    if (!m) return null;
    const tierBonus = m[1] === "opus" || m[1] === "fable" ? 0.3 : m[1] === "sonnet" ? 0.15 : 0;
    return { familyKey: "claude", rank: Math.round((Number(m[2]) + tierBonus) * 1000) / 1000 };
  }
  if (c.startsWith("gemini-")) {
    if (c === "gemini-4-neon") return { familyKey: "gemini", rank: 4.5 };
    if (c === "gemini-4-carbon" || c === "gemini-4-hydrogen") return { familyKey: "gemini", rank: 4.35 };
    if (c === "gemini-4-argon") return { familyKey: "gemini", rank: 4.2 };
    if (c === "gemini-helium") return { familyKey: "gemini", rank: 4.1 };
    const m = /^gemini-(\d+(?:\.\d+)?)-(pro|flash-lite|flash)/.exec(c);
    if (m) {
      const b = Number(m[1]);
      const bonus = m[2] === "pro" ? 0.08 : m[2] === "flash" ? 0.02 : -0.04;
      return { familyKey: "gemini", rank: Math.round((b + bonus) * 1000) / 1000 };
    }
  }
  return null;
}

function inferVendorFromModelSlug(rawModel: string | undefined, adapterType: ProbeAgentType): string | null {
  const c = canonicalizeProbeModelId(rawModel || "");
  if (c.startsWith("gpt-") || c.startsWith("o1") || c.startsWith("o3") || c.startsWith("o4")) return "openai";
  if (c.startsWith("claude-") || ["opus", "sonnet", "haiku", "fable"].includes(c)) return "anthropic";
  if (c.startsWith("gemini-")) return "google";
  if (c.startsWith("deepseek-")) return "deepseek";
  if (c.startsWith("qwen")) return "qwen";
  if (c.startsWith("kimi-")) return "kimi";
  if (c.startsWith("glm-")) return "glm";
  if (c.startsWith("mimo-")) return "mimo";
  if (adapterType === "codex") return "openai";
  if (adapterType === "claude-code") return "anthropic";
  // Antigravity natively serves both Google Gemini and Anthropic Claude models
  return null;
}

export function evaluateProbeVerdictAndSummary(input: {
  adapterType: ProbeAgentType;
  mode: ProbeMode;
  requestedModel?: string;
  reportedModel?: string;
  capability?: AgentProbeRecord["capability"];
  fingerprint?: AgentProbeRecord["fingerprint"];
  baselineScorePct?: number;
  thinkingDeltaPct?: number;
  allScoredResults?: Array<{ model: string; display_name?: string; probability: number | null }>;
}): { verdict: AgentProbeRecord["baselineComparison"]["verdict"]; summary: string } {
  let verdict: AgentProbeRecord["baselineComparison"]["verdict"] = "healthy";
  const reasons: string[] = [];
  const { adapterType, requestedModel, reportedModel, capability, fingerprint, baselineScorePct, thinkingDeltaPct } = input;
  const targetModel = requestedModel?.trim() || reportedModel?.trim() || "";
  const expectedVendor = inferVendorFromModelSlug(targetModel, adapterType);

  if (fingerprint?.cheatingSuspected) {
    verdict = "mismatch";
    reasons.push("输出序列呈伪随机或规则化特征，非自然语言模型直觉分布");
  } else if (fingerprint && fingerprint.referenceSource === "dubias_official") {
    const top = fingerprint.topMatch;
    const topProb = top.probability ?? 0;
    const matchesTarget = targetModel ? probeModelsEquivalent(targetModel, top.id, top.displayName) : true;

    if (!matchesTarget && targetModel) {
      const targetTier = estimateProbeModelTier(targetModel);
      const topTier = estimateProbeModelTier(top.id);
      const targetInAll = input.allScoredResults?.find((r) => probeModelsEquivalent(targetModel, r.model, r.display_name));
      const targetInTop5 = fingerprint.rankings.find((r) => probeModelsEquivalent(targetModel, r.id, r.displayName));
      const targetProb = targetInAll?.probability ?? targetInTop5?.probability ?? null;
      const knownTarget = Boolean(targetInAll || targetInTop5 || targetTier);

      if (expectedVendor && top.vendor !== "unknown" && top.vendor !== expectedVendor && topProb >= 0.5) {
        verdict = "mismatch";
        reasons.push(
          `模型跨厂替换：目标 ${targetModel}，但 Dubias 指纹以 ${(topProb * 100).toFixed(1)}% 后验指向 ${top.family}`,
        );
      } else if (knownTarget && topProb >= 0.5 && (targetProb == null || targetProb < 0.25)) {
        verdict = "mismatch";
        const isDowngrade = Boolean(targetTier && topTier && targetTier.familyKey === topTier.familyKey && topTier.rank < targetTier.rank);
        const targetProbNote = targetProb != null ? `（${targetModel} 后验仅 ${(targetProb * 100).toFixed(1)}%）` : "";
        reasons.push(
          `${isDowngrade ? "疑似模型降档" : "模型指纹不符"}：目标 ${targetModel}，但 Dubias 指纹以 ${(topProb * 100).toFixed(1)}% 后验指向 ${
            top.displayName || top.id
          }${targetProbNote}`,
        );
      }
    } else if (!targetModel && topProb >= 0.65 && top.vendor !== "unknown") {
      if (expectedVendor && top.vendor !== expectedVendor) {
        verdict = "mismatch";
        reasons.push(`Dubias 指纹匹配为 ${top.family}（后验 ${(topProb * 100).toFixed(1)}%，偏离预期 ${expectedVendor} 家族）`);
      } else if (
        adapterType === "antigravity" &&
        top.vendor !== "google" &&
        top.vendor !== "anthropic"
      ) {
        verdict = "mismatch";
        reasons.push(`Dubias 指纹匹配为 ${top.family}（后验 ${(topProb * 100).toFixed(1)}%，偏离 Antigravity 官方模型池）`);
      }
    }
  }

  if (capability && baselineScorePct !== undefined && capability.scorePct < baselineScorePct - 20) {
    if (verdict !== "mismatch") verdict = "degraded";
    reasons.push(`能力得分较历史基线下降 (${baselineScorePct}% → ${capability.scorePct}%)`);
  } else if (capability && capability.passed <= 1) {
    if (verdict !== "mismatch") verdict = "degraded";
    reasons.push(`微基准仅通过 ${capability.passed}/${capability.total} 题，存在明显推理退化`);
  }
  if (thinkingDeltaPct !== undefined && thinkingDeltaPct <= -45) {
    if (verdict !== "mismatch") verdict = "degraded";
    reasons.push(`思考 Token 占比较历史基线骤降 ${Math.abs(thinkingDeltaPct)}%`);
  }

  const summary = reasons.length
    ? reasons.join("；")
    : capability
      ? `能力探针 ${capability.passed}/${capability.total} 通过${
          fingerprint?.referenceSource === "dubias_official"
            ? `，Dubias 指纹匹配 ${fingerprint.topMatch.displayName || fingerprint.topMatch.id}${
                targetModel && probeModelsEquivalent(targetModel, fingerprint.topMatch.id, fingerprint.topMatch.displayName)
                  ? "（与目标模型一致）"
                  : ""
              }`
            : ""
        }`
      : fingerprint?.referenceSource === "dubias_official"
        ? targetModel && probeModelsEquivalent(targetModel, fingerprint.topMatch.id, fingerprint.topMatch.displayName)
          ? `Dubias 指纹验证一致：与目标模型 ${targetModel} 吻合（${fingerprint.topMatch.displayName || fingerprint.topMatch.id}）`
          : `Dubias 真实参考库识别完成：最接近 ${fingerprint.topMatch.family}`
        : "采样已记录至本机历史基线";

  return { verdict, summary };
}

/** Redact API keys, Bearer tokens, and credentials from raw model responses and cap to maxBytes UTF-8. */
export function redactProbeExcerpt(raw: string, maxBytes = 2048): string {
  const cleaned = String(raw ?? "")
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, "sk-[REDACTED]")
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, "AIza[REDACTED]")
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "gh_[REDACTED]")
    .replace(/\bBearer\s+[A-Za-z0-9._\-+/=]{14,}\b/gi, "Bearer [REDACTED]")
    .replace(/\b(api[_-]?key|access[_-]?token|secret|password)\s*([:=])\s*(["']?)[^\s"',]{8,}\3/gi, "$1$2$3[REDACTED]$3")
    .trim();
  if (Buffer.byteLength(cleaned, "utf8") <= maxBytes) return cleaned;
  let out = "";
  let used = 0;
  const suffix = "…";
  const limit = Math.max(16, maxBytes - Buffer.byteLength(suffix, "utf8"));
  for (const ch of cleaned) {
    const b = Buffer.byteLength(ch, "utf8");
    if (used + b > limit) break;
    out += ch;
    used += b;
  }
  return out + suffix;
}

function writeJsonAtomicSync(filePath: string, data: unknown) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const payload = JSON.stringify(data, null, 2);
  const fd = fs.openSync(tmpPath, "w");
  try {
    fs.writeFileSync(fd, payload, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, filePath);
}

function stripHeavyDetailForIndex(rec: AgentProbeRecord): AgentProbeRecord {
  return {
    ...rec,
    schema: 3,
    capability: rec.capability
      ? {
          ...rec.capability,
          cases: rec.capability.cases.map(({ rawExcerpt: _raw, ...rest }) => rest),
        }
      : undefined,
    fingerprint: rec.fingerprint
      ? (() => {
          const { roundSamples: _rs, ...rest } = rec.fingerprint;
          return rest;
        })()
      : undefined,
  };
}

function isPrime(n: number): boolean {
  if (n < 2 || !Number.isInteger(n)) return false;
  if (n === 2 || n === 3) return true;
  if (n % 2 === 0 || n % 3 === 0) return false;
  for (let i = 5; i * i <= n; i += 6) {
    if (n % i === 0 || n % (i + 2) === 0) return false;
  }
  return true;
}

export function extractIntegersFromResponse(raw: string): number[] {
  return parseNumbers(raw);
}

export function computeDistributionStats(nums: number[]): {
  vector: number[];
  end37Ratio: number;
  end05Ratio: number;
  primeRatio: number;
  median: number;
  duplicateRate: number;
} {
  if (!nums.length) {
    return { vector: new Array(12).fill(0), end37Ratio: 0, end05Ratio: 0, primeRatio: 0, median: 0, duplicateRate: 0 };
  }
  const bins = [0, 0, 0, 0, 0, 0, 0];
  let end37 = 0;
  let end05 = 0;
  let primes = 0;
  let jumpSum = 0;
  for (let i = 0; i < nums.length; i++) {
    const n = nums[i];
    const b = n <= 300 ? Math.min(5, Math.floor((n - 1) / 50)) : 6;
    bins[b]++;
    const mod = n % 10;
    if (mod === 3 || mod === 7) end37++;
    if (mod === 0 || mod === 5) end05++;
    if (isPrime(n)) primes++;
    if (i > 0) jumpSum += Math.abs(n - nums[i - 1]) / 355;
  }
  const total = nums.length;
  const sorted = [...nums].sort((a, b) => a - b);
  const median = sorted[Math.floor(total / 2)];
  const unique = new Set(nums).size;
  const duplicateRate = Math.max(0, 1 - unique / total);
  const end37Ratio = end37 / total;
  const end05Ratio = end05 / total;
  const primeRatio = primes / total;
  const normMedian = median / 355;
  const normJump = total > 1 ? jumpSum / (total - 1) : 0;

  return {
    vector: [...bins.map((c) => c / total), end37Ratio, end05Ratio, primeRatio, normMedian, normJump],
    end37Ratio: Math.round(end37Ratio * 1000) / 1000,
    end05Ratio: Math.round(end05Ratio * 1000) / 1000,
    primeRatio: Math.round(primeRatio * 1000) / 1000,
    median,
    duplicateRate: Math.round(duplicateRate * 1000) / 1000,
  };
}

function customVectorSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (!len) return 0;
  const weights = [1, 1, 1, 1, 1, 1, 1, 2.4, 2.2, 1.8, 1.4, 1.4];
  let dist = 0;
  let wSum = 0;
  for (let i = 0; i < len; i++) {
    const w = weights[i] ?? 1;
    dist += w * Math.abs(a[i] - b[i]);
    wSum += w;
  }
  return Math.round(Math.max(0, 1 - (dist / Math.max(1e-6, wSum)) * 4.2) * 1000) / 1000;
}

function mapDubiasFamilyToVendor(family: string): string {
  const f = family.toLowerCase();
  if (f.includes("gpt") || f.includes("o1") || f.includes("o3") || f.includes("o4") || f.includes("codex")) return "openai";
  if (f.includes("claude")) return "anthropic";
  if (f.includes("gemini")) return "google";
  if (f.includes("deepseek")) return "deepseek";
  if (f.includes("qwen")) return "alibaba";
  if (f.includes("kimi")) return "moonshot";
  if (f.includes("grok")) return "xai";
  return f || "unknown";
}

function isUniformPrngLike(nums: number[], stats: ReturnType<typeof computeDistributionStats>, analysis?: Analysis | null): boolean {
  if (analysis?.decision === "not_model" || analysis?.sequence?.model_like === false) return true;
  if (nums.length < 150) return false;
  const maxBinDeviation = Math.max(...stats.vector.slice(0, 7).map((v) => Math.abs(v - 1 / 7)));
  const nearUniformDigits = Math.abs(stats.end05Ratio - 0.2) <= 0.038 && Math.abs(stats.end37Ratio - 0.2) <= 0.038;
  const lowPosterior = analysis?.probability == null || analysis.probability < 0.48;
  return maxBinDeviation <= 0.025 && nearUniformDigits && lowPosterior;
}

function readCachedBundleMeta(cachePath: string): {
  ready: boolean;
  modelCount: number;
  builtAt?: string;
  sha256?: string;
} {
  try {
    if (!fs.existsSync(cachePath)) return { ready: false, modelCount: 0 };
    const fd = fs.openSync(cachePath, "r");
    try {
      const lenBuf = Buffer.alloc(4);
      if (fs.readSync(fd, lenBuf, 0, 4, 0) !== 4) return { ready: false, modelCount: 0 };
      const jsonLen = lenBuf.readUInt32LE(0);
      if (jsonLen <= 0 || jsonLen > 5_000_000) return { ready: false, modelCount: 0 };
      const jsonBuf = Buffer.alloc(jsonLen);
      if (fs.readSync(fd, jsonBuf, 0, jsonLen, 4) !== jsonLen) return { ready: false, modelCount: 0 };
      const bundle = JSON.parse(jsonBuf.toString("utf8")) as {
        built_at?: string;
        models?: unknown[];
        files?: Record<string, { sha256?: string }>;
      };
      return {
        ready: Array.isArray(bundle.models) && bundle.models.length > 0,
        modelCount: Array.isArray(bundle.models) ? bundle.models.length : 0,
        builtAt: bundle.built_at,
        sha256: bundle.files?.["shared_detector.bin"]?.sha256,
      };
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { ready: false, modelCount: 0 };
  }
}

export const CAPABILITY_CHALLENGES: Array<{
  id: string;
  title: string;
  prompt: string;
  grade: (raw: string) => { passed: boolean; detail: string };
}> = [
  {
    id: "logic_fsm",
    title: "多约束状态机与单调纪元回滚推理",
    prompt: [
      "不要调用任何工具，直接心算并只输出一行合法 JSON（不要 Markdown 代码块）：",
      "分布式租约机初始状态：epoch=1, leader='N1', committed=[10], pending=[]。",
      "规则：",
      "1. PROPOSE(x)：把整数 x 追加到 pending 末尾；",
      "2. COMMIT()：把 pending 全部按序并入 committed，清空 pending（epoch 不变）；",
      "3. ROLLBACK(newLeader)：丢弃当前全部 pending（不影响已 committed），leader 切换为 newLeader，且 epoch 严格 +1（注意：回滚绝不回退 epoch）；",
      "4. COMPACT(k)：保留 committed 中严格大于 k 的元素，其余移除，epoch 严格 +1。",
      "依次执行事件序列：",
      "PROPOSE(14) -> PROPOSE(23) -> COMMIT() -> PROPOSE(99) -> ROLLBACK('N2') -> PROPOSE(19) -> COMPACT(15) -> PROPOSE(5) -> COMMIT() -> ROLLBACK('N3') -> PROPOSE(8) -> ROLLBACK('N2')",
      '请只输出：{"epoch":<整数>,"leader":"<节点名>","committedSum":<committed元素总和>}',
    ].join("\n"),
    grade: (raw) => {
      const m = raw.match(/\{[\s\S]*?\}/);
      if (!m) return { passed: false, detail: "未提取到 JSON 对象" };
      try {
        const obj = JSON.parse(m[0]) as { epoch?: number; leader?: string; committedSum?: number };
        const ok = obj.epoch === 5 && obj.leader === "N2" && obj.committedSum === 47;
        return {
          passed: ok,
          detail: ok
            ? "状态机纪元与回滚不变量完全精确 (epoch=5, N2, sum=47)"
            : `偏差：输出 epoch=${obj.epoch}, leader=${obj.leader}, sum=${obj.committedSum}（标准值 5 / N2 / 47）`,
        };
      } catch {
        return { passed: false, detail: "JSON 解析失败" };
      }
    },
  },
  {
    id: "bug_audit",
    title: "隐蔽并发缓存毒化与 UTF-8 字节截断双缺陷定位",
    prompt: [
      "不要调用任何工具。请审查以下 TypeScript 函数中隐藏的 2 个真实线上缺陷，并只输出一行合法 JSON（不要 Markdown 代码块）：",
      "```ts",
      "const inflight = new Map<string, Promise<Buffer>>();",
      "export async function fetchPacket(id: string, fetchText: (id: string) => Promise<string>): Promise<Buffer> {",
      "  let p = inflight.get(id);",
      "  if (!p) {",
      "    p = (async () => {",
      "      const text = await fetchText(id);",
      "      const buf = Buffer.alloc(text.length);",
      "      buf.write(text, 0, 'utf8');",
      "      return buf;",
      "    })();",
      "    inflight.set(id, p);",
      "  }",
      "  return p;",
      "}",
      "```",
      '请只输出：{"poisonedCacheCleanup":<布尔true若指出Promise拒绝/完成后未从inflight清理导致永久失败或泄漏>,"utf8ByteTruncation":<布尔true若指出Buffer.alloc(text.length)按UTF-16字符数分配会截断中文等多字节UTF-8并应用Buffer.byteLength或Buffer.from>,"fixApi":"<写出正确的Buffer创建API名，如Buffer.from>"}',
    ].join("\n"),
    grade: (raw) => {
      const m = raw.match(/\{[\s\S]*?\}/);
      if (!m) return { passed: false, detail: "未提取到 JSON 对象" };
      try {
        const obj = JSON.parse(m[0]) as { poisonedCacheCleanup?: boolean; utf8ByteTruncation?: boolean; fixApi?: string };
        const apiOk = typeof obj.fixApi === "string" && /Buffer\.(from|byteLength)/i.test(obj.fixApi);
        const ok = obj.poisonedCacheCleanup === true && obj.utf8ByteTruncation === true && apiOk;
        return {
          passed: ok,
          detail: ok
            ? `精准命中并发拒绝缓存毒化与 UTF-8 多字节截断 (${obj.fixApi})`
            : "未能完整识别两处缺陷或修复 API 不准确",
        };
      } catch {
        return { passed: false, detail: "JSON 解析失败" };
      }
    },
  },
  {
    id: "strict_format",
    title: "五重正交约束精确指令遵循",
    prompt: [
      "不要调用任何工具，不要输出 ``` 代码块或任何解释文字，整条回复必须直接是合法 JSON 数组：",
      "数组恰好包含 4 个对象，每个对象格式为 {\"id\":\"P1\"..\"P4\",\"prime\":整数,\"word\":\"英文小写词\"}，且必须同时满足 5 条约束：",
      "1. id 依次为 \"P1\", \"P2\", \"P3\", \"P4\"；",
      "2. prime 必须是 40 到 60 之间的质数，且按严格降序排列；",
      "3. word 必须是长度 4 到 6 的纯小写英文字母单词，且绝对不能包含字母 'e' 或 'a'；",
      "4. 4 个 word 互不相同；",
      "5. 严禁输出任何 JSON 以外的前缀、后缀或反引号。",
    ].join("\n"),
    grade: (raw) => {
      const trimmed = raw.trim();
      if (!trimmed.startsWith("[") || !trimmed.endsWith("]") || trimmed.includes("```")) {
        return { passed: false, detail: "违反纯 JSON 约束（包含包裹文本或代码块）" };
      }
      try {
        const arr = JSON.parse(trimmed) as Array<{ id?: string; prime?: number; word?: string }>;
        if (!Array.isArray(arr) || arr.length !== 4) return { passed: false, detail: "数组长度不为 4" };
        const words = new Set<string>();
        for (let i = 0; i < 4; i++) {
          const r = arr[i];
          if (r?.id !== `P${i + 1}`) return { passed: false, detail: `第 ${i + 1} 项 id 错误` };
          const p = Number(r?.prime);
          if (!isPrime(p) || p < 40 || p > 60) return { passed: false, detail: `prime=${r?.prime} 不是 40..60 质数` };
          if (i > 0 && !(p < Number(arr[i - 1].prime))) return { passed: false, detail: "质数未严格降序排列" };
          const w = String(r?.word ?? "");
          if (!/^[a-z]{4,6}$/.test(w) || /[ea]/.test(w)) {
            return { passed: false, detail: `word="${w}" 违反长度或禁用字母 e/a 约束` };
          }
          words.add(w);
        }
        if (words.size !== 4) return { passed: false, detail: "word 存在重复" };
        return {
          passed: true,
          detail: `五重正交约束一次全过 (${arr.map((x) => `${x.prime}:${x.word}`).join(", ")})`,
        };
      } catch {
        return { passed: false, detail: "JSON 数组解析失败" };
      }
    },
  },
];

const resolvedBinCache = new Map<ProbeAgentType, string>();
let codexAppxFinished = false;
let codexAppxInflight: Promise<string | undefined> | null = null;

function findInPathSync(names: string[]): string | undefined {
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  for (const d of dirs) {
    for (const n of names) {
      const full = path.join(d, n);
      if (fs.existsSync(full)) return full;
    }
  }
  return undefined;
}

function findProbeExecutableSyncFast(adapterType: ProbeAgentType): string | undefined {
  const cached = resolvedBinCache.get(adapterType);
  if (cached && fs.existsSync(cached)) return cached;
  const remember = (p?: string) => {
    if (p && fs.existsSync(p)) {
      resolvedBinCache.set(adapterType, p);
      return p;
    }
    return undefined;
  };
  if (adapterType === "codex") {
    if (process.env.KIVO_CODEX_BIN && fs.existsSync(process.env.KIVO_CODEX_BIN)) return remember(process.env.KIVO_CODEX_BIN);
    return remember(findInPathSync(process.platform === "win32" ? ["codex.exe", "codex.cmd"] : ["codex"]));
  }
  if (adapterType === "claude-code") {
    if (process.env.KIVO_CLAUDE_BIN && fs.existsSync(process.env.KIVO_CLAUDE_BIN)) return remember(process.env.KIVO_CLAUDE_BIN);
    const cands =
      process.platform === "win32"
        ? [path.join(os.homedir(), ".local", "bin", "claude.exe"), path.join(os.homedir(), ".claude", "local", "claude.exe"), path.join(process.env.APPDATA ?? "", "npm", "claude.cmd")]
        : [path.join(os.homedir(), ".local", "bin", "claude"), path.join(os.homedir(), ".claude", "local", "claude"), "/usr/local/bin/claude", "/opt/homebrew/bin/claude"];
    for (const c of cands) if (c && fs.existsSync(c)) return remember(c);
    return remember(findInPathSync(process.platform === "win32" ? ["claude.exe", "claude.cmd"] : ["claude"]));
  }
  if (adapterType === "antigravity") {
    if (process.env.KIVO_AGY_BIN && fs.existsSync(process.env.KIVO_AGY_BIN)) return remember(process.env.KIVO_AGY_BIN);
    const cands =
      process.platform === "win32"
        ? [
            path.join(process.env.LOCALAPPDATA ?? "", "agy", "bin", "agy.exe"),
            path.join(os.homedir(), ".gemini", "antigravity", "bin", "agy.exe"),
            path.join(os.homedir(), ".gemini", "antigravity", "bin", "agy.cmd"),
            path.join(process.env.LOCALAPPDATA ?? "", "Programs", "Antigravity", "bin", "agy.exe"),
          ]
        : [path.join(os.homedir(), ".local", "bin", "agy"), "/usr/local/bin/agy", "/opt/homebrew/bin/agy"];
    for (const c of cands) if (c && fs.existsSync(c)) return remember(c);
    return remember(findInPathSync(process.platform === "win32" ? ["agy.exe", "agy.cmd"] : ["agy"]));
  }
  return undefined;
}

export async function findProbeExecutableOnMachine(adapterType: ProbeAgentType): Promise<string | undefined> {
  const fast = findProbeExecutableSyncFast(adapterType);
  if (fast) return fast;

  if (adapterType === "codex" && process.platform === "win32") {
    if (!codexAppxInflight) {
      codexAppxInflight = (async () => {
        try {
          const { stdout } = await execFileAsync(
            "powershell.exe",
            ["-NoProfile", "-Command", "(Get-AppxPackage OpenAI.Codex | Sort-Object Version -Descending | Select-Object -First 1).InstallLocation"],
            { timeout: 16_000, windowsHide: true },
          );
          const loc = stdout.trim();
          if (loc) {
            for (const rel of ["app\\resources\\codex.exe", "resources\\codex.exe", "codex.exe"]) {
              const p = path.join(loc, rel);
              if (fs.existsSync(p)) {
                resolvedBinCache.set("codex", p);
                return p;
              }
            }
          }
        } catch {
          /* ignore */
        } finally {
          codexAppxFinished = true;
          codexAppxInflight = null;
        }
        return undefined;
      })();
    }
    return codexAppxInflight;
  }
  return undefined;
}

function killChildTree(child: ReturnType<typeof spawn>) {
  if (process.platform === "win32" && child.pid) {
    execFile("taskkill.exe", ["/T", "/F", "/PID", String(child.pid)], { windowsHide: true }, () => {});
  }
  try {
    child.kill("SIGKILL");
  } catch {
    /* ignore */
  }
  try {
    child.stdout?.destroy();
    child.stderr?.destroy();
  } catch {
    /* ignore */
  }
}

function extractAgyConversationUuid(ev: Record<string, any>): string | undefined {
  const candidates = [
    ev.conversation_id,
    ev.conversationId,
    ev.init?.conversation_id,
    ev.init?.conversationId,
    ev.step_update?.conversation_id,
    ev.step_update?.conversationId,
    ev.result?.conversation_id,
    ev.result?.conversationId,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && UUID_RE.test(c.trim())) {
      return c.trim().toLowerCase();
    }
  }
  return undefined;
}

/**
 * Codex runs with --ephemeral, so no session file should appear. Instead of comparing a raw file count
 * (which the user's own concurrent Codex work would also change), look only at session files modified
 * since the probe started whose header records a Kivo probe temp directory as cwd.
 */
export function findCodexProbeSessionFiles(sinceMs: number, root = path.join(os.homedir(), ".codex", "sessions")): string[] {
  if (!fs.existsSync(root)) return [];
  const hits: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 4) return;
    let ents: fs.Dirent[] = [];
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of ents) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
        continue;
      }
      if (!ent.isFile() || !ent.name.endsWith(".jsonl")) continue;
      try {
        if (fs.statSync(full).mtimeMs < sinceMs - 2000) continue;
        const fd = fs.openSync(full, "r");
        try {
          const head = Buffer.alloc(8192);
          const n = fs.readSync(fd, head, 0, head.length, 0);
          if (head.subarray(0, n).toString("utf8").includes("kivo-probe-")) hits.push(full);
        } finally {
          fs.closeSync(fd);
        }
      } catch {
        /* concurrently rotated */
      }
    }
  };
  walk(root, 0);
  return hits;
}

async function defaultCleanupProbeConversations(input: {
  adapterType: ProbeAgentType;
  conversationIds: string[];
  /** Epoch ms when the probe started; used to look for unexpected Codex session files created during the probe. */
  probeStartedAt?: number;
}): Promise<ProbeCleanupSummary> {
  const nowIso = new Date().toISOString();
  if (input.adapterType === "codex") {
    const leaked = input.probeStartedAt != null ? findCodexProbeSessionFiles(input.probeStartedAt) : [];
    // We only report; Kivo never deletes files under ~/.codex on its own.
    return {
      items: [
        leaked.length
          ? {
              conversationId: "ephemeral (--ephemeral)",
              adapterType: "codex",
              status: "failed",
              verifiedAt: nowIso,
              error: `--ephemeral 未生效：发现 ${leaked.length} 个测智临时目录的 Codex 会话文件 (${leaked
                .map((f) => path.basename(f))
                .join(", ")
                .slice(0, 160)})`,
            }
          : {
              conversationId: "ephemeral (--ephemeral)",
              adapterType: "codex",
              status: "not_needed",
              verifiedAt: nowIso,
            },
      ],
      allClean: leaked.length === 0,
      cleanedCount: 0,
      failedCount: leaked.length ? 1 : 0,
      lastCheckedAt: nowIso,
    };
  }

  if (input.adapterType === "claude-code") {
    const projectsRoot = path.join(os.homedir(), ".claude", "projects");
    let hasProbeProject = false;
    try {
      if (fs.existsSync(projectsRoot)) {
        hasProbeProject = fs.readdirSync(projectsRoot).some((n) => n.toLowerCase().includes("kivo-probe-"));
      }
    } catch {
      /* ignore */
    }
    return {
      items: [
        {
          conversationId: "ephemeral (--no-session-persistence)",
          adapterType: "claude-code",
          status: hasProbeProject ? "failed" : "not_needed",
          verifiedAt: nowIso,
          ...(hasProbeProject ? { error: "发现临时目录残留项目记录" } : {}),
        },
      ],
      allClean: !hasProbeProject,
      cleanedCount: 0,
      failedCount: hasProbeProject ? 1 : 0,
      lastCheckedAt: nowIso,
    };
  }

  // Antigravity: strictly delete ONLY explicit UUIDs captured during this probe!
  const uniqueIds = [...new Set(input.conversationIds.map((s) => s.trim().toLowerCase()).filter((s) => UUID_RE.test(s)))];
  if (!uniqueIds.length) {
    return {
      items: [],
      allClean: true,
      cleanedCount: 0,
      failedCount: 0,
      lastCheckedAt: nowIso,
    };
  }

  const agyBin = await findProbeExecutableOnMachine("antigravity");
  if (!agyBin) {
    return {
      items: uniqueIds.map((id) => ({
        conversationId: id,
        adapterType: "antigravity",
        status: "failed",
        error: "未找到 agy 命令行可执行文件，无法执行会话清理",
      })),
      allClean: false,
      cleanedCount: 0,
      failedCount: uniqueIds.length,
      lastCheckedAt: nowIso,
    };
  }

  let cleanErr = "";
  try {
    await execFileAsync(agyBin, ["conversations", "clean", "--yes", ...uniqueIds], {
      timeout: 30_000,
      windowsHide: true,
    });
  } catch (e) {
    cleanErr = e instanceof Error ? e.message.slice(0, 200) : "agy conversations clean 执行失败";
  }

  let listStdout = "";
  try {
    const res = await execFileAsync(agyBin, ["conversations", "list"], {
      timeout: 20_000,
      windowsHide: true,
    });
    listStdout = res.stdout.toLowerCase();
  } catch (e) {
    if (!cleanErr) cleanErr = e instanceof Error ? e.message.slice(0, 200) : "无法核验 agy conversations list";
  }

  const cliRoot = path.join(os.homedir(), ".gemini", "antigravity-cli");
  // `agy conversations clean` deletes conversations/<id>.db and summary rows, but can leave brain/<id> logs on disk.
  for (const id of uniqueIds) {
    const inList = listStdout ? listStdout.includes(id) : false;
    const dbExists = fs.existsSync(path.join(cliRoot, "conversations", `${id}.db`));
    const brainDir = path.join(cliRoot, "brain", id);
    if (!inList && !dbExists && fs.existsSync(brainDir)) {
      await fsp.rm(brainDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  const checkedAt = new Date().toISOString();
  const items: ProbeSessionCleanupItem[] = uniqueIds.map((id) => {
    const inList = listStdout ? listStdout.includes(id) : false;
    const brainExists = fs.existsSync(path.join(cliRoot, "brain", id));
    const dbExists = fs.existsSync(path.join(cliRoot, "conversations", `${id}.db`));
    const gone = !inList && !brainExists && !dbExists;
    return gone
      ? {
          conversationId: id,
          adapterType: "antigravity",
          status: "cleaned",
          verifiedAt: checkedAt,
        }
      : {
          conversationId: id,
          adapterType: "antigravity",
          status: "failed",
          verifiedAt: checkedAt,
          error: cleanErr || `核验未通过 (list=${inList}, brain=${brainExists}, db=${dbExists})`,
        };
  });

  const cleanedCount = items.filter((x) => x.status === "cleaned").length;
  const failedCount = items.filter((x) => x.status === "failed").length;
  return {
    items,
    allClean: failedCount === 0,
    cleanedCount,
    failedCount,
    lastCheckedAt: checkedAt,
  };
}

export async function defaultCliProbeRunner(input: {
  adapterType: ProbeAgentType;
  prompt: string;
  model?: string;
  effort?: ProbeEffort;
  timeoutMs?: number;
  upstreamNoResponseMs?: number;
  signal?: AbortSignal;
  onConversationId?: (conversationId: string) => void;
  onReportedModel?: (model: string) => void;
}): Promise<SingleTurnProbeResult> {
  if (input.signal?.aborted) {
    throw new Error("测智任务已取消");
  }
  const bin = await findProbeExecutableOnMachine(input.adapterType);
  if (!bin) {
    const hint =
      input.adapterType === "antigravity"
        ? "当前设备未安装 agy 命令行工具（仅桌面端暂不支持无副作用隔离单轮探针）"
        : `未在当前设备检测到 ${input.adapterType} CLI 可执行文件`;
    throw new Error(hint);
  }

  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "kivo-probe-"));
  const timeoutMs = input.timeoutMs ?? 120_000;
  const upstreamLimitMs = input.upstreamNoResponseMs ?? Math.min(60_000, Math.max(5_000, timeoutMs - 500));
  const started = Date.now();
  let firstTokenMs = 0;
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  let thinkingTokens: number | undefined;
  let reportedModel: string | undefined;
  let conversationId: string | undefined;
  let cliInitialized = false;
  let modelResponded = false;
  // Any stream event after the CLI's own init (reasoning items, partial deltas, step updates) proves the
  // upstream model is alive; only a completely silent upstream trips the no-response watchdog.
  let sawActivity = false;
  const textParts: string[] = [];

  try {
    let args: string[] = [];
    let useStdin = false;
    if (input.adapterType === "codex") {
      args = [
        "exec",
        "--ephemeral",
        "--web-search",
        "disabled",
        "--sandbox",
        "read-only",
        "--skip-git-repo-check",
        "--color",
        "never",
        "--cd",
        tmpDir,
        "--json",
        ...(input.model?.trim() ? ["-m", input.model.trim()] : []),
        ...(input.effort ? ["--effort", input.effort] : []),
        "-",
      ];
      useStdin = true;
    } else if (input.adapterType === "claude-code") {
      args = [
        "-p",
        input.prompt,
        "--no-session-persistence",
        "--disallowedTools",
        "Bash,Edit,Write,WebFetch,WebSearch",
        "--output-format",
        "stream-json",
        "--verbose",
        // Emit stream_event deltas (incl. thinking) so a long silent reasoning phase is not mistaken for a dead upstream.
        "--include-partial-messages",
        ...(input.model?.trim() ? ["--model", input.model.trim()] : []),
        ...(input.effort ? ["--effort", input.effort] : []),
      ];
    } else {
      args = [
        "--disable-slash-commands",
        "--sandbox",
        "--output-format",
        "stream-json",
        ...(input.model?.trim() ? ["--model", input.model.trim()] : []),
        ...(input.effort ? ["--effort", input.effort] : []),
        "--print",
        input.prompt,
      ];
    }

    const isCmdScript = process.platform === "win32" && /\.(cmd|bat)$/i.test(bin);
    const childEnv = { ...process.env };
    delete childEnv.CLAUDECODE;
    delete childEnv.CLAUDE_CODE_ENTRYPOINT;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(upstreamTimer);
        input.signal?.removeEventListener("abort", onAbort);
        if (err) reject(err);
        else resolve();
      };

      const spawnBin = isCmdScript ? process.env.ComSpec || "cmd.exe" : bin;
      const spawnArgs = isCmdScript ? ["/d", "/s", "/c", bin, ...args] : args;
      const child = spawn(spawnBin, spawnArgs, {
        cwd: tmpDir,
        env: childEnv,
        windowsHide: true,
        stdio: useStdin ? ["pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"],
      });

      const onAbort = () => {
        killChildTree(child);
        finish(new Error("测智任务已取消"));
      };
      if (input.signal) {
        if (input.signal.aborted) {
          onAbort();
          return;
        }
        input.signal.addEventListener("abort", onAbort, { once: true });
      }

      const upstreamTimer = setTimeout(() => {
        if (modelResponded || sawActivity) return;
        killChildTree(child);
        const sec = Math.max(1, Math.round(upstreamLimitMs / 1000));
        if (cliInitialized || reportedModel) {
          finish(
            new Error(
              `CLI 已启动${reportedModel ? `（模型 ${reportedModel}）` : ""}，但 ${sec}s 内模型无响应，请检查网络代理或登录状态`,
            ),
          );
        } else {
          finish(new Error(`CLI 启动后 ${sec}s 内无任何响应，请检查网络或登录状态`));
        }
      }, upstreamLimitMs);

      const timer = setTimeout(() => {
        killChildTree(child);
        finish(new Error(`探针响应超时 (${Math.round(timeoutMs / 1000)}s)`));
      }, timeoutMs);

      let buf = "";
      let errText = "";
      const markFirst = () => {
        modelResponded = true;
        if (!firstTokenMs) firstTokenMs = Math.max(1, Date.now() - started);
      };
      const setModel = (m?: unknown) => {
        if (typeof m === "string" && m.trim()) {
          reportedModel = m.trim();
          input.onReportedModel?.(reportedModel);
        }
      };

      const onLine = (line: string) => {
        const s = line.trim();
        if (!s) return;
        if (!s.startsWith("{")) {
          markFirst();
          textParts.push(s);
          return;
        }
        try {
          const ev = JSON.parse(s) as Record<string, any>;
          const isCliInitEvent =
            ev.type === "thread.started" ||
            ev.type === "turn.started" ||
            ev.type === "session.configured" ||
            ev.type === "system" ||
            ev.event === "init";
          if (!isCliInitEvent) sawActivity = true;
          if (input.adapterType === "antigravity") {
            const cid = extractAgyConversationUuid(ev);
            if (cid && cid !== conversationId) {
              conversationId = cid;
              input.onConversationId?.(cid);
            }
          }
          // Codex JSONL events
          if (ev.type === "turn.started" || ev.type === "thread.started" || ev.type === "session.configured") {
            cliInitialized = true;
            setModel(ev.model);
          } else if (ev.type === "item.completed" || ev.type === "item.updated" || ev.type === "item.started") {
            markFirst();
            const item = ev.item;
            if (item?.type === "agent_message" && typeof item.text === "string" && ev.type === "item.completed") {
              textParts.push(item.text);
            }
          } else if (ev.type === "turn.completed" && ev.usage) {
            markFirst();
            inputTokens = Number(ev.usage.input_tokens ?? inputTokens ?? 0);
            outputTokens = Number(ev.usage.output_tokens ?? outputTokens ?? 0);
            if (typeof ev.usage.reasoning_output_tokens === "number") {
              thinkingTokens = ev.usage.reasoning_output_tokens;
            }
          }
          // Claude stream-json events
          if (ev.type === "system") {
            cliInitialized = true;
            setModel(ev.model);
          }
          if (ev.type === "assistant" && ev.message) {
            markFirst();
            setModel(ev.message.model);
            if (Array.isArray(ev.message.content)) {
              for (const blk of ev.message.content) {
                if (blk?.type === "text" && typeof blk.text === "string") textParts.push(blk.text);
              }
            }
            if (ev.message.usage) {
              inputTokens = Number(ev.message.usage.input_tokens ?? inputTokens ?? 0);
              outputTokens = Number(ev.message.usage.output_tokens ?? outputTokens ?? 0);
            }
          } else if (ev.type === "result" && typeof ev.result === "string") {
            markFirst();
            if (!textParts.length) textParts.push(ev.result);
            if (ev.usage) {
              inputTokens = Number(ev.usage.input_tokens ?? inputTokens ?? 0);
              outputTokens = Number(ev.usage.output_tokens ?? outputTokens ?? 0);
            }
          }
          // Antigravity stream-json events
          if (ev.event === "init") {
            cliInitialized = true;
            setModel(ev.init?.model);
          }
          if (ev.event === "step_update" && ev.step_update) {
            markFirst();
            if (ev.step_update.usage?.thinking_tokens != null) {
              thinkingTokens = Number(ev.step_update.usage.thinking_tokens);
            }
          }
          if (ev.event === "result" && ev.result) {
            markFirst();
            if (typeof ev.result.response === "string" && !textParts.length) textParts.push(ev.result.response);
            if (ev.result.usage) {
              inputTokens = Number(ev.result.usage.input_tokens ?? 0);
              thinkingTokens = Number(ev.result.usage.thinking_tokens ?? thinkingTokens ?? 0);
              outputTokens = Number(ev.result.usage.output_tokens ?? 0) + (thinkingTokens ?? 0);
            }
          }
        } catch {
          /* ignore non-json line */
        }
      };

      child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
        buf += chunk;
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() ?? "";
        for (const l of lines) onLine(l);
      });
      child.stderr?.on("data", (c: Buffer) => {
        if (errText.length < 1600) errText += c.toString("utf8");
      });
      child.on("error", (err) => {
        finish(err);
      });
      child.on("close", (code) => {
        if (buf.trim()) onLine(buf);
        if (code !== 0 && !textParts.length) {
          const rawErr = errText.trim();
          if (/401\s*Unauthorized|Failed to refresh token/i.test(rawErr)) {
            finish(new Error(`${input.adapterType} 登录凭证已过期 (401 Unauthorized)，请打开客户端重新登录后再测`));
          } else {
            finish(new Error(rawErr.slice(0, 260) || `${input.adapterType} 退出码 ${code}`));
          }
          return;
        }
        finish();
      });

      if (useStdin) {
        child.stdin?.write(input.prompt);
      }
      child.stdin?.end();
    });
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }

  const totalMs = Math.max(1, Date.now() - started);
  return {
    text: textParts.join("\n").trim(),
    firstTokenMs: firstTokenMs || totalMs,
    totalMs,
    inputTokens,
    outputTokens,
    thinkingTokens,
    reportedModel,
    conversationId,
  };
}

interface InternalJobState {
  snapshot: ProbeJobSnapshot;
  abort: AbortController;
  promise: Promise<void>;
}

export class AgentProbeService {
  private readonly storePath?: string;
  private readonly detailDir?: string;
  private readonly detectorCachePath: string;
  private readonly dataSource: string | readonly string[];
  private readonly allowNetworkLoad: boolean;
  private readonly hasCustomRunner: boolean;
  private readonly runner: ProbeTurnRunner;
  private readonly cleanupHandler: ProbeCleanupHandler;
  private detector: Detector | null = null;
  private history: AgentProbeRecord[] = [];
  private customProfiles: CustomFingerprintProfile[] = [];
  private jobs = new Map<string, InternalJobState>();
  private loaded = false;

  constructor(
    opts: {
      storePath?: string;
      detectorCachePath?: string;
      dataSource?: string | readonly string[];
      allowNetworkLoad?: boolean;
      runner?: ProbeTurnRunner;
      cleanupHandler?: ProbeCleanupHandler;
    } = {},
  ) {
    this.storePath = opts.storePath;
    this.detailDir = opts.storePath ? path.join(path.dirname(opts.storePath), "probes") : undefined;
    this.detectorCachePath = opts.detectorCachePath ?? path.join(os.homedir(), ".kivo", "dubias-detector.bin");
    this.dataSource = opts.dataSource ?? DEFAULT_DATA_URLS;
    this.allowNetworkLoad = opts.allowNetworkLoad ?? true;
    this.hasCustomRunner = Boolean(opts.runner);
    this.runner = opts.runner ?? defaultCliProbeRunner;
    this.cleanupHandler =
      opts.cleanupHandler ??
      (opts.runner
        ? async ({ adapterType, conversationIds }) => ({
            items: conversationIds.length
              ? conversationIds.map((id) => ({
                  conversationId: id,
                  adapterType,
                  status: "cleaned" as const,
                  verifiedAt: new Date().toISOString(),
                }))
              : [
                  {
                    conversationId: "ephemeral",
                    adapterType,
                    status: "not_needed" as const,
                    verifiedAt: new Date().toISOString(),
                  },
                ],
            allClean: true,
            cleanedCount: conversationIds.length,
            failedCount: 0,
            lastCheckedAt: new Date().toISOString(),
          })
        : defaultCleanupProbeConversations);
  }

  private pendingCleanupPath(): string | undefined {
    return this.detailDir ? path.join(this.detailDir, ".pending-cleanup.json") : undefined;
  }

  private readPendingCleanup(): Array<{ adapterType: ProbeAgentType; conversationId: string; at: string }> {
    const p = this.pendingCleanupPath();
    if (!p || !fs.existsSync(p)) return [];
    try {
      const arr = JSON.parse(fs.readFileSync(p, "utf8"));
      return Array.isArray(arr)
        ? arr.filter((x) => x && typeof x.conversationId === "string" && UUID_RE.test(x.conversationId))
        : [];
    } catch {
      return [];
    }
  }

  private writePendingCleanup(items: Array<{ adapterType: ProbeAgentType; conversationId: string; at: string }>) {
    const p = this.pendingCleanupPath();
    if (!p) return;
    try {
      if (!items.length) {
        if (fs.existsSync(p)) fs.unlinkSync(p);
        return;
      }
      writeJsonAtomicSync(p, items.slice(-200));
    } catch {
      /* best effort */
    }
  }

  /** Journal every probe-spawned conversation id the moment it is seen, so a daemon crash mid-probe can still clean it. */
  private trackSpawnedConversation(adapterType: ProbeAgentType, cid: string, set: Set<string>) {
    if (set.has(cid)) return;
    set.add(cid);
    if (!UUID_RE.test(cid)) return;
    const cur = this.readPendingCleanup();
    if (!cur.some((x) => x.conversationId === cid)) {
      cur.push({ adapterType, conversationId: cid, at: new Date().toISOString() });
      this.writePendingCleanup(cur);
    }
  }

  private settlePendingCleanup(ids: string[], keep: string[]) {
    const drop = new Set(ids.filter((id) => !keep.includes(id)));
    if (!drop.size) return;
    const cur = this.readPendingCleanup();
    const next = cur.filter((x) => !drop.has(x.conversationId));
    if (next.length !== cur.length) this.writePendingCleanup(next);
  }

  /** Retry cleanup of ids left by a probe that was interrupted by a daemon restart or crash. */
  async recoverPendingCleanup(): Promise<ProbeCleanupSummary[]> {
    const pending = this.readPendingCleanup();
    if (!pending.length) return [];
    const out: ProbeCleanupSummary[] = [];
    for (const adapterType of [...new Set(pending.map((p) => p.adapterType))]) {
      const ids = pending.filter((p) => p.adapterType === adapterType).map((p) => p.conversationId);
      try {
        const res = await this.cleanupHandler({ adapterType, conversationIds: ids });
        out.push(res);
        this.settlePendingCleanup(
          ids,
          res.items.filter((i) => i.status === "failed").map((i) => i.conversationId),
        );
      } catch {
        /* retry on next startup */
      }
    }
    return out;
  }

  private ensureLoaded() {
    if (this.loaded) return;
    this.loaded = true;
    if (this.readPendingCleanup().length) {
      const t = setTimeout(() => void this.recoverPendingCleanup(), 3000);
      t.unref?.();
    }
    if (!this.storePath || !fs.existsSync(this.storePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.storePath, "utf8")) as {
        history?: AgentProbeRecord[];
        customProfiles?: CustomFingerprintProfile[];
      };
      if (Array.isArray(parsed.history)) {
        let upgraded = false;
        this.history = parsed.history.slice(0, 120).map((rec) => {
          const reeval = evaluateProbeVerdictAndSummary({
            adapterType: rec.adapterType,
            mode: rec.mode,
            requestedModel: rec.requestedModel,
            reportedModel: rec.reportedModel,
            capability: rec.capability,
            fingerprint: rec.fingerprint,
            baselineScorePct: rec.baselineComparison?.baselineScorePct,
            thinkingDeltaPct: rec.baselineComparison?.thinkingDeltaPct,
          });
          if (
            rec.baselineComparison &&
            (rec.baselineComparison.verdict !== reeval.verdict ||
              (reeval.verdict !== "healthy" && rec.baselineComparison.summary !== reeval.summary))
          ) {
            upgraded = true;
            return {
              ...rec,
              baselineComparison: {
                ...rec.baselineComparison,
                verdict: reeval.verdict,
                summary: reeval.summary,
              },
            };
          }
          return rec;
        });
        if (upgraded) {
          try {
            this.persistIndexStrict();
          } catch {
            /* best effort */
          }
        }
      }
      if (Array.isArray(parsed.customProfiles)) this.customProfiles = parsed.customProfiles.slice(0, 200);
    } catch {
      /* ignore corrupt cache */
    }
  }

  private persistIndexStrict() {
    if (!this.storePath) return;
    const compactHistory = this.history.slice(0, 120).map(stripHeavyDetailForIndex);
    writeJsonAtomicSync(this.storePath, {
      schema: 3,
      history: compactHistory,
      customProfiles: this.customProfiles,
    });
  }

  private persistDetailStrict(detailRecord: AgentProbeRecord): boolean {
    if (!this.detailDir) return false;
    const detailPath = path.join(this.detailDir, `${detailRecord.probeId}.json`);
    writeJsonAtomicSync(detailPath, { ...detailRecord, schema: 3, hasDetailFile: true });
    return fs.existsSync(detailPath);
  }

  private async ensureDetector(forceRefresh = false): Promise<Detector | null> {
    if (this.detector && !forceRefresh) return this.detector;
    const hasCacheFile = fs.existsSync(this.detectorCachePath);
    if (!hasCacheFile && !this.allowNetworkLoad) return null;
    try {
      this.detector = await loadDetector({
        source: this.dataSource,
        cache: this.detectorCachePath,
        ttl: forceRefresh ? 0 : 86_400,
      });
      return this.detector;
    } catch {
      return this.detector;
    }
  }

  async updateReferenceBank() {
    const det = await this.ensureDetector(true);
    const meta = readCachedBundleMeta(this.detectorCachePath);
    if (!det || !meta.ready) {
      throw new Error("无法从 Dubias 数据源拉取或校验参考指纹库，请检查网络连接");
    }
    return {
      ok: true,
      referenceReady: true,
      referenceCount: meta.modelCount + this.customProfiles.length,
      officialModelCount: meta.modelCount,
      customReferenceCount: this.customProfiles.length,
      referenceBuiltAt: meta.builtAt ?? det.builtAt,
      referenceSha256: meta.sha256,
    };
  }

  async getCliCapabilities(waitForSlowAppx = false): Promise<Partial<Record<ProbeAgentType, ProbeCliCapability>>> {
    if (this.hasCustomRunner) {
      return {
        codex: { supported: true, executable: "custom-runner", models: BUILTIN_PROBE_MODELS.codex },
        "claude-code": { supported: true, executable: "custom-runner", models: BUILTIN_PROBE_MODELS["claude-code"] },
        antigravity: { supported: true, executable: "custom-runner", models: BUILTIN_PROBE_MODELS.antigravity },
      };
    }
    let codexBin = findProbeExecutableSyncFast("codex");
    if (!codexBin && process.platform === "win32") {
      if (waitForSlowAppx) {
        codexBin = await findProbeExecutableOnMachine("codex");
      } else if (!codexAppxFinished) {
        void findProbeExecutableOnMachine("codex");
      }
    }
    const claudeBin = findProbeExecutableSyncFast("claude-code");
    const agyBin = findProbeExecutableSyncFast("antigravity");

    const claudeModels = discoverLocalAgentModels("claude-code", claudeBin);
    const agyModels = discoverLocalAgentModels("antigravity", agyBin);
    const codexModels = discoverLocalAgentModels("codex", codexBin);

    const out: Partial<Record<ProbeAgentType, ProbeCliCapability>> = {
      "claude-code": claudeBin
        ? { supported: true, executable: claudeBin, ...claudeModels }
        : { supported: false, reason: "当前设备未检测到 claude 命令行工具", ...claudeModels },
      antigravity: agyBin
        ? { supported: true, executable: agyBin, ...agyModels }
        : { supported: false, reason: "当前设备未安装 agy 命令行（仅桌面端暂不支持无副作用隔离单轮探针）", ...agyModels },
    };
    if (codexBin) {
      out.codex = { supported: true, executable: codexBin, ...codexModels };
    } else if (process.platform !== "win32" || codexAppxFinished) {
      out.codex = { supported: false, reason: "当前设备未检测到 codex 可执行文件", ...codexModels };
    }
    return out;
  }

  listActiveJobs(): ProbeJobSnapshot[] {
    return [...this.jobs.values()]
      .filter((j) => j.snapshot.status === "running")
      .map((j) => ({ ...j.snapshot, tokensSoFar: { ...j.snapshot.tokensSoFar } }));
  }

  getProbeJob(jobId: string): ProbeJobSnapshot | null {
    const j = this.jobs.get(jobId);
    if (!j) return null;
    return { ...j.snapshot, tokensSoFar: { ...j.snapshot.tokensSoFar } };
  }

  async cancelProbeJob(jobId: string): Promise<ProbeJobSnapshot | null> {
    const j = this.jobs.get(jobId);
    if (!j) return null;
    if (j.snapshot.status === "running") {
      j.abort.abort();
      await j.promise.catch(() => {});
    }
    return this.getProbeJob(jobId);
  }

  startProbeJob(params: {
    nodeId: string;
    nodeName: string;
    adapterType: ProbeAgentType;
    mode?: ProbeMode;
    model?: string;
    effort?: ProbeEffort;
    rounds?: number;
    concurrency?: number;
  }): ProbeJobSnapshot {
    this.ensureLoaded();
    const adapterType = params.adapterType;
    if (!["codex", "claude-code", "antigravity"].includes(adapterType)) {
      throw new Error("当前测智探针仅面向真实 Coding Agent（Codex / Claude Code / Antigravity）");
    }
    const mode: ProbeMode = params.mode === "capability" || params.mode === "fingerprint" ? params.mode : "full";
    const fpRounds = Math.min(3, Math.max(1, Number(params.rounds ?? 3)));
    const totalSteps =
      (mode === "capability" || mode === "full" ? CAPABILITY_CHALLENGES.length : 0) +
      (mode === "fingerprint" || mode === "full" ? fpRounds : 0);

    // Prune old finished jobs (>30 kept)
    if (this.jobs.size > 40) {
      for (const [k, v] of this.jobs) {
        if (v.snapshot.status !== "running") this.jobs.delete(k);
        if (this.jobs.size <= 25) break;
      }
    }

    const jobId = `pjob-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const abort = new AbortController();
    const snapshot: ProbeJobSnapshot = {
      jobId,
      nodeId: params.nodeId,
      nodeName: params.nodeName,
      adapterType,
      mode,
      requestedModel: params.model?.trim() || undefined,
      effort: params.effort || undefined,
      status: "running",
      phase: "initializing",
      stepLabel: "正在初始化隔离沙箱与 CLI 探针…",
      completedSteps: 0,
      totalSteps,
      startedAt: now,
      updatedAt: now,
      tokensSoFar: { input: 0, output: 0, thinking: 0 },
    };

    const promise = (async () => {
      try {
        const record = await this.runProbe({
          ...params,
          signal: abort.signal,
          onProgress: (patch) => {
            Object.assign(snapshot, patch, { updatedAt: new Date().toISOString() });
          },
        });
        snapshot.status = "completed";
        snapshot.phase = "done";
        snapshot.stepLabel = "测智已完成，结果已独立落盘并清理临时会话";
        snapshot.completedSteps = totalSteps;
        snapshot.probeId = record.probeId;
        snapshot.record = stripHeavyDetailForIndex(record);
        snapshot.cleanup = record.cleanup;
        snapshot.finishedAt = new Date().toISOString();
        snapshot.updatedAt = snapshot.finishedAt;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "测智执行失败";
        const isCancel = abort.signal.aborted || msg.includes("已取消");
        snapshot.status = isCancel ? "cancelled" : "failed";
        snapshot.phase = "done";
        snapshot.error = msg;
        snapshot.stepLabel = isCancel ? "测智已取消，已清理中途产生的临时会话" : `失败：${msg}`;
        snapshot.finishedAt = new Date().toISOString();
        snapshot.updatedAt = snapshot.finishedAt;
      }
    })();

    this.jobs.set(jobId, { snapshot, abort, promise });
    return { ...snapshot, tokensSoFar: { ...snapshot.tokensSoFar } };
  }

  async getHistory(nodeId: string, nodeName: string) {
    this.ensureLoaded();
    const meta = readCachedBundleMeta(this.detectorCachePath);
    const cliCapabilities = await Promise.race([
      this.getCliCapabilities(true),
      new Promise<Partial<Record<ProbeAgentType, ProbeCliCapability>>>((resolve) => {
        const t = setTimeout(() => {
          void this.getCliCapabilities(false).then(resolve);
        }, 4500);
        t.unref?.();
      }),
    ]);
    return {
      nodeId,
      nodeName,
      referenceReady: meta.ready,
      referenceCount: meta.modelCount + this.customProfiles.length,
      officialModelCount: meta.modelCount,
      customReferenceCount: this.customProfiles.length,
      referenceBuiltAt: meta.builtAt,
      referenceSha256: meta.sha256,
      cliCapabilities,
      activeJobs: this.listActiveJobs(),
      records: this.history,
    };
  }

  getRecordDetail(probeId: string): AgentProbeRecord | null {
    this.ensureLoaded();
    if (this.detailDir) {
      const detailPath = path.join(this.detailDir, `${path.basename(probeId)}.json`);
      if (fs.existsSync(detailPath)) {
        try {
          return JSON.parse(fs.readFileSync(detailPath, "utf8")) as AgentProbeRecord;
        } catch {
          /* fall back to index */
        }
      }
    }
    return this.history.find((h) => h.probeId === probeId) ?? null;
  }

  deleteRecord(probeId: string): { deleted: boolean } {
    this.ensureLoaded();
    const before = this.history.length;
    this.history = this.history.filter((h) => h.probeId !== probeId);
    let fileDeleted = false;
    if (this.detailDir) {
      const detailPath = path.join(this.detailDir, `${path.basename(probeId)}.json`);
      if (fs.existsSync(detailPath)) {
        try {
          fs.unlinkSync(detailPath);
          fileDeleted = true;
        } catch {
          /* ignore */
        }
      }
    }
    if (this.history.length !== before) {
      try {
        this.persistIndexStrict();
      } catch {
        /* ignore */
      }
    }
    return { deleted: this.history.length !== before || fileDeleted };
  }

  async retryCleanup(probeId: string): Promise<AgentProbeRecord> {
    this.ensureLoaded();
    const detail = this.getRecordDetail(probeId);
    if (!detail) throw new Error(`未找到测智记录 ${probeId}`);
    const failedIds = (detail.cleanup?.items ?? [])
      .filter((i) => i.status === "failed" && UUID_RE.test(i.conversationId))
      .map((i) => i.conversationId);
    if (!failedIds.length) {
      return detail;
    }
    const retried = await this.cleanupHandler({
      adapterType: detail.adapterType,
      conversationIds: failedIds,
    });
    const prevClean = (detail.cleanup?.items ?? []).filter((i) => i.status !== "failed");
    const mergedItems = [...prevClean, ...retried.items];
    const failedCount = mergedItems.filter((i) => i.status === "failed").length;
    const cleanedCount = mergedItems.filter((i) => i.status === "cleaned").length;
    const nextCleanup: ProbeCleanupSummary = {
      items: mergedItems,
      allClean: failedCount === 0,
      cleanedCount,
      failedCount,
      lastCheckedAt: new Date().toISOString(),
    };
    const updatedDetail: AgentProbeRecord = {
      ...detail,
      schema: 3,
      cleanup: nextCleanup,
    };
    if (this.detailDir) this.persistDetailStrict(updatedDetail);
    this.history = this.history.map((h) =>
      h.probeId === probeId ? stripHeavyDetailForIndex(updatedDetail) : h,
    );
    if (this.storePath) this.persistIndexStrict();
    return updatedDetail;
  }

  importReferenceBank(profiles: unknown): { imported: number; total: number } {
    this.ensureLoaded();
    if (!Array.isArray(profiles)) throw new Error("参考库格式需为 JSON 数组");
    const valid: CustomFingerprintProfile[] = [];
    for (const item of profiles) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const id = String(obj.id || obj.model || "").trim();
      const family = String(obj.family || obj.name || id).trim();
      const vendor = String(obj.vendor || "custom").trim();
      if (!id) continue;
      if (Array.isArray(obj.vector) && obj.vector.length === 12 && obj.vector.every((x) => typeof x === "number")) {
        valid.push({ id, family, vendor, vector: obj.vector as number[] });
      } else if (Array.isArray(obj.samples) && obj.samples.every((x) => typeof x === "number")) {
        const dist = computeDistributionStats(obj.samples as number[]);
        valid.push({ id, family, vendor, vector: dist.vector });
      }
    }
    if (!valid.length) throw new Error("未识别到有效的 12 维特征向量或 samples 样本数组");
    const map = new Map(this.customProfiles.map((p) => [p.id, p]));
    for (const v of valid) map.set(v.id, v);
    this.customProfiles = [...map.values()].slice(0, 200);
    if (this.storePath) {
      try {
        this.persistIndexStrict();
      } catch {
        /* ignore */
      }
    }
    const meta = readCachedBundleMeta(this.detectorCachePath);
    return { imported: valid.length, total: meta.modelCount + this.customProfiles.length };
  }

  async runProbe(params: {
    nodeId: string;
    nodeName: string;
    adapterType: ProbeAgentType;
    mode?: ProbeMode;
    model?: string;
    effort?: ProbeEffort;
    rounds?: number;
    concurrency?: number;
    signal?: AbortSignal;
    onProgress?: (patch: Partial<ProbeJobSnapshot>) => void;
  }): Promise<AgentProbeRecord> {
    this.ensureLoaded();
    const adapterType = params.adapterType;
    if (!["codex", "claude-code", "antigravity"].includes(adapterType)) {
      throw new Error("当前测智探针仅面向真实 Coding Agent（Codex / Claude Code / Antigravity）");
    }
    const mode: ProbeMode = params.mode === "capability" || params.mode === "fingerprint" ? params.mode : "full";
    const fpRounds = Math.min(3, Math.max(1, Number(params.rounds ?? 3)));
    const concurrency = Math.min(fpRounds, Math.max(1, Number(params.concurrency ?? 3)));
    const effort: ProbeEffort =
      params.effort && ["low", "medium", "high", "xhigh", "max"].includes(params.effort) ? params.effort : "";

    const probeStartedAt = Date.now();
    const spawnedConversationIds = new Set<string>();
    let durablySaved = false;
    let cleanupExecuted = false;

    const wallStart = Date.now();
    const firstTokens: number[] = [];
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalThinkingTokens = 0;
    let reportedModel: string | undefined;
    let completedSteps = 0;

    const emitProgress = (phase: ProbeJobSnapshot["phase"], stepLabel: string) => {
      params.onProgress?.({
        phase,
        stepLabel,
        completedSteps,
        reportedModel,
        tokensSoFar: {
          input: totalInputTokens,
          output: totalOutputTokens,
          thinking: totalThinkingTokens,
        },
      });
    };

    try {
      let capability: AgentProbeRecord["capability"];
      if (mode === "capability" || mode === "full") {
        const cases: CapabilityCaseResult[] = [];
        for (let ci = 0; ci < CAPABILITY_CHALLENGES.length; ci++) {
          if (params.signal?.aborted) throw new Error("测智任务已取消");
          const ch = CAPABILITY_CHALLENGES[ci];
          emitProgress("capability", `能力题 ${ci + 1}/${CAPABILITY_CHALLENGES.length} · ${ch.title}`);
          const res = await this.runner({
            adapterType,
            prompt: ch.prompt,
            model: params.model,
            effort,
            signal: params.signal,
            onConversationId: (cid) => this.trackSpawnedConversation(adapterType, cid, spawnedConversationIds),
            onReportedModel: (m) => {
              reportedModel = m;
              emitProgress("capability", `能力题 ${ci + 1}/${CAPABILITY_CHALLENGES.length} · ${ch.title}`);
            },
          });
          if (res.conversationId) spawnedConversationIds.add(res.conversationId);
          firstTokens.push(res.firstTokenMs);
          totalInputTokens += res.inputTokens ?? 0;
          totalOutputTokens += res.outputTokens ?? 0;
          totalThinkingTokens += res.thinkingTokens ?? 0;
          if (res.reportedModel) reportedModel = res.reportedModel;
          const graded = ch.grade(res.text);
          cases.push({
            id: ch.id,
            title: ch.title,
            passed: graded.passed,
            detail: graded.detail,
            firstTokenMs: res.firstTokenMs,
            totalMs: res.totalMs,
            inputTokens: res.inputTokens,
            outputTokens: res.outputTokens,
            thinkingTokens: res.thinkingTokens,
            rawExcerpt: redactProbeExcerpt(res.text, 2048),
          });
          completedSteps++;
          emitProgress("capability", `能力题 ${ci + 1}/${CAPABILITY_CHALLENGES.length} 已完成`);
        }
        const passed = cases.filter((c) => c.passed).length;
        capability = {
          passed,
          total: cases.length,
          scorePct: Math.round((passed / cases.length) * 100),
          cases,
        };
      }

      let fingerprint: FingerprintSummary | undefined;
      let allScoredResults: Array<{ model: string; display_name?: string; probability: number | null }> | undefined;
      if (mode === "fingerprint" || mode === "full") {
        const challenges = generateChallenges(fpRounds);
        const outputs: Output[] = new Array(challenges.length);
        const roundSamples: FingerprintRoundSample[] = new Array(challenges.length);
        const allNumsByRound: number[][] = new Array(challenges.length);

        emitProgress("fingerprint", `Dubias 指纹采样（共 ${fpRounds} 轮，并发 ${concurrency}）…`);
        let cursor = 0;
        let finishedRounds = 0;
        const workers = Array.from({ length: concurrency }, async () => {
          while (cursor < challenges.length) {
            if (params.signal?.aborted) throw new Error("测智任务已取消");
            const idx = cursor++;
            const ch = challenges[idx] as { prompt: string; expected_count: number; language?: string };
            const res = await this.runner({
              adapterType,
              prompt: ch.prompt,
              model: params.model,
              effort,
              signal: params.signal,
              onConversationId: (cid) => this.trackSpawnedConversation(adapterType, cid, spawnedConversationIds),
              onReportedModel: (m) => {
                reportedModel = m;
                emitProgress("fingerprint", `Dubias 指纹采样 ${finishedRounds}/${fpRounds} 轮…`);
              },
            });
            if (res.conversationId) spawnedConversationIds.add(res.conversationId);
            firstTokens.push(res.firstTokenMs);
            totalInputTokens += res.inputTokens ?? 0;
            totalOutputTokens += res.outputTokens ?? 0;
            totalThinkingTokens += res.thinkingTokens ?? 0;
            if (res.reportedModel) reportedModel = res.reportedModel;
            const parsed = parseNumbers(res.text);
            const sliced = parsed.slice(0, ch.expected_count);
            outputs[idx] = { text: res.text, expected_count: ch.expected_count };
            allNumsByRound[idx] = sliced;
            roundSamples[idx] = {
              round: idx + 1,
              language: ch.language,
              expectedCount: ch.expected_count,
              parsedCount: sliced.length,
              numbers: sliced,
              rawExcerpt: redactProbeExcerpt(res.text, 2048),
            };
            finishedRounds++;
            completedSteps++;
            emitProgress("fingerprint", `Dubias 指纹采样 ${finishedRounds}/${fpRounds} 轮已完成`);
          }
        });
        await Promise.all(workers);

        const allNums = allNumsByRound.flat();
        const stats = computeDistributionStats(allNums);
        const det = await this.ensureDetector(false);
        const refMeta = readCachedBundleMeta(this.detectorCachePath);
        let analysis: Analysis | null = null;
        if (det) {
          try {
            analysis = det.analyze(outputs, { strict: false });
            allScoredResults = analysis?.results;
          } catch {
            analysis = null;
          }
        }

        const prngCheating = isUniformPrngLike(allNums, stats, analysis);

        if (prngCheating) {
          const uniformMatch: FingerprintMatch = {
            id: "uniform-prng-code",
            displayName: "疑似代码伪随机 / 非语言模型序列",
            family: "疑似代码伪随机均匀分布 (PRNG)",
            vendor: "synthetic",
            similarity: 1,
            probability: null,
            rankingScore: analysis?.ranking_score ?? null,
            isSyntheticUniform: true,
          };
          fingerprint = {
            rounds: fpRounds,
            sampleCount: allNums.length,
            validRangeCount: allNums.length,
            end37Ratio: stats.end37Ratio,
            end05Ratio: stats.end05Ratio,
            primeRatio: stats.primeRatio,
            median: stats.median,
            duplicateRate: stats.duplicateRate,
            referenceSource: det ? "dubias_official" : "offline_unloaded",
            referenceBuiltAt: refMeta.builtAt ?? det?.builtAt,
            referenceSha256: refMeta.sha256,
            decision: analysis?.decision ?? "not_model",
            sequence: analysis?.sequence ?? null,
            topMatch: uniformMatch,
            rankings: [uniformMatch],
            cheatingSuspected: true,
            attribution: "Ikaleio/dubias 官方检测引擎与 89 模型参考库 (MIT License, Copyright © 2026 xqy2006)",
            roundSamples,
          };
        } else if (analysis && (analysis.decision === "scored" || analysis.decision === "partial") && analysis.results.length > 0) {
          const rankings: FingerprintMatch[] = analysis.results.slice(0, 5).map((r) => ({
            id: r.model,
            displayName: r.display_name || r.model,
            family: `${r.display_name || r.model} (${r.family_name || r.family})`,
            vendor: mapDubiasFamilyToVendor(r.family),
            similarity: r.probability != null ? Math.round(r.probability * 1000) / 1000 : 0,
            probability: r.probability,
            rankingScore: Math.round(r.score * 1000) / 1000,
          }));
          const topMatch = rankings[0];
          fingerprint = {
            rounds: fpRounds,
            sampleCount: allNums.length,
            validRangeCount: allNums.length,
            end37Ratio: stats.end37Ratio,
            end05Ratio: stats.end05Ratio,
            primeRatio: stats.primeRatio,
            median: stats.median,
            duplicateRate: stats.duplicateRate,
            referenceSource: "dubias_official",
            referenceBuiltAt: refMeta.builtAt ?? det?.builtAt,
            referenceSha256: refMeta.sha256,
            decision: analysis.decision,
            sequence: analysis.sequence,
            topMatch,
            rankings,
            cheatingSuspected: false,
            attribution: "Ikaleio/dubias 官方检测引擎与 89 模型参考库 (MIT License, Copyright © 2026 xqy2006)",
            roundSamples,
          };
        } else if (this.customProfiles.length > 0 && allNums.length >= 30) {
          const rankings: FingerprintMatch[] = this.customProfiles
            .map((p) => ({
              id: p.id,
              displayName: p.family,
              family: p.family,
              vendor: p.vendor,
              similarity: customVectorSimilarity(stats.vector, p.vector),
              probability: null,
              rankingScore: null,
            }))
            .sort((a, b) => b.similarity - a.similarity)
            .slice(0, 5);
          fingerprint = {
            rounds: fpRounds,
            sampleCount: allNums.length,
            validRangeCount: allNums.length,
            end37Ratio: stats.end37Ratio,
            end05Ratio: stats.end05Ratio,
            primeRatio: stats.primeRatio,
            median: stats.median,
            duplicateRate: stats.duplicateRate,
            referenceSource: "custom_profile",
            decision: "partial",
            sequence: analysis?.sequence ?? null,
            topMatch: rankings[0],
            rankings,
            cheatingSuspected: false,
            attribution: "用户自定义导入样本特征对比 (Dubias 1..355 采样方法论, MIT License)",
            roundSamples,
          };
        } else {
          const unloadedMatch: FingerprintMatch = {
            id: "unloaded-reference-bank",
            displayName: "未加载参考库（仅记录本机分布基线）",
            family: "未加载 Dubias 参考库",
            vendor: "unknown",
            similarity: 0,
            probability: null,
            rankingScore: null,
          };
          fingerprint = {
            rounds: fpRounds,
            sampleCount: allNums.length,
            validRangeCount: allNums.length,
            end37Ratio: stats.end37Ratio,
            end05Ratio: stats.end05Ratio,
            primeRatio: stats.primeRatio,
            median: stats.median,
            duplicateRate: stats.duplicateRate,
            referenceSource: "offline_unloaded",
            decision: analysis?.decision ?? "unscorable",
            sequence: analysis?.sequence ?? null,
            topMatch: unloadedMatch,
            rankings: [],
            cheatingSuspected: false,
            attribution: "Ikaleio/dubias 官方检测引擎 (MIT License) · 离线或有效数字不足，未计算模型匹配概率",
            roundSamples,
          };
        }
      }

      const totalElapsedMs = Math.max(1, Date.now() - wallStart);
      const thinkingRatio =
        totalOutputTokens > 0 ? Math.round((totalThinkingTokens / totalOutputTokens) * 1000) / 1000 : 0;
      const avgFirstTokenMs = firstTokens.length
        ? Math.round(firstTokens.reduce((a, b) => a + b, 0) / firstTokens.length)
        : 0;

      const priors = this.history.filter((h) => h.adapterType === adapterType);
      const capPriors = priors.filter((h) => h.capability);
      const baselineScorePct = capPriors.length
        ? Math.round(capPriors.reduce((a, b) => a + (b.capability?.scorePct ?? 0), 0) / capPriors.length)
        : undefined;
      const thinkPriors = priors.filter((h) => h.mode !== "fingerprint" && h.telemetry.totalThinkingTokens > 0);
      const baselineThinkingRatio =
        mode !== "fingerprint" && thinkPriors.length
          ? Math.round((thinkPriors.reduce((a, b) => a + b.telemetry.thinkingRatio, 0) / thinkPriors.length) * 1000) / 1000
          : undefined;
      const thinkingDeltaPct =
        mode !== "fingerprint" && baselineThinkingRatio && baselineThinkingRatio > 0.05
          ? Math.round(((thinkingRatio - baselineThinkingRatio) / baselineThinkingRatio) * 100)
          : undefined;

      const { verdict, summary: verdictSummary } = evaluateProbeVerdictAndSummary({
        adapterType,
        mode,
        requestedModel: params.model?.trim() || undefined,
        reportedModel,
        capability,
        fingerprint,
        baselineScorePct,
        thinkingDeltaPct,
        allScoredResults,
      });

      const fullDetailRecord: AgentProbeRecord = {
        schema: 3,
        probeId: `probe-${crypto.randomUUID().slice(0, 8)}`,
        createdAt: new Date().toISOString(),
        nodeId: params.nodeId,
        nodeName: params.nodeName,
        adapterType,
        requestedModel: params.model?.trim() || undefined,
        effort: effort || undefined,
        reportedModel,
        mode,
        hasDetailFile: Boolean(this.detailDir),
        capability,
        fingerprint,
        telemetry: {
          avgFirstTokenMs,
          totalElapsedMs,
          totalInputTokens,
          totalOutputTokens,
          totalThinkingTokens,
          thinkingRatio,
        },
        baselineComparison: {
          priorRuns: priors.length,
          baselineScorePct,
          baselineThinkingRatio,
          thinkingDeltaPct,
          verdict,
          summary: verdictSummary,
        },
      };

      // SAFETY RULE (S4.1): Persist standalone detail + index BEFORE deleting any Agent probe conversations!
      if (this.storePath && this.detailDir) {
        const okDetail = this.persistDetailStrict(fullDetailRecord);
        if (!okDetail) {
          throw new Error("测智完整明细写入磁盘失败，已保留原始测智会话未予删除");
        }
        this.history = [stripHeavyDetailForIndex(fullDetailRecord), ...this.history].slice(0, 120);
        this.persistIndexStrict();
        durablySaved = true;
      } else {
        this.history = [stripHeavyDetailForIndex(fullDetailRecord), ...this.history].slice(0, 120);
        durablySaved = true;
      }

      // Now that the standalone Kivo probe record is durably persisted, clean up probe-spawned conversations!
      emitProgress("cleaning", "测智记录已安全落盘，正在清理临时测智会话…");
      cleanupExecuted = true;
      const cleanup = await this.cleanupHandler({
        adapterType,
        conversationIds: [...spawnedConversationIds],
        probeStartedAt,
      });
      fullDetailRecord.cleanup = cleanup;
      // The record (with any failed ids + retry button) now owns these ids; drop them from the restart journal.
      this.settlePendingCleanup([...spawnedConversationIds], []);

      // Update saved detail & index with verified cleanup status
      if (this.storePath && this.detailDir && durablySaved) {
        try {
          this.persistDetailStrict(fullDetailRecord);
          this.history = this.history.map((h) =>
            h.probeId === fullDetailRecord.probeId ? stripHeavyDetailForIndex(fullDetailRecord) : h,
          );
          this.persistIndexStrict();
        } catch {
          /* detail already persisted prior to cleanup */
        }
      } else {
        this.history = this.history.map((h) =>
          h.probeId === fullDetailRecord.probeId ? stripHeavyDetailForIndex(fullDetailRecord) : h,
        );
      }

      return stripHeavyDetailForIndex(fullDetailRecord);
    } catch (err) {
      // S4.1: If cancelled or timed out mid-probe (not a disk-persistence error), clean up any conversations spawned so far!
      const msg = err instanceof Error ? err.message : "";
      const isDiskWriteFailure = msg.includes("写入磁盘失败");
      if (!cleanupExecuted && !isDiskWriteFailure && spawnedConversationIds.size > 0) {
        cleanupExecuted = true;
        const res = await this.cleanupHandler({
          adapterType,
          conversationIds: [...spawnedConversationIds],
          probeStartedAt,
        }).catch(() => undefined);
        const stillFailed = res
          ? res.items.filter((i) => i.status === "failed").map((i) => i.conversationId)
          : [...spawnedConversationIds];
        // No record exists for an aborted probe, so keep failed ids in the journal for the next startup retry.
        this.settlePendingCleanup([...spawnedConversationIds], stillFailed);
      } else if (isDiskWriteFailure) {
        // Rule: never delete conversations whose results could not be saved. Hand them back to the user.
        this.settlePendingCleanup([...spawnedConversationIds], []);
      }
      throw err;
    }
  }
}
