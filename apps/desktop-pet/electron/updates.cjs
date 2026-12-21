const { createHash, randomUUID } = require("node:crypto");
const { createWriteStream } = require("node:fs");
const fs = require("node:fs/promises");
const { pipeline } = require("node:stream/promises");
const { Transform } = require("node:stream");
const path = require("node:path");
const repo = "https://github.com/NineSense9/Kivo/releases";
const stable = /^v?(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/;
function select(info, current, portable) {
  if (!info || info.draft || info.prerelease || typeof info.tag_name !== "string") return null;
  const parts = stable.exec(info.tag_name);
  const old = stable.exec(current.split("-")[0]);
  if (!parts || !old) return null;
  const diff = [1, 2, 3].map((i) => Number(parts[i]) - Number(old[i])).find(Boolean) ?? 0;
  if (diff < 0 || (diff === 0 && !current.includes("-"))) return null;
  const version = parts.slice(1).join(".");
  const name = "Kivo-" + (portable ? "Portable" : "Setup") + "-" + version + "-x64.exe";
  const item = info.assets?.find((a) => a.name === name);
  const asset =
    item &&
    /^sha256:[a-f0-9]{64}$/.test(item.digest) &&
    Number.isSafeInteger(item.size) &&
    item.size > 0 &&
    item.size <= 600 * 1024 * 1024
      ? { name, size: item.size, digest: item.digest }
      : null;
  return { version, tag: info.tag_name, notes: String(info.body || "").slice(0, 900), asset };
}
function offer(update, prefs, manual = false) {
  return (
    !!update &&
    (manual || (prefs.enabled !== false && prefs.skip !== update.version && !(prefs.later > Date.now())))
  );
}
async function download(update, target, request = fetch) {
  const a = update.asset;
  const response = await request(repo + "/download/" + update.tag + "/" + a.name, {
    signal: AbortSignal.timeout(300000),
  });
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
          hash.update(chunk);
          done(null, chunk);
        },
      }),
      createWriteStream(part, { flags: "wx" }),
    );
    if (size !== a.size || "sha256:" + hash.digest("hex") !== a.digest) throw Error("文件校验失败");
    // Publish only the checked file. Never overwrite a pre-existing download.
    await fs.copyFile(part, target, fs.constants.COPYFILE_EXCL);
  } finally {
    await fs.rm(part, { force: true });
  }
}
function register({ app, dialog, ipcMain, shell, readState, writeState, window, ui }) {
  const { pathToFileURL } = require("node:url");
  const prefs = () => readState().updates || {};
  const save = (patch) => writeState({ updates: { ...prefs(), ...patch } });
  let busy = false;
  const check = async (manual) => {
    if (busy) return "正在检查或下载更新";
    if (!manual && prefs().enabled === false) return "";
    busy = true;
    try {
      const r = await fetch("https://api.github.com/repos/NineSense9/Kivo/releases/latest", {
        headers: { Accept: "application/vnd.github+json", "User-Agent": "Kivo-desktop" },
        signal: AbortSignal.timeout(12000),
        redirect: "error",
      });
      if (r.status === 404) return "暂未找到公开正式版";
      if (!r.ok) throw Error("GitHub " + r.status);
      const update = select(
        await r.json(),
        require("../package.json").version,
        !!process.env.PORTABLE_EXECUTABLE_DIR,
      );
      save({ last: Date.now() });
      if (!update) return "当前已是最新版本或没有适用的正式版";
      if (!offer(update, prefs(), manual) || (!manual && prefs().enabled === false)) return "";
      const win = window();
      if (!win || win.isDestroyed()) return "";
      const canDownload = !!update.asset && process.platform === "win32" && process.arch === "x64";
      const { response } = await dialog.showMessageBox(win, {
        type: "info",
        title: "Kivo 软件更新",
        message: "发现新版本 Kivo " + update.version,
        detail:
          (update.notes || "请查看发布说明。") +
          "\n\n" +
          (canDownload ? "下载后校验文件，由你决定何时安装。" : "请到 GitHub 查看适用版本。"),
        buttons: [canDownload ? "下载更新" : "打开发布页", "明天提醒", "跳过此版本"],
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
      const choice = await dialog.showSaveDialog(win, {
        title: "保存新版 Kivo（请选择新文件名）",
        defaultPath: path.join(app.getPath("downloads"), update.asset.name),
        filters: [{ name: "Kivo", extensions: ["exe"] }],
      });
      if (choice.canceled || !choice.filePath) return "已取消下载";
      try {
        await download(update, choice.filePath);
        shell.showItemInFolder(choice.filePath);
        await dialog.showMessageBox({
          type: "info",
          message: "下载完成，SHA-256 校验通过",
          detail: "请在任务结束并退出 Kivo 后，手动运行下载的文件。",
        });
        return "已下载并校验";
      } catch {
        await dialog.showErrorBox(
          "更新未完成",
          "请检查网络、可用空间和目标文件名。不会覆盖同名文件或自动启动下载的程序。",
        );
        return "下载未完成";
      }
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
    const message = action === "check" ? await check(true) : "";
    return { enabled: prefs().enabled !== false, last: prefs().last, message };
  });
  if (
    app.isPackaged &&
    !process.env.KIVO_UI_URL &&
    prefs().enabled !== false &&
    !(Date.now() - Number(prefs().last || 0) < 21600000)
  )
    setTimeout(() => void check(false), 4500).unref();
}
module.exports = { select, offer, download, register };
