import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Download,
  FileText,
  Fingerprint,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Upload,
} from "lucide-react";
import { Dialog } from "./Desk";
import { AgentIcon } from "./ui";
import { agentMeta } from "../lib/agents";
import { officialReferencePriceInfo } from "../lib/meter";
import { relTime } from "../lib/format";
import { useKivo } from "../lib/store";
import type { AgentGroup } from "../lib/aggregate";

type ProbeMode = "full" | "capability" | "fingerprint";
type ProbeEffort = "" | "low" | "medium" | "high" | "xhigh" | "max";
type ProbeAdapter = "codex" | "claude-code" | "antigravity";

interface ProbeModelOption {
  id: string;
  label: string;
  efforts?: string[];
  hidden?: boolean;
}

interface CliCap {
  supported: boolean;
  executable?: string;
  reason?: string;
  defaultModel?: string;
  models?: ProbeModelOption[];
}

const BUILTIN_UI_MODELS: Record<ProbeAdapter, ProbeModelOption[]> = {
  codex: [
    { id: "gpt-6.3-astra", label: "GPT-6.3 Astra" },
    { id: "gpt-6.2-astra", label: "GPT-6.2 Astra" },
    { id: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
    { id: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
    { id: "gpt-6.1-sol", label: "GPT-6.1 Sol" },
    { id: "gpt-6-astra", label: "GPT-6 Astra" },
    { id: "gpt-6-sol", label: "GPT-6 Sol" },
    { id: "gpt-6-luna", label: "GPT-6 Luna" },
    { id: "gpt-5.6-luna", label: "GPT-5.6 Luna" },
    { id: "gpt-5.6-terra", label: "GPT-5.6 Terra" },
    { id: "gpt-5.6-sol", label: "GPT-5.6 Sol" },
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

function canonicalizeModelIdUi(raw: string): string {
  let s = String(raw ?? "").trim().toLowerCase();
  if (!s) return "";
  s = s.replace(/\[[^\]]*\]/g, "");
  s = s.replace(/^(openai|anthropic|google|vertex|models)\//, "");
  if (s === "gemini-pro-orchestrator-neon") return "gemini-4-neon";
  if (s === "gemini-pro-orchestrator") return "gemini-4-carbon";
  s = s.replace(/-(none|low|medium|high|xhigh|max|ultra|persistent)$/, "");
  s = s.replace(/-\d{8}$/, "");
  s = s.replace(/(\d)-(\d)(?=$|[^0-9])/g, "$1.$2");
  return s;
}

function uiModelsEquivalent(expectedRaw: string, candidateId: string, candidateDisplayName?: string): boolean {
  const exp = canonicalizeModelIdUi(expectedRaw);
  if (!exp) return true;
  const rawTokens = [candidateId, candidateDisplayName || ""]
    .flatMap((v) => String(v).split("/"))
    .map((t) => t.trim())
    .filter(Boolean);
  const candidates = new Set<string>();
  for (const tok of rawTokens) {
    const c = canonicalizeModelIdUi(tok);
    if (!c) continue;
    candidates.add(c);
    if (/^\d/.test(c) && candidateId.toLowerCase().startsWith("gpt-")) {
      candidates.add(`gpt-${c}`);
    }
  }
  if (candidates.has(exp)) return true;
  for (const tier of ["opus", "sonnet", "haiku", "fable"] as const) {
    if ((exp === tier || exp === `claude-${tier}`) && [...candidates].some((c) => c.startsWith(`claude-${tier}`))) {
      return true;
    }
  }
  return false;
}

function estimateUiModelTier(rawModel: string): { familyKey: string; rank: number } | null {
  const c = canonicalizeModelIdUi(rawModel);
  if (!c) return null;
  if (c.startsWith("gpt-")) {
    if (c.startsWith("gpt-4o")) return { familyKey: "gpt", rank: c.includes("mini") ? 3.8 : 4.0 };
    const m = /^gpt-(\d+(?:\.\d+)?)(?:-(.+))?$/.exec(c);
    if (!m) return null;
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
    return { familyKey: "gpt", rank: Math.round((Number(m[1]) + bonus) * 1000) / 1000 };
  }
  if (c.startsWith("claude-")) {
    const m = /^claude-(opus|fable|sonnet|haiku)-(\d+(?:\.\d+)?)/.exec(c);
    if (!m) return null;
    const bonus = m[1] === "opus" || m[1] === "fable" ? 0.3 : m[1] === "sonnet" ? 0.15 : 0;
    return { familyKey: "claude", rank: Math.round((Number(m[2]) + bonus) * 1000) / 1000 };
  }
  if (c.startsWith("gemini-")) {
    if (c === "gemini-4-neon") return { familyKey: "gemini", rank: 4.5 };
    if (c === "gemini-4-carbon" || c === "gemini-4-hydrogen") return { familyKey: "gemini", rank: 4.35 };
    if (c === "gemini-4-argon") return { familyKey: "gemini", rank: 4.2 };
    if (c === "gemini-helium") return { familyKey: "gemini", rank: 4.1 };
    const m = /^gemini-(\d+(?:\.\d+)?)-(pro|flash-lite|flash)/.exec(c);
    if (m) return { familyKey: "gemini", rank: Number(m[1]) + (m[2] === "pro" ? 0.08 : m[2] === "flash" ? 0.02 : -0.04) };
  }
  return null;
}

/** Evaluates record verdict & mode-accurate badge copy (also retroactively corrects pre-0.8.6 stored records). */
function evaluateRecordUiPresentation(rec: ProbeRecord): {
  verdict: "healthy" | "degraded" | "mismatch";
  badgeLabel: string;
  badgeTone: "ok" | "warn" | "err";
  summaryText: string;
} {
  let verdict = rec.baselineComparison.verdict;
  let summaryText = rec.baselineComparison.summary;
  let isDowngrade = false;
  const targetModel = rec.requestedModel?.trim() || rec.reportedModel?.trim() || "";
  const fp = rec.fingerprint;

  if (fp && !fp.cheatingSuspected && fp.referenceSource === "dubias_official" && targetModel) {
    const top = fp.topMatch;
    const topProb = top.probability ?? 0;
    const matched = uiModelsEquivalent(targetModel, top.id, top.displayName);
    if (!matched && topProb >= 0.5) {
      const targetTier = estimateUiModelTier(targetModel);
      const topTier = estimateUiModelTier(top.id);
      const inTop5 = fp.rankings.find((r) => uiModelsEquivalent(targetModel, r.id, r.displayName));
      const targetProb = inTop5?.probability ?? null;
      if (targetProb == null || targetProb < 0.25) {
        verdict = "mismatch";
        isDowngrade = Boolean(targetTier && topTier && targetTier.familyKey === topTier.familyKey && topTier.rank < targetTier.rank);
        if (rec.baselineComparison.verdict === "healthy") {
          const probSuffix = targetProb != null ? `（${targetModel} 后验仅 ${(targetProb * 100).toFixed(1)}%）` : "";
          summaryText = `${isDowngrade ? "疑似模型降档" : "模型指纹不符"}：目标 ${targetModel}，但 Dubias 指纹以 ${(
            topProb * 100
          ).toFixed(1)}% 后验指向 ${top.displayName || top.id}${probSuffix}`;
        }
      }
    }
  }

  if (verdict === "mismatch") {
    const label = fp?.cheatingSuspected
      ? "疑似伪随机非模型序列"
      : isDowngrade || summaryText.includes("降档")
        ? "疑似模型降档 / 替换"
        : "模型指纹不符";
    return { verdict: "mismatch", badgeLabel: label, badgeTone: "err", summaryText };
  }
  if (verdict === "degraded") {
    return { verdict: "degraded", badgeLabel: "疑似思考缩水 / 降智", badgeTone: "warn", summaryText };
  }

  // Healthy: never claim "智力与思考正常" on a fingerprint-only run where capability wasn't tested!
  const matchedExplicit = Boolean(
    targetModel && fp?.referenceSource === "dubias_official" && uiModelsEquivalent(targetModel, fp.topMatch.id, fp.topMatch.displayName),
  );
  const badgeLabel =
    rec.mode === "fingerprint"
      ? matchedExplicit
        ? "模型指纹吻合"
        : "指纹识别完成"
      : rec.mode === "capability"
        ? "推理与思考正常"
        : matchedExplicit
          ? "能力与模型吻合"
          : "能力与思考正常";
  return { verdict: "healthy", badgeLabel, badgeTone: "ok", summaryText };
}

function ProbeSelect<T extends string | number>({
  label,
  value,
  options,
  onChange,
  width = 122,
  disabled = false,
}: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (next: T) => void;
  width?: number;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const current = options.find((o) => o.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocDown);
    document.addEventListener("click", onDocDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      document.removeEventListener("click", onDocDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="hstack" style={{ gap: 6, fontSize: 12, color: "var(--text-2)" }} ref={wrapRef}>
      <span>{label}</span>
      <div className="probe-dd" style={{ width }}>
        <button
          type="button"
          className={`probe-dd-btn${open ? " open" : ""}`}
          style={{ width: "100%" }}
          disabled={disabled}
          aria-haspopup="listbox"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{current?.label ?? String(value)}</span>
          <ChevronDown size={13} style={{ flexShrink: 0, opacity: 0.72 }} />
        </button>
        {open && (
          <div className="probe-dd-menu" role="listbox" aria-label={label}>
            <div className="probe-dd-list">
              {options.map((opt) => {
                const active = opt.value === value;
                return (
                  <button
                    key={String(opt.value)}
                    type="button"
                    role="option"
                    aria-selected={active}
                    className={`probe-dd-item${active ? " active" : ""}`}
                    onClick={() => {
                      onChange(opt.value);
                      setOpen(false);
                    }}
                  >
                    <span>{opt.label}</span>
                    {active && <Check size={13} style={{ flexShrink: 0 }} />}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function ProbeModelCombo({
  value,
  onChange,
  groups,
  defaultHint,
  disabled = false,
}: {
  value: string;
  onChange: (next: string) => void;
  groups: Array<{ adapterType: ProbeAdapter; title: string; models: ProbeModelOption[] }>;
  defaultHint: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    const t = window.setTimeout(() => inputRef.current?.focus(), 20);
    const onDocDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocDown);
    document.addEventListener("click", onDocDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener("mousedown", onDocDown);
      document.removeEventListener("click", onDocDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const allModels = useMemo(() => groups.flatMap((g) => g.models), [groups]);
  const activeOption = allModels.find((m) => m.id === value);
  const q = query.trim().toLowerCase();
  const filteredGroups = useMemo(
    () =>
      groups
        .map((g) => ({
          ...g,
          models: q
            ? g.models.filter((m) => m.id.toLowerCase().includes(q) || m.label.toLowerCase().includes(q))
            : g.models,
        }))
        .filter((g) => g.models.length > 0),
    [groups, q],
  );
  const exactInAll = query.trim() ? allModels.some((m) => m.id.toLowerCase() === q) : true;

  return (
    <div className="probe-dd" style={{ minWidth: 280 }} ref={wrapRef}>
      <button
        type="button"
        className={`probe-dd-btn${open ? " open" : ""}`}
        style={{ width: "100%" }}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {value ? (
          <span className="hstack" style={{ gap: 6, overflow: "hidden", minWidth: 0 }}>
            <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{activeOption ? activeOption.label : value}</span>
            {activeOption && activeOption.label.toLowerCase() !== value.toLowerCase() && (
              <span className="probe-dd-slug">{value}</span>
            )}
          </span>
        ) : (
          <span style={{ color: "var(--text-2)", fontWeight: 550 }}>{defaultHint}</span>
        )}
        <ChevronDown size={13} style={{ flexShrink: 0, opacity: 0.75 }} />
      </button>

      {open && (
        <div
          className="probe-dd-menu"
          style={{ minWidth: 392, maxWidth: "min(440px, calc(100vw - 48px))" }}
          role="listbox"
          aria-label="选择测试模型"
        >
          <div className="probe-dd-search">
            <input
              ref={inputRef}
              type="text"
              placeholder="搜索预设模型，或输入自定义模型 ID 回车…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && query.trim()) {
                  e.preventDefault();
                  onChange(query.trim());
                  setOpen(false);
                }
              }}
            />
          </div>
          <div className="probe-dd-list">
            <button
              type="button"
              role="option"
              aria-selected={!value}
              className={`probe-dd-item${!value ? " active" : ""}`}
              onClick={() => {
                onChange("");
                setOpen(false);
              }}
            >
              <span>{defaultHint}</span>
              {!value && <Check size={13} style={{ flexShrink: 0 }} />}
            </button>

            {query.trim() && !exactInAll && (
              <button
                type="button"
                role="option"
                aria-selected={value === query.trim()}
                className="probe-dd-item"
                onClick={() => {
                  onChange(query.trim());
                  setOpen(false);
                }}
              >
                <span>使用自定义模型 ID</span>
                <span className="probe-dd-item-sub">{query.trim()}</span>
              </button>
            )}

            {filteredGroups.map((g) => (
              <div key={g.adapterType}>
                {groups.length > 1 && <div className="probe-dd-group">{g.title}</div>}
                {g.models.map((m) => {
                  const active = value === m.id;
                  return (
                    <button
                      key={`${g.adapterType}:${m.id}`}
                      type="button"
                      role="option"
                      aria-selected={active}
                      className={`probe-dd-item${active ? " active" : ""}`}
                      onClick={() => {
                        onChange(m.id);
                        setOpen(false);
                      }}
                    >
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{m.label}</span>
                      {m.label.toLowerCase() !== m.id.toLowerCase() && (
                        <span className="probe-dd-item-sub">{m.id}</span>
                      )}
                      {active && <Check size={13} style={{ flexShrink: 0, marginLeft: 4 }} />}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

interface ProbeCleanupItem {
  conversationId: string;
  adapterType: ProbeAdapter;
  status: "cleaned" | "not_needed" | "failed";
  verifiedAt?: string;
  error?: string;
}

interface ProbeCleanupSummary {
  items: ProbeCleanupItem[];
  allClean: boolean;
  cleanedCount: number;
  failedCount: number;
  lastCheckedAt: string;
}

interface ProbeRecord {
  schema?: 3;
  probeId: string;
  createdAt: string;
  nodeId: string;
  nodeName: string;
  adapterType: ProbeAdapter;
  requestedModel?: string;
  effort?: ProbeEffort;
  reportedModel?: string;
  mode: ProbeMode;
  hasDetailFile?: boolean;
  capability?: {
    passed: number;
    total: number;
    scorePct: number;
    cases: Array<{
      id: string;
      title: string;
      passed: boolean;
      detail: string;
      firstTokenMs: number;
      totalMs: number;
      inputTokens?: number;
      outputTokens?: number;
      thinkingTokens?: number;
      rawExcerpt?: string;
    }>;
  };
  fingerprint?: {
    rounds: number;
    sampleCount: number;
    end37Ratio: number;
    end05Ratio: number;
    primeRatio: number;
    median: number;
    duplicateRate: number;
    referenceSource?: "dubias_official" | "custom_profile" | "offline_unloaded";
    referenceBuiltAt?: string;
    referenceSha256?: string;
    decision?: "scored" | "partial" | "unscorable" | "not_model";
    topMatch: {
      id: string;
      displayName?: string;
      family: string;
      vendor: string;
      similarity: number;
      probability?: number | null;
      rankingScore?: number | null;
      isSyntheticUniform?: boolean;
    };
    rankings: Array<{
      id: string;
      displayName?: string;
      family: string;
      vendor: string;
      similarity: number;
      probability?: number | null;
      rankingScore?: number | null;
    }>;
    cheatingSuspected: boolean;
    attribution: string;
    roundSamples?: Array<{
      round: number;
      language?: string;
      expectedCount: number;
      parsedCount: number;
      numbers: number[];
      rawExcerpt?: string;
    }>;
  };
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

interface ProbeJobSnapshot {
  jobId: string;
  nodeId: string;
  nodeName: string;
  adapterType: ProbeAdapter;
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
  record?: ProbeRecord;
  cleanup?: ProbeCleanupSummary;
  error?: string;
}

const DEMO_RECORDS: ProbeRecord[] = [
  {
    schema: 3,
    probeId: "demo-probe-1",
    createdAt: new Date(Date.now() - 18 * 60_000).toISOString(),
    nodeId: "demo-ninesense",
    nodeName: "NineSense",
    adapterType: "codex",
    reportedModel: "gpt-5.6-luna",
    effort: "high",
    mode: "full",
    capability: {
      passed: 3,
      total: 3,
      scorePct: 100,
      cases: [
        {
          id: "logic_fsm",
          title: "多约束状态机与单调纪元回滚推理",
          passed: true,
          detail: "状态机纪元与回滚不变量完全精确 (epoch=5, N2, sum=47)",
          firstTokenMs: 680,
          totalMs: 3120,
          outputTokens: 540,
          thinkingTokens: 412,
          rawExcerpt: '{"epoch":5,"leader":"N2","committedSum":47}',
        },
        {
          id: "bug_audit",
          title: "隐蔽并发缓存毒化与 UTF-8 字节截断双缺陷定位",
          passed: true,
          detail: "精准命中并发拒绝缓存毒化与 UTF-8 多字节截断 (Buffer.from)",
          firstTokenMs: 640,
          totalMs: 2890,
          outputTokens: 480,
          thinkingTokens: 356,
          rawExcerpt: '{"poisonedCacheCleanup":true,"utf8ByteTruncation":true,"fixApi":"Buffer.from"}',
        },
        {
          id: "strict_format",
          title: "五重正交约束精确指令遵循",
          passed: true,
          detail: "五重正交约束一次全过 (59:flux, 53:myth, 47:grid, 43:sync)",
          firstTokenMs: 610,
          totalMs: 2450,
          outputTokens: 390,
          thinkingTokens: 274,
          rawExcerpt: '[{"id":"P1","prime":59,"word":"flux"},{"id":"P2","prime":53,"word":"myth"},{"id":"P3","prime":47,"word":"grid"},{"id":"P4","prime":43,"word":"sync"}]',
        },
      ],
    },
    fingerprint: {
      rounds: 3,
      sampleCount: 920,
      end37Ratio: 0.21,
      end05Ratio: 0.191,
      primeRatio: 0.2,
      median: 182,
      duplicateRate: 0.622,
      referenceSource: "dubias_official",
      referenceBuiltAt: "2026-12-22T07:32:45.044Z",
      decision: "scored",
      topMatch: {
        id: "gpt-5.6-luna",
        displayName: "gpt-5.6-luna",
        family: "gpt-5.6-luna (GPT)",
        vendor: "openai",
        similarity: 0.99,
        probability: 0.99,
        rankingScore: 3.536,
      },
      rankings: [
        {
          id: "gpt-5.6-luna",
          displayName: "gpt-5.6-luna",
          family: "gpt-5.6-luna (GPT)",
          vendor: "openai",
          similarity: 0.99,
          probability: 0.99,
          rankingScore: 3.536,
        },
      ],
      cheatingSuspected: false,
      attribution: "Ikaleio/dubias 官方检测引擎与 89 模型参考库 (MIT License, Copyright © 2026 xqy2006)",
    },
    telemetry: {
      avgFirstTokenMs: 5123,
      totalElapsedMs: 217054,
      totalInputTokens: 87821,
      totalOutputTokens: 10263,
      totalThinkingTokens: 7993,
      thinkingRatio: 0.779,
      estimatedCostUsd: 0.2974,
    },
    cleanup: {
      items: [{ conversationId: "ephemeral (--ephemeral)", adapterType: "codex", status: "not_needed" }],
      allClean: true,
      cleanedCount: 0,
      failedCount: 0,
      lastCheckedAt: new Date(Date.now() - 18 * 60_000).toISOString(),
    },
    baselineComparison: {
      priorRuns: 2,
      baselineScorePct: 100,
      baselineThinkingRatio: 0.75,
      thinkingDeltaPct: 4,
      verdict: "healthy",
      summary: "能力探针 3/3 通过，Dubias 指纹最接近 gpt-5.6-luna",
    },
  },
];

const PROBEABLE_TYPES = new Set(["codex", "claude-code", "antigravity"]);

function downloadTextFile(filename: string, content: string, mime = "application/json;charset=utf-8") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/**
 * Cost shown for a probe uses the SAME reference price table as the 用量分析 page (lib/meter.ts) instead of a
 * second hard-coded table. Probe telemetry does not split cache hits, so this is an upper bound.
 */
function probeCostInfo(rec: ProbeRecord): { usd: number; model: string } | null {
  const model = rec.reportedModel || rec.requestedModel || rec.fingerprint?.topMatch.id || "";
  const info = model ? officialReferencePriceInfo(model) : undefined;
  if (!info) return null;
  const [inPerM, , outPerM] = info.rates;
  const usd = (rec.telemetry.totalInputTokens / 1e6) * inPerM + (rec.telemetry.totalOutputTokens / 1e6) * outPerM;
  return { usd: Math.round(usd * 10000) / 10000, model };
}

function buildProbeMarkdownReport(rec: ProbeRecord): string {
  const cost = probeCostInfo(rec);
  const lines: string[] = [
    `# Kivo 编码 Agent 测智与模型指纹报告`,
    ``,
    `- **记录编号**：\`${rec.probeId}\``,
    `- **测试时间**：${rec.createdAt}`,
    `- **执行设备**：${rec.nodeName} (\`${rec.nodeId}\`)`,
    `- **目标 Agent**：${agentMeta(rec.adapterType).name} (\`${rec.adapterType}\`)`,
    `- **报告模型**：\`${rec.reportedModel || rec.requestedModel || "客户端默认"}\`${rec.effort ? `（思考强度：${rec.effort}）` : ""}`,
    `- **判定结论**：${rec.baselineComparison.verdict} — ${rec.baselineComparison.summary}`,
    `- **Token 消耗**：输入 ${rec.telemetry.totalInputTokens.toLocaleString()} / 输出 ${rec.telemetry.totalOutputTokens.toLocaleString()}（其中思考 ${rec.telemetry.totalThinkingTokens.toLocaleString()}，占比 ${(rec.telemetry.thinkingRatio * 100).toFixed(1)}%）${
      cost
        ? ` · 参考价上限约 $${cost.usd.toFixed(4)}（按 ${cost.model} 参考单价，未区分缓存命中）`
        : " · 暂无该型号参考单价"
    }`,
    `- **耗时指标**：平均首字 ${rec.telemetry.avgFirstTokenMs} ms · 总耗时 ${(rec.telemetry.totalElapsedMs / 1000).toFixed(1)} s`,
    ``,
  ];
  if (rec.capability) {
    lines.push(`## 一、防降智能力微基准（${rec.capability.passed}/${rec.capability.total} · ${rec.capability.scorePct}%）`, ``);
    for (const c of rec.capability.cases) {
      lines.push(`### ${c.passed ? "✅ PASS" : "❌ FAIL"} · ${c.title} (\`${c.id}\`)`);
      lines.push(`- 判定说明：${c.detail}`);
      lines.push(`- 首字 / 总耗时：${c.firstTokenMs} ms / ${(c.totalMs / 1000).toFixed(1)} s`);
      if (c.rawExcerpt) {
        lines.push(`- 原始回答摘录（已脱敏）：`, "```", c.rawExcerpt, "```");
      }
      lines.push(``);
    }
  }
  if (rec.fingerprint) {
    const fp = rec.fingerprint;
    lines.push(`## 二、Dubias 模型指纹识别（${fp.rounds} 轮 · ${fp.sampleCount} 个有效数字）`, ``);
    lines.push(
      `- **最匹配模型**：\`${fp.topMatch.displayName || fp.topMatch.id}\`${
        fp.topMatch.probability != null ? `（后验概率 ${(fp.topMatch.probability * 100).toFixed(2)}%）` : ""
      }`,
    );
    lines.push(
      `- **分布统计**：尾数 3/7 占 ${(fp.end37Ratio * 100).toFixed(1)}% · 尾数 0/5 占 ${(fp.end05Ratio * 100).toFixed(1)}% · 质数占 ${(fp.primeRatio * 100).toFixed(1)}% · 中位数 ${fp.median}`,
    );
    if (fp.referenceBuiltAt || fp.referenceSha256) {
      lines.push(`- **参考库版本**：${fp.referenceBuiltAt || "—"} · SHA-256 \`${fp.referenceSha256 || "—"}\``);
    }
    if (fp.rankings.length) {
      lines.push(``, `| 排名 | 候选模型 | 家族 | 后验概率 / 排位分 |`, `|---:|---|---|---:|`);
      fp.rankings.slice(0, 5).forEach((r, idx) => {
        const score =
          r.probability != null
            ? `${(r.probability * 100).toFixed(2)}%`
            : r.rankingScore != null
              ? r.rankingScore.toFixed(3)
              : `${(r.similarity * 100).toFixed(1)}%`;
        lines.push(`| #${idx + 1} | \`${r.displayName || r.id}\` | ${r.family} | ${score} |`);
      });
      lines.push(``);
    }
    if (fp.roundSamples?.length) {
      lines.push(`### 各轮采样序列明细`);
      for (const rs of fp.roundSamples) {
        lines.push(`- **第 ${rs.round} 轮**（语言：\`${rs.language || "auto"}\`，有效采样 ${rs.parsedCount}/${rs.expectedCount}）：`);
        lines.push(`  \`${rs.numbers.join(", ")}\``);
      }
      lines.push(``);
    }
  }
  if (rec.cleanup) {
    lines.push(`## 三、测智临时会话清理核验`, ``);
    lines.push(`- **状态**：${rec.cleanup.allClean ? "全部已清理 / 无残留" : `存在 ${rec.cleanup.failedCount} 条待重试`}（核验时间：${rec.cleanup.lastCheckedAt}）`);
    for (const item of rec.cleanup.items) {
      lines.push(
        `  - \`${item.conversationId}\`：${
          item.status === "cleaned" ? "已删除并核验" : item.status === "not_needed" ? "无痕模式无需删除" : `清理失败 (${item.error || "未知"})`
        }`,
      );
    }
  }
  return lines.join("\n");
}

function estimateTokenRangeLabel(mode: ProbeMode, rounds: number, targetCount: number): { perTarget: string; totalRange: string; estMinutes: string } {
  const minK = mode === "capability" ? 45 : mode === "fingerprint" ? 18 * rounds : 45 + 18 * rounds;
  const maxK = mode === "capability" ? 85 : mode === "fingerprint" ? 43 * rounds : 85 + 43 * rounds;
  const minMin = mode === "capability" ? 1.5 : mode === "fingerprint" ? 0.6 * rounds : 1.5 + 0.6 * rounds;
  const maxMin = mode === "capability" ? 2.2 : mode === "fingerprint" ? 0.9 * rounds : 2.2 + 0.8 * rounds;
  return {
    perTarget: `约 ${(minK / 10).toFixed(1)} 万–${(maxK / 10).toFixed(1)} 万 Tokens`,
    totalRange: `约 ${((minK * targetCount) / 10).toFixed(1)} 万–${((maxK * targetCount) / 10).toFixed(1)} 万 Tokens`,
    estMinutes: `约 ${Math.max(1, Math.round(minMin * targetCount))}–${Math.max(2, Math.ceil(maxMin * targetCount))} 分钟`,
  };
}

export function AgentProbePanel({ groups, deviceFilter }: { groups: AgentGroup[]; deviceFilter?: string }) {
  const { nodes, settings, source, isDemo } = useKivo();
  const [mode, setMode] = useState<ProbeMode>("full");
  const [modelOverride, setModelOverride] = useState("");
  const [effort, setEffort] = useState<ProbeEffort>("");
  const [rounds, setRounds] = useState(3);
  const [concurrency, setConcurrency] = useState(3);
  const [selectedTargets, setSelectedTargets] = useState<Record<string, boolean>>({});
  const [confirmRunOpen, setConfirmRunOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ProbeRecord | null>(null);
  const [activeJobs, setActiveJobs] = useState<ProbeJobSnapshot[]>([]);
  const [updatingBank, setUpdatingBank] = useState(false);
  const [statusText, setStatusText] = useState("");
  const [errorText, setErrorText] = useState("");
  const [records, setRecords] = useState<ProbeRecord[]>(() => (isDemo ? DEMO_RECORDS : []));
  const [expandedDetails, setExpandedDetails] = useState<Record<string, ProbeRecord | null>>({});
  const [loadingDetailId, setLoadingDetailId] = useState<string>("");
  const [retryingCleanupId, setRetryingCleanupId] = useState<string>("");
  const [refCount, setRefCount] = useState(isDemo ? 89 : 0);
  const [refBuiltAt, setRefBuiltAt] = useState<string>(isDemo ? "2026-12-22" : "");
  const [refReady, setRefReady] = useState<boolean>(isDemo);
  const [nodeCaps, setNodeCaps] = useState<Record<string, Record<string, CliCap>>>({});
  const pollTimerRef = useRef<number | null>(null);

  const running = activeJobs.some((j) => j.status === "running");

  const authHeaders = useMemo(() => {
    const h: Record<string, string> = { "Content-Type": "application/json" };
    if (source === "cloud" && settings.cloudToken.trim()) {
      h.Authorization = `Bearer ${settings.cloudToken.trim()}`;
    }
    return h;
  }, [source, settings.cloudToken]);

  function nodeBaseUrl(nodeId: string, subPath: string): string {
    if (source === "local") {
      return `${settings.localUrl.replace(/\/+$/, "")}/api/probe${subPath}`;
    }
    return `${settings.cloudUrl.replace(/\/+$/, "")}/api/nodes/${encodeURIComponent(nodeId)}/probe${subPath}`;
  }

  async function loadAllHistory() {
    if (isDemo) {
      setRecords(DEMO_RECORDS);
      setRefCount(89);
      setRefBuiltAt("2026-12-22");
      setRefReady(true);
      return;
    }
    try {
      const merged: ProbeRecord[] = [];
      const discoveredJobs: ProbeJobSnapshot[] = [];
      const capsMap: Record<string, Record<string, CliCap>> = {};
      let maxRefs = 0;
      let latestBuilt = "";
      let anyReady = false;

      const absorb = (nId: string, data: any) => {
        if (typeof data?.referenceCount === "number") maxRefs = Math.max(maxRefs, data.referenceCount);
        if (data?.referenceReady) anyReady = true;
        if (typeof data?.referenceBuiltAt === "string" && data.referenceBuiltAt > latestBuilt) {
          latestBuilt = data.referenceBuiltAt;
        }
        if (data?.cliCapabilities && typeof data.cliCapabilities === "object") {
          capsMap[nId] = data.cliCapabilities;
        }
        if (Array.isArray(data?.activeJobs)) {
          for (const j of data.activeJobs) {
            if (j?.jobId && j.status === "running") discoveredJobs.push(j);
          }
        }
        if (Array.isArray(data?.records)) merged.push(...data.records);
      };

      if (source === "local") {
        const res = await fetch(`${settings.localUrl.replace(/\/+$/, "")}/api/probe/history`);
        if (res.ok) {
          const data = await res.json();
          absorb(data?.nodeId || nodes[0]?.nodeId || "local", data);
        }
      } else if (source === "cloud") {
        const onlineNodes = nodes.filter((n) => n.online);
        await Promise.all(
          onlineNodes.map(async (n) => {
            try {
              const res = await fetch(
                `${settings.cloudUrl.replace(/\/+$/, "")}/api/nodes/${encodeURIComponent(n.nodeId)}/probe/history`,
                { headers: authHeaders },
              );
              if (res.ok) absorb(n.nodeId, await res.json());
            } catch {
              /* ignore offline node */
            }
          }),
        );
      }
      merged.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      setRecords(merged);
      setRefCount(maxRefs);
      setRefReady(anyReady);
      if (latestBuilt) setRefBuiltAt(latestBuilt.slice(0, 10));
      setNodeCaps(capsMap);
      if (discoveredJobs.length > 0) {
        setActiveJobs((prev) => {
          const map = new Map(prev.map((x) => [x.jobId, x]));
          for (const dj of discoveredJobs) map.set(dj.jobId, dj);
          return [...map.values()];
        });
      }
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    void loadAllHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, nodes.length, isDemo]);

  // 2-second lightweight polling loop for active background probe jobs (S5.1)
  useEffect(() => {
    const runningList = activeJobs.filter((j) => j.status === "running");
    if (!runningList.length || isDemo) {
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      return;
    }

    const pollOnce = async () => {
      let finishedAny = false;
      const errors: string[] = [];
      const updated = await Promise.all(
        activeJobs.map(async (job) => {
          if (job.status !== "running") return job;
          try {
            const url = nodeBaseUrl(job.nodeId, `/jobs/${encodeURIComponent(job.jobId)}`);
            const res = await fetch(url, { headers: authHeaders });
            if (!res.ok) return job;
            const next = (await res.json()) as ProbeJobSnapshot;
            if (next.status !== "running") {
              finishedAny = true;
              if (next.status === "failed" && next.error) {
                errors.push(`${next.nodeName} · ${agentMeta(next.adapterType).name}：${next.error}`);
              }
            }
            return next;
          } catch {
            return job;
          }
        }),
      );
      setActiveJobs(updated.filter((j) => j.status === "running"));
      if (errors.length) setErrorText(errors.join("；"));
      if (finishedAny) {
        await loadAllHistory();
        if (!errors.length) {
          setStatusText("后台测智任务已完成，独立明细已保存并自动清理临时测智会话 ✓");
        }
      }
    };

    pollTimerRef.current = window.setInterval(() => {
      void pollOnce();
    }, 2000);
    return () => {
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeJobs.map((j) => `${j.jobId}:${j.status}`).join("|"), isDemo, source]);

  const candidates = useMemo(() => {
    const out: Array<{
      key: string;
      nodeId: string;
      nodeName: string;
      adapterType: ProbeAdapter;
      online: boolean;
      version?: string;
      probeSupported: boolean;
      unavailableReason?: string;
    }> = [];
    for (const n of nodes) {
      if (deviceFilter && n.nodeId !== deviceFilter) continue;
      const capsForNode = nodeCaps[n.nodeId];
      for (const ad of n.adapters) {
        if (!PROBEABLE_TYPES.has(ad.type) || !ad.installed) continue;
        const cap = capsForNode?.[ad.type];
        const probeSupported = cap
          ? cap.supported
          : ad.type === "antigravity"
            ? Boolean(ad.capabilities.workspaceDispatch)
            : ad.capabilities.l2Dispatch;
        const unavailableReason =
          cap?.reason ??
          (!probeSupported && ad.type === "antigravity"
            ? "当前设备未安装 agy 命令行（仅桌面端暂不支持无副作用隔离单轮探针）"
            : undefined);
        const key = `${n.nodeId}::${ad.type}`;
        out.push({
          key,
          nodeId: n.nodeId,
          nodeName: n.displayName,
          adapterType: ad.type as ProbeAdapter,
          online: n.online,
          version: ad.version,
          probeSupported,
          unavailableReason,
        });
      }
    }
    return out;
  }, [nodes, deviceFilter, groups, nodeCaps]);

  useEffect(() => {
    const runnable = candidates.filter((c) => c.online && c.probeSupported);
    const anyValidSelected = runnable.some((c) => selectedTargets[c.key]);
    if (!anyValidSelected && runnable.length > 0) {
      setSelectedTargets({ [runnable[0].key]: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidates.map((c) => `${c.key}:${c.probeSupported}`).join("|")]);

  const pickedList = candidates.filter((c) => selectedTargets[c.key] && c.online && c.probeSupported);
  const est = estimateTokenRangeLabel(mode, rounds, Math.max(1, pickedList.length));

  const activeAdapterTypes = useMemo<ProbeAdapter[]>(() => {
    const fromPicked = [...new Set(pickedList.map((p) => p.adapterType))];
    if (fromPicked.length) return fromPicked;
    const fromOnline = [...new Set(candidates.filter((c) => c.online && c.probeSupported).map((c) => c.adapterType))];
    return fromOnline.length ? fromOnline : ["codex", "antigravity", "claude-code"];
  }, [pickedList, candidates]);

  const modelGroupsForPicker = useMemo(() => {
    return activeAdapterTypes.map((adType) => {
      const seen = new Set<string>();
      const merged: ProbeModelOption[] = [];
      const add = (m: ProbeModelOption) => {
        if (!m?.id || seen.has(m.id)) return;
        seen.add(m.id);
        merged.push(m);
      };
      // Prefer live models reported by the selected/online nodes for this adapterType
      for (const nodeId of Object.keys(nodeCaps)) {
        const cap = nodeCaps[nodeId]?.[adType];
        if (Array.isArray(cap?.models)) {
          for (const m of cap.models) add(m);
        }
      }
      for (const b of BUILTIN_UI_MODELS[adType]) add(b);
      return {
        adapterType: adType,
        title: `${agentMeta(adType).name} 可选模型`,
        models: merged,
      };
    });
  }, [activeAdapterTypes, nodeCaps]);

  // If user switches from checking e.g. Codex (with a Codex-only preset selected) to checking Antigravity only,
  // auto-clear the incompatible preset so they don't accidentally pass a Codex model ID to agy!
  useEffect(() => {
    const cur = modelOverride.trim();
    if (!cur || activeAdapterTypes.length !== 1) return;
    const currentType = activeAdapterTypes[0];
    const inCurrent = modelGroupsForPicker[0]?.models.some((m) => m.id === cur);
    if (inCurrent) return;
    const otherTypes = (["codex", "antigravity", "claude-code"] as ProbeAdapter[]).filter((t) => t !== currentType);
    const isKnownOtherPreset = otherTypes.some(
      (ot) =>
        BUILTIN_UI_MODELS[ot].some((m) => m.id === cur) ||
        Object.values(nodeCaps).some((nc) => nc?.[ot]?.models?.some((m) => m.id === cur)),
    );
    if (isKnownOtherPreset) {
      setModelOverride("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeAdapterTypes.join("|")]);

  function resolveModelForTarget(targetAdapter: ProbeAdapter): string | undefined {
    const cur = modelOverride.trim();
    if (!cur) return undefined;
    if (activeAdapterTypes.length <= 1) return cur;
    // Multi-adapter batch: only apply preset model to adapters whose catalog contains it (custom unknown IDs apply to all)
    const ownerTypes = (["codex", "antigravity", "claude-code"] as ProbeAdapter[]).filter(
      (t) =>
        BUILTIN_UI_MODELS[t].some((m) => m.id === cur) ||
        Object.values(nodeCaps).some((nc) => nc?.[t]?.models?.some((m) => m.id === cur)),
    );
    if (ownerTypes.length > 0 && !ownerTypes.includes(targetAdapter)) return undefined;
    return cur;
  }

  function toggleAllCandidates() {
    const onlineOnes = candidates.filter((c) => c.online && c.probeSupported);
    const allOn = onlineOnes.length > 0 && onlineOnes.every((c) => selectedTargets[c.key]);
    if (allOn) {
      setSelectedTargets({});
    } else {
      const next: Record<string, boolean> = {};
      for (const c of onlineOnes) next[c.key] = true;
      setSelectedTargets(next);
    }
  }

  async function refreshOfficialDubiasBank() {
    if (updatingBank || isDemo) return;
    setUpdatingBank(true);
    setErrorText("");
    setStatusText("正在从 Dubias 官方镜像校验 SHA-256 并同步最新模型指纹参考库…");
    try {
      if (source === "local") {
        const res = await fetch(`${settings.localUrl.replace(/\/+$/, "")}/api/probe/update-bank`, {
          method: "POST",
          headers: authHeaders,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      } else {
        const onlineNodes = nodes.filter((n) => n.online);
        if (!onlineNodes.length) throw new Error("当前没有在线设备可更新参考库");
        await Promise.all(
          onlineNodes.map(async (n) => {
            const res = await fetch(
              `${settings.cloudUrl.replace(/\/+$/, "")}/api/nodes/${encodeURIComponent(n.nodeId)}/probe/update-bank`,
              { method: "POST", headers: authHeaders },
            );
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(`${n.displayName}：${data?.error || `HTTP ${res.status}`}`);
          }),
        );
      }
      await loadAllHistory();
      setStatusText("Dubias 官方参考指纹库已校验更新至最新版 ✓");
    } catch (e) {
      setErrorText(e instanceof Error ? e.message : "更新参考库失败");
      setStatusText("");
    } finally {
      setUpdatingBank(false);
    }
  }

  async function launchConfirmedProbes() {
    setConfirmRunOpen(false);
    if (!pickedList.length || running) return;
    setErrorText("");
    if (isDemo) {
      setStatusText("正在向演示节点派发只读沙箱测智探针…");
      await new Promise((r) => setTimeout(r, 450));
      setRecords(DEMO_RECORDS);
      setStatusText("演示测智完成");
      return;
    }

    const launched: ProbeJobSnapshot[] = [];
    try {
      for (const target of pickedList) {
        const body = JSON.stringify({
          adapterType: target.adapterType,
          mode,
          model: resolveModelForTarget(target.adapterType),
          effort: effort || undefined,
          rounds,
          concurrency: Math.min(rounds, concurrency),
        });
        const url = source === "local" ? nodeBaseUrl(target.nodeId, "/run") : nodeBaseUrl(target.nodeId, "");
        const res = await fetch(url, { method: "POST", headers: authHeaders, body });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(`${target.nodeName} · ${agentMeta(target.adapterType).name}：${data?.error || `HTTP ${res.status}`}`);
        }
        if (data?.job) {
          launched.push(data.job as ProbeJobSnapshot);
        }
      }
      if (launched.length) {
        setActiveJobs((prev) => [...launched, ...prev]);
        setStatusText(`已在后台启动 ${launched.length} 个测智任务（每 2 秒自动同步进度，跨机免超时）`);
      } else {
        await loadAllHistory();
      }
    } catch (e) {
      setErrorText(e instanceof Error ? e.message : "启动测智任务失败");
      if (launched.length) setActiveJobs((prev) => [...launched, ...prev]);
    }
  }

  async function cancelJob(job: ProbeJobSnapshot) {
    try {
      setStatusText(`正在取消 ${job.nodeName} · ${agentMeta(job.adapterType).name} 的测智并清理临时会话…`);
      const url = nodeBaseUrl(job.nodeId, `/jobs/${encodeURIComponent(job.jobId)}/cancel`);
      await fetch(url, { method: "POST", headers: authHeaders });
      setActiveJobs((prev) => prev.filter((j) => j.jobId !== job.jobId));
      setStatusText(`已取消 ${agentMeta(job.adapterType).name} 测智，并已清理中途生成的临时会话`);
    } catch (e) {
      setErrorText(e instanceof Error ? e.message : "取消任务失败");
    }
  }

  async function fetchFullDetail(rec: ProbeRecord): Promise<ProbeRecord> {
    if (isDemo) return rec;
    const cached = expandedDetails[rec.probeId];
    if (cached) return cached;
    const url = nodeBaseUrl(rec.nodeId, `/records/${encodeURIComponent(rec.probeId)}`);
    const res = await fetch(url, { headers: authHeaders });
    if (!res.ok) return rec;
    const full = (await res.json()) as ProbeRecord;
    return full;
  }

  async function toggleExpandDetail(rec: ProbeRecord) {
    if (expandedDetails[rec.probeId]) {
      setExpandedDetails((prev) => {
        const next = { ...prev };
        delete next[rec.probeId];
        return next;
      });
      return;
    }
    setLoadingDetailId(rec.probeId);
    try {
      const full = await fetchFullDetail(rec);
      setExpandedDetails((prev) => ({ ...prev, [rec.probeId]: full }));
    } finally {
      setLoadingDetailId("");
    }
  }

  async function handleExport(rec: ProbeRecord, format: "json" | "md") {
    const full = await fetchFullDetail(rec);
    if (format === "json") {
      downloadTextFile(`${rec.probeId}-${rec.adapterType}.json`, JSON.stringify(full, null, 2));
    } else {
      downloadTextFile(`${rec.probeId}-${rec.adapterType}.md`, buildProbeMarkdownReport(full), "text/markdown;charset=utf-8");
    }
  }

  async function handleRetryCleanup(rec: ProbeRecord) {
    if (isDemo || retryingCleanupId) return;
    setRetryingCleanupId(rec.probeId);
    setErrorText("");
    try {
      const url = nodeBaseUrl(rec.nodeId, `/records/${encodeURIComponent(rec.probeId)}/retry-cleanup`);
      const res = await fetch(url, { method: "POST", headers: authHeaders });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "重试清理失败");
      if (expandedDetails[rec.probeId]) {
        setExpandedDetails((prev) => ({ ...prev, [rec.probeId]: data as ProbeRecord }));
      }
      await loadAllHistory();
      setStatusText("已完成临时测智会话重试清理与核验 ✓");
    } catch (e) {
      setErrorText(e instanceof Error ? e.message : "重试清理失败");
    } finally {
      setRetryingCleanupId("");
    }
  }

  async function confirmDeleteRecord() {
    const rec = deleteTarget;
    setDeleteTarget(null);
    if (!rec) return;
    if (isDemo) {
      setRecords((prev) => prev.filter((r) => r.probeId !== rec.probeId));
      return;
    }
    try {
      const url = nodeBaseUrl(rec.nodeId, `/records/${encodeURIComponent(rec.probeId)}`);
      const res = await fetch(url, { method: "DELETE", headers: authHeaders });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error || "删除失败");
      }
      setRecords((prev) => prev.filter((r) => r.probeId !== rec.probeId));
      setExpandedDetails((prev) => {
        const next = { ...prev };
        delete next[rec.probeId];
        return next;
      });
      setStatusText(`已删除测智记录 ${rec.probeId} 及其独立明细文件`);
    } catch (e) {
      setErrorText(e instanceof Error ? e.message : "删除记录失败");
    }
  }

  async function importCustomDubiasJson() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        const profiles = Array.isArray(parsed) ? parsed : parsed?.profiles;
        const targetNode = nodes.find((n) => n.online);
        const url =
          source === "local"
            ? `${settings.localUrl.replace(/\/+$/, "")}/api/probe/reference-bank`
            : targetNode
              ? `${settings.cloudUrl.replace(/\/+$/, "")}/api/nodes/${encodeURIComponent(targetNode.nodeId)}/probe/reference-bank`
              : "";
        if (!url) throw new Error("当前没有在线设备可写入参考库");
        const res = await fetch(url, { method: "POST", headers: authHeaders, body: JSON.stringify({ profiles }) });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || "导入失败");
        await loadAllHistory();
        setStatusText(`已导入 ${data.imported} 条自定义模型样本（当前参考库共 ${data.total} 个模型）`);
      } catch (e) {
        setErrorText(e instanceof Error ? e.message : "读取参考库 JSON 失败");
      }
    };
    input.click();
  }

  return (
    <div className="probe-panel" style={{ display: "grid", gap: 14 }}>
      <section className="desk-pane" style={{ display: "grid", gap: 12 }}>
        <div className="desk-tools" style={{ flexWrap: "wrap", gap: 10 }}>
          <div className="fleet-filter" role="group" aria-label="测智模式">
            <button type="button" aria-pressed={mode === "full"} onClick={() => setMode("full")}>
              <Sparkles size={13} style={{ marginRight: 5, verticalAlign: "-2px" }} />
              综合检测（测智 + 指纹）
            </button>
            <button type="button" aria-pressed={mode === "capability"} onClick={() => setMode("capability")}>
              <Cpu size={13} style={{ marginRight: 5, verticalAlign: "-2px" }} />
              防降智能力微基准（3 题）
            </button>
            <button type="button" aria-pressed={mode === "fingerprint"} onClick={() => setMode("fingerprint")}>
              <Fingerprint size={13} style={{ marginRight: 5, verticalAlign: "-2px" }} />
              模型指纹（Dubias 真实库）
            </button>
          </div>
          <div className="spacer" />
          <span
            className={`pill sm ${refReady ? "ok" : "muted"}`}
            title="基于 Ikaleio/dubias (MIT License) 官方检测器与真实采样参考库，SHA-256 完整性校验"
          >
            {refReady
              ? `Dubias 参考库 · ${refCount} 个真实模型${refBuiltAt ? ` · ${refBuiltAt}` : ""} (MIT)`
              : "Dubias 参考库未缓存 · 首次运行自动拉取"}
          </span>
          <button
            type="button"
            className="btn sm ghost"
            disabled={updatingBank || running}
            onClick={() => void refreshOfficialDubiasBank()}
          >
            <RefreshCw size={13} className={updatingBank ? "spin" : undefined} />
            {updatingBank ? "校验中…" : "检查更新"}
          </button>
          <button type="button" className="btn sm ghost" onClick={() => void importCustomDubiasJson()}>
            <Upload size={13} />
            导入样本 JSON
          </button>
        </div>

        <div className="desk-meta" style={{ margin: 0 }}>
          直接对所选设备上的真实 <b>Codex / Claude Code / Antigravity</b> 发起隔离只读探针；测完并落盘后自动清理 Agent 内产生的临时测智会话，结果在 Kivo 独立保存。
          <span style={{ marginLeft: 6 }}>
            <ShieldCheck size={13} style={{ verticalAlign: "-2px", marginRight: 3 }} />
            实测额度参考：当前模式单实例预计 <b>{est.perTarget}</b>（大部分为客户端自带系统提示词），耗时 {est.estMinutes}。
          </span>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
          <ProbeModelCombo
            value={modelOverride}
            onChange={setModelOverride}
            groups={modelGroupsForPicker}
            defaultHint={
              activeAdapterTypes.length === 1
                ? `默认（跟随 ${agentMeta(activeAdapterTypes[0]).name} 客户端）`
                : "默认（跟随各客户端当前模型）"
            }
            disabled={running}
          />
          <ProbeSelect<ProbeEffort>
            label="思考强度"
            value={effort}
            onChange={setEffort}
            width={118}
            disabled={running}
            options={[
              { value: "", label: "默认" },
              { value: "low", label: "低 (low)" },
              { value: "medium", label: "中 (medium)" },
              { value: "high", label: "高 (high)" },
              { value: "xhigh", label: "超高 (xhigh)" },
              { value: "max", label: "极高 (max)" },
            ]}
          />
          {mode !== "capability" && (
            <>
              <ProbeSelect<number>
                label="采样轮数"
                value={rounds}
                onChange={(r) => {
                  setRounds(r);
                  if (concurrency > r) setConcurrency(r);
                }}
                width={146}
                disabled={running}
                options={[
                  { value: 3, label: "3 轮 (~930数)" },
                  { value: 2, label: "2 轮 (~620数)" },
                  { value: 1, label: "1 轮 (~310数)" },
                ]}
              />
              <ProbeSelect<number>
                label="并发数"
                value={Math.min(rounds, concurrency)}
                onChange={setConcurrency}
                width={72}
                disabled={running}
                options={[1, 2, 3]
                  .filter((n) => n <= rounds)
                  .map((n) => ({ value: n, label: String(n) }))}
              />
            </>
          )}
          <button
            type="button"
            className="btn sm"
            onClick={toggleAllCandidates}
            disabled={!candidates.some((c) => c.online && c.probeSupported) || running}
          >
            全选可测 ({candidates.filter((c) => c.online && c.probeSupported).length})
          </button>
          <div className="spacer" />
          <button
            type="button"
            className="btn primary sm"
            disabled={!pickedList.length || running}
            onClick={() => setConfirmRunOpen(true)}
          >
            {running ? <RefreshCw size={14} className="spin" /> : <Play size={14} />}
            {running ? "后台实测中…" : `开始实测 (${pickedList.length})`}
          </button>
        </div>

        {/* Target Device x Agent Selection Grid */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 8 }}>
          {candidates.map((c) => {
            const meta = agentMeta(c.adapterType);
            const selectable = c.online && c.probeSupported;
            const checked = selectable && Boolean(selectedTargets[c.key]);
            return (
              <label
                key={c.key}
                title={c.unavailableReason}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 9,
                  padding: "9px 12px",
                  borderRadius: 10,
                  border: `1px solid ${checked ? "var(--sel)" : "var(--line-2)"}`,
                  background: checked ? "var(--brand-soft)" : "var(--bg-1)",
                  cursor: selectable ? "pointer" : "not-allowed",
                  opacity: selectable ? 1 : 0.58,
                }}
              >
                <input
                  type="checkbox"
                  disabled={!selectable || running}
                  checked={checked}
                  onChange={(e) => setSelectedTargets((prev) => ({ ...prev, [c.key]: e.target.checked }))}
                />
                <AgentIcon type={c.adapterType} size={24} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontWeight: 700, fontSize: 12.5 }} className="truncate">
                    {meta.name} · {c.nodeName}
                  </div>
                  <small style={{ fontSize: 11, color: selectable ? "var(--text-2)" : "var(--warn)" }} className="truncate">
                    {!c.online
                      ? "设备离线"
                      : selectable
                        ? c.adapterType === "antigravity"
                          ? "CLI 就绪 · 测后自动清理会话"
                          : "CLI 就绪 · 无痕只读隔离"
                        : c.unavailableReason || "当前设备不支持隔离 CLI 探针"}
                  </small>
                </div>
              </label>
            );
          })}
          {!candidates.length && (
            <div className="desk-empty" style={{ gridColumn: "1 / -1" }}>
              当前筛选下未检测到已安装的 Codex / Claude Code / Antigravity 实例
            </div>
          )}
        </div>

        {/* Live Background Probe Jobs (S5.1: 2s polling + cancel + token counter) */}
        {activeJobs.length > 0 && (
          <div style={{ display: "grid", gap: 8 }}>
            {activeJobs.map((job) => {
              const pct = Math.min(100, Math.round((job.completedSteps / Math.max(1, job.totalSteps)) * 100));
              const elapsedSec = Math.max(1, Math.round((Date.now() - Date.parse(job.startedAt)) / 1000));
              return (
                <div
                  key={job.jobId}
                  style={{
                    border: "1px solid var(--sel)",
                    background: "var(--brand-soft)",
                    borderRadius: 10,
                    padding: "10px 12px",
                    display: "grid",
                    gap: 6,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <RefreshCw size={13} className="spin" />
                    <strong>
                      {agentMeta(job.adapterType).name} @ {job.nodeName}
                    </strong>
                    {job.reportedModel && <code style={{ fontSize: 11 }}>{job.reportedModel}</code>}
                    <span className="pill sm run">
                      进度 {job.completedSteps}/{job.totalSteps} ({pct}%) · {elapsedSec}s
                    </span>
                    <span style={{ fontSize: 12, color: "var(--text-2)" }}>{job.stepLabel}</span>
                    <div className="spacer" />
                    <small style={{ fontSize: 11.5, color: "var(--text-2)" }}>
                      已用 {(job.tokensSoFar.input + job.tokensSoFar.output).toLocaleString()} tok（思考{" "}
                      {job.tokensSoFar.thinking.toLocaleString()}）
                    </small>
                    <button type="button" className="btn sm danger" onClick={() => void cancelJob(job)}>
                      <Square size={11} />
                      取消测智
                    </button>
                  </div>
                  <div style={{ height: 5, borderRadius: 3, background: "var(--line-2)", overflow: "hidden" }}>
                    <div
                      style={{
                        width: `${Math.max(6, pct)}%`,
                        height: "100%",
                        background: "var(--sel)",
                        transition: "width 0.3s ease",
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {statusText && (
          <div className="banner info" role="status" style={{ margin: 0 }}>
            <Activity size={15} />
            <span>{statusText}</span>
          </div>
        )}
        {errorText && (
          <div className="banner" role="alert" style={{ margin: 0 }}>
            <AlertTriangle size={15} />
            <span>{errorText}</span>
          </div>
        )}
      </section>

      {/* Historical & Side-by-Side Standalone Results */}
      <section className="desk-pane" style={{ display: "grid", gap: 10 }}>
        <div className="desk-tools">
          <h2 style={{ margin: 0, fontSize: 15 }}>独立留存测智记录（{records.length}）</h2>
          <div className="spacer" />
          <button type="button" className="btn sm ghost" onClick={() => void loadAllHistory()} disabled={running}>
            <RefreshCw size={13} />
            刷新记录
          </button>
        </div>

        {!records.length ? (
          <div className="desk-empty">尚未发起过 Agent 测智。勾选上方设备与可测 Coding Agent 后点击「开始实测」即可建立真实防降智基线。</div>
        ) : (
          <div style={{ display: "grid", gap: 10 }}>
            {records.slice(0, 24).map((rec) => {
              const meta = agentMeta(rec.adapterType);
              const pres = evaluateRecordUiPresentation(rec);
              const healthy = pres.verdict === "healthy";
              const fp = rec.fingerprint;
              const detail = expandedDetails[rec.probeId];
              const cl = rec.cleanup;
              const fpBadge = fp
                ? fp.cheatingSuspected
                  ? "指纹：疑似 PRNG / 规则序列"
                  : fp.referenceSource === "offline_unloaded"
                    ? "指纹：仅记录分布基线（未加载参考库）"
                    : fp.topMatch.probability != null
                      ? `指纹：${fp.topMatch.displayName || fp.topMatch.family} · 后验 ${(fp.topMatch.probability * 100).toFixed(1)}%`
                      : fp.topMatch.rankingScore != null
                        ? `指纹：${fp.topMatch.displayName || fp.topMatch.family} · 排位分 ${fp.topMatch.rankingScore.toFixed(2)}`
                        : `指纹：${fp.topMatch.family} · ${(fp.topMatch.similarity * 100).toFixed(1)}%`
                : null;
              return (
                <article
                  key={rec.probeId}
                  style={{
                    border:
                      pres.verdict === "mismatch"
                        ? "1px solid rgba(248, 113, 113, 0.48)"
                        : pres.verdict === "degraded"
                          ? "1px solid rgba(251, 191, 36, 0.44)"
                          : "1px solid var(--line-2)",
                    borderRadius: 11,
                    padding: "12px 14px",
                    background: "var(--bg-1)",
                    display: "grid",
                    gap: 8,
                  }}
                >
                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                    <AgentIcon type={rec.adapterType} size={22} />
                    <strong>
                      {meta.name} @ {rec.nodeName}
                    </strong>
                    {rec.requestedModel && (
                      <code style={{ fontSize: 11.5 }} title="请求测试的目标模型">
                        目标: {rec.requestedModel}
                      </code>
                    )}
                    {rec.reportedModel && rec.reportedModel !== rec.requestedModel && (
                      <code style={{ fontSize: 11.5 }}>{rec.reportedModel}</code>
                    )}
                    {rec.effort && <span className="pill sm muted">思考：{rec.effort}</span>}
                    <span className={`pill sm ${pres.badgeTone}`}>
                      {healthy ? <CheckCircle2 size={12} /> : <AlertTriangle size={12} />}
                      {pres.badgeLabel}
                    </span>
                    {rec.capability && (
                      <span className={`pill sm ${rec.capability.passed === rec.capability.total ? "ok" : "warn"}`}>
                        能力微基准 {rec.capability.passed}/{rec.capability.total} ({rec.capability.scorePct}%)
                      </span>
                    )}
                    {fpBadge && <span className={`pill sm ${pres.verdict === "mismatch" ? "err" : "run"}`}>{fpBadge}</span>}
                    {cl && (
                      <span className={`pill sm ${cl.failedCount > 0 ? "warn" : cl.cleanedCount > 0 ? "ok" : "muted"}`}>
                        {cl.failedCount > 0
                          ? `会话清理失败 (${cl.failedCount})`
                          : cl.cleanedCount > 0
                            ? `临时会话已删除 (${cl.cleanedCount})`
                            : "无痕模式无残留"}
                      </span>
                    )}
                    {cl && cl.failedCount > 0 && (
                      <button
                        type="button"
                        className="btn sm"
                        disabled={retryingCleanupId === rec.probeId}
                        onClick={() => void handleRetryCleanup(rec)}
                      >
                        <RefreshCw size={12} className={retryingCleanupId === rec.probeId ? "spin" : undefined} />
                        重试清理
                      </button>
                    )}
                    <small style={{ marginLeft: "auto", color: "var(--text-2)" }}>{relTime(rec.createdAt)}</small>
                  </div>

                  <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 18px", fontSize: 12, color: "var(--text-2)" }}>
                    <span>首字延迟 <b>{rec.telemetry.avgFirstTokenMs} ms</b></span>
                    <span>总耗时 <b>{(rec.telemetry.totalElapsedMs / 1000).toFixed(1)} s</b></span>
                    <span>
                      总用量{" "}
                      <b>{(rec.telemetry.totalInputTokens + rec.telemetry.totalOutputTokens).toLocaleString()} tok</b>
                      （输入 {rec.telemetry.totalInputTokens.toLocaleString()} / 输出 {rec.telemetry.totalOutputTokens.toLocaleString()}）
                      {(() => {
                        const cost = probeCostInfo(rec);
                        return (
                          <em
                            style={{ marginLeft: 4, fontStyle: "normal", color: "var(--text-3)" }}
                            title={cost ? `按 ${cost.model} 参考单价估算，测智未拆分缓存命中，实际费用通常更低` : "用量分析的参考价表中没有这个型号"}
                          >
                            · {cost ? `参考上限约 $${cost.usd.toFixed(3)}` : "暂无参考单价"}
                          </em>
                        );
                      })()}
                    </span>
                    <span>
                      思考占比{" "}
                      <b>
                        {rec.telemetry.totalThinkingTokens > 0 && rec.telemetry.totalOutputTokens > 0
                          ? `${(rec.telemetry.thinkingRatio * 100).toFixed(1)}% (${rec.telemetry.totalThinkingTokens.toLocaleString()}/${rec.telemetry.totalOutputTokens.toLocaleString()} tok)`
                          : "客户端未单独拆分思考 Token"}
                      </b>
                      {rec.baselineComparison.thinkingDeltaPct !== undefined && (
                        <em
                          style={{
                            marginLeft: 4,
                            fontStyle: "normal",
                            color: rec.baselineComparison.thinkingDeltaPct <= -45 ? "var(--warn)" : "var(--text-3)",
                          }}
                        >
                          ({rec.baselineComparison.thinkingDeltaPct >= 0 ? "+" : ""}
                          {rec.baselineComparison.thinkingDeltaPct}% vs 基线)
                        </em>
                      )}
                    </span>
                    {fp && (
                      <span>
                        1..355 有效采样 <b>{fp.sampleCount}</b> 数（{fp.rounds} 轮）· 尾数 3/7 占 {(fp.end37Ratio * 100).toFixed(1)}% · 尾数 0/5 占 {(fp.end05Ratio * 100).toFixed(1)}%
                      </span>
                    )}
                  </div>

                  <div
                    style={{
                      fontSize: 12.2,
                      color: pres.verdict === "mismatch" ? "var(--err)" : pres.verdict === "degraded" ? "var(--warn)" : "var(--text-1)",
                      fontWeight: pres.verdict !== "healthy" ? 650 : 400,
                    }}
                  >
                    {pres.summaryText}
                  </div>

                  {fp && fp.rankings.length > 1 && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, fontSize: 11.5, color: "var(--text-2)" }}>
                      <span>Top 候选：</span>
                      {fp.rankings.slice(0, 5).map((rk, i) => (
                        <span key={rk.id} className="pill sm muted">
                          #{i + 1} {rk.displayName || rk.id}
                          {rk.probability != null
                            ? ` (${(rk.probability * 100).toFixed(1)}%)`
                            : rk.rankingScore != null
                              ? ` (${rk.rankingScore.toFixed(2)})`
                              : ""}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Record Actions Bar: Expand Raw Excerpts & Sequences / Export JSON / Export MD / Delete */}
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", paddingTop: 2 }}>
                    <button
                      type="button"
                      className="btn sm ghost"
                      disabled={loadingDetailId === rec.probeId}
                      onClick={() => void toggleExpandDetail(rec)}
                    >
                      {detail ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                      {loadingDetailId === rec.probeId ? "加载明细中…" : detail ? "收起完整明细" : "查看原始回答与数字序列"}
                    </button>
                    <button type="button" className="btn sm ghost" onClick={() => void handleExport(rec, "json")}>
                      <Download size={12} />
                      导出 JSON
                    </button>
                    <button type="button" className="btn sm ghost" onClick={() => void handleExport(rec, "md")}>
                      <FileText size={12} />
                      导出 Markdown
                    </button>
                    <div className="spacer" />
                    <button
                      type="button"
                      className="btn sm ghost"
                      style={{ color: "var(--err)" }}
                      onClick={() => setDeleteTarget(rec)}
                    >
                      <Trash2 size={12} />
                      删除记录
                    </button>
                  </div>

                  {detail && (
                    <div
                      style={{
                        borderTop: "1px solid var(--line-2)",
                        paddingTop: 10,
                        display: "grid",
                        gap: 10,
                        fontSize: 12,
                      }}
                    >
                      {detail.capability && (
                        <div style={{ display: "grid", gap: 6 }}>
                          <strong style={{ color: "var(--text-1)" }}>一、能力探针逐题断言与原始回答摘录（密钥自动脱敏）</strong>
                          {detail.capability.cases.map((c) => (
                            <div
                              key={c.id}
                              style={{
                                background: "var(--bg-2)",
                                border: "1px solid var(--line-2)",
                                borderRadius: 8,
                                padding: "8px 10px",
                                display: "grid",
                                gap: 4,
                              }}
                            >
                              <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
                                <span className={`pill sm ${c.passed ? "ok" : "err"}`}>{c.passed ? "PASS" : "FAIL"}</span>
                                <b>{c.title}</b>
                                <span style={{ color: "var(--text-2)" }}>{c.detail}</span>
                                <small style={{ marginLeft: "auto", color: "var(--text-3)" }}>
                                  TTFT {c.firstTokenMs}ms · {(c.totalMs / 1000).toFixed(1)}s
                                </small>
                              </div>
                              {c.rawExcerpt && (
                                <pre
                                  style={{
                                    margin: 0,
                                    padding: "6px 8px",
                                    borderRadius: 6,
                                    background: "var(--bg-0)",
                                    fontSize: 11.2,
                                    whiteSpace: "pre-wrap",
                                    wordBreak: "break-all",
                                    maxHeight: 130,
                                    overflowY: "auto",
                                  }}
                                >
                                  {c.rawExcerpt}
                                </pre>
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      {detail.fingerprint?.roundSamples && detail.fingerprint.roundSamples.length > 0 && (
                        <div style={{ display: "grid", gap: 6 }}>
                          <strong style={{ color: "var(--text-1)" }}>
                            二、Dubias 各轮采样数字序列
                            {detail.fingerprint.referenceSha256 && (
                              <small style={{ marginLeft: 8, fontWeight: 400, color: "var(--text-3)" }}>
                                参考库 SHA-256: {detail.fingerprint.referenceSha256.slice(0, 16)}…
                              </small>
                            )}
                          </strong>
                          {detail.fingerprint.roundSamples.map((rs) => (
                            <div
                              key={rs.round}
                              style={{
                                background: "var(--bg-2)",
                                border: "1px solid var(--line-2)",
                                borderRadius: 8,
                                padding: "7px 10px",
                                display: "grid",
                                gap: 4,
                              }}
                            >
                              <div style={{ display: "flex", justifyContent: "space-between", color: "var(--text-2)" }}>
                                <span>
                                  <b>第 {rs.round} 轮</b> · 语言 <code>{rs.language || "auto"}</code>
                                </span>
                                <span>
                                  采样 <b>{rs.parsedCount}</b> / {rs.expectedCount} 个整数
                                </span>
                              </div>
                              <div
                                style={{
                                  fontFamily: "var(--font-mono)",
                                  fontSize: 11,
                                  color: "var(--text-2)",
                                  maxHeight: 84,
                                  overflowY: "auto",
                                  lineHeight: 1.45,
                                }}
                              >
                                {rs.numbers.join(", ")}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {detail.cleanup && detail.cleanup.items.length > 0 && (
                        <div style={{ display: "grid", gap: 4 }}>
                          <strong style={{ color: "var(--text-1)" }}>
                            三、临时测智会话清理核验（核验于 {relTime(detail.cleanup.lastCheckedAt)}）
                          </strong>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                            {detail.cleanup.items.map((it) => (
                              <span
                                key={it.conversationId}
                                className={`pill sm ${it.status === "failed" ? "warn" : it.status === "cleaned" ? "ok" : "muted"}`}
                                title={it.error || it.verifiedAt}
                              >
                                <code>{it.conversationId.slice(0, 18)}</code> ·{" "}
                                {it.status === "cleaned" ? "已删除" : it.status === "not_needed" ? "无需删除" : "清理失败"}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Pre-Run Honest Token Quota Confirmation Dialog (S5.2) */}
      {confirmRunOpen && (
        <Dialog
          title="确认启动真实 Agent 测智"
          onClose={() => setConfirmRunOpen(false)}
          actions={
            <>
              <button type="button" className="btn sm" onClick={() => setConfirmRunOpen(false)}>
                取消
              </button>
              <button type="button" className="btn sm primary" onClick={() => void launchConfirmedProbes()}>
                确认消耗额度并开始 ({pickedList.length})
              </button>
            </>
          }
        >
          <div style={{ display: "grid", gap: 10, fontSize: 13, lineHeight: 1.6 }}>
            <div>
              即将对以下 <b>{pickedList.length}</b> 个真实 Coding Agent 实例在后台发起无副作用探针：
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
                {pickedList.map((t) => (
                  <span key={t.key} className="pill sm run">
                    {agentMeta(t.adapterType).name} @ {t.nodeName}
                  </span>
                ))}
              </div>
            </div>
            <div
              style={{
                background: "var(--bg-2)",
                border: "1px solid var(--line-2)",
                borderRadius: 9,
                padding: "9px 12px",
                display: "grid",
                gap: 4,
                fontSize: 12.3,
              }}
            >
              <div>
                • <b>单实例预计额度</b>：{est.perTarget}（主要来自各 Agent CLI 每次调用自带的系统提示词）
              </div>
              <div>
                • <b>本次合计预计</b>：{est.totalRange} · 预计耗时 {est.estMinutes}
              </div>
              <div>
                • <b>无残留承诺</b>：完整结果与采样序列先写入 Kivo 独立记录（<code>~/.kivo/probes/</code>），确认保存成功后自动清理临时测智会话，绝不触碰你的日常工作会话。
              </div>
            </div>
          </div>
        </Dialog>
      )}

      {/* Delete Standalone Record Confirmation Dialog (S4.2) */}
      {deleteTarget && (
        <Dialog
          title="删除独立测智记录"
          onClose={() => setDeleteTarget(null)}
          actions={
            <>
              <button type="button" className="btn sm" onClick={() => setDeleteTarget(null)}>
                保留记录
              </button>
              <button type="button" className="btn sm danger" onClick={() => void confirmDeleteRecord()}>
                确认删除
              </button>
            </>
          }
        >
          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6 }}>
            确认从设备 <b>{deleteTarget.nodeName}</b> 删除测智记录{" "}
            <code>{deleteTarget.probeId}</code>（{agentMeta(deleteTarget.adapterType).name}）及其独立明细文件吗？删除后无法恢复。
          </p>
        </Dialog>
      )}
    </div>
  );
}
