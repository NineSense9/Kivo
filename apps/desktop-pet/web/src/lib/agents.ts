import type { AgentState } from "./types";
import type { BotMood } from "../components/KivoBot";

export interface AgentMeta {
  type: string;
  name: string;
  short: string;
  vendor: string;
  accent: string;
  blurb: string;
}

const KNOWN: Record<string, AgentMeta> = {
  antigravity: {
    type: "antigravity",
    name: "Antigravity",
    short: "AGY",
    vendor: "Google",
    accent: "#b49cff",
    blurb: "Agent 优先的 IDE，擅长多步骤工程任务",
  },
  dsh: {
    type: "dsh",
    name: "DeepSeek Harness",
    short: "DSH",
    vendor: "DeepSeek",
    accent: "#6b93ff",
    blurb: "插件化 Agent 运行时，可操作桌面与终端",
  },
  codex: {
    type: "codex",
    name: "Codex",
    short: "CDX",
    vendor: "OpenAI",
    accent: "#e9edf5",
    blurb: "沙箱化编码 Agent，适合快速执行",
  },
  workbuddy: {
    type: "workbuddy",
    name: "WorkBuddy",
    short: "WB",
    vendor: "腾讯",
    accent: "#3fd6b5",
    blurb: "办公自动化工作台，处理文档与表格",
  },
  "claude-code": {
    type: "claude-code",
    name: "Claude Code",
    short: "CC",
    vendor: "Anthropic",
    accent: "#d97757",
    blurb: "终端自主编程 Agent，擅长复杂代码库重构与并行子任务",
  },
  cursor: {
    type: "cursor",
    name: "Cursor",
    short: "CUR",
    vendor: "Anysphere",
    accent: "#38bdf8",
    blurb: "AI 原生代码编辑器，支持多文件 Composer 与后台 Agent",
  },
  cua: {
    type: "cua",
    name: "桌面操作",
    short: "CUA",
    vendor: "Kivo 内置",
    accent: "#f59e0b",
    blurb: "Kivo 内置的受控 Windows UIA 桌面操作能力",
  },
};

export const AGENT_ORDER = ["antigravity", "dsh", "codex", "workbuddy"];
export const ALL_KNOWN_AGENTS = ["antigravity", "dsh", "codex", "workbuddy", "claude-code", "cursor"];

export function agentMeta(type: string): AgentMeta {
  return (
    KNOWN[type] ?? {
      type,
      name: type,
      short: type.slice(0, 3).toUpperCase(),
      vendor: "自定义",
      accent: "#94a3b8",
      blurb: "通过 Kivo Adapter 协议接入",
    }
  );
}

export const STATE_META: Record<AgentState, { label: string; tone: string }> = {
  running: { label: "执行中", tone: "run" },
  thinking: { label: "思考中", tone: "think" },
  waiting_approval: { label: "等待审批", tone: "warn" },
  error: { label: "出错", tone: "err" },
  done: { label: "已完成", tone: "ok" },
  paused: { label: "已暂停", tone: "muted" },
  idle: { label: "空闲", tone: "idle" },
  offline: { label: "离线", tone: "muted" },
};

export function moodFor(state: AgentState, lastActivityMs?: number): BotMood {
  if (state === "idle" && lastActivityMs !== undefined && Date.now() - lastActivityMs > 30 * 60_000) {
    return "sleeping";
  }
  return state;
}

export const PRIORITY: Record<AgentState, number> = {
  waiting_approval: 70,
  error: 60,
  running: 50,
  thinking: 40,
  paused: 30,
  done: 20,
  idle: 10,
  offline: 0,
};
