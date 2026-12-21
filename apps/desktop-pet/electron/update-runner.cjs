const fs = require("node:fs/promises");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");

function installTarget(exe, env) {
  const dir = env.PORTABLE_EXECUTABLE_DIR;
  const portable = env.PORTABLE_EXECUTABLE_FILE;
  const valid = (file) =>
    typeof file === "string" &&
    /^[a-z]:\\.+\.exe$/i.test(file) &&
    !/[\0\r\n]/.test(file) &&
    path.win32.normalize(file) === file;
  if (!dir && !portable && valid(exe)) return { kind: "setup", file: exe };
  if (
    !dir ||
    !valid(portable) ||
    path.win32.relative(dir, path.win32.dirname(portable)) !== ""
  )
    throw Error("无法确认便携版路径");
  return { kind: "portable", file: portable };
}

// No URL, CLI switch, installation path or script is supplied by a remote manifest.
async function prepare(
  file,
  update,
  target = installTarget(process.execPath, process.env),
) {
  const stage = path.dirname(file);
  const setup = target.kind === "setup";
  if (
    !update.asset.name.startsWith(setup ? "Kivo-Setup-" : "Kivo-Portable-") ||
    path.basename(file) !== update.asset.name
  )
    throw Error("安装程序类型不匹配");
  if (setup)
    await fs
      .access(path.join(path.dirname(target.file), "Uninstall Kivo.exe"))
      .catch(() => {
        throw Error("无法确认安装目录，请从已安装的 Kivo 更新");
      });
  const helper = path.join(stage, "UpdateHost.exe");
  await fs
    .copyFile(
      path.join(process.resourcesPath, "UpdateHost.exe"),
      helper,
      fs.constants.COPYFILE_EXCL,
    )
    .catch(() => {
      throw Error("无法准备安装程序，请检查磁盘空间和文件权限");
    });
  const env = {
    ...process.env,
    KIVO_UP_PARENT: String(process.pid),
    KIVO_UP_FILE: file,
    KIVO_UP_KIND: target.kind,
    KIVO_UP_TARGET: target.file,
    KIVO_UP_HASH: update.asset.digest.slice(7),
    KIVO_UP_VERSION: update.version,
  };
  for (const k of Object.keys(env))
    if (/^(PORTABLE_EXECUTABLE_|ELECTRON_RUN_AS_NODE$|KIVO_OWNER$)/i.test(k))
      delete env[k];
  const child = spawn(helper, [], {
    windowsHide: true,
    detached: true,
    stdio: "ignore",
    env,
    cwd: stage,
  });
  let failed = false;
  child.on("error", () => {
    failed = true;
  });
  child.unref();
  const flag = (name) => path.join(stage, name);
  for (let i = 0; i < 150; i++) {
    if (failed || child.exitCode !== null) break;
    if (
      await fs.access(flag("ready")).then(
        () => true,
        () => false,
      )
    ) {
      return {
        commit: () => fs.writeFile(flag("go"), update.version, { flag: "wx" }),
        async cancel() {
          await fs
            .writeFile(flag("cancel"), "", { flag: "wx" })
            .catch(() => {});
          for (let j = 0; j < 40 && child.exitCode === null; j++)
            await delay(50);
          await fs.rm(flag("cancel"), { force: true });
          await fs.rm(flag("ready"), { force: true });
          if (child.exitCode === null) throw Error("安装程序未能正常退出");
          await fs.rm(helper, { force: true });
        },
      };
    }
    await delay(100);
  }
  throw Error("安装程序未就绪，请检查安装目录、文件校验和系统权限");
}

module.exports = { prepare, installTarget };
