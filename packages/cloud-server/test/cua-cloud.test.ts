import test from "node:test";
import assert from "node:assert/strict";
import WebSocket, { WebSocketServer } from "ws";
import {
  createDefaultPolicyConfig,
  type CuaActionStep,
  type CuaRunSnapshot,
  type CuaTreeSnapshot,
  type CuaWindowInfo,
  type CuaWindowListResult,
  type VoiceServerMessage,
} from "@kivo/protocol";
import { KivoLocalDaemon, type CuaActionExecResult, type CuaBridgeExecutor } from "@kivo/daemon";
import { KivoCloudServer } from "../src/index.js";

function createCloudMockExecutor(): CuaBridgeExecutor & { executed: CuaActionStep[] } {
  const executed: CuaActionStep[] = [];
  const windows: CuaWindowInfo[] = [
    {
      hwnd: "0x1a02f4",
      pid: 8120,
      processName: "WeChat.exe",
      title: "微信",
      bounds: { x: 180, y: 120, width: 1020, height: 700 },
      isMinimized: false,
      isForeground: true,
    },
    {
      hwnd: "0x2b04c8",
      pid: 9310,
      processName: "msedge.exe",
      title: "创作者中心 - 发布作品",
      bounds: { x: 240, y: 140, width: 1200, height: 820 },
      isMinimized: false,
      isForeground: false,
    },
  ];

  return {
    executed,
    async listWindows(): Promise<CuaWindowListResult> {
      return {
        desktopLocked: false,
        capturedAt: new Date().toISOString(),
        windows,
      };
    },
    async inspectTree(hwnd: string, pid: number): Promise<CuaTreeSnapshot> {
      const win = windows.find((w) => w.hwnd === hwnd && w.pid === pid);
      return {
        hwnd,
        pid,
        processName: win?.processName ?? "unknown.exe",
        title: win?.title ?? "",
        desktopLocked: false,
        capturedAt: new Date().toISOString(),
        snapshotId: 'test-snapshot',
        totalNodes: 3,
        redactedPasswords: 1,
        controls: [
          {
            refId: "c-1",
            controlType: "ListItem",
            name: "文件传输助手",
            bounds: { x: 210, y: 200, width: 220, height: 56 },
            enabled: true,
            focused: false,
            patterns: ["invoke"],
            depth: 2,
          },
          {
            refId: "c-2",
            controlType: "Edit",
            name: "文件传输助手",
            bounds: { x: 460, y: 610, width: 640, height: 110 },
            enabled: true,
            focused: true,
            patterns: ["value"],
            depth: 2,
          },
          {
            refId: "c-3",
            controlType: "Button",
            name: "发送(S)",
            bounds: { x: 1020, y: 740, width: 82, height: 32 },
            enabled: true,
            focused: false,
            patterns: ["invoke"],
            depth: 2,
          },
        ],
      };
    },
    async performAction(_hwnd: string, _pid: number, step: CuaActionStep): Promise<CuaActionExecResult> {
      executed.push(step);
      return { ok: true, changed: true, windowIdentityValid: true, summary: `cloud-mock:${step.label}` };
    },
    abortActive() {
      /* noop */
    },
  };
}

async function waitFor(fn: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error("Timed out waiting for condition");
}

async function startWss(): Promise<{ wss: WebSocketServer; port: number }> {
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((resolve, reject) => {
    wss.once("listening", () => resolve());
    wss.once("error", reject);
  });
  return { wss, port: (wss.address() as { port: number }).port };
}

async function stopWss(wss: WebSocketServer): Promise<void> {
  for (const client of wss.clients) client.terminate();
  await new Promise<void>((resolve) => wss.close(() => resolve()));
}

test("v0.8.0 Cloud cross-machine CUA control plane: inspect, commit gate, approve, emergency stop, policy deny, and disconnect halt", async () => {
  const cloud = new KivoCloudServer({
    port: 0,
    consoleToken: "cua-console-secret",
    authToken: "cua-node-secret",
    initialPolicy: createDefaultPolicyConfig("copilot"),
  });
  const addr = await cloud.start();
  const baseUrl = `http://${addr.host}:${addr.port}`;
  const headers = {
    "Content-Type": "application/json",
    Authorization: "Bearer cua-console-secret",
  };

  const exec = createCloudMockExecutor();
  const daemon = new KivoLocalDaemon({
    port: 0,
    pollIntervalMs: 0,
    nodeId: "win-theresa-win32",
    displayName: "Theresa",
    initialPolicy: createDefaultPolicyConfig("copilot"),
    cloudUrl: `ws://${addr.host}:${addr.port}/ws/node`,
    cloudToken: "cua-node-secret",
    cuaExecutor: exec,
  });
  await daemon.start();

  try {
    await waitFor(() => cloud.getClusterSnapshot().nodes.some((n) => n.nodeId === "win-theresa-win32" && n.online));

    // 1. Remote window enumeration & UIA tree inspection
    const winRes = await fetch(`${baseUrl}/api/nodes/win-theresa-win32/cua/windows`, { headers });
    assert.equal(winRes.status, 200);
    const winData = (await winRes.json()) as CuaWindowListResult;
    assert.equal(winData.windows.length, 2);

    const treeRes = await fetch(`${baseUrl}/api/nodes/win-theresa-win32/cua/inspect`, {
      method: "POST",
      headers,
      body: JSON.stringify({ hwnd: "0x1a02f4", pid: 8120 }),
    });
    assert.equal(treeRes.status, 200);
    const treeData = (await treeRes.json()) as CuaTreeSnapshot;
    assert.equal(treeData.redactedPasswords, 1);
    assert.equal(treeData.controls.length, 3);

    // 2. Remote start -> pauses at irreversible commit gate & surfaces in unified 审批中心
    const startRes = await fetch(`${baseUrl}/api/nodes/win-theresa-win32/cua/run`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        hwnd: "0x1a02f4",
        pid: 8120,
        templateId: "wechat-file-transfer",
        draftText: "跨机同步的周报结论",
        includeCommitStep: true,
      }),
    });
    assert.equal(startRes.status, 200);
    const startBody = (await startRes.json()) as { ok: boolean; run: CuaRunSnapshot };
    assert.equal(startBody.ok, true);
    assert.equal(startBody.run.state, "waiting_commit_approval");
    assert.equal(exec.executed.some((s) => s.targetName === "发送(S)"), false);

    assert.equal(exec.executed.length, 0);
    assert.equal(startBody.run.pendingCommitStep?.phase, "start");
    const startApproval = await fetch(baseUrl + "/api/approvals/win-theresa-win32/" + startBody.run.approvalId + "/resolve",
      { method: "POST", headers, body: JSON.stringify({ allow:true }) });
    assert.equal(startApproval.status, 200);
    await waitFor(() =>
      cloud
        .getClusterSnapshot()
        .nodes.some((n) => n.cuaActive && n.pendingApprovals.some((a) => a.approvalId === `cua-${startBody.run.runId}` && a.status === "pending")),
    );

    assert.equal(exec.executed.length, 5);
    assert.equal(exec.executed.some(s => s.targetName === "发送(S)"), false);
    // 3. Approve directly via unified 审批中心 (/api/approvals/:nodeId/:id/resolve) -> executes 发送(S) once & completes
    const approveRes = await fetch(
      `${baseUrl}/api/approvals/win-theresa-win32/cua-${startBody.run.runId}/resolve`,
      { method: "POST", headers, body: JSON.stringify({ allow: true }) },
    );
    assert.equal(approveRes.status, 200);
    await waitFor(() => daemon.cua.getRun(startBody.run.runId)?.state === "completed");
    assert.equal(exec.executed.filter((s) => s.targetName === "发送(S)").length, 1);
    await waitFor(() => cloud.getClusterSnapshot().nodes.every((n) => !n.cuaActive));

    // 4. Remote global emergency stop halts waiting creator-publish run
    const pubRes = await fetch(`${baseUrl}/api/nodes/win-theresa-win32/cua/run`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        hwnd: "0x2b04c8",
        pid: 9310,
        templateId: "creator-publish-gate",
        draftTitle: "跨机发布测试",
        draftText: "正文",
        includeCommitStep: true,
      }),
    });
    const pubBody = (await pubRes.json()) as { ok: boolean; run: CuaRunSnapshot };
    assert.equal(pubBody.run.state, "waiting_commit_approval");

    const stopRes = await fetch(`${baseUrl}/api/cua/emergency-stop`, {
      method: "POST",
      headers,
      body: JSON.stringify({ reason: "主控急停测试" }),
    });
    assert.equal(stopRes.status, 200);
    const stopBody = (await stopRes.json()) as { ok: boolean; totalStopped: number };
    assert.equal(stopBody.totalStopped, 1);
    assert.equal(daemon.cua.getRun(pubBody.run.runId)?.state, "stopped");
    assert.equal(daemon.cua.getRun(pubBody.run.runId)?.grant.revoked, true);

    // 5. Policy observer tier denies CUA run with HTTP 403
    await fetch(`${baseUrl}/api/policy`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ tier: "observer" }),
    });
    const deniedRes = await fetch(`${baseUrl}/api/nodes/win-theresa-win32/cua/run`, {
      method: "POST",
      headers,
      body: JSON.stringify({ hwnd: "0x1a02f4", pid: 8120, templateId: "desktop-draft-fill" }),
    });
    assert.equal(deniedRes.status, 403);

    // Restore copilot tier and verify disconnect immediately halts active CUA run
    await fetch(`${baseUrl}/api/policy`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ tier: "copilot" }),
    });
    const holdRes = await fetch(`${baseUrl}/api/nodes/win-theresa-win32/cua/run`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        hwnd: "0x1a02f4",
        pid: 8120,
        templateId: "wechat-file-transfer",
        draftText: "断连停机测试",
        includeCommitStep: true,
      }),
    });
    const holdBody = (await holdRes.json()) as { run: CuaRunSnapshot };
    assert.equal(holdBody.run.state, "waiting_commit_approval");

    // Shut down cloud -> daemon cloud socket closes -> must stop CUA immediately and never auto-resume
    await cloud.stop();
    await waitFor(() => daemon.cua.getRun(holdBody.run.runId)?.state === "stopped");
    assert.equal(daemon.cua.getRun(holdBody.run.runId)?.grant.revoked, true);
    assert.equal(exec.executed.filter((s) => s.targetName === "发送(S)").length, 1);
  } finally {
    await daemon.stop();
    await cloud.stop().catch(() => undefined);
  }
});

test("v0.8.0 Voice Studio native CUA tools: start_cua_workflow pauses at commit gate and emergency_stop_cua halts it", async () => {
  const { wss: rtWss, port: rtPort } = await startWss();
  let turnCount = 0;

  rtWss.on("connection", (ws) => {
    ws.send(JSON.stringify({ type: "session.created", session: { id: "sess-cua" } }));
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
      if (msg.type === "session.update") {
        ws.send(JSON.stringify({ type: "session.updated" }));
      } else if (msg.type === "conversation.item.create") {
        const item = msg.item as Record<string, unknown>;
        if (item.type === "message") {
          turnCount += 1;
          if (turnCount === 1) {
            ws.send(
              JSON.stringify({
                type: "response.function_call_arguments.done",
                call_id: "cua-call-1",
                name: "start_cua_workflow",
                arguments: JSON.stringify({
                  nodeId: "Theresa",
                  windowTitleHint: "微信",
                  templateId: "wechat-file-transfer",
                  draftText: "语音触发的草稿内容",
                }),
              }),
            );
          } else {
            ws.send(
              JSON.stringify({
                type: "response.function_call_arguments.done",
                call_id: "cua-call-2",
                name: "emergency_stop_cua",
                arguments: JSON.stringify({ reason: "用户口头急停" }),
              }),
            );
          }
        } else if (item.type === "function_call_output") {
          const text = turnCount === 1 ? "已填入微信文件传输助手并在发送前暂停，等你确认。" : "已全局急停并撤销窗口授权。";
          ws.send(JSON.stringify({ type: "response.audio_transcript.delta", delta: text }));
          ws.send(JSON.stringify({ type: "response.audio.delta", delta: Buffer.from([1, 0, 2, 0]).toString("base64") }));
          ws.send(JSON.stringify({ type: "response.done" }));
        }
      }
    });
  });

  const cloud = new KivoCloudServer({
    port: 0,
    consoleToken: "voice-cua-console",
    authToken: "voice-cua-node",
    initialPolicy: createDefaultPolicyConfig("copilot"),
    voiceConfig: {
      mode: "auto",
      autoFallback: true,
      eotProfile: "balanced",
      realtime: {
        provider: "qwen-omni-realtime",
        endpoint: `ws://127.0.0.1:${rtPort}/realtime`,
        apiKey: "sk-test-cua-voice-only",
        model: "qwen3.8-omni-flash-realtime",
        voice: "Tina",
      },
    },
  });
  const addr = await cloud.start();
  const exec = createCloudMockExecutor();
  const daemon = new KivoLocalDaemon({
    port: 0,
    pollIntervalMs: 0,
    nodeId: "win-theresa-win32",
    displayName: "Theresa",
    initialPolicy: createDefaultPolicyConfig("copilot"),
    cloudUrl: `ws://${addr.host}:${addr.port}/ws/node`,
    cloudToken: "voice-cua-node",
    cuaExecutor: exec,
  });
  await daemon.start();

  try {
    await waitFor(() => cloud.getClusterSnapshot().nodes.some((n) => n.nodeId === "win-theresa-win32" && n.online));

    const ws = new WebSocket(`ws://${addr.host}:${addr.port}/ws/voice?token=voice-cua-console`);
    const received: VoiceServerMessage[] = [];
    ws.on("message", (raw) => {
      received.push(JSON.parse(raw.toString("utf8")) as VoiceServerMessage);
    });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });

    ws.send(JSON.stringify({ type: "start", preferredMode: "auto", eotProfile: "balanced" }));
    await waitFor(() => received.some((m) => m.type === "session_ready" && m.activeEngine === "realtime"));

    // Turn 1: Voice triggers WeChat CUA workflow -> must pause before 发送(S)
    ws.send(JSON.stringify({ type: "text_turn", text: "帮我把周报草稿填进微信文件传输助手" }));
    await waitFor(() =>
      received.some((m) => m.type === "action" && m.action.type === "cua" && m.action.status === "requires_approval"),
    );
    assert.equal(daemon.cua.listRuns()[0]?.state, "waiting_commit_approval");
    assert.equal(exec.executed.some((s) => s.targetName === "发送(S)"), false);

    // Turn 2: Voice triggers emergency stop -> must halt the waiting run
    ws.send(JSON.stringify({ type: "text_turn", text: "立刻急停所有桌面操控" }));
    await waitFor(() =>
      received.some((m) => m.type === "action" && m.action.type === "cua_stop" && m.action.status === "stopped"),
    );
    assert.equal(daemon.cua.listRuns()[0]?.state, "stopped");
    assert.equal(daemon.cua.listRuns()[0]?.grant.revoked, true);
    assert.equal(exec.executed.some((s) => s.targetName === "发送(S)"), false);

    ws.close();
  } finally {
    await daemon.stop();
    await cloud.stop();
    await stopWss(rtWss);
  }
});

test("R115 autonomous approvals resume only after the approved action is acknowledged", async () => {
  const exec = createCloudMockExecutor();
  let observations = 0;
  const cloud = new KivoCloudServer({
    port:0, authToken:"fixture", consoleToken:"console", initialPolicy:createDefaultPolicyConfig("copilot"),
    cuaPlannerDecide: async ({stepIndex}) => {
      observations++;
      assert.equal(exec.executed.length, stepIndex);
      return stepIndex===2 ? {done:true,summary:"review"} :
        {step:{kind:"invoke",label:"confirm",targetRefId:"c-3",irreversible:true}};
    },
  });
  const addr = await cloud.start();
  const daemon = new KivoLocalDaemon({port:0,pollIntervalMs:0,nodeId:"fixture",displayName:"test",
    initialPolicy:createDefaultPolicyConfig("copilot"),cloudUrl:"ws://"+addr.host+":"+addr.port+"/ws/node",
    cloudToken:"fixture", cuaExecutor:exec});
  await daemon.start();
  try {
    await waitFor(()=>cloud.getClusterSnapshot().nodes.some(n=>n.online));
    const r=await cloud.runAutonomousNodeCua("fixture","0x1a02f4",8120,"synthetic",5,true);
    assert.equal(observations,0);
    assert.equal(r.pendingCommitStep?.phase,"start");
    const seen = new Set<string>();
    for(let i=0;i<3;i++) {
      await waitFor(()=>daemon.getNodeSnapshot().pendingApprovals.some(a=>a.status==="pending"));
      const a=daemon.getNodeSnapshot().pendingApprovals.find(a=>a.status==="pending")!;
      assert.ok(!seen.has(a.approvalId));
      seen.add(a.approvalId);
      assert.equal(observations,i);
      assert.equal(exec.executed.length, Math.max(0,i-1));
      await daemon.resolveApproval(a.approvalId,true);
    }
    await waitFor(()=>daemon.cua.getRun(r.runId)?.state==="completed");
    assert.equal(exec.executed.length,2);
    assert.equal(observations,3);
    assert.equal(daemon.cua.hasActiveRun(),false);
  } finally {await daemon.stop();await cloud.stop()}
});

test("v0.8.0 autonomous planner batches consecutive reversible actions into 1 capture + 1 cua_batch and isolates trailing commit", async () => {
  const base = createCloudMockExecutor();
  let captures = 0;
  let batchRpcCount = 0;
  const exec: CuaBridgeExecutor & { executed: CuaActionStep[] } = {
    ...base,
    async captureWindow(hwnd, pid) {
      captures++;
      return {
        ...(await base.inspectTree(hwnd, pid)),
        snapshotId: `snap-b-${captures}`,
        imageBase64: "AA==",
        imageMime: "image/jpeg",
        capturedViaPrintWindow: true,
      };
    },
    async performBatch(_hwnd, _pid, steps) {
      batchRpcCount++;
      base.executed.push(...steps);
      return {
        ok: true,
        completedCount: steps.length,
        results: steps.map((s) => ({
          ok: true,
          changed: true,
          verified: true,
          windowIdentityValid: true,
          summary: `batch-ok:${s.label}`,
        })),
      };
    },
  };

  let decideCalls = 0;
  const cloud = new KivoCloudServer({
    port: 0,
    authToken: "batch-node",
    consoleToken: "batch-console",
    initialPolicy: createDefaultPolicyConfig("copilot"),
    cuaPlannerDecide: async () => {
      decideCalls++;
      if (decideCalls === 1) {
        // Planner proposes 2 reversible edits + 1 trailing irreversible commit on the first frame.
        // Loop must execute the 2 reversible edits in ONE cua_batch, then re-observe before gating commit!
        return {
          thought: "先填两步可逆操作再发送",
          steps: [
            { kind: "invoke", label: "选择文件传输助手", targetRefId: "c-1" },
            { kind: "set_value", label: "预填消息草稿", targetRefId: "c-2", value: "批处理低延迟实测" },
            { kind: "invoke", label: "点击发送", targetRefId: "c-3", irreversible: true },
          ],
        };
      }
      if (decideCalls === 2) {
        // Fresh post-edit frame: now emit the standalone commit step
        return {
          thought: "草稿已核验，准备发送",
          steps: [{ kind: "invoke", label: "点击发送", targetRefId: "c-3", irreversible: true }],
        };
      }
      return { done: true, summary: "已通过批处理与人工闸口完成" };
    },
  });
  const addr = await cloud.start();
  const daemon = new KivoLocalDaemon({
    port: 0,
    pollIntervalMs: 0,
    nodeId: "win-batch-node",
    displayName: "BatchPC",
    initialPolicy: createDefaultPolicyConfig("copilot"),
    cloudUrl: `ws://${addr.host}:${addr.port}/ws/node`,
    cloudToken: "batch-node",
    cuaExecutor: exec,
  });
  await daemon.start();
  try {
    await waitFor(() => cloud.getClusterSnapshot().nodes.some((n) => n.online));
    const r = await cloud.runAutonomousNodeCua("win-batch-node", "0x1a02f4", 8120, "批处理发送草稿", 6, true);
    assert.equal(r.pendingCommitStep?.phase, "start");

    // 1. Approve start -> round 1 runs 2 reversible steps in 1 cua_batch, round 2 pauses at 发送(S) commit gate!
    const startApr = daemon.getNodeSnapshot().pendingApprovals.find((a) => a.status === "pending")!;
    await daemon.resolveApproval(startApr.approvalId, true);

    await waitFor(() => daemon.cua.getRun(r.runId)?.state === "waiting_commit_approval");
    assert.equal(batchRpcCount, 1);
    assert.equal(captures, 2); // 1 for the 2-step batch + 1 fresh post-edit verification frame before commit!
    assert.equal(exec.executed.length, 2);
    assert.equal(exec.executed.some((s) => s.targetName === "发送(S)"), false);

    // 2. Approve commit -> executes 发送(S) once, takes final confirmation frame, and completes
    const commitApr = daemon.getNodeSnapshot().pendingApprovals.find((a) => a.status === "pending")!;
    await daemon.resolveApproval(commitApr.approvalId, true);
    await waitFor(() => daemon.cua.getRun(r.runId)?.state === "completed");
    assert.equal(exec.executed.length, 3);
    assert.equal(exec.executed[2].targetName, "发送(S)");
  } finally {
    await daemon.stop();
    await cloud.stop();
  }
});
