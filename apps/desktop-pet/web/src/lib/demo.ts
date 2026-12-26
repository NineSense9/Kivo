import type { AgentQuota, MachineNode, PlanItem, SessionDetail, TimelineStep } from "./types";

const ago = (sec: number) => new Date(Date.now() - sec * 1000).toISOString();
const wobble = (base: number, amp: number, phase: number) =>
  Math.round((base + Math.sin(Date.now() / 1700 + phase) * amp + Math.sin(Date.now() / 530 + phase * 2) * amp * 0.35) * 10) / 10;

export function demoNodes(): MachineNode[] {
  return [
    {
      nodeId: "studio-win32",
      displayName: "Studio-PC",
      hostname: "Studio-PC",
      osPlatform: "win32",
      arch: "x64",
      online: true,
      lastHeartbeatAt: ago(2),
      tags: ["windows", "workstation"],
      adapters: [
        { type: "antigravity", displayName: "Antigravity", installed: true, running: true, capabilities: { l1Watch: true, l2Dispatch: true, l2Approve: false, l2Abort: false, l2FocusWindow: false } },
        { type: "dsh", displayName: "DeepSeek Harness (DSH)", installed: true, running: true, capabilities: { l1Watch: true, l2Dispatch: true, l2Approve: false, l2Abort: true, l2FocusWindow: false } },
        { type: "codex", displayName: "Codex", installed: true, running: false, capabilities: { l1Watch: true, l2Dispatch: false, l2Approve: false, l2Abort: true, l2FocusWindow: false } },
        { type: "workbuddy", displayName: "WorkBuddy", installed: true, running: false, capabilities: { l1Watch: true, l2Dispatch: false, l2Approve: false, l2Abort: false, l2FocusWindow: false } },
      ],
      sessions: [
        { sessionId: "demo-agy-1", nodeId: "studio-win32", adapterType: "antigravity", title: "重构 Kivo 控制台界面", state: "running", updatedAt: ago(3), currentStep: "编辑文件 · AgentDetail.tsx", currentTool: "edit_file", tokPerSec: wobble(104, 18, 0), model: "claude-opus-5-5-high", progress: { done: 3, total: 7 }, outputTokens: 182_400, workspacePath: "D:\\Kivo", usage: [{ at: Date.now() - 120_000, input: 14_200, cache: 310_000, output: 6_800, model: "claude-opus-5-5-high", speed: 102.4 }] },
        { sessionId: "demo-agy-2", outputTokens: 10200, workspacePath: "D:\\Kivo", nodeId: "studio-win32", adapterType: "antigravity", title: "调研 Codex 订阅接入方式", state: "idle", updatedAt: ago(3600 * 3), currentStep: "整理调研结论", model: "gemini-4-neon-xhigh", progress: { done: 4, total: 4 }, usage: [{ at: Date.now() - 1800_000, input: 9_400, cache: 245_000, output: 10_200, model: "gemini-4-neon-xhigh", speed: 88.5 }] },
        { sessionId: "demo-dsh-1", outputTokens: 51600, nodeId: "studio-win32", adapterType: "dsh", title: "B 站最新视频自动化测试", state: "running", updatedAt: ago(6), currentStep: "cua · getAccessibilityTree", currentTool: "cua", tokPerSec: wobble(41, 9, 1.3), model: "deepseek-v4", workspacePath: "D:\\dsh\\home", usage: [{ at: Date.now() - 300_000, input: 18_000, cache: 92_000, output: 5_400, model: "deepseek-v4", speed: 44.2 }] },
        { sessionId: "demo-cdx-1", outputTokens: 32400, workspacePath: "D:\\Kivo", nodeId: "studio-win32", adapterType: "codex", title: "修复 sqlite 迁移脚本", state: "idle", updatedAt: ago(5400), currentStep: "本轮任务完成", model: "gpt-6.3-astra", usage: [{ at: Date.now() - 3200_000, input: 11_500, cache: 184_000, output: 7_200, model: "gpt-6.3-astra", speed: 79.1 }] },
        { sessionId: "demo-wb-1", nodeId: "studio-win32", adapterType: "workbuddy", title: "WorkBuddy · 季度报告", state: "waiting_approval", updatedAt: ago(40), currentStep: "导出季度报告到桌面", workspacePath: "C:\\Users\\kivo\\Documents" },
      ],
      pendingApprovals: [
        { approvalId: "demo-apr-1", nodeId: "studio-win32", adapterType: "workbuddy", sessionId: "demo-wb-1", actionClass: "modify_files", title: "WorkBuddy 请求写入桌面目录", detail: "将生成的《2026 Q4 季度报告.xlsx》写入 C:\\Users\\kivo\\Desktop", createdAt: ago(40), expiresAt: new Date(Date.now() + 140_000).toISOString(), status: "pending" },
      ],
    },
    {
      nodeId: "macbook-air",
      displayName: "MacBook-Air",
      hostname: "MacBook-Air",
      osPlatform: "darwin",
      arch: "arm64",
      online: true,
      lastHeartbeatAt: ago(5),
      tags: ["laptop"],
      adapters: [
        { type: "codex", displayName: "Codex", installed: true, running: true, capabilities: { l1Watch: true, l2Dispatch: true, l2Approve: false, l2Abort: true, l2FocusWindow: false } },
      ],
      sessions: [
        { sessionId: "demo-cdx-2", outputTokens: 99400, workspacePath: "/Users/studio/Projects/Kivo", nodeId: "macbook-air", adapterType: "codex", title: "为实验脚本补单元测试", state: "thinking", updatedAt: ago(4), currentStep: "推理：分析失败的断言", currentTool: "reasoning", tokPerSec: wobble(66, 14, 2.1), model: "gpt-6.3-astra", progress: { done: 1, total: 4 } },
      ],
      pendingApprovals: [],
    },
    {
      nodeId: "lab-gpu",
      displayName: "lab-gpu",
      hostname: "lab-gpu",
      osPlatform: "linux",
      arch: "x64",
      online: false,
      lastHeartbeatAt: ago(3600 * 20),
      tags: ["server", "gpu"],
      adapters: [
        { type: "dsh", displayName: "DeepSeek Harness (DSH)", installed: true, running: false, capabilities: { l1Watch: true, l2Dispatch: true, l2Approve: false, l2Abort: true, l2FocusWindow: false } },
      ],
      sessions: [],
      pendingApprovals: [],
    },
  ];
}

const AGY_PLAN: PlanItem[] = [
  { title: "解析各 Agent 本地日志", status: "done" },
  { title: "暴露会话详情 API", status: "done" },
  { title: "设计 Kivo 机器人形象", status: "done" },
  { title: "搭建 Agent 工作室控制台", status: "in_progress" },
  { title: "Dot 风格弹出卡片与通话", status: "pending" },
  { title: "重做悬浮桌宠与窗口", status: "pending" },
  { title: "构建、截图验证并推送", status: "pending" },
];

function steps(defs: Array<Omit<TimelineStep, "id" | "startedAt"> & { at: number }>): TimelineStep[] {
  return defs.map((d, i) => ({ ...d, id: `demo-${i}`, startedAt: ago(d.at) }));
}

export function demoQuota(adapterType: string): AgentQuota {
  const inHours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
  const now = new Date().toISOString();
  switch (adapterType) {
    case "antigravity":
      return {
        adapterType,
        plan: "Pro",
        account: "you@example.com",
        updatedAt: now,
        source: "demo",
        items: [
          { label: "Claude Opus 5.5 (High / Medium)", remainingFraction: 0.41, resetAt: inHours(3.2) },
          { label: "Gemini 4 Neon (XHigh / High / Low)", remainingFraction: 0.86, resetAt: inHours(3.2) },
          { label: "Gemini Flash", remainingFraction: 1, resetAt: inHours(3.2) },
          { label: "Prompt Credits", remaining: 420, total: 500, remainingFraction: 0.84, unit: "credits" },
        ],
      };
    case "codex":
      return {
        adapterType,
        plan: "PRO",
        updatedAt: now,
        source: "demo",
        note: "来自最近一次 Codex 会话上报的速率限制",
        items: [
          { label: "5 小时额度", remainingFraction: 0.62, resetAt: inHours(1.6), note: "已用 38%" },
          { label: "每周额度", remainingFraction: 0.95, resetAt: inHours(98), note: "已用 5%" },
        ],
      };
    case "dsh":
      return { adapterType, plan: "DeepSeek API", updatedAt: now, source: "demo", items: [{ label: "账户余额 (CNY)", remaining: 48.6, unit: "¥", note: "充值 40.00 · 赠送 8.60" }] };
    default:
      return { adapterType, items: [], updatedAt: now, source: "demo", note: "WorkBuddy 暂未在本地公开额度信息，可在 WorkBuddy 客户端内查看。" };
  }
}

export function demoDetail(nodeId: string, adapterType: string, sessionId: string): SessionDetail | null {
  const node = demoNodes().find((n) => n.nodeId === nodeId);
  const session = node?.sessions.find((s) => s.sessionId === sessionId && s.adapterType === adapterType);
  if (!session) return null;
  const tps = session.tokPerSec ?? 0;
  const history = Array.from({ length: 28 }, (_, i) => Math.max(8, Math.round((tps || 60) + Math.sin(i / 2.2) * 22 + Math.cos(i * 1.7) * 9)));
  if (tps) history.push(tps);

  let timeline: TimelineStep[];
  let plan: PlanItem[] = [];
  let subagents: SessionDetail["subagents"] = undefined;
  if (adapterType === "antigravity" && session.state === "running") {
    plan = AGY_PLAN;
    subagents = [
      { id: "sub-ui", role: "前端重构", type: "self", state: "running", task: "编辑 AgentDetail.tsx 与时间线样式", currentTool: "edit_file", startedAt: ago(180), updatedAt: ago(2) },
      { id: "sub-test", role: "单测验证", type: "self", state: "running", task: "npm test --workspace=@kivo/daemon", currentTool: "run_command", startedAt: ago(110), updatedAt: ago(4) },
      { id: "sub-browser", role: "界面巡检", type: "browser", state: "running", task: "截图检查派发页与工位排版", currentTool: "browser", startedAt: ago(65), updatedAt: ago(3) },
      { id: "sub-research", role: "代码调研", type: "research", state: "done", task: "梳理 Codex CLI 本地启动参数", currentTool: "search_web", startedAt: ago(420), updatedAt: ago(210) },
    ];
    timeline = steps([
      { kind: "user", title: "用户指令", detail: "把控制台做成 Agent 工作室：左侧 Agent 列表，点进去看任务进度和 tok 速度", status: "done", at: 1260 },
      { kind: "phase", title: "Parsing real agent steps and tok/s", status: "done", at: 1180 },
      { kind: "tool", tool: "run_command", title: "Inspect agent log schemas", detail: "Get-Content transcript.jsonl -Tail 6 | ConvertFrom-Json", status: "done", at: 1150, durationMs: 4200, outputTokens: 2310, tokPerSec: 96.4 },
      { kind: "tool", tool: "write_file", title: "写入文件 · transcript.ts", detail: "D:\\Kivo\\packages\\adapters\\antigravity\\src\\transcript.ts", status: "done", at: 980, durationMs: 1800, outputTokens: 6120, tokPerSec: 112.8 },
      { kind: "tool", tool: "run_command", title: "Build backend and verify real step parsing", detail: "npm run build --workspace=@kivo/daemon", status: "done", at: 760, durationMs: 31_000 },
      { kind: "phase", title: "Building Agent Studio console UI", status: "done", at: 420 },
      { kind: "tool", tool: "write_file", title: "写入文件 · KivoBot.tsx", detail: "D:\\Kivo\\apps\\desktop-pet\\web\\src\\components\\KivoBot.tsx", status: "done", at: 300, durationMs: 2100, outputTokens: 8840, tokPerSec: 108.1 },
      { kind: "tool", tool: "write_file", title: "写入文件 · Sidebar.tsx", detail: "D:\\Kivo\\apps\\desktop-pet\\web\\src\\components\\Sidebar.tsx", status: "done", at: 140, durationMs: 1600, outputTokens: 4200, tokPerSec: 101.2 },
      { kind: "tool", tool: "edit_file", title: session.currentStep ?? "编辑文件", detail: "D:\\Kivo\\apps\\desktop-pet\\web\\src\\pages\\AgentDetail.tsx", status: "running", at: 3, outputTokens: 3120, tokPerSec: tps },
    ]);
  } else if (adapterType === "dsh") {
    timeline = steps([
      { kind: "user", title: "用户指令", detail: "打开 Edge 搜索迷弟并播放最新视频", status: "done", at: 300 },
      { kind: "tool", tool: "cua", title: "cua · findApps", detail: '{"query":"Edge"}', status: "done", at: 280, durationMs: 1200 },
      { kind: "tool", tool: "cua", title: "cua · getApp", detail: '{"selector":"MSEdge"}', status: "done", at: 250, durationMs: 9800 },
      { kind: "tool", tool: "cua", title: "cua · invoke", detail: "哔哩哔哩 收藏夹", status: "done", at: 190, durationMs: 18_000 },
      { kind: "tool", tool: "cua", title: "cua · setValue", detail: "搜索框 = 迷弟", status: "done", at: 120, durationMs: 2300 },
      { kind: "tool", tool: "cua", title: session.currentStep ?? "cua", detail: '{"maxElements":1200}', status: "running", at: 6 },
    ]);
  } else {
    timeline = steps([
      { kind: "user", title: "用户指令", detail: session.title, status: "done", at: 900 },
      { kind: "thinking", title: "推理", detail: "梳理需求与现有代码结构", status: "done", at: 860 },
      { kind: "tool", tool: "shell", title: "执行命令", detail: "npm test -- --run", status: session.state === "running" || session.state === "thinking" ? "running" : "done", at: 20 },
    ]);
  }

  return {
    sessionId,
    nodeId,
    adapterType,
    title: session.title,
    state: session.state,
    workspacePath: session.workspacePath,
    currentStep: session.currentStep,
    plan,
    steps: timeline,
    subagents,
    metrics: {
      outputTokens: session.outputTokens ?? 48_200,
      inputTokens: 1_203_000,
      cacheReadTokens: 22_600_000,
      lastTokPerSec: tps || undefined,
      avgTokPerSec: tps ? Math.round(tps * 0.82) : 58,
      peakTokPerSec: Math.max(...history),
      tokPerSecHistory: history,
      stepCount: timeline.length,
      toolCalls: timeline.filter((s) => s.kind === "tool").length,
      durationSec: 1260,
      model: session.model,
    },
    updatedAt: session.updatedAt,
    source: "demo",
  };
}
