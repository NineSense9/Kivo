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

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AntigravityAdapter, extractUserText } from "../src/index.js";

test("v0.8.3 Antigravity brain scan ignores tempmediaStorage and non-UUID dirs while extracting clean user title", async () => {
  const appDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-agy-brain-"));
  try {
    const brain = path.join(appDataDir, "brain");
    // Interference directories that must NEVER show up as fake running sessions
    await fs.mkdir(path.join(brain, "tempmediaStorage", "uploads"), { recursive: true });
    await fs.writeFile(path.join(brain, "tempmediaStorage", "media_1.jpg"), "fake", "utf8");
    await fs.mkdir(path.join(brain, "not-a-uuid-folder", ".system_generated", "logs"), { recursive: true });
    await fs.writeFile(path.join(brain, "not-a-uuid-folder", ".system_generated", "logs", "transcript.jsonl"), "{}", "utf8");

    // Real UUID session
    const validId = "9637c84a-1486-4eb7-badb-898a871fb824";
    const logDir = path.join(brain, validId, ".system_generated", "logs");
    await fs.mkdir(logDir, { recursive: true });
    await fs.writeFile(
      path.join(logDir, "transcript.jsonl"),
      JSON.stringify({
        step_index: 1,
        type: "USER_INPUT",
        created_at: new Date().toISOString(),
        content:
          "<CONTEXT_SUMMARY>huge compacted context</CONTEXT_SUMMARY><USER_REQUEST>修复派发页复选框对齐并升级 Skill Hub</USER_REQUEST><ADDITIONAL_METADATA>meta</ADDITIONAL_METADATA>",
      }) + "\n",
      "utf8",
    );

    const adapter = new AntigravityAdapter({ appDataDir, lsAddress: "127.0.0.1:1", csrfToken: "" });
    const sessions = await adapter.listSessions("ninesense-win32");
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].sessionId, validId);
    assert.equal(sessions[0].title, "修复派发页复选框对齐并升级 Skill Hub");

    // Also test compacted prompt without <USER_REQUEST> wrapper
    assert.equal(
      extractUserText("<CONTEXT_SUMMARY>old summary</CONTEXT_SUMMARY>直接看真实请求正文<ADDITIONAL_METADATA>time</ADDITIONAL_METADATA>"),
      "直接看真实请求正文",
    );
  } finally {
    await fs.rm(appDataDir, { recursive: true, force: true });
  }
});
