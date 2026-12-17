import test from "node:test";
import assert from "node:assert/strict";
import {
  aggregateAgentStates,
  buildAvatarVisualState,
  createDefaultPolicyConfig,
  evaluatePolicy,
  mergeLocalAndCloudDecisions,
} from "../src/index.js";

test("observer tier allows read actions and denies mutating actions", () => {
  const cfg = createDefaultPolicyConfig("observer");
  assert.equal(
    evaluatePolicy(cfg, { nodeId: "pc-1", adapterType: "codex", actionClass: "read_status" }).decision,
    "allow"
  );
  assert.equal(
    evaluatePolicy(cfg, { nodeId: "pc-1", adapterType: "codex", actionClass: "dispatch_task" }).decision,
    "deny"
  );
});

test("copilot tier requires approval for sensitive actions and outside whitelist", () => {
  const cfg = createDefaultPolicyConfig("copilot");
  cfg.workspaceWhitelist = ["D:\\Kivo"];

  assert.equal(
    evaluatePolicy(cfg, {
      nodeId: "pc-1",
      adapterType: "antigravity",
      actionClass: "dispatch_task",
      workspacePath: "D:\\Kivo\\packages",
    }).decision,
    "allow"
  );

  assert.equal(
    evaluatePolicy(cfg, {
      nodeId: "pc-1",
      adapterType: "antigravity",
      actionClass: "dispatch_task",
      workspacePath: "C:\\Windows",
    }).decision,
    "require_approval"
  );

  assert.equal(
    evaluatePolicy(cfg, {
      nodeId: "pc-1",
      adapterType: "dsh",
      actionClass: "desktop_cua",
      workspacePath: "D:\\Kivo",
    }).decision,
    "require_approval"
  );
});

test("blacklist always denies even in autopilot tier", () => {
  const cfg = createDefaultPolicyConfig("autopilot");
  const res = evaluatePolicy(cfg, {
    nodeId: "pc-1",
    adapterType: "dsh",
    actionClass: "run_command",
    command: "git push --force origin main",
  });
  assert.equal(res.decision, "deny");
});

test("custom rule priority overrides tier defaults", () => {
  const cfg = createDefaultPolicyConfig("copilot");
  cfg.rules = [
    {
      id: "allow-cua-home",
      scopeNode: "home-pc",
      scopeAgent: "dsh",
      actionClass: "desktop_cua",
      decision: "allow",
      priority: 10,
    },
  ];
  const res = evaluatePolicy(cfg, {
    nodeId: "home-pc",
    adapterType: "dsh",
    actionClass: "desktop_cua",
  });
  assert.equal(res.decision, "allow");
  assert.equal(res.matchedRuleId, "allow-cua-home");
});

test("defense-in-depth merge picks stricter decision", () => {
  assert.equal(mergeLocalAndCloudDecisions("allow", "require_approval"), "require_approval");
  assert.equal(mergeLocalAndCloudDecisions("allow", "deny"), "deny");
  assert.equal(mergeLocalAndCloudDecisions("require_approval", "allow"), "require_approval");
});

test("state aggregation prioritizes waiting_approval and error", () => {
  assert.equal(aggregateAgentStates([{ state: "idle" }, { state: "running" }]), "running");
  assert.equal(
    aggregateAgentStates([{ state: "running" }, { state: "waiting_approval" }, { state: "error" }]),
    "waiting_approval"
  );

  const visual = buildAvatarVisualState([
    {
      nodeId: "pc-1",
      displayName: "Main PC",
      hostname: "pc-1",
      osPlatform: "win32",
      arch: "x64",
      online: true,
      lastHeartbeatAt: new Date().toISOString(),
      tags: ["workstation"],
      adapters: [],
      sessions: [
        {
          sessionId: "s1",
          nodeId: "pc-1",
          adapterType: "antigravity",
          title: "Build Kivo",
          state: "running",
          updatedAt: new Date().toISOString(),
        },
      ],
      pendingApprovals: [],
    },
  ]);
  assert.equal(visual.aggregateState, "running");
  assert.equal(visual.activeSessions, 1);
  assert.equal(visual.onlineNodes, 1);
});
