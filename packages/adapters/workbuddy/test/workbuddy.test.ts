import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { isRawNumericOrNoiseText, WorkBuddyAdapter } from "../src/index.js";

test("WorkBuddyAdapter parses WorkBuddy 5.x projects JSONL sessions, titles, tokens, and timeline", async () => {
  const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-wb-test-"));
  try {
    await fs.writeFile(
      path.join(tmpHome, "last-launch.json"),
      JSON.stringify({ version: "5.13.2", timestamp: new Date().toISOString() }),
      "utf8"
    );

    // Dead CLI-host stub in sessions/ should be hidden when real project JSONLs exist
    const sessionsDir = path.join(tmpHome, "sessions");
    await fs.mkdir(sessionsDir, { recursive: true });
    await fs.writeFile(
      path.join(sessionsDir, "999999.json"),
      JSON.stringify({
        pid: 999999,
        sessionId: "interactive-999999",
        cwd: "C:\\Users\\Admin\\AppData\\Local\\Temp\\workbuddy-host-cli\\__workbuddy_cli_host__-1",
        updatedAt: Date.now() - 86_400_000,
      }),
      "utf8"
    );

    // Real WorkBuddy 5.x project session JSONL
    const projDir = path.join(tmpHome, "projects", "E-Workspace-MyApp");
    await fs.mkdir(projDir, { recursive: true });
    const now = Date.now();
    const lines = [
      JSON.stringify({
        id: "u1",
        timestamp: now - 5000,
        type: "message",
        role: "user",
        content: [
          {
            type: "input_text",
            text: "<system-reminder data-role=\"user-context\">meta</system-reminder>帮我排查一下登录超时问题",
          },
        ],
      }),
      JSON.stringify({
        id: "t1",
        timestamp: now - 4500,
        type: "ai-title",
        aiTitle: "排查登录超时问题",
        cwd: "E:\\Workspace\\MyApp",
      }),
      JSON.stringify({
        id: "fc1",
        callId: "call_1",
        timestamp: now - 4000,
        type: "function_call",
        name: "Bash",
        providerData: {
          messageId: "m1",
          model: "deepseek-v4.1-flash",
          argumentsDisplayText: "npm test",
          rawUsage: { prompt_tokens: 1200, completion_tokens: 180, prompt_cache_hit_tokens: 600 },
        },
      }),
      JSON.stringify({
        id: "fcr1",
        callId: "call_1",
        timestamp: now - 2500,
        type: "function_call_result",
        name: "Bash",
        status: "completed",
      }),
      JSON.stringify({
        id: "a1",
        timestamp: now - 2000,
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "已定位根因，超时时间已从 3s 调至 15s。" }],
        providerData: {
          messageId: "m2",
          model: "deepseek-v4.1-flash",
          rawUsage: { prompt_tokens: 1500, completion_tokens: 95 },
        },
      }),
      JSON.stringify({
        id: "end1",
        timestamp: now - 1500,
        type: "acp-terminal-state",
        stopReason: "end_turn",
      }),
    ];
    const sid = "baea8f2a-b87f-4dbb-aa5c-e58b65950cc5";
    await fs.writeFile(path.join(projDir, `${sid}.jsonl`), lines.join("\n") + "\n", "utf8");

    const adapter = new WorkBuddyAdapter({ workbuddyHome: tmpHome });
    const disc = await adapter.discover();
    assert.equal(disc.installed, true);
    assert.equal(disc.version, "5.13.2");

    const sessions = await adapter.listSessions("node-test");
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].sessionId, sid);
    assert.equal(sessions[0].title, "排查登录超时问题");
    assert.equal(sessions[0].workspacePath, "E:\\Workspace\\MyApp");
    assert.equal(sessions[0].model, "deepseek-v4.1-flash");
    assert.equal(sessions[0].outputTokens, 275);

    const detail = await adapter.getSessionDetail("node-test", sid);
    assert.ok(detail);
    assert.equal(detail.metrics.outputTokens, 275);
    assert.equal(detail.metrics.inputTokens, 2700);
    assert.equal(detail.metrics.cacheReadTokens, 600);
    assert.equal(detail.metrics.toolCalls, 1);
    assert.ok(detail.steps.some((s) => s.kind === "user" && s.detail?.includes("排查一下登录超时")));
    assert.ok(detail.steps.some((s) => s.kind === "tool" && s.tool === "Bash" && s.durationMs === 1500));
    assert.ok(detail.steps.some((s) => s.kind === "message" && s.detail?.includes("已定位根因")));
  } finally {
    await fs.rm(tmpHome, { recursive: true, force: true });
  }
});

test("WorkBuddyAdapter sanitizes raw numeric arrays in completed session currentStep and titles", async () => {
  assert.equal(isRawNumericOrNoiseText("217 43 302 158 91 275 12 341 68 199 25 310"), true);
  assert.equal(isRawNumericOrNoiseText("[12, 45, 88, 102, 309]"), true);
  assert.equal(isRawNumericOrNoiseText("排查第 3 个接口的 502 超时问题"), false);

  const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-wb-num-"));
  try {
    const projDir = path.join(tmpHome, "projects", "E-Algorithm-Lab");
    await fs.mkdir(projDir, { recursive: true });
    const oldTs = Date.now() - 120_000;
    const sid = "numeric-output-session";
    const lines = [
      JSON.stringify({
        id: "u1",
        timestamp: oldTs,
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "217 43 302 158 91 275 12 341 68 199 25" }],
      }),
      JSON.stringify({
        id: "a1",
        timestamp: oldTs + 1000,
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "217 43 302 158 91 275 12 341 68 199 25 400 512" }],
      }),
      JSON.stringify({
        id: "end1",
        timestamp: oldTs + 1500,
        type: "acp-terminal-state",
        stopReason: "end_turn",
      }),
    ];
    const file = path.join(projDir, `${sid}.jsonl`);
    await fs.writeFile(file, lines.join("\n") + "\n", "utf8");
    const pastDate = new Date(oldTs + 1500);
    await fs.utimes(file, pastDate, pastDate);

    const adapter = new WorkBuddyAdapter({ workbuddyHome: tmpHome });
    const sessions = await adapter.listSessions("node-test");
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].state, "done");
    assert.equal(isRawNumericOrNoiseText(sessions[0].title), false);
    assert.equal(sessions[0].currentStep, "本轮任务完成");
  } finally {
    await fs.rm(tmpHome, { recursive: true, force: true });
  }
});
