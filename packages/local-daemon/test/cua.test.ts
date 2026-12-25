import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createDefaultPolicyConfig,
  type CuaActionStep,
  type CuaTreeSnapshot,
  type CuaWindowInfo,
  type CuaWindowListResult,
} from "@kivo/protocol";
import {
  KivoLocalDaemon,
  LocalCuaController,
  NativeWindowsCuaExecutor,
  type CuaActionExecResult,
  type CuaBridgeExecutor,
} from "../src/index.js";

function createMockExecutor(opts?: {
  desktopLocked?: boolean;
  windows?: CuaWindowInfo[];
  onPerform?: (hwnd: string, pid: number, step: CuaActionStep) => Promise<CuaActionExecResult> | CuaActionExecResult;
}): CuaBridgeExecutor & { executed: CuaActionStep[]; abortedCount: number } {
  const executed: CuaActionStep[] = [];
  let abortedCount = 0;
  const defaultWindows: CuaWindowInfo[] = opts?.windows ?? [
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
      title: "创作者中心 - 发布作品 - Edge",
      bounds: { x: 240, y: 140, width: 1200, height: 820 },
      isMinimized: false,
      isForeground: false,
    },
  ];

  return {
    executed,
    get abortedCount() {
      return abortedCount;
    },
    set abortedCount(v: number) {
      abortedCount = v;
    },
    async listWindows(): Promise<CuaWindowListResult> {
      return {
        desktopLocked: Boolean(opts?.desktopLocked),
        capturedAt: new Date().toISOString(),
        windows: opts?.desktopLocked ? [] : defaultWindows,
      };
    },
    async inspectTree(hwnd: string, pid: number): Promise<CuaTreeSnapshot> {
      const win = defaultWindows.find((w) => w.hwnd === hwnd && w.pid === pid);
      return {
        hwnd,
        pid,
        processName: win?.processName ?? "unknown.exe",
        title: win?.title ?? "",
        desktopLocked: Boolean(opts?.desktopLocked),
        capturedAt: new Date().toISOString(),
        totalNodes: 4,
        redactedPasswords: 1,
        controls: [
          {
            refId: "c-1",
            controlType: "ListItem",
            name: "文件传输助手",
            automationId: "session_filehelper",
            bounds: { x: 210, y: 200, width: 220, height: 56 },
            enabled: true,
            focused: false,
            patterns: ["invoke", "selection"],
            depth: 2,
          },
          {
            refId: "c-2",
            controlType: "Edit",
            name: "文件传输助手",
            automationId: "chat_input",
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
            automationId: "send_btn",
            bounds: { x: 1020, y: 740, width: 82, height: 32 },
            enabled: true,
            focused: false,
            patterns: ["invoke"],
            depth: 2,
          },
        ],
      };
    },
    async performAction(hwnd: string, pid: number, step: CuaActionStep): Promise<CuaActionExecResult> {
      executed.push(step);
      if (opts?.onPerform) return await opts.onPerform(hwnd, pid, step);
      return {
        ok: true,
        changed: true,
        windowIdentityValid: true,
        summary: `mock:${step.kind}:${step.targetName ?? step.label}`,
      };
    },
    abortActive() {
      abortedCount += 1;
    },
  };
}

test("v0.8.0 NativeWindowsCuaExecutor rejects invalid hwnd without reading the desktop", { skip: process.platform !== "win32" }, async () => {
  const native = new NativeWindowsCuaExecutor();
  // Non-existent HWND must fail identity check cleanly without touching any real window
  const bad = await native.performAction("0x1", 9999999, {
    stepId: "bad-focus",
    kind: "focus",
    label: "Invalid window check",
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.windowIdentityValid, false);
  assert.equal(bad.code, "WINDOW_CHANGED");
  native.dispose();
});

test("v0.8.0 LocalCuaController pauses before irreversible commit and completes only after explicit approval", async () => {
  const exec = createMockExecutor();
  const controller = new LocalCuaController({ nodeId: "win-theresa-win32", executor: exec });

  const run = await controller.startRun({
    hwnd: "0x1a02f4",
    pid: 8120,
    templateId: "wechat-file-transfer",
    draftText: "Kivo v0.8.0 周报已归档",
    includeCommitStep: true,
  });

  // Must execute all 5 reversible steps and HARD PAUSE before 发送(S)
  assert.equal(run.state, "waiting_commit_approval");
  assert.equal(run.grant.hwnd, "0x1a02f4");
  assert.equal(run.grant.revoked, false);
  assert.equal(run.pendingCommitStep?.targetName, "发送(S)");
  assert.equal(exec.executed.length, 5);
  assert.equal(exec.executed.some((s) => s.targetName === "发送(S)"), false);
  assert.equal(controller.hasActiveRun(), true);

  // Approve the commit -> executes 发送(S) once and completes
  const completed = await controller.approveCommit(run.runId, true);
  assert.equal(completed.state, "completed");
  assert.equal(completed.pendingCommitStep, undefined);
  assert.equal(exec.executed.length, 6);
  assert.equal(exec.executed[5].targetName, "发送(S)");
  assert.equal(completed.receipts.length, 6);
  assert.ok(completed.receipts.every((r) => r.status === "done"));
  assert.equal(controller.hasActiveRun(), false);
});

test("v0.8.0 Commit rejection and emergencyStopAll guarantee 0 trailing actions and revoke grants", async () => {
  // Part A: Reject irreversible commit
  const execA = createMockExecutor();
  const ctrlA = new LocalCuaController({ nodeId: "win-theresa-win32", executor: execA });
  const pubRun = await ctrlA.startRun({
    hwnd: "0x2b04c8",
    pid: 9310,
    templateId: "creator-publish-gate",
    draftTitle: "Kivo v0.8.0 发布实测",
    draftText: "受控 Windows CUA 演示草稿",
    includeCommitStep: true,
  });
  assert.equal(pubRun.state, "waiting_commit_approval");
  assert.equal(pubRun.pendingCommitStep?.targetName, "发布");
  const executedBeforeReject = execA.executed.length;

  const rejected = await ctrlA.approveCommit(pubRun.runId, false);
  assert.equal(rejected.state, "stopped");
  assert.equal(rejected.grant.revoked, true);
  assert.equal(execA.executed.length, executedBeforeReject);
  await assert.rejects(() => ctrlA.approveCommit(pubRun.runId, true), /NO_PENDING_COMMIT/);

  // Part B: Mid-flight emergencyStopAll stops immediately with 0 trailing actions
  let releaseStep1!: () => void;
  const step1Started = new Promise<void>((resolve) => {
    void resolve;
  });
  let markStep1Started!: () => void;
  const waitStep1 = new Promise<void>((r) => {
    markStep1Started = r;
  });
  void step1Started;

  const execB = createMockExecutor({
    async onPerform(_hwnd, _pid, step) {
      if (step.stepId === "slow-1") {
        markStep1Started();
        await new Promise<void>((r) => {
          releaseStep1 = r;
        });
      }
      return { ok: true, changed: true, windowIdentityValid: true };
    },
  });
  const ctrlB = new LocalCuaController({ nodeId: "win-theresa-win32", executor: execB });
  const runPromise = ctrlB.startRun({
    hwnd: "0x1a02f4",
    pid: 8120,
    workflowTitle: "多步急停验证",
    steps: [
      { stepId: "slow-1", kind: "focus", label: "前置步骤" },
      { stepId: "never-2", kind: "set_value", label: "不应执行的步骤", targetName: "输入框", value: "trailing" },
    ],
  });

  await waitStep1;
  const t0 = Date.now();
  const stoppedCount = ctrlB.emergencyStopAll("测试全局急停");
  const stopLatencyMs = Date.now() - t0;
  assert.equal(stoppedCount, 1);
  assert.ok(stopLatencyMs < 100, `Expected instant stop, got ${stopLatencyMs}ms`);
  assert.equal(execB.abortedCount, 1);

  releaseStep1();
  const finalRun = await runPromise;
  assert.equal(finalRun.state, "stopped");
  assert.equal(finalRun.grant.revoked, true);
  assert.equal(execB.executed.length, 1);
  assert.equal(execB.executed.some((s) => s.stepId === "never-2"), false);
});

test("v0.8.0 Safety failure injections: lock screen, window drift, password block, and daemon HTTP policy gate", async () => {
  // 1. Lock screen refuses start
  const lockedCtrl = new LocalCuaController({
    nodeId: "win-lock",
    executor: createMockExecutor({ desktopLocked: true }),
  });
  await assert.rejects(
    () => lockedCtrl.startRun({ hwnd: "0x1a02f4", pid: 8120, templateId: "desktop-draft-fill" }),
    /DESKTOP_LOCKED/,
  );

  // 2. Window identity drift mid-run halts immediately & revokes grant
  const driftExec = createMockExecutor({
    onPerform(_hwnd, _pid, step) {
      if (step.stepId === "drift-2") {
        return { ok: false, code: "WINDOW_CHANGED", windowIdentityValid: false, error: "窗口切换" };
      }
      return { ok: true, changed: true, windowIdentityValid: true };
    },
  });
  const driftCtrl = new LocalCuaController({ nodeId: "win-drift", executor: driftExec });
  const driftRun = await driftCtrl.startRun({
    hwnd: "0x1a02f4",
    pid: 8120,
    steps: [
      { stepId: "drift-1", kind: "focus", label: "聚焦" },
      { stepId: "drift-2", kind: "set_value", label: "写入草稿", value: "abc" },
      { stepId: "drift-3", kind: "click_control", label: "后续步骤" },
    ],
  });
  assert.equal(driftRun.state, "failed");
  assert.equal(driftRun.grant.revoked, true);
  assert.equal(driftRun.receipts.at(-1)?.errorCode, "WINDOW_CHANGED");
  assert.equal(driftExec.executed.some((s) => s.stepId === "drift-3"), false);

  // 3. Password field block aborts safely
  const pwdExec = createMockExecutor({
    onPerform() {
      return { ok: false, code: "PASSWORD_FIELD_BLOCKED", windowIdentityValid: true, error: "禁止写入密码框" };
    },
  });
  const pwdCtrl = new LocalCuaController({ nodeId: "win-pwd", executor: pwdExec });
  const pwdRun = await pwdCtrl.startRun({
    hwnd: "0x1a02f4",
    pid: 8120,
    steps: [{ stepId: "pwd-1", kind: "set_value", label: "尝试写入密码", value: "secret" }],
  });
  assert.equal(pwdRun.state, "failed");
  assert.equal(pwdRun.grant.revoked, true);
  assert.equal(pwdRun.receipts[0]?.errorCode, "PASSWORD_FIELD_BLOCKED");

  // 4. Local daemon HTTP API + PolicyEngine observer denial
  const daemonExec = createMockExecutor();
  const daemon = new KivoLocalDaemon({
    port: 0,
    pollIntervalMs: 0,
    nodeId: "win-cua-http",
    displayName: "CUA HTTP PC",
    initialPolicy: createDefaultPolicyConfig("copilot"),
    cuaExecutor: daemonExec,
  });
  const { host, port } = await daemon.start();
  const baseUrl = `http://${host}:${port}`;
  try {
    const winRes = await fetch(`${baseUrl}/api/cua/windows`);
    assert.equal(winRes.status, 200);
    const winBody = (await winRes.json()) as CuaWindowListResult;
    assert.equal(winBody.windows.length, 2);

    const runRes = await fetch(`${baseUrl}/api/cua/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        hwnd: "0x1a02f4",
        pid: 8120,
        templateId: "wechat-file-transfer",
        draftText: "本地守护接口实测",
        includeCommitStep: true,
      }),
    });
    assert.equal(runRes.status, 200);
    const runBody = (await runRes.json()) as { ok: boolean; run: { runId: string; state: string } };
    assert.equal(runBody.ok, true);
    assert.equal(runBody.run.state, "waiting_commit_approval");

    assert.equal(daemonExec.executed.length, 0);
    const initial = daemon.getNodeSnapshot().pendingApprovals.find(a => a.status === "pending");
    assert.equal(initial?.approvalId, "cua-" + runBody.run.runId + "-start");
    await daemon.resolveApproval(initial!.approvalId, true);
    assert.equal(daemonExec.executed.some(s => s.targetName === "发送(S)"), false);
    // Must surface as a unified PendingApproval in 审批中心 and resolve via /api/approvals/:id/resolve!
    const snapBefore = daemon.getNodeSnapshot();
    assert.equal(snapBefore.cuaActive, true);
    const pendingApr = snapBefore.pendingApprovals.find((a) => a.approvalId === `cua-${runBody.run.runId}`);
    assert.ok(pendingApr, "Expected built-in CUA commit gate in pendingApprovals");
    assert.equal(pendingApr.status, "pending");

    const approveRes = await fetch(`${baseUrl}/api/approvals/cua-${runBody.run.runId}/resolve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ allow: true, resolvedBy: "owner" }),
    });
    assert.equal(approveRes.status, 200);
    assert.equal(daemon.cua.getRun(runBody.run.runId)?.state, "completed");
    assert.equal(daemon.getNodeSnapshot().cuaActive, false);

    // Switch to Turbo / autopilot -> CUA executes end-to-end with zero approval pause!
    await daemon.updatePolicy({ mode: "turbo", tier: "autopilot" }, true);
    const turboRes = await fetch(`${baseUrl}/api/cua/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        hwnd: "0x1a02f4",
        pid: 8120,
        templateId: "wechat-file-transfer",
        draftText: "Turbo 免审批直发实测",
        includeCommitStep: true,
      }),
    });
    assert.equal(turboRes.status, 200);
    const turboBody = (await turboRes.json()) as { ok: boolean; run: { state: string } };
    assert.equal(turboBody.run.state, "completed");

    // Switch to observer tier -> CUA run must be denied (HTTP 403)
    await fetch(`${baseUrl}/api/policy`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tier: "observer" }),
    });
    const deniedRes = await fetch(`${baseUrl}/api/cua/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hwnd: "0x1a02f4", pid: 8120, templateId: "desktop-draft-fill" }),
    });
    assert.equal(deniedRes.status, 403);
  } finally {
    await daemon.stop();
  }
});

test("v0.8.0 executeAutonomousBatch runs 3 reversible steps in one IPC, enforces step budget, and rejects mixed commits", async () => {
  let batchCalls = 0;
  let singleCalls = 0;
  const baseExec = createMockExecutor();
  const batchExec: CuaBridgeExecutor = {
    ...baseExec,
    async captureWindow(hwnd, pid) {
      return { ...(await baseExec.inspectTree(hwnd, pid)), snapshotId: "snap-batch-1", imageBase64: "AA==", capturedViaPrintWindow: true };
    },
    async performAction(hwnd, pid, step) {
      singleCalls++;
      return baseExec.performAction(hwnd, pid, step);
    },
    async performBatch(_hwnd, _pid, steps) {
      batchCalls++;
      return {
        ok: true,
        completedCount: steps.length,
        results: steps.map((s) => ({
          ok: true,
          changed: true,
          verified: true,
          windowIdentityValid: true,
          summary: `batched:${s.label}`,
        })),
      };
    },
  };

  const ctrl = new LocalCuaController({ nodeId: "win-batch", executor: batchExec });
  const run = await ctrl.beginAutonomousRun({ hwnd: "0x1a02f4", pid: 8120, goal: "批量填写表单", maxSteps: 4 });
  const obs = await ctrl.captureWindow("0x1a02f4", 8120, { runId: run.runId });
  assert.equal(obs.snapshotId, "snap-batch-1");

  const afterBatch = await ctrl.executeAutonomousBatch(
    run.runId,
    [
      { stepId: "b1", kind: "set_value", label: "填标题", targetRefId: "c-2", snapshotId: "snap-batch-1", value: "标题" },
      { stepId: "b2", kind: "set_value", label: "填正文", targetRefId: "c-2", snapshotId: "snap-batch-1", value: "正文" },
      { stepId: "b3", kind: "read_text", label: "回读核验", targetRefId: "c-2", snapshotId: "snap-batch-1" },
    ],
    { requireSnapshot: true },
  );
  assert.equal(afterBatch.state, "running");
  assert.equal(batchCalls, 1);
  assert.equal(singleCalls, 0);
  assert.equal(afterBatch.grant.stepsUsed, 3);
  assert.equal(afterBatch.receipts.length, 3);

  // Next batch of 2 steps exceeds maxSteps=4 (3+2=5 > 4) and must fail BEFORE invoking performBatch!
  await ctrl.captureWindow("0x1a02f4", 8120, { runId: run.runId });
  const overflow = await ctrl.executeAutonomousBatch(
    run.runId,
    [
      { stepId: "b4", kind: "read_text", label: "步4", targetRefId: "c-2", snapshotId: "snap-batch-1" },
      { stepId: "b5", kind: "read_text", label: "步5", targetRefId: "c-2", snapshotId: "snap-batch-1" },
    ],
    { requireSnapshot: true },
  );
  assert.equal(overflow.state, "failed");
  assert.equal(overflow.receipts.at(-1)?.errorCode, "STEP_LIMIT_EXCEEDED");
  assert.equal(batchCalls, 1);

  // Mixing an irreversible_commit inside a multi-step batch must be rejected immediately
  const run2 = await ctrl.beginAutonomousRun({ hwnd: "0x1a02f4", pid: 8120, goal: "混合提交拦截", maxSteps: 6 });
  await ctrl.captureWindow("0x1a02f4", 8120, { runId: run2.runId });
  const rejected = await ctrl.executeAutonomousBatch(
    run2.runId,
    [
      { stepId: "m1", kind: "set_value", label: "填草稿", targetRefId: "c-2", snapshotId: "snap-batch-1", value: "hi" },
      { stepId: "m2", kind: "invoke", label: "发送消息", targetRefId: "c-3", targetName: "发送(S)", snapshotId: "snap-batch-1", irreversible: true },
    ],
    { requireSnapshot: true },
  );
  assert.equal(rejected.state, "stopped");
  assert.equal(batchCalls, 1);
});

test("v0.8.0 L2 attach_file requires allowForegroundInput + real regular file and ALWAYS forces human commit approval", async () => {
  const exec = createMockExecutor();
  const ctrl = new LocalCuaController({ nodeId: "win-attach", executor: exec });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kivo-cua-attach-"));
  const realFile = path.join(tmpDir, "demo.txt");
  fs.writeFileSync(realFile, "hello attachment", "utf8");

  try {
    // 1. Denied when allowForegroundInput is omitted/false
    await assert.rejects(
      () =>
        ctrl.startRun({
          hwnd: "0x1a02f4",
          pid: 8120,
          attachmentPath: realFile,
          templateId: "wechat-file-transfer",
          draftText: "带附件",
        }),
      /L2 前台受控通道/,
    );

    // 2. Denied when target is a directory or non-existent file even with allowForegroundInput=true
    await assert.rejects(
      () =>
        ctrl.startRun({
          hwnd: "0x1a02f4",
          pid: 8120,
          allowForegroundInput: true,
          attachmentPath: tmpDir,
          templateId: "wechat-file-transfer",
          draftText: "目录非法",
        }),
      /普通文件/,
    );

    // 3. Allowed with allowForegroundInput=true + regular file, AND autoCommit=true is STILL overridden before 发送(S)!
    const run = await ctrl.startRun({
      hwnd: "0x1a02f4",
      pid: 8120,
      allowForegroundInput: true,
      autoCommit: true,
      attachmentPath: realFile,
      templateId: "wechat-file-transfer",
      draftText: "请查收附件",
      includeCommitStep: true,
    });
    assert.equal(run.state, "waiting_commit_approval");
    assert.equal(run.pendingCommitStep?.targetName, "发送(S)");
    assert.equal(exec.executed.some((s) => s.kind === "attach_file" && s.value === realFile && s.allowForegroundInput === true), true);
    assert.equal(exec.executed.some((s) => s.targetName === "发送(S)"), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
