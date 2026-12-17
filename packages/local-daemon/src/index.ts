import os from "node:os";
import path from "node:path";
import { AntigravityAdapter } from "@kivo/adapter-antigravity";
import { CodexAdapter } from "@kivo/adapter-codex";
import { DshAdapter } from "@kivo/adapter-dsh";
import { WorkBuddyAdapter } from "@kivo/adapter-workbuddy";
import { KivoLocalDaemon, type KivoDaemonOptions } from "./daemon.js";

export function createDefaultDaemon(options: KivoDaemonOptions = {}): KivoLocalDaemon {
  const defaultPolicyPath = path.join(os.homedir(), ".kivo", "policy.json");
  return new KivoLocalDaemon({
    policyFilePath: defaultPolicyPath,
    adapters: [
      new AntigravityAdapter(),
      new DshAdapter(),
      new CodexAdapter(),
      new WorkBuddyAdapter(),
    ],
    ...options,
  });
}

export * from "./daemon.js";
