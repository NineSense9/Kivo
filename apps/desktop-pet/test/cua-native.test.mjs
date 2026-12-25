import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {spawn} from "node:child_process";
import {NativeWindowsCuaExecutor} from "../../../packages/local-daemon/dist/src/cua.js";
const source=readFileSync(new URL("../../../packages/local-daemon/native/CuaBridge.cs",import.meta.url),"utf8");
test("R115 single window capture only",()=>{
 assert.equal(source.includes("CopyFromScreen"),false);
 assert.ok(source.includes("!captured ||") && source.includes("PasswordScreenRects"));
});
test("R115 no physical pointer or clipboard fallback",()=>{
 for(const symbol of ["Clipboard.","SetCursorPos(","mouse_event(","GetForegroundWindow() == h || IsWindowVisible"]) assert.equal(source.includes(symbol),false,symbol);
});
test("R115 exact control and bound snapshot",()=>{
 for(const symbol of ["s_lastSnap == null","s_lastSnap.Hwnd != h","s_lastSnap.Pid != expectedPid","s_lastSnap.SnapshotId != snapshotId","SameRect(","CONTROL_AMBIGUOUS"]) assert.ok(source.includes(symbol),symbol);
 assert.equal(source.includes("partialMatch"),false);
});
test("R115 content readback and commit preconditions",()=>{
 for(const symbol of ["expectedValue","READBACK_MISMATCH","COMMIT_CHANGED","ATTACHMENT_UNVERIFIED","verified"]) assert.ok(source.includes(symbol),symbol);
});
test("redacted password names still reach the password safety gate",()=>{
 assert.ok(source.includes('targetName == "[PASSWORD_REDACTED]"'));
 assert.ok(source.includes('targetName = ""'));
 assert.ok(source.includes('"PASSWORD_FIELD_BLOCKED"'));
});
test("v0.8.0 L2 safety invariants: opt-in L2_REQUIRED, chat Shift+Enter, clipboard restore, CacheRequest, dirty batch titles",()=>{
 for(const symbol of ["IsChatAppProcess","VK_SHIFT, VK_RETURN","EmptyClipboard()","L2_REQUIRED","IsDirtyEditorTitle","BuildTreeCacheRequest","PerformBatch","recommendedTier"]){
  assert.ok(source.includes(symbol),symbol);
 }
});
test("v0.8.0 real Windows CuaBridge L1 single-line Edit, multiline Document, performBatch, password block & L2_REQUIRED",{skip:process.platform!=="win32"},async()=>{
 const psScript = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$form = New-Object System.Windows.Forms.Form
$form.Text = "KivoNativeSelfTestWindow"
$form.StartPosition = "Manual"
$form.Location = New-Object System.Drawing.Point(80, 80)
$form.Size = New-Object System.Drawing.Size(420, 320)
$form.ShowInTaskbar = $false

$single = New-Object System.Windows.Forms.TextBox
$single.Name = "txtSingle"
$single.AccessibleName = "SingleTitle"
$single.Location = New-Object System.Drawing.Point(16, 16)
$single.Size = New-Object System.Drawing.Size(360, 28)

$multi = New-Object System.Windows.Forms.TextBox
$multi.Name = "txtMulti"
$multi.AccessibleName = "MultiDraft"
$multi.Multiline = $true
$multi.AcceptsReturn = $true
$multi.Location = New-Object System.Drawing.Point(16, 56)
$multi.Size = New-Object System.Drawing.Size(360, 100)

$pwd = New-Object System.Windows.Forms.TextBox
$pwd.Name = "txtPwd"
$pwd.AccessibleName = "SecretPassword"
$pwd.UseSystemPasswordChar = $true
$pwd.Location = New-Object System.Drawing.Point(16, 170)
$pwd.Size = New-Object System.Drawing.Size(360, 28)

$form.Controls.AddRange(@($single, $multi, $pwd))
$form.Add_Shown({
  $hwndHex = "0x" + $form.Handle.ToInt64().ToString("x")
  [Console]::Out.WriteLine("READY|" + $hwndHex + "|" + $PID)
  [Console]::Out.Flush()
})
[System.Windows.Forms.Application]::Run($form)
`;
 const child = spawn("powershell.exe", ["-NoProfile", "-STA", "-Command", psScript], {
  windowsHide: false,
  stdio: ["ignore", "pipe", "pipe"],
 });
 const native = new NativeWindowsCuaExecutor({ idleTimeoutMs: 10_000 });
 try {
  const ready = await new Promise((resolve, reject) => {
   const timer = setTimeout(() => reject(new Error("WinForms fixture startup timeout")), 10_000);
   let buf = "";
   child.stdout.setEncoding("utf8");
   child.stdout.on("data", (chunk) => {
    buf += chunk;
    const m = buf.match(/READY\|(0x[0-9a-f]+)\|(\d+)/i);
    if (m) {
     clearTimeout(timer);
     resolve({ hwnd: m[1], pid: Number(m[2]) });
    }
   });
   child.once("exit", (code) => {
    clearTimeout(timer);
    reject(new Error("WinForms fixture exited early: " + code));
   });
  });

  // 1. Inspect tree via CacheRequest -> sees single Edit, multiline Document, redacted password, recommendedTier=l1_background
  const tree = await native.inspectTree(ready.hwnd, ready.pid, 80);
  assert.equal(tree.desktopLocked, false);
  assert.ok(tree.snapshotId);
  assert.equal(tree.recommendedTier, "l1_background");
  assert.ok((tree.writableControls ?? 0) >= 2, `writableControls=${tree.writableControls}`);
  assert.ok(tree.redactedPasswords >= 1, `redactedPasswords=${tree.redactedPasswords}`);

  const singleCtrl = tree.controls.find((c) => c.automationId === "txtSingle");
  const multiCtrl = tree.controls.find((c) => c.automationId === "txtMulti");
  const pwdCtrl = tree.controls.find((c) => c.automationId === "txtPwd");
  assert.ok(singleCtrl && multiCtrl && pwdCtrl, "Expected all 3 controls in UIA tree");
  assert.equal(pwdCtrl.isPassword, true);
  assert.equal(pwdCtrl.name, "[PASSWORD_REDACTED]");

  // 2. Single-IPC performBatch: write single-line + write multiline Chinese (no ValuePattern!) + readback verify!
  const multiText = "第一行测试内容\n第二行多行验证 123";
  const batchRes = await native.performBatch(
   ready.hwnd,
   ready.pid,
   [
    { stepId: "s1", kind: "set_value", label: "填单行", targetRefId: singleCtrl.refId, snapshotId: tree.snapshotId, value: "Kivo 标题" },
    { stepId: "s2", kind: "set_value", label: "填多行", targetRefId: multiCtrl.refId, snapshotId: tree.snapshotId, value: multiText },
    { stepId: "s3", kind: "read_text", label: "回读多行", targetRefId: multiCtrl.refId, snapshotId: tree.snapshotId, expectedValue: multiText },
   ],
   { expectedTitle: "KivoNativeSelfTestWindow" },
  );
  assert.equal(batchRes.ok, true, JSON.stringify(batchRes));
  assert.equal(batchRes.completedCount, 3);
  assert.equal(batchRes.results[0].systemPointerMoved, false);
  assert.equal(batchRes.results[1].systemPointerMoved, false);
  assert.equal(batchRes.results[1].verified, true);
  assert.equal(batchRes.results[2].verified, true);

  // 3. Password write blocked cleanly
  const tree2 = await native.inspectTree(ready.hwnd, ready.pid, 80);
  const pwd2 = tree2.controls.find((c) => c.automationId === "txtPwd");
  const pwdBlocked = await native.performAction(ready.hwnd, ready.pid, {
   stepId: "p1",
   kind: "set_value",
   label: "尝试写密码",
   targetRefId: pwd2.refId,
   snapshotId: tree2.snapshotId,
   value: "nope",
  });
  assert.equal(pwdBlocked.ok, false);
  assert.equal(pwdBlocked.code, "PASSWORD_FIELD_BLOCKED");

  // 4. click_and_type rejected with L2_REQUIRED when allowForegroundInput is false
  const tree3 = await native.inspectTree(ready.hwnd, ready.pid, 80);
  const l2Blocked = await native.performAction(ready.hwnd, ready.pid, {
   stepId: "l2-deny",
   kind: "click_and_type",
   label: "未授权前台输入",
   snapshotId: tree3.snapshotId,
   rx: 300,
   ry: 100,
   value: "blocked",
   allowForegroundInput: false,
  });
  assert.equal(l2Blocked.ok, false);
  assert.equal(l2Blocked.code, "L2_REQUIRED");

  // 5. click_and_type on password coordinates blocked even with allowForegroundInput=true (BEFORE focusing or clicking!)
  const tree4 = await native.inspectTree(ready.hwnd, ready.pid, 80);
  const pwd4 = tree4.controls.find((c) => c.automationId === "txtPwd");
  const pwdClickBlocked = await native.performAction(ready.hwnd, ready.pid, {
   stepId: "p2",
   kind: "click_and_type",
   label: "尝试视觉输入密码",
   snapshotId: tree4.snapshotId,
   rx: pwd4.relativeCenter.rx,
   ry: pwd4.relativeCenter.ry,
   value: "secret",
   allowForegroundInput: true,
  });
  assert.equal(pwdClickBlocked.ok, false);
  assert.equal(pwdClickBlocked.code, "PASSWORD_FIELD_BLOCKED");
  assert.equal(pwdClickBlocked.systemPointerMoved, false);

  // 6. Pillar 1 native visual delta ROI diff + ZNCC+Color patch extraction, relocation & zoomRect
  const cap1 = await native.captureWindow(ready.hwnd, ready.pid, {
   format: "jpeg",
   maxWidth: 800,
   includeDirtyRoi: true,
   drawGrid: true,
   zoomRect: { rx: 100, ry: 100, rw: 300, rh: 300 },
  });
  assert.equal(cap1.capturedViaPrintWindow, true);
  assert.equal(cap1.frameStatic, false);
  const cap2 = await native.captureWindow(ready.hwnd, ready.pid, { format: "jpeg", maxWidth: 800, includeDirtyRoi: true });
  assert.equal(cap2.frameStatic, true, `Expected static second frame, changedRatio=${cap2.frameChangedRatio}`);
  const hashRes = await native.computePatchHash(ready.hwnd, 300, 120);
  assert.equal(hashRes.ok, true);
  assert.match(hashRes.patchHash64 ?? "", /^[0-9a-f]{16}$/);
  assert.ok(typeof hashRes.patchDescriptor === "string" && hashRes.patchDescriptor.length > 200);
  // Test ZNCC+Color relocation AND legacy dHash relocation cleanly
  const relocZncc = await native.relocateVisualAnchor(ready.hwnd, 318, 134, {
   patchDescriptor: hashRes.patchDescriptor,
   patchHash64: hashRes.patchHash64,
   mode: "zncc_color",
  });
  assert.equal(relocZncc.ok, true);
  assert.equal(relocZncc.mode, "zncc_color");
  const relocDhash = await native.relocateVisualAnchor(ready.hwnd, 316, 132, {
   patchHash64: hashRes.patchHash64,
   mode: "dhash_legacy",
   maxHamming: 12,
  });
  assert.equal(relocDhash.ok, true);
  assert.equal(relocDhash.found, true, JSON.stringify(relocDhash));
 } finally {
  native.dispose();
  try { child.kill(); } catch {}
 }
});
