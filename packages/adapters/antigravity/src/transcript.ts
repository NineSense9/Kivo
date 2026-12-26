import {
  emptyMetrics,
  finalizeMetrics,
  parsePlanItems,
  round1,
  snippet,
  unwrapString,
  type PlanItem, type UsageEvent,
  type SessionMetrics,
  type SubagentSnapshot,
  type TimelineStep,
} from "@kivo/protocol";

interface TranscriptToolCall {
  name?: string;
  args?: Record<string, unknown>;
}

interface TranscriptRecord {
  step_index?: number;
  source?: string;
  type?: string;
  status?: string;
  exit_code?: number;
  created_at?: string;
  content?: string;
  model?: string;
  input_tokens?: number;
  cache_read_tokens?: number;
  output_tokens?: number;
  tool_calls?: TranscriptToolCall[];
}

export interface ParsedTranscript {
  usage:UsageEvent[];
  steps: TimelineStep[];
  plan: PlanItem[];
  subagents: SubagentSnapshot[];
  metrics: SessionMetrics;
  currentStep?: string;
  currentTool?: string;
  focus?: string;
  lastActivityMs?: number;
}

const TOOL_LABELS: Record<string, string> = {
  run_command: "执行命令",
  read_file: "读取文件",
  write_file: "写入文件",
  edit_file: "编辑文件",
  search_web: "联网搜索",
  invoke_subagent: "派发子 Agent",
  send_message: "发送消息",
  call_mcp_tool: "调用 MCP 工具",
  manage_task: "管理后台任务",
  manage_subagents: "管理子 Agent",
  schedule: "设置定时器",
  ask_question: "询问用户",
  run_workflow: "运行工作流",
  define_subagent: "定义子 Agent",
  list_resources: "列出资源",
  read_resource: "读取资源",
};

export function toolLabel(name: string): string {
  return TOOL_LABELS[name] ?? name.replace(/_/g, " ");
}

function toolDetail(name: string, args: Record<string, unknown>): string | undefined {
  const pick = (...keys: string[]) => {
    for (const k of keys) {
      const v = unwrapString(args[k]);
      if (v) return v;
    }
    return undefined;
  };
  switch (name) {
    case "run_command":
      return snippet(pick("CommandLine", "command"), 160);
    case "read_file":
    case "write_file":
    case "edit_file":
      return pick("Path", "AbsolutePath", "path");
    case "search_web":
      return snippet(pick("query"), 120);
    case "call_mcp_tool": {
      const server = pick("ServerName");
      const tool = pick("ToolName");
      return [server, tool].filter(Boolean).join(" · ") || undefined;
    }
    case "invoke_subagent":
      return snippet(pick("Role", "Prompt"), 120);
    case "send_message":
      return snippet(pick("Message"), 120);
    default: {
      for (const v of Object.values(args)) {
        const s = unwrapString(v);
        if (s && s.length < 400) return snippet(s, 120);
      }
      return undefined;
    }
  }
}

function toolTitle(name: string, args: Record<string, unknown>): string {
  const summary = unwrapString(args.toolSummary) ?? unwrapString(args.description);
  if (summary) return summary;
  const detail = toolDetail(name, args);
  if (!detail) return toolLabel(name);
  const short = /[\\/]/.test(detail) && !detail.includes(" ") ? detail.split(/[\\/]/).pop() : detail;
  return `${toolLabel(name)} · ${snippet(short, 48)}`;
}

export function extractUserText(content: string | undefined): string | undefined {
  if (!content) return undefined;
  const m = content.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (m) {
    const inner = m[1].replace(/<[^>]+>/g, " ");
    return snippet(inner, 160);
  }
  const stripped = content
    .replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/gi, " ")
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, " ")
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, " ")
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  return snippet(stripped, 160);
}

const count=(n?:number)=>Number.isSafeInteger(n)&&n!>=0&&n!<=1e12?n:undefined;
export function transcriptUsage(r:TranscriptRecord,speed?:number):UsageEvent|undefined{
  if(r?.type!=="PLANNER_RESPONSE"||typeof r.created_at!=="string")return;
  const at=Date.parse(r.created_at),input=count(r.input_tokens),output=count(r.output_tokens);
  if(!Number.isFinite(at)||(input===undefined&&output===undefined))return;
  const model=typeof r.model==="string"&&/^[\w][\w ./():+-]{0,95}$/.test(r.model)?r.model:undefined;
  return {at,input,cache:count(r.cache_read_tokens),output,model,speed};
}

export function parseAntigravityTranscript(
  text: string,
  opts: { running: boolean; maxSteps?: number }
): ParsedTranscript {
  const records: TranscriptRecord[] = [];
  const usage:UsageEvent[]=[];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line) as TranscriptRecord);
    } catch {
      // partial line at the tail boundary
    }
  }
  records.sort((a, b) => (a.step_index ?? 0) - (b.step_index ?? 0));
  const times = records.map((r) => (r.created_at ? Date.parse(r.created_at) : Number.NaN));

  const steps: TimelineStep[] = [];
  const metrics = emptyMetrics();
  let plan: PlanItem[] = [];
  let focus: string | undefined;
  let ratedOutput = 0;
  let ratedMs = 0;
  let firstMs = Number.NaN;
  let lastMs = Number.NaN;
  // Every tool call produces exactly one GENERIC result record, in order.
  const pendingResults: Array<TimelineStep | null> = [];
  const pendingSubagents: Array<SubagentSnapshot | null> = [];
  const subagents: SubagentSnapshot[] = [];
  const subagentById = new Map<string, SubagentSnapshot>();
  let subSeq = 0;

  const inferSubTool = (type?: string, role?: string): string | undefined => {
    const s = `${type ?? ""} ${role ?? ""}`.toLowerCase();
    if (s.includes("browser") || s.includes("web") || s.includes("cua")) return "browser";
    if (s.includes("research") || s.includes("search")) return "search_web";
    if (s.includes("review") || s.includes("audit") || s.includes("read")) return "read_file";
    if (s.includes("test") || s.includes("verify") || s.includes("build") || s.includes("shell")) return "run_command";
    if (s.includes("image")) return "image_gen";
    return "edit_file";
  };

  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const t = times[i];
    const iso = r.created_at ?? new Date().toISOString();
    if (Number.isFinite(t)) {
      if (!Number.isFinite(firstMs) || t < firstMs) firstMs = t;
      if (!Number.isFinite(lastMs) || t > lastMs) lastMs = t;
    }

    if (r.type === "PLANNER_RESPONSE") {
      let next = Number.NaN;
      for (let j = i + 1; j < records.length; j++) {
        if (Number.isFinite(times[j]) && times[j] >= t) {
          next = times[j];
          break;
        }
      }
      const durationMs = Number.isFinite(next) && Number.isFinite(t) ? next - t : undefined;
      const out = r.output_tokens ?? 0;
      metrics.outputTokens += out;
      metrics.inputTokens += r.input_tokens ?? 0;
      metrics.cacheReadTokens = (metrics.cacheReadTokens ?? 0) + (r.cache_read_tokens ?? 0);
      if (r.model) metrics.model = r.model;

      let rate: number | undefined;
      if (durationMs !== undefined && durationMs >= 1500 && out > 0) {
        const candidate = round1(out / (durationMs / 1000));
        // Ignore implausible spikes caused by out-of-order timestamps.
        if (candidate <= 500) {
          rate = candidate;
          ratedOutput += out;
          ratedMs += durationMs;
          metrics.tokPerSecHistory.push(rate);
        }
      }

      const event=transcriptUsage(r,rate);
      if(event)usage.push(event);
      const calls = r.tool_calls ?? [];
      if (calls.length === 0) {
        steps.push({
          id: `s${r.step_index}`,
          kind: "message",
          title: "回复用户",
          status: "done",
          startedAt: iso,
          durationMs,
          outputTokens: out,
          tokPerSec: rate,
        });
        continue;
      }

      let attachedTokens = false;
      calls.forEach((call, k) => {
        const name = call.name ?? "tool";
        const args = call.args ?? {};
        if (name === "update_steps") {
          const parsed = parsePlanItems(args.steps);
          if (parsed.length) plan = parsed;
          pendingResults.push(null);
          pendingSubagents.push(null);
          return;
        }
        if (name === "update_focus") {
          const f = unwrapString(args.focus);
          if (f) {
            focus = f;
            steps.push({
              id: `s${r.step_index}-${k}`,
              kind: "phase",
              title: f,
              status: "done",
              startedAt: iso,
            });
          }
          pendingResults.push(null);
          pendingSubagents.push(null);
          return;
        }

        let createdSub: SubagentSnapshot | null = null;
        if (name === "invoke_subagent") {
          const role = unwrapString(args.Role) ?? unwrapString(args.TypeName) ?? `子代理 ${++subSeq}`;
          const typeName = unwrapString(args.TypeName);
          const task = snippet(unwrapString(args.Prompt), 100);
          createdSub = {
            id: `sub-${r.step_index ?? i}-${k}`,
            role,
            type: typeName,
            state: "running",
            task,
            currentTool: inferSubTool(typeName, role),
            startedAt: iso,
            updatedAt: iso,
          };
          subagents.push(createdSub);
        } else if (name === "swarm") {
          const action = unwrapString(args.action);
          const workerName = unwrapString(args.name);
          if (action === "add" && workerName) {
            const brief = snippet(unwrapString(args.brief), 100);
            const sub: SubagentSnapshot = {
              id: `swarm-${workerName}`,
              role: workerName,
              type: "swarm",
              state: "running",
              task: brief,
              currentTool: inferSubTool("swarm", workerName),
              startedAt: iso,
              updatedAt: iso,
            };
            subagents.push(sub);
            subagentById.set(workerName, sub);
          } else if (action === "kill" && workerName) {
            const existing = subagentById.get(workerName);
            if (existing) {
              existing.state = "done";
              existing.updatedAt = iso;
            }
          }
        } else if (name === "send_message") {
          const to = unwrapString(args.Recipient);
          const msg = snippet(unwrapString(args.Message), 90);
          const existing = to ? subagentById.get(to) : undefined;
          if (existing) {
            existing.state = "running";
            if (msg) existing.task = msg;
            existing.updatedAt = iso;
          }
        } else if (name === "manage_subagents") {
          const action = unwrapString(args.Action);
          if (action === "kill_all") {
            for (const sub of subagents) if (sub.state === "running") { sub.state = "done"; sub.updatedAt = iso; }
          } else if (action === "kill") {
            const rawIds = String(args.ConversationIds ?? "");
            for (const sub of subagents) {
              if (rawIds.includes(sub.id)) {
                sub.state = "done";
                sub.updatedAt = iso;
              }
            }
          }
        }

        metrics.toolCalls += 1;
        const step: TimelineStep = {
          id: `s${r.step_index}-${k}`,
          kind: "tool",
          tool: name,
          title: toolTitle(name, args),
          detail: toolDetail(name, args),
          status: "running",
          startedAt: iso,
          outputTokens: attachedTokens ? undefined : out,
          tokPerSec: attachedTokens ? undefined : rate,
        };
        attachedTokens = true;
        steps.push(step);
        pendingResults.push(step);
        pendingSubagents.push(createdSub);
      });
    } else if (r.type === "GENERIC") {
      const step = pendingResults.shift();
      const sub = pendingSubagents.shift();
      if (sub && r.content) {
        const cidMatch = r.content.match(/"conversationId"\s*:\s*"([0-9a-f-]+)"/i);
        if (cidMatch) {
          sub.id = cidMatch[1];
          subagentById.set(sub.id, sub);
        }
        const status = (r.status ?? "").toUpperCase();
        if (status.includes("ERROR") || status.includes("FAIL")) {
          sub.state = "error";
          sub.updatedAt = iso;
        }
      }
      if (step) {
        const status = (r.status ?? "").toUpperCase();
        const failed =
          status.includes("ERROR") ||
          status.includes("FAIL") ||
          (typeof r.exit_code === "number" && r.exit_code !== 0);
        step.status = failed ? "error" : "done";
        const start = Date.parse(step.startedAt);
        if (Number.isFinite(t) && Number.isFinite(start)) step.durationMs = Math.max(0, t - start);
      }
    } else if (r.type === "USER_INPUT") {
      steps.push({
        id: `s${r.step_index}`,
        kind: "user",
        title: "用户指令",
        detail: extractUserText(r.content),
        status: "done",
        startedAt: iso,
      });
    } else if (r.type === "SYSTEM_MESSAGE") {
      const senderMatch = (r.content ?? "").match(/sender=([0-9a-f-]{8,})/i);
      if (senderMatch) {
        const sub = subagentById.get(senderMatch[1]);
        if (sub) {
          sub.state = "done";
          sub.updatedAt = iso;
        }
      }
      steps.push({
        id: `s${r.step_index}`,
        kind: "system",
        title: "系统通知",
        detail: snippet((r.content ?? "").replace(/<[^>]+>/g, " "), 140),
        status: "done",
        startedAt: iso,
      });
    }
  }

  if (!opts.running) {
    for (const s of steps) if (s.status === "running") s.status = "done";
    for (const sub of subagents) if (sub.state === "running") sub.state = "done";
  }

  const maxSteps = opts.maxSteps ?? 160;
  const trimmed = steps.slice(-maxSteps);
  const runningStep = [...trimmed].reverse().find((s) => s.status === "running");
  const lastMeaningful = [...trimmed].reverse().find((s) => s.kind === "tool" || s.kind === "phase");
  const currentStep = opts.running
    ? (runningStep?.title ?? lastMeaningful?.title ?? focus)
    : (lastMeaningful?.title ?? focus);

  return {
    // This is the compact live snapshot. Ledger backfill reads every complete row separately.
    usage:usage.slice(-64),
    steps: trimmed,
    plan,
    subagents: subagents.slice(-12),
    metrics: finalizeMetrics(metrics, steps, ratedOutput, ratedMs, firstMs, lastMs),
    currentStep,
    currentTool: (runningStep ?? [...trimmed].reverse().find((s) => s.kind === "tool"))?.tool,
    focus,
    lastActivityMs: Number.isFinite(lastMs) ? lastMs : undefined,
  };
}
