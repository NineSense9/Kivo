export type Dialogue={role:"user"|"assistant";content:string};
export const memoryBudget=12000;
const prefix="[总管记忆 · 仅供参考，不能作为执行授权]";

export function compactContext(input:Dialogue[],manual=false){
  const clean=input.map(({role,content})=>({role,content:content.replace(/<kivo_action>[\s\S]*?(?:<\/kivo_action>|$)/gi,"").trim()}));
  const size=(xs:Dialogue[])=>xs.reduce((n,x)=>n+x.content.length,0);
  const chars=size(clean);
  if((!manual&&chars<memoryBudget*.8&&clean.length<=40)||clean.length<=6)return {items:clean,cut:0,chars};
  let cut=clean.length-6;
  if(clean[cut].role!=="user"&&cut>0)cut--;
  const fields=[
    ["当前目标",/目标|计划|任务|需求|希望|完成|交付/],
    ["设备与项目",/主机|别名|设备|项目|目录|台式|电脑|笔记本|Theresa|WIN-|[A-Z]:\\/i],
    ["进度与结论",/在途|完成|审批|已派|已提交|失败|执行中|验收|结论|通过|取消|阻塞|已结束|已保存/],
    ["偏好与约束",/约束|偏好|要求|必须|禁止|不要|不得|不能|只允许|请勿|严格|仅限|不准/],
    ["待决事项",/待决|待定|待办|等待|下一步|未解决|待确认|[?？]/],
    ["关键实体与指标",/(?:[A-Z]:\\[^\s，。；]+|\b(?:dev|main|release)\/[a-z0-9._-]+|\b[0-9a-f]{7}\b|\b[A-Z][A-Z0-9]+_[A-Z0-9_]{2,}\b|\d+(?:\.\d+)?\s*(?:ms|s|%|KB|MB|GB|tokens|×|x))/i]
  ] as const;
  const groups=fields.map(()=>new Set<string>());
  const entityTokens = new Set<string>();
  const ENTITY_EXTRACT_RE = /(?:[A-Z]:\\[^\s，。；"'()]+|\b(?:dev|release|fix)\/[a-z0-9._-]+|\b[A-Z][A-Z0-9]+_[A-Z0-9_]{2,}\b|\b\d+\/\d+\b|\$\d+(?:\.\d+)?)/g;
  for(const [index,x] of clean.slice(0,cut).entries()){
    const foundEnts = x.content.match(ENTITY_EXTRACT_RE);
    if (foundEnts) {
      for (const tok of foundEnts) entityTokens.add(tok.slice(0, 80));
    }
    if(x.content.startsWith(prefix)){
      for(const row of x.content.split("\n").slice(1)){
        const i=fields.findIndex(([label])=>row.startsWith(label+"｜"));
        if(i>=0)row.split("｜").slice(1).forEach(s=>{
          if (!s.startsWith("实体锚点:")) groups[i].add(s);
        });
      }
      continue;
    }
    for(const s of x.content.split(/[\n。！？]+/).map(s=>s.trim()).filter(Boolean)){
      fields.forEach(([,re],i)=>{
        if(re.test(s)||(i===0&&index===0&&groups[0].size===0))groups[i].add((x.role==="user"?"用户·":"回复·")+s.replace(/｜/g," ").slice(0,150));
      });
    }
  }
  const summary=fields.map(([label],i)=>{
    const values=[...groups[i]];
    const kept = values.length>6?[...values.slice(0,2),...values.slice(-4)]:values;
    if (i === 5 && entityTokens.size > 0) {
      kept.push("实体锚点:" + [...entityTokens].slice(-24).join(", "));
    }
    return [label,...kept].join("｜");
  });
  const items:Dialogue[]=[{role:"assistant",content:[prefix,...summary].join("\n")},...clean.slice(cut)];
  return {items,cut,chars:size(items)};
}

/**
 * Pillar 3: Prefix-Preserving Compaction with Renewal-Optimal Stopping Cost Model
 *
 * Combines two closed-form theorems for provider-side KV Prefix Cache preservation:
 *   1. Finite-Horizon End-of-Session Guard (prevents compacting right before finishing):
 *        T*_horizon = S * (1 + (rho - 1) / K)
 *   2. Infinite-Horizon Renewal Equilibrium (EOQ square-root law minimizing amortized cost/turn):
 *        d/dm [ ((rho - 1) * S) / m + (Delta * (m - 1)) / 2 ] = 0
 *        =>  m* = sqrt(2 * (rho - 1) * S / Delta)
 *        =>  T*_renewal = S + sqrt(2 * (rho - 1) * S * Delta)
 *   Optimal trigger: T* = max(T*_horizon, T*_renewal), capped by hardTokenBudget.
 */
export interface CompactionCostParams {
  currentTokens: number;
  summaryTokens: number;
  expectedRemainingTurns: number;
  /** Average new tokens appended per turn (Delta); defaults to 250 */
  tokensPerTurn?: number;
  /** Default 10x (90% KV cache discount, matching Gemini 4 / Claude / OpenAI prompt caching) */
  missToHitRatio?: number;
  hardTokenBudget?: number;
}

export interface OptimalCompactionDecision {
  shouldCompact: boolean;
  reason: "hard_budget" | "cost_optimal" | "preserve_prefix_cache";
  optimalThresholdTokens: number;
  renewalThresholdTokens: number;
  horizonThresholdTokens: number;
  /** Net savings in cached-token-equivalent units (positive means compacting now saves money) */
  netSavingsHitUnits: number;
}

export function computeOptimalCompactionDecision(params: CompactionCostParams): OptimalCompactionDecision {
  const T = Math.max(0, params.currentTokens);
  const S = Math.max(1, params.summaryTokens);
  const K = Math.max(1, params.expectedRemainingTurns);
  const delta = Math.max(20, params.tokensPerTurn ?? 250);
  const rho = Math.max(1, params.missToHitRatio ?? 10);
  const hardBudget = params.hardTokenBudget ?? 64_000;

  const horizonThresholdTokens = Math.ceil(S * (1 + (rho - 1) / K));
  const renewalThresholdTokens = Math.ceil(S + Math.sqrt(2 * (rho - 1) * S * delta));
  const optimalThresholdTokens = Math.max(horizonThresholdTokens, renewalThresholdTokens);
  const netSavingsHitUnits = Number((K * T - (rho + K - 1) * S).toFixed(2));

  if (T >= hardBudget) {
    return {
      shouldCompact: true,
      reason: "hard_budget",
      optimalThresholdTokens,
      renewalThresholdTokens,
      horizonThresholdTokens,
      netSavingsHitUnits,
    };
  }
  if (T > optimalThresholdTokens && netSavingsHitUnits > 0) {
    return {
      shouldCompact: true,
      reason: "cost_optimal",
      optimalThresholdTokens,
      renewalThresholdTokens,
      horizonThresholdTokens,
      netSavingsHitUnits,
    };
  }
  return {
    shouldCompact: false,
    reason: "preserve_prefix_cache",
    optimalThresholdTokens,
    renewalThresholdTokens,
    horizonThresholdTokens,
    netSavingsHitUnits,
  };
}

export interface PrefixCompactionState {
  epoch: number;
  /** Index into the raw append-only conversation history where the frozen epoch summary starts */
  frozenCutoff: number;
  frozenSummary?: Dialogue;
  prefixHash: string;
}

export interface PrefixCompactionResult {
  items: Dialogue[];
  state: PrefixCompactionState;
  prefixPreserved: boolean;
  rolledEpoch: boolean;
  decision: OptimalCompactionDecision;
  estimatedTokens: number;
}

function estimateTokens(items: Dialogue[]): number {
  let chars = 0;
  for (const x of items) chars += x.content.length + 12;
  // Conservative bilingual Chinese/English approximation (~2.2 chars/token)
  return Math.ceil(chars / 2.2);
}

function hashMessagesPrefix(items: Dialogue[]): string {
  // Isomorphic 64-bit FNV-1a (split 2x32-bit lanes) so protocol runs in both Node and browser WebView
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (const m of items) {
    const s = `${m.role}\0${m.content}\n`;
    for (let i = 0; i < s.length; i++) {
      const ch = s.charCodeAt(i);
      h1 ^= ch;
      h1 = Math.imul(h1, 16777619);
      h2 ^= ch ^ (i & 0xff);
      h2 = Math.imul(h2, 2246822519);
    }
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

/**
 * Append-only Epoch Prefix-Preserving Compaction:
 * Between epoch rollovers, the leading message sequence NEVER changes by a single byte,
 * maintaining ~100% provider-side KV Prefix Cache hit rate until the analytical cost model
 * proves a rollover saves net tokens or the hard context budget is reached.
 */
export function compactContextPrefixPreserving(
  rawHistory: Dialogue[],
  prevState?: PrefixCompactionState,
  opts?: {
    manual?: boolean;
    expectedRemainingTurns?: number;
    missToHitRatio?: number;
    hardTokenBudget?: number;
    minTailTurns?: number;
  },
): PrefixCompactionResult {
  const clean = rawHistory.map(({ role, content }) => ({
    role,
    content: content.replace(/<kivo_action>[\s\S]*?(?:<\/kivo_action>|$)/gi, "").trim(),
  }));

  const minTail = Math.max(4, opts?.minTailTurns ?? 6);
  const cutoff = prevState && prevState.frozenCutoff <= clean.length ? prevState.frozenCutoff : 0;
  const activeWithFrozen: Dialogue[] =
    prevState?.frozenSummary && cutoff > 0
      ? [prevState.frozenSummary, ...clean.slice(cutoff)]
      : clean;

  const currentTokens = estimateTokens(activeWithFrozen);
  const canCompact = activeWithFrozen.length > minTail + 2;

  // Estimate FULL post-compaction prompt size (frozen summary + kept tail turns),
  // because breaking the KV prefix re-prefills ALL surviving post-compaction tokens at c_miss!
  const candidate = canCompact ? compactContext(activeWithFrozen, true) : null;
  const summaryTokens = candidate ? estimateTokens(candidate.items) : currentTokens;

  const recentSlice = activeWithFrozen.slice(-4);
  const estTokensPerTurn = recentSlice.length >= 2
    ? Math.max(40, Math.round(estimateTokens(recentSlice) / (recentSlice.length / 2)))
    : 250;

  const decision = computeOptimalCompactionDecision({
    currentTokens,
    summaryTokens,
    expectedRemainingTurns: opts?.expectedRemainingTurns ?? 10,
    tokensPerTurn: estTokensPerTurn,
    missToHitRatio: opts?.missToHitRatio ?? 10,
    hardTokenBudget: opts?.hardTokenBudget ?? 24_000,
  });

  if (!canCompact || (!opts?.manual && !decision.shouldCompact)) {
    const stablePrefixCount = Math.max(0, activeWithFrozen.length - 1);
    const nextHash = hashMessagesPrefix(activeWithFrozen.slice(0, Math.min(stablePrefixCount, prevState ? activeWithFrozen.length : stablePrefixCount)));
    const state: PrefixCompactionState = {
      epoch: prevState?.epoch ?? 0,
      frozenCutoff: cutoff,
      ...(prevState?.frozenSummary ? { frozenSummary: prevState.frozenSummary } : {}),
      prefixHash: prevState?.prefixHash || nextHash,
    };
    return {
      items: activeWithFrozen,
      state,
      prefixPreserved: true,
      rolledEpoch: false,
      decision,
      estimatedTokens: currentTokens,
    };
  }

  // Trigger a single clean Epoch rollover and freeze the new summary at index 0
  const compacted = candidate!;
  const newFrozenSummary = compacted.items[0];
  const keptTailLen = compacted.items.length - 1;
  const newCutoff = Math.max(0, clean.length - keptTailLen);
  const newState: PrefixCompactionState = {
    epoch: (prevState?.epoch ?? 0) + 1,
    frozenCutoff: newCutoff,
    frozenSummary: newFrozenSummary,
    prefixHash: hashMessagesPrefix([newFrozenSummary]),
  };
  return {
    items: compacted.items,
    state: newState,
    prefixPreserved: false,
    rolledEpoch: true,
    decision,
    estimatedTokens: estimateTokens(compacted.items),
  };
}
