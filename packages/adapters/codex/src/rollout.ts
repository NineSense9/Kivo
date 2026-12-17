import {
  emptyMetrics,
  finalizeMetrics,
  parseJsonLoose,
  parsePlanItems,
  round1,
  snippet,
  type PlanItem,
  type SessionMetrics,
  type TimelineStep,
} from "@kivo/protocol";

export interface ParsedRollout {
  steps: TimelineStep[];
  plan: PlanItem[];
  metrics: SessionMetrics;
  currentStep?: string;
  currentTool?: string;
  workspacePath?: string;
  lastActivityMs?: number;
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

function commandTitle(name: string, args: Record<string, unknown>): { title: string; detail?: string } {
  const cmd = args.command ?? args.cmd;
  if (Array.isArray(cmd)) {
    const joined = cmd.map(String).join(" ");
    const shellInner = cmd.length >= 3 && /^(bash|sh|zsh|pwsh|powershell|cmd)/i.test(String(cmd[0]));
    const shown = shellInner ? String(cmd[cmd.length - 1]) : joined;
    return { title: "执行命令", detail: snippet(shown, 160) };
  }
  if (typeof cmd === "string") return { title: "执行命令", detail: snippet(cmd, 160) };
  if (name === "apply_patch") return { title: "应用代码补丁" };
  if (name === "update_plan") return { title: "更新任务计划" };
  if (name === "view_image") return { title: "查看图片", detail: snippet(args.path, 120) };
  const first = Object.values(args).find((v) => typeof v === "string") as string | undefined;
  return { title: name.replace(/_/g, " "), detail: snippet(first, 120) };
}

export function parseCodexRollout(text: string, opts: { running: boolean; maxSteps?: number }): ParsedRollout {
  const steps: TimelineStep[] = [];
  const byCall = new Map<string, TimelineStep>();
  const metrics = emptyMetrics();
  let plan: PlanItem[] = [];
  let workspacePath: string | undefined;
  let ratedOutput = 0;
  let ratedMs = 0;
  let firstMs = Number.NaN;
  let lastMs = Number.NaN;
  let boundaryMs = Number.NaN;
  let lastThinkingId: string | undefined;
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
      if (typeof p.model === "string") metrics.model = p.model;
      if (typeof p.cwd === "string") workspacePath = p.cwd;
      continue;
    }

    if (line.type === "event_msg") {
      if (ptype === "user_message") {
        steps.push({ id: `c${n}`, kind: "user", title: "用户指令", detail: snippet(p.message, 160), status: "done", startedAt: iso });
        boundaryMs = ts;
        lastThinkingId = undefined;
      } else if (ptype === "agent_message") {
        steps.push({ id: `c${n}`, kind: "message", title: "回复用户", detail: snippet(p.message, 160), status: "done", startedAt: iso });
        lastThinkingId = undefined;
      } else if (ptype === "task_started") {
        steps.push({ id: `c${n}`, kind: "phase", title: "开始新一轮任务", status: "done", startedAt: iso });
        boundaryMs = ts;
      } else if (ptype === "task_complete") {
        steps.push({ id: `c${n}`, kind: "phase", title: "本轮任务完成", status: "done", startedAt: iso });
      } else if (ptype === "token_count") {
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
        if (step && typeof p.exit_code === "number" && p.exit_code !== 0) step.status = "error";
      }
      continue;
    }

    if (line.type === "response_item") {
      if (ptype === "function_call" || ptype === "custom_tool_call" || ptype === "local_shell_call") {
        const name = String(p.name ?? (ptype === "local_shell_call" ? "shell" : "tool"));
        const argsRaw = parseJsonLoose(p.arguments ?? p.input ?? p.action);
        const args = argsRaw && typeof argsRaw === "object" ? (argsRaw as Record<string, unknown>) : {};
        if (name === "update_plan") {
          const items = parsePlanItems(args.plan);
          if (items.length) plan = items;
          continue;
        }
        metrics.toolCalls += 1;
        const { title, detail } = commandTitle(name, args);
        const step: TimelineStep = { id: `c${n}`, kind: "tool", tool: name, title, detail, status: "running", startedAt: iso };
        steps.push(step);
        const callId = String(p.call_id ?? p.id ?? "");
        if (callId) byCall.set(callId, step);
        lastThinkingId = undefined;
      } else if (ptype === "function_call_output" || ptype === "custom_tool_call_output") {
        const step = byCall.get(String(p.call_id ?? ""));
        if (step) {
          if (step.status === "running") step.status = "done";
          const start = Date.parse(step.startedAt);
          if (Number.isFinite(ts) && Number.isFinite(start)) step.durationMs = Math.max(0, ts - start);
        }
      } else if (ptype === "reasoning") {
        if (!lastThinkingId) {
          lastThinkingId = `c${n}`;
          const summary = contentText(p.summary);
          steps.push({ id: lastThinkingId, kind: "thinking", title: "推理", detail: snippet(summary, 140), status: "done", startedAt: iso });
        }
      } else if (ptype === "message" && p.role === "assistant") {
        // agent_message events already cover visible replies
      }
    }
  }

  if (!opts.running) {
    for (const s of steps) if (s.status === "running") s.status = "done";
  }
  const trimmed = steps.slice(-(opts.maxSteps ?? 160));
  const running = [...trimmed].reverse().find((s) => s.status === "running");
  const lastTool = [...trimmed].reverse().find((s) => s.kind === "tool" || s.kind === "phase");
  const currentPlan = plan.find((p) => p.status === "in_progress");

  return {
    steps: trimmed,
    plan,
    metrics: finalizeMetrics(metrics, steps, ratedOutput, ratedMs, firstMs, lastMs),
    currentStep: opts.running
      ? (running?.detail ?? running?.title ?? currentPlan?.title ?? lastTool?.title)
      : (currentPlan?.title ?? lastTool?.title),
    currentTool: (running ?? [...trimmed].reverse().find((s) => s.kind === "tool" || s.kind === "thinking"))?.tool ?? (running?.kind === "thinking" ? "reasoning" : undefined),
    workspacePath,
    lastActivityMs: Number.isFinite(lastMs) ? lastMs : undefined,
  };
}
