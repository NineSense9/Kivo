const {targetDisplay} = require("./cua-overlay.cjs");
const { pathToFileURL } = require("node:url");
const fs = require("node:fs");
const { createServices } = require("./resident.cjs");
const path = require("node:path");
const { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, Notification, powerMonitor, screen, shell, Tray } = require("electron");

const ROOT_DIR = app.isPackaged
  ? path.join(process.resourcesPath, "runtime")
  : path.resolve(__dirname, "..", "..", "..");
const UI_FILE = path.join(__dirname, "..", "public", "index.html");
const PRELOAD = path.join(__dirname, "preload.cjs");
const ICON_ICO = path.join(__dirname, "..", "assets", "kivo.ico");
const ICON_PNG = path.join(__dirname, "..", "assets", "kivo.png");
const PET_SIZE = { width: 220, height: 230 };
const POPOVER_SIZE = { width: 380, height: 600 };
const MARGIN = 16;

let petWin = null;
let popWin = null;
let cuaOverlayWin = null;
let consoleWin = null;
let tray = null;
let popHiddenAt = 0;
let cursorTimer = null;
let onBatteryPower = false;
let petAutoUnthrough = false;
let petRendererInteractive = false;
let currentQuickHotkey = "CommandOrControl+Alt+K";
let quickHotkeyRegistered = false;
let quickHotkeyConflict = false;
let isQuitting = false;
let services, forceStop = false, pendingQuit = false, commandPending = false;
const skillJobs = new Map();
const keeping = () => !!services && readState().keepServices === true;
async function probeUpdate(opts) {
  if (!services || pendingQuit || isQuitting || commandPending) return "等待后台服务就绪";
  try { return await services.updateGuard(false, opts); }
  catch { return "暂时无法确认后台任务状态，等待重连"; }
}
async function installUpdate(file,update,opts) {
  if (!services || pendingQuit || isQuitting || commandPending) return "等待后台服务就绪";
  commandPending=true;
  let helper,stopping=false;
  try {
    helper=await require("./update-runner.cjs").prepare(file,update);
    stopping=true;
    const reason=await services.updateGuard(true, opts);
    if(reason) {
      stopping=false;
      await helper.cancel();
      return reason;
    }
    await helper.commit();
    isQuitting=true;
    app.quit();
    return null;
  } catch (e) {
    if (helper) await helper.cancel().catch(()=>{});
    if (stopping) await services.start().catch(()=>{});
    throw e;
  } finally {
    commandPending=false;
  }
}
function exitItems() {
  return [
    ...(services ? [{ label: "派发记录与后台", click: () => openConsole("/deliveries") }] : []),
    { label: keeping() ? "退出 Kivo（后台继续运行）" : "退出 Kivo", click: () => app.quit() },
    ...(keeping() ? [{ label: "退出并停止后台", click: () => { forceStop = true; app.quit(); } }] : []),
  ];
}

async function ensureBackendServices() {
  if (!(app.isPackaged || process.argv.includes("--standalone") || process.env.KIVO_STANDALONE === "1")) return;
  services = createServices({
    root: ROOT_DIR, profile: app.getPath("userData"), version: app.getVersion(),
    script: app.isPackaged ? path.join(ROOT_DIR, "resident.cjs") : path.join(__dirname, "resident.cjs"),
  });
  // The console can display and retry a failed startup.
  await services.start().catch(() => {});
}

function isConsole(e) {
  return !!consoleWin && !consoleWin.isDestroyed() && e.sender === consoleWin.webContents &&
    e.senderFrame === e.sender.mainFrame && e.sender.getURL().split("#")[0] === pathToFileURL(UI_FILE).href;
}

let rendererConfirmReady = false;
const pendingConfirms = new Map();

function confirmInConsole(opts = {}) {
  const title = opts.title || "Kivo";
  const message = opts.message || "";
  const detail = opts.detail || "";
  const confirmLabel = opts.confirmLabel || "确认";
  const cancelLabel = opts.cancelLabel || "取消";
  const alertOnly = Boolean(opts.alertOnly);
  const tone = opts.tone || "info";

  if (
    rendererConfirmReady &&
    consoleWin &&
    !consoleWin.isDestroyed() &&
    !consoleWin.webContents.isDestroyed() &&
    !consoleWin.webContents.isLoading()
  ) {
    if (!consoleWin.isVisible()) consoleWin.show();
    const id = require("node:crypto").randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (pendingConfirms.delete(id)) resolve(false);
      }, 120000);
      pendingConfirms.set(id, (ok) => {
        clearTimeout(timer);
        resolve(Boolean(ok));
      });
      consoleWin.webContents.send("kivo:confirm-request", {
        id,
        title,
        message,
        detail,
        confirmLabel,
        cancelLabel,
        tone,
        alertOnly,
      });
    });
  }

  // Headless / destroyed-window emergency fallback only
  return dialog
    .showMessageBox(consoleWin, {
      title: "Kivo",
      type: tone === "warn" || tone === "danger" ? "warning" : "question",
      buttons: alertOnly ? [confirmLabel] : [cancelLabel, confirmLabel],
      defaultId: 0,
      cancelId: 0,
      message,
      detail,
    })
    .then(({ response }) => (alertOnly ? true : response === 1));
}

async function serviceControl(e, action, keep) {
  if (!isConsole(e)) throw Error("仅本机控制台可管理后台");
  if (!services) return { supported: false };
  if (!["start","status","stop","keep","restart"].includes(action)) throw Error("无效操作");
  if (action !== "status") {
    if (commandPending || pendingQuit) throw Error("已有操作正在进行");
    commandPending = true;
    try {
      let allow = true;
      if (action === "stop" || action === "restart" || (action === "keep" && keep === true)) {
        const enable = action === "keep";
        const verb = enable ? "允许常驻" : action === "restart" ? "重启后台" : "停止后台";
        allow = await confirmInConsole({
          title: "Kivo · 后台服务",
          message: enable ? "允许退出 Kivo 后继续接收任务？" : `${verb}将断开本机的托管服务。`,
          detail: enable
            ? "仅在本次登录期间运行。后续退出也沿用此选项，审批和设备权限继续生效。"
            : "已启动的 Agent 可能继续工作，未确认的派发请先核实。其他程序启动的服务不受影响。",
          confirmLabel: verb,
          cancelLabel: "取消",
          tone: enable ? "info" : "warn",
        });
      }
      if (allow) {
        if (action === "keep") {
          if (typeof keep !== "boolean") throw Error("无效设置");
          writeState({keepServices:keep});
          if (keeping() !== keep) throw Error("无法保存设置");
        }
        if (action === "stop" || action === "restart") await services.stop();
        if (action === "start" || action === "restart") await services.start();
      }
    } finally { commandPending = false; }
  }
  const state = await services.status();
  return { ...state, supported:true, keep:keeping(), versionMismatch:state.active && state.version!==app.getVersion() };
}

function appIconPath() {
  if (fs.existsSync(ICON_ICO)) return ICON_ICO;
  if (fs.existsSync(ICON_PNG)) return ICON_PNG;
  return undefined;
}

function formatHotkeyLabel(accel) {
  if (!accel) return "已关闭";
  return String(accel)
    .replace(/CommandOrControl/gi, process.platform === "darwin" ? "Cmd" : "Ctrl")
    .replace(/\+/g, "+");
}

function registerQuickHotkey(nextSpec) {
  if (currentQuickHotkey && quickHotkeyRegistered) {
    try {
      globalShortcut.unregister(currentQuickHotkey);
    } catch {
      /* ignore */
    }
  }
  const spec = typeof nextSpec === "string" ? nextSpec.trim() : "CommandOrControl+Alt+K";
  currentQuickHotkey = spec;
  quickHotkeyRegistered = false;
  quickHotkeyConflict = false;
  if (!spec) return { quickHotkey: "", quickHotkeyRegistered: false, quickHotkeyConflict: false };
  try {
    const ok = globalShortcut.register(spec, () => togglePopover("quick"));
    quickHotkeyRegistered = Boolean(ok);
    quickHotkeyConflict = !ok;
  } catch {
    quickHotkeyRegistered = false;
    quickHotkeyConflict = true;
  }
  return {
    quickHotkey: currentQuickHotkey,
    quickHotkeyRegistered,
    quickHotkeyConflict,
  };
}

function createTray() {
  const iconFile = appIconPath();
  if (!iconFile || tray) return;
  const img = nativeImage.createFromPath(iconFile);
  if (img.isEmpty()) return;
  tray = new Tray(img);
  tray.setToolTip("Kivo · Agent Studio");
  const buildMenu = () => {
    const hk = currentQuickHotkey ? ` (${formatHotkeyLabel(currentQuickHotkey)})` : "";
    return Menu.buildFromTemplate([
      { label: "打开 Agent 工作室", click: () => openConsole("/") },
      { label: `快捷派发${hk}`, click: () => togglePopover("quick") },
      { label: "呼叫 Kivo", click: () => togglePopover(true) },
      {
        label: petWin?.isVisible() ? "隐藏桌宠" : "显示桌宠",
        click: () => (petWin?.isVisible() ? petWin.hide() : petWin?.show()),
      },
      { type: "separator" },
      { label: "偏好设置", click: () => openConsole("/settings") },
      { type: "separator" },
      ...exitItems(),
    ]);
  };
  tray.on("click", () => openConsole("/"));
  tray.on("right-click", () => tray.popUpContextMenu(buildMenu()));
}

const statePath = () => path.join(app.getPath("userData"), "kivo-window-state.json");

function readState() {
  try {
    return JSON.parse(fs.readFileSync(statePath(), "utf8"));
  } catch {
    return {};
  }
}

function writeState(patch) {
  try {
    fs.writeFileSync(statePath(), JSON.stringify({ ...readState(), ...patch }));
  } catch {
    /* ignore */
  }
}

function load(win, hash) {
  if (process.env.KIVO_UI_URL) {
    win.loadURL(`${process.env.KIVO_UI_URL}#${hash}`);
  } else {
    win.loadFile(UI_FILE, { hash });
  }
}

function scheduleCursorTracking() {
  if (cursorTimer) clearInterval(cursorTimer);
  const intervalMs = onBatteryPower ? 250 : 60; // 4 Hz on battery vs ~16 Hz on AC
  cursorTimer = setInterval(() => {
    if (!petWin || petWin.isDestroyed() || !petWin.isVisible()) return;
    const c = screen.getCursorScreenPoint();
    const b = petWin.getBounds();
    // Auto-disable click-through whenever cursor enters the pet's visible body silhouette
    // so dragging files from Windows Explorer onto the pet triggers OLE DragEnter reliably.
    const inSilhouette =
      c.x >= b.x + 26 &&
      c.x <= b.x + b.width - 26 &&
      c.y >= b.y + 34 &&
      c.y <= b.y + b.height - 10;
    if (inSilhouette && !petAutoUnthrough && !petRendererInteractive) {
      petAutoUnthrough = true;
      petWin.setIgnoreMouseEvents(false);
    } else if (!inSilhouette && petAutoUnthrough && !petRendererInteractive) {
      petAutoUnthrough = false;
      petWin.setIgnoreMouseEvents(true, { forward: true });
    }
    const cx = b.x + b.width / 2;
    const cy = b.y + b.height - 70;
    const nx = Math.max(-1, Math.min(1, (c.x - cx) / 420));
    const ny = Math.max(-1, Math.min(1, (c.y - cy) / 420));
    petWin.webContents.send("kivo:cursor", { x: Math.round(nx * 100) / 100, y: Math.round(ny * 100) / 100 });
  }, intervalMs);
}

function createPet() {
  const { workArea } = screen.getPrimaryDisplay();
  const saved = readState().pet;
  const x = saved?.x ?? workArea.x + workArea.width - PET_SIZE.width - MARGIN;
  const y = saved?.y ?? workArea.y + workArea.height - PET_SIZE.height - MARGIN;

  petWin = new BrowserWindow({
    ...PET_SIZE,
    x,
    y,
    frame: false,
    transparent: true,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    focusable: true,
    backgroundColor: "#00000000",
    webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  petWin.setAlwaysOnTop(true, "floating");
  petWin.setIgnoreMouseEvents(true, { forward: true });
  load(petWin, "/pet");
  scheduleCursorTracking();
}

function createCuaOverlay() {
  if (cuaOverlayWin && !cuaOverlayWin.isDestroyed()) return;
  const bounds = screen.getPrimaryDisplay().bounds;
  cuaOverlayWin = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    focusable: false,
    title: "Kivo CUA Overlay",
    backgroundColor: "#00000000",
    webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  cuaOverlayWin.setAlwaysOnTop(true, "screen-saver");
  cuaOverlayWin.setIgnoreMouseEvents(true, { forward: true });
  load(cuaOverlayWin, "/cua-overlay");
  cuaOverlayWin.on("closed", () => {
    cuaOverlayWin = null;
  });
}

function createPopover() {
  popWin = new BrowserWindow({
    ...POPOVER_SIZE,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    backgroundColor: "#00000000",
    webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false },
  });
  popWin.setAlwaysOnTop(true, "pop-up-menu");
  load(popWin, "/popover");
  popWin.on("blur", () => {
    if (popWin && popWin.isVisible()) {
      popWin.hide();
      popHiddenAt = Date.now();
    }
  });
}

function positionPopover() {
  if (!petWin || !popWin) return;
  const pet = petWin.getBounds();
  const display = screen.getDisplayMatching(pet).workArea;
  let x = pet.x + pet.width - POPOVER_SIZE.width;
  let y = pet.y - POPOVER_SIZE.height + 40;
  if (y < display.y) y = pet.y + pet.height - 40;
  x = Math.max(display.x + 8, Math.min(x, display.x + display.width - POPOVER_SIZE.width - 8));
  y = Math.max(display.y + 8, Math.min(y, display.y + display.height - POPOVER_SIZE.height - 8));
  popWin.setBounds({ x, y, ...POPOVER_SIZE });
}

function togglePopover(mode = false) {
  if (!popWin || popWin.isDestroyed()) createPopover();
  const wantCall = mode === true || mode === "call";
  const wantQuick = mode === "quick";
  if (popWin.isVisible() && !wantCall && !wantQuick) {
    popWin.hide();
    return;
  }
  if (!wantCall && !wantQuick && Date.now() - popHiddenAt < 250) return;
  positionPopover();
  popWin.show();
  popWin.focus();
  if (wantCall) popWin.webContents.send("kivo:start-call");
  else if (wantQuick) popWin.webContents.send("kivo:quick-dispatch");
}

function openConsole(route = "/") {
  if (consoleWin && !consoleWin.isDestroyed()) {
    consoleWin.webContents.send("kivo:navigate", route);
    if (consoleWin.isMinimized()) consoleWin.restore();
    consoleWin.show();
    consoleWin.focus();
    return;
  }
  const saved = readState().console;
  consoleWin = new BrowserWindow({
    width: saved?.width ?? 1380,
    height: saved?.height ?? 880,
    x: saved?.x,
    y: saved?.y,
    minWidth: 1080,
    minHeight: 680,
    frame: false,
    backgroundColor: "#0a0d13",
    title: "Kivo · Agent Studio",
    icon: appIconPath(),
    show: false,
    webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false },
  });
  load(consoleWin, route);
  consoleWin.once("ready-to-show", () => {
    consoleWin.show();
    consoleWin.focus();
  });
  consoleWin.on("close", (e) => {
    if (consoleWin && !consoleWin.isMaximized()) writeState({ console: consoleWin.getBounds() });
    const prefs = readState().prefs || { closeToTray: true };
    if (!isQuitting && prefs.closeToTray !== false && tray) {
      e.preventDefault();
      consoleWin.hide();
    }
  });
  consoleWin.on("closed", () => {
    consoleWin = null;
  });
}

function showPetMenu() {
  const menu = Menu.buildFromTemplate([
    { label: "打开 Agent 工作室", click: () => openConsole("/") },
    { label: "呼叫 Kivo", click: () => togglePopover(true) },
    { label: "对话", click: () => openConsole("/chat") },
    { type: "separator" },
    { label: "偏好设置", click: () => openConsole("/settings") },
    { label: "隐藏桌宠", click: () => petWin?.hide() },
    { type: "separator" },
    ...exitItems(),
  ]);
  menu.popup({ window: petWin });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    petWin?.show();
    openConsole("/");
  });

  app.whenReady().then(async () => {
    await require("./skill-hub.cjs").recover().catch(error => console.warn("Skill Hub 恢复待处理", error.message));
    await ensureBackendServices();
    createTray();
    createPet();
    createPopover();
    createCuaOverlay();
    const savedPrefs = readState().prefs || {};
    const initialHotkey =
      typeof savedPrefs.quickHotkey === "string" ? savedPrefs.quickHotkey : "CommandOrControl+Alt+K";
    registerQuickHotkey(initialHotkey);

    // Forward OS power & lid-wake events directly to control plane and daemon for 0s wake reconnect & battery throttling
    const forwardPower = (evName) => {
      if (evName === "on-battery") {
        onBatteryPower = true;
        scheduleCursorTracking();
      } else if (evName === "on-ac") {
        onBatteryPower = false;
        scheduleCursorTracking();
      }
      const cloudPort = Number(process.env.KIVO_CLOUD_PORT ?? 4730);
      const daemonPort = Number(process.env.KIVO_DAEMON_PORT ?? 4720);
      const payload = JSON.stringify({ event: evName });
      fetch(`http://127.0.0.1:${cloudPort}/api/power`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
        signal: AbortSignal.timeout(2000),
      }).catch(() => {
        fetch(`http://127.0.0.1:${daemonPort}/api/power`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: payload,
          signal: AbortSignal.timeout(2000),
        }).catch(() => {});
      });
      for (const win of [consoleWin, popWin, petWin]) {
        if (win && !win.isDestroyed()) {
          win.webContents.send("kivo:power-state", { onBattery: onBatteryPower, event: evName, at: Date.now() });
        }
      }
    };
    try {
      onBatteryPower = typeof powerMonitor?.isOnBatteryPower === "function" ? powerMonitor.isOnBatteryPower() : false;
      if (onBatteryPower) forwardPower("on-battery");
      for (const evName of ["resume", "unlock-screen", "on-battery", "on-ac", "suspend"]) {
        powerMonitor?.on?.(evName, () => forwardPower(evName));
      }
    } catch {
      /* ignore on unsupported environments */
    }
    let shortcut = false;
    const localStops = new Map();
    ipcMain.handle("kivo:cua-hotkey-local", (event, id) => {
      const job = localStops.get(id);
      if (!job || job.sender !== event.sender) return null;
      job.claimed = true;
      return job.receipt;
    });
    const feedback = body => {
      if (Notification.isSupported()) new Notification({title:"Kivo · 桌面急停",body}).show();
    };
    ipcMain.on("kivo:cua-stop-feedback",(event,text)=>{
      if ((event.sender===cuaOverlayWin?.webContents || event.sender===consoleWin?.webContents) && typeof text==="string")
        feedback(text.slice(0,240));
    });
    ipcMain.handle("kivo:cua-shortcut",()=>shortcut);
    try {
      shortcut = globalShortcut.register("CommandOrControl+Alt+S", () => {
        // Revoke locally immediately even when a renderer is blocked or has crashed.
        const port = Number(process.env.KIVO_DAEMON_PORT ?? 4720);
        const receipt = fetch("http://127.0.0.1:"+port+"/api/cua/revoke", {
          method:"POST", signal:AbortSignal.timeout(3500),
          headers:{"Content-Type":"application/json"},
          body:JSON.stringify({reason:"全局热键 Ctrl+Alt+S 急停"}),
        }).then(r => r.ok ? r.json() : null).catch(() => null);
        const target = consoleWin && !consoleWin.isDestroyed() && !consoleWin.webContents.isCrashed()
          ? consoleWin : cuaOverlayWin;
        const id = require("node:crypto").randomUUID();
        const job = { receipt, claimed: false, sender: target && !target.isDestroyed() ? target.webContents : null };
        localStops.set(id, job);
        if (job.sender && !job.sender.isCrashed()) job.sender.send("kivo:cua-hotkey-stop", id);
        setTimeout(async () => {
          localStops.delete(id);
          if (job.claimed) return;
          const result = await receipt;
          const local = Number.isSafeInteger(result?.stopped) ? "本机已停止 " + result.stopped + " 项" : "本机撤权未确认";
          feedback(local + "，关联控制面未响应，远端急停未确认");
        }, 4500);
      });
    } catch { shortcut=false; }
    if (!shortcut) console.warn("Ctrl+Alt+S 未注册，请使用 Kivo 顶栏急停");
    if (app.isPackaged || process.argv.includes("--console") || process.env.KIVO_OPEN_CONSOLE === "1") openConsole("/");

    ipcMain.on("kivo:confirm-ready", (e, ready) => {
      if (consoleWin && !consoleWin.isDestroyed() && e.sender === consoleWin.webContents) {
        rendererConfirmReady = Boolean(ready);
        if (!rendererConfirmReady) {
          for (const [, res] of pendingConfirms) res(false);
          pendingConfirms.clear();
        }
      }
    });
    ipcMain.handle("kivo:confirm-reply", (e, payload) => {
      if (!isConsole(e)) return false;
      const fn = pendingConfirms.get(payload?.id);
      if (fn) {
        pendingConfirms.delete(payload.id);
        fn(Boolean(payload?.confirmed));
      }
      return true;
    });

    require("./history.cjs").registerHistory({app,confirm:confirmInConsole,ipcMain,window:()=>consoleWin,ui:path.resolve(UI_FILE)});
    require("./updates.cjs").register({app,dialog,ipcMain,shell,probe:probeUpdate,install:installUpdate,readState,writeState,window:()=>consoleWin,ui:path.resolve(UI_FILE)});
    ipcMain.handle("kivo:services", serviceControl);
    ipcMain.on("kivo:pet-click", () => togglePopover(false));
    ipcMain.on("kivo:pet-menu", () => showPetMenu());
    ipcMain.on("kivo:open-call", () => togglePopover(true));
    ipcMain.on("kivo:open-quick", () => togglePopover("quick"));
    ipcMain.on("kivo:hide-popover", () => popWin?.hide());
    ipcMain.on("kivo:open-console", (_e, route) => {
      popWin?.hide();
      openConsole(route);
    });
    ipcMain.on("kivo:click-through", (e, through) => {
      const win = BrowserWindow.fromWebContents(e.sender);
      if (win === petWin) {
        petRendererInteractive = !through;
        if (!through) petAutoUnthrough = false;
      }
      win?.setIgnoreMouseEvents(Boolean(through), { forward: true });
    });
    ipcMain.handle("kivo:stat-local-file", async (_e, filePath) => {
      if (typeof filePath !== "string" || !filePath.trim()) return null;
      try {
        const st = await fs.promises.lstat(filePath);
        return {
          exists: true,
          isFile: st.isFile() && !st.isSymbolicLink(),
          bytes: st.size,
          name: path.basename(filePath),
        };
      } catch {
        return null;
      }
    });
    ipcMain.handle("kivo:cua-paint", async (event, id) => {
      const win = cuaOverlayWin;
      if (!win || win.isDestroyed() || event.sender !== win.webContents ||
          !win.isVisible() || win.isMinimized() || !win.isAlwaysOnTop()) return false;
      return services?.confirmCuaPaint(id).catch(() => false) ?? false;
    });
    ipcMain.handle("kivo:cua-overlay-visible", (event, visible, target) => {
      const win=cuaOverlayWin;
      if (!win || win.isDestroyed() || event.sender !== win.webContents) return false;
      if (visible) {
        const bounds=targetDisplay(screen,target);
        const current=win.getBounds();
        if (["x","y","width","height"].some(k=>current[k]!==bounds[k])) win.setBounds(bounds);
        win.setAlwaysOnTop(true, "screen-saver");
        if (!win.isVisible()) win.showInactive();
        return win.isVisible() && !win.isMinimized() && win.isAlwaysOnTop();
      }
      win.setIgnoreMouseEvents(true, { forward: true });
      if (win.isVisible()) win.hide();
      return !win.isVisible();
    });
    ipcMain.on("kivo:pet-drag", (_e, { dx, dy }) => {
      if (!petWin) return;
      const b = petWin.getBounds();
      petWin.setBounds({ ...b, x: Math.round(b.x + dx), y: Math.round(b.y + dy) });
      writeState({ pet: { x: Math.round(b.x + dx), y: Math.round(b.y + dy) } });
      if (popWin?.isVisible()) positionPopover();
    });
    ipcMain.handle("kivo:pick-directory", async (e, defaultPath) => {
      const win = BrowserWindow.fromWebContents(e.sender) || consoleWin || undefined;
      const opts = {
        title: "选择工作目录",
        properties: ["openDirectory", "createDirectory"],
      };
      if (defaultPath && typeof defaultPath === "string" && fs.existsSync(defaultPath)) {
        opts.defaultPath = defaultPath;
      }
      const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      return res.canceled ? null : (res.filePaths[0] ?? null);
    });
    ipcMain.handle("kivo:consumed-key",(event,key)=>
      isConsole(event) && require("./file-clipboard.cjs")(require("electron").clipboard,key));
    ipcMain.handle("kivo:skills", async (event, action, payload) => {
      if (!isConsole(event)) throw Error("仅本机控制台可管理 Skill");
      const hub = require("./skill-hub.cjs");
      if (action === "scan") {
        const jobId = require("node:crypto").randomUUID();
        const controller = new AbortController();
        const job = { controller, done: false, progress: { scannedDirs: 0, discovered: 0, stage: "准备扫描" }, rows: null, error: null };
        skillJobs.set(jobId, job);
        hub.scan(Array.isArray(payload?.roots) ? payload.roots : hub.defaults(), { signal: controller.signal, progress: p => Object.assign(job.progress, p) })
          .then(rows => { job.rows = rows; job.done = true; }, error => { job.error = error; job.done = true; });
        return { jobId };
      }
      if (action === "poll") {
        const job = skillJobs.get(payload?.jobId); if (!job) throw Error("扫描任务不存在或已过期");
        if (!job.done) return { done: false, progress: job.progress };
        skillJobs.delete(payload.jobId);
        if (job.error) throw job.error;
        return { done: true, rows: job.rows, progress: job.progress };
      }
      if (action === "cancel") { const job = skillJobs.get(payload?.jobId); job?.controller.abort(); return { ok: true }; }
      if (action === "drives") return hub.listDrives();
      if (action === "catalog") return hub.catalog();
      if (action === "targets") return hub.installed();
      if (action === "last-receipt") return hub.lastReceipt();
      if (action === "adopt") return hub.adopt(payload);
      if (action === "remove-managed") return hub.removeManaged(payload?.name);
      if (action === "plan") {
        if (!Array.isArray(payload?.skills) || !Array.isArray(payload?.bindings)) throw Error("请先选择 Skill 和目标");
        return hub.plan({ skills: payload.skills, bindings: payload.bindings });
      }
      if (action === "sync") {
        if (!payload?.id || !payload?.expiresAt) throw Error("请重新生成变更预览");
        return hub.sync(payload);
      }
      if (action === "rollback") return hub.rollback(payload?.receipt || payload || {});
      if (action === "diff-skill") return hub.diffSkillFiles(payload);
      if (action === "mcp-scan") return hub.mcpScan();
      if (action === "mcp-preview") return hub.mcpPreview(payload);
      if (action === "mcp-apply") return hub.mcpApply(payload);
      if (action === "mcp-rollback") return hub.mcpRollback();
      if (action === "mcp-kivo-status") return hub.mcpKivoStatus();
      if (action === "mcp-kivo-configure") return hub.mcpKivoConfigure(payload);
      throw Error("无效 Skill 操作");
    });
    ipcMain.handle("kivo:memory", async (event, action, payload) => {
      if (!isConsole(event)) throw Error("仅本机控制台可管理备忘录");
      const store = require("./memory-store.cjs");
      if (action === "get") return store.get();
      if (action === "save") return store.save(payload);
      if (action === "sync") return store.sync(payload);
      if (action === "global-rules-status") return store.globalRulesStatus(payload);
      if (action === "global-rules-preview") return store.globalRulesPreview(payload);
      if (action === "global-rules-apply") return store.globalRulesApply(payload);
      if (action === "global-rules-remove") return store.globalRulesRemove(payload);
      if (action === "global-rules-rollback") return store.globalRulesRollback(payload);
      throw Error("无效备忘录操作");
    });
    ipcMain.handle("kivo:roots",async (event,action,id)=>{
      if(!isConsole(event))throw Error("仅本机桌面可管理授权");
      const {FileRoots}=await import(pathToFileURL(path.join(ROOT_DIR,"packages/local-daemon/dist/src/source-files.js")).href);
      const roots=new FileRoots(path.join(require("node:os").homedir(),".kivo","node-config.json"));
      if(action==="remove")roots.remove(id);
      if(action==="add"){
        const picked=await dialog.showOpenDialog(consoleWin,{title:"选择允许关联设备只读取回的文件夹",properties:["openDirectory"]});
        if(!picked.canceled){
          const dir=picked.filePaths[0];
          const allowed = await confirmInConsole({
            title: "Kivo · 授权共享目录",
            message: "允许已关联设备搜索和只读取回此目录及子目录的文件？",
            detail: dir + "\n请仅选择需要共享的资料目录，切勿选择含凭据或私钥的文件夹。",
            confirmLabel: "允许读取",
            cancelLabel: "取消",
            tone: "warn",
          });
          if(allowed&&isConsole(event)){
            try{await roots.add(dir,roots.localKey()||require("node:crypto").randomBytes(32).toString("base64url"))}
            catch{throw Error("请选择尚未授权的本地普通目录")}
          }
        }
      }
      if(action==="copy"){
        const key=roots.localKey();if(!key)throw Error("请先授权本机目录");
        const clipboard=require("electron").clipboard;
        clipboard.writeText(key);
        setTimeout(()=>require("./file-clipboard.cjs")(clipboard,key),90000).unref();
      }
      return roots.list();
    });
    const {savedFile,savedFolder} = require("./saved-file.cjs");
    const savedRoot = path.join(require("node:os").homedir(),"Downloads","Kivo");
    ipcMain.handle("kivo:saved-folder", async (e, taskId) => {
      if (!isConsole(e)) return false;
      try { return !(await shell.openPath(savedFolder(savedRoot, taskId))); }
      catch { return false; }
    });
    ipcMain.handle("kivo:saved-file", async (e, action, entry) => {
      if (!isConsole(e) || !["open","read"].includes(action)) return false;
      try {
        const file = savedFile(savedRoot,entry);
        return action === "read" ? file.data : !(await shell.openPath(file.path));
      } catch { return false; }
    });
    ipcMain.handle("kivo:open-path", async (_e, targetPath) => {
      if (!targetPath || typeof targetPath !== "string" || !fs.existsSync(targetPath)) return false;
      const err = await shell.openPath(targetPath);
      return !err;
    });
    ipcMain.handle("kivo:get-desktop-prefs", () => {
      const saved = readState().prefs || {};
      let autoStart = false;
      try {
        autoStart = Boolean(app.getLoginItemSettings().openAtLogin);
      } catch {
        autoStart = Boolean(saved.autoStart);
      }
      return {
        autoStart,
        closeToTray: saved.closeToTray !== false,
        quickHotkey: currentQuickHotkey,
        quickHotkeyRegistered,
        quickHotkeyConflict,
        onBattery: onBatteryPower,
      };
    });
    ipcMain.handle("kivo:set-desktop-prefs", (_e, patch) => {
      const cur = readState().prefs || { closeToTray: true };
      const next = { ...cur, ...(patch || {}) };
      if (patch && typeof patch.quickHotkey === "string") {
        registerQuickHotkey(patch.quickHotkey);
        next.quickHotkey = currentQuickHotkey;
      }
      writeState({ prefs: next });
      if (typeof next.autoStart === "boolean") {
        try {
          const isPackaged = app.isPackaged;
          app.setLoginItemSettings({
            openAtLogin: next.autoStart,
            path: process.execPath,
            args: isPackaged ? ["--standalone"] : [__filename, "--standalone"],
          });
        } catch {
          /* ignore on unsupported platforms */
        }
      }
      return {
        autoStart: Boolean(next.autoStart),
        closeToTray: next.closeToTray !== false,
        quickHotkey: currentQuickHotkey,
        quickHotkeyRegistered,
        quickHotkeyConflict,
        onBattery: onBatteryPower,
      };
    });
    ipcMain.on("kivo:notify", (_e, payload) => {
      if (!Notification.isSupported()) return;
      const title = typeof payload?.title === "string" && payload.title.trim() ? payload.title.trim() : "Kivo 提醒";
      const body = typeof payload?.body === "string" ? payload.body.trim() : "";
      const route = typeof payload?.route === "string" && payload.route ? payload.route : "/";
      const n = new Notification({
        title,
        body,
        icon: appIconPath(),
        silent: false,
      });
      n.on("click", () => openConsole(route));
      n.show();
    });
    ipcMain.on("kivo:window", (e, action) => {
      const win = BrowserWindow.fromWebContents(e.sender);
      if (!win) return;
      if (action === "minimize") win.minimize();
      else if (action === "maximize") (win.isMaximized() ? win.unmaximize() : win.maximize());
      else if (action === "close") win.close();
    });
  });

  app.on("window-all-closed", (e) => {
    e.preventDefault?.();
  });

  app.on("before-quit", (e) => {
    if (commandPending && !isQuitting) { e.preventDefault(); return; }
    if (!isQuitting && services && (forceStop || !keeping())) {
      e.preventDefault();
      if (pendingQuit) return;
      pendingQuit = true;
      void services.stop().then(() => {
        isQuitting = true;
        app.quit();
      }).catch(() => {
        pendingQuit = false;
        forceStop = false;
        openConsole("/deliveries");
        void confirmInConsole({
          title: "未能确认后台停止",
          message: "后台服务未能确认停止，请在派发记录页核实当前任务状态。",
          confirmLabel: "我知道了",
          tone: "warn",
          alertOnly: true,
        });
      });
      return;
    }
    isQuitting = true;
    try {
      globalShortcut.unregisterAll();
    } catch {
      /* ignore */
    }
    if (cursorTimer) clearInterval(cursorTimer);
    if (tray) {
      tray.destroy();
      tray = null;
    }
  });
}
