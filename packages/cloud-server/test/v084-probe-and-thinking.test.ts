import assert from "node:assert/strict";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { antigravityUsageReader } from "@kivo/adapter-antigravity";
import {
  defaultCliProbeRunner,
  findCodexProbeSessionFiles,
  evaluateProbeVerdictAndSummary,
  probeModelsEquivalent,
  AgentProbeService,
  KivoLocalDaemon,
} from "@kivo/daemon";
import { createDefaultPolicyConfig, UsageLedger, type AgentAdapter } from "@kivo/protocol";
import { KivoCloudServer } from "../src/index.js";

const FIXTURE_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../test/fixtures/dubias-sample-profiles.json",
);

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

async function waitForProbeJob(base: string, nodeId: string, jobId: string): Promise<any> {
  for (let i = 0; i < 80; i++) {
    const res = await fetch(`${base}/api/nodes/${nodeId}/probe/jobs/${jobId}`);
    assert.equal(res.status, 200);
    const job = (await res.json()) as any;
    if (job.status !== "running") return job;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Probe job ${jobId} did not finish in time`);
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

test("v0.8.4 Antigravity DB reader never freezes newest steps on 256-row batch cap and re-reads streaming tail step after thinking_tokens arrive", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-agy-batch-tail-"));
  try {
    const id = "9637c84a-1486-4eb7-badb-898a871fb824";
    const logDir = path.join(tmp, "brain", id, ".system_generated", "logs");
    const convDir = path.join(tmp, "conversations");
    await fs.mkdir(logDir, { recursive: true });
    await fs.mkdir(convDir, { recursive: true });

    // 180 turns in transcript (>160 transcript cap) + 115 completed steps in DB (>96 remaining batch budget, <128!)
    // plus 1 in-progress streaming tail step (idx=200) that initially has timestamp metadata WITHOUT usage!
    const baseSec = Math.floor(Date.now() / 1000) - 500;
    const trLines: string[] = [];
    for (let i = 1; i <= 180; i++) {
      trLines.push(
        JSON.stringify({
          step_index: i,
          type: "PLANNER_RESPONSE",
          created_at: new Date((baseSec + i) * 1000).toISOString(),
          model: "gemini-4-carbon-high",
          input_tokens: 1000 + i,
          cache_read_tokens: 5000,
          output_tokens: 200 + i,
        }),
      );
    }
    await fs.writeFile(path.join(logDir, "transcript.jsonl"), trLines.join("\n") + "\n", "utf8");

    const dbFile = path.join(convDir, `${id}.db`);
    const db = new DatabaseSync(dbFile);
    db.exec(
      "CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL, status INTEGER NOT NULL DEFAULT 3, metadata BLOB)",
    );
    const ins = db.prepare("INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, 15, ?, ?)");
    // Populate thinking_tokens for the newest 115 turns (i = 66..180)
    for (let i = 66; i <= 180; i++) {
      ins.run(i, 3, buildStepMetadataProto(baseSec + i, 1000 + i, 5000, 200 + i, 80 + (i % 50)));
    }
    // Insert an in-progress streaming tail step (idx=200, status=1) with ONLY field 1 timestamp (no field 9 usage yet!)
    const partialTsOnly = encodeSubmsg(1, Buffer.concat([encodeIntField(1, baseSec + 200), encodeIntField(2, 0)]));
    ins.run(200, 1, partialTsOnly);
    db.close();

    const reader = antigravityUsageReader(tmp);
    const ledger = new UsageLedger(path.join(tmp, "node-config.json"));
    try {
      // Drain all initial batches
      for (let pass = 0; pass < 8; pass++) {
        const batch = await reader();
        if (batch.length > 0) ledger.captureHistory("ninesense", batch, "antigravity");
      }
      const snap1 = ledger.read(0);
      assert.equal(snap1.rows.length, 180);
      // Verify the VERY NEWEST completed step (i=180) was NOT frozen out by the 256-row batch boundary!
      const newest180 = snap1.rows.find((r: any) => r.output === 380) as any;
      assert.ok(newest180, "Newest step 180 must exist");
      assert.equal(newest180.thinking, 80 + (180 % 50), "Newest step 180 must have thinking_tokens reconciled");

      // Now complete the streaming tail step (idx=200 -> status=3 with field 9 usage + thinking=444)
      const db2 = new DatabaseSync(dbFile);
      db2
        .prepare("UPDATE steps SET status=3, metadata=? WHERE idx=200")
        .run(buildStepMetadataProto(baseSec + 200, 3200, 6000, 777, 444));
      db2.close();

      const tailBatch = await reader();
      assert.ok(tailBatch.length >= 1, "Completed tail step 200 must not have been skipped by lastIdx");
      ledger.captureHistory("ninesense", tailBatch, "antigravity");
      const snap2 = ledger.read(0);
      const step200 = snap2.rows.find((r: any) => r.output === 777) as any;
      assert.ok(step200, "Completed tail step 200 must be captured");
      assert.equal(step200.thinking, 444);
    } finally {
      ledger.close();
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
});

test("v0.8.4 offline async probe jobs, schema-3 standalone records, secret redaction, verified session cleanup, retry & cancel", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-probe-e2e-"));
  let phase: "healthy" | "degraded" | "uniform" | "agy_cleanup" | "agy_slow_cancel" = "healthy";
  let simulateCleanupFailureOnce = true;
  const cleanedBatches: Array<{ adapterType: string; ids: string[] }> = [];

  const sampleProfiles = JSON.parse(await fs.readFile(FIXTURE_PATH, "utf8")) as Array<{
    id: string;
    family: string;
    vendor: string;
    samples: number[];
  }>;
  const flagshipPool = sampleProfiles[0].samples;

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

  const mockAgy: AgentAdapter = {
    type: "antigravity",
    displayName: "Antigravity",
    async discover() {
      return {
        type: "antigravity",
        displayName: "Antigravity",
        installed: true,
        running: false,
        capabilities: {
          l1Observe: true,
          l1Watch: true,
          l2Dispatch: true,
          l2Resume: true,
          l2Approve: false,
          l2Abort: true,
          l2FocusWindow: false,
          workspaceDispatch: true,
        },
      };
    },
    async listSessions() {
      return [];
    },
    async getSessionDetail() {
      return null;
    },
  };

  let agySeq = 0;
  const spawnedAgyUuids = [
    "11111111-2222-4333-8444-555555555501",
    "11111111-2222-4333-8444-555555555502",
    "11111111-2222-4333-8444-555555555503",
    "11111111-2222-4333-8444-555555555504",
  ];

  const daemon = new KivoLocalDaemon({
    host: "127.0.0.1",
    port: 0,
    pollIntervalMs: 0,
    nodeId: "ninesense-win32",
    displayName: "NineSense",
    nodeConfigFilePath: path.join(tmp, "node.json"),
    // Offline isolation (S5.4): never access network or ~/.kivo!
    probeDetectorCachePath: path.join(tmp, "offline-dubias-detector.bin"),
    probeAllowNetworkLoad: false,
    initialPolicy: { ...createDefaultPolicyConfig("autopilot"), mode: "turbo" },
    adapters: [mockCodex, mockAgy],
    probeCleanupHandler: async ({ adapterType, conversationIds }) => {
      cleanedBatches.push({ adapterType, ids: [...conversationIds] });
      const now = new Date().toISOString();
      if (adapterType === "antigravity" && simulateCleanupFailureOnce && conversationIds.length >= 2) {
        simulateCleanupFailureOnce = false;
        return {
          items: conversationIds.map((id, idx) =>
            idx === 0
              ? { conversationId: id, adapterType, status: "cleaned" as const, verifiedAt: now }
              : { conversationId: id, adapterType, status: "failed" as const, verifiedAt: now, error: "模拟临时文件占用" },
          ),
          allClean: false,
          cleanedCount: 1,
          failedCount: conversationIds.length - 1,
          lastCheckedAt: now,
        };
      }
      return {
        items: conversationIds.length
          ? conversationIds.map((id) => ({ conversationId: id, adapterType, status: "cleaned" as const, verifiedAt: now }))
          : [{ conversationId: "ephemeral", adapterType, status: "not_needed" as const, verifiedAt: now }],
        allClean: true,
        cleanedCount: conversationIds.length,
        failedCount: 0,
        lastCheckedAt: now,
      };
    },
    probeRunner: async ({ adapterType, prompt, signal, onConversationId }) => {
      if (phase === "agy_slow_cancel") {
        const cid = spawnedAgyUuids[3];
        onConversationId?.(cid);
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, 10_000);
          signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(t);
              reject(new Error("测智任务已取消"));
            },
            { once: true },
          );
        });
      }
      const conversationId = adapterType === "antigravity" ? spawnedAgyUuids[agySeq++ % 3] : undefined;
      if (conversationId) onConversationId?.(conversationId);

      if (prompt.includes("PROPOSE(14)")) {
        return phase === "degraded"
          ? { text: '{"epoch":3,"leader":"N2","committedSum":47}', firstTokenMs: 410, totalMs: 900, inputTokens: 14200, outputTokens: 200, thinkingTokens: 18, reportedModel: "gpt-5.2-codex", conversationId }
          : {
              // Embed a synthetic API key to verify standalone detail file automatically redacts secrets!
              text: '{"epoch":5,"leader":"N2","committedSum":47} // debug sk-live-SuperSecretToken123456789',
              firstTokenMs: 520,
              totalMs: 2100,
              inputTokens: 14200,
              outputTokens: 500,
              thinkingTokens: 360,
              reportedModel: adapterType === "antigravity" ? "gemini-4-neon" : "gpt-5.2-codex",
              conversationId,
            };
      }
      if (prompt.includes("fetchPacket")) {
        return phase === "degraded"
          ? { text: '{"poisonedCacheCleanup":false,"utf8ByteTruncation":true,"fixApi":"Buffer.alloc"}', firstTokenMs: 390, totalMs: 850, inputTokens: 14600, outputTokens: 180, thinkingTokens: 12, reportedModel: "gpt-5.2-codex", conversationId }
          : { text: '{"poisonedCacheCleanup":true,"utf8ByteTruncation":true,"fixApi":"Buffer.from"}', firstTokenMs: 540, totalMs: 2250, inputTokens: 14600, outputTokens: 480, thinkingTokens: 340, reportedModel: adapterType === "antigravity" ? "gemini-4-neon" : "gpt-5.2-codex", conversationId };
      }
      if (prompt.includes("JSON 数组")) {
        return {
          text: '[{"id":"P1","prime":59,"word":"flux"},{"id":"P2","prime":53,"word":"myth"},{"id":"P3","prime":47,"word":"grid"},{"id":"P4","prime":43,"word":"sync"}]',
          firstTokenMs: 480,
          totalMs: 1800,
          inputTokens: 14100,
          outputTokens: 400,
          thinkingTokens: phase === "degraded" ? 15 : 280,
          reportedModel: adapterType === "antigravity" ? "gemini-4-neon" : "gpt-5.2-codex",
          conversationId,
        };
      }
      if (phase === "uniform") {
        const nums = Array.from({ length: 330 }, (_, i) => ((i * 137 + 53) % 355) + 1);
        return { text: nums.join(" "), firstTokenMs: 300, totalMs: 900, inputTokens: 15000, outputTokens: 320, thinkingTokens: 40, conversationId };
      }
      const nums = Array.from({ length: 330 }, (_, i) => flagshipPool[(i * 7 + 3) % flagshipPool.length]);
      return { text: nums.join(" "), firstTokenMs: 510, totalMs: 1950, inputTokens: 15000, outputTokens: 420, thinkingTokens: phase === "degraded" ? 20 : 290, reportedModel: "gpt-5.2-codex", conversationId };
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
    // 1. Seed bundled offline fixture profiles without touching internet or ~/.kivo
    const imp0 = (await (
      await fetch(`${base}/api/nodes/ninesense-win32/probe/reference-bank`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profiles: sampleProfiles }),
      })
    ).json()) as any;
    assert.equal(imp0.imported, 2);

    // 2. Async background full probe -> returns 202 + jobId immediately -> poll until completed
    const start1 = await fetch(`${base}/api/nodes/ninesense-win32/probe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ adapterType: "codex", mode: "full", rounds: 3 }),
    });
    assert.equal(start1.status, 202);
    const start1Json = (await start1.json()) as any;
    assert.equal(start1Json.async, true);
    const job1 = await waitForProbeJob(base, "ninesense-win32", start1Json.jobId);
    assert.equal(job1.status, "completed");
    const r1 = job1.record;
    assert.equal(r1.schema, 3);
    assert.equal(r1.capability.passed, 3);
    assert.equal(r1.baselineComparison.verdict, "healthy");
    assert.ok(r1.telemetry.thinkingRatio > 0.65);
    assert.equal(r1.telemetry.estimatedCostUsd, undefined, "cost is computed in the UI from the shared meter price table");
    // Index record strips bulky rawExcerpt & roundSamples
    assert.equal(r1.capability.cases[0].rawExcerpt, undefined);
    assert.equal(r1.fingerprint.roundSamples, undefined);

    // Standalone detail endpoint returns full rawExcerpt (with secret redacted!) & 3-round integer sequences
    const detail1 = (await (await fetch(`${base}/api/nodes/ninesense-win32/probe/records/${r1.probeId}`)).json()) as any;
    assert.equal(detail1.schema, 3);
    assert.equal(detail1.capability.cases[0].rawExcerpt.includes("SuperSecretToken"), false, "Secret must be redacted");
    assert.equal(detail1.capability.cases[0].rawExcerpt.includes("sk-[REDACTED]"), true);
    assert.equal(detail1.fingerprint.roundSamples.length, 3);
    assert.equal(detail1.fingerprint.roundSamples[0].numbers.length, detail1.fingerprint.roundSamples[0].expectedCount);
    assert.ok(detail1.fingerprint.roundSamples[0].numbers.length >= 250);
    assert.equal(fsSync.existsSync(path.join(tmp, "probes", `${r1.probeId}.json`)), true);

    // 3. Degraded thinking & capability accuracy drop detection
    phase = "degraded";
    const start2 = (await (
      await fetch(`${base}/api/nodes/ninesense-win32/probe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ adapterType: "codex", mode: "capability" }),
      })
    ).json()) as any;
    const job2 = await waitForProbeJob(base, "ninesense-win32", start2.jobId);
    assert.equal(job2.record.capability.passed, 1);
    assert.equal(job2.record.baselineComparison.verdict, "degraded");
    assert.ok(job2.record.baselineComparison.thinkingDeltaPct <= -80);

    // 4. Uniform PRNG cheating detection
    phase = "uniform";
    const start3 = (await (
      await fetch(`${base}/api/nodes/ninesense-win32/probe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ adapterType: "codex", mode: "fingerprint", rounds: 3 }),
      })
    ).json()) as any;
    const job3 = await waitForProbeJob(base, "ninesense-win32", start3.jobId);
    assert.equal(job3.record.fingerprint.topMatch.id, "uniform-prng-code");
    assert.equal(job3.record.fingerprint.cheatingSuspected, true);
    assert.equal(job3.record.baselineComparison.verdict, "mismatch");

    // 5. Antigravity post-probe conversation cleanup + retry-cleanup on partial failure
    phase = "agy_cleanup";
    const start4 = (await (
      await fetch(`${base}/api/nodes/ninesense-win32/probe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ adapterType: "antigravity", mode: "capability" }),
      })
    ).json()) as any;
    const job4 = await waitForProbeJob(base, "ninesense-win32", start4.jobId);
    assert.equal(job4.record.cleanup.cleanedCount, 1);
    assert.equal(job4.record.cleanup.failedCount, 2);
    assert.equal(job4.record.cleanup.allClean, false);

    // Retry cleanup -> cleans only the 2 failed UUIDs and updates standalone detail + index
    const retried = (await (
      await fetch(`${base}/api/nodes/ninesense-win32/probe/records/${job4.record.probeId}/retry-cleanup`, {
        method: "POST",
      })
    ).json()) as any;
    assert.equal(retried.cleanup.allClean, true);
    assert.equal(retried.cleanup.cleanedCount, 3);
    assert.equal(retried.cleanup.failedCount, 0);

    // 6. Mid-probe cancellation cleans up already-spawned conversation UUIDs!
    phase = "agy_slow_cancel";
    const batchesBeforeCancel = cleanedBatches.length;
    const start5 = (await (
      await fetch(`${base}/api/nodes/ninesense-win32/probe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ adapterType: "antigravity", mode: "capability" }),
      })
    ).json()) as any;
    await new Promise((r) => setTimeout(r, 40));
    const cancelled = (await (
      await fetch(`${base}/api/nodes/ninesense-win32/probe/jobs/${start5.jobId}/cancel`, { method: "POST" })
    ).json()) as any;
    assert.equal(cancelled.status, "cancelled");
    assert.ok(cleanedBatches.length > batchesBeforeCancel, "Cancelled probe must clean up spawned conversation IDs");
    assert.deepEqual(cleanedBatches[cleanedBatches.length - 1].ids, [spawnedAgyUuids[3]]);

    // 7. Deleting a record removes both the index entry and standalone probes/<probeId>.json
    const delRes = (await (
      await fetch(`${base}/api/nodes/ninesense-win32/probe/records/${r1.probeId}`, { method: "DELETE" })
    ).json()) as any;
    assert.equal(delRes.deleted, true);
    assert.equal(fsSync.existsSync(path.join(tmp, "probes", `${r1.probeId}.json`)), false);
  } finally {
    await daemon.stop();
    await cloud.stop();
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
});

test("v0.8.4 Claude Code / CLI upstream no-response watchdog reports model-aware diagnostic instead of generic timeout", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-probe-watchdog-"));
  const prevClaudeBin = process.env.KIVO_CLAUDE_BIN;
  try {
    // Create a cross-platform fake CLI script that emits Claude's `system/init` JSON event and then hangs with 0 model output
    const jsPath = path.join(tmp, "fake-claude.js");
    await fs.writeFile(
      jsPath,
      [
        'process.stdout.write(JSON.stringify({ type: "system", subtype: "init", model: "claude-opus-5" }) + "\\n");',
        "setInterval(() => {}, 10000);",
      ].join("\n"),
      "utf8",
    );
    let binPath = jsPath;
    if (process.platform === "win32") {
      binPath = path.join(tmp, "fake-claude.cmd");
      await fs.writeFile(binPath, `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`, "utf8");
    } else {
      await fs.writeFile(jsPath, `#!/usr/bin/env node\n` + (await fs.readFile(jsPath, "utf8")), "utf8");
      await fs.chmod(jsPath, 0o755);
    }
    process.env.KIVO_CLAUDE_BIN = binPath;

    await assert.rejects(
      () =>
        defaultCliProbeRunner({
          adapterType: "claude-code",
          prompt: "Reply with OK",
          timeoutMs: 10_000,
          upstreamNoResponseMs: 350,
        }),
      (err: Error) => {
        assert.match(err.message, /CLI 已启动（模型 claude-opus-5）/);
        assert.match(err.message, /模型无响应/);
        return true;
      },
    );
  } finally {
    if (prevClaudeBin === undefined) delete process.env.KIVO_CLAUDE_BIN;
    else process.env.KIVO_CLAUDE_BIN = prevClaudeBin;
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
});

test("v0.8.4 watchdog does not kill a CLI whose upstream is alive but still reasoning (stream events before first text)", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-probe-alive-"));
  const prevClaudeBin = process.env.KIVO_CLAUDE_BIN;
  try {
    const jsPath = path.join(tmp, "fake-claude-slow.js");
    await fs.writeFile(
      jsPath,
      [
        'const w = (o) => process.stdout.write(JSON.stringify(o) + "\\n");',
        'w({ type: "system", subtype: "init", model: "claude-opus-5" });',
        // First thinking delta arrives right away, then more deltas; the first text only shows up after ~1.2 s (> 600 ms watchdog)
        'w({ type: "stream_event", event: { type: "message_start" } });',
        'let n = 0; const t = setInterval(() => { w({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta" } } }); if (++n === 8) { clearInterval(t);',
        '  w({ type: "assistant", message: { model: "claude-opus-5", content: [{ type: "text", text: "OK" }], usage: { input_tokens: 10, output_tokens: 2 } } });',
        '  w({ type: "result", result: "OK", usage: { input_tokens: 10, output_tokens: 2 } }); process.exit(0); } }, 150);',
      ].join("\n"),
      "utf8",
    );
    let binPath = jsPath;
    if (process.platform === "win32") {
      binPath = path.join(tmp, "fake-claude-slow.cmd");
      await fs.writeFile(binPath, `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`, "utf8");
    } else {
      await fs.writeFile(jsPath, `#!/usr/bin/env node\n` + (await fs.readFile(jsPath, "utf8")), "utf8");
      await fs.chmod(jsPath, 0o755);
    }
    process.env.KIVO_CLAUDE_BIN = binPath;
    const out = await defaultCliProbeRunner({
      adapterType: "claude-code",
      prompt: "Reply with OK",
      timeoutMs: 10_000,
      upstreamNoResponseMs: 600,
    });
    assert.equal(out.text, "OK");
    assert.equal(out.reportedModel, "claude-opus-5");
  } finally {
    if (prevClaudeBin === undefined) delete process.env.KIVO_CLAUDE_BIN;
    else process.env.KIVO_CLAUDE_BIN = prevClaudeBin;
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
});

test("v0.8.4 probe conversations journaled before a daemon crash are cleaned on next startup; failures stay journaled", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-probe-pending-"));
  try {
    const probesDir = path.join(tmp, "probes");
    await fs.mkdir(probesDir, { recursive: true });
    const a = "aaaaaaaa-1111-4222-8333-444444444401";
    const b = "aaaaaaaa-1111-4222-8333-444444444402";
    await fs.writeFile(
      path.join(probesDir, ".pending-cleanup.json"),
      JSON.stringify([
        { adapterType: "antigravity", conversationId: a, at: new Date().toISOString() },
        { adapterType: "antigravity", conversationId: b, at: new Date().toISOString() },
        { adapterType: "antigravity", conversationId: "not-a-uuid", at: new Date().toISOString() },
      ]),
      "utf8",
    );
    const calls: string[][] = [];
    const svc = new AgentProbeService({
      storePath: path.join(tmp, "agent-probes-v1.json"),
      allowNetworkLoad: false,
      detectorCachePath: path.join(tmp, "none.bin"),
      runner: async () => ({ text: "", firstTokenMs: 1, totalMs: 1 }),
      cleanupHandler: async ({ adapterType, conversationIds }) => {
        calls.push([...conversationIds]);
        const now = new Date().toISOString();
        return {
          items: conversationIds.map((id) =>
            id === b
              ? { conversationId: id, adapterType, status: "failed" as const, verifiedAt: now, error: "locked" }
              : { conversationId: id, adapterType, status: "cleaned" as const, verifiedAt: now },
          ),
          allClean: false,
          cleanedCount: 1,
          failedCount: 1,
          lastCheckedAt: now,
        };
      },
    });
    await svc.recoverPendingCleanup();
    assert.deepEqual(calls, [[a, b]], "only well-formed UUIDs are ever passed to the cleaner");
    const left = JSON.parse(await fs.readFile(path.join(probesDir, ".pending-cleanup.json"), "utf8"));
    assert.deepEqual(left.map((x: any) => x.conversationId), [b]);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
});

test("v0.8.4 Codex --ephemeral check flags only session files from a Kivo probe temp dir, ignoring the user's own sessions", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-codex-sessions-"));
  try {
    const day = path.join(root, "2026", "12", "26");
    await fs.mkdir(day, { recursive: true });
    const since = Date.now() - 1000;
    await fs.writeFile(
      path.join(day, "rollout-user.jsonl"),
      JSON.stringify({ type: "session_meta", payload: { cwd: "E:\\Kivo-Dev\\Kivo" } }) + "\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(day, "rollout-probe.jsonl"),
      JSON.stringify({ type: "session_meta", payload: { cwd: "C:\\Users\\X\\AppData\\Local\\Temp\\kivo-probe-AbC123" } }) + "\n",
      "utf8",
    );
    const hits = findCodexProbeSessionFiles(since, root);
    assert.equal(hits.length, 1);
    assert.match(hits[0], /rollout-probe\.jsonl$/);
    assert.equal(findCodexProbeSessionFiles(Date.now() + 60_000, root).length, 0, "files older than the probe are ignored");
  } finally {
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
});

test("v0.8.6 probe verdict detects intra-vendor model downgrade (e.g. gpt-6.3-astra -> gpt-5.6-luna), matches CLI variant slugs, and exposes model catalogs", async () => {
  // 1. Canonical equivalence across Antigravity / Claude / Dubias merged names
  assert.equal(probeModelsEquivalent("gemini-4-neon-xhigh", "gemini-4-neon", "gemini-4-neon"), true);
  assert.equal(probeModelsEquivalent("claude-opus-5-5-high", "claude-opus-5.5", "claude-opus-5.5"), true);
  assert.equal(probeModelsEquivalent("gpt-6.1-sol", "gpt-6-astra", "gpt-6-astra/6.1-sol"), true);
  assert.equal(probeModelsEquivalent("gpt-6.3-astra", "gpt-5.6-luna", "gpt-5.6-luna"), false);

  // 2. Exact user bug reproduction: Codex requested gpt-6.3-astra, Dubias matched gpt-5.6-luna at 96.6% -> MUST be mismatch + downgrade!
  const downgraded = evaluateProbeVerdictAndSummary({
    adapterType: "codex",
    mode: "fingerprint",
    requestedModel: "gpt-6.3-astra",
    fingerprint: {
      rounds: 3,
      sampleCount: 941,
      validRangeCount: 941,
      end37Ratio: 0.194,
      end05Ratio: 0.192,
      primeRatio: 0.202,
      median: 180,
      duplicateRate: 0.637,
      referenceSource: "dubias_official",
      decision: "scored",
      topMatch: {
        id: "gpt-5.6-luna",
        displayName: "gpt-5.6-luna",
        family: "gpt-5.6-luna (GPT)",
        vendor: "openai",
        similarity: 0.966,
        probability: 0.9664,
        rankingScore: 3.642,
      },
      rankings: [
        {
          id: "gpt-5.6-luna",
          displayName: "gpt-5.6-luna",
          family: "gpt-5.6-luna (GPT)",
          vendor: "openai",
          similarity: 0.966,
          probability: 0.9664,
          rankingScore: 3.642,
        },
      ],
      cheatingSuspected: false,
      attribution: "Dubias",
    },
    allScoredResults: [
      { model: "gpt-5.6-luna", probability: 0.9664 },
      { model: "gpt-6.3-astra", probability: 0.00001 },
    ],
  });
  assert.equal(downgraded.verdict, "mismatch");
  assert.match(downgraded.summary, /疑似模型降档.*gpt-6\.3-astra.*gpt-5\.6-luna/);

  // 3. Antigravity running built-in Claude Opus 5.5 High must be healthy (not false-flagged as non-Google vendor!)
  const agyClaude = evaluateProbeVerdictAndSummary({
    adapterType: "antigravity",
    mode: "fingerprint",
    requestedModel: "claude-opus-5-5-high",
    fingerprint: {
      rounds: 3,
      sampleCount: 920,
      validRangeCount: 920,
      end37Ratio: 0.2,
      end05Ratio: 0.2,
      primeRatio: 0.2,
      median: 180,
      duplicateRate: 0.6,
      referenceSource: "dubias_official",
      decision: "scored",
      topMatch: {
        id: "claude-opus-5.5",
        displayName: "claude-opus-5.5",
        family: "claude-opus-5.5 (Claude)",
        vendor: "anthropic",
        similarity: 0.97,
        probability: 0.97,
        rankingScore: 3.5,
      },
      rankings: [],
      cheatingSuspected: false,
      attribution: "Dubias",
    },
  });
  assert.equal(agyClaude.verdict, "healthy");

  // 4. CLI capabilities include non-empty selectable model catalogs for all 3 agents + retroactive upgrade on load
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-v086-verdict-"));
  try {
    const storeFile = path.join(tmp, "agent-probes-v1.json");
    await fs.writeFile(
      storeFile,
      JSON.stringify({
        schema: 3,
        history: [
          {
            schema: 3,
            probeId: "probe-stale",
            createdAt: new Date().toISOString(),
            nodeId: "ninesense",
            nodeName: "NineSense",
            adapterType: "codex",
            requestedModel: "gpt-6.3-astra",
            mode: "fingerprint",
            fingerprint: {
              rounds: 3,
              sampleCount: 941,
              validRangeCount: 941,
              end37Ratio: 0.19,
              end05Ratio: 0.19,
              primeRatio: 0.2,
              median: 180,
              duplicateRate: 0.63,
              referenceSource: "dubias_official",
              decision: "scored",
              topMatch: {
                id: "gpt-5.6-luna",
                displayName: "gpt-5.6-luna",
                family: "gpt-5.6-luna (GPT)",
                vendor: "openai",
                similarity: 0.966,
                probability: 0.966,
                rankingScore: 3.6,
              },
              rankings: [],
              cheatingSuspected: false,
              attribution: "Dubias",
            },
            telemetry: {
              avgFirstTokenMs: 1000,
              totalElapsedMs: 5000,
              totalInputTokens: 1000,
              totalOutputTokens: 500,
              totalThinkingTokens: 200,
              thinkingRatio: 0.4,
            },
            baselineComparison: {
              priorRuns: 0,
              verdict: "healthy",
              summary: "old buggy healthy verdict",
            },
          },
        ],
      }),
      "utf8",
    );
    const svc = new AgentProbeService({
      storePath: storeFile,
      allowNetworkLoad: false,
      detectorCachePath: path.join(tmp, "none.bin"),
      runner: async () => ({ text: "", firstTokenMs: 1, totalMs: 1 }),
    });
    const caps = await svc.getCliCapabilities();
    assert.ok((caps.codex?.models?.length ?? 0) >= 8);
    assert.ok((caps.antigravity?.models?.length ?? 0) >= 15);
    assert.ok((caps["claude-code"]?.models?.length ?? 0) >= 8);

    const histPayload = await svc.getHistory("ninesense", "NineSense");
    assert.equal(histPayload.records[0].baselineComparison.verdict, "mismatch");
    assert.match(histPayload.records[0].baselineComparison.summary, /疑似模型降档/);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
});
