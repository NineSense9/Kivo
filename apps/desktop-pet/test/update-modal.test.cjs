const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
test("update flow uses the themed renderer modal", () => {
  const source = fs.readFileSync(require.resolve("../electron/updates.cjs"), "utf8");
  assert.equal(source.includes("dialog.showMessageBox"), false);
  assert.match(source, /phase: "offer"/);
  assert.match(source, /offerWaiters/);
});
