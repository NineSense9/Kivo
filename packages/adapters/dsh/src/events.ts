import {
  emptyMetrics,
  finalizeMetrics,
  round1,
  snippet,
  type SessionMetrics,
  type TimelineStep,
} from "@kivo/protocol";

export interface ParsedDshSession {
  steps: TimelineStep[];
  metrics: SessionMetrics;
  currentStep?: string;
  currentTool?: string;
  workspacePath?: string;
  lastActivityMs?: number;
}

interface DshEvent {
  type?: string;
  seq?: number;
  time?: number;
  cwd?: string;
  data?: Record<string, unknown>;
}

function callKey(data: Record<string, unknown>): string {
  return String(data.subCallId ?? data.callId ?? data.toolCallId ?? data.id ?? data.rootCallId ?? "");
}

function stepTitle(data: Record<string, unknown>): { title: string; tool?: string; detail?: string } {
  const name = typeof data.name === "string" ? data.name : typeof data.tool === "string" ? data.tool : "tool";
  const args = (data.arguments ?? data.args ?? data.input) as Record<string, unknown> | undefined;
  const method = args && typeof args.method === "string" ? args.method : undefined;
  const title = method ? `${name} · ${method}` : name;
  let detail: string | undefined;
  if (args) {
    const params = method ? args.params : args;
    try {
      const json = JSON.stringify(params);
      if (json && json !== "{}" && json !== "null") detail = snippet(json, 140);
    } catch {
      detail = undefined;
    }
  }
  return { title, tool: name, detail };
}

export function parseDshEvents(text: string, opts: { running: boolean; maxSteps?: number }): ParsedDshSession {
  const steps: TimelineStep[] = [];
  const open = new Map<string, TimelineStep>();
  const metrics = emptyMetrics();
  let workspacePath: string | undefined;
  let ratedOutput = 0;
  let ratedMs = 0;
  let firstMs = Number.NaN;
  let lastMs = Number.NaN;
  let n = 0;

  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    let ev: DshEvent;
    try {
      ev = JSON.parse(raw) as DshEvent;
    } catch {
      continue;
    }
    n++;
    const type = String(ev.type ?? "");
    const data = ev.data ?? {};
    const t = typeof ev.time === "number" ? ev.time : Number.NaN;
    const iso = Number.isFinite(t) ? new Date(t).toISOString() : new Date().toISOString();
    if (Number.isFinite(t)) {
      if (!Number.isFinite(firstMs)) firstMs = t;
      lastMs = t;
    }

    if (type === "session") {
      if (typeof ev.cwd === "string") workspacePath = ev.cwd;
      continue;
    }

    if (type === "model/selection" && typeof data.model === "string" && data.model.trim()) {
      metrics.model = data.model.trim();
    } else if (type === "request/header") {
      const cfgModel = (data.header as { config?: { model?: unknown } } | undefined)?.config?.model;
      if (typeof cfgModel === "string" && cfgModel.trim()) metrics.model = cfgModel.trim();
    }

    const usage = (data.usage ?? data.tokenUsage) as Record<string, number> | undefined;
    if (usage) {
      const out = usage.output_tokens ?? usage.outputTokens ?? usage.completion_tokens ?? 0;
      metrics.outputTokens += out;
      metrics.inputTokens += usage.input_tokens ?? usage.inputTokens ?? usage.prompt_tokens ?? 0;
      const cached = usage.cache_read_input_tokens ?? usage.cacheReadTokens ?? usage.prompt_cache_hit_tokens ?? 0;
      if (cached > 0) metrics.cacheReadTokens = (metrics.cacheReadTokens ?? 0) + cached;
      const dur = typeof data.durationMs === "number" ? data.durationMs : undefined;
      if (out > 0 && dur && dur >= 500) {
        const rate = round1(out / (dur / 1000));
        metrics.tokPerSecHistory.push(rate);
        ratedOutput += out;
        ratedMs += dur;
      }
      if (typeof data.model === "string" && data.model.trim()) metrics.model = data.model.trim();
      metrics.usageReported = true;
    }

    if (type.endsWith("-start") || type.endsWith("/start")) {
      const { title, tool, detail } = stepTitle(data);
      const step: TimelineStep = { id: `d${n}`, kind: "tool", tool, title, detail, status: "running", startedAt: iso };
      steps.push(step);
      metrics.toolCalls += 1;
      const key = callKey(data);
      if (key) open.set(key, step);
      continue;
    }

    if (type.startsWith("tool/")) {
      const key = callKey(data);
      const step = key ? open.get(key) : undefined;
      if (step) {
        step.status = data.isError ? "error" : "done";
        const start = Date.parse(step.startedAt);
        if (Number.isFinite(t) && Number.isFinite(start)) step.durationMs = Math.max(0, t - start);
        open.delete(key);
      } else {
        const { title, tool, detail } = stepTitle(data);
        steps.push({ id: `d${n}`, kind: "tool", tool, title, detail, status: data.isError ? "error" : "done", startedAt: iso });
        metrics.toolCalls += 1;
      }
      continue;
    }

    if (/message|assistant|model|llm/i.test(type)) {
      const text = typeof data.text === "string" ? data.text : typeof data.content === "string" ? data.content : undefined;
      const role = typeof data.role === "string" ? data.role : "";
      steps.push({
        id: `d${n}`,
        kind: role === "user" ? "user" : "message",
        title: role === "user" ? "用户指令" : "模型回复",
        detail: snippet(text, 140),
        status: "done",
        startedAt: iso,
      });
    }
  }

  if (!opts.running) {
    for (const s of steps) if (s.status === "running") s.status = "done";
  }
  const trimmed = steps.slice(-(opts.maxSteps ?? 160));
  const running = [...trimmed].reverse().find((s) => s.status === "running");
  const last = trimmed[trimmed.length - 1];
  return {
    steps: trimmed,
    metrics: finalizeMetrics(metrics, steps, ratedOutput, ratedMs, firstMs, lastMs),
    currentStep: running?.title ?? last?.title,
    currentTool: (running ?? last)?.tool,
    workspacePath,
    lastActivityMs: Number.isFinite(lastMs) ? lastMs : undefined,
  };
}
