import fs from "node:fs";
import path from "node:path";

/** Called on the target device immediately before starting a new CLI process. */
export function dispatchCwd(dir?: string): string {
  if (dir === undefined) return process.cwd();
  if (typeof dir !== "string" || !path.isAbsolute(dir) || dir !== dir.trim() || /[\0\r\n]/.test(dir) ||
      dir.split(path.sep === "\\" ? /[\\/]/ : "/").includes("..") ||
      (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(dir))) {
    throw new Error("请指定目标设备上的本地绝对目录，不能包含上级路径。");
  }
  if (!fs.statSync(dir, { throwIfNoEntry:false })?.isDirectory()) {
    throw new Error("指定目录不存在或无法访问，已取消派发。");
  }
  return dir;
}
