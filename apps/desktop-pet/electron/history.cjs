const { Worker } = require("node:worker_threads");
const { pathToFileURL } = require("node:url");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
function registerHistory({ app, ipcMain, window, ui, confirm }) {
  let current = null,
    tail = Promise.resolve();
  const home = os.homedir();
  const dshCandidates = [
    process.env.KIVO_DSH_HOME ? path.join(process.env.KIVO_DSH_HOME, "sessions") : "",
    "D:\\dsh\\home\\sessions",
    path.join(home, ".dsh", "sessions"),
    path.join(home, ".dsh", "home", "sessions"),
  ].filter(Boolean);
  const opts = {
    db: path.join(app.getPath("userData"), "history-v1.sqlite"),
    codex: process.env.CODEX_HOME || path.join(home, ".codex"),
    claude: process.env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"),
    antigravity: process.env.KIVO_AGY_APPDATA || path.join(home, ".gemini", "antigravity"),
    workbuddy: process.env.KIVO_WORKBUDDY_HOME || path.join(home, ".workbuddy"),
    dsh: dshCandidates,
  };
  const active = (e) =>
    window() &&
    !window().isDestroyed() &&
    e.sender === window().webContents &&
    e.senderFrame === e.sender.mainFrame &&
    e.sender.getURL().split("#")[0] === pathToFileURL(ui).href;
  const run = (action, args, signal) =>
    new Promise((resolve, reject) => {
      const w = new Worker(path.join(__dirname, "library-worker.cjs"), {
        workerData: { opts, action, args, signal },
      });
      w.on("message", (result) => {
        if (result.status) {
          if (current?.signal === signal) current.status = result.status;
        } else if (result.error) reject(Error(result.error));
        else resolve(result.data);
      });
      w.on("error", () => reject(Error("本机索引不可用，请检查桌面版本。")));
      w.on("exit", () => reject(Error("读取中断，请重试。")));
    });
  ipcMain.handle("kivo:history", async (e, action, args) => {
    if (!active(e)) throw Error("仅限本机控制台");
    if (action === "status") return current?.status || null;
    if (action === "cancel") {
      if (current) Atomics.store(new Int32Array(current.signal), 0, 1);
      return !!current;
    }
    if (!["scan", "clear", "read", "handoff", "pin", "search", "info"].includes(action)) throw Error("未知操作");
    if (!fs.existsSync(opts.db) && action === "info") return { total: 0, messages: 0, pinned: 0 };
    if (current) throw Error("索引正在更新");
    const signal = new SharedArrayBuffer(4);
    const mutate = action === "scan" || action === "clear";
    if (mutate) current = { signal, status: { visited: 0 } };
    const work = tail.then(async () => {
      if (!active(e)) throw Error("控制台已关闭");
      if (mutate && !(args && typeof args === "object" && args.confirmed === true)) {
        const scan = action === "scan";
        const ok = typeof confirm === "function"
          ? await confirm({
              title: "Kivo · 本机历史",
              message: scan ? "更新本机对话索引？" : "清除本机对话索引和收藏？",
              detail: scan
                ? "首次建立全量索引约需 30–60 秒（后台运行，可随时取消），后续仅增量扫描变更文件。仅从本机 Codex / Claude Code / Antigravity / DSH / WorkBuddy 只读提取用户与助手正文存入本机数据库（每 50 个文件分批保存）。原始会话原文仅留在本机；开启交接卡预缓存时，仅最近 48 小时活跃会话的脱敏交接卡（≤6 KB）会同步给已关联设备。"
                : "不删除原始会话和已保存的提示词。清除后需重新建立索引。",
              confirmLabel: scan ? "开始索引" : "清除索引",
              cancelLabel: "取消",
              tone: scan ? "info" : "danger",
            })
          : false;
        if (!ok || !active(e) || Atomics.load(new Int32Array(signal), 0)) return null;
      }
      return run(action, args, signal);
    });
    tail = work.catch(() => {});
    try {
      return await work;
    } finally {
      if (mutate) current = null;
    }
  });
  app.on("before-quit", () => {
    if (current) Atomics.store(new Int32Array(current.signal), 0, 1);
  });
}
module.exports = { registerHistory };
