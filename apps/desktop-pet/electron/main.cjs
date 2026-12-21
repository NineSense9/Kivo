const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, Notification, screen, shell, Tray } = require("electron");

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
let consoleWin = null;
let tray = null;
let popHiddenAt = 0;
let cursorTimer = null;
let isQuitting = false;
const managedChildren = [];

function isPortOpen(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const sock = net.createConnection({ port, host });
    const done = (open) => {
      sock.destroy();
      resolve(open);
    };
    sock.setTimeout(400);
    sock.once("connect", () => done(true));
    sock.once("timeout", () => done(false));
    sock.once("error", () => done(false));
  });
}

function spawnHiddenNode(scriptRel, extraEnv = {}) {
  const script = path.join(ROOT_DIR, scriptRel);
  if (!fs.existsSync(script)) return null;
  const child = spawn(process.execPath, [script], {
    cwd: ROOT_DIR,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", ...extraEnv },
    stdio: "ignore",
    windowsHide: true,
  });
  managedChildren.push(child);
  child.on("exit", () => {
    const i = managedChildren.indexOf(child);
    if (i >= 0) managedChildren.splice(i, 1);
  });
  return child;
}

async function ensureBackendServices() {
  if (!(app.isPackaged || process.argv.includes("--standalone") || process.env.KIVO_STANDALONE === "1")) return;
  const cloudUp = await isPortOpen(4730);
  if (!cloudUp) {
    spawnHiddenNode("packages/cloud-server/dist/src/cli.js");
    await new Promise((r) => setTimeout(r, 450));
  }
  const daemonUp = await isPortOpen(4720);
  if (!daemonUp) {
    spawnHiddenNode("packages/local-daemon/dist/src/cli.js", {
      KIVO_DEFAULT_CLOUD_URL: "ws://127.0.0.1:4730/ws/node",
    });
  }
}

function stopManagedServices() {
  for (const child of managedChildren.splice(0)) {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  }
}

function appIconPath() {
  if (fs.existsSync(ICON_ICO)) return ICON_ICO;
  if (fs.existsSync(ICON_PNG)) return ICON_PNG;
  return undefined;
}

function createTray() {
  const iconFile = appIconPath();
  if (!iconFile || tray) return;
  const img = nativeImage.createFromPath(iconFile);
  if (img.isEmpty()) return;
  tray = new Tray(img);
  tray.setToolTip("Kivo · Agent Studio");
  const buildMenu = () =>
    Menu.buildFromTemplate([
      { label: "打开 Agent 工作室", click: () => openConsole("/") },
      { label: "呼叫 Kivo (Alt+K)", click: () => togglePopover(true) },
      {
        label: petWin?.isVisible() ? "隐藏桌宠" : "显示桌宠",
        click: () => (petWin?.isVisible() ? petWin.hide() : petWin?.show()),
      },
      { type: "separator" },
      { label: "偏好设置", click: () => openConsole("/settings") },
      { type: "separator" },
      { label: "退出 Kivo", click: () => app.quit() },
    ]);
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

  cursorTimer = setInterval(() => {
    if (!petWin || petWin.isDestroyed()) return;
    const c = screen.getCursorScreenPoint();
    const b = petWin.getBounds();
    const cx = b.x + b.width / 2;
    const cy = b.y + b.height - 70;
    const nx = Math.max(-1, Math.min(1, (c.x - cx) / 420));
    const ny = Math.max(-1, Math.min(1, (c.y - cy) / 420));
    petWin.webContents.send("kivo:cursor", { x: Math.round(nx * 100) / 100, y: Math.round(ny * 100) / 100 });
  }, 60);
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

function togglePopover(withCall = false) {
  if (!popWin || popWin.isDestroyed()) createPopover();
  if (popWin.isVisible() && !withCall) {
    popWin.hide();
    return;
  }
  if (!withCall && Date.now() - popHiddenAt < 250) return;
  positionPopover();
  popWin.show();
  popWin.focus();
  if (withCall) popWin.webContents.send("kivo:start-call");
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
    { label: "退出 Kivo", click: () => app.quit() },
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
    await ensureBackendServices();
    createTray();
    createPet();
    createPopover();
    try {
      globalShortcut.register("Alt+K", () => togglePopover(false));
    } catch {
      /* ignore if hotkey is claimed by another app */
    }
    if (app.isPackaged || process.argv.includes("--console") || process.env.KIVO_OPEN_CONSOLE === "1") openConsole("/");

    require("./history.cjs").registerHistory({app,dialog,ipcMain,window:()=>consoleWin,ui:path.resolve(UI_FILE)});
    require("./updates.cjs").register({app,dialog,ipcMain,shell,readState,writeState,window:()=>consoleWin,ui:path.resolve(UI_FILE)});
    ipcMain.on("kivo:pet-click", () => togglePopover(false));
    ipcMain.on("kivo:pet-menu", () => showPetMenu());
    ipcMain.on("kivo:open-call", () => togglePopover(true));
    ipcMain.on("kivo:hide-popover", () => popWin?.hide());
    ipcMain.on("kivo:open-console", (_e, route) => {
      popWin?.hide();
      openConsole(route);
    });
    ipcMain.on("kivo:click-through", (e, through) => {
      const win = BrowserWindow.fromWebContents(e.sender);
      win?.setIgnoreMouseEvents(Boolean(through), { forward: true });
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
      };
    });
    ipcMain.handle("kivo:set-desktop-prefs", (_e, patch) => {
      const cur = readState().prefs || { closeToTray: true };
      const next = { ...cur, ...(patch || {}) };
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

  app.on("before-quit", () => {
    isQuitting = true;
    try {
      globalShortcut.unregisterAll();
    } catch {
      /* ignore */
    }
    if (cursorTimer) clearInterval(cursorTimer);
    stopManagedServices();
    if (tray) {
      tray.destroy();
      tray = null;
    }
  });
}
