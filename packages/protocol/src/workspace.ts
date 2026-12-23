import fs from "node:fs";
import path from "node:path";
import { validateArtifact } from "./artifact.js";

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

import type { DispatchTaskRequest } from "./types.js";

// The controller need not share the target's filesystem or operating system.
export function validateSandbox(req: DispatchTaskRequest, onTarget = false): void {
  if (req.lean !== undefined && (req.lean !== true || req.adapterType!=="codex" || req.sessionId!==undefined || !req.workspacePath))
    throw Error("轻量执行仅支持新建的 Codex 目录任务。");
  if (req.autoCollect !== undefined && (req.autoCollect !== true || req.artifact?.collect !== true))
    throw Error("自动保存需要明确允许主控取回文件。");
  if (req.artifact !== undefined) validateArtifact(req);
  if (req.codexSandbox === undefined) return;
  if (req.adapterType !== "codex" || req.sessionId !== undefined ||
      !["read-only", "workspace-write"].includes(req.codexSandbox))
    throw Error("此权限选项仅适用于新建的 Codex 任务。");
  if (req.codexSandbox !== "workspace-write") return;
  const dir = req.workspacePath;
  if (!dir || typeof dir !== "string" || !/^(?:[a-z]:[\\/]|\/)[^\\/]/i.test(dir) ||
      dir.split(/[\\/]/).some(part => part === ".." || part === "."))
    throw Error("工作区写入需要指定绝对目录，不能使用根目录或上级路径。");
  if (onTarget) {
    const real = fs.realpathSync(dispatchCwd(dir));
    if (path.parse(real).root === real || path.relative(path.resolve(dir),real))
      throw Error("请直接选择真实工作目录，不支持符号链接或根目录。");
  }
}
