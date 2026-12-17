import test from "node:test";
import assert from "node:assert/strict";
import { parseAntigravityTranscript } from "../src/transcript.js";

const lines = [
  { step_index: 1, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: "2026-12-17T10:00:00Z", content: "<USER_REQUEST>帮我重构登录模块</USER_REQUEST>" },
  {
    step_index: 2,
    source: "MODEL",
    type: "PLANNER_RESPONSE",
    status: "DONE",
    created_at: "2026-12-17T10:00:02Z",
    model: "test-model",
    input_tokens: 1000,
    output_tokens: 400,
    tool_calls: [
      { name: "update_steps", args: { steps: JSON.stringify(JSON.stringify([{ title: "分析代码", status: "done" }, { title: "实现重构", status: "in_progress" }, { title: "跑测试", status: "pending" }])) } },
      { name: "update_focus", args: { focus: "\"Refactoring auth module\"" } },
      { name: "run_command", args: { CommandLine: "\"npm test\"", toolSummary: "\"Run unit tests\"" } },
    ],
  },
  { step_index: 3, source: "SYSTEM", type: "GENERIC", status: "DONE", created_at: "2026-12-17T10:00:06Z" },
  { step_index: 4, source: "SYSTEM", type: "GENERIC", status: "DONE", created_at: "2026-12-17T10:00:06Z" },
  { step_index: 5, source: "SYSTEM", type: "GENERIC", status: "DONE", exit_code: 1, created_at: "2026-12-17T10:00:12Z" },
  {
    step_index: 6,
    source: "MODEL",
    type: "PLANNER_RESPONSE",
    status: "DONE",
    created_at: "2026-12-17T10:00:13Z",
    output_tokens: 900,
    tool_calls: [{ name: "edit_file", args: { Path: "\"D:\\\\app\\\\auth.ts\"", toolSummary: "\"Fix auth guard\"" } }],
  },
];

test("parses steps, plan, focus, tool status and tok/s from a transcript", () => {
  const text = lines.map((l) => JSON.stringify(l)).join("\n");
  const parsed = parseAntigravityTranscript(text, { running: true });

  assert.equal(parsed.plan.length, 3);
  assert.equal(parsed.plan[1].status, "in_progress");
  assert.equal(parsed.focus, "Refactoring auth module");

  const tools = parsed.steps.filter((s) => s.kind === "tool");
  assert.equal(tools.length, 2);
  assert.equal(tools[0].title, "Run unit tests");
  assert.equal(tools[0].status, "error");
  assert.equal(tools[1].status, "running");
  assert.equal(parsed.currentStep, "Fix auth guard");

  // 400 tokens between 10:00:02 and the first later record 10:00:06 -> 100 tok/s
  assert.equal(parsed.metrics.tokPerSecHistory[0], 100);
  assert.equal(parsed.metrics.outputTokens, 1300);
  assert.equal(parsed.metrics.model, "test-model");
  assert.equal(parsed.steps[0].detail, "帮我重构登录模块");
});
