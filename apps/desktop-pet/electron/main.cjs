const fs = require("node:fs");
const path = require("node:path");
const { app, BrowserWindow, ipcMain, Menu, screen } = require("electron");

const UI_FILE = path.join(__dirname, "..", "public", "index.html");
const PRELOAD = path.join(__dirname, "preload.cjs");
const PET_SIZE = { width: 220, height: 230 };
const POPOVER_SIZE = { width: 380, height: 600 };
const MARGIN = 16;

let petWin = null;
let popWin = null;
let consoleWin = null;
let popHiddenAt = 0;
let cursorTimer = null;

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
    show: false,
    webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false },
  });
  load(consoleWin, route);
  consoleWin.once("ready-to-show", () => consoleWin.show());
  consoleWin.on("close", () => {
    if (consoleWin && !consoleWin.isMaximized()) writeState({ console: consoleWin.getBounds() });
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

  app.whenReady().then(() => {
    createPet();
    createPopover();
    if (process.argv.includes("--console") || process.env.KIVO_OPEN_CONSOLE === "1") openConsole("/");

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
    if (cursorTimer) clearInterval(cursorTimer);
  });
}
