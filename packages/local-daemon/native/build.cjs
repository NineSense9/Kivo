const fs = require("node:fs");
const path = require("node:path");

function syncBridgeArtifact(source, target) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
}

function buildNativeArtifacts() {
  if (process.platform !== "win32") return;
  const { execFileSync } = require("node:child_process");
  const fx = path.join(process.env.SystemRoot, "Microsoft.NET/Framework64/v4.0.30319");
  const csc = path.join(fx, "csc.exe");
  const wpf = path.join(fx, "WPF");
  const nativeDist = path.join(__dirname, "dist");
  fs.mkdirSync(nativeDist, { recursive: true });

  execFileSync(
    csc,
    ["/nologo", "/target:exe", "/platform:x64", "/optimize+", "/out:" + path.join(nativeDist, "ReadGuard.exe"), path.join(__dirname, "ReadGuard.cs")],
    { windowsHide: true, stdio: "inherit" },
  );

  execFileSync(
    csc,
    [
      "/nologo",
      "/target:exe",
      "/platform:x64",
      "/optimize+",
      "/r:" + path.join(wpf, "UIAutomationClient.dll"),
      "/r:" + path.join(wpf, "UIAutomationTypes.dll"),
      "/r:" + path.join(wpf, "WindowsBase.dll"),
      "/r:" + path.join(fx, "System.Windows.Forms.dll"),
      "/r:" + path.join(fx, "System.Drawing.dll"),
      "/r:" + path.join(fx, "System.Web.Extensions.dll"),
      "/out:" + path.join(nativeDist, "CuaBridge.exe"),
      path.join(__dirname, "CuaBridge.cs"),
    ],
    { windowsHide: true, stdio: "inherit" },
  );
  syncBridgeArtifact(path.join(nativeDist, "ReadGuard.exe"), path.resolve(__dirname, "../dist/ReadGuard.exe"));
  syncBridgeArtifact(path.join(nativeDist, "CuaBridge.exe"), path.resolve(__dirname, "../dist/CuaBridge.exe"));
}

if (require.main === module) buildNativeArtifacts();

module.exports = { syncBridgeArtifact };
