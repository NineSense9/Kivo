import test from "node:test";
import assert from "node:assert/strict";
import { createDefaultPolicyConfig, type AgentAdapter } from "@kivo/protocol";
import { KivoLocalDaemon } from "../src/daemon.js";

function createFakeAdapter(): AgentAdapter & { dispatched: string[] } {
  const dispatched: string[] = [];
  return {
    type: "dsh",
    displayName: "Fake DSH",
    dispatched,
    async discover() {
      return {
        type: "dsh",
        displayName: "Fake DSH",
        installed: true,
        running: false,
        capabilities: {
          l1Watch: true,
          l2Dispatch: true,
          l2Approve: false,
          l2Abort: true,
          l2FocusWindow: false,
        },
      };
    },
    async listSessions(nodeId: string) {
      return dispatched.map((prompt, i) => ({
        sessionId: `fake-${i + 1}`,
        nodeId,
        adapterType: "dsh",
        title: prompt,
        state: "running" as const,
        updatedAt: new Date().toISOString(),
      }));
    },
    async dispatchTask(req) {
      dispatched.push(req.prompt);
      return { sessionId: `fake-${dispatched.length}`, message: "Fake dispatched" };
    },
  };
}

test("local daemon handles policy approval, resolution, and webhook hook ingestion", async () => {
  const fake = createFakeAdapter();
  const policy = createDefaultPolicyConfig("copilot");
  policy.workspaceWhitelist = ["D:\\Kivo"];

  const daemon = new KivoLocalDaemon({
    port: 0,
    pollIntervalMs: 0,
    nodeId: "test-pc",
    displayName: "Test PC",
    initialPolicy: policy,
    adapters: [fake],
  });

  const { host, port } = await daemon.start();
  const baseUrl = `http://${host}:${port}`;

  try {
    // 1. Dispatch outside whitelist -> requires approval (HTTP 202)
    const r1 = await fetch(`${baseUrl}/api/dispatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        adapterType: "dsh",
        prompt: "Inspect C drive logs",
        workspacePath: "C:\\Outside",
      }),
    });
    assert.equal(r1.status, 202);
    const body1 = (await r1.json()) as { requiresApproval: boolean; approvalId: string };
    assert.equal(body1.requiresApproval, true);
    assert.equal(fake.dispatched.length, 0);

    // 2. Approve it -> executes held task
    const r2 = await fetch(`${baseUrl}/api/approvals/${body1.approvalId}/resolve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ allow: true, resolvedBy: "owner" }),
    });
    assert.equal(r2.status, 200);
    assert.equal(fake.dispatched.length, 1);

    // 3. Ingest WorkBuddy PermissionRequest hook -> visual state becomes waiting_approval
    const r3 = await fetch(`${baseUrl}/api/hooks/workbuddy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        event: "PermissionRequest",
        sessionId: "wb-99",
        title: "Export quarterly report",
      }),
    });
    assert.equal(r3.status, 200);

    const stateRes = await fetch(`${baseUrl}/api/state`);
    const stateJson = (await stateRes.json()) as {
      visual: { aggregateState: string; pendingApprovals: number };
    };
    assert.equal(stateJson.visual.aggregateState, "waiting_approval");
    assert.equal(stateJson.visual.pendingApprovals, 1);

    // 4. Switch to observer tier -> mutating dispatch denied (HTTP 403)
    await fetch(`${baseUrl}/api/policy`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tier: "observer" }),
    });
    const r4 = await fetch(`${baseUrl}/api/dispatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        adapterType: "dsh",
        prompt: "Run build",
        workspacePath: "D:\\Kivo",
      }),
    });
    assert.equal(r4.status, 403);
  } finally {
    await daemon.stop();
  }
});
