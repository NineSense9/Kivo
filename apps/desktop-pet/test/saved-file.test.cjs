const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { join } = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const sha = b => createHash("sha256").update(b).digest("hex");
function fixture(t) {
  const root = fs.mkdtempSync(join(require("node:os").tmpdir(),"kivo-local-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const taskId = "task-" + randomUUID(), name = "销售 简报.md", dir = join(root,taskId);
  fs.mkdirSync(dir);
  const bytes = Buffer.from("# 报告\n");
  fs.writeFileSync(join(dir,name),bytes);
  return {root,dir,bytes,entry:{taskId,name,bytes:bytes.length,sha256:sha(bytes)}};
}
test("local saved output opens by exact task and verified basename even when the node is offline", t=>{
  const {root,dir,entry,bytes}=fixture(t);
  const {savedFile}=require("../electron/saved-file.cjs");
  const out=savedFile(root,entry);
  assert.equal(out.path,join(dir,entry.name));
  assert.deepEqual(out.data,bytes);
  fs.writeFileSync(out.path,"changed!");
  assert.throws(()=>savedFile(root,entry));
});
test("no traversal, active formats, wrong size, substitutions or hard links",t=>{
  const {root,dir,entry}=fixture(t);
  const {savedFile}=require("../electron/saved-file.cjs");
  for(const patch of [{name:"../x.md"},{name:"file.exe"},{name:"a.html"},{name:".a.md"},
    {taskId:"../other"},{bytes:4194305},{bytes:0},{sha256:"0".repeat(64)}])
    assert.throws(()=>savedFile(root,{...entry,...patch}));
  fs.linkSync(join(dir,entry.name),join(root,"link.md"));
  assert.throws(()=>savedFile(root,entry));
});
test("reject a redirected task directory even when its contents match",t=>{
  const {root,dir,entry}=fixture(t);
  const {savedFile}=require("../electron/saved-file.cjs");
  const alias="task-"+randomUUID();
  fs.symlinkSync(dir,join(root,alias),process.platform==="win32"?"junction":"dir");
  assert.throws(()=>savedFile(root,{...entry,taskId:alias}));
});
