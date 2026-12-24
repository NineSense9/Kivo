const { test } = require("node:test"),
  assert = require("node:assert/strict");
const { register } = require("../electron/updates.cjs");
const { pathToFileURL } = require("node:url");
const path = require("node:path");
test("confirmed release does not ask for a path, rejects untrusted signature and never exits", async (t) => {
  let injected = 0,
    prompts = 0,
    saved = 0,
    quit = 0,
    handle,
    failed;
  const contents = {
    mainFrame: {},
    getURL: () => pathToFileURL(__filename).href,
    send: (_, s) => {
      if (s.phase === "failed") failed = s;
      if (s.phase === "offer") setTimeout(() => void handle({ sender: contents, senderFrame: contents.mainFrame }, { offerId: s.offerId, decision: "update" }), 0);
    },
  };
  const win = {
    webContents: contents,
    isDestroyed: () => false,
    setProgressBar() {},
  };
  const original = global.fetch,
    old = process.env.PORTABLE_EXECUTABLE_DIR;
  delete process.env.PORTABLE_EXECUTABLE_DIR;
  t.after(() => {
    global.fetch = original;
    if (old) process.env.PORTABLE_EXECUTABLE_DIR = old;
  });
  const name = "Kivo-Setup-0.9.0-x64.exe";
  global.fetch = async (u) => {
    injected++;
    if (u.endsWith(".sig")) return new Response(Buffer.alloc(64));
    return Response.json({
      tag_name: "0.9.0",
      assets: [
        { name, digest: "sha256:" + "a".repeat(64), size: 16 },
        { name: name + ".sig", size: 64 },
      ],
    });
  };
  const dialog = {
    showSaveDialog: () => {
      saved++;
      throw Error("save dialog unexpected");
    },
  };
  register({
    app: { isPackaged: true, getPath: () => path.dirname(__filename) },
    dialog,
    ipcMain: { handle: (_, cb) => (handle = cb) },
    readState: () => ({ updates: { enabled: false } }),
    writeState: () => {},
    window: () => win,
    ui: __filename,
    install: () => quit++,
  });
  await assert.rejects(handle({ sender: {} }, "check"), /本地控制台/);
  await handle({ sender: contents, senderFrame: contents.mainFrame }, "check");
  for (let i = 0; i < 100 && !failed; i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual([saved, quit, injected], [0, 0, 2]);
  assert.match(failed.message, /签名/);
});
test("helper handoff never accepts executable paths from update metadata", () => {
  const api = require("../electron/updates.cjs");
  assert.equal(typeof api.installTarget, "function");
  assert.equal(
    api.installTarget("C:\\Programs\\Kivo\\Kivo.exe", {}).kind,
    "setup",
  );
  const p = "D:\\my files\\Kivo-portable.exe";
  assert.deepEqual(
    api.installTarget("C:\\Temp\\Kivo.exe", {
      PORTABLE_EXECUTABLE_DIR: "D:\\my files",
      PORTABLE_EXECUTABLE_FILE: p,
    }),
    { kind: "portable", file: p },
  );
  assert.throws(() =>
    api.installTarget("C:\\Temp\\Kivo.exe", {
      PORTABLE_EXECUTABLE_DIR: "D:\\portable",
      PORTABLE_EXECUTABLE_FILE: p,
    }),
  );
  assert.throws(() =>
    api.installTarget("C:\\Temp\\Kivo.exe", {
      PORTABLE_EXECUTABLE_DIR: "D:\\portable",
    }),
  );
});
