import os from "node:os";
import path from "node:path";
import { AntigravityAdapter } from "@kivo/adapter-antigravity";
import { ClaudeCodeAdapter } from "@kivo/adapter-claude-code";
import { CodexAdapter } from "@kivo/adapter-codex";
import { CursorAdapter } from "@kivo/adapter-cursor";
import { DshAdapter } from "@kivo/adapter-dsh";
import { WorkBuddyAdapter } from "@kivo/adapter-workbuddy";
import { KivoLocalDaemon, type KivoDaemonOptions } from "./daemon.js";

export function createDefaultDaemon(options: KivoDaemonOptions = {}): KivoLocalDaemon {
  const kivoDir = path.join(os.homedir(), ".kivo");
  return new KivoLocalDaemon({
    policyFilePath: path.join(kivoDir, "policy.json"),
    nodeConfigFilePath: path.join(kivoDir, "node-config.json"),
    adapters: [
      new AntigravityAdapter(),
      new DshAdapter(),
      new CodexAdapter(),
      new WorkBuddyAdapter(),
      new ClaudeCodeAdapter(),
      new CursorAdapter(),
    ],
    ...options,
  });
}

export * from "./daemon.js";
export * from "./cua.js";
export * from "./agent-probe.js";
export * from "./handoff.js";
export { FileRoots, FileSource } from "./source-files.js";
