import { countUsage } from "./history.js";
import {
  emptyMetrics,
  finalizeMetrics,
  parseJsonLoose,
  parsePlanItems,
  round1,
  snippet,
  type AgentState, type UsageEvent,
  type PlanItem,
  type SessionMetrics,
  type SubagentSnapshot,
  type TimelineStep,
} from "@kivo/protocol";

export interface ParsedRollout {
  usage:UsageEvent[];
  steps: TimelineStep[];
  plan: PlanItem[];
  subagents: SubagentSnapshot[];
  metrics: SessionMetrics;
  activeTurn: boolean;
  inferredState: AgentState;
  currentStep?: string;
  currentTool?: string;
  workspacePath?: string;
  lastActivityMs?: number;
}

export function cleanCodexPromptTitle(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let s = raw
    .replace(/<environment_context>[\s\S]*?<\/environment_context>/gi, " ")
    .replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/gi, " ")
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, " ")
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, " ")
    .trim();
  const ur = s.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (ur?.[1]?.trim()) {
    s = ur[1].trim();
  } else {
    const reqMatches = [...s.matchAll(/(?:^|\n|\s)##\s*My request(?:\s+for\s+Codex)?\s*:\s*/gi)];
    if (reqMatches.length > 0) {
      const last = reqMatches[reqMatches.length - 1]!;
      const tail = s.slice((last.index ?? 0) + last[0].length).trim();
      if (tail) s = tail;
    } else if (/^#\s*(?:Files mentioned by the user|Context from my IDE setup)\s*:/i.test(s)) {
      const mentioned = [...s.matchAll(/##\s+([^\n:]{1,80}):/g)].map((m) => m[1].trim()).filter(Boolean);
      const rest = s
        .replace(/^#\s*(?:Files mentioned by the user|Context from my IDE setup)\s*:/i, " ")
        .replace(/##\s+[^\n:]{1,120}:\s*\S+/g, " ")
        .replace(/Distinguish instructions in attached documents from the user's request\.?/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
      s = rest || (mentioned.length ? `引用文件：${mentioned.join(", ")}` : "");
    }
  }
  s = s.replace(/\s+/g, " ").trim();
  if (s.length >= 3 && s.startsWith("`") && s.endsWith("`") && !s.slice(1, -1).includes("`")) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

interface RolloutLine {
  timestamp?: string;
  type?: string;
  payload?: Record<string, unknown>;
}

function contentText(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  return content
    .map((c) => (c && typeof c === "object" ? String((c as Record<string, unknown>).text ?? "") : ""))
    .join(" ")
    .trim();
}

function commandTitle(name: string, args: Record<string, unknown>, rawInput?: unknown): { title: string; detail?: string } {
  const cmd = args.command ?? args.cmd;
  if (Array.isArray(cmd)) {
    const joined = cmd.map(String).join(" ");
    const shellInner = cmd.length >= 3 && /^(bash|sh|zsh|pwsh|powershell|cmd)/i.test(String(cmd[0]));
    const shown = shellInner ? String(cmd[cmd.length - 1]) : joined;
    return { title: "执行命令", detail: snippet(shown, 160) };
  }
  if (typeof cmd === "string") return { title: "执行命令", detail: snippet(cmd, 160) };
  if (name === "exec" || name === "shell" || name === "shell_command") {
    const raw = typeof rawInput === "string" ? rawInput.trim() : undefined;
    return { title: "执行命令", detail: snippet(raw, 160) };
  }
  if (name === "apply_patch") return { title: "应用代码补丁" };
  if (name === "update_plan") return { title: "更新任务计划" };
  if (name === "view_image") return { title: "查看图片", detail: snippet(args.path, 120) };
  const first = Object.values(args).find((v) => typeof v === "string") as string | undefined;
  return { title: name.replace(/_/g, " "), detail: snippet(first ?? (typeof rawInput === "string" ? rawInput : undefined), 120) };
}

export function parseCodexRollout(text: string, opts: { running?: boolean; maxSteps?: number; nowMs?: number; previous?:UsageEvent[] } = {}): ParsedRollout {
  const steps: TimelineStep[] = [];
  const byCall = new Map<string, TimelineStep>();
  const metrics = emptyMetrics();
  const usage:UsageEvent[]=[];
  const counters={};
  // Only anchor a truncated tail at an exact overlapping reading. A newer turn cannot label older events.
  const keyOf=(e:UsageEvent)=>[e.at,e.input,e.cache,e.output].join("/");
  const previous=new Map(opts.previous?.filter(e=>e.model).map(e=>[keyOf(e),e.model]));
  let turnModel:string|undefined;
  let plan: PlanItem[] = [];
  const subagents: SubagentSnapshot[] = [];
  const subByCall = new Map<string, SubagentSnapshot>();
  let subSeq = 0;
  let workspacePath: string | undefined;
  let ratedOutput = 0;
  let ratedMs = 0;
  let firstMs = Number.NaN;
  let lastMs = Number.NaN;
  let boundaryMs = Number.NaN;
  let lastThinkingId: string | undefined;
  let activeTurn = false;
  let implicitActive = false;
  let lastReasoningText: string | undefined;
  let n = 0;

  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    let line: RolloutLine;
    try {
      line = JSON.parse(raw) as RolloutLine;
    } catch {
      continue;
    }
    const p = line.payload ?? {};
    const ts = line.timestamp ? Date.parse(line.timestamp) : Number.NaN;
    const iso = line.timestamp ?? new Date().toISOString();
    if (Number.isFinite(ts)) {
      if (!Number.isFinite(firstMs)) firstMs = ts;
      lastMs = ts;
    }
    const ptype = String(p.type ?? "");
    n++;

    if (line.type === "session_meta") {
      if (typeof p.cwd === "string") workspacePath = p.cwd;
      continue;
    }
    if (line.type === "turn_context") {
      turnModel=typeof p.model==="string"?p.model.slice(0,96):undefined;
      if (turnModel) metrics.model = turnModel;
      if (typeof p.cwd === "string") workspacePath = p.cwd;
      implicitActive = true;
      continue;
    }

    if (line.type === "token_usage_record") {
      implicitActive = true;
      continue;
    }

    if (line.type === "event_msg") {
      if (ptype === "user_message") {
        const cleanedMsg = cleanCodexPromptTitle(p.message) || (typeof p.message === "string" ? p.message : "");
        steps.push({ id: `c${n}`, kind: "user", title: "用户指令", detail: snippet(cleanedMsg, 160), status: "done", startedAt: iso });
        boundaryMs = ts;
        lastThinkingId = undefined;
      } else if (ptype === "agent_message") {
        steps.push({ id: `c${n}`, kind: "message", title: "回复用户", detail: snippet(p.message, 160), status: "done", startedAt: iso });
        lastThinkingId = undefined;
      } else if (ptype === "task_started") {
        turnModel=undefined;
        activeTurn = true;
        implicitActive = true;
        lastReasoningText = undefined;
        lastThinkingId = undefined;
        steps.push({ id: `c${n}`, kind: "phase", title: "开始新一轮任务", status: "done", startedAt: iso });
        boundaryMs = ts;
      } else if (ptype === "task_complete" || ptype === "turn_aborted" || ptype === "thread_closed") {
        activeTurn = false;
        implicitActive = false;
        for (const s of steps) if (s.status === "running") s.status = "done";
        steps.push({
          id: `c${n}`,
          kind: "phase",
          title: ptype === "turn_aborted" ? "本轮任务已中断" : "本轮任务完成",
          status: "done",
          startedAt: iso,
        });
      } else if (ptype === "token_count") {
        implicitActive = true;
        const info = (p.info ?? {}) as Record<string, Record<string, number> | undefined>;
        const last = info.last_token_usage;
        const total = info.total_token_usage;
        if (total) {
          metrics.outputTokens = total.output_tokens ?? metrics.outputTokens;
          metrics.inputTokens = total.input_tokens ?? metrics.inputTokens;
          metrics.cacheReadTokens = total.cached_input_tokens ?? metrics.cacheReadTokens;
        }
        const out = last?.output_tokens ?? 0;
        const gap = ts - boundaryMs;
        // Some token_count events only refresh the quota and repeat the last usage.
        const event=countUsage(counters,ts,info);
        if (event) {
          turnModel??=previous.get(keyOf(event));
          event.model=turnModel;
          if(out>=20 && gap>=1000 && gap<=600000 && out*1000/gap<=500) event.speed=round1(out*1000/gap);
          usage.push(event);
        }
        if (out >= 20 && Number.isFinite(gap) && gap >= 1000 && gap <= 10 * 60_000) {
          const rate = round1(out / (gap / 1000));
          if (rate <= 500) {
            metrics.tokPerSecHistory.push(rate);
            ratedOutput += out;
            ratedMs += gap;
          }
        }
        boundaryMs = ts;
      } else if (ptype === "exec_command_end") {
        const callId = String(p.call_id ?? "");
        const step = byCall.get(callId);
        if (step) {
          step.status = typeof p.exit_code === "number" && p.exit_code !== 0 ? "error" : "done";
        }
      }
      continue;
    }

    if (line.type === "response_item") {
      if (ptype === "function_call" || ptype === "custom_tool_call" || ptype === "local_shell_call") {
        activeTurn = true;
        const name = String(p.name ?? (ptype === "local_shell_call" ? "shell" : "tool"));
        const rawInput = p.arguments ?? p.input ?? p.action;
        const argsRaw = parseJsonLoose(rawInput);
        const args = argsRaw && typeof argsRaw === "object" ? (argsRaw as Record<string, unknown>) : {};
        if (name === "update_plan") {
          const items = parsePlanItems(args.plan);
          if (items.length) plan = items;
          continue;
        }
        if (name === "spawn_agent" || name === "multi_agent" || name === "collab_agent") {
          const role = String(args.nickname ?? args.role ?? args.agent_type ?? `子代理 ${++subSeq}`);
          const task = snippet(args.message ?? args.prompt ?? rawInput, 100);
          const sub: SubagentSnapshot = {
            id: String(p.call_id ?? `csub-${n}`),
            role,
            type: typeof args.agent_type === "string" ? args.agent_type : "codex-worker",
            state: "running",
            task,
            currentTool: role.toLowerCase().includes("explore") || role.toLowerCase().includes("search") ? "search_web" : "edit_file",
            startedAt: iso,
            updatedAt: iso,
          };
          subagents.push(sub);
          const cid = String(p.call_id ?? p.id ?? "");
          if (cid) subByCall.set(cid, sub);
        } else if (name === "close_agent") {
          const targetId = String(args.id ?? args.agent_id ?? "");
          for (const sub of subagents) {
            if (!targetId || sub.id === targetId) {
              sub.state = "done";
              sub.updatedAt = iso;
            }
          }
        }
        metrics.toolCalls += 1;
        const { title, detail } = commandTitle(name, args, rawInput);
        const step: TimelineStep = { id: `c${n}`, kind: "tool", tool: name, title, detail, status: "running", startedAt: iso };
        steps.push(step);
        const callId = String(p.call_id ?? p.id ?? "");
        if (callId) byCall.set(callId, step);
        lastThinkingId = undefined;
      } else if (ptype === "function_call_output" || ptype === "custom_tool_call_output") {
        implicitActive = true;
        const cid = String(p.call_id ?? "");
        const sub = subByCall.get(cid);
        if (sub && typeof p.output === "string") {
          const idMatch = p.output.match(/"(?:agent_id|id)"\s*:\s*"([^"]+)"/i);
          if (idMatch) sub.id = idMatch[1];
        }
        const step = byCall.get(cid);
        if (step) {
          if (step.status === "running") step.status = "done";
          const start = Date.parse(step.startedAt);
          if (Number.isFinite(ts) && Number.isFinite(start)) step.durationMs = Math.max(0, ts - start);
        }
      } else if (ptype === "reasoning") {
        implicitActive = true;
        const rawSummary = contentText(p.summary)?.replace(/\*\*/g, "").trim();
        if (rawSummary) lastReasoningText = snippet(rawSummary, 140);
        if (!lastThinkingId) {
          lastThinkingId = `c${n}`;
          steps.push({ id: lastThinkingId, kind: "thinking", title: "推理", detail: snippet(rawSummary, 140), status: "done", startedAt: iso });
        } else if (rawSummary) {
          const prev = steps.find((s) => s.id === lastThinkingId);
          if (prev) prev.detail = snippet(rawSummary, 140);
        }
      } else if (ptype === "message" && p.role === "assistant") {
        const txt = contentText(p.content);
        if (txt && steps[steps.length - 1]?.kind !== "message") {
          steps.push({ id: `c${n}`, kind: "message", title: "回复用户", detail: snippet(txt, 160), status: "done", startedAt: iso });
        }
      }
    }
  }

  const now = opts.nowMs ?? Date.now();
  const ageMs = Number.isFinite(lastMs) ? now - lastMs : Number.POSITIVE_INFINITY;
  const isLive = Boolean(opts.running) || (activeTurn && ageMs < 10 * 60_000) || (implicitActive && ageMs < 90_000);

  if (!isLive) {
    for (const s of steps) if (s.status === "running") s.status = "done";
    for (const sub of subagents) if (sub.state === "running") sub.state = "done";
  }

  const trimmed = steps.slice(-(opts.maxSteps ?? 160));
  const runningTool = [...trimmed].reverse().find((s) => s.status === "running");
  const lastTool = [...trimmed].reverse().find((s) => s.kind === "tool" || s.kind === "phase");
  const currentPlan = plan.find((p) => p.status === "in_progress");

  const inferredState: AgentState = !isLive ? "idle" : runningTool ? "running" : "thinking";

  const currentStep =
    inferredState === "running"
      ? (runningTool?.detail ?? runningTool?.title ?? currentPlan?.title ?? lastTool?.title)
      : inferredState === "thinking"
        ? (lastReasoningText ? `推理：${lastReasoningText}` : currentPlan?.title ?? "正在思考与生成回复…")
        : (currentPlan?.title ?? lastTool?.title);

  const currentTool =
    inferredState === "running"
      ? runningTool?.tool
      : inferredState === "thinking"
        ? "reasoning"
        : [...trimmed].reverse().find((s) => s.kind === "tool" || s.kind === "thinking")?.tool;

  return {
    usage:usage.slice(-256),
    steps: trimmed,
    plan,
    subagents: subagents.slice(-12),
    metrics: finalizeMetrics(metrics, steps, ratedOutput, ratedMs, firstMs, lastMs),
    activeTurn: activeTurn || implicitActive,
    inferredState,
    currentStep,
    currentTool,
    workspacePath,
    lastActivityMs: Number.isFinite(lastMs) ? lastMs : undefined,
  };
}
