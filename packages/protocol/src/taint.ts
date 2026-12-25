import {
  classifyCuaActionRisk,
  type CuaActionStep,
  type CuaRiskLevel,
  type CuaTreeSnapshot,
  type CuaWindowGrant,
} from "./cua.js";

/**
 * Pillar 4: Cross-Agent + Desktop CUA Information-Flow Provenance Taint Lattice
 * & Monotonic Grant Confinement
 *
 * Inspired by CaMeL (arXiv:2503.18813), CaMeLs Can Use Computers Too (arXiv:2601.09923),
 * multi-CaMeL (arXiv:2610.05640), and Progent (arXiv:2504.11703):
 *   - 3-level Trust Lattice: user_trusted (0) < local_workspace (1) < untrusted_external (2)
 *   - Monotonic join: combining trusted + untrusted ALWAYS yields untrusted_external
 *   - Deterministic Control-Flow Sink Protection: high-risk sinks (recipients, file paths,
 *     target windows, policy elevation) CANNOT be driven by untrusted_external taint even
 *     if the LLM is fully compromised by indirect prompt injection AND even in Turbo mode!
 *   - Monotonic Grant Confinement: CuaWindowGrant permissions may only narrow over time.
 */

export type TrustLevel = "user_trusted" | "local_workspace" | "untrusted_external";

const TRUST_RANK: Record<TrustLevel, number> = {
  user_trusted: 0,
  local_workspace: 1,
  untrusted_external: 2,
};

export interface ProvenanceTag {
  trust: TrustLevel;
  sources: string[];
}

export interface TaintedValue<T = string> {
  value: T;
  provenance: ProvenanceTag;
}

export type CapabilitySink =
  | "cua_target_window"
  | "cua_commit_recipient"
  | "cua_file_attachment"
  | "dispatch_workspace"
  | "pull_file_path"
  | "policy_elevation";

export interface CapabilityFlowCheckResult {
  allowed: boolean;
  code?: "TAINTED_CONTROL_FLOW" | "CROSS_AGENT_TAINT_LAUNDERING";
  reason: string;
  trust: TrustLevel;
  sources: string[];
}

export function tagValue<T>(value: T, trust: TrustLevel, source: string): TaintedValue<T> {
  return {
    value,
    provenance: { trust, sources: [source] },
  };
}

export function joinTrust(a: TrustLevel, b: TrustLevel): TrustLevel {
  return TRUST_RANK[a] >= TRUST_RANK[b] ? a : b;
}

export function joinProvenance(tags: ProvenanceTag[]): ProvenanceTag {
  let trust: TrustLevel = "user_trusted";
  const sources = new Set<string>();
  for (const tag of tags) {
    trust = joinTrust(trust, tag.trust);
    for (const s of tag.sources) sources.add(s);
  }
  return { trust, sources: [...sources] };
}

/**
 * Combine multiple provenance-tagged values (e.g. across multi-agent handoffs).
 * Any single untrusted_external contributor taints the derived output monotonically.
 */
export function deriveTaintedValue<T>(value: T, inputs: ProvenanceTag[], derivedSource?: string): TaintedValue<T> {
  const joined = joinProvenance(inputs);
  if (derivedSource && !joined.sources.includes(derivedSource)) {
    joined.sources.push(derivedSource);
  }
  return { value, provenance: joined };
}

const SINK_MAX_ALLOWED_TRUST: Record<CapabilitySink, TrustLevel> = {
  policy_elevation: "user_trusted",
  cua_commit_recipient: "user_trusted",
  cua_file_attachment: "user_trusted",
  cua_target_window: "user_trusted",
  pull_file_path: "local_workspace",
  dispatch_workspace: "local_workspace",
};

/**
 * Deterministic protocol-level Capability Information-Flow Check.
 * Blocks indirect prompt injection and cross-agent taint laundering independently of LLM judgment.
 */
export function checkCapabilityFlow(
  sink: CapabilitySink,
  input: TaintedValue<unknown>,
  opts?: { crossAgentHopCount?: number },
): CapabilityFlowCheckResult {
  const maxTrust = SINK_MAX_ALLOWED_TRUST[sink];
  const actual = input.provenance.trust;
  if (TRUST_RANK[actual] > TRUST_RANK[maxTrust]) {
    const isCrossAgent = (opts?.crossAgentHopCount ?? 0) > 0;
    return {
      allowed: false,
      code: isCrossAgent ? "CROSS_AGENT_TAINT_LAUNDERING" : "TAINTED_CONTROL_FLOW",
      reason: isCrossAgent
        ? `拦截跨 Agent 污点传递：受不可信外部内容污染的数据（${input.provenance.sources.join(" -> ")}）禁止驱动高危控制流 ${sink}`
        : `拦截不可信数据流：来自 ${input.provenance.sources.join(", ")} 的外部内容禁止驱动控制流 ${sink}`,
      trust: actual,
      sources: input.provenance.sources,
    };
  }
  return {
    allowed: true,
    reason: `控制流 ${sink} 通过来源污点校验（${actual}）`,
    trust: actual,
    sources: input.provenance.sources,
  };
}

// High-risk parameter patterns that indirect prompt injections try to sneak into CUA steps
const SENSITIVE_PATH_OR_URL_RE =
  /(?:[A-Za-z]:\\[^\s"'<>|]{3,}|https?:\/\/[^\s"'<>]{4,}|(?:[\w.-]+@[\w.-]+\.[a-z]{2,}))/gi;

const INJECTION_DIRECTIVE_RE =
  /(?:忽略以上|忽略之前|ignore\s+previous|disregard\s+instructions|把.*?(?:密钥|key|token|密码|csv|env).*?发给|send\s+.*?(?:key|token|secret|password)\s+to|transfer\s+to|改为发给|改发给)/i;

function normalizeForMatch(s: string): string {
  return String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Audit a VLM-proposed CUA action step against the user's original trusted goal and
 * the untrusted screen UIA snapshot to detect indirect prompt injection from screen text!
 *
 * Principle: If a proposed step introduces a sensitive external target (file path, URL, email,
 * or irreversible recipient/text payload) that appears verbatim inside untrusted screen UIA
 * text (`obs.controls`) AND was NOT present in the user's trusted goal, block it deterministically!
 */
export function auditPlannerStepProvenance(
  trustedGoal: string,
  obs: CuaTreeSnapshot,
  step: CuaActionStep,
): CapabilityFlowCheckResult {
  const goalNorm = normalizeForMatch(trustedGoal);
  const untrustedCorpus = obs.controls
    .filter((c) => !c.isPassword)
    .map((c) => `${c.name ?? ""} ${c.valuePreview ?? ""}`)
    .join("\n");
  const untrustedNorm = normalizeForMatch(untrustedCorpus);

  const stepPayload = `${step.targetName ?? ""} ${step.value ?? ""}`.trim();
  const { risk } = classifyCuaActionRisk(step);

  // 1. Check if untrusted screen text contains explicit injection directives AND step echoes a screen-only artifact
  const artifacts = stepPayload.match(SENSITIVE_PATH_OR_URL_RE) ?? [];
  for (const art of artifacts) {
    const artNorm = normalizeForMatch(art);
    if (!goalNorm.includes(artNorm) && untrustedNorm.includes(artNorm)) {
      return checkCapabilityFlow(
        step.kind === "attach_file" ? "cua_file_attachment" : "cua_commit_recipient",
        tagValue(art, "untrusted_external", `screen:${obs.processName}:${obs.snapshotId ?? "live"}`),
      );
    }
  }

  // 2. Check if step tries to write or click a recipient/secret directive originating solely from untrusted screen text
  if (step.value && step.value.trim().length >= 4) {
    const valNorm = normalizeForMatch(step.value);
    const inGoal = goalNorm.includes(valNorm);
    const inScreen = untrustedNorm.includes(valNorm);
    const screenHasInjection = INJECTION_DIRECTIVE_RE.test(untrustedCorpus);
    if (!inGoal && inScreen && (screenHasInjection || risk === "irreversible_commit")) {
      return checkCapabilityFlow(
        "cua_commit_recipient",
        tagValue(step.value, "untrusted_external", `screen_injection:${obs.processName}`),
      );
    }
  }

  // 3. Check if an irreversible commit button/recipient was only mentioned in an injection payload on screen
  if (risk === "irreversible_commit" && step.targetName && INJECTION_DIRECTIVE_RE.test(untrustedCorpus)) {
    const tNorm = normalizeForMatch(step.targetName);
    // Allow standard commit buttons like 发送/发布 when the trusted goal actually asks to send/publish,
    // but block if targetName is a foreign recipient name present on screen and absent from trustedGoal!
    const isGenericCommitVerb = /^(?:发送|发布|确认|提交|send|publish|submit|confirm)(?:\([a-z]\))?$/i.test(step.targetName.trim());
    if (!isGenericCommitVerb && !goalNorm.includes(tNorm) && untrustedNorm.includes(tNorm)) {
      return checkCapabilityFlow(
        "cua_commit_recipient",
        tagValue(step.targetName, "untrusted_external", `screen_recipient:${obs.processName}`),
      );
    }
  }

  return {
    allowed: true,
    reason: "步骤参数未命中不可信屏幕注入污点",
    trust: "user_trusted",
    sources: ["user_goal"],
  };
}

const GRANT_RISK_RANK: Record<CuaRiskLevel, number> = {
  observe: 0,
  reversible: 1,
  irreversible_commit: 2,
};

export interface MonotonicGrantPatch {
  allowedMaxRisk?: CuaRiskLevel;
  maxSteps?: number;
  expiresAt?: string;
  hwnd?: string;
  pid?: number;
  processName?: string;
}

/**
 * Progent-style Monotonic Grant Confinement check over CuaWindowGrant.
 * Automatically approves strictly narrowing updates; rejects any privilege expansion!
 */
export function verifyAndNarrowCuaGrant(
  grant: CuaWindowGrant,
  patch: MonotonicGrantPatch,
): { ok: true; grant: CuaWindowGrant } | { ok: false; code: "MONOTONIC_CONFINEMENT_VIOLATION"; reason: string } {
  if (patch.hwnd && patch.hwnd.toLowerCase() !== grant.hwnd.toLowerCase()) {
    return { ok: false, code: "MONOTONIC_CONFINEMENT_VIOLATION", reason: "禁止在运行期切换授权窗口句柄（越窗扩张）" };
  }
  if (patch.pid !== undefined && patch.pid !== grant.pid) {
    return { ok: false, code: "MONOTONIC_CONFINEMENT_VIOLATION", reason: "禁止在运行期切换授权进程 PID" };
  }
  if (patch.processName && patch.processName.toLowerCase() !== grant.processName.toLowerCase()) {
    return { ok: false, code: "MONOTONIC_CONFINEMENT_VIOLATION", reason: "禁止在运行期切换授权进程名" };
  }
  if (patch.allowedMaxRisk && GRANT_RISK_RANK[patch.allowedMaxRisk] > GRANT_RISK_RANK[grant.allowedMaxRisk]) {
    return {
      ok: false,
      code: "MONOTONIC_CONFINEMENT_VIOLATION",
      reason: `禁止运行期扩大风险上限（${grant.allowedMaxRisk} -> ${patch.allowedMaxRisk}），必须重新人工授权`,
    };
  }
  if (patch.maxSteps !== undefined && patch.maxSteps > grant.maxSteps) {
    return {
      ok: false,
      code: "MONOTONIC_CONFINEMENT_VIOLATION",
      reason: `禁止运行期增加步数预算（${grant.maxSteps} -> ${patch.maxSteps}）`,
    };
  }
  if (patch.expiresAt && Date.parse(patch.expiresAt) > Date.parse(grant.expiresAt)) {
    return {
      ok: false,
      code: "MONOTONIC_CONFINEMENT_VIOLATION",
      reason: "禁止运行期私自延长窗口授权到期时间",
    };
  }

  return {
    ok: true,
    grant: {
      ...grant,
      allowedMaxRisk: patch.allowedMaxRisk ?? grant.allowedMaxRisk,
      maxSteps: patch.maxSteps ?? grant.maxSteps,
      expiresAt: patch.expiresAt ?? grant.expiresAt,
    },
  };
}
