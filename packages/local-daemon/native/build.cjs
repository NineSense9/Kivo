if (process.platform === "win32") {
  const path = require("node:path");
  const { execFileSync } = require("node:child_process");
  require("node:fs").mkdirSync("dist", { recursive: true });
  const fx = path.join(process.env.SystemRoot, "Microsoft.NET/Framework64/v4.0.30319");
  const csc = path.join(fx, "csc.exe");
  const wpf = path.join(fx, "WPF");

  execFileSync(
    csc,
    ["/nologo", "/target:exe", "/platform:x64", "/optimize+", "/out:" + path.resolve("dist/ReadGuard.exe"), path.join(__dirname, "ReadGuard.cs")],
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
      "/out:" + path.resolve("dist/CuaBridge.exe"),
      path.join(__dirname, "CuaBridge.cs"),
    ],
    { windowsHide: true, stdio: "inherit" },
  );
}
