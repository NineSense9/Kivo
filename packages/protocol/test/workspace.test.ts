import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { dispatchCwd } from "../src/index.js";

test("explicit workspace is absolute and must exist as a directory", t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"kivo dir-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,"fixture.txt");
  fs.writeFileSync(file,"fixture");
  assert.equal(dispatchCwd(undefined),process.cwd());
  assert.equal(dispatchCwd(dir),dir);
  for(const bad of ["", "   ", ".", "./src", path.join(dir,"missing"),file,dir+path.sep+".."]) {
    assert.throws(()=>dispatchCwd(bad));
  }
});
