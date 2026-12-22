import type { ManagedRun, TimelineStep } from "@kivo/protocol";

const count = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0;

// Project stream-json onto the timeline. Never forward input, tool output or reasoning.
export function claudeEvent(run: ManagedRun, line: string) {
  let e;
  try { e = JSON.parse(line); } catch { return; }
  if (!e || !["assistant","user","result"].includes(e.type)) return;
  const steps = run.steps ??= [];
  const now = new Date().toISOString();
  function push(step: TimelineStep) {
    run.stepCount = (run.stepCount ?? 0) + 1;
    steps.push(step);
    if (steps.length > 60) steps.shift();
  }
  if (e.type === "result") {
    run.turnEndedAt ??= now;
    run.completedTurn = true;
    if (e.is_error !== false || e.subtype !== "success") {
      run.failedTurn = true;
      run.summary = "Agent 报告本轮执行失败";
      return;
    }
    const u = e.usage;
    if (count(u?.input_tokens) && count(u?.output_tokens))
      run.usage = {inputTokens:u.input_tokens, outputTokens:u.output_tokens,
        cacheReadTokens:count(u.cache_read_input_tokens) ? u.cache_read_input_tokens : undefined};
    if (typeof e.result === "string" && e.result.trim()) {
      run.replyAt ??= now;
      run.summary = e.result.trim().slice(0,240);
      push({id:"result",kind:"message",title:"回复用户",detail:e.result.slice(0,8192),status:"done",startedAt:now});
    } else run.summary = "已收到本轮结束事件";
    return;
  }
  if (!Array.isArray(e.message?.content)) return;
  if (run.turnEndedAt && e.message.content.length) {
    run.completedTurn = false;
    run.turnEndedAt = run.replyAt = undefined;
    run.summary = "等待 Agent 输出";
  }
  const pending = run.pendingTools ??= new Set();
  for (const item of e.message.content) {
    const use = e.type === "assistant" && item?.type === "tool_use";
    if (!use && !(e.type === "user" && item?.type === "tool_result")) continue;
    const id = use ? item.id : item.tool_use_id;
    if (typeof id !== "string" || !/^[\w-]{1,128}$/.test(id)) continue;
    const step = steps.find(s=>s.id===id);
    if (use) {
      if (pending.has(id) || step) continue;
      pending.add(id);
      run.toolCalls = (run.toolCalls ?? 0) + 1;
      const name = ["Read","Write","Edit","Bash","Glob","Grep","Task"].includes(item.name) ? item.name : "工具";
      run.summary = "调用 " + name;
      push({id,kind:"tool",title:run.summary,tool:name,status:"running",startedAt:now});
    } else if (pending.delete(id)) {
      if (item.is_error) run.failedTools = (run.failedTools ?? 0) + 1;
      if (step) {
        step.status = item.is_error ? "error" : "done";
        step.durationMs = Date.now() - Date.parse(step.startedAt);
      }
      run.summary = item.is_error ? "工具执行失败" : "等待 Agent 回复";
    }
  }
}
