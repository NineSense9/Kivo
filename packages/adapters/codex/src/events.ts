import {safeMcpName,type ToolSpan} from "@kivo/protocol";
import path from "node:path";
import type { ManagedRun, TimelineStep } from "@kivo/protocol";

const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const names = new Map([
  ["command_execution", "运行命令"],
  ["file_change", "修改文件"],
  ["mcp_tool_call", "调用 MCP 工具"],
  ["web_search", "网页检索"],
  ["collab_tool_call", "协作调用"],
]);

// Only expose supported structured events. Ignore reasoning, tool arguments and raw diagnostics.
export function codexEvent(run: ManagedRun, raw: string) {
  let ev;
  try {
    ev = JSON.parse(raw);
  } catch {
    return;
  }
  if (!ev || typeof ev.type !== "string") return;
  if (ev.type === "thread.started" && typeof ev.thread_id === "string" && /^[\w-]{1,128}$/.test(ev.thread_id))
  {
    run.threadId = ev.thread_id;
    run.threadReadyAt ??= new Date().toISOString();
  }
  if (ev.type === "turn.started") run.responseStartedAt ??= new Date().toISOString();
  if (ev.type === "turn.started" ||
      (run.turnEndedAt && ["item.started", "item.completed"].includes(ev.type) && ev.item?.type)) {
    run.completedTurn = false;
    run.turnEndedAt = run.replyAt = undefined;
    run.lastToolFailed = false;
    run.summary = "等待 Agent 输出";
  }
  if (ev.type === "turn.completed" || ev.type === "turn.failed")
    run.turnEndedAt ??= new Date().toISOString();
  if (ev.type === "turn.failed") {
    run.failedTurn = true;
    run.summary = "Agent 报告本轮执行失败";
    return;
  }
  if ((ev.type==="turn.started"||ev.type==="turn.completed") && typeof ev.model==="string" &&
      /^[\w][\w./()-]{0,95}$/.test(ev.model)) run.model=ev.model;
  const u = ev.usage;
  if (ev.type === "turn.completed") run.completedTurn = true;
  if (ev.type === "turn.completed" && count(u?.input_tokens) && count(u?.output_tokens)) {
    run.usage = {
      inputTokens: u.input_tokens,
      outputTokens: u.output_tokens,
      cacheReadTokens: count(u.cached_input_tokens) ? u.cached_input_tokens : undefined,
    };
    return;
  }
  const item = ev.item;
  if (!["item.started", "item.completed"].includes(ev.type) || !item || typeof item.type !== "string") return;
  const message = item.type === "agent_message";
  const mcp=item.type==="mcp_tool_call";
  const name=mcp && typeof item.server==="string" && typeof item.tool==="string"
    ? safeMcpName(item.server+"/"+item.tool) : undefined;
  const title = message ? "回复用户" : name ? "MCP 工具 · "+name : names.get(item.type);
  if (!title || (message && (typeof item.text !== "string" || ev.type !== "item.completed"))) return;
  const steps = (run.steps ??= []);
  const id =
    typeof item.id === "string" && /^[\w-]{1,128}$/.test(item.id) ? item.id : "event-" + (run.stepCount ?? 0);
  const index = steps.findIndex((step) => step.id === id),
    old = steps[index],
    now = new Date().toISOString();
  const error =
    ["failed", "error", "declined"].includes(item.status) || (mcp && (!!item.error || item.result?.isError===true)) ||
    (Number.isInteger(item.exit_code) && item.exit_code !== 0);
  // Receipt times refer to visible events, not private reasoning or provider token latency.
  if (message && !error && item.text.trim()) run.firstMessageAt ??= now;
  if (!message) run.firstToolAt ??= now;
  const rawReason=typeof item.error==="string"?item.error:item.error?.message;
  const reason:ToolSpan["reason"]=!error?undefined:Number.isInteger(item.exit_code)?"exit":
    typeof rawReason==="string" && /timeout|timed out|超时/i.test(rawReason)?"timeout":
    typeof rawReason==="string" && /denied|forbidden|unauthorized|拒绝/i.test(rawReason)?"denied":"failed";
  const step: TimelineStep = {
    id,
    kind: message ? "message" : "tool",
    title,
    tool: message ? undefined : item.type,
    status: error ? "error" : ev.type === "item.completed" ? "done" : "running",
    startedAt: old?.startedAt ?? now,
    detail: message
      ? item.text.slice(0, 8192)
      : Number.isInteger(item.exit_code)
        ? "退出码 " + item.exit_code
        : Array.isArray(item.changes)
          ? item.changes.length + " 项文件变更"
          : reason==="timeout"?"调用超时":reason==="denied"?"访问被拒绝":reason?"调用未成功":undefined,
  };
  if (old) {
    if (old.status !== "running" && step.status === "running") return;
    step.durationMs = Date.parse(now) - Date.parse(old.startedAt);
    steps[index] = step;
  } else {
    run.stepCount = (run.stepCount ?? 0) + 1;
    run.toolCalls = (run.toolCalls ?? 0) + (message ? 0 : 1);
    steps.push(step);
    if (steps.length > 60) steps.shift();
  }
  // The timeline is capped. Keep the outcome count across the whole run,
  // accounting for a terminal event repeated or corrected for the same item.
  if (!message && old?.status !== step.status) {
    if (step.status === "error") {
      run.failedTools = (run.failedTools ?? 0) + 1;
      run.recoveredAt=undefined;
    }
    else if (old?.status === "error") run.failedTools = (run.failedTools ?? 1) - 1;
  }
  if (!message) {
    // A completion without a start carries no measurable duration. Never
    // synthesize a zero-duration command or count a repeated event twice.
    const spans=run.toolSpans??=[];
    const span=spans.find(x=>x.id===id);
    if(ev.type==="item.started"&&!span&&!old){
      spans.push({id,kind:item.type==="command_execution"?"command":mcp?"mcp":item.type==="file_change"?"file":"tool",
        ...(name?{name}:{}),startedAt:now});
      if(spans.length>128)spans.shift();
    }else if(ev.type==="item.completed"&&span){
      span.endedAt??=now;
      span.failed=error;
      if(name)span.name=name;
      span.reason=reason;
    }
    if(step.status==="done" && run.failedTools && old?.status!=="done")run.recoveredAt??=now;
    const pending = (run.pendingTools ??= new Set());
    if (step.status === "running") pending.add(id);
    else pending.delete(id);
    if (item.type === "file_change") {
      if (error) run.failedPatch = true;
      if (step.status === "done" && Array.isArray(item.changes) && run.workspacePath) {
        const files = new Set(run.changedFiles);
        for (const change of item.changes.slice(0, 64)) {
          if (files.size >= 12) break;
          if (typeof change?.path !== "string" || change.path.length > 1024) continue;
          const name = path.relative(run.workspacePath, path.resolve(run.workspacePath, change.path)).replaceAll("\\", "/");
          if (name && name.length <= 240 && !/(?:^|\/)\.|[\x00-\x1f:\u202A-\u202E\u2066-\u2069]/.test(name) && !path.isAbsolute(name))
            files.add(name);
        }
        run.changedFiles = [...files];
      }
    }
  }
  // A progress message can precede more work. Only the last uninterrupted reply qualifies.
  run.replyAt = message && !error && item.text.trim() ? now : undefined;
  run.lastToolFailed = !message && error;
  run.summary = message ? item.text.slice(0, 240)
    : error ? title + "未成功，任务仍在执行"
    : run.failedTools && step.status === "done" ? "后续步骤已成功 · " + title
    : title;
}
