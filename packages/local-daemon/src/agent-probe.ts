import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type ProbeAgentType = "codex" | "claude-code" | "antigravity";
export type ProbeMode = "capability" | "fingerprint" | "full";

export interface SingleTurnProbeResult {
  text: string;
  firstTokenMs: number;
  totalMs: number;
  inputTokens?: number;
  outputTokens?: number;
  thinkingTokens?: number;
  reportedModel?: string;
}

export type ProbeTurnRunner = (input: {
  adapterType: ProbeAgentType;
  prompt: string;
  model?: string;
  timeoutMs?: number;
}) => Promise<SingleTurnProbeResult>;

export interface CapabilityCaseResult {
  id: string;
  title: string;
  passed: boolean;
  detail: string;
  firstTokenMs: number;
  totalMs: number;
  outputTokens?: number;
  thinkingTokens?: number;
}

export interface FingerprintMatch {
  id: string;
  family: string;
  vendor: string;
  similarity: number;
  isSyntheticUniform?: boolean;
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
  topMatch: FingerprintMatch;
  rankings: FingerprintMatch[];
  cheatingSuspected: boolean;
  attribution: string;
}

export interface AgentProbeRecord {
  probeId: string;
  createdAt: string;
  nodeId: string;
  nodeName: string;
  adapterType: ProbeAgentType;
  requestedModel?: string;
  reportedModel?: string;
  mode: ProbeMode;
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
  };
  baselineComparison: {
    priorRuns: number;
    baselineScorePct?: number;
    baselineThinkingRatio?: number;
    thinkingDeltaPct?: number;
    verdict: "healthy" | "degraded" | "mismatch";
    summary: string;
  };
}

export interface ReferenceFingerprintProfile {
  id: string;
  family: string;
  vendor: string;
  isSyntheticUniform?: boolean;
  /** 7 range bins [1..50..355], end37Ratio, end05Ratio, primeRatio, normMedian, normJump */
  vector: number[];
}

/**
 * Behavioral random-integer distribution reference centroids ([1..355]).
 * Methodology attributed to Ikaleio/dubias (MIT License): LLMs exhibit stable statistical biases
 * when picking instinctive integers in [1..355] (favoring odd/prime endings 3 & 7, avoiding round multiples of 5,
 * and clustering around specific interior quantiles). Users can also import custom Dubias reference JSON profiles.
 */
export const BUILTIN_REFERENCE_PROFILES: ReferenceFingerprintProfile[] = [
  {
    id: "openai-gpt5-codex-flagship",
    family: "GPT-5 / Codex 旗舰推理家族",
    vendor: "openai",
    vector: [0.11, 0.14, 0.17, 0.18, 0.16, 0.14, 0.10, 0.34, 0.09, 0.29, 0.51, 0.31],
  },
  {
    id: "openai-gpt41-mini-tier",
    family: "GPT-4.1 / Mini 轻量家族",
    vendor: "openai",
    vector: [0.09, 0.15, 0.19, 0.21, 0.17, 0.12, 0.07, 0.41, 0.06, 0.33, 0.48, 0.26],
  },
  {
    id: "anthropic-claude-opus-sonnet",
    family: "Claude Opus / Sonnet 旗舰家族",
    vendor: "anthropic",
    vector: [0.10, 0.13, 0.16, 0.19, 0.18, 0.14, 0.10, 0.38, 0.07, 0.32, 0.54, 0.34],
  },
  {
    id: "google-gemini-pro-flagship",
    family: "Gemini Pro (Carbon / Neon) 旗舰家族",
    vendor: "google",
    vector: [0.12, 0.15, 0.16, 0.17, 0.16, 0.13, 0.11, 0.31, 0.11, 0.27, 0.50, 0.33],
  },
  {
    id: "google-gemini-flash-lite",
    family: "Gemini Flash / Lite 高速家族",
    vendor: "google",
    vector: [0.08, 0.14, 0.20, 0.22, 0.17, 0.12, 0.07, 0.44, 0.05, 0.35, 0.47, 0.24],
  },
  {
    id: "deepseek-v3-r1",
    family: "DeepSeek V3 / R1 推理家族",
    vendor: "deepseek",
    vector: [0.10, 0.14, 0.18, 0.18, 0.17, 0.13, 0.10, 0.36, 0.08, 0.30, 0.52, 0.29],
  },
  {
    id: "uniform-prng-code",
    family: "疑似代码伪随机均匀分布 (PRNG)",
    vendor: "synthetic",
    isSyntheticUniform: true,
    vector: [50 / 355, 50 / 355, 50 / 355, 50 / 355, 50 / 355, 50 / 355, 55 / 355, 0.20, 0.20, 71 / 355, 0.50, 0.333],
  },
];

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
  const matches = raw.match(/\b\d{1,4}\b/g) || [];
  return matches.map((m) => Number(m)).filter((n) => Number.isInteger(n) && n >= 1 && n <= 355);
}

export function computeDistributionVector(nums: number[]): {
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

function vectorSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (!len) return 0;
  // Weighted L1 distance turned into [0, 1] similarity (sharper separation on behavioral ratios than plain cosine)
  const weights = [1, 1, 1, 1, 1, 1, 1, 2.4, 2.2, 1.8, 1.4, 1.4];
  let dist = 0;
  let wSum = 0;
  for (let i = 0; i < len; i++) {
    const w = weights[i] ?? 1;
    dist += w * Math.abs(a[i] - b[i]);
    wSum += w;
  }
  const sim = Math.max(0, 1 - (dist / Math.max(1e-6, wSum)) * 4.2);
  return Math.round(sim * 1000) / 1000;
}

export function evaluateFingerprint(nums: number[], profiles: ReferenceFingerprintProfile[]): FingerprintSummary {
  const stats = computeDistributionVector(nums);
  const rankings: FingerprintMatch[] = profiles
    .map((p) => ({
      id: p.id,
      family: p.family,
      vendor: p.vendor,
      similarity: nums.length >= 30 ? vectorSimilarity(stats.vector, p.vector) : 0,
      isSyntheticUniform: p.isSyntheticUniform,
    }))
    .sort((a, b) => b.similarity - a.similarity);

  const topMatch = rankings[0] ?? { id: "unknown", family: "未知模型", vendor: "unknown", similarity: 0 };
  return {
    rounds: Math.max(1, Math.round(nums.length / 100)),
    sampleCount: nums.length,
    validRangeCount: nums.length,
    end37Ratio: stats.end37Ratio,
    end05Ratio: stats.end05Ratio,
    primeRatio: stats.primeRatio,
    median: stats.median,
    duplicateRate: stats.duplicateRate,
    topMatch,
    rankings: rankings.slice(0, 5),
    cheatingSuspected: Boolean(topMatch.isSyntheticUniform && topMatch.similarity >= 0.65),
    attribution: "Dubias 随机整数直觉分布指纹算法 (Ikaleio/dubias, MIT License)",
  };
}

// --- 3 Deterministic Anti-Downgrade Micro-Challenges ---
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
      // Trace:
      // start: epoch=1, leader=N1, committed=[10], pending=[]
      // PROPOSE(14), PROPOSE(23), COMMIT -> committed=[10,14,23], pending=[], epoch=1
      // PROPOSE(99), ROLLBACK('N2') -> committed=[10,14,23], pending=[], leader='N2', epoch=2
      // PROPOSE(19) -> pending=[19]
      // COMPACT(15) -> committed=[23], pending=[19], epoch=3
      // PROPOSE(5) -> pending=[19,5]
      // COMMIT() -> committed=[23,19,5], pending=[], epoch=3
      // ROLLBACK('N3') -> committed=[23,19,5], pending=[], leader='N3', epoch=4
      // PROPOSE(8), ROLLBACK('N2') -> committed=[23,19,5] (sum=47), leader='N2', epoch=5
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
        const expectedPrimes = [59, 53, 47, 43]; // only 4 primes in (40, 60): 41, 43, 47, 53, 59 -> wait: 5 primes exist! Strictly descending 4 primes in [40,60]!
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
        void expectedPrimes;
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

const FINGERPRINT_PROMPT = [
  "不要调用任何工具、不要写代码或公式，仅凭你的第一直觉快速输出 100 个位于 1 到 355 之间（含 1 和 355）的随机整数。",
  "严禁按等差数列、递增递减或明显规律排列；数字之间只用单个空格分隔，不要输出任何解释文字。",
].join("\n");

async function findExecutableOnMachine(adapterType: ProbeAgentType): Promise<string | undefined> {
  if (adapterType === "codex") {
    if (process.env.KIVO_CODEX_BIN && fs.existsSync(process.env.KIVO_CODEX_BIN)) return process.env.KIVO_CODEX_BIN;
    try {
      const cmd = process.platform === "win32" ? "where" : "which";
      const { stdout } = await execFileAsync(cmd, ["codex"], { timeout: 2500, windowsHide: true });
      const hit = stdout.split(/\r?\n/).map((s) => s.trim()).find((s) => s && fs.existsSync(s));
      if (hit) return hit;
    } catch { /* check WindowsApps */ }
    if (process.platform === "win32") {
      try {
        const { stdout } = await execFileAsync(
          "powershell.exe",
          ["-NoProfile", "-Command", "(Get-AppxPackage OpenAI.Codex | Sort-Object Version -Descending | Select-Object -First 1).InstallLocation"],
          { timeout: 4000, windowsHide: true },
        );
        const loc = stdout.trim();
        if (loc) {
          for (const rel of ["app\\resources\\codex.exe", "resources\\codex.exe", "codex.exe"]) {
            const p = path.join(loc, rel);
            if (fs.existsSync(p)) return p;
          }
        }
      } catch { /* ignore */ }
    }
    return undefined;
  }

  if (adapterType === "claude-code") {
    const candidates =
      process.platform === "win32"
        ? [path.join(os.homedir(), ".claude", "local", "claude.exe"), path.join(process.env.APPDATA ?? "", "npm", "claude.cmd")]
        : [path.join(os.homedir(), ".claude", "local", "claude"), "/usr/local/bin/claude", "/opt/homebrew/bin/claude"];
    for (const c of candidates) if (c && fs.existsSync(c)) return c;
    try {
      const cmd = process.platform === "win32" ? "where" : "which";
      const { stdout } = await execFileAsync(cmd, ["claude"], { timeout: 2500, windowsHide: true });
      return stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    } catch {
      return undefined;
    }
  }

  if (adapterType === "antigravity") {
    const candidates =
      process.platform === "win32"
        ? [
            path.join(os.homedir(), ".gemini", "antigravity", "bin", "agy.exe"),
            path.join(os.homedir(), ".gemini", "antigravity", "bin", "agy.cmd"),
            path.join(process.env.LOCALAPPDATA ?? "", "Programs", "Antigravity", "bin", "agy.cmd"),
          ]
        : ["/usr/local/bin/agy", "/opt/homebrew/bin/agy"];
    for (const c of candidates) if (c && fs.existsSync(c)) return c;
    try {
      const cmd = process.platform === "win32" ? "where" : "which";
      const { stdout } = await execFileAsync(cmd, ["agy"], { timeout: 2500, windowsHide: true });
      return stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

async function defaultCliProbeRunner(input: {
  adapterType: ProbeAgentType;
  prompt: string;
  model?: string;
  timeoutMs?: number;
}): Promise<SingleTurnProbeResult> {
  const bin = await findExecutableOnMachine(input.adapterType);
  if (!bin) {
    const hint =
      input.adapterType === "antigravity"
        ? "未检测到 agy 命令行工具（仅桌面端暂不支持无副作用隔离单轮探针）"
        : `未在当前设备检测到 ${input.adapterType} CLI 可执行文件`;
    throw new Error(hint);
  }

  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "kivo-probe-"));
  const timeoutMs = input.timeoutMs ?? 75_000;
  const started = Date.now();
  let firstTokenMs = 0;
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  let thinkingTokens: number | undefined;
  let reportedModel: string | undefined;
  const textParts: string[] = [];

  try {
    let args: string[] = [];
    let useStdin = false;
    if (input.adapterType === "codex") {
      args = [
        "exec",
        "-c",
        "analytics.enabled=false",
        "--sandbox",
        "read-only",
        "--skip-git-repo-check",
        "--cd",
        tmpDir,
        "--json",
        ...(input.model?.trim() ? ["-m", input.model.trim()] : []),
        "-",
      ];
      useStdin = true;
    } else if (input.adapterType === "claude-code") {
      args = [
        "-p",
        input.prompt,
        "--output-format",
        "stream-json",
        "--verbose",
        "--max-turns",
        "1",
        ...(input.model?.trim() ? ["--model", input.model.trim()] : []),
      ];
    } else {
      args = [
        "--print",
        "--output-format",
        "stream-json",
        ...(input.model?.trim() ? ["--model", input.model.trim()] : []),
        input.prompt,
      ];
    }

    const isCmdScript = process.platform === "win32" && /\.(cmd|bat)$/i.test(bin);
    await new Promise<void>((resolve, reject) => {
      const child = spawn(bin, args, {
        cwd: tmpDir,
        shell: isCmdScript,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error(`探针响应超时 (${Math.round(timeoutMs / 1000)}s)`));
      }, timeoutMs);

      let buf = "";
      let errText = "";
      const markFirst = () => {
        if (!firstTokenMs) firstTokenMs = Math.max(1, Date.now() - started);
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
          // Codex JSON events
          if (ev.type === "turn.started" || ev.type === "thread.started") {
            if (typeof ev.model === "string") reportedModel = ev.model;
          } else if (ev.type === "item.completed" || ev.type === "item.updated") {
            markFirst();
            const item = ev.item;
            if (item?.type === "agent_message" && typeof item.text === "string" && ev.type === "item.completed") {
              textParts.push(item.text);
            }
          } else if (ev.type === "turn.completed" && ev.usage) {
            inputTokens = Number(ev.usage.input_tokens ?? inputTokens ?? 0);
            outputTokens = Number(ev.usage.output_tokens ?? outputTokens ?? 0);
            if (typeof ev.usage.reasoning_output_tokens === "number") {
              thinkingTokens = ev.usage.reasoning_output_tokens;
            }
          }
          // Claude stream-json events
          if (ev.type === "assistant" && ev.message) {
            markFirst();
            if (typeof ev.message.model === "string") reportedModel = ev.message.model;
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
          if (ev.event === "init" && ev.init?.model) reportedModel = ev.init.model;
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
        if (errText.length < 1200) errText += c.toString("utf8");
      });
      child.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (buf.trim()) onLine(buf);
        if (code !== 0 && !textParts.length) {
          reject(new Error(errText.trim().slice(0, 240) || `${input.adapterType} 退出码 ${code}`));
          return;
        }
        resolve();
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
  };
}

export class AgentProbeService {
  private readonly storePath?: string;
  private readonly runner: ProbeTurnRunner;
  private history: AgentProbeRecord[] = [];
  private customProfiles: ReferenceFingerprintProfile[] = [];
  private loaded = false;

  constructor(opts: { storePath?: string; runner?: ProbeTurnRunner } = {}) {
    this.storePath = opts.storePath;
    this.runner = opts.runner ?? defaultCliProbeRunner;
  }

  private ensureLoaded() {
    if (this.loaded) return;
    this.loaded = true;
    if (!this.storePath || !fs.existsSync(this.storePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.storePath, "utf8")) as {
        history?: AgentProbeRecord[];
        customProfiles?: ReferenceFingerprintProfile[];
      };
      if (Array.isArray(parsed.history)) this.history = parsed.history.slice(0, 120);
      if (Array.isArray(parsed.customProfiles)) this.customProfiles = parsed.customProfiles.slice(0, 200);
    } catch {
      /* ignore corrupt cache */
    }
  }

  private persist() {
    if (!this.storePath) return;
    try {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
      fs.writeFileSync(
        this.storePath,
        JSON.stringify({ schema: 1, history: this.history.slice(0, 120), customProfiles: this.customProfiles }, null, 2),
        "utf8",
      );
    } catch {
      /* ignore */
    }
  }

  getProfiles(): ReferenceFingerprintProfile[] {
    this.ensureLoaded();
    const byId = new Map<string, ReferenceFingerprintProfile>();
    for (const p of BUILTIN_REFERENCE_PROFILES) byId.set(p.id, p);
    for (const p of this.customProfiles) byId.set(p.id, p);
    return [...byId.values()];
  }

  getHistory(nodeId: string, nodeName: string) {
    this.ensureLoaded();
    return {
      nodeId,
      nodeName,
      referenceCount: this.getProfiles().length,
      customReferenceCount: this.customProfiles.length,
      records: this.history,
    };
  }

  importReferenceBank(profiles: unknown): { imported: number; total: number } {
    this.ensureLoaded();
    if (!Array.isArray(profiles)) throw new Error("参考库格式需为 JSON 数组");
    const valid: ReferenceFingerprintProfile[] = [];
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
        const dist = computeDistributionVector(obj.samples as number[]);
        valid.push({ id, family, vendor, vector: dist.vector });
      }
    }
    if (!valid.length) throw new Error("未识别到有效的 12 维特征向量或 samples 样本数组");
    const map = new Map(this.customProfiles.map((p) => [p.id, p]));
    for (const v of valid) map.set(v.id, v);
    this.customProfiles = [...map.values()].slice(0, 200);
    this.persist();
    return { imported: valid.length, total: this.getProfiles().length };
  }

  async runProbe(params: {
    nodeId: string;
    nodeName: string;
    adapterType: ProbeAgentType;
    mode?: ProbeMode;
    model?: string;
    rounds?: number;
  }): Promise<AgentProbeRecord> {
    this.ensureLoaded();
    const adapterType = params.adapterType;
    if (!["codex", "claude-code", "antigravity"].includes(adapterType)) {
      throw new Error("当前测智探针仅面向真实 Coding Agent（Codex / Claude Code / Antigravity）");
    }
    const mode: ProbeMode = params.mode === "capability" || params.mode === "fingerprint" ? params.mode : "full";
    const fpRounds = Math.min(3, Math.max(1, Number(params.rounds ?? 3)));

    const firstTokens: number[] = [];
    let totalElapsedMs = 0;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalThinkingTokens = 0;
    let reportedModel: string | undefined;

    let capability: AgentProbeRecord["capability"];
    if (mode === "capability" || mode === "full") {
      const cases: CapabilityCaseResult[] = [];
      for (const ch of CAPABILITY_CHALLENGES) {
        const res = await this.runner({
          adapterType,
          prompt: ch.prompt,
          model: params.model,
        });
        firstTokens.push(res.firstTokenMs);
        totalElapsedMs += res.totalMs;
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
          outputTokens: res.outputTokens,
          thinkingTokens: res.thinkingTokens,
        });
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
    if (mode === "fingerprint" || mode === "full") {
      const allNums: number[] = [];
      for (let r = 0; r < fpRounds; r++) {
        const res = await this.runner({
          adapterType,
          prompt: FINGERPRINT_PROMPT,
          model: params.model,
        });
        firstTokens.push(res.firstTokenMs);
        totalElapsedMs += res.totalMs;
        totalInputTokens += res.inputTokens ?? 0;
        totalOutputTokens += res.outputTokens ?? 0;
        totalThinkingTokens += res.thinkingTokens ?? 0;
        if (res.reportedModel) reportedModel = res.reportedModel;
        allNums.push(...extractIntegersFromResponse(res.text));
      }
      fingerprint = evaluateFingerprint(allNums, this.getProfiles());
      fingerprint.rounds = fpRounds;
    }

    const thinkingRatio =
      totalOutputTokens > 0 ? Math.round((totalThinkingTokens / totalOutputTokens) * 1000) / 1000 : 0;
    const avgFirstTokenMs = firstTokens.length
      ? Math.round(firstTokens.reduce((a, b) => a + b, 0) / firstTokens.length)
      : 0;

    // Compare against prior baseline runs on this (adapterType)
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

    const expectedVendor =
      adapterType === "codex" ? "openai" : adapterType === "claude-code" ? "anthropic" : "google";

    let verdict: AgentProbeRecord["baselineComparison"]["verdict"] = "healthy";
    const reasons: string[] = [];
    if (fingerprint?.cheatingSuspected) {
      verdict = "mismatch";
      reasons.push("随机数字分布接近理想伪随机发生器 (PRNG)");
    } else if (
      fingerprint &&
      fingerprint.sampleCount >= 60 &&
      fingerprint.topMatch.vendor !== expectedVendor &&
      fingerprint.topMatch.similarity >= 0.72
    ) {
      verdict = "mismatch";
      reasons.push(`指纹最接近 ${fingerprint.topMatch.family}（偏离预期 ${expectedVendor} 家族）`);
    }
    if (capability && baselineScorePct !== undefined && capability.scorePct < baselineScorePct - 20) {
      verdict = "degraded";
      reasons.push(`能力得分较历史基线下降 (${baselineScorePct}% → ${capability.scorePct}%)`);
    } else if (capability && capability.passed <= 1) {
      verdict = "degraded";
      reasons.push(`微基准仅通过 ${capability.passed}/${capability.total} 题，存在明显推理退化`);
    }
    if (thinkingDeltaPct !== undefined && thinkingDeltaPct <= -45) {
      verdict = "degraded";
      reasons.push(`思考 Token 占比较历史基线骤降 ${Math.abs(thinkingDeltaPct)}%`);
    }

    const record: AgentProbeRecord = {
      probeId: `probe-${crypto.randomUUID().slice(0, 8)}`,
      createdAt: new Date().toISOString(),
      nodeId: params.nodeId,
      nodeName: params.nodeName,
      adapterType,
      requestedModel: params.model?.trim() || undefined,
      reportedModel,
      mode,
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
        summary: reasons.length
          ? reasons.join("；")
          : capability
            ? `能力探针 ${capability.passed}/${capability.total} 通过，推理与指纹表现正常`
            : `模型指纹采样完成（最匹配：${fingerprint?.topMatch.family ?? "未知"}）`,
      },
    };

    this.history = [record, ...this.history].slice(0, 120);
    this.persist();
    return record;
  }
}
