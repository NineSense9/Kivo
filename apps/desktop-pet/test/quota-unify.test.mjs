import test from "node:test";
import assert from "node:assert/strict";
import { unifyAgentQuotas } from "../web/src/lib/quotaUnify.ts";

test("R105 unifies same-account same-reset-cycle quotas by freshest timestamp and preserves stale snapshot", () => {
  const unified = unifyAgentQuotas([
    {
      type: "codex",
      node: { nodeId: "theresa", displayName: "Theresa", online: true },
      quota: {
        adapterType: "codex",
        source: "rollout",
        plan: "PRO",
        updatedAt: "2026-12-23T04:00:00Z",
        items: [{ label: "每周额度", remainingFraction: 0.25, resetAt: "2026-12-27T07:34:00Z" }],
      },
    },
    {
      type: "codex",
      node: { nodeId: "win-main", displayName: "WIN-0U9MBD4ERIP", online: true },
      quota: {
        adapterType: "codex",
        source: "rollout",
        plan: "PRO",
        updatedAt: "2026-12-23T14:00:00Z",
        items: [{ label: "每周额度", remainingFraction: 0.18, resetAt: "2026-12-27T07:35:00Z" }],
      },
    },
  ]);

  assert.equal(unified.length, 1);
  assert.equal(unified[0].primaryNode.nodeId, "win-main");
  assert.equal(unified[0].primaryQuota.items[0].remainingFraction, 0.18);
  assert.equal(unified[0].staleSnapshots.length, 1);
  assert.equal(unified[0].staleSnapshots[0].displayName, "Theresa");
  assert.match(unified[0].staleSnapshots[0].summary, /25%/);
});

test("R105 keeps distinct accounts or distinct reset cycles as separate cards", () => {
  const unified = unifyAgentQuotas([
    {
      type: "codex",
      node: { nodeId: "a", displayName: "HostA", online: true },
      quota: {
        adapterType: "codex",
        source: "rollout",
        account: "alice@example.com",
        updatedAt: "2026-12-23T14:00:00Z",
        items: [{ label: "每周额度", remainingFraction: 0.6, resetAt: "2026-12-27T07:34:00Z" }],
      },
    },
    {
      type: "codex",
      node: { nodeId: "b", displayName: "HostB", online: true },
      quota: {
        adapterType: "codex",
        source: "rollout",
        account: "bob@example.com",
        updatedAt: "2026-12-23T14:01:00Z",
        items: [{ label: "每周额度", remainingFraction: 0.9, resetAt: "2026-12-27T07:34:00Z" }],
      },
    },
  ]);
  assert.equal(unified.length, 2);
});
