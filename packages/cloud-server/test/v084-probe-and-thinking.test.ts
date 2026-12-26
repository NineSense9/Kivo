import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { antigravityUsageReader } from "@kivo/adapter-antigravity";
import { KivoLocalDaemon } from "@kivo/daemon";
import { createDefaultPolicyConfig, UsageLedger, type AgentAdapter } from "@kivo/protocol";
import { KivoCloudServer } from "../src/index.js";

function encodeVarint(n: number): Buffer {
  const bytes: number[] = [];
  let v = BigInt(n);
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

function encodeSubmsg(field: number, inner: Buffer): Buffer {
  return Buffer.concat([encodeVarint((field << 3) | 2), encodeVarint(inner.length), inner]);
}

function encodeIntField(field: number, val: number): Buffer {
  return Buffer.concat([encodeVarint((field << 3) | 0), encodeVarint(val)]);
}

function buildStepMetadataProto(unixSec: number, input: number, cache: number, output: number, thinking: number): Buffer {
  const ts = Buffer.concat([encodeIntField(1, unixSec), encodeIntField(2, 420_000_000)]);
  const usage = Buffer.concat([
    encodeIntField(1, 1535),
    encodeIntField(2, input),
    encodeIntField(3, output),
    encodeIntField(5, cache),
    encodeIntField(9, thinking),
    encodeIntField(10, Math.max(0, output - thinking)),
  ]);
  return Buffer.concat([encodeSubmsg(1, ts), encodeSubmsg(9, usage)]);
}

test("v0.8.4 Antigravity conversations/*.db thinking_tokens reconciles with transcript.jsonl without double-counting and captures DB-only steps", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-agy-dbthink-"));
  try {
    const id = "9637c84a-1486-4eb7-badb-898a871fb824";
    const logDir = path.join(tmp, "brain", id, ".system_generated", "logs");
    const convDir = path.join(tmp, "conversations");
    await fs.mkdir(logDir, { recursive: true });
    await fs.mkdir(convDir, { recursive: true });

    const baseSec = Math.floor(Date.now() / 1000) - 120;
    const transcriptLine = JSON.stringify({
      step_index: 1,
      type: "PLANNER_RESPONSE",
      created_at: new Date(baseSec * 1000).toISOString(),
      model: "gemini-4-carbon-high",
      input_tokens: 4000,
      cache_read_tokens: 12000,
      output_tokens: 900,
    });
    await fs.writeFile(path.join(logDir, "transcript.jsonl"), transcriptLine + "\n", "utf8");

    const dbFile = path.join(convDir, `${id}.db`);
    const db = new DatabaseSync(dbFile);
    db.exec(
      "CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL, status INTEGER NOT NULL DEFAULT 0, metadata BLOB)",
    );
    const ins = db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, 15, ?)");
    ins.run(1, buildStepMetadataProto(baseSec, 4000, 12000, 900, 520));
    ins.run(5, buildStepMetadataProto(baseSec + 15, 1500, 16000, 600, 350));
    db.close();

    const reader = antigravityUsageReader(tmp);
    const readings = await reader();
    assert.equal(readings.length, 3);

    const ledger = new UsageLedger(path.join(tmp, "node-config.json"));
    try {
      assert.equal(ledger.captureHistory("ninesense", readings, "antigravity"), true);
      const out = ledger.read(0);
      assert.equal(out.mode, "sqlite");
      assert.equal(out.rows.length, 2, "Must deduplicate matching transcript+DB turn and include DB-only turn");
      const step5 = out.rows.find((r: any) => r.output === 600) as any;
      const step1 = out.rows.find((r: any) => r.output === 900) as any;
      assert.ok(step1);
      assert.equal(step1.model, "gemini-4-carbon-high");
      assert.equal(step1.thinking, 520);
      assert.ok(step5);
      assert.equal(step5.thinking, 350);
    } finally {
      ledger.close();
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
});

test("v0.8.4 Coding Agent Probe detects healthy flagship, degraded thinking/accuracy drop, and PRNG uniform cheating across cluster RPC", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-probe-e2e-"));
  let phase: "healthy" | "degraded" | "uniform" = "healthy";

  // 50-number sample calibrated to ~34% end37 (17/50), ~10% end05 (5/50), ~28% primes (14/50), balanced across 1..355
  const flagshipPool = [
    17, 28, 37, 45, 58, 67, 74, 83, 92, 98, 107, 114, 123, 130, 138, 147, 152, 163, 168, 174, 183, 188, 195, 204, 213,
    218, 227, 234, 243, 248, 257, 264, 273, 280, 288, 297, 304, 313, 322, 335, 344, 19, 61, 109, 151, 199, 241, 283, 126, 176,
  ];

  const mockCodex: AgentAdapter = {
    type: "codex",
    displayName: "Codex",
    async discover() {
      return {
        type: "codex",
        displayName: "Codex",
        installed: true,
        running: false,
        capabilities: { l1Observe: true, l1Watch: true, l2Dispatch: true, l2Resume: true, l2Approve: false, l2Abort: true, l2FocusWindow: false },
      };
    },
    async listSessions() {
      return [];
    },
    async getSessionDetail() {
      return null;
    },
  };

  const daemon = new KivoLocalDaemon({
    host: "127.0.0.1",
    port: 0,
    pollIntervalMs: 0,
    nodeId: "ninesense-win32",
    displayName: "NineSense",
    nodeConfigFilePath: path.join(tmp, "node.json"),
    initialPolicy: { ...createDefaultPolicyConfig("autopilot"), mode: "turbo" },
    adapters: [mockCodex],
    probeRunner: async ({ prompt }) => {
      if (prompt.includes("PROPOSE(14)")) {
        return phase === "degraded"
          ? { text: '{"epoch":3,"leader":"N2","committedSum":47}', firstTokenMs: 410, totalMs: 900, inputTokens: 220, outputTokens: 200, thinkingTokens: 18, reportedModel: "gpt-5.2-codex" }
          : { text: '{"epoch":5,"leader":"N2","committedSum":47}', firstTokenMs: 520, totalMs: 2100, inputTokens: 220, outputTokens: 500, thinkingTokens: 360, reportedModel: "gpt-5.2-codex" };
      }
      if (prompt.includes("fetchPacket")) {
        return phase === "degraded"
          ? { text: '{"poisonedCacheCleanup":false,"utf8ByteTruncation":true,"fixApi":"Buffer.alloc"}', firstTokenMs: 390, totalMs: 850, inputTokens: 260, outputTokens: 180, thinkingTokens: 12, reportedModel: "gpt-5.2-codex" }
          : { text: '{"poisonedCacheCleanup":true,"utf8ByteTruncation":true,"fixApi":"Buffer.from"}', firstTokenMs: 540, totalMs: 2250, inputTokens: 260, outputTokens: 480, thinkingTokens: 340, reportedModel: "gpt-5.2-codex" };
      }
      if (prompt.includes("JSON 数组")) {
        return {
          text: '[{"id":"P1","prime":59,"word":"flux"},{"id":"P2","prime":53,"word":"myth"},{"id":"P3","prime":47,"word":"grid"},{"id":"P4","prime":43,"word":"sync"}]',
          firstTokenMs: 480,
          totalMs: 1800,
          inputTokens: 210,
          outputTokens: 400,
          thinkingTokens: phase === "degraded" ? 15 : 280,
          reportedModel: "gpt-5.2-codex",
        };
      }
      if (phase === "uniform") {
        const nums = Array.from({ length: 330 }, (_, i) => ((i * 137 + 53) % 355) + 1);
        return { text: nums.join(" "), firstTokenMs: 300, totalMs: 900, inputTokens: 120, outputTokens: 320, thinkingTokens: 40 };
      }
      const nums = Array.from({ length: 330 }, (_, i) => flagshipPool[(i * 7 + 3) % flagshipPool.length]);
      return { text: nums.join(" "), firstTokenMs: 510, totalMs: 1950, inputTokens: 120, outputTokens: 420, thinkingTokens: phase === "degraded" ? 20 : 290, reportedModel: "gpt-5.2-codex" };
    },
  });

  const dAddr = await daemon.start();
  const cloud = new KivoCloudServer({
    host: "127.0.0.1",
    port: 0,
    managed: true,
    configFilePath: path.join(tmp, "cloud.json"),
    localDaemonUrl: `http://127.0.0.1:${dAddr.port}`,
    initialPolicy: { ...createDefaultPolicyConfig("autopilot"), mode: "turbo" },
    discoveryPort: false,
  });
  const cAddr = await cloud.start();
  await daemon.updateUplink({ cloudUrl: `ws://127.0.0.1:${cAddr.port}/ws/node` });

  for (let i = 0; i < 40; i++) {
    if (cloud.getClusterSnapshot().visual.onlineNodes === 1) break;
    await new Promise((r) => setTimeout(r, 40));
  }

  try {
    const base = `http://127.0.0.1:${cAddr.port}`;
    // Seed a custom reference profile for the synthetic fixture pool OR use real Dubias detector if cached
    const imp0 = (await (
      await fetch(`${base}/api/nodes/ninesense-win32/probe/reference-bank`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          profiles: [{ id: "custom-lab-model", family: "Lab Custom v1", vendor: "openai", samples: flagshipPool }],
        }),
      })
    ).json()) as any;
    assert.equal(imp0.imported, 1);

    const r1 = (await (
      await fetch(`${base}/api/nodes/ninesense-win32/probe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ adapterType: "codex", mode: "full", rounds: 3 }),
      })
    ).json()) as any;
    assert.equal(r1.capability.passed, 3);
    assert.equal(r1.baselineComparison.verdict, "healthy");
    assert.ok(r1.telemetry.thinkingRatio > 0.65);

    phase = "degraded";
    const r2 = (await (
      await fetch(`${base}/api/nodes/ninesense-win32/probe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ adapterType: "codex", mode: "capability" }),
      })
    ).json()) as any;
    assert.equal(r2.capability.passed, 1);
    assert.equal(r2.baselineComparison.verdict, "degraded");
    assert.ok(r2.baselineComparison.thinkingDeltaPct <= -80);

    phase = "uniform";
    const r3 = (await (
      await fetch(`${base}/api/nodes/ninesense-win32/probe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ adapterType: "codex", mode: "fingerprint", rounds: 3 }),
      })
    ).json()) as any;
    assert.equal(r3.fingerprint.topMatch.id, "uniform-prng-code");
    assert.equal(r3.fingerprint.cheatingSuspected, true);
    assert.equal(r3.baselineComparison.verdict, "mismatch");
  } finally {
    await daemon.stop();
    await cloud.stop();
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
});
