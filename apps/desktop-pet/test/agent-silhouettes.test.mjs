import test from "node:test";
import assert from "node:assert/strict";
import { sampleBotSilhouette } from "../web/src/components/pixel/sprites.ts";

const AGENTS = ["codex", "antigravity", "claude-code", "dsh", "workbuddy"];

function symmetricDiffRatio(a, b) {
  let diff = 0;
  const union = new Set([...a, ...b]);
  for (const px of union) {
    if (!a.has(px) || !b.has(px)) diff++;
  }
  const maxBody = Math.max(a.size, b.size, 1);
  return {
    diffPixels: diff,
    vsBodyRatio: diff / maxBody,
    jaccardDistance: diff / Math.max(union.size, 1),
  };
}

test("v0.8.4 Agent v2 pixel silhouettes differ by >= 25% body pixels against v1 and across all 10 Agent pairs", () => {
  const v1 = sampleBotSilhouette("v1", "");
  assert.ok(v1.size >= 150, `Expected v1 silhouette to have >=150 pixels, got ${v1.size}`);

  const masks = new Map();
  for (const agent of AGENTS) {
    const m = sampleBotSilhouette("v2", agent, "idle", 0);
    assert.ok(m.size >= 120, `Expected ${agent} v2 silhouette to have >=120 pixels, got ${m.size}`);
    masks.set(agent, m);

    const vsV1 = symmetricDiffRatio(v1, m);
    assert.ok(
      vsV1.vsBodyRatio >= 0.25,
      `Expected ${agent} v2 vs classic v1 silhouette diff >= 25%, got ${(vsV1.vsBodyRatio * 100).toFixed(1)}% (${vsV1.diffPixels} px)`,
    );
  }

  for (let i = 0; i < AGENTS.length; i++) {
    for (let j = i + 1; j < AGENTS.length; j++) {
      const a = AGENTS[i];
      const b = AGENTS[j];
      const cmp = symmetricDiffRatio(masks.get(a), masks.get(b));
      assert.ok(
        cmp.vsBodyRatio >= 0.25,
        `Expected ${a} vs ${b} silhouette diff >= 25%, got ${(cmp.vsBodyRatio * 100).toFixed(1)}% (${cmp.diffPixels} px)`,
      );
    }
  }
});
