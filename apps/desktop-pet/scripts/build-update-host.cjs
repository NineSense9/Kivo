const { execFileSync } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
module.exports = async function build(ctx) {
  if (ctx.electronPlatformName !== "win32") return;
  const out = path.resolve(__dirname, "../build/UpdateHost.exe");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const csc = path.join(
    process.env.SystemRoot,
    "Microsoft.NET/Framework64/v4.0.30319/csc.exe",
  );
  execFileSync(
    csc,
    [
      "/nologo",
      "/target:winexe",
      "/platform:x64",
      "/optimize+",
      "/out:" + out,
      path.join(__dirname, "UpdateHost.cs"),
    ],
    { windowsHide: true, stdio: "inherit" },
  );
};
