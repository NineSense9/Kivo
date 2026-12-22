const fs = require("node:fs");
const path = require("node:path");
const {createHash} = require("node:crypto");

function savedFolder(root, taskId) {
  if (typeof taskId !== "string" || !/^task-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(taskId)) throw Error("task");
  const dir = path.join(root, taskId);
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(dir,fs.realpathSync(dir))) throw Error("dir");
  return dir;
}

// Resolve a single approved output only, without accepting a renderer-supplied path.
function savedFile(root, {taskId,name,bytes,sha256}) {
  const dir = savedFolder(root,taskId);
  if (typeof name !== "string" || name.length > 240 || name !== name.trim() ||
      /[\\/\x00-\x1f<>:"|?*\u202a-\u202e\u2066-\u2069]/.test(name) ||
      /^(?:\.|(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\.)/i.test(name) ||
      !/\.(txt|md|csv|json|pdf|png|jpe?g|webp|docx|xlsx|pptx)$/i.test(name) ||
      !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > 4*1024*1024 ||
      typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) throw Error("entry");
  const file = path.join(dir,name);
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.nlink !== 1 || before.size !== bytes || path.relative(file,fs.realpathSync(file))) throw Error("file");
  const fd = fs.openSync(file,"r");
  try {
    const data = Buffer.alloc(bytes);
    let offset = 0;
    while (offset < bytes) {
      const n = fs.readSync(fd,data,offset,bytes-offset,null);
      if (!n) throw Error("truncated");
      offset += n;
    }
    const after = fs.fstatSync(fd);
    if (before.dev !== after.dev || before.ino !== after.ino || after.size !== bytes || after.nlink !== 1 ||
        after.mtimeMs !== before.mtimeMs || createHash("sha256").update(data).digest("hex") !== sha256) throw Error("changed");
    return {path:file,data};
  } finally { fs.closeSync(fd); }
}

module.exports = {savedFolder,savedFile};
