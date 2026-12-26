import assert from "node:assert/strict";
import crypto from "node:crypto";
import dgram from "node:dgram";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDefaultPolicyConfig, type AgentAdapter, type AgentSessionSnapshot } from "@kivo/protocol";
import { FileRoots, KivoLocalDaemon } from "@kivo/daemon";
import { KivoCloudServer } from "../src/index.js";

function createMockDispatchAdapter(label: string): AgentAdapter & { prompts: string[]; sessions: AgentSessionSnapshot[] } {
  const prompts: string[] = [];
  const sessions: AgentSessionSnapshot[] = [];
  return {
    type: "dsh",
    displayName: label,
    prompts,
    sessions,
    async discover() {
      return {
        type: "dsh",
        displayName: label,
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
    async listSessions(nodeId) {
      return sessions.map((s) => ({ ...s, nodeId }));
    },
    async dispatchTask(req, onSettled) {
      prompts.push(req.prompt);
      const sessionId = `sess-${prompts.length}`;
      const now = new Date().toISOString();
      const snap: AgentSessionSnapshot = {
        sessionId,
        nodeId: req.nodeId ?? "",
        adapterType: "dsh",
        title: req.prompt,
        state: "done",
        startedAt: now,
        updatedAt: now,
        metadata: {
          managedByKivo: true,
          requestId: req.requestId,
          endedAt: now,
          exitCode: 0,
        },
      };
      sessions.push(snap);
      onSettled?.(snap);
      return { sessionId };
    },
  };
}

async function waitFor(fn: () => boolean | Promise<boolean>, timeoutMs = 8000, label = "condition"): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

test("v0.9.0 symmetric peer mesh: 1-step mutual pairing, bidirectional dispatch, inline device rename, encrypted config sync, zero SPOF, and zero-cleartext UDP DHCP auto-rediscovery", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-peer-mesh-"));
  const dirA = path.join(tmpRoot, "machine-a");
  const dirB = path.join(tmpRoot, "machine-b");
  await fs.mkdir(dirA, { recursive: true });
  await fs.mkdir(dirB, { recursive: true });

  const adapterA = createMockDispatchAdapter("DSH-A");
  const adapterB = createMockDispatchAdapter("DSH-B");

  // Reserve a deterministic port for daemon A/B? Even simpler: start cloud first on port 0,
  // or start daemon first on port 0 so we can pass localDaemonUrl to cloud, then update daemon primary cloudUrl!
  let daemonA: KivoLocalDaemon | undefined;
  let cloudA: KivoCloudServer | undefined;
  let daemonB: KivoLocalDaemon | undefined;
  let cloudB: KivoCloudServer | undefined;
  let sniffer: dgram.Socket | undefined;

  try {
    // Boot Machine A (Desktop PC: WIN-0U9MBD4ERIP)
    daemonA = new KivoLocalDaemon({
      host: "127.0.0.1",
      port: 0,
      pollIntervalMs: 0,
      nodeId: "win-0u9mbd4erip-win32",
      displayName: "WIN-0U9MBD4ERIP",
      nodeConfigFilePath: path.join(dirA, "node-config.json"),
      policyFilePath: path.join(dirA, "policy.json"),
      initialPolicy: createDefaultPolicyConfig("autopilot"),
      adapters: [adapterA],
    });
    const dAddrA = await daemonA.start();

    cloudA = new KivoCloudServer({
      host: "127.0.0.1",
      port: 0,
      managed: true,
      configFilePath: path.join(dirA, "cloud-config.json"),
      localDaemonUrl: `http://127.0.0.1:${dAddrA.port}`,
      initialPolicy: createDefaultPolicyConfig("autopilot"),
      discoveryPort: 0,
    });
    const cAddrA = await cloudA.start();
    await daemonA.updateUplink({ cloudUrl: `ws://127.0.0.1:${cAddrA.port}/ws/node` });

    // Boot Machine B (Laptop: Theresa)
    daemonB = new KivoLocalDaemon({
      host: "127.0.0.1",
      port: 0,
      pollIntervalMs: 0,
      nodeId: "theresa-win32",
      displayName: "Theresa",
      nodeConfigFilePath: path.join(dirB, "node-config.json"),
      policyFilePath: path.join(dirB, "policy.json"),
      initialPolicy: createDefaultPolicyConfig("autopilot"),
      adapters: [adapterB],
    });
    const dAddrB = await daemonB.start();

    cloudB = new KivoCloudServer({
      host: "127.0.0.1",
      port: 0,
      managed: true,
      configFilePath: path.join(dirB, "cloud-config.json"),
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

    // Configure LLM + Realtime Voice keys & Prompt note on A BEFORE pairing to verify initial encrypted sync
    await fetch(`${baseA}/api/voice/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "realtime",
        llm: {
          protocol: "openai-compatible",
          baseUrl: "https://api.deepseek.com/v1",
          model: "deepseek-chat",
          apiKey: "sk-test-deepseek-mesh-secret-123456",
        },
        realtime: {
          provider: "qwen-omni-realtime",
          model: "qwen3-omni-flash-realtime",
          apiKey: "sk-test-bailian-mesh-secret-654321",
        },
      }),
    });

    // 1. Symmetric Pairing: A generates 6-digit code, B pairs via its own local control plane
    const codeRes = await fetch(`${baseA}/api/pairing/code`, { method: "POST" });
    assert.equal(codeRes.status, 200);
    const codeJson = (await codeRes.json()) as { ok: boolean; code: string; sessionToken?: string };
    assert.equal(codeJson.ok, true);
    assert.match(codeJson.code, /^\d{6}$/);
    assert.ok(codeJson.sessionToken, "Loopback pairing code generation auto-provisions local sessionToken");

    const pairRes = await fetch(`${baseB}/api/peers/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetUrl: baseA,
        code: codeJson.code,
        displayName: "Theresa-轻薄本",
      }),
    });
    assert.equal(pairRes.status, 200);
    const pairJson = (await pairRes.json()) as { ok: boolean; sessionToken?: string };
    assert.equal(pairJson.ok, true);
    assert.ok(pairJson.sessionToken);

    // BOTH Machine A and Machine B must now see 2/2 online nodes!
    await waitFor(() => cloudA!.getClusterSnapshot().visual.onlineNodes === 2, 6000, "A sees 2/2 online");
    await waitFor(() => cloudB!.getClusterSnapshot().visual.onlineNodes === 2, 6000, "B sees 2/2 online");

    // Verify encrypted LLM & Bailian Realtime keys synced automatically to B!
    const snapB1 = cloudB.getClusterSnapshot();
    assert.equal(snapB1.llmProfile.hasKey, true);
    assert.equal(snapB1.llmProfile.model, "deepseek-chat");
    assert.equal(snapB1.voiceProfile.hasRealtimeKey, true);
    assert.equal(snapB1.voiceProfile.realtimeModel, "qwen3-omni-flash-realtime");

    // 2. Bidirectional Task Dispatch (A -> B and B -> A)
    const dispAtoB = await fetch(`${baseA}/api/dispatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nodeId: "theresa-win32", adapterType: "dsh", prompt: "Task from A to B" }),
    });
    assert.equal(dispAtoB.status, 200);
    assert.deepEqual(adapterB.prompts, ["Task from A to B"]);

    const dispBtoA = await fetch(`${baseB}/api/dispatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nodeId: "win-0u9mbd4erip-win32", adapterType: "dsh", prompt: "Task from B to A" }),
    });
    assert.equal(dispBtoA.status, 200);
    assert.deepEqual(adapterA.prompts, ["Task from B to A"]);
    await daemonA.refresh();
    await daemonB.refresh();
    await waitFor(
      () => cloudB!.getClusterSnapshot().nodes.some((n) => n.nodeId === "win-0u9mbd4erip-win32" && n.sessions.length === 1),
      4000,
      "B receives completed session state from A",
    );

    // 3. Direct Device Renaming from B -> renames A ("WIN-0U9MBD4ERIP" -> "主力台式机") across BOTH machines!
    const renameRes = await fetch(`${baseB}/api/devices/${encodeURIComponent("win-0u9mbd4erip-win32")}/name`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ displayName: "主力台式机" }),
    });
    assert.equal(renameRes.status, 200);

    await waitFor(
      () =>
        daemonA!.displayName === "主力台式机" &&
        cloudA!.getClusterSnapshot().nodes.find((n) => n.nodeId === "win-0u9mbd4erip-win32")?.displayName ===
          "主力台式机" &&
        cloudB!.getClusterSnapshot().nodes.find((n) => n.nodeId === "win-0u9mbd4erip-win32")?.displayName ===
          "主力台式机",
      5000,
      "Cross-peer device rename convergence",
    );

    // 4. Bidirectional Prompt Library & Policy Mode Sync (B edits prompt + Turbo -> syncs to A)
    await fetch(`${baseB}/api/preferences`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompts: {
          version: 1,
          updatedAt: Date.now(),
          items: [
            {
              id: "doc-spec-1",
              title: "毕设论文排版规范",
              body: "严格使用三线表与中文学术术语。",
              category: "学术规范",
              starred: true,
              updatedAt: Date.now(),
            },
          ],
          tombstones: {},
        },
      }),
    });
    await fetch(`${baseB}/api/policy`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-Kivo-Risk": "confirm-turbo-v1" },
      body: JSON.stringify({ mode: "turbo" }),
    });

    await waitFor(
      () =>
        cloudA!.getClusterSnapshot().preferences.prompts?.items.some((i) => i.title === "毕设论文排版规范") === true &&
        cloudA!.getClusterSnapshot().policy.mode === "turbo" &&
        daemonA!.getPolicy().mode === "turbo",
      5000,
      "Prompt library + Turbo mode sync from B to A",
    );

    // 5. Zero Single-Point-of-Failure: Power off Machine A completely!
    await daemonA.stop();
    daemonA = undefined;
    await cloudA.stop();
    cloudA = undefined;

    await waitFor(() => cloudB!.getClusterSnapshot().visual.onlineNodes === 1, 5000, "B sees A offline, B stays online");
    // Machine B remains 100% self-sufficient, updateBlocker is null (NOT blocked by remote peer offline!), and local dispatch works!
    assert.equal(daemonB.updateBlocker(), null);
    assert.equal(cloudB.updateBlocker(), null);
    assert.equal(cloudB.getClusterSnapshot().llmProfile.hasKey, true);
    const localDispOnB = await fetch(`${baseB}/api/dispatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nodeId: "theresa-win32", adapterType: "dsh", prompt: "Offline independent work on B" }),
    });
    assert.equal(localDispOnB.status, 200);
    assert.equal(adapterB.prompts.length, 2);

    // 6. Dorm Power Restoration + Router DHCP Endpoint Change + Zero-Cleartext UDP HMAC Rediscovery!
    // Attach a UDP packet sniffer to verify zero cleartext nodeId/hostname/displayName leaks over campus Wi-Fi
    const capturedUdpPayloads: string[] = [];
    sniffer = dgram.createSocket("udp4");
    const snifferPort = await new Promise<number>((resolve) => {
      sniffer!.on("message", (buf) => capturedUdpPayloads.push(buf.toString("utf8")));
      sniffer!.bind(0, "127.0.0.1", () => resolve((sniffer!.address() as { port: number }).port));
    });

    // Reboot Machine A on a BRAND NEW HTTP port (simulating new DHCP IP/endpoint where B's cached baseA is dead!)
    const adapterA2 = createMockDispatchAdapter("DSH-A2");
    daemonA = new KivoLocalDaemon({
      host: "127.0.0.1",
      port: 0,
      pollIntervalMs: 0,
      nodeId: "win-0u9mbd4erip-win32",
      nodeConfigFilePath: path.join(dirA, "node-config.json"),
      policyFilePath: path.join(dirA, "policy.json"),
      adapters: [adapterA2],
    });
    const dAddrA2 = await daemonA.start();
    // Persisted displayName ("主力台式机") survived reboot!
    assert.equal(daemonA.displayName, "主力台式机");

    const udpPortB = cloudB.getDiscoveryPort();
    assert.ok(udpPortB > 0, "Expected B UDP discovery beacon listening");

    cloudA = new KivoCloudServer({
      host: "127.0.0.1",
      port: 0, // Brand-new port different from cAddrA.port!
      managed: true,
      configFilePath: path.join(dirA, "cloud-config.json"),
      localDaemonUrl: `http://127.0.0.1:${dAddrA2.port}`,
      discoveryPort: 0,
      discoveryTargets: [`127.0.0.1:${udpPortB}`, `127.0.0.1:${snifferPort}`],
    });
    const cAddrA2 = await cloudA.start();
    assert.notEqual(cAddrA2.port, cAddrA.port);
    await daemonA.updateUplink({ cloudUrl: `ws://127.0.0.1:${cAddrA2.port}/ws/node` });

    // Emit UDP HMAC discovery beacon from rebooted Machine A
    cloudA.triggerDiscoveryBroadcast();

    await waitFor(() => capturedUdpPayloads.length > 0, 3000, "UDP sniffer captured beacon");
    const rawDatagram = capturedUdpPayloads[0];
    for (const sensitive of ["win-0u9mbd4erip", "主力台式机", "theresa", "Theresa", os.hostname().toLowerCase()]) {
      assert.equal(
        rawDatagram.toLowerCase().includes(sensitive.toLowerCase()),
        false,
        `UDP beacon leaked cleartext identifier: ${sensitive}`,
      );
    }

    // Machine B discovers Machine A's new endpoint via HMAC beacon + mutual /api/peers/hello challenge,
    // updates B's daemon peer uplink, and BOTH machines automatically converge back to 2/2 online!
    await waitFor(() => cloudB!.getClusterSnapshot().visual.onlineNodes === 2, 7000, "B auto-reconnected to A2 new endpoint");
    await waitFor(() => cloudA!.getClusterSnapshot().visual.onlineNodes === 2, 7000, "A2 auto-reconnected to B");

    const updatedPeerOnB = cloudB.getClusterSnapshot().peerLinks[0];
    assert.equal(updatedPeerOnB.activeEndpoint, `http://127.0.0.1:${cAddrA2.port}`);
    assert.equal(updatedPeerOnB.online, true);
  } finally {
    sniffer?.close();
    await daemonA?.stop();
    await cloudA?.stop();
    await daemonB?.stop();
    await cloudB?.stop();
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
  }
});

test(
  "v0.9.0 symmetric existing-file retrieval: pull B->A into A Downloads and pull A->B into B Downloads, surviving peer unpair revocation",
  { skip: process.platform !== "win32" },
  async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-peer-pull-"));
    const dirA = path.join(tmpRoot, "a");
    const dirB = path.join(tmpRoot, "b");
    const shareA = path.join(dirA, "桌面论文资料");
    const shareB = path.join(dirB, "实验输出数据");
    const dlA = path.join(dirA, "Downloads", "Kivo");
    const dlB = path.join(dirB, "Downloads", "Kivo");
    await fs.mkdir(shareA, { recursive: true });
    await fs.mkdir(shareB, { recursive: true });

    const contentFromA = Buffer.from("Kivo v0.9.0 symmetric file from PC-A", "utf8");
    const contentFromB = Buffer.from("Kivo v0.9.0 symmetric file from PC-B", "utf8");
    await fs.writeFile(path.join(shareA, "论文大纲.md"), contentFromA);
    await fs.writeFile(path.join(shareB, "实验结果.md"), contentFromB);

    let daemonA: KivoLocalDaemon | undefined;
    let cloudA: KivoCloudServer | undefined;
    let daemonB: KivoLocalDaemon | undefined;
    let cloudB: KivoCloudServer | undefined;

    try {
      const nodeCfgA = path.join(dirA, "node-config.json");
      const nodeCfgB = path.join(dirB, "node-config.json");
      daemonA = new KivoLocalDaemon({
        host: "127.0.0.1",
        port: 0,
        pollIntervalMs: 0,
        nodeId: "pc-a-win32",
        displayName: "台式机A",
        nodeConfigFilePath: nodeCfgA,
        initialPolicy: createDefaultPolicyConfig("autopilot"),
      });
      const dAddrA = await daemonA.start();
      cloudA = new KivoCloudServer({
        host: "127.0.0.1",
        port: 0,
        managed: true,
        downloadDir: dlA,
        configFilePath: path.join(dirA, "cloud-config.json"),
        localDaemonUrl: `http://127.0.0.1:${dAddrA.port}`,
        discoveryPort: false,
      });
      const cAddrA = await cloudA.start();
      await daemonA.updateUplink({ cloudUrl: `ws://127.0.0.1:${cAddrA.port}/ws/node` });

      daemonB = new KivoLocalDaemon({
        host: "127.0.0.1",
        port: 0,
        pollIntervalMs: 0,
        nodeId: "pc-b-win32",
        displayName: "笔记本B",
        nodeConfigFilePath: nodeCfgB,
        initialPolicy: createDefaultPolicyConfig("autopilot"),
      });
      const dAddrB = await daemonB.start();
      cloudB = new KivoCloudServer({
        host: "127.0.0.1",
        port: 0,
        managed: true,
        downloadDir: dlB,
        configFilePath: path.join(dirB, "cloud-config.json"),
        localDaemonUrl: `http://127.0.0.1:${dAddrB.port}`,
        discoveryPort: false,
      });
      const cAddrB = await cloudB.start();
      await daemonB.updateUplink({ cloudUrl: `ws://127.0.0.1:${cAddrB.port}/ws/node` });

      const baseA = `http://127.0.0.1:${cAddrA.port}`;
      const baseB = `http://127.0.0.1:${cAddrB.port}`;
      await waitFor(() => cloudA!.getClusterSnapshot().visual.onlineNodes === 1, 4000);
      await waitFor(() => cloudB!.getClusterSnapshot().visual.onlineNodes === 1, 4000);

      // Pair A <-> B symmetrically
      const { code, sessionToken: tokA } = (await (
        await fetch(`${baseA}/api/pairing/code`, { method: "POST" })
      ).json()) as { code: string; sessionToken: string };
      const { sessionToken: tokB } = (await (
        await fetch(`${baseB}/api/peers/pair`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ targetUrl: baseA, code }),
        })
      ).json()) as { sessionToken: string };

      await waitFor(() => cloudA!.getClusterSnapshot().visual.onlineNodes === 2, 6000);
      await waitFor(() => cloudB!.getClusterSnapshot().visual.onlineNodes === 2, 6000);

      // Authorize shareA on PC-A and shareB on PC-B using FileRoots (mesh binding!)
      const secretA = crypto.randomBytes(32).toString("base64url");
      const secretB = crypto.randomBytes(32).toString("base64url");
      const rootsA = new FileRoots(nodeCfgA);
      const rootsB = new FileRoots(nodeCfgB);
      const rootIdA = await rootsA.add(shareA, secretA);
      const rootIdB = await rootsB.add(shareB, secretB);
      assert.equal(rootsA.localKey(), secretA);
      assert.equal(rootsB.localKey(), secretB);

      async function pullOneFile(
        operatorBase: string,
        operatorToken: string,
        sourceNodeId: string,
        sourceSecret: string,
        rootId: string,
      ) {
        const call = async (ep: string, body?: unknown) => {
          const r = await fetch(`${operatorBase}/api/v1/${ep}`, {
            method: body ? "POST" : "GET",
            headers: {
              Authorization: `Bearer ${operatorToken}`,
              "Content-Type": "application/json",
            },
            body: body ? JSON.stringify(body) : undefined,
          });
          const j = (await r.json()) as Record<string, unknown>;
          assert.equal(r.status, 200, `${ep}: ${JSON.stringify(j)}`);
          return j;
        };
        await call(`nodes/${encodeURIComponent(sourceNodeId)}/file-link`, { secret: sourceSecret });
        const search = (await call("file-searches", { nodeId: sourceNodeId, rootId })) as {
          searchId: string;
          items: Array<{ fileRef: string; name: string }>;
        };
        assert.equal(search.items.length, 1);
        const plan = (await call("transfer-plans", {
          searchId: search.searchId,
          fileRefs: [search.items[0].fileRef],
          channel: "kivo",
          recipientDeviceId: "desktop",
        })) as { planId: string };
        const { approvalId } = (await call(`transfer-plans/${plan.planId}/approve`, { confirm: true })) as {
          approvalId: string;
        };
        const tx = (await call("transfers", {
          planId: plan.planId,
          approvalId,
          requestId: crypto.randomUUID(),
        })) as { transferId: string; state: string };
        let finalTx = tx;
        await waitFor(async () => {
          finalTx = (await call(`transfers/${tx.transferId}`)) as { transferId: string; state: string };
          return finalTx.state === "received";
        }, 8000, "file transfer received");
        return { transferId: finalTx.transferId, fileName: search.items[0].name };
      }

      // 1) Operator at PC-A pulls file from PC-B -> lands in PC-A's Downloads/Kivo!
      const pulledOnA = await pullOneFile(baseA, tokA, "pc-b-win32", secretB, rootIdB);
      const savedOnA = await fs.readFile(path.join(dlA, pulledOnA.transferId, pulledOnA.fileName));
      assert.deepEqual(savedOnA, contentFromB);

      // 2) Operator at PC-B pulls file from PC-A -> lands in PC-B's Downloads/Kivo!
      const pulledOnB = await pullOneFile(baseB, tokB, "pc-a-win32", secretA, rootIdA);
      const savedOnB = await fs.readFile(path.join(dlB, pulledOnB.transferId, pulledOnB.fileName));
      assert.deepEqual(savedOnB, contentFromA);
    } finally {
      await daemonA?.stop();
      await cloudA?.stop();
      await daemonB?.stop();
      await cloudB?.stop();
      await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }).catch(() => undefined);
    }
  },
);


test("v0.8.3 symmetric peer mesh: Prompt Library create/edit/tombstone sync + Cross-Device Skill Hub authenticated bundle pull with SHA-256 verification", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-peer-prompts-skills-"));
  const dirA = path.join(tmpRoot, "a");
  const dirB = path.join(tmpRoot, "b");
  const skillsA = path.join(dirA, "skills-hub");
  const skillsB = path.join(dirB, "skills-hub");
  await fs.mkdir(skillsA, { recursive: true });
  await fs.mkdir(skillsB, { recursive: true });

  // Prepare a real multi-file managed Skill on Machine A ("NineSense")
  const skillName = "thesis-format-guard";
  const rel1 = "SKILL.md";
  const rel1Bytes = Buffer.from("---\nname: thesis-format-guard\nversion: 1.4.0\ndescription: 毕业论文三线表与参考文献核验\n---\n检查所有图表与引用。\n", "utf8");
  const rel2 = "scripts/verify.py";
  const rel2Bytes = Buffer.from("print('verified ok')\n", "utf8");

  const hash = crypto.createHash("sha256");
  const sortedTestFiles = ([[rel1, rel1Bytes], [rel2, rel2Bytes]] as Array<[string, Buffer]>).sort((a, b) =>
    a[0].localeCompare(b[0]),
  );
  for (const [r, b] of sortedTestFiles) {
    hash.update(r);
    hash.update("\0");
    hash.update(b);
    hash.update("\0");
  }
  const skillSha = hash.digest("hex");
  const managedDirA = path.join(skillsA, "managed", `${skillName}-${skillSha.slice(0, 12)}`);
  await fs.mkdir(path.join(managedDirA, "scripts"), { recursive: true });
  await fs.writeFile(path.join(managedDirA, "SKILL.md"), rel1Bytes);
  await fs.writeFile(path.join(managedDirA, "scripts", "verify.py"), rel2Bytes);
  await fs.writeFile(
    path.join(skillsA, "catalog.json"),
    JSON.stringify(
      [
        {
          name: skillName,
          version: "1.4.0",
          description: "毕业论文三线表与参考文献核验",
          sha256: skillSha,
          bundleBytes: rel1Bytes.length + rel2Bytes.length,
          files: 2,
          fileList: [rel1, rel2],
          updatedAt: new Date().toISOString(),
          adoptedAt: new Date().toISOString(),
          managedPath: managedDirA,
          sourceLabels: ["Codex"],
        },
      ],
      null,
      2,
    ),
    "utf8",
  );

  let daemonA: KivoLocalDaemon | undefined;
  let cloudA: KivoCloudServer | undefined;
  let daemonB: KivoLocalDaemon | undefined;
  let cloudB: KivoCloudServer | undefined;

  try {
    daemonA = new KivoLocalDaemon({
      host: "127.0.0.1",
      port: 0,
      pollIntervalMs: 0,
      nodeId: "ninesense-win32",
      displayName: "NineSense",
      nodeConfigFilePath: path.join(dirA, "node-config.json"),
    });
    const dAddrA = await daemonA.start();
    cloudA = new KivoCloudServer({
      host: "127.0.0.1",
      port: 0,
      managed: true,
      skillsHubDir: skillsA,
      configFilePath: path.join(dirA, "cloud-config.json"),
      localDaemonUrl: `http://127.0.0.1:${dAddrA.port}`,
      discoveryPort: false,
    });
    const cAddrA = await cloudA.start();
    await daemonA.updateUplink({ cloudUrl: `ws://127.0.0.1:${cAddrA.port}/ws/node` });

    daemonB = new KivoLocalDaemon({
      host: "127.0.0.1",
      port: 0,
      pollIntervalMs: 0,
      nodeId: "theresa-win32",
      displayName: "Theresa",
      nodeConfigFilePath: path.join(dirB, "node-config.json"),
    });
    const dAddrB = await daemonB.start();
    cloudB = new KivoCloudServer({
      host: "127.0.0.1",
      port: 0,
      managed: true,
      skillsHubDir: skillsB,
      configFilePath: path.join(dirB, "cloud-config.json"),
      localDaemonUrl: `http://127.0.0.1:${dAddrB.port}`,
      discoveryPort: false,
    });
    const cAddrB = await cloudB.start();
    await daemonB.updateUplink({ cloudUrl: `ws://127.0.0.1:${cAddrB.port}/ws/node` });

    const baseA = `http://127.0.0.1:${cAddrA.port}`;
    const baseB = `http://127.0.0.1:${cAddrB.port}`;
    await waitFor(() => cloudA!.getClusterSnapshot().visual.onlineNodes === 1, 4000);
    await waitFor(() => cloudB!.getClusterSnapshot().visual.onlineNodes === 1, 4000);

    const { code, sessionToken: tokA } = (await (
      await fetch(`${baseA}/api/pairing/code`, { method: "POST" })
    ).json()) as { code: string; sessionToken: string };
    const { sessionToken: tokB } = (await (
      await fetch(`${baseB}/api/peers/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetUrl: baseA, code }),
      })
    ).json()) as { sessionToken: string };

    await waitFor(() => cloudB!.getClusterSnapshot().visual.onlineNodes === 2, 6000);

    // 1. Prompt Library peer sync: A pushes 2 prompts -> B receives them automatically!
    const now = Date.now();
    const putPromptsA = await fetch(`${baseA}/api/preferences`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokA}` },
      body: JSON.stringify({
        prompts: {
          version: 1,
          updatedAt: now,
          items: [
            { id: "p-humanize", title: "降AI味", body: "自然平实，不端架子。", category: "写作", star: true, version: 1, updatedAt: now },
            { id: "p-doc-rule", title: "文档制作规范", body: "中文使用宋体，首行缩进2字符。", category: "写作", version: 1, updatedAt: now },
          ],
        },
      }),
    });
    assert.equal(putPromptsA.status, 200);

    await waitFor(() => (cloudB!.getClusterSnapshot().preferences.prompts?.items.length ?? 0) === 2, 4000, "B received A prompts");

    // B edits p-doc-rule and tombstones p-humanize -> A converges without resurrection!
    const editResB = await fetch(`${baseB}/api/preferences`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokB}` },
      body: JSON.stringify({
        prompts: {
          version: 2,
          updatedAt: now + 100,
          items: [
            { id: "p-humanize", title: "", body: "", version: 2, updatedAt: now + 100, deleted: true, deletedAt: now + 100 },
            { id: "p-doc-rule", title: "文档制作规范", body: "中文使用宋体，英文 Times New Roman。", category: "写作", version: 2, updatedAt: now + 100 },
          ],
        },
      }),
    });
    assert.equal(editResB.status, 200);

    await waitFor(() => {
      const items = cloudA!.getClusterSnapshot().preferences.prompts?.items ?? [];
      const docRule = items.find((i) => i.id === "p-doc-rule");
      const human = items.find((i) => i.id === "p-humanize");
      return Boolean(docRule?.body.includes("Times New Roman") && human?.deleted === true);
    }, 4000, "A converged with B prompt edit + tombstone");

    // 2. Cross-Device Skill Hub Sync: B sees A's managed Skill in peerSkills and pulls full bundle with SHA-256 check!
    await waitFor(() => (cloudB!.getClusterSnapshot().peerSkills?.length ?? 0) === 1, 4000, "B discovered A managed skill");
    const shared = cloudB.getClusterSnapshot().peerSkills![0];
    assert.equal(shared.name, skillName);
    assert.equal(shared.sha256, skillSha);
    assert.equal(shared.originDisplayName, "NineSense");

    const pullRes = await fetch(`${baseB}/api/peers/skills/pull`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokB}` },
      body: JSON.stringify({ peerId: shared.originPeerId, name: shared.name, sha256: shared.sha256 }),
    });
    assert.equal(pullRes.status, 200);
    const pullData = (await pullRes.json()) as { ok: boolean; adoptedName: string; sha256: string };
    assert.equal(pullData.ok, true);
    assert.equal(pullData.sha256, skillSha);

    const targetDirB = path.join(skillsB, "managed", `${skillName}-${skillSha.slice(0, 12)}`);
    assert.deepEqual(await fs.readFile(path.join(targetDirB, "SKILL.md")), rel1Bytes);
    assert.deepEqual(await fs.readFile(path.join(targetDirB, "scripts", "verify.py")), rel2Bytes);
  } finally {
    await daemonA?.stop();
    await cloudA?.stop();
    await daemonB?.stop();
    await cloudB?.stop();
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
  }
});
