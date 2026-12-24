import test from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";

const source = buildSync({
  entryPoints: [fileURLToPath(new URL("../web/src/lib/chatHistory.ts", import.meta.url))],
  bundle: true, format: "esm", write: false,
}).outputFiles[0].contents;
const {
  WELCOME, receiveCompanion, queueCompanion, restoreHistory, saveHistory, switchThread,
  withCompanionAnchor, clearThread,
} = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));

const old = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, role: i % 2 ? "kivo" : "me", text: "old" + i }));
const main = { id: "main", main: true, msgs: [WELCOME, ...old] };
const archive = { id: "archive", msgs: [WELCOME, { id: 1, role: "me", text: "archive only" }] };
const remote = {
  version: 4, updatedAt: 100, anchor: "main summary", anchorVersion: 2,
  recent: [
    { id: "voice-0", createdAt: 80, role: "user", content: "question" },
    { id: "voice-1", createdAt: 80, role: "assistant", content: "reply" },
  ],
};

function storage(t, data) {
  const map = new Map([["scope", JSON.stringify(data)]]);
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value),
  } });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
    else delete globalThis.localStorage;
  });
  return map;
}

test("migration keeps an exact backup, preserves archive selection and will not clobber another writer", t => {
  const data = [archive, { ...main, main: undefined }];
  const map = storage(t, data);
  const restored = restoreHistory("scope");
  assert.equal(restored.threads[1].main, true);
  const updated = restored.threads.map(thread => receiveCompanion(thread, remote));
  saveHistory("scope", restored, updated);
  assert.equal(map.get("scope.before-companion-merge"), JSON.stringify(data));
  const reload = restoreHistory("scope");
  assert.equal(reload.threads[0].id, archive.id);
  assert.deepEqual(reload.threads[0].msgs, archive.msgs);
  assert.equal(reload.threads[1].msgs.length, 43);
  assert.equal(reload.threads[1].outbox, undefined);
  map.set("scope", "newer data");
  assert.throws(() => saveHistory("scope", reload, updated));
  assert.equal(map.get("scope"), "newer data");
});

test("out-of-order voice and text replay stays in main even after switching to a new thread", () => {
  const fresh = switchThread([{ ...main, msgs: [WELCOME] }]);
  assert.equal(fresh.length, 2);
  assert.equal(receiveCompanion(fresh[0], remote), fresh[0]);
  assert.equal(queueCompanion(archive, [], 5), archive);
  const received = receiveCompanion(main, remote);
  const delayed = { version: 1, updatedAt: 10, recent: [{ id: "late", role: "user", content: "question", createdAt: 60 }] };
  const rows = receiveCompanion(received, delayed);
  assert.deepEqual(rows.msgs.slice(-3).map(m => m.id), ["late", "voice-0", "voice-1"]);
  assert.strictEqual(receiveCompanion(rows, delayed), rows);
  assert.equal(rows.msgs.length, 44);
  assert.match(withCompanionAnchor(rows, [])[0].content, /main summary/);
  assert.deepEqual(withCompanionAnchor(archive, []), []);
  const clear = clearThread(rows);
  assert.equal(receiveCompanion(clear, remote).msgs.length, 1);
  assert.equal(withCompanionAnchor(receiveCompanion(clear, remote), []).length, 0);
});

test("legacy overlap preserves repeated rows without duplicating already hydrated numeric messages", () => {
  const legacy = { version: 3, updatedAt: 20, recent: old.slice(-2).map(m => ({
    role: m.role === "me" ? "user" : "assistant", content: m.text,
  })) };
  const merged = receiveCompanion(main, legacy);
  assert.deepEqual(merged.msgs, main.msgs);
  const cleared = clearThread(merged);
  assert.deepEqual(receiveCompanion(cleared, legacy).msgs, [WELCOME]);
});

test("outbox redacts before truncation, ignores local content and keeps full local text after echo", () => {
  const long = "message token=private " + "z".repeat(4500);
  const rows = [...main.msgs, { id: "local", role: "me", text: "不要回传本地操作", local: true },
    { id: "typing", role: "kivo", text: "pending", pending: true },
    { id: "sent", role: "me", text: long, createdAt: 99, actions: [{ summary: "private action" }] },
    { id: "reply", role: "kivo", text: "answer", createdAt: 100 }];
  const queued = queueCompanion({ ...main, msgs: rows }, ["local","typing","sent","reply"], 105);
  assert.deepEqual(queued.outbox.recent.map(m => m.id), ["sent","reply"]);
  assert.doesNotMatch(JSON.stringify(queued.outbox), /private|pending|本地操作/);
  assert.equal(queued.outbox.recent[0].content.length, 4000);
  assert.equal(receiveCompanion(queued, queued.outbox).msgs.at(-2).text, long);
  assert.equal(queued.msgs.length, rows.length);
});

test("remote clock skew cannot reorder an existing local transcript or replace local details", () => {
  const data = { ...main, msgs: [WELCOME, {id: 20, role:"me", text:"first"}, {id: 10, role:"kivo", text:"second"}] };
  const merged = receiveCompanion(data, remote);
  assert.deepEqual(merged.msgs.slice(0,3), data.msgs);
});

test("long offline series retains full history and sends only bounded sanitized context", () => {
  let thread = main;
  for (let i = 0; i < 22; i++) {
    const id = "entry-" + i;
    const msg = { id, role: "me", text: "note-" + i, createdAt: 100 + i };
    thread = queueCompanion({ ...thread, msgs: [...thread.msgs, msg] }, [id], 100 + i);
  }
  assert.equal(thread.msgs.length, 63);
  assert.equal(thread.outbox.recent.length, 16);
  assert.equal(thread.outbox.recent[0].id, "entry-6");
  assert.equal(thread.outbox.version, 22);
  assert.ok(thread.context.anchorVersion > 0 && thread.context.anchorVersion < 22);
});
