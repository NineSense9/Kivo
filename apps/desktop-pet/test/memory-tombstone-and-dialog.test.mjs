import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const memoryStore = require(path.join(__dirname, "../electron/memory-store.cjs"));

test("v0.6.3 memory-store tombstone deletion wins over stale live copies and clears text", () => {
  const live = [
    { id: "e1", category: "操作习惯与工作流", text: "旧内容", enabled: true, version: 2, updatedAt: 1000 },
    { id: "e2", category: "文档与代码规范", text: "保留条目", enabled: true, version: 1, updatedAt: 1000 },
  ];
  const deleted = [
    { id: "e1", category: "操作习惯与工作流", text: "不应保留", enabled: true, version: 3, updatedAt: 2000, deleted: true, deletedAt: 2000 },
  ];

  const merged = memoryStore.merge(live, deleted);
  const e1 = merged.find((x) => x.id === "e1");
  const e2 = merged.find((x) => x.id === "e2");
  assert.equal(e1.deleted, true);
  assert.equal(e1.enabled, false);
  assert.equal(e1.text, "");
  assert.equal(e1.version, 3);
  assert.equal(e2.text, "保留条目");

  // Re-merging with older live copy must NOT resurrect e1
  const again = memoryStore.merge(merged, live);
  assert.equal(again.find((x) => x.id === "e1").deleted, true);

  // Equal version & timestamp tie-break favors tombstone
  const tied = memoryStore.merge(
    [{ id: "e3", category: "偏好与禁忌", text: "同版本内容", enabled: true, version: 2, updatedAt: 3000 }],
    [{ id: "e3", category: "偏好与禁忌", text: "", enabled: false, version: 2, updatedAt: 3000, deleted: true, deletedAt: 3000 }],
  );
  assert.equal(tied[0].deleted, true);
  assert.equal(tied[0].text, "");
});

test("v0.6.3 main.cjs native folder confirmation dialog specifies Kivo title", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(path.join(__dirname, "../electron/main.cjs"), "utf8");
  assert.match(src, /showMessageBox\(consoleWin,\s*\{\s*title:\s*"Kivo"/);
});
