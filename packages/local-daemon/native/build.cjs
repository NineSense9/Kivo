if (process.platform === "win32") {
  const path = require("node:path");
  require("node:fs").mkdirSync("dist",{recursive:true});
  require("node:child_process").execFileSync(
    path.join(process.env.SystemRoot, "Microsoft.NET/Framework64/v4.0.30319/csc.exe"),
    ["/nologo","/target:exe","/platform:x64","/optimize+","/out:"+path.resolve("dist/ReadGuard.exe"),path.join(__dirname,"ReadGuard.cs")],
    { windowsHide:true, stdio:"inherit" });
}
