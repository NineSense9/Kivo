import test from "node:test";
import assert from "node:assert/strict";
import { mergeCompanionContext, sanitizeCompanionContext } from "../src/memory.js";

const row = (id: string, createdAt: number, content = id) => ({ id, createdAt, role: "user" as const, content });
const a = {
  version: 10, updatedAt: 5000, anchorVersion: 4, anchor: "current",
  recent: Array.from({ length: 14 }, (_, i) => row("a" + i, i + 1)),
};
const b = {
  version: 1, updatedAt: 5001, anchorVersion: 1, anchor: "stale",
  recent: [row("b0", 15, "repeat"), row("b1", 15, "repeat")],
};

test("short snapshot cannot truncate a longer window or roll back the summary", () => {
  const merged = mergeCompanionContext(a, b);
  assert.equal(merged.recent.length, 16);
  assert.deepEqual(merged.recent.slice(-2), b.recent);
  assert.equal(merged.anchor, a.anchor);
  assert.equal(merged.anchorVersion, 4);
  assert.equal(merged.version, 10);
  assert.deepEqual(mergeCompanionContext(b, a), merged);
  assert.deepEqual(mergeCompanionContext(merged, a), merged);
  const next = mergeCompanionContext(merged, { version: 3, updatedAt: 3, anchor: "later summary", anchorVersion: 5 });
  assert.equal(next.anchor, "later summary");
  assert.equal(next.recent.length, 16);
});

test("bounded window converges across permutations and late replays", () => {
  const c = { version: 7, updatedAt: 3, recent: [row("x", 16), row("y", 17)] };
  const result = mergeCompanionContext(mergeCompanionContext(a, b), c);
  assert.deepEqual(result.recent, [...a.recent.slice(2), ...b.recent, ...c.recent]);
  for (const order of [[c,b,a], [a,c,b], [b,c,a], [a,b,c,a,c,b]]) {
    assert.deepEqual(order.reduce((doc, item) => mergeCompanionContext(doc, item), sanitizeCompanionContext(undefined)), result);
  }
});

test("legacy snapshots overlap by occurrence, replay safely and keep their original ordering", () => {
  const turns = ["a", "b", "b", "c"].map(content => ({ role: "user" as const, content }));
  const old = { updatedAt: 12, version: 9, recent: turns.slice(0, 3) };
  const fresh = { updatedAt: 14, version: 1, recent: turns.slice(1) };
  const merged = mergeCompanionContext(old, fresh);
  assert.deepEqual(merged.recent.map(t => t.content), ["a", "b", "b", "c"]);
  assert.equal(new Set(merged.recent.map(t => t.id)).size, 4);
  assert.deepEqual(mergeCompanionContext(merged, old), merged);
  assert.deepEqual(mergeCompanionContext(fresh, old), merged);
});

test("only main thread dialogue and sanitized metadata are shared", () => {
  const other = { ...b, threadId: "archive", recent: [row("other", 16)] };
  assert.deepEqual(mergeCompanionContext(a, other), sanitizeCompanionContext(a));
  const input = {
    anchor: "summary token=do-not-send",
    recent: [
      { ...row("private", 1), local: true }, { ...row("partial", 2), pending: true },
      row("password", 3, "password=do-not-send"),
      { ...row("visible", 4, "ok token=do-not-send <kivo_action>hidden</kivo_action>"), detail: "do-not-send" },
    ],
  };
  const clean = sanitizeCompanionContext(input);
  assert.deepEqual(clean.recent.map(row => row.id), ["visible"]);
  assert.doesNotMatch(JSON.stringify(clean), /do-not-send|hidden|kivo_action/);
  assert.deepEqual(sanitizeCompanionContext(clean), clean);
});
