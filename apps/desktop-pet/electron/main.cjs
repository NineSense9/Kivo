const path = require("node:path");
const { app, BrowserWindow, ipcMain, screen } = require("electron");

const COLLAPSED_SIZE = { width: 108, height: 108 };
const EXPANDED_SIZE = { width: 730, height: 760 };
const MARGIN = 18;

let mainWindow = null;

function positionBottomRight(win, width, height) {
  const { workArea } = screen.getPrimaryDisplay();
  const x = Math.round(workArea.x + workArea.width - width - MARGIN);
  const y = Math.round(workArea.y + workArea.height - height - MARGIN);
  win.setBounds({ x, y, width, height }, true);
}

function createFloatingWindow() {
  mainWindow = new BrowserWindow({
    width: COLLAPSED_SIZE.width,
    height: COLLAPSED_SIZE.height,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    hasShadow: false,
    skipTaskbar: false,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  positionBottomRight(mainWindow, COLLAPSED_SIZE.width, COLLAPSED_SIZE.height);
  mainWindow.setAlwaysOnTop(true, "screen-saver");

  const uiUrl = process.env.KIVO_UI_URL || "http://127.0.0.1:4725/?floating=1";
  mainWindow.loadURL(uiUrl);

  ipcMain.on("kivo:set-expanded", (_event, expanded) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (expanded) {
      positionBottomRight(mainWindow, EXPANDED_SIZE.width, EXPANDED_SIZE.height);
    } else {
      positionBottomRight(mainWindow, COLLAPSED_SIZE.width, COLLAPSED_SIZE.height);
    }
  });
}

app.whenReady().then(createFloatingWindow);

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
