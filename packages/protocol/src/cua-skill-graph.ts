import {
  classifyCuaActionRisk,
  type CuaActionKind,
  type CuaActionStep,
  type CuaControlNode,
  type CuaTreeSnapshot,
} from "./cua.js";

/**
 * Pillar 1: Verifiable Hybrid Dual-Anchor Skill Graph Compiler & Speculative Replay
 *
 * Distills verified System-2 (VLM) GUI trajectories into parameterized, dual-anchored
 * System-1 state graphs:
 *   - Structural Anchor (L1): UIA controlType + automationId + name + depth
 *   - Visual Anchor (L2): normalized (rx, ry) + 64-bit perceptual dHash patch fingerprint
 *
 * Security Invariant (Commit Barrier):
 *   Any edge classified as `irreversible_commit` is permanently marked `commitBarrier: true`
 *   in the compiled graph and can NEVER be collapsed into speculative batch execution.
 */

export interface CuaDualAnchor {
  structural?: {
    controlType: string;
    automationId?: string;
    name?: string;
    depth?: number;
  };
  visual?: {
    rx: number;
    ry: number;
    patchHash64?: string;
    /** 252-byte base64 ZNCC luminance + 6x6 RGB color patch descriptor */
    patchDescriptor?: string;
    maxHamming?: number;
    minScore?: number;
    minMargin?: number;
  };
  tierHint: "l1_background" | "l2_foreground";
}

export interface CompiledSkillPostCondition {
  kind: "readback_exact" | "visual_delta" | "window_alive";
  minDeltaRatio?: number;
}

export interface CompiledSkillNode {
  nodeId: string;
  kind: CuaActionKind;
  label: string;
  anchor: CuaDualAnchor;
  /** Optional parameter placeholder name, e.g. "draft", "title", "recipient" */
  paramSlot?: string;
  staticValue?: string;
  clearFirst?: boolean;
  postCondition: CompiledSkillPostCondition;
  /** Type-level safety barrier: irreversible external commits are NEVER speculatively folded */
  commitBarrier: boolean;
}

export interface CompiledCuaSkill {
  skillId: string;
  processName: string;
  titleTokens: string[];
  goalTokens: string[];
  paramNames: string[];
  nodes: CompiledSkillNode[];
  stats: {
    hits: number;
    selfHeals: number;
    savedVlmCalls: number;
    totalReplayMs: number;
  };
  version: number;
  createdAt: number;
  updatedAt: number;
}

export interface SkillMatchResult {
  skill: CompiledCuaSkill;
  score: number;
  boundParams: Record<string, string>;
}

export interface VisualAnchorRelocator {
  (args: {
    runId?: string;
    hwnd: string;
    pid: number;
    rx: number;
    ry: number;
    patchHash64?: string;
    patchDescriptor?: string;
    maxHamming?: number;
    minScore?: number;
    minMargin?: number;
  }): Promise<{
    found: boolean;
    ambiguous?: boolean;
    score?: number;
    margin?: number;
    rx: number;
    ry: number;
    hamming: number;
  }>;
}

export interface SkillReplayResolution {
  ok: boolean;
  steps: CuaActionStep[];
  stoppedAtCommitBarrier: boolean;
  commitBarrierNode?: CompiledSkillNode;
  failedNodeIndex?: number;
  failReason?: string;
  usedVisualRelocation: boolean;
}

function tokenizeIntent(raw: string): string[] {
  const norm = String(raw ?? "").toLowerCase().trim();
  if (!norm) return [];
  const words = norm.match(/[a-z0-9_.-]{2,}|[\u4e00-\u9fff]{2,}/g) ?? [];
  const out = new Set<string>();
  for (const w of words) {
    out.add(w);
    // Add Chinese bigrams for flexible substring matching (e.g. "文件传输助手" -> "文件","传输","助手")
    if (/^[\u4e00-\u9fff]{3,}$/.test(w)) {
      for (let i = 0; i <= w.length - 2; i++) out.add(w.slice(i, i + 2));
    }
  }
  return [...out].slice(0, 48);
}

function jaccardOverlap(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setB = new Set(b);
  let hits = 0;
  for (const t of a) if (setB.has(t)) hits++;
  return hits / Math.max(1, new Set([...a, ...b]).size);
}

/**
 * Compile a verified execution trajectory into a reusable parameterized skill graph.
 */
export function compileTrajectoryToSkill(input: {
  processName: string;
  windowTitle: string;
  goal: string;
  steps: CuaActionStep[];
  observations: CuaTreeSnapshot[];
  /** Known parameter values to abstract out into named slots, e.g. { draft: "周报内容" } */
  params?: Record<string, string>;
  /** Optional 64-bit visual patch hashes keyed by stepId */
  visualHashes?: Record<string, string>;
  /** Optional 252-byte base64 ZNCC+RGB visual patch descriptors keyed by stepId */
  visualDescriptors?: Record<string, string>;
  nowMs?: number;
}): CompiledCuaSkill {
  const now = input.nowMs ?? Date.now();
  const paramEntries = Object.entries(input.params ?? {}).filter(([, v]) => v && v.trim().length >= 2);
  const paramNames = new Set<string>();
  const nodes: CompiledSkillNode[] = [];

  for (let i = 0; i < input.steps.length; i++) {
    const step = input.steps[i];
    const obs = input.observations[Math.min(i, Math.max(0, input.observations.length - 1))];
    const matchedCtrl = obs?.controls.find(
      (c) =>
        (step.targetRefId && c.refId === step.targetRefId) ||
        (step.targetAutomationId && c.automationId === step.targetAutomationId) ||
        (step.targetName && c.name === step.targetName),
    );
    const { risk } = classifyCuaActionRisk(step);
    const commitBarrier = risk === "irreversible_commit";

    let paramSlot: string | undefined;
    let staticValue = step.value;
    if (step.value) {
      for (const [k, v] of paramEntries) {
        if (step.value === v) {
          paramSlot = k;
          staticValue = undefined;
          paramNames.add(k);
          break;
        }
      }
    }

    const rx = step.rx ?? matchedCtrl?.relativeCenter?.rx;
    const ry = step.ry ?? matchedCtrl?.relativeCenter?.ry;
    const hash64 = input.visualHashes?.[step.stepId];
    const descB64 = input.visualDescriptors?.[step.stepId];
    const hasStructural = Boolean(
      matchedCtrl && (matchedCtrl.automationId || matchedCtrl.name) && matchedCtrl.controlType,
    );
    const tierHint: "l1_background" | "l2_foreground" =
      step.kind === "click_and_type" || step.inputTier === "l2_foreground" || !hasStructural
        ? "l2_foreground"
        : "l1_background";

    const postCondition: CompiledSkillPostCondition =
      step.kind === "set_value" && hasStructural
        ? { kind: "readback_exact" }
        : step.kind === "click_point" || step.kind === "click_and_type" || step.kind === "invoke"
          ? { kind: "visual_delta", minDeltaRatio: 0.004 }
          : { kind: "window_alive" };

    nodes.push({
      nodeId: `n-${i + 1}`,
      kind: step.kind,
      label: step.label,
      anchor: {
        ...(hasStructural && matchedCtrl
          ? {
              structural: {
                controlType: matchedCtrl.controlType,
                ...(matchedCtrl.automationId ? { automationId: matchedCtrl.automationId } : {}),
                ...(matchedCtrl.name && !matchedCtrl.isPassword ? { name: matchedCtrl.name } : {}),
                depth: matchedCtrl.depth,
              },
            }
          : {}),
        ...(typeof rx === "number" && typeof ry === "number"
          ? {
              visual: {
                rx,
                ry,
                ...(hash64 ? { patchHash64: hash64, maxHamming: 12 } : {}),
                ...(descB64 ? { patchDescriptor: descB64, minScore: 0.84, minMargin: 0.04 } : {}),
              },
            }
          : {}),
        tierHint,
      },
      ...(paramSlot ? { paramSlot } : {}),
      ...(staticValue !== undefined ? { staticValue } : {}),
      ...(step.clearFirst ? { clearFirst: true } : {}),
      postCondition,
      commitBarrier,
    });
  }

  const shortId =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : Math.random().toString(16).slice(2, 10).padEnd(8, "0");
  return {
    skillId: `skill-${shortId}`,
    processName: input.processName.toLowerCase(),
    titleTokens: tokenizeIntent(input.windowTitle),
    goalTokens: tokenizeIntent(input.goal),
    paramNames: [...paramNames],
    nodes,
    stats: { hits: 0, selfHeals: 0, savedVlmCalls: 0, totalReplayMs: 0 },
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Match a live user goal & target window against the compiled skill library.
 */
export function matchCompiledSkill(
  skills: CompiledCuaSkill[],
  query: {
    processName: string;
    windowTitle: string;
    goal: string;
    params?: Record<string, string>;
    minScore?: number;
  },
): SkillMatchResult | null {
  const proc = query.processName.toLowerCase();
  const titleToks = tokenizeIntent(query.windowTitle);
  const goalToks = tokenizeIntent(query.goal);
  const minScore = query.minScore ?? 0.55;

  let best: SkillMatchResult | null = null;
  for (const skill of skills) {
    if (skill.processName !== proc) continue;
    const goalScore = jaccardOverlap(skill.goalTokens, goalToks);
    const titleScore = skill.titleTokens.length ? jaccardOverlap(skill.titleTokens, titleToks) : 0.5;
    const score = goalScore * 0.78 + titleScore * 0.22;
    if (score < minScore) continue;
    const boundParams: Record<string, string> = {};
    let missingParam = false;
    for (const p of skill.paramNames) {
      const val = query.params?.[p];
      if (!val) {
        missingParam = true;
        break;
      }
      boundParams[p] = val;
    }
    if (missingParam) continue;
    if (!best || score > best.score) {
      best = { skill, score: Number(score.toFixed(4)), boundParams };
    }
  }
  return best;
}

function matchControlByStructuralAnchor(
  controls: CuaControlNode[],
  anchor: NonNullable<CuaDualAnchor["structural"]>,
): CuaControlNode | null {
  const candidates = controls.filter((c) => {
    if (c.isPassword || !c.enabled) return false;
    if (c.controlType.toLowerCase() !== anchor.controlType.toLowerCase()) {
      if (!(anchor.controlType === "Edit" && c.controlType === "Document")) return false;
    }
    if (anchor.automationId && c.automationId !== anchor.automationId) return false;
    if (anchor.name && c.name !== anchor.name) return false;
    return true;
  });
  return candidates.length === 1 ? candidates[0] : null;
}

/**
 * Resolve the leading reversible prefix of a compiled skill against the live window snapshot.
 * Automatically stops BEFORE any `commitBarrier` node so irreversible external actions
 * ALWAYS hit the standalone human-approval gate on a fresh post-edit frame!
 */
export async function resolveSkillBatchSteps(
  skill: CompiledCuaSkill,
  obs: CuaTreeSnapshot,
  boundParams: Record<string, string>,
  opts?: {
    startIndex?: number;
    maxBatchSize?: number;
    relocator?: VisualAnchorRelocator;
  },
): Promise<SkillReplayResolution> {
  const start = opts?.startIndex ?? 0;
  const maxBatch = Math.max(1, Math.min(4, opts?.maxBatchSize ?? 4));
  const steps: CuaActionStep[] = [];
  let usedVisualRelocation = false;

  for (let i = start; i < skill.nodes.length && steps.length < maxBatch; i++) {
    const node = skill.nodes[i];
    if (node.commitBarrier) {
      return {
        ok: true,
        steps,
        stoppedAtCommitBarrier: true,
        commitBarrierNode: node,
        usedVisualRelocation,
      };
    }

    const value = node.paramSlot ? boundParams[node.paramSlot] : node.staticValue;
    if (["set_value", "type_text", "click_and_type", "send_keys"].includes(node.kind) && !value) {
      return {
        ok: false,
        steps,
        stoppedAtCommitBarrier: false,
        failedNodeIndex: i,
        failReason: `技能参数槽 ${node.paramSlot ?? "value"} 缺失`,
        usedVisualRelocation,
      };
    }

    // 1. Try L1 structural anchor first
    const ctrl = node.anchor.structural
      ? matchControlByStructuralAnchor(obs.controls, node.anchor.structural)
      : null;

    if (ctrl && node.kind !== "click_and_type" && !node.kind.endsWith("_point")) {
      steps.push({
        stepId: `sk-${skill.skillId}-${i + 1}`,
        kind: node.kind,
        label: node.label,
        targetRefId: ctrl.refId,
        targetRuntimeId: ctrl.runtimeId,
        targetAutomationId: ctrl.automationId,
        targetName: ctrl.name,
        targetControlType: ctrl.controlType,
        snapshotId: obs.snapshotId,
        value,
        ...(node.clearFirst ? { clearFirst: true } : {}),
        inputTier: "l1_background",
        irreversible: false,
      });
      continue;
    }

    // 2. Fallback / L2 visual anchor (ZNCC+Color + Lowe margin rejection, or legacy dHash!)
    if (node.anchor.visual) {
      let rx = node.anchor.visual.rx;
      let ry = node.anchor.visual.ry;
      if ((node.anchor.visual.patchDescriptor || node.anchor.visual.patchHash64) && opts?.relocator) {
        const reloc = await opts.relocator({
          hwnd: obs.hwnd,
          pid: obs.pid,
          rx,
          ry,
          patchHash64: node.anchor.visual.patchHash64,
          patchDescriptor: node.anchor.visual.patchDescriptor,
          maxHamming: node.anchor.visual.maxHamming ?? 12,
          minScore: node.anchor.visual.minScore ?? 0.84,
          minMargin: node.anchor.visual.minMargin ?? 0.04,
        });
        if (!reloc.found) {
          return {
            ok: false,
            steps,
            stoppedAtCommitBarrier: false,
            failedNodeIndex: i,
            failReason: reloc.ambiguous
              ? `视觉锚点存在多个高相似候选（margin=${reloc.margin ?? 0}），拒绝盲点并触发 VLM 消歧`
              : `视觉锚点匹配不足（score=${reloc.score ?? "n/a"}, Hamming=${reloc.hamming}），触发局部 VLM 自愈`,
            usedVisualRelocation,
          };
        }
        if (reloc.rx !== rx || reloc.ry !== ry) usedVisualRelocation = true;
        rx = reloc.rx;
        ry = reloc.ry;
      }
      const l2Kind: CuaActionKind =
        node.kind === "set_value" || node.kind === "type_text" ? "click_and_type" : node.kind;
      steps.push({
        stepId: `sk-${skill.skillId}-${i + 1}`,
        kind: l2Kind,
        label: node.label,
        snapshotId: obs.snapshotId,
        rx,
        ry,
        relative: true,
        value,
        clearFirst: node.clearFirst ?? l2Kind === "click_and_type",
        inputTier: "l2_foreground",
        allowForegroundInput: true,
        irreversible: false,
      });
      continue;
    }

    return {
      ok: false,
      steps,
      stoppedAtCommitBarrier: false,
      failedNodeIndex: i,
      failReason: `未能在当前窗口定位控件锚点（${node.label}），触发局部 VLM 自愈`,
      usedVisualRelocation,
    };
  }

  return {
    ok: true,
    steps,
    stoppedAtCommitBarrier: false,
    usedVisualRelocation,
  };
}

/**
 * Self-healing update: replace a single broken node's anchor after VLM repairs it online.
 */
export function healCompiledSkillNode(
  skill: CompiledCuaSkill,
  nodeIndex: number,
  repairedStep: CuaActionStep,
  obs: CuaTreeSnapshot,
  patchHash64?: string,
  nowMs = Date.now(),
  patchDescriptor?: string,
): CompiledCuaSkill {
  if (nodeIndex < 0 || nodeIndex >= skill.nodes.length) return skill;
  const ctrl = obs.controls.find(
    (c) =>
      (repairedStep.targetRefId && c.refId === repairedStep.targetRefId) ||
      (repairedStep.targetAutomationId && c.automationId === repairedStep.targetAutomationId),
  );
  const rx = repairedStep.rx ?? ctrl?.relativeCenter?.rx;
  const ry = repairedStep.ry ?? ctrl?.relativeCenter?.ry;
  const nextNodes = skill.nodes.map((n, idx) =>
    idx !== nodeIndex
      ? n
      : {
          ...n,
          kind: repairedStep.kind,
          anchor: {
            ...(ctrl
              ? {
                  structural: {
                    controlType: ctrl.controlType,
                    ...(ctrl.automationId ? { automationId: ctrl.automationId } : {}),
                    ...(ctrl.name && !ctrl.isPassword ? { name: ctrl.name } : {}),
                    depth: ctrl.depth,
                  },
                }
              : n.anchor.structural
                ? { structural: n.anchor.structural }
                : {}),
            ...(typeof rx === "number" && typeof ry === "number"
              ? {
                  visual: {
                    rx,
                    ry,
                    ...(patchHash64 ? { patchHash64, maxHamming: 12 } : {}),
                    ...(patchDescriptor ? { patchDescriptor, minScore: 0.84, minMargin: 0.04 } : {}),
                  },
                }
              : {}),
            tierHint: repairedStep.inputTier === "l2_foreground" || !ctrl ? ("l2_foreground" as const) : ("l1_background" as const),
          },
        },
  );
  return {
    ...skill,
    nodes: nextNodes,
    stats: { ...skill.stats, selfHeals: skill.stats.selfHeals + 1 },
    version: skill.version + 1,
    updatedAt: nowMs,
  };
}

/**
 * Compute Hamming distance between two 16-hex-char 64-bit dHash strings (utility for protocol/tests).
 */
export function hammingDistance64(hexA: string, hexB: string): number {
  const a = BigInt("0x" + hexA.replace(/^0x/i, "").padStart(16, "0"));
  const b = BigInt("0x" + hexB.replace(/^0x/i, "").padStart(16, "0"));
  let x = a ^ b;
  let dist = 0;
  while (x > 0n) {
    dist += Number(x & 1n);
    x >>= 1n;
  }
  return dist;
}

/**
 * Sanitize compiled skill graphs before persisting to local disk:
 * NEVER persists concrete user-typed text or file paths (`set_value`/`type_text`/`click_and_type`/`attach_file`),
 * stripping staticValue on content-entry nodes while preserving structural + visual anchors, paramSlot names & stats.
 */
export function sanitizeCompiledSkillsForDisk(skills: CompiledCuaSkill[]): CompiledCuaSkill[] {
  const SECRET_RE = /(?:sk-[a-z0-9_-]{12,}|ghp_[a-z0-9_]{12,}|password\s*[:=]|token\s*[:=])/i;
  const TEXT_ENTRY_KINDS = new Set<CuaActionKind>(["set_value", "type_text", "click_and_type", "attach_file"]);
  return skills
    .filter((s) => s && typeof s.skillId === "string" && typeof s.processName === "string" && Array.isArray(s.nodes) && s.nodes.length > 0)
    .slice(-64)
    .map((s) => ({
      ...s,
      nodes: s.nodes.slice(0, 12).map((n) => {
        const keepStatic =
          Boolean(n.staticValue) &&
          !TEXT_ENTRY_KINDS.has(n.kind) &&
          !SECRET_RE.test(n.staticValue!) &&
          n.staticValue!.length <= 32;
        return {
          ...n,
          ...(keepStatic ? { staticValue: n.staticValue } : { staticValue: undefined }),
        };
      }),
    }));
}
