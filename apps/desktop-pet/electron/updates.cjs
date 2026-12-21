const { createHash, randomUUID } = require("node:crypto");
const { createWriteStream } = require("node:fs");
const fs = require("node:fs/promises");
const { pipeline } = require("node:stream/promises");
const { Transform } = require("node:stream");
const path = require("node:path");
const repo = "https://github.com/NineSense9/Kivo/releases";
const stable = /^v?(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/;
function select(info, current, portable) {
  if (
    !info ||
    info.draft ||
    info.prerelease ||
    typeof info.tag_name !== "string"
  )
    return null;
  const parts = stable.exec(info.tag_name);
  const old = stable.exec(current.split("-")[0]);
  if (!parts || !old) return null;
  const diff =
    [1, 2, 3].map((i) => Number(parts[i]) - Number(old[i])).find(Boolean) ?? 0;
  if (diff < 0 || (diff === 0 && !current.includes("-"))) return null;
  const version = parts.slice(1).join(".");
  const name =
    "Kivo-" + (portable ? "Portable" : "Setup") + "-" + version + "-x64.exe";
  const item = info.assets?.find((a) => a.name === name);
  const asset =
    item &&
    /^sha256:[a-f0-9]{64}$/.test(item.digest) &&
    Number.isSafeInteger(item.size) &&
    item.size > 0 &&
    item.size <= 600 * 1024 * 1024
      ? { name, size: item.size, digest: item.digest }
      : null;
  const signed = info.assets?.some(
    (a) => a.name === name + ".sig" && a.size === 64,
  );
  return {
    version,
    signed,
    tag: info.tag_name,
    notes: String(info.body || "").slice(0, 900),
    asset,
  };
}
function offer(update, prefs, manual = false) {
  return (
    !!update &&
    (manual ||
      (prefs.enabled !== false &&
        prefs.skip !== update.version &&
        !(prefs.later > Date.now())))
  );
}
async function download(
  update,
  target,
  request = fetch,
  signal,
  progress = () => {},
) {
  const a = update.asset;
  const deadline = AbortSignal.timeout(900000);
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const response = await request(
    repo + "/download/" + update.tag + "/" + a.name,
    {
      signal: combined,
    },
  );
  if (!response.ok || !response.body) throw Error("下载失败");
  const part = target + "." + randomUUID() + ".part";
  const hash = createHash("sha256");
  let size = 0;
  try {
    await pipeline(
      response.body,
      new Transform({
        transform(chunk, enc, done) {
          size += chunk.length;
          if (size > a.size) return done(Error("文件超出预计大小"));
          progress(size);
          hash.update(chunk);
          done(null, chunk);
        },
      }),
      createWriteStream(part, { flags: "wx" }),
      { signal: combined },
    );
    if (size !== a.size || "sha256:" + hash.digest("hex") !== a.digest)
      throw Error("文件校验失败");
    // Publish only the checked file. Never overwrite a pre-existing download.
    await fs.copyFile(part, target, fs.constants.COPYFILE_EXCL);
  } finally {
    await fs.rm(part, { force: true });
  }
}
function canInstall(update, packaged, platform, arch) {
  return !!(
    packaged &&
    platform === "win32" &&
    arch === "x64" &&
    update?.asset &&
    update.signed
  );
}
async function upgrade(
  update,
  {
    dir,
    key,
    signal,
    probe,
    install,
    publish,
    request = fetch,
    pause = (ms) =>
      require("node:timers/promises").setTimeout(ms, null, { signal }),
  },
) {
  const a = update.asset;
  const send = (phase, message, fields = {}) =>
    publish({ phase, message, version: update.version, ...fields });
  send("checking", "正在验证发布签名");
  const r = await request(
    repo + "/download/" + update.tag + "/" + a.name + ".sig",
    {
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    },
  );
  if (!r.ok || !r.body) throw Error("无法获取更新签名");
  const bytes = [];
  let size = 0;
  for await (const b of r.body) {
    size += b.length;
    if (size > 64) throw Error("更新签名无效");
    bytes.push(b);
  }
  if (
    size !== 64 ||
    !require("node:crypto").verify(
      null,
      Buffer.from(a.name + "\n" + a.digest + "\n"),
      key,
      Buffer.concat(bytes),
    )
  )
    throw Error("更新签名无效");
  signal.throwIfAborted();
  await fs.mkdir(dir, { recursive: true });
  const stage = await fs.mkdtemp(path.join(dir, "upgrade-"));
  const target = path.join(stage, a.name);
  let handedOff = false;
  try {
    const start = Date.now();
    let last = 0;
    const progress = (bytes) => {
      const now = Date.now();
      if (bytes && bytes !== a.size && now - last < 300) return;
      last = now;
      send("downloading", "正在下载更新", {
        bytes,
        total: a.size,
        speed: Math.round((bytes * 1000) / Math.max(now - start, 1)),
      });
    };
    progress(0);
    await download(update, target, request, signal, progress);
    signal.throwIfAborted();
    let seconds = 10;
    for (;;) {
      const reason = await probe();
      signal.throwIfAborted();
      if (reason) {
        send("waiting", reason);
        seconds = 10;
        await pause(3000);
      } else if (seconds > 0) {
        send("countdown", "更新已就绪", { seconds: seconds-- });
        await pause(1000);
      } else {
        send("installing", "正在安全退出并安装更新");
        const busy = await install(target, update);
        if (!busy) {
          handedOff = true;
          return;
        }
        send("waiting", busy);
        seconds = 10;
        await pause(3000);
      }
      signal.throwIfAborted();
    }
  } finally {
    if (!handedOff)
      await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}
function register({
  app,
  dialog,
  ipcMain,
  shell,
  readState,
  writeState,
  window,
  ui,
  probe,
  install,
}) {
  const { pathToFileURL } = require("node:url");
  const prefs = () => readState().updates || {};
  const save = (patch) => writeState({ updates: { ...prefs(), ...patch } });
  let busy = false,
    controller,
    state = { phase: "idle", message: "" };
  const publish = (next) => {
    state = next;
    const win = window();
    if (!win || win.isDestroyed()) return;
    win.webContents.send("kivo:update-state", next);
    win.setProgressBar(
      next.phase === "downloading" ? next.bytes / next.total : -1,
    );
  };
  // Consume only our own handoff receipts; never traverse a path from release metadata.
  if (app.isPackaged && process.platform === "win32") {
    const root = path.join(app.getPath("userData"), "updates");
    void (async () => {
      for (const item of await fs.readdir(root, { withFileTypes: true })) {
        if (!item.isDirectory() || !/^upgrade-[a-zA-Z0-9]{6}$/.test(item.name))
          continue;
        const stage = path.join(root, item.name);
        const read = (name) =>
          fs.readFile(path.join(stage, name), "utf8").catch(() => null);
        const expected = await read("expected"),
          failed = await read("failed");
        if (expected === null && failed === null) continue;
        if (
          (failed !== null ||
            expected !== require("../package.json").version) &&
          state.phase === "idle"
        )
          publish({
            phase: "failed",
            message: "上次更新未完成，请检查安装权限后重试",
          });
        await fs
          .rm(stage, {
            recursive: true,
            force: true,
            maxRetries: 4,
            retryDelay: 500,
          })
          .catch(() => {});
      }
    })().catch(() => {});
  }
  async function run(update) {
    controller = new AbortController();
    try {
      const key = await fs.readFile(path.join(__dirname, "release-public.pem"));
      await upgrade(update, {
        key,
        signal: controller.signal,
        publish,
        probe,
        install,
        dir: path.join(app.getPath("userData"), "updates"),
      });
    } catch (e) {
      if (controller.signal.aborted)
        publish({ phase: "idle", message: "已取消更新" });
      else
        publish({
          phase: "failed",
          message: /签名|校验|后台|安装目录|安装程序|便携|任务状态/.test(
            e.message,
          )
            ? e.message
            : "更新失败，请检查网络和磁盘空间后重试",
        });
    } finally {
      controller = null;
    }
  }
  const check = async (manual) => {
    if (busy || controller) return "正在检查或下载更新";
    if (!manual && prefs().enabled === false) return "";
    busy = true;
    try {
      const r = await fetch(
        "https://api.github.com/repos/NineSense9/Kivo/releases/latest",
        {
          headers: {
            Accept: "application/vnd.github+json",
            "User-Agent": "Kivo-desktop",
          },
          signal: AbortSignal.timeout(12000),
          redirect: "error",
        },
      );
      if (r.status === 404) return "暂未找到公开正式版";
      if (!r.ok) throw Error("GitHub " + r.status);
      const update = select(
        await r.json(),
        require("../package.json").version,
        !!process.env.PORTABLE_EXECUTABLE_DIR,
      );
      save({ last: Date.now() });
      if (!update) return "当前已是最新版本或没有适用的正式版";
      if (
        !offer(update, prefs(), manual) ||
        (!manual && prefs().enabled === false)
      )
        return "";
      const win = window();
      if (!win || win.isDestroyed()) return "";
      const canDownload = canInstall(
        update,
        app.isPackaged,
        process.platform,
        process.arch,
      );
      const { response } = await dialog.showMessageBox(win, {
        type: "info",
        title: "Kivo 软件更新",
        message: "发现新版本 Kivo " + update.version,
        detail:
          (update.notes || "请查看发布说明。") +
          "\n\n" +
          (canDownload
            ? "将在后台下载并校验。等待任务和审批结束后，倒计时 10 秒自动安装并重启 Kivo。期间可取消。"
            : "缺少适用的已签名更新，请查看发布说明。"),
        buttons: [
          canDownload ? "更新并重启" : "打开发布页",
          "明天提醒",
          "跳过此版本",
        ],
        defaultId: 0,
        cancelId: 1,
      });
      if (response === 1) {
        save({ later: Date.now() + 86400000 });
        return "已推迟一天";
      }
      if (response === 2) {
        save({ skip: update.version });
        return "已跳过 " + update.version;
      }
      if (!canDownload) {
        await shell.openExternal(repo + "/tag/" + update.tag);
        return "已打开 GitHub 发布页";
      }
      void run(update);
      return "正在准备更新";
    } catch {
      return "无法连接 GitHub Releases，稍后可重试";
    } finally {
      busy = false;
    }
  };
  ipcMain.handle("kivo:updates", async (e, action) => {
    if (
      !window() ||
      e.sender !== window().webContents ||
      e.senderFrame !== e.sender.mainFrame ||
      e.sender.getURL().split("#")[0] !== pathToFileURL(ui).href
    )
      throw Error("仅支持本地控制台");
    if (typeof action === "boolean") save({ enabled: action });
    if (
      action === "cancel" &&
      ["checking", "downloading", "waiting", "countdown"].includes(state.phase)
    )
      controller?.abort();
    if (action === "dismiss" && state.phase === "failed")
      publish({ phase: "idle", message: "" });
    let message = "";
    if (action === "check") {
      if (!controller && state.phase === "failed")
        publish({ phase: "idle", message: "" });
      message = await check(true);
    }
    return {
      enabled: prefs().enabled !== false,
      last: prefs().last,
      message: message || state.message,
      state,
    };
  });
  if (
    app.isPackaged &&
    !process.env.KIVO_UI_URL &&
    prefs().enabled !== false &&
    !(Date.now() - Number(prefs().last || 0) < 21600000)
  )
    setTimeout(() => void check(false), 4500).unref();
}
module.exports = {
  installTarget: require("./update-runner.cjs").installTarget,
  select,
  offer,
  download,
  register,
  canInstall,
  upgrade,
};
