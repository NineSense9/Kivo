const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const updates = require("../electron/updates.cjs");

test("update flow uses the themed renderer modal", () => {
  const source = fs.readFileSync(require.resolve("../electron/updates.cjs"), "utf8");
  assert.equal(source.includes("dialog.showMessageBox"), false);
  assert.match(source, /phase: "offer"/);
  assert.match(source, /offerWaiters/);
});

test("manual 'check' / retry returns immediately without deadlocking renderer offer buttons, and offer decisions settle cleanly", async (t) => {
  const uiPath = path.resolve(__dirname, "../public/index.html");
  const uiHref = pathToFileURL(uiPath).href;
  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  // Mock GitHub Releases latest API returning v9.9.9
  const fakeDigest = "sha256:" + "a".repeat(64);
  globalThis.fetch = async (url) => {
    if (String(url).includes("api.github.com/repos/NineSense9/Kivo/releases/latest")) {
      return new Response(
        JSON.stringify({
          tag_name: "9.9.9",
          draft: false,
          prerelease: false,
          body: "## Kivo v9.9.9\n- 修复重新获取更新后的弹窗按钮互锁问题",
          assets: [
            { name: "Kivo-Setup-9.9.9-x64.exe", size: 123456, digest: fakeDigest },
            { name: "Kivo-Setup-9.9.9-x64.exe.sig", size: 64, digest: fakeDigest },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    throw new Error("unexpected fetch: " + url);
  };

  let ipcHandler = null;
  const published = [];
  let stateStore = {};
  const fakeWebContents = {
    mainFrame: {},
    getURL: () => uiHref + "#/settings",
    send: (channel, payload) => {
      if (channel === "kivo:update-state") published.push(payload);
    },
  };
  const fakeWin = {
    isDestroyed: () => false,
    webContents: fakeWebContents,
    setProgressBar: () => {},
  };

  updates.register({
    app: { isPackaged: false, getPath: () => __dirname },
    dialog: {},
    ipcMain: {
      handle: (name, fn) => {
        if (name === "kivo:updates") ipcHandler = fn;
      },
    },
    shell: { openExternal: async () => {} },
    readState: () => stateStore,
    writeState: (patch) => {
      stateStore = { ...stateStore, ...patch };
    },
    window: () => fakeWin,
    ui: uiPath,
    probe: async () => null,
    install: async () => null,
  });

  assert.equal(typeof ipcHandler, "function");
  const fakeEvent = { sender: fakeWebContents, senderFrame: fakeWebContents.mainFrame };

  // 1. Trigger manual check ("重新检查" / "检查更新"): MUST resolve immediately (< 500ms), NOT block 120s awaiting offerWaiters!
  const checkResult = await Promise.race([
    ipcHandler(fakeEvent, "check"),
    new Promise((_, rej) => setTimeout(() => rej(new Error("kivo:updates('check') deadlocked waiting for offer decision!")), 1000)),
  ]);
  assert.equal(checkResult.state.phase, "offer");
  assert.equal(checkResult.state.version, "9.9.9");
  assert.ok(checkResult.state.offerId, "offerId must be populated");

  // 2. User clicks "稍后提醒" (or X / Esc) -> settles immediately to idle
  const deferRes = await ipcHandler(fakeEvent, { offerId: checkResult.state.offerId, decision: "later" });
  assert.equal(deferRes.state.phase, "idle");
  assert.ok(stateStore.updates.later > Date.now());

  // 3. Re-checking manually again issues a fresh offerId and settles "skip" cleanly
  const secondCheck = await ipcHandler(fakeEvent, "check");
  assert.equal(secondCheck.state.phase, "offer");
  assert.notEqual(secondCheck.state.offerId, checkResult.state.offerId);
  const skipRes = await ipcHandler(fakeEvent, { offerId: secondCheck.state.offerId, decision: "skip" });
  assert.equal(skipRes.state.phase, "idle");
  assert.equal(stateStore.updates.skip, "9.9.9");
});
