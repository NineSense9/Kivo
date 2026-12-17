// Dev utility: render Kivo UI routes off-screen and save PNG screenshots.
// Usage: electron electron/capture.cjs <outDir> [route@WxH@waitMs ...]
const fs = require("node:fs");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");

const outDir = process.argv[2] || path.join(process.cwd(), "screenshots");
const specs = process.argv.slice(3);
const UI_FILE = path.join(__dirname, "..", "public", "index.html");

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  for (const spec of specs) {
    const [route, size, waitStr] = spec.split("@");
    const [w, h] = (size || "1440x900").split("x").map(Number);
    const win = new BrowserWindow({
      width: w,
      height: h,
      show: false,
      backgroundColor: route.startsWith("/pet") || route.startsWith("/popover") ? "#1b2230" : "#0a0d13",
      webPreferences: { offscreen: true },
    });
    await win.loadFile(UI_FILE, { hash: route });
    await new Promise((r) => setTimeout(r, Number(waitStr || 3500)));
    const img = await win.webContents.capturePage();
    const name = (route.split("?")[0].replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "") || "overview") + ".png";
    fs.writeFileSync(path.join(outDir, name), img.toPNG());
    console.log("saved", name);
    win.destroy();
  }
  app.quit();
});
