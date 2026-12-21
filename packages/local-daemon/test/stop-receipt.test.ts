import test from "node:test";
import assert from "node:assert/strict";
import { AntigravityAdapter } from "@kivo/adapter-antigravity";
import { ClaudeCodeAdapter } from "@kivo/adapter-claude-code";
import { CodexAdapter } from "@kivo/adapter-codex";
import { CursorAdapter } from "@kivo/adapter-cursor";
import { DshAdapter } from "@kivo/adapter-dsh";

for (const Adapter of [AntigravityAdapter, ClaudeCodeAdapter, CodexAdapter, CursorAdapter, DshAdapter]) {
  test(Adapter.name + " cannot confirm stopping an untracked process", async () => {
    const adapter = new Adapter();
    await assert.rejects(adapter.abortSession("fixture-no-process"), /process/i);
  });
}
