import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CursorAdapter } from "../src/index.js";

test("CursorAdapter discovers workspaceStorage folders and decodes workspace paths", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-cursor-test-"));
  const wsHash = path.join(tmp, "abc123def");
  await fs.mkdir(wsHash, { recursive: true });
  const folderUri = process.platform === "win32" ? "file:///D:/Kivo" : "file:///tmp/kivo";
  await fs.writeFile(path.join(wsHash, "workspace.json"), JSON.stringify({ folder: folderUri }), "utf8");
  await fs.writeFile(path.join(wsHash, "state.vscdb"), "sqlite-placeholder", "utf8");

  try {
    const adapter = new CursorAdapter({ workspaceStorageDir: tmp });
    const disc = await adapter.discover();
    assert.equal(disc.installed, true);
    const sessions = await adapter.listSessions("node-1");
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].title.toLowerCase(), "cursor · kivo");
    assert.equal(sessions[0].state, "running");
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
