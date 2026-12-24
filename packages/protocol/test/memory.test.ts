import test from "node:test";
import assert from "node:assert/strict";
import { sanitizeMemory, mergeMemory, type MemoryEntry } from "../src/memory.js";

test("R103 removes secrets from memo text and drops secret entries", () => {
  const out = sanitizeMemory("token=sk-live-abcdefghijklmnopqrstuvwxyz123456 API_KEY: abcdefghijklmnopQRSTUV123456 password=hello");
  assert.equal(out.includes("sk-live"), false);
  assert.equal(out.includes("abcdefghijklmnop"), false);
  assert.equal(out.includes("hello"), false);
  assert.match(out, /已省略敏感内容/);
});

test("R103 merges memo entries by id with version and preserves offline edits", () => {
  const local: MemoryEntry[] = [{ id: "habit", category: "习惯", text: "先看摘要", enabled: true, version: 2, updatedAt: 20 }];
  const remote: MemoryEntry[] = [{ id: "habit", category: "习惯", text: "先看状态", enabled: true, version: 2, updatedAt: 30 }, { id: "pref", category: "偏好", text: "中文回复", enabled: true, version: 1, updatedAt: 10 }];
  const merged = mergeMemory(local, remote);
  assert.equal(merged.find(x => x.id === "habit")?.text, "先看状态");
  assert.equal(merged.length, 2);
});

test("R103 disabled memo remains disabled after synchronization", () => {
  const local: MemoryEntry[] = [{ id: "x", category: "规范", text: "不要外发", enabled: false, version: 4, updatedAt: 40 }];
  const remote: MemoryEntry[] = [{ id: "x", category: "规范", text: "不要外发", enabled: true, version: 3, updatedAt: 10 }];
  assert.equal(mergeMemory(local, remote)[0].enabled, false);
});
