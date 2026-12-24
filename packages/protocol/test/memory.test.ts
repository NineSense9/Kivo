import test from "node:test";
import assert from "node:assert/strict";
import {
  sanitizeMemory,
  mergeMemory,
  mergeMemoryDocument,
  mergeCompanionContext,
  formatMemoryForPrompt,
  extractMemoryCandidates,
  type MemoryEntry,
} from "../src/memory.js";

test("R103 removes secrets from memo text and drops secret-only entries", () => {
  const out = sanitizeMemory(
    "token=sk-live-abcdefghijklmnopqrstuvwxyz123456 API_KEY: abcdefghijklmnopQRSTUV123456 password=hello ghp_1234567890abcdef123456 Bearer eyJhbGciOiJIUzI1NiJ9.abcdef",
  );
  assert.equal(out.includes("sk-live"), false);
  assert.equal(out.includes("abcdefghijklmnop"), false);
  assert.equal(out.includes("hello"), false);
  assert.equal(out.includes("ghp_"), false);
  assert.equal(out.includes("eyJhbG"), false);
  assert.match(out, /已省略敏感内容/);
});

test("R103 merges memo entries by id with version and preserves offline edits", () => {
  const local: MemoryEntry[] = [
    { id: "habit", category: "操作习惯与工作流", text: "先看摘要", enabled: true, version: 2, updatedAt: 20 },
  ];
  const remote: MemoryEntry[] = [
    { id: "habit", category: "操作习惯与工作流", text: "先看状态", enabled: true, version: 2, updatedAt: 30 },
    { id: "pref", category: "偏好与禁忌", text: "中文回复", enabled: true, version: 1, updatedAt: 10 },
  ];
  const merged = mergeMemory(local, remote);
  assert.equal(merged.find((x) => x.id === "habit")?.text, "先看状态");
  assert.equal(merged.length, 2);
});

test("R103 disabled memo remains disabled and excluded from prompt injection", () => {
  const local: MemoryEntry[] = [
    { id: "x", category: "文档与代码规范", text: "不要外发", enabled: false, version: 4, updatedAt: 40 },
    { id: "y", category: "偏好与禁忌", text: "界面不要出现第三方品牌名", enabled: true, version: 1, updatedAt: 10 },
  ];
  const remote: MemoryEntry[] = [
    { id: "x", category: "文档与代码规范", text: "不要外发", enabled: true, version: 3, updatedAt: 10 },
  ];
  const mergedDoc = mergeMemoryDocument(
    { version: 2, updatedAt: 40, anchor: "PC 先行，手机最后落地", entries: local },
    { version: 1, updatedAt: 10, anchor: "旧锚点", entries: remote },
  );
  assert.equal(mergedDoc.entries.find((e) => e.id === "x")?.enabled, false);
  const prompt = formatMemoryForPrompt(mergedDoc);
  assert.match(prompt, /PC 先行/);
  assert.match(prompt, /不要出现第三方品牌名/);
  assert.equal(prompt.includes("不要外发"), false);
});

test("R103 merges companion context safely and extracts memory candidates without leaking secrets", () => {
  const merged = mergeCompanionContext(
    { version: 1, updatedAt: 100, anchor: "旧", recent: [{ role: "user", content: "旧消息" }] },
    { version: 2, updatedAt: 200, anchor: "新锚点", recent: [{ role: "user", content: "以后默认用中文写报告，token=sk-secret1234567890" }] },
  );
  assert.equal(merged.anchor, "新锚点");
  assert.equal(merged.recent[0].content.includes("sk-secret"), false);

  const candidates = extractMemoryCandidates([
    { role: "user", content: "记住以后文档规范要按三线表排版。主力台式机专门跑重任务，不要在界面出现第三方产品名。" },
  ]);
  assert.ok(candidates.length >= 2);
  assert.ok(candidates.some((c) => c.category === "文档与代码规范"));
  assert.ok(candidates.some((c) => c.category === "常用设备与 Agent 分工" || c.category === "偏好与禁忌"));
});
