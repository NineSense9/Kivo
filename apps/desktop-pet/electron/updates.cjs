const { createHash, randomUUID } = require("node:crypto");
const { createReadStream, createWriteStream } = require("node:fs");
const fs = require("node:fs/promises");
const { pipeline } = require("node:stream/promises");
const { Transform } = require("node:stream");
const path = require("node:path");
const repo = "https://github.com/NineSense9/Kivo/releases";
const stable = /^v?(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/;
function assetName(version, portable) {
  return (
    "Kivo-" + (portable ? "Portable" : "Setup") + "-" + version + "-x64.exe"
  );
}
function validSize(n) {
  return Number.isSafeInteger(n) && n > 0 && n <= 600 * 1024 * 1024;
}
// The native dialog is plain text. Preserve release content, not link targets.
function releaseSummary(body) {
  return String(body || "").slice(0, 4096)
    .replace(/\r\n?/g, "\n")
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]*[-*+][ \t]+/gm, "• ")
    .replace(/\[([^\]\n]{1,200})\]\(https?:\/\/[^)\n]+\)/gi, "$1")
    .replace(/\*\*([^\n*]+)\*\*|`([^`\n]+)`/g, "$1$2")
    .replace(/\n{3,}/g, "\n\n").trim().slice(0, 900);
}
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
  const name = assetName(version, portable);
  const item = info.assets?.find((a) => a.name === name);
  const asset =
    item && /^sha256:[a-f0-9]{64}$/.test(item.digest) && validSize(item.size)
      ? { name, size: item.size, digest: item.digest }
      : null;
  const signed = info.assets?.some(
    (a) => a.name === name + ".sig" && a.size === 64,
  );
  return {
    version,
    signed,
    tag: info.tag_name,
    notes: releaseSummary(info.body),
    asset,
  };
}
class UpdateCheckError extends Error {}

async function checksums(response) {
  if (!response.ok || !response.body) throw Error("missing manifest");
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > 16384) throw Error("oversized manifest");
    chunks.push(chunk);
  }
  const files = new Map();
  for (const row of Buffer.concat(chunks).toString("utf8").split(/\r?\n/)) {
    if (!row) continue;
    const match = /^([a-f0-9]{64})  ([\w.-]+)$/.exec(row);
    if (!match || files.has(match[2])) throw Error("invalid manifest");
    files.set(match[2], "sha256:" + match[1]);
  }
  return files;
}

// Resolve latest once. Never follow a tag URL or a file path supplied by the manifest.
async function lookupReleasePage(current, portable, request, policy) {
  const deadline=Date.now()+24000;
  async function stage(name,work) {
    for(let attempt=1;attempt<=3;attempt++){
      const start=Date.now(),remaining=deadline-start;
      const ctl=new AbortController();
      const timer=setTimeout(()=>ctl.abort(new Error("timeout")),Math.max(1,Math.min(policy.attemptMs??6500,remaining)));
      let status=0;
      try{
        if(remaining<=0)throw Error("deadline");
        const result=await work(async (url,options)=>{
          const res=await request(url,{...options,signal:ctl.signal});
          status=res.status;
          if(status>=400){await res.body?.cancel();throw Error("HTTP")}
          return res;
        });
        policy.trace?.({stage:name,attempt,status,elapsedMs:Date.now()-start});
        return result;
      }catch(err){
        const timeout=ctl.signal.aborted||err.name==="TimeoutError"||remaining<=0;
        const transient=timeout||[408,500,502,503,504].includes(status)||err instanceof TypeError||
          ["ECONNRESET","ETIMEDOUT","EAI_AGAIN"].includes(err.code);
        const diagnostic={stage:name,attempt,status,elapsedMs:Date.now()-start,
          reason:timeout?"timeout":status>=400?"HTTP "+status:transient?"network":"invalid"};
        const delay=(policy.backoffMs??240)*2**(attempt-1)+Math.floor(Math.random()*75);
        const retry=attempt<3&&transient&&Date.now()+delay<deadline;
        policy.trace?.({...diagnostic,backoffMs:retry?delay:0});
        if(!retry)throw Object.assign(Error("release lookup failed"),{diagnostic});
        await new Promise(resolve=>setTimeout(resolve,delay));
      }finally{clearTimeout(timer)}
    }
  }
  const r = await stage("tag",get=>get(repo + "/latest", { redirect: "manual" }));
  await r.body?.cancel();
  const url = r.headers.get("location") || "";
  const prefix = repo + "/tag/";
  const tag = url.slice(prefix.length);
  if (
    ![301, 302, 303, 307, 308].includes(r.status) ||
    !url.startsWith(prefix) ||
    !stable.test(tag)
  )
    throw Error("invalid release tag");
  const update = select({ tag_name: tag, assets: [] }, current, portable);
  if (!update) return null;
  const base = repo + "/download/" + tag + "/";
  const name = assetName(update.version, portable);
  const files = await stage("manifest",async get=>checksums(await get(base + "SHA256SUMS.txt")));
  const digest = files.get(name);
  if (!digest || !files.has(name + ".sig")) throw Error("incomplete manifest");
  const head = await stage("asset",get=>get(base + name, { method: "HEAD" }));
  const rawSize = head.headers.get("content-length") || "";
  const size = Number(rawSize);
  if (!head.ok || !/^[1-9]\d*$/.test(rawSize) || !validSize(size))
    throw Error("invalid package size");
  // As with the API, signed denotes a listed signature. upgrade() still verifies
  // its bytes with the embedded key before requesting any executable content.
  return {
    ...update,
    signed: true,
    asset: { name, size, digest },
    notes:
      "通过 GitHub 正式发布页发现更新。下载前将验证发布签名，下载后将核对文件大小和 SHA-256。",
  };
}

function retryHint(headers) {
  const now = Date.now();
  const after = Number(headers.get("retry-after"));
  const reset = Number(headers.get("x-ratelimit-reset")) * 1000;
  const at = after > 0 ? now + after * 1000 : reset;
  if (!(at > now && at <= now + 86400000)) return "请稍后重试";
  return (
    "请在本地时间 " +
    new Date(at).toLocaleTimeString("zh-CN", { hour12: false }) +
    " 后重试"
  );
}

async function lookup(current, portable, request = fetch, policy={}) {
  let r;
  try {
    r = await request(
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
  } catch {
    // A transport failure may be specific to api.github.com.
  }
  if (r?.ok) {
    try {return select(await r.json(),current,portable)}
    catch(err){if(!(err instanceof TypeError || err.name==="TimeoutError" || err.name==="AbortError"))throw err;r=undefined}
  }
  await r?.body?.cancel().catch(()=>{});
  const limited =
    r?.status === 429 ||
    (r?.status === 403 &&
      (r.headers.get("x-ratelimit-remaining") === "0" ||
        r.headers.has("retry-after")));
  if (r?.status === 404) throw new UpdateCheckError("暂未找到公开正式版");
  if (r && !limited && r.status < 500)
    throw new UpdateCheckError("GitHub 版本检查失败（HTTP " + r.status + "）");
  try {
    return await lookupReleasePage(current, portable, request,policy);
  } catch (err) {
    const d=err.diagnostic||{stage:"release",reason:"invalid",attempt:1};
    const where={tag:"发布地址",manifest:"校验清单",asset:"安装文件",release:"发布信息"}[d.stage];
    const why={network:"网络连接中断",timeout:"请求超时",invalid:"内容无效"}[d.reason]||d.reason;
    const msg=limited?"GitHub API 已限流。"+retryHint(r.headers):"GitHub 版本接口不可用";
    throw Object.assign(new UpdateCheckError(msg+"。备用入口的"+where+"检查失败（"+why+"，已尝试 "+d.attempt+" 次）。"),
      {diagnostic:{...d,apiStatus:r?.status??0}});
  }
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
async function verifyCachedAsset(file, asset, signal) {
  try {
    const stat = await fs.lstat(file);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size !== asset.size) return false;
    const hash = createHash("sha256");
    let total = 0;
    const stream = createReadStream(file);
    for await (const chunk of stream) {
      signal?.throwIfAborted();
      total += chunk.length;
      if (total > asset.size) return false;
      hash.update(chunk);
    }
    return total === asset.size && "sha256:" + hash.digest("hex") === asset.digest;
  } catch {
    return false;
  }
}
async function persistVerifiedCache(cacheDir, file, asset) {
  if (!cacheDir) return;
  try {
    await fs.mkdir(cacheDir, { recursive: true });
    const cached = path.join(cacheDir, asset.name);
    const tmp = path.join(cacheDir, asset.name + "." + randomUUID() + ".tmp");
    await fs.copyFile(file, tmp, fs.constants.COPYFILE_EXCL);
    await fs.rename(tmp, cached);
    // Keep only the latest verified installer in cache to bound disk usage.
    for (const item of await fs.readdir(cacheDir, { withFileTypes: true })) {
      if (item.name === asset.name) continue;
      if (/^Kivo-(Setup|Portable)-.+\.exe(?:\..+\.tmp)?$/.test(item.name)) {
        await fs.rm(path.join(cacheDir, item.name), { force: true }).catch(() => {});
      }
    }
  } catch {
    /* cache persistence is best-effort and never blocks installation */
  }
}
async function upgrade(
  update,
  {
    dir,
    cacheDir,
    key,
    signal,
    probe,
    install,
    publish,
    request = fetch,
    shouldAllowOfflineCloud = () => false,
    onWaitAbort,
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
    const cachedFile = cacheDir ? path.join(cacheDir, a.name) : null;
    const hit = cachedFile ? await verifyCachedAsset(cachedFile, a, signal) : false;
    if (hit && cachedFile) {
      await fs.copyFile(cachedFile, target, fs.constants.COPYFILE_EXCL);
      send("downloading", "已复用本地已校验更新包，跳过重复下载", {
        bytes: a.size,
        total: a.size,
        speed: 0,
        cached: true,
      });
    } else {
      if (cachedFile) await fs.rm(cachedFile, { force: true }).catch(() => {});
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
      await persistVerifiedCache(cacheDir, target, a);
    }
    signal.throwIfAborted();
    let seconds = 10;
    for (;;) {
      const allowOfflineCloud = Boolean(shouldAllowOfflineCloud());
      const probeOpts = allowOfflineCloud ? { allowOfflineCloud: true } : undefined;
      const reason = probeOpts ? await probe(probeOpts) : await probe();
      signal.throwIfAborted();
      if (reason) {
        const canBypassOffline =
          typeof reason === "string" &&
          (reason.includes("关联控制面连接中断") ||
            reason.includes("等待执行设备重新连接") ||
            reason.includes("执行设备已离线"));
        send("waiting", reason, { canBypassOffline });
        seconds = 10;
        if (onWaitAbort) {
          await new Promise((resolve, reject) => {
            const onAbort = () => {
              onWaitAbort(null);
              reject(signal.reason || Object.assign(Error("Aborted"), { name: "AbortError" }));
            };
            const timer = setTimeout(() => {
              signal.removeEventListener("abort", onAbort);
              onWaitAbort(null);
              resolve();
            }, 3000);
            signal.addEventListener("abort", onAbort, { once: true });
            onWaitAbort(() => {
              clearTimeout(timer);
              signal.removeEventListener("abort", onAbort);
              onWaitAbort(null);
              resolve();
            });
          });
        } else {
          await pause(3000);
        }
      } else if (seconds > 0) {
        send("countdown", "更新已就绪", { seconds: seconds-- });
        await pause(1000);
      } else {
        send("installing", "正在安全退出并安装更新");
        const busy = probeOpts ? await install(target, update, probeOpts) : await install(target, update);
        if (!busy) {
          handedOff = true;
          return;
        }
        const canBypassOffline =
          typeof busy === "string" &&
          (busy.includes("关联控制面连接中断") ||
            busy.includes("等待执行设备重新连接") ||
            busy.includes("执行设备已离线"));
        send("waiting", busy, { canBypassOffline });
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
    allowOfflineCloud = false,
    wakeWaiting = null,
    state = { phase: "idle", message: "" },
    offerWaiters = new Map();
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
        else if (failed === null && expected === require("../package.json").version) {
          // Upgrade succeeded: reclaim cached installer space automatically.
          await fs
            .rm(path.join(app.getPath("userData"), "updates-cache"), {
              recursive: true,
              force: true,
            })
            .catch(() => {});
        }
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
    allowOfflineCloud = false;
    wakeWaiting = null;
    try {
      const key = await fs.readFile(path.join(__dirname, "release-public.pem"));
      await upgrade(update, {
        key,
        signal: controller.signal,
        publish,
        probe,
        install,
        shouldAllowOfflineCloud: () => allowOfflineCloud,
        onWaitAbort: (fn) => {
          wakeWaiting = fn;
        },
        dir: path.join(app.getPath("userData"), "updates"),
        cacheDir: path.join(app.getPath("userData"), "updates-cache"),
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
      allowOfflineCloud = false;
      wakeWaiting = null;
    }
  }
  function clearOffers() {
    for (const entry of offerWaiters.values()) {
      if (entry && entry.timer) clearTimeout(entry.timer);
    }
    offerWaiters.clear();
  }
  async function settleOffer(offerId, decision) {
    const entry = offerWaiters.get(offerId);
    if (!entry) {
      if (state.phase === "offer") {
        publish({ phase: "idle", message: "" });
      }
      return "";
    }
    if (entry.timer) clearTimeout(entry.timer);
    offerWaiters.delete(offerId);
    const { update, canDownload } = entry;
    if (decision === "later" || !decision) {
      save({ later: Date.now() + 86400000 });
      publish({ phase: "idle", message: "已推迟一天" });
      return "已推迟一天";
    }
    if (decision === "skip") {
      save({ skip: update.version });
      publish({ phase: "idle", message: "已跳过 " + update.version });
      return "已跳过 " + update.version;
    }
    if (!canDownload) {
      await shell.openExternal(repo + "/tag/" + update.tag);
      publish({ phase: "idle", message: "已打开 GitHub 发布页" });
      return "已打开 GitHub 发布页";
    }
    void run(update);
    return "正在准备更新";
  }
  const check = async (manual) => {
    if (busy || controller) return "正在检查或下载更新";
    if (!manual && prefs().enabled === false) return "";
    busy = true;
    try {
      const update = await lookup(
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
      clearOffers();
      const offerId = randomUUID();
      const timer = setTimeout(() => {
        if (offerWaiters.has(offerId)) void settleOffer(offerId, "later");
      }, 120000);
      if (typeof timer.unref === "function") timer.unref();
      offerWaiters.set(offerId, { update, canDownload, timer });
      publish({
        phase: "offer",
        message: "发现新版本",
        version: update.version,
        offerId,
        notes: update.notes || "暂无发布说明",
        canDownload,
      });
      return "发现新版本 v" + update.version;
    } catch (e) {
      return e instanceof UpdateCheckError
        ? e.message
        : "检查更新失败，请稍后重试";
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
    if(action==="release"){
      await shell.openExternal(repo+"/latest");
      return {enabled:prefs().enabled!==false,message:"已打开 GitHub 发布页"};
    }
    if (action && typeof action === "object" && action.decision && action.offerId) {
      const decisionMsg = await settleOffer(action.offerId, action.decision);
      return { enabled: prefs().enabled !== false, last: prefs().last, message: decisionMsg || state.message, state };
    }
    if (typeof action === "boolean") save({ enabled: action });
    if (action === "install-offline" && state.phase === "waiting" && controller) {
      allowOfflineCloud = true;
      wakeWaiting?.();
    }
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
  lookup,
  offer,
  download,
  register,
  canInstall,
  upgrade,
};
