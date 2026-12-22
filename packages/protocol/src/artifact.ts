import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { ArtifactProof, ArtifactRule, DispatchTaskRequest } from "./types.js";

// Keep each check bounded, including when a file grows while it is being read.
const limit = 16 * 1024 * 1024;
const relative = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 240 &&
  v.split(/[\\/]/).every(part => !!part && !/[. ]$/.test(part) && part === part.trim() &&
    !/[\x00-\x1f<>:"|?*]/.test(part) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));

export function validateArtifact(req: DispatchTaskRequest) {
  const r = req.artifact;
  if (!r || typeof r !== "object" || Array.isArray(r) ||
      Object.keys(r).some(k => k !== "output" && k !== "source") || !relative(r.output) ||
      (r.source !== undefined && (!relative(r.source) ||
        r.source.replaceAll("\\","/").toLowerCase() === r.output.replaceAll("\\","/").toLowerCase())))
    throw Error("请填写工作区内不同的相对文件路径。");
  if (req.sessionId !== undefined || !req.requestId || !req.nodeId ||
      !["codex","antigravity","dsh","claude-code","cursor"].includes(req.adapterType) ||
      (req.adapterType === "codex" && req.codexSandbox !== "workspace-write") ||
      typeof req.workspacePath !== "string" || !/^(?:[a-z]:[\\/]|\/)[^\\/]/i.test(req.workspacePath) ||
      req.workspacePath.split(/[\\/]/).some(x => x === ".." || x === "."))
    throw Error("文件核验需要指定设备和工作目录，新建 Codex 任务还需选择工作区写入。");
}

export function artifactKey(r: ArtifactRule) {
  return createHash("sha256").update(JSON.stringify([r.output,r.source])).digest("hex");
}

type Digest = {bytes:number; sha256:string};
function digest(cwd: string, name: string): Digest | undefined {
  const base = path.resolve(cwd);
  if (path.parse(base).root === base || path.relative(base,fs.realpathSync(base))) throw Error("workspace");
  let file = base;
  for (const part of name.split(/[\\/]/)) {
    file = path.join(file,part);
    const stat = fs.lstatSync(file,{throwIfNoEntry:false});
    if (!stat) return;
    if (stat.isSymbolicLink() || path.relative(file,fs.realpathSync(file))) throw Error("link");
  }
  const before = fs.lstatSync(file,{bigint:true});
  if (!before.isFile() || before.nlink !== 1n || before.size > limit) throw Error("file");
  const fd = fs.openSync(file,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  try {
    const stable = (s:fs.BigIntStats) => s.isFile() && s.dev === before.dev && s.ino === before.ino &&
      s.nlink === 1n && s.size === before.size && s.mtimeNs === before.mtimeNs && s.ctimeNs === before.ctimeNs;
    if (!stable(fs.fstatSync(fd,{bigint:true}))) throw Error("changed");
    const hash=createHash("sha256"), buf=Buffer.allocUnsafe(64*1024);
    let bytes=0;
    while (bytes < Number(before.size)) {
      const length=fs.readSync(fd,buf,0,Math.min(buf.length,Number(before.size)-bytes),null);
      if (!length) throw Error("short");
      hash.update(buf.subarray(0,length));
      bytes+=length;
    }
    if (!stable(fs.fstatSync(fd,{bigint:true})) || !stable(fs.lstatSync(file,{bigint:true})) ||
        path.relative(file,fs.realpathSync(file))) throw Error("changed");
    return {bytes,sha256:hash.digest("hex")};
  } finally { fs.closeSync(fd); }
}

// Take the baseline after approval, immediately before spawn. Never accept a pre-existing
// identical output as evidence of this run. Only digests and counts enter the local journal.
export class ArtifactPreflightError extends Error {}
export function prepareArtifact(req: DispatchTaskRequest,cwd:string): (()=>ArtifactProof) | undefined {
  if (req.artifact === undefined) return;
  validateArtifact(req);
  const {output,source}=req.artifact,ruleHash=artifactKey(req.artifact);
  let previous:Digest|undefined, original:Digest|undefined;
  try {
    if (path.relative(cwd,req.workspacePath!)) throw Error("workspace");
    previous=digest(cwd,output);
    if (source) {
      original=digest(cwd,source);
      if (!original?.bytes) throw Error("missing");
    }
  } catch {
    throw new ArtifactPreflightError("核验预检失败。请检查原文件存在且非空，文件不超过 16 MiB，路径不含链接。");
  }
  return () => {
    try {
      if (source && digest(cwd,source)?.sha256 !== original?.sha256) return {ruleHash,status:"source_changed"};
      const file=digest(cwd,output);
      if (!file) return {ruleHash,status:"missing"};
      if (!file.bytes) return {ruleHash,status:"empty"};
      if (previous?.sha256===file.sha256) return {ruleHash,status:"unchanged"};
      if (original && original.sha256!==file.sha256) return {ruleHash,status:"mismatch"};
      return {ruleHash,status:"verified",...file};
    } catch {return {ruleHash,status:"unreadable"};}
  };
}
