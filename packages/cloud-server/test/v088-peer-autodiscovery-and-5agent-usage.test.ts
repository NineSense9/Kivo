import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { DshAdapter } from "@kivo/adapter-dsh";
import { WorkBuddyAdapter } from "@kivo/adapter-workbuddy";
import { KivoLocalDaemon } from "@kivo/daemon";
import {
  KivoCloudServer,
  normalizePeerProbeEndpoint,
  parseTailscaleStatusJson,
  resolveKivoMcpServerVersion,
} from "../src/index.js";

const zstdCompressSync = (zlib as unknown as { zstdCompressSync?: (buf: Buffer) => Buffer }).zstdCompressSync;

async function waitFor(fn: () => Promise<boolean> | boolean, timeoutMs = 10_000, stepMs = 80): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error("Timed out waiting for condition");
}

test("v0.8.8: Tailscale offline hint, zero-code direct IP probe, and automatic port/IP rediscovery", async () => {
  assert.equal(normalizePeerProbeEndpoint("100.101.1.7", 4730), "http://100.101.1.7:4730");
  assert.equal(normalizePeerProbeEndpoint("192.168.1.55:4830", 4730), "http://192.168.1.55:4830");

  const parsedTs = parseTailscaleStatusJson(
    JSON.stringify({
      BackendState: "Running",
      Self: { TailscaleIPs: ["100.102.108.14", "fd7a:115c:a1e0::1"] },
      Peer: {
        "nodekey:abc": {
          HostName: "theresa",
          DNSName: "theresa.tail123.ts.net.",
          TailscaleIPs: ["100.101.1.7"],
          Online: false,
        },
      },
    }),
  );
  assert.ok(parsedTs);
  assert.equal(parsedTs.selfRunning, true);
  assert.equal(parsedTs.selfIpv4, "100.102.108.14");
  assert.equal(parsedTs.peers.length, 1);
  assert.equal(parsedTs.peers[0].ipv4, "100.101.1.7");
  assert.equal(parsedTs.peers[0].online, false);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kivo-v088-peer-"));
  let tsOnline = false;
  let arpCandidates: string[] = [];

  const daemonA = new KivoLocalDaemon({
    port: 0,
    nodeId: "ninesense-win32",
    displayName: "NineSense",
    nodeConfigFilePath: path.join(tmp, "node-a.json"),
    adapters: [],
  });
  const addrDa = await daemonA.start();

  const cloudA = new KivoCloudServer({
    port: 0,
    host: "127.0.0.1",
    configFilePath: path.join(tmp, "cloud-a.json"),
    localDaemonUrl: `http://127.0.0.1:${addrDa.port}`,
    discoveryPort: false,
    tailscaleStatusProvider: async () => ({
      selfRunning: true,
      selfIpv4: "100.102.108.14",
      peers: [
        {
          hostName: "theresa",
          dnsLabel: "theresa",
          ipv4: "100.101.1.7",
          online: tsOnline,
        },
      ],
    }),
    arpNeighborProvider: async () => arpCandidates,
  });
  const addrCa = await cloudA.start();
  await daemonA.updateUplink({ cloudUrl: `ws://127.0.0.1:${addrCa.port}/ws/node` });

  let daemonB: KivoLocalDaemon | undefined = new KivoLocalDaemon({
    port: 0,
    nodeId: "theresa-win32",
    displayName: "Theresa",
    nodeConfigFilePath: path.join(tmp, "node-b.json"),
    adapters: [],
  });
  const addrDb1 = await daemonB.start();

  let cloudB: KivoCloudServer | undefined = new KivoCloudServer({
    port: 0,
    host: "127.0.0.1",
    configFilePath: path.join(tmp, "cloud-b.json"),
    localDaemonUrl: `http://127.0.0.1:${addrDb1.port}`,
    discoveryPort: false,
  });
  const addrCb1 = await cloudB.start();
  await daemonB.updateUplink({ cloudUrl: `ws://127.0.0.1:${addrCb1.port}/ws/node` });

  try {
    // 1. Initial symmetric pairing
    const codeRes = await fetch(`http://127.0.0.1:${addrCb1.port}/api/pairing/code`, { method: "POST" });
    const codeJson = (await codeRes.json()) as { code: string };
    const pairRes = await fetch(`http://127.0.0.1:${addrCa.port}/api/peers/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetUrl: `http://127.0.0.1:${addrCb1.port}`,
        code: codeJson.code,
      }),
    });
    const pairJson = (await pairRes.json()) as { ok: boolean };
    assert.equal(pairJson.ok, true);

    await waitFor(async () => {
      const r = await fetch(`http://127.0.0.1:${addrCa.port}/api/cluster`);
      const snap = (await r.json()) as { nodes: Array<{ nodeId: string; online: boolean }> };
      return snap.nodes.filter((n) => n.online).length === 2;
    });

    // 2. Simulate Theresa disconnecting completely (both cloudB and daemonB offline) while Tailscale is OFF
    await daemonB.stop();
    daemonB = undefined;
    await cloudB.stop();
    cloudB = undefined;

    await waitFor(async () => {
      const r = await fetch(`http://127.0.0.1:${addrCa.port}/api/peers`);
      const j = (await r.json()) as { peers: Array<{ online: boolean }> };
      return j.peers.length === 1 && j.peers[0].online === false;
    });

    // Reconcile while Theresa is offline and Tailscale is OFF -> offlineHint should diagnose 100.101.1.7 offline!
    const recOffline = await fetch(`http://127.0.0.1:${addrCa.port}/api/peers/reconcile`, { method: "POST" });
    const recOfflineJson = (await recOffline.json()) as {
      ok: boolean;
      peers: Array<{ peerId: string; online: boolean; offlineHint?: string }>;
    };
    assert.equal(recOfflineJson.ok, true);
    assert.equal(recOfflineJson.peers[0].online, false);
    assert.match(recOfflineJson.peers[0].offlineHint ?? "", /100\.101\.1\.7/);

    // 3. Restart Theresa on a brand-new port (simulating new IP/endpoint without re-pairing; don't let daemonB auto-dial old A yet)
    fs.writeFileSync(
      path.join(tmp, "node-b.json"),
      JSON.stringify({ displayName: "Theresa" }, null, 2),
      "utf8",
    );
    daemonB = new KivoLocalDaemon({
      port: 0,
      nodeId: "theresa-win32",
      displayName: "Theresa",
      nodeConfigFilePath: path.join(tmp, "node-b.json"),
      adapters: [],
    });
    const addrDb2 = await daemonB.start();

    // Also clear cloudB's saved endpoint for A so neither side knows the other's live endpoint until probe!
    const savedCb = JSON.parse(fs.readFileSync(path.join(tmp, "cloud-b.json"), "utf8"));
    for (const p of savedCb.mesh?.peers ?? []) {
      p.endpoints = ["http://192.0.2.254:4730"];
      delete p.activeEndpoint;
    }
    fs.writeFileSync(path.join(tmp, "cloud-b.json"), JSON.stringify(savedCb, null, 2), "utf8");

    cloudB = new KivoCloudServer({
      port: 0,
      host: "127.0.0.1",
      configFilePath: path.join(tmp, "cloud-b.json"),
      localDaemonUrl: `http://127.0.0.1:${addrDb2.port}`,
      discoveryPort: false,
    });
    const addrCb2 = await cloudB.start();
    assert.notEqual(addrCb2.port, addrCb1.port);
    await daemonB.updateUplink({ cloudUrl: `ws://127.0.0.1:${addrCb2.port}/ws/node` });

    // 4. Test zero-code direct IP/endpoint probe (`POST /api/peers/:id/probe`) using existing sharedSecret!
    const probeRes = await fetch(`http://127.0.0.1:${addrCa.port}/api/peers/theresa-win32/probe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetUrl: `127.0.0.1:${addrCb2.port}` }),
    });
    const probeJson = (await probeRes.json()) as { ok: boolean; endpoint: string };
    assert.equal(probeJson.ok, true);
    assert.equal(probeJson.endpoint, `http://127.0.0.1:${addrCb2.port}`);

    // Both nodes automatically reconnect to 2/2 online without any 6-digit code!
    await waitFor(async () => {
      const [ra, rb] = await Promise.all([
        fetch(`http://127.0.0.1:${addrCa.port}/api/cluster`).then((r) => r.json() as Promise<{ nodes: Array<{ online: boolean }> }>),
        fetch(`http://127.0.0.1:${addrCb2.port}/api/cluster`).then((r) => r.json() as Promise<{ nodes: Array<{ online: boolean }> }>),
      ]);
      return ra.nodes.filter((n) => n.online).length === 2 && rb.nodes.filter((n) => n.online).length === 2;
    });
  } finally {
    await Promise.allSettled([cloudA.stop(), cloudB?.stop(), daemonA.stop(), daemonB?.stop()]);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("v0.8.8: DSH (.jsonl.zstd multi-frame) & WorkBuddy (.jsonl) incremental usage ledger E2E", async () => {
  assert.ok(zstdCompressSync, "Node built-in zstdCompressSync required");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kivo-v088-usage-"));

  // 1. Seed DSH non-UUID session with concatenated Zstd frame #1
  const dshSessionsRoot = path.join(tmp, "dsh-sessions");
  const dshSessId = "session-675c89c0-6c09-44ab-9999";
  const dshSessDir = path.join(dshSessionsRoot, "--E-Kivo-Dev--", dshSessId);
  fs.mkdirSync(dshSessDir, { recursive: true });
  const dshLogFile = path.join(dshSessDir, "session.v4.jsonl.zstd");
  const now = Date.now();

  const frame1Text =
    [
      JSON.stringify({ type: "session", id: dshSessId, cwd: "E:\\Kivo-Dev" }),
      JSON.stringify({
        type: "model/selection",
        time: now - 5000,
        data: { provider: "deepseek", model: "deepseek-v4.1-flash" },
      }),
      JSON.stringify({
        type: "assistant/message",
        time: now - 4000,
        data: {
          turn: 1,
          step: 1,
          message: { id: "dsh-msg-1", role: "assistant", content: "SECRET_DSH_TEXT_NEVER_LEAK" },
          usage: {
            inputTokens: 420,
            cacheReadTokens: 8400,
            outputTokens: 310,
            reasoningTokens: 190,
          },
        },
      }),
    ].join("\n") + "\n";
  fs.writeFileSync(dshLogFile, zstdCompressSync!(Buffer.from(frame1Text, "utf8")));

  // 2. Seed WorkBuddy session with duplicate messageId lines + cache hit/miss + thinking tokens
  const wbHome = path.join(tmp, "workbuddy-home");
  const wbProjDir = path.join(wbHome, "projects", "E-Kivo-Dev");
  fs.mkdirSync(wbProjDir, { recursive: true });
  const wbSid = "17949f08-1d1e-4f7b-b123-456789abcdef";
  const wbFile = path.join(wbProjDir, `${wbSid}.jsonl`);
  const wbLine1 = {
    id: "wb-1",
    timestamp: now - 3000,
    type: "function_call",
    content: "SECRET_WB_PROMPT_NEVER_LEAK",
    providerData: {
      messageId: "wb-msg-001",
      model: "glm-5.3-flash",
      rawUsage: {
        prompt_tokens: 32367,
        prompt_cache_hit_tokens: 13760,
        prompt_cache_miss_tokens: 18607,
        completion_tokens: 183,
        completion_thinking_tokens: 63,
      },
    },
  };
  // Second record with identical messageId must be deduplicated!
  const wbLine1Dup = { ...wbLine1, id: "wb-1-dup", type: "message" };
  fs.writeFileSync(wbFile, `${JSON.stringify(wbLine1)}\n${JSON.stringify(wbLine1Dup)}\n`, "utf8");

  const cloud = new KivoCloudServer({
    port: 0,
    host: "127.0.0.1",
    configFilePath: path.join(tmp, "cloud.json"),
    discoveryPort: false,
  });
  const addrC = await cloud.start();

  const daemon = new KivoLocalDaemon({
    port: 0,
    nodeId: "usage-test-node",
    displayName: "UsageNode",
    nodeConfigFilePath: path.join(tmp, "node.json"),
    cloudUrl: `ws://127.0.0.1:${addrC.port}/ws/node`,
    adapters: [
      new DshAdapter({ sessionDirs: [dshSessionsRoot] }),
      new WorkBuddyAdapter({ workbuddyHome: wbHome }),
    ],
  });
  const addrD = await daemon.start();

  try {
    await waitFor(async () => {
      const r = await fetch(`http://127.0.0.1:${addrC.port}/api/usage?since=${now - 60_000}`);
      const j = (await r.json()) as {
        mode: string;
        rows: Array<{
          agent: string;
          sessionId: string;
          input: number;
          cache: number;
          output: number;
          thinking?: number;
          model?: string;
        }>;
      };
      const hasDsh = j.rows.some((x) => x.agent === "dsh" && x.sessionId === dshSessId);
      const hasWb = j.rows.some((x) => x.agent === "workbuddy" && x.sessionId === wbSid);
      return j.mode === "sqlite" && hasDsh && hasWb;
    });

    // Append Zstd frame #2 to DSH and turn #2 to WorkBuddy to verify incremental byte-offset continuation!
    const frame2Text =
      JSON.stringify({
        type: "assistant/message",
        time: now - 1000,
        data: {
          turn: 1,
          step: 2,
          message: { id: "dsh-msg-2", role: "assistant" },
          usage: {
            inputTokens: 150,
            cacheReadTokens: 8900,
            outputTokens: 95,
            reasoningTokens: 40,
          },
        },
      }) + "\n";
    fs.appendFileSync(dshLogFile, zstdCompressSync!(Buffer.from(frame2Text, "utf8")));

    const wbLine2 = {
      id: "wb-2",
      timestamp: now - 900,
      type: "message",
      providerData: {
        messageId: "wb-msg-002",
        model: "glm-5.3-flash",
        rawUsage: {
          prompt_tokens: 33000,
          prompt_cache_hit_tokens: 32000,
          prompt_cache_miss_tokens: 1000,
          completion_tokens: 240,
          completion_thinking_tokens: 110,
        },
      },
    };
    fs.appendFileSync(wbFile, `${JSON.stringify(wbLine2)}\n`, "utf8");

    await waitFor(async () => {
      const r = await fetch(`http://127.0.0.1:${addrC.port}/api/usage?since=${now - 60_000}`);
      const j = (await r.json()) as { rows: Array<{ agent: string }> };
      const dshRows = j.rows.filter((x) => x.agent === "dsh");
      const wbRows = j.rows.filter((x) => x.agent === "workbuddy");
      return dshRows.length === 2 && wbRows.length === 2;
    });

    const [cloudUsage, daemonUsage] = await Promise.all([
      fetch(`http://127.0.0.1:${addrC.port}/api/usage?since=${now - 60_000}`).then((r) => r.json() as Promise<any>),
      fetch(`http://127.0.0.1:${addrD.port}/api/usage?since=${now - 60_000}`).then((r) => r.json() as Promise<any>),
    ]);

    const rawDump = JSON.stringify(cloudUsage);
    assert.ok(!rawDump.includes("SECRET_DSH_TEXT_NEVER_LEAK"));
    assert.ok(!rawDump.includes("SECRET_WB_PROMPT_NEVER_LEAK"));

    const dsh1 = cloudUsage.rows.find((x: any) => x.agent === "dsh" && x.output === 310);
    assert.ok(dsh1);
    assert.equal(dsh1.input, 420);
    assert.equal(dsh1.cache, 8400);
    assert.equal(dsh1.thinking, 190);
    assert.equal(dsh1.model, "deepseek-v4.1-flash");

    const wb1 = cloudUsage.rows.find((x: any) => x.agent === "workbuddy" && x.output === 183);
    assert.ok(wb1);
    // Critical: input (18607) + cache (13760) === prompt_tokens (32367), no double counting!
    assert.equal(wb1.input, 18607);
    assert.equal(wb1.cache, 13760);
    assert.equal(wb1.thinking, 63);
    assert.equal(wb1.model, "glm-5.3-flash");

    // Local daemon ledger matches cloud ledger count
    assert.equal(daemonUsage.rows.filter((x: any) => x.agent === "dsh").length, 2);
    assert.equal(daemonUsage.rows.filter((x: any) => x.agent === "workbuddy").length, 2);
  } finally {
    await Promise.allSettled([daemon.stop(), cloud.stop()]);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("v0.8.8: MCP serverInfo.version resolves dynamically from package.json", async () => {
  let rootDir = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
  while (!fs.existsSync(path.join(rootDir, "apps", "desktop-pet", "package.json"))) {
    const parent = path.dirname(rootDir);
    if (parent === rootDir) throw new Error("Could not locate monorepo root");
    rootDir = parent;
  }
  const desktopPkg = JSON.parse(
    fs.readFileSync(path.join(rootDir, "apps", "desktop-pet", "package.json"), "utf8"),
  ) as { version: string };
  const rootPkg = JSON.parse(
    fs.readFileSync(path.join(rootDir, "package.json"), "utf8"),
  ) as { version: string };
  assert.equal(desktopPkg.version, rootPkg.version);
  assert.equal(resolveKivoMcpServerVersion(), desktopPkg.version);
});
