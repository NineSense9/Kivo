import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";
import WebSocket from "ws";
import {
  createDefaultPolicyConfig,
  type AgentAdapter,
  type AgentSessionSnapshot,
} from "@kivo/protocol";
import { FileRoots, KivoLocalDaemon } from "@kivo/daemon";
import { KivoCloudServer } from "../src/index.js";
import { OutboxTransferManager } from "../src/outbox.js";

function sha256Buf(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx] * 100) / 100;
}

function summarizeMs(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const mean = sorted.reduce((acc, v) => acc + v, 0) / (sorted.length || 1);
  return {
    n: sorted.length,
    minMs: Math.round(sorted[0] * 100) / 100,
    medianMs: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    maxMs: Math.round(sorted[sorted.length - 1] * 100) / 100,
    meanMs: Math.round(mean * 100) / 100,
  };
}

async function waitFor(fn: () => boolean | Promise<boolean>, timeoutMs = 8000, label = "condition"): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

interface ControllableMockAdapter extends AgentAdapter {
  prompts: string[];
  sessions: AgentSessionSnapshot[];
  holdRunningMs: number;
  settleSession: (sessionId: string) => void;
}

function createControllableAdapter(type: "codex" | "dsh", label: string): ControllableMockAdapter {
  const prompts: string[] = [];
  const sessions: AgentSessionSnapshot[] = [];
  const settleCallbacks = new Map<string, (snap: AgentSessionSnapshot) => void>();
  const adapter: ControllableMockAdapter = {
    type,
    displayName: label,
    prompts,
    sessions,
    holdRunningMs: 0,
    settleSession(sessionId: string) {
      const idx = sessions.findIndex((s) => s.sessionId === sessionId);
      if (idx === -1) return;
      const doneAt = new Date().toISOString();
      const updated: AgentSessionSnapshot = {
        ...sessions[idx],
        state: "done",
        currentStep: "子任务已完成：已汇总远端检查结果",
        updatedAt: doneAt,
        metadata: {
          ...(sessions[idx].metadata ?? {}),
          endedAt: doneAt,
          exitCode: 0,
        },
      };
      sessions[idx] = updated;
      settleCallbacks.get(sessionId)?.(updated);
      settleCallbacks.delete(sessionId);
    },
    async discover() {
      return {
        type,
        displayName: label,
        installed: true,
        running: sessions.some((s) => s.state === "running"),
        capabilities: {
          l1Watch: true,
          l2Dispatch: true,
          l2Approve: false,
          l2Abort: true,
          l2FocusWindow: false,
        },
      };
    },
    async listSessions(nodeId) {
      return sessions.map((s) => ({ ...s, nodeId }));
    },
    async dispatchTask(req, onSettled) {
      prompts.push(req.prompt);
      const sessionId = `${type}-sess-${prompts.length}-${crypto.randomUUID().slice(0, 6)}`;
      const now = new Date().toISOString();
      if (adapter.holdRunningMs > 0) {
        const runningSnap: AgentSessionSnapshot = {
          sessionId,
          nodeId: req.nodeId ?? "",
          adapterType: type,
          title: req.title || req.prompt.slice(0, 60),
          state: "running",
          currentStep: "正在执行跨机 MCP 子任务",
          workspacePath: req.workspacePath,
          startedAt: now,
          updatedAt: now,
          metadata: {
            managedByKivo: true,
            requestId: req.requestId,
          },
        };
        sessions.push(runningSnap);
        if (onSettled) settleCallbacks.set(sessionId, onSettled);
        if (adapter.holdRunningMs < 60_000) {
          setTimeout(() => adapter.settleSession(sessionId), adapter.holdRunningMs).unref?.();
        }
        return { sessionId };
      }
      const doneSnap: AgentSessionSnapshot = {
        sessionId,
        nodeId: req.nodeId ?? "",
        adapterType: type,
        title: req.title || req.prompt.slice(0, 60),
        state: "done",
        currentStep: `已完成：${req.prompt.slice(0, 48)}`,
        workspacePath: req.workspacePath,
        startedAt: now,
        updatedAt: now,
        metadata: {
          managedByKivo: true,
          requestId: req.requestId,
          endedAt: now,
          exitCode: 0,
        },
      };
      sessions.push(doneSnap);
      onSettled?.(doneSnap);
      return { sessionId };
    },
  };
  return adapter;
}

async function callMcpTool(
  mcpUrl: string,
  name: string,
  args: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<{ status: number; isError?: boolean; payload: any; raw: any; elapsedMs: number }> {
  const t0 = performance.now();
  const res = await fetch(mcpUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const elapsedMs = performance.now() - t0;
  const raw = (await res.json().catch(() => ({}))) as any;
  let payload: any = undefined;
  const txt = raw?.result?.content?.[0]?.text;
  if (typeof txt === "string") {
    try {
      payload = JSON.parse(txt);
    } catch {
      payload = txt;
    }
  }
  return { status: res.status, isError: raw?.result?.isError, payload, raw, elapsedMs };
}

test("v0.8.7 OutboxTransferManager: chunked staging, interrupted .part offset resume, SHA-256 tamper rejection, and 24h TTL cleanup", async () => {
  const baseTmp = await fsp.realpath(os.tmpdir());
  const tmpDir = await fsp.mkdtemp(path.join(baseTmp, "kivo-v087-outbox-unit-"));
  try {
    const outboxRoot = path.join(tmpDir, "outbox");
    const inboxRoot = path.join(tmpDir, "inbox");
    const received: any[] = [];
    const senderOutbox = new OutboxTransferManager({ outboxRoot, inboxRoot: path.join(tmpDir, "sender-inbox") });
    const receiverInbox = new OutboxTransferManager({
      outboxRoot: path.join(tmpDir, "receiver-outbox"),
      inboxRoot,
      onReceived: (r) => received.push(r),
    });

    // Create a 2.4 MiB binary payload (spans 3 x 1 MiB chunks)
    const srcFile = path.join(tmpDir, "thesis-diagram.bin");
    const srcBytes = crypto.randomBytes(2 * 1024 * 1024 + 410_000);
    const expectedSha = sha256Buf(srcBytes);
    await fsp.writeFile(srcFile, srcBytes);

    const staged = await senderOutbox.stageOutgoingFile({
      sourcePath: srcFile,
      targetPeerId: "peer-theresa",
      targetNodeId: "theresa-win32",
    });
    assert.equal(staged.bytes, srcBytes.length);
    assert.equal(staged.sha256, expectedSha);

    // Unauthorized peer cannot read staged chunk
    await assert.rejects(
      () =>
        senderOutbox.readStagedChunk({
          itemId: staged.itemId,
          requestingPeerId: "peer-intruder",
          offset: 0,
        }),
      /OUTBOX_FORBIDDEN_PEER/,
    );

    // Simulate an interrupted transfer where first 1 MiB was already written to .part!
    const dayTag = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const batchDir = path.join(inboxRoot, `peer-${dayTag}-${staged.itemId.slice(0, 8)}`);
    await fsp.mkdir(batchDir, { recursive: true });
    const partPath = path.join(batchDir, `${staged.fileName}.part`);
    await fsp.writeFile(partPath, srcBytes.subarray(0, 1024 * 1024));

    const requestedOffsets: number[] = [];
    const receipt = await receiverInbox.pullIntoInbox({
      itemId: staged.itemId,
      fileName: staged.fileName,
      expectedBytes: staged.bytes,
      expectedSha256: staged.sha256,
      senderPeerId: "peer-ninesense",
      senderNodeId: "ninesense-win32",
      senderName: "NineSense",
      fetchChunk: async (offset, length) => {
        requestedOffsets.push(offset);
        return senderOutbox.readStagedChunk({
          itemId: staged.itemId,
          requestingPeerId: "peer-theresa",
          offset,
          length,
        });
      },
      ackCompleted: async () => {
        await senderOutbox.ackAndCleanupItem(staged.itemId, "peer-theresa");
      },
    });

    // Must resume directly from offset 1048576 (1 MiB), NOT re-pull offset 0!
    assert.equal(requestedOffsets[0], 1024 * 1024, "must resume from existing .part byte offset");
    assert.equal(receipt.sha256, expectedSha);
    assert.equal(sha256Buf(await fsp.readFile(receipt.savedPath)), expectedSha);
    assert.equal(received.length, 1);
    assert.equal(fs.existsSync(path.join(outboxRoot, staged.itemId)), false, "sender outbox item cleaned after ack");

    // Tampered metadata sha256 MUST be rejected immediately (OUTBOX_METADATA_MISMATCH)
    const stagedBad = await senderOutbox.stageOutgoingFile({
      sourcePath: srcFile,
      targetPeerId: "peer-theresa",
      targetNodeId: "theresa-win32",
    });
    await assert.rejects(
      () =>
        receiverInbox.pullIntoInbox({
          itemId: stagedBad.itemId,
          fileName: "tampered.bin",
          expectedBytes: stagedBad.bytes,
          expectedSha256: "f".repeat(64),
          senderPeerId: "peer-ninesense",
          senderNodeId: "ninesense-win32",
          senderName: "NineSense",
          fetchChunk: (offset, length) =>
            senderOutbox.readStagedChunk({
              itemId: stagedBad.itemId,
              requestingPeerId: "peer-theresa",
              offset,
              length,
            }),
        }),
      /OUTBOX_METADATA_MISMATCH/,
    );

    // Corrupted payload bytes in-flight (even when metadata sha256 matches) MUST fail final SHA256_MISMATCH and delete .part!
    await assert.rejects(
      () =>
        receiverInbox.pullIntoInbox({
          itemId: stagedBad.itemId,
          fileName: "corrupted-bytes.bin",
          expectedBytes: stagedBad.bytes,
          expectedSha256: stagedBad.sha256,
          senderPeerId: "peer-ninesense",
          senderNodeId: "ninesense-win32",
          senderName: "NineSense",
          fetchChunk: async (offset, length) => {
            const c = await senderOutbox.readStagedChunk({
              itemId: stagedBad.itemId,
              requestingPeerId: "peer-theresa",
              offset,
              length,
            });
            if (offset === 0) {
              const raw = Buffer.from(c.chunkBase64, "base64");
              raw[0] ^= 0xff;
              return { ...c, chunkBase64: raw.toString("base64") };
            }
            return c;
          },
        }),
      /SHA256_MISMATCH/,
    );

    // 24h TTL expiry cleanup removes stale items
    const pruned = await senderOutbox.pruneExpired(Date.now() + 25 * 3600_000);
    assert.equal(pruned, 1);
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});

test("v0.8.7 Dual-Node E2E: Handoff Cards & 48h Cache/Purge, Outbox Drop, Clock-Jump Wake, Alert Single-Push, HTTP MCP Security/Loop-Guard & 20x Latency Benchmark", async () => {
  const baseTmp = await fsp.realpath(os.tmpdir());
  const tmpRoot = await fsp.mkdtemp(path.join(baseTmp, "kivo-v087-e2e-"));
  const dirA = path.join(tmpRoot, "ninesense");
  const dirB = path.join(tmpRoot, "theresa");
  const repoA = path.join(tmpRoot, "kivo-thesis-repo");
  const sharedDirB = path.join(tmpRoot, "theresa-shared");
  const codexHomeA = path.join(dirA, "codex-home");
  await fsp.mkdir(dirA, { recursive: true });
  await fsp.mkdir(dirB, { recursive: true });
  await fsp.mkdir(repoA, { recursive: true });
  await fsp.mkdir(sharedDirB, { recursive: true });
  await fsp.mkdir(path.join(codexHomeA, "sessions", "2026", "12", "27"), { recursive: true });

  // 1. Initialize real Git repo on Machine A with remote, commit, and 1 dirty file
  execFileSync("git", ["init"], { cwd: repoA, stdio: "pipe" });
  execFileSync("git", ["config", "user.email", "ninesense@example.com"], { cwd: repoA, stdio: "pipe" });
  execFileSync("git", ["config", "user.name", "NineSense"], { cwd: repoA, stdio: "pipe" });
  execFileSync("git", ["remote", "add", "origin", "https://token:ghp_SuperSecretToken1234567890@github.com/NineSense9/Kivo.git"], {
    cwd: repoA,
    stdio: "pipe",
  });
  await fsp.writeFile(path.join(repoA, "README.md"), "# Kivo Graduation Thesis\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd: repoA, stdio: "pipe" });
  execFileSync("git", ["commit", "-m", "initial thesis commit"], { cwd: repoA, stdio: "pipe" });
  // Leave uncommitted dirty modification
  await fsp.writeFile(path.join(repoA, "packages-handoff-draft.ts"), "export const draft = 1;\n", "utf8");

  // 2. Write a multi-turn Codex JSONL transcript (>300 chars per turn + embedded secrets to verify zero 140-char truncation & full redaction!)
  const handoffSessId = "019b5e88-7711-7a00-9abc-112233445566";
  const longParagraph =
    "我们正在完成 Kivo v0.8.7 的跨设备会话交接卡模块，要求必须从源设备的完整原始日志生成摘要，绝不能被远程会话步骤预览接口的 140 字上限截断；本段专门写入超过两百二十个中文字符与英文路径说明，用于严格证明源设备完整日志读取器能够保留长段落任务背景、架构约束、已验证结论以及待办验收标准，同时精确提取当前 Git 仓库分支、提交哈希与未提交改动文件清单，并在进入跨机同步包前彻底脱敏所有密钥例如 sk-proj-LiveSecretKey987654321000 与 AIzaSyDummyGoogleKey12345678901234567890 以及 api_key=my_private_secret_999。";
  const codexTranscriptPath = path.join(
    codexHomeA,
    "sessions",
    "2026",
    "12",
    "27",
    `rollout-2026-12-27T10-00-00-${handoffSessId}.jsonl`,
  );
  const codexLines = [
    JSON.stringify({
      timestamp: new Date(Date.now() - 120_000).toISOString(),
      type: "session_meta",
      payload: { id: handoffSessId, cwd: repoA },
    }),
    JSON.stringify({
      timestamp: new Date(Date.now() - 115_000).toISOString(),
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: longParagraph }],
      },
    }),
    JSON.stringify({
      timestamp: new Date(Date.now() - 95_000).toISOString(),
      type: "response_item",
      payload: {
        type: "message",
        role: "assistant",
        content: [
          {
            type: "output_text",
            text: `已完成 packages/local-daemon/src/handoff.ts 与 packages/cloud-server/src/server.ts 的改动，Bearer eyJhbGciOiJIUzI1NiJ9.supersecrettokenpayload 已过滤，当前正在准备双机切换续接验证。`,
          },
        ],
      },
    }),
  ];
  await fsp.writeFile(codexTranscriptPath, codexLines.join("\n") + "\n", "utf8");

  // Populate authorized shared folder on Machine B (Theresa) for MCP search & pull benchmarks
  const benchPullBytes = crypto.randomBytes(128 * 1024); // 128 KiB binary/data file
  const benchPullSha = sha256Buf(benchPullBytes);
  await fsp.writeFile(path.join(sharedDirB, "experiment-metrics.bin"), benchPullBytes);
  await fsp.writeFile(path.join(sharedDirB, "thesis-notes.md"), "# Theresa Shared Research Notes\nAll metrics verified.\n", "utf8");

  const benchPushFileA = path.join(dirA, "desktop-figure.bin");
  const benchPushBytes = crypto.randomBytes(128 * 1024);
  const benchPushSha = sha256Buf(benchPushBytes);
  await fsp.writeFile(benchPushFileA, benchPushBytes);

  // Local HTTP ntfy mock server to count external mobile alert pushes across BOTH machines
  const ntfyPushes: Array<{ title: string; body: string }> = [];
  const ntfyServer = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.from(c));
    ntfyPushes.push({
      title: String(req.headers.title ?? ""),
      body: Buffer.concat(chunks).toString("utf8"),
    });
    res.writeHead(200).end("ok");
  });
  await new Promise<void>((resolve) => ntfyServer.listen(0, "127.0.0.1", resolve));
  const ntfyPort = (ntfyServer.address() as { port: number }).port;
  const ntfyUrl = `http://127.0.0.1:${ntfyPort}/kivo-alerts`;

  const codexAdapterA = createControllableAdapter("codex", "Codex-NineSense");
  const nowIso = new Date().toISOString();
  codexAdapterA.sessions.push({
    sessionId: handoffSessId,
    nodeId: "ninesense-win32",
    adapterType: "codex",
    title: "Kivo v0.8.7 跨机交接卡研发",
    state: "idle",
    workspacePath: repoA,
    startedAt: nowIso,
    updatedAt: nowIso,
  });
  const codexAdapterB = createControllableAdapter("codex", "Codex-Theresa");

  let fakeNowB = Date.now();
  let daemonA: KivoLocalDaemon | undefined;
  let cloudA: KivoCloudServer | undefined;
  let daemonB: KivoLocalDaemon | undefined;
  let cloudB: KivoCloudServer | undefined;
  let wsConsoleB: WebSocket | undefined;

  try {
    // Boot Machine A (NineSense Desktop)
    daemonA = new KivoLocalDaemon({
      host: "127.0.0.1",
      port: 0,
      pollIntervalMs: 0,
      nodeId: "ninesense-win32",
      displayName: "NineSense",
      nodeConfigFilePath: path.join(dirA, "node-config.json"),
      policyFilePath: path.join(dirA, "policy.json"),
      initialPolicy: createDefaultPolicyConfig("autopilot"),
      adapters: [codexAdapterA],
      handoffRoots: { codexHome: codexHomeA },
    });
    const dAddrA = await daemonA.start();

    cloudA = new KivoCloudServer({
      host: "127.0.0.1",
      port: 0,
      managed: true,
      configFilePath: path.join(dirA, "cloud-config.json"),
      downloadDir: path.join(dirA, "downloads-kivo"),
      outboxDir: path.join(dirA, "outbox"),
      localDaemonUrl: `http://127.0.0.1:${dAddrA.port}`,
      initialPolicy: createDefaultPolicyConfig("autopilot"),
      discoveryPort: 0,
    });
    const cAddrA = await cloudA.start();
    await daemonA.updateUplink({ cloudUrl: `ws://127.0.0.1:${cAddrA.port}/ws/node` });

    // Boot Machine B (Theresa Laptop) with injectable clock for sleep/wake jump test
    const nodeCfgB = path.join(dirB, "node-config.json");
    daemonB = new KivoLocalDaemon({
      host: "127.0.0.1",
      port: 0,
      pollIntervalMs: 0,
      nodeId: "theresa-win32",
      displayName: "Theresa",
      tags: ["win32", "laptop"],
      nodeConfigFilePath: nodeCfgB,
      policyFilePath: path.join(dirB, "policy.json"),
      initialPolicy: createDefaultPolicyConfig("autopilot"),
      adapters: [codexAdapterB],
      clock: () => fakeNowB,
      wakeWatchIntervalMs: 60,
    });
    const dAddrB = await daemonB.start();

    cloudB = new KivoCloudServer({
      host: "127.0.0.1",
      port: 0,
      managed: true,
      configFilePath: path.join(dirB, "cloud-config.json"),
      downloadDir: path.join(dirB, "downloads-kivo"),
      outboxDir: path.join(dirB, "outbox"),
      localDaemonUrl: `http://127.0.0.1:${dAddrB.port}`,
      initialPolicy: createDefaultPolicyConfig("autopilot"),
      discoveryPort: 0,
    });
    const cAddrB = await cloudB.start();
    await daemonB.updateUplink({ cloudUrl: `ws://127.0.0.1:${cAddrB.port}/ws/node` });

    const baseA = `http://127.0.0.1:${cAddrA.port}`;
    const baseB = `http://127.0.0.1:${cAddrB.port}`;

    await waitFor(() => cloudA!.getClusterSnapshot().visual.onlineNodes === 1, 4000, "A local online");
    await waitFor(() => cloudB!.getClusterSnapshot().visual.onlineNodes === 1, 4000, "B local online");

    // Pair A and B symmetrically
    const codeRes = await fetch(`${baseA}/api/pairing/code`, { method: "POST" });
    const codeJson = (await codeRes.json()) as { code: string; sessionToken?: string };
    const authHeadersA: Record<string, string> = {
      "Content-Type": "application/json",
      ...(codeJson.sessionToken ? { Authorization: `Bearer ${codeJson.sessionToken}` } : {}),
    };

    const pairRes = await fetch(`${baseB}/api/peers/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetUrl: baseA, code: codeJson.code, displayName: "Theresa" }),
    });
    assert.equal(pairRes.status, 200);
    const pairJson = (await pairRes.json()) as { sessionToken?: string };
    const authHeadersB: Record<string, string> = {
      "Content-Type": "application/json",
      ...(pairJson.sessionToken ? { Authorization: `Bearer ${pairJson.sessionToken}` } : {}),
    };

    await waitFor(() => cloudA!.getClusterSnapshot().visual.onlineNodes === 2, 6000, "A sees 2/2 online");
    await waitFor(() => cloudB!.getClusterSnapshot().visual.onlineNodes === 2, 6000, "B sees 2/2 online");

    // Authorize sharedDirB on Machine B (Theresa) using FileRoots
    await waitFor(() => fs.existsSync(nodeCfgB), 3000, "B node-config persisted");
    const rootsB = new FileRoots(nodeCfgB);
    const rootSecretB = crypto.randomBytes(32).toString("base64url");
    const sharedRootIdB = await rootsB.add(sharedDirB, rootSecretB);
    assert.ok(sharedRootIdB);

    // =========================================================================
    // SUITE 1: Module 1.2 Full-Log Handoff Card, Secret Redaction, 48h Peer Cache & Instant Purge
    // =========================================================================
    const liveHandoffRes = await fetch(
      `${baseB}/api/nodes/${encodeURIComponent("ninesense-win32")}/sessions/codex/${encodeURIComponent(handoffSessId)}/handoff`,
      { headers: authHeadersB },
    );
    assert.equal(liveHandoffRes.status, 200);
    const liveHandoffJson = (await liveHandoffRes.json()) as any;
    assert.equal(liveHandoffJson.ok, true);
    assert.equal(liveHandoffJson.cached, false);
    const card = liveHandoffJson.card;
    assert.ok(Buffer.byteLength(card.markdown, "utf8") <= 6000, "Handoff card <= 6000 UTF-8 bytes");
    assert.ok(card.initialGoal.length > 180, "Full-log handoff must NOT be truncated at 140 chars!");
    assert.equal(card.git.isGitRepo, true);
    assert.ok(card.git.commit, "Git commit hash extracted");
    assert.equal(card.git.dirtyFiles.some((f: string) => f.includes("packages-handoff-draft.ts")), true);
    // Zero secret leakage across initialGoal, markdown, and git remoteUrl!
    for (const secretFragment of [
      "LiveSecretKey987654321000",
      "AIzaSyDummyGoogleKey",
      "my_private_secret_999",
      "supersecrettokenpayload",
      "ghp_SuperSecretToken",
    ]) {
      assert.equal(card.markdown.includes(secretFragment), false, `Secret ${secretFragment} must be redacted`);
      assert.equal(String(card.git.remoteUrl ?? "").includes(secretFragment), false);
    }

    // Trigger peer sync so Machine A pre-caches its active 48h handoff cards onto Machine B
    await fetch(`${baseA}/api/handoff/settings`, {
      method: "PUT",
      headers: authHeadersA,
      body: JSON.stringify({ shareHandoffCards: true }),
    });
    await waitFor(async () => {
      const r = await fetch(`${baseB}/api/handoff/cached`, { headers: authHeadersB });
      const d = (await r.json()) as any;
      return Array.isArray(d.cards) && d.cards.some((c: any) => c.sessionId === handoffSessId);
    }, 5000, "Machine B receives pre-cached handoff card from Machine A");

    // Simulate Machine A power-off (stop daemonA so Machine A goes offline on Machine B!)
    await daemonA.stop();
    await waitFor(
      () => cloudB!.getClusterSnapshot().nodes.find((n) => n.nodeId === "ninesense-win32")?.online === false,
      5000,
      "Machine B sees NineSense offline",
    );
    // Verify offline paired peer still appears in Machine B's cluster nodes with lastHeartbeatAt!
    const offlineNodeOnB = cloudB.getClusterSnapshot().nodes.find((n) => n.nodeId === "ninesense-win32");
    assert.ok(offlineNodeOnB, "Offline paired peer must remain synthesized in cluster snapshot");
    assert.equal(offlineNodeOnB.online, false);
    assert.ok(offlineNodeOnB.lastHeartbeatAt, "Offline paired peer retains lastHeartbeatAt for HH:mm display");

    // Fetch handoff card on Machine B while Machine A is powered off -> falls back to 48h cache!
    const offlineCachedRes = await fetch(
      `${baseB}/api/nodes/${encodeURIComponent("ninesense-win32")}/sessions/codex/${encodeURIComponent(handoffSessId)}/handoff`,
      { headers: authHeadersB },
    );
    assert.equal(offlineCachedRes.status, 200);
    const offlineCachedJson = (await offlineCachedRes.json()) as any;
    assert.equal(offlineCachedJson.cached, true);
    assert.equal(offlineCachedJson.sourceOffline, true);
    assert.ok(offlineCachedJson.cachedAt);
    assert.equal(offlineCachedJson.card.sessionId, handoffSessId);

    // Uncached session while source is offline -> honest 409 error!
    const uncachedRes = await fetch(
      `${baseB}/api/nodes/${encodeURIComponent("ninesense-win32")}/sessions/codex/nonexistent-sess-999/handoff`,
      { headers: authHeadersB },
    );
    assert.equal(uncachedRes.status, 409);
    const uncachedJson = (await uncachedRes.json()) as any;
    assert.equal(uncachedJson.offlineUncached, true);

    // Restart daemonA ("morning power restored") and verify turning shareHandoffCards OFF purges B's cache immediately!
    daemonA = new KivoLocalDaemon({
      host: "127.0.0.1",
      port: dAddrA.port,
      pollIntervalMs: 0,
      nodeId: "ninesense-win32",
      displayName: "NineSense",
      nodeConfigFilePath: path.join(dirA, "node-config.json"),
      policyFilePath: path.join(dirA, "policy.json"),
      initialPolicy: createDefaultPolicyConfig("autopilot"),
      adapters: [codexAdapterA],
      handoffRoots: { codexHome: codexHomeA },
    });
    await daemonA.start();
    await waitFor(
      () => cloudB!.getClusterSnapshot().nodes.find((n) => n.nodeId === "ninesense-win32")?.online === true,
      6000,
      "NineSense automatically rejoins peer mesh on restart",
    );

    await fetch(`${baseA}/api/handoff/settings`, {
      method: "PUT",
      headers: authHeadersA,
      body: JSON.stringify({ shareHandoffCards: false }),
    });
    await waitFor(async () => {
      const r = await fetch(`${baseB}/api/handoff/cached`, { headers: authHeadersB });
      const d = (await r.json()) as any;
      return Array.isArray(d.cards) && d.cards.length === 0;
    }, 5000, "Disabling shareHandoffCards immediately purges cached cards on paired peer");

    // =========================================================================
    // SUITE 2: Module 3.1 E2E Outbox Peer File Drop + WS Receipt Notification
    // =========================================================================
    const wsReceipts: any[] = [];
    wsConsoleB = new WebSocket(
      `ws://127.0.0.1:${cAddrB.port}/ws/console${pairJson.sessionToken ? `?token=${encodeURIComponent(pairJson.sessionToken)}` : ""}`,
    );
    await new Promise<void>((resolve, reject) => {
      wsConsoleB!.once("open", () => resolve());
      wsConsoleB!.once("error", reject);
    });
    wsConsoleB.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString("utf8"));
        if (msg.type === "peer_file_received") wsReceipts.push(msg.receipt);
      } catch {
        /* ignore */
      }
    });

    const pushRes = await fetch(`${baseA}/api/peers/files/push`, {
      method: "POST",
      headers: authHeadersA,
      body: JSON.stringify({ targetNodeId: "theresa-win32", filePath: benchPushFileA }),
    });
    assert.equal(pushRes.status, 200);
    const pushJson = (await pushRes.json()) as any;
    assert.equal(pushJson.ok, true);
    assert.equal(pushJson.receipt.sha256, benchPushSha);
    assert.equal(sha256Buf(await fsp.readFile(pushJson.receipt.savedPath)), benchPushSha);
    await waitFor(() => wsReceipts.length >= 1, 3000, "Receiver pet/console WS receives peer_file_received event");
    assert.equal(wsReceipts[0].senderName, "NineSense");

    // =========================================================================
    // SUITE 3: Module 3.2 Battery / Clock-Jump Wake Reconnect & 3.4 Single-Push Alert Deduplication
    // =========================================================================
    const powerBatRes = await fetch(`http://127.0.0.1:${dAddrB.port}/api/power`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event: "on-battery" }),
    });
    assert.equal(powerBatRes.status, 200);
    const powerState1 = (await (await fetch(`http://127.0.0.1:${dAddrB.port}/api/power`)).json()) as any;
    assert.equal(powerState1.onBattery, true);
    const prevWakeCount = powerState1.wakeCount;

    // Advance Machine B's clock by +45 seconds (> 15s threshold) -> daemon wake watcher detects sleep jump automatically!
    fakeNowB += 45_000;
    await waitFor(async () => {
      const st = (await (await fetch(`http://127.0.0.1:${dAddrB.port}/api/power`)).json()) as any;
      return st.wakeCount > prevWakeCount && typeof st.lastWakeReason === "string" && st.lastWakeReason.startsWith("timer_jump");
    }, 3000, "Daemon clock-jump detector triggers immediate wake reconnect without Electron");

    // 3.4 Alert Single-Push Regression: Configure ntfyUrl on BOTH Machine A and Machine B!
    await fetch(`${baseA}/api/alerts/config`, {
      method: "PUT",
      headers: authHeadersA,
      body: JSON.stringify({ ntfyUrl }),
    });
    await fetch(`${baseB}/api/alerts/config`, {
      method: "PUT",
      headers: authHeadersB,
      body: JSON.stringify({ ntfyUrl }),
    });
    // Wait briefly for peer sync of hasExternalAlerts
    await new Promise((r) => setTimeout(r, 250));
    ntfyPushes.length = 0;

    daemonA.ingestHook("codex", {
      sessionId: "alert-test-1",
      state: "error",
      title: "毕设实验跑完通知",
      summary: "NineSense 上的训练与评测任务告警测试",
    });
    await waitFor(() => ntfyPushes.length >= 1, 3000, "First ntfy push delivered");
    // Wait an extra 300ms to ensure NO second duplicate push arrives from Machine B!
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(ntfyPushes.length, 1, "Symmetric peer mesh MUST send exactly 1 ntfy alert, never 2 duplicates!");

    // And if Machine A has NO external alert channel configured while Machine B DOES, Machine B still delivers 1 push!
    await fetch(`${baseA}/api/alerts/config`, {
      method: "PUT",
      headers: authHeadersA,
      body: JSON.stringify({ ntfyUrl: "" }),
    });
    await new Promise((r) => setTimeout(r, 250));
    ntfyPushes.length = 0;
    daemonA.ingestHook("codex", {
      sessionId: "alert-test-2",
      state: "error",
      title: "仅笔记本配置告警兜底测试",
      summary: "当源机未配告警而关联机配了告警时仍应正常送达 1 次",
    });
    await waitFor(() => ntfyPushes.length >= 1, 3000, "Fallback ntfy push delivered by paired peer");
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(ntfyPushes.length, 1);

    // =========================================================================
    // SUITE 4: Module 2 Local HTTP MCP Server Security, Approval Gate, Loop Guard & 20x Benchmark
    // =========================================================================
    // 4.1 Default OFF -> HTTP 503
    const disabledMcpRes = await fetch(`${baseA}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    assert.equal(disabledMcpRes.status, 503, "MCP must be disabled by default");

    // Enable MCP on both A and B (so we can test loop guard when B tries to call back A!)
    const enableA = await fetch(`${baseA}/api/mcp/config`, {
      method: "PUT",
      headers: authHeadersA,
      body: JSON.stringify({ enabled: true, maxConcurrent: 2, maxDaily: 30 }),
    });
    assert.equal(enableA.status, 200);
    const mcpStatusA = (await (await fetch(`${baseA}/api/mcp/status`, { headers: authHeadersA })).json()) as any;
    const agyUrlA: string = mcpStatusA.agents.antigravity.agentUrl;
    const codexTokenA: string = mcpStatusA.agents.codex.token;
    assert.ok(agyUrlA.includes("/mcp/kivo_mcp_antigravity_"));

    await fetch(`${baseB}/api/mcp/config`, {
      method: "PUT",
      headers: authHeadersB,
      body: JSON.stringify({ enabled: true, maxConcurrent: 2, maxDaily: 30 }),
    });
    const mcpStatusB = (await (await fetch(`${baseB}/api/mcp/status`, { headers: authHeadersB })).json()) as any;
    const codexUrlB: string = mcpStatusB.agents.codex.agentUrl;

    // 4.2 Anti-browser Origin rejection (403) & Missing/Revoked/Rotated token rejection (401)
    const originAttack = await fetch(agyUrlA, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://malicious.site" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    assert.equal(originAttack.status, 403);

    const noTokenRes = await fetch(`${baseA}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    assert.equal(noTokenRes.status, 401);

    // Revoke & rotate codex token on A
    await fetch(`${baseA}/api/mcp/tokens`, {
      method: "POST",
      headers: authHeadersA,
      body: JSON.stringify({ agent: "codex", action: "revoke" }),
    });
    const revokedRes = await fetch(`${baseA}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${codexTokenA}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    assert.equal(revokedRes.status, 401);

    await fetch(`${baseA}/api/mcp/tokens`, {
      method: "POST",
      headers: authHeadersA,
      body: JSON.stringify({ agent: "codex", action: "rotate" }),
    });
    const mcpStatusA2 = (await (await fetch(`${baseA}/api/mcp/status`, { headers: authHeadersA })).json()) as any;
    assert.notEqual(mcpStatusA2.agents.codex.token, codexTokenA);
    assert.equal(mcpStatusA2.agents.codex.revoked, false);

    // 4.3 MCP Initialize & tools/list handshake
    const initRes = await fetch(agyUrlA, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 10,
        method: "initialize",
        params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "agy-test", version: "1.0" } },
      }),
    });
    assert.equal(initRes.status, 200);
    const initJson = (await initRes.json()) as any;
    assert.equal(initJson.result.serverInfo.name, "kivo-orchestrator");

    const listToolsRes = await fetch(agyUrlA, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 11, method: "tools/list" }),
    });
    const listToolsJson = (await listToolsRes.json()) as any;
    assert.equal(listToolsJson.result.tools.length, 6);

    // 4.4 Decision 4: Non-Turbo ('smart') mode holds MCP pull in Approval Center and returns waiting_approval in ~1s!
    const smartRes = await fetch(`${baseA}/api/policy`, {
      method: "PUT",
      headers: authHeadersA,
      body: JSON.stringify({ mode: "smart", tier: "copilot" }),
    });
    assert.equal(smartRes.status, 200);
    await waitFor(() => cloudB!.getClusterSnapshot().policy.mode === "smart", 4000, "Policy mode smart synced");

    const smartPull = await callMcpTool(agyUrlA, "kivo_pull_peer_file", {
      nodeId: "theresa-win32",
      rootId: sharedRootIdB,
      relPath: "thesis-notes.md",
      waitSeconds: 1,
    });
    assert.equal(smartPull.status, 200);
    assert.equal(smartPull.payload.status, "waiting_approval");
    assert.ok(smartPull.payload.taskId);
    assert.ok(smartPull.payload.approvalId);
    assert.ok(smartPull.elapsedMs < 3500, "waitSeconds:1 must return promptly without hanging client");

    // Approve in Approval Center -> kivo_await_subtask returns completed file with verified SHA-256!
    const resolveAprRes = await fetch(
      `${baseA}/api/approvals/${encodeURIComponent("ninesense-win32")}/${encodeURIComponent(smartPull.payload.approvalId)}/resolve`,
      {
        method: "POST",
        headers: authHeadersA,
        body: JSON.stringify({ allow: true }),
      },
    );
    assert.equal(resolveAprRes.status, 200);

    const awaitedPull = await callMcpTool(agyUrlA, "kivo_await_subtask", {
      taskId: smartPull.payload.taskId,
      waitSeconds: 5,
    });
    assert.equal(awaitedPull.payload.status, "completed");
    assert.ok(fs.existsSync(awaitedPull.payload.localPath));

    // Switch back to Turbo ("完全访问") for Loop Guard, Concurrency Cap & 20-Iteration Dual-Node Latency Benchmark
    const turboRes = await fetch(`${baseA}/api/policy`, {
      method: "PUT",
      headers: { ...authHeadersA, "X-Kivo-Risk": "confirm-turbo-v1" },
      body: JSON.stringify({ mode: "turbo", tier: "autopilot" }),
    });
    assert.equal(turboRes.status, 200);
    await waitFor(() => cloudB!.getClusterSnapshot().policy.mode === "turbo", 4000, "Policy mode turbo synced");

    // 4.5 Control-Plane Loop Guard (100% interception without environment variables!) & Max Concurrent = 2
    codexAdapterB.holdRunningMs = 30_000; // Keep inbound MCP session alive on Machine B
    const hop1 = await callMcpTool(agyUrlA, "kivo_dispatch_subtask", {
      nodeId: "theresa-win32",
      adapterType: "codex",
      prompt: "Hop 1: 请检查 Theresa 上的数据目录",
      waitSeconds: 1,
    });
    assert.equal(hop1.payload.status, "running", "Long subtask returns running + taskId after 1s waitSeconds");
    assert.ok(hop1.payload.sessionId);
    assert.ok(hop1.elapsedMs < 3500, "Bounded waitSeconds never hits 60s client timeout");

    // While Machine B is running Hop 1 (inbound source='mcp'), Machine B's agent tries to MCP-dispatch back to Machine A!
    let loopBlockedCount = 0;
    for (let attempt = 0; attempt < 5; attempt++) {
      const reverseHop = await callMcpTool(codexUrlB, "kivo_dispatch_subtask", {
        node: "NineSense",
        agent: "codex",
        prompt: "Reverse Hop: 试图反向派活给 NineSense 造成死循环",
        waitSeconds: 1,
      });
      assert.equal(reverseHop.payload.ok, false);
      assert.equal(reverseHop.payload.code, "MCP_LOOP_GUARD_BLOCKED");
      assert.match(String(reverseHop.payload.error), /防循环保护已拦截/);
      loopBlockedCount++;
    }
    assert.equal(loopBlockedCount, 5, "100% (5/5) reverse MCP dispatch attempts blocked by control-plane loop guard");

    // Test concurrency cap (maxConcurrent = 2 on Machine A): start a 2nd running task, then 3rd must be rejected!
    const hop2 = await callMcpTool(agyUrlA, "kivo_dispatch_subtask", {
      nodeId: "theresa-win32",
      adapterType: "codex",
      prompt: "Concurrent task #2",
      waitSeconds: 1,
    });
    assert.equal(hop2.payload.status, "running");

    const hop3 = await callMcpTool(agyUrlA, "kivo_dispatch_subtask", {
      nodeId: "theresa-win32",
      adapterType: "codex",
      prompt: "Concurrent task #3 exceeding cap 2",
      waitSeconds: 1,
    });
    assert.equal(hop3.payload.ok, false);
    assert.match(String(hop3.payload.error), /并发上限/);

    // Settle hop1 & hop2 on Machine B and verify kivo_await_subtask returns completed!
    codexAdapterB.settleSession(hop1.payload.sessionId);
    codexAdapterB.settleSession(hop2.payload.sessionId);
    await daemonB.refresh();
    const hop1Done = await callMcpTool(agyUrlA, "kivo_await_subtask", {
      taskId: hop1.payload.taskId,
      waitSeconds: 5,
    });
    const hop2Done = await callMcpTool(agyUrlA, "kivo_await_subtask", {
      taskId: hop2.payload.taskId,
      waitSeconds: 5,
    });
    assert.equal(hop1Done.payload.status, "completed");
    assert.equal(hop2Done.payload.status, "completed");

    // =========================================================================
    // 4.6 20-ITERATION REAL DUAL-NODE HTTP MCP BENCHMARK (Median & P95 ms)
    // =========================================================================
    codexAdapterB.holdRunningMs = 0; // Instant mock execution to measure pure Kivo MCP + WS RPC + Control-Plane overhead
    await fetch(`${baseA}/api/mcp/config`, {
      method: "PUT",
      headers: authHeadersA,
      body: JSON.stringify({ enabled: true, maxConcurrent: 4, maxDaily: 200 }),
    });

    const ITERATIONS = 20;
    const latListPeers: number[] = [];
    const latSearchFiles: number[] = [];
    const latPullFile: number[] = [];
    const latPushFile: number[] = [];
    const latDispatchAndSettle: number[] = [];

    // Warmup 1 call
    await callMcpTool(agyUrlA, "kivo_list_peers", { refreshRoots: true });

    for (let i = 0; i < ITERATIONS; i++) {
      // 1. kivo_list_peers (cached snapshot read)
      const r1 = await callMcpTool(agyUrlA, "kivo_list_peers", { refreshRoots: false });
      assert.equal(r1.payload.ok, true);
      latListPeers.push(r1.elapsedMs);

      // 2. kivo_search_peer_files (cross-node RPC + ReadGuard directory walk on Machine B)
      const r2 = await callMcpTool(agyUrlA, "kivo_search_peer_files", {
        nodeId: "theresa-win32",
        rootId: sharedRootIdB,
        query: "experiment",
      });
      assert.equal(r2.payload.ok, true);
      assert.equal(r2.payload.items.length, 1);
      latSearchFiles.push(r2.elapsedMs);

      // 3. kivo_pull_peer_file (128 KiB file pulled from Machine B -> Machine A + SHA-256 verified)
      const r3 = await callMcpTool(agyUrlA, "kivo_pull_peer_file", {
        nodeId: "theresa-win32",
        rootId: sharedRootIdB,
        relPath: "experiment-metrics.bin",
        waitSeconds: 10,
      });
      assert.equal(r3.payload.ok, true);
      assert.equal(r3.payload.status, "completed");
      assert.equal(r3.payload.sha256, benchPullSha);
      latPullFile.push(r3.elapsedMs);

      // 4. kivo_push_file_to_peer (128 KiB file staged to A's Outbox -> pulled & SHA-256 verified into B's Inbox)
      const r4 = await callMcpTool(agyUrlA, "kivo_push_file_to_peer", {
        nodeId: "theresa-win32",
        localPath: benchPushFileA,
        waitSeconds: 10,
      });
      assert.equal(r4.payload.ok, true);
      assert.equal(r4.payload.status, "completed");
      assert.equal(r4.payload.sha256, benchPushSha);
      latPushFile.push(r4.elapsedMs);

      // 5. kivo_dispatch_subtask (cross-node dispatch + state_sync settlement wakeup)
      const r5 = await callMcpTool(agyUrlA, "kivo_dispatch_subtask", {
        nodeId: "theresa-win32",
        adapterType: "codex",
        prompt: `Benchmark subtask iteration #${i + 1}`,
        waitSeconds: 10,
      });
      assert.equal(r5.payload.ok, true);
      if (r5.payload.status !== "completed") {
        await daemonB.refresh();
        const r5Await = await callMcpTool(agyUrlA, "kivo_await_subtask", {
          taskId: r5.payload.taskId,
          waitSeconds: 10,
        });
        assert.equal(r5Await.payload.status, "completed");
        latDispatchAndSettle.push(r5.elapsedMs + r5Await.elapsedMs);
      } else {
        latDispatchAndSettle.push(r5.elapsedMs);
      }
    }

    const benchmarkReport = {
      iterations: ITERATIONS,
      loopGuardInterceptionRate: "100% (5/5)",
      tools: {
        kivo_list_peers: summarizeMs(latListPeers),
        kivo_search_peer_files: summarizeMs(latSearchFiles),
        kivo_pull_peer_file_128KiB: summarizeMs(latPullFile),
        kivo_push_file_to_peer_128KiB: summarizeMs(latPushFile),
        kivo_dispatch_and_await_subtask: summarizeMs(latDispatchAndSettle),
      },
    };
    console.log("\n[KIVO_V087_MCP_BENCHMARK_JSON]" + JSON.stringify(benchmarkReport));
  } finally {
    try {
      wsConsoleB?.terminate();
    } catch {
      /* ignore */
    }
    await Promise.allSettled([daemonA?.stop(), daemonB?.stop()]);
    await Promise.allSettled([cloudA?.stop(), cloudB?.stop()]);
    await new Promise<void>((resolve) => ntfyServer.close(() => resolve()));
    await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
});
