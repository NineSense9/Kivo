import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ClaudeCodeAdapter, parseClaudeSessionFile } from "../src/index.js";

test("ClaudeCodeAdapter parses JSONL transcript, tool calls, tokens and Task subagents", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-claude-test-"));
  const projDir = path.join(tmp, "projects", "D--Kivo");
  await fs.mkdir(projDir, { recursive: true });

  const now = Date.now();
  const t0 = new Date(now - 12_000).toISOString();
  const t1 = new Date(now - 8_000).toISOString();
  const t2 = new Date(now - 3_000).toISOString();
  const sessionFile = path.join(projDir, "sess-claude-001.jsonl");
  const lines = [
    JSON.stringify({ type: "user", cwd: "D:\\Kivo", timestamp: t0, message: { role: "user", content: "检查单元测试并重构语音模块" } }),
    JSON.stringify({
      type: "assistant",
      cwd: "D:\\Kivo",
      timestamp: t1,
      message: {
        role: "assistant",
        model: "claude-sonnet-4-5",
        usage: { input_tokens: 1200, output_tokens: 240, cache_read_input_tokens: 800 },
        content: [
          { type: "thinking", thinking: "先查看 packages/voice-engine 结构" },
          { type: "tool_use", id: "tool-1", name: "Bash", input: { command: "npm test", description: "Run workspace tests" } },
          { type: "tool_use", id: "sub-1", name: "Task", input: { subagent_type: "code-reviewer", prompt: "审查音频流逻辑" } },
        ],
      },
    }),
    JSON.stringify({
      type: "user",
      cwd: "D:\\Kivo",
      timestamp: t2,
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "tool-1", is_error: false }],
      },
    }),
  ].join("\n");
  await fs.writeFile(sessionFile, lines, "utf8");

  try {
    const parsed = await parseClaudeSessionFile(sessionFile);
    assert.ok(parsed);
    assert.equal(parsed.title, "检查单元测试并重构语音模块");
    assert.equal(parsed.workspacePath, "D:\\Kivo");
    assert.equal(parsed.model, "claude-sonnet-4-5");
    assert.equal(parsed.state, "running");
    assert.equal(parsed.outputTokens, 240);
    assert.equal(parsed.subagents.length, 1);
    assert.equal(parsed.subagents[0].role, "code-reviewer");

    const adapter = new ClaudeCodeAdapter({ claudeHome: tmp });
    const list = await adapter.listSessions("node-1");
    assert.equal(list.length, 1);
    assert.equal(list[0].activeSubagents, 1);

    const detail = await adapter.getSessionDetail("node-1", "sess-claude-001");
    assert.ok(detail);
    assert.equal(detail.metrics.toolCalls, 2);
    assert.equal(detail.subagents?.length, 1);

    // Verify incremental openUsageReader scans UUID session files by mtime desc and strips prompt text
    const uuidId = "8f4b2a10-3c91-4d8e-9a12-77b10c5e9123";
    const uuidFile = path.join(projDir, `${uuidId}.jsonl`);
    const t3 = new Date(now - 2_000).toISOString();
    const t4 = new Date(now - 1_000).toISOString();
    await fs.writeFile(
      uuidFile,
      JSON.stringify({
        type: "assistant",
        timestamp: t3,
        message: {
          role: "assistant",
          model: "claude-opus-4-6",
          content: "SECRET_PROMPT_BODY_NEVER_LEAK",
          usage: { input_tokens: 300, cache_creation_input_tokens: 50, cache_read_input_tokens: 900, output_tokens: 120 },
        },
      }) + "\n",
      "utf8",
    );
    const readUsage = adapter.openUsageReader();
    const batch1 = await readUsage();
    assert.equal(batch1.length, 1);
    assert.equal(batch1[0].sessionId, uuidId);
    assert.equal(batch1[0].input, 350);
    assert.equal(batch1[0].cache, 900);
    assert.equal(batch1[0].output, 120);
    assert.equal(batch1[0].model, "claude-opus-4-6");
    assert.ok(!JSON.stringify(batch1).includes("SECRET_PROMPT_BODY_NEVER_LEAK"));
    assert.equal((await readUsage()).length, 0);

    // Appending a second turn resumes from exact byte offset without duplicating turn 1
    await fs.appendFile(
      uuidFile,
      JSON.stringify({
        type: "assistant",
        timestamp: t4,
        message: {
          role: "assistant",
          usage: { input_tokens: 40, cache_read_input_tokens: 1250, output_tokens: 60 },
        },
      }) + "\n",
      "utf8",
    );
    const batch2 = await readUsage();
    assert.equal(batch2.length, 1);
    assert.equal(batch2[0].input, 40);
    assert.equal(batch2[0].cache, 1250);
    assert.equal(batch2[0].output, 60);
    assert.equal(batch2[0].model, "claude-opus-4-6");
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
