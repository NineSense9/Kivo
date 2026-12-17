import type { AgentState } from "./types";
import type { PixelActivity } from "../components/pixel/sprites";
import type { BotMood } from "../components/KivoBot";

const RULES: Array<{ test: RegExp; activity: PixelActivity }> = [
  { test: /write_file|edit_file|apply_patch|patch|写入|编辑|修改文件|replace|create_file|multi_edit/i, activity: "typing" },
  { test: /run_command|shell|exec|terminal|执行命令|npm|pnpm|yarn|git |build|test|compile|powershell|bash|cmd/i, activity: "terminal" },
  { test: /cua|mcp|browser|computer|click|invoke|getapp|screenshot|accessibility|操控|桌面|浏览器|desktop|mouse|keyboard/i, activity: "operating" },
  { test: /search_web|web_search|search|搜索|fetch|query|google|crawl|scrape/i, activity: "searching" },
  { test: /read_file|view|cat |grep|list_dir|ls |读取|阅读|open_file|find_file|glob/i, activity: "reading" },
  { test: /reason|推理|think|分析|plan|计划/i, activity: "thinking" },
  { test: /message|回复|reply|chat|send_message|对话/i, activity: "chatting" },
];

/** Decide which pixel animation fits what an agent is doing right now. */
export function activityFor(
  state: AgentState,
  opts: { tool?: string; step?: string; lastActivityMs?: number } = {}
): PixelActivity {
  switch (state) {
    case "waiting_approval":
      return "waiting";
    case "error":
      return "error";
    case "done":
      return "done";
    case "offline":
      return "offline";
    case "paused":
      return "paused";
    case "thinking":
      return "thinking";
    case "idle":
      if (opts.lastActivityMs !== undefined && Date.now() - opts.lastActivityMs > 30 * 60_000) return "sleeping";
      return "idle";
    case "running": {
      const hay = `${opts.tool ?? ""} ${opts.step ?? ""}`;
      for (const r of RULES) if (r.test.test(hay)) return r.activity;
      return "typing";
    }
  }
}

export function activityForMood(mood: BotMood): PixelActivity {
  switch (mood) {
    case "running":
      return "operating";
    case "waiting_approval":
      return "waiting";
    case "speaking":
      return "talking";
    default:
      return mood as PixelActivity;
  }
}
