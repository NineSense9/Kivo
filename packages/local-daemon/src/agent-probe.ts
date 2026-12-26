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

export type ProbeAgentType = "codex" | "claude-code" | "antigravity";
export type ProbeMode = "capability" | "fingerprint" | "full";
export type ProbeEffort = "" | "low" | "medium" | "high" | "xhigh";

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
  effort?: ProbeEffort;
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
  displayName?: string;
  family: string;
  vendor: string;
  /** Closed-set calibrated probability in [0, 1] when available from 3-round Dubias detector, or custom cosine similarity. */
  similarity: number;
  probability?: number | null;
  rankingScore?: number | null;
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
  referenceSource: "dubias_official" | "custom_profile" | "offline_unloaded";
  decision: "scored" | "partial" | "unscorable" | "not_model";
  sequence?: { autocorrelation: number; small_step_share: number; model_like: boolean } | null;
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
  effort?: ProbeEffort;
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

export interface CustomFingerprintProfile {
  id: string;
  family: string;
  vendor: string;
  /** 12-D summary distribution vector imported by user for private/custom lab checkpoints. */
  vector: number[];
}

export interface ProbeCliCapability {
  supported: boolean;
  executable?: string;
  reason?: string;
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

/**
 * Inspects whether a sequence exhibits mathematical PRNG / LCG uniformity rather than human/LLM instinctive digit bias.
 * Real LLMs strongly over-select odd digits 3 & 7 and avoid multiples of 5; a uniform [1..355] PRNG lands near
 * 20% end05, 20% end37, and flat 1/7 (~14.3%) across all 7 fifty-wide buckets.
 */
function isUniformPrngLike(nums: number[], stats: ReturnType<typeof computeDistributionStats>, analysis?: Analysis | null): boolean {
  if (analysis?.decision === "not_model" || analysis?.sequence?.model_like === false) return true;
  if (nums.length < 150) return false;
  const maxBinDeviation = Math.max(...stats.vector.slice(0, 7).map((v) => Math.abs(v - 1 / 7)));
  const nearUniformDigits = Math.abs(stats.end05Ratio - 0.2) <= 0.038 && Math.abs(stats.end37Ratio - 0.2) <= 0.038;
  const lowPosterior = analysis?.probability == null || analysis.probability < 0.48;
  return maxBinDeviation <= 0.025 && nearUniformDigits && lowPosterior;
}

/** Read cached `bundle.json` metadata embedded at the head of `lmfpd-sdk`'s cache file (`[u32 len][bundle.json][detector.bin]`). */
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

async function defaultCliProbeRunner(input: {
  adapterType: ProbeAgentType;
  prompt: string;
  model?: string;
  effort?: ProbeEffort;
  timeoutMs?: number;
}): Promise<SingleTurnProbeResult> {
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
    // Clear CLAUDECODE nesting env var so `claude -p` works cleanly even if Kivo daemon was launched inside a terminal
    const childEnv = { ...process.env };
    delete childEnv.CLAUDECODE;
    delete childEnv.CLAUDE_CODE_ENTRYPOINT;

    await new Promise<void>((resolve, reject) => {
      const child = spawn(bin, args, {
        cwd: tmpDir,
        env: childEnv,
        shell: isCmdScript,
        windowsHide: true,
        stdio: useStdin ? ["pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"],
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
          // Codex JSONL events
          if (ev.type === "turn.started" || ev.type === "thread.started" || ev.type === "session.configured") {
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
          if (ev.type === "system" && typeof ev.model === "string") {
            reportedModel = ev.model;
          }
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
        if (errText.length < 1600) errText += c.toString("utf8");
      });
      child.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (buf.trim()) onLine(buf);
        if (code !== 0 && !textParts.length) {
          reject(new Error(errText.trim().slice(0, 260) || `${input.adapterType} 退出码 ${code}`));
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
  private readonly detectorCachePath: string;
  private readonly dataSource: string | readonly string[];
  private readonly allowNetworkLoad: boolean;
  private readonly hasCustomRunner: boolean;
  private readonly runner: ProbeTurnRunner;
  private detector: Detector | null = null;
  private history: AgentProbeRecord[] = [];
  private customProfiles: CustomFingerprintProfile[] = [];
  private loaded = false;

  constructor(
    opts: {
      storePath?: string;
      detectorCachePath?: string;
      dataSource?: string | readonly string[];
      allowNetworkLoad?: boolean;
      runner?: ProbeTurnRunner;
    } = {},
  ) {
    this.storePath = opts.storePath;
    this.detectorCachePath = opts.detectorCachePath ?? path.join(os.homedir(), ".kivo", "dubias-detector.bin");
    this.dataSource = opts.dataSource ?? DEFAULT_DATA_URLS;
    this.allowNetworkLoad = opts.allowNetworkLoad ?? true;
    this.hasCustomRunner = Boolean(opts.runner);
    this.runner = opts.runner ?? defaultCliProbeRunner;
  }

  private ensureLoaded() {
    if (this.loaded) return;
    this.loaded = true;
    if (!this.storePath || !fs.existsSync(this.storePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.storePath, "utf8")) as {
        history?: AgentProbeRecord[];
        customProfiles?: CustomFingerprintProfile[];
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
        JSON.stringify({ schema: 2, history: this.history.slice(0, 120), customProfiles: this.customProfiles }, null, 2),
        "utf8",
      );
    } catch {
      /* ignore */
    }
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
        codex: { supported: true, executable: "custom-runner" },
        "claude-code": { supported: true, executable: "custom-runner" },
        antigravity: { supported: true, executable: "custom-runner" },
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

    const out: Partial<Record<ProbeAgentType, ProbeCliCapability>> = {
      "claude-code": claudeBin
        ? { supported: true, executable: claudeBin }
        : { supported: false, reason: "当前设备未检测到 claude 命令行工具" },
      antigravity: agyBin
        ? { supported: true, executable: agyBin }
        : { supported: false, reason: "当前设备未安装 agy 命令行（仅桌面端暂不支持无副作用隔离单轮探针）" },
    };
    if (codexBin) {
      out.codex = { supported: true, executable: codexBin };
    } else if (process.platform !== "win32" || codexAppxFinished) {
      out.codex = { supported: false, reason: "当前设备未检测到 codex 可执行文件" };
    }
    return out;
  }

  async getHistory(nodeId: string, nodeName: string) {
    this.ensureLoaded();
    const meta = readCachedBundleMeta(this.detectorCachePath);
    const cliCapabilities = await this.getCliCapabilities();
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
      records: this.history,
    };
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
    this.persist();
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
      params.effort && ["low", "medium", "high", "xhigh"].includes(params.effort) ? params.effort : "";

    const wallStart = Date.now();
    const firstTokens: number[] = [];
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
          effort,
        });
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
      const challenges = generateChallenges(fpRounds);
      const outputs: Output[] = new Array(challenges.length);
      const allNums: number[] = [];

      // Execute fingerprint rounds with bounded concurrency (1..3)
      let cursor = 0;
      const workers = Array.from({ length: concurrency }, async () => {
        while (cursor < challenges.length) {
          const idx = cursor++;
          const ch = challenges[idx];
          const res = await this.runner({
            adapterType,
            prompt: ch.prompt,
            model: params.model,
            effort,
          });
          firstTokens.push(res.firstTokenMs);
          totalInputTokens += res.inputTokens ?? 0;
          totalOutputTokens += res.outputTokens ?? 0;
          totalThinkingTokens += res.thinkingTokens ?? 0;
          if (res.reportedModel) reportedModel = res.reportedModel;
          const nums = parseNumbers(res.text);
          outputs[idx] = { text: res.text, expected_count: ch.expected_count };
          allNums.push(...nums.slice(0, ch.expected_count));
        }
      });
      await Promise.all(workers);

      const stats = computeDistributionStats(allNums);
      const det = await this.ensureDetector(false);
      let analysis: Analysis | null = null;
      if (det) {
        try {
          analysis = det.analyze(outputs, { strict: false });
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
          decision: analysis?.decision ?? "not_model",
          sequence: analysis?.sequence ?? null,
          topMatch: uniformMatch,
          rankings: [uniformMatch],
          cheatingSuspected: true,
          attribution: "Ikaleio/dubias 官方检测引擎与 89 模型参考库 (MIT License, Copyright © 2026 xqy2006)",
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
          decision: analysis.decision,
          sequence: analysis.sequence,
          topMatch,
          rankings,
          cheatingSuspected: false,
          attribution: "Ikaleio/dubias 官方检测引擎与 89 模型参考库 (MIT License, Copyright © 2026 xqy2006)",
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

    const expectedVendor =
      adapterType === "codex" ? "openai" : adapterType === "claude-code" ? "anthropic" : "google";

    let verdict: AgentProbeRecord["baselineComparison"]["verdict"] = "healthy";
    const reasons: string[] = [];
    if (fingerprint?.cheatingSuspected) {
      verdict = "mismatch";
      reasons.push("输出序列呈伪随机或规则化特征，非自然语言模型直觉分布");
    } else if (
      fingerprint &&
      fingerprint.referenceSource === "dubias_official" &&
      fingerprint.topMatch.probability != null &&
      fingerprint.topMatch.probability >= 0.7 &&
      fingerprint.topMatch.vendor !== "unknown" &&
      fingerprint.topMatch.vendor !== expectedVendor
    ) {
      verdict = "mismatch";
      reasons.push(`Dubias 指纹匹配为 ${fingerprint.topMatch.family}（后验 ${(fingerprint.topMatch.probability * 100).toFixed(1)}%，偏离预期 ${expectedVendor} 家族）`);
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
      effort: effort || undefined,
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
            ? `能力探针 ${capability.passed}/${capability.total} 通过${
                fingerprint?.referenceSource === "dubias_official"
                  ? `，Dubias 指纹最接近 ${fingerprint.topMatch.displayName || fingerprint.topMatch.id}`
                  : ""
              }`
            : fingerprint?.referenceSource === "dubias_official"
              ? `Dubias 真实参考库识别完成：最接近 ${fingerprint.topMatch.family}`
              : "采样已记录至本机历史基线",
      },
    };

    this.history = [record, ...this.history].slice(0, 120);
    this.persist();
    return record;
  }
}
