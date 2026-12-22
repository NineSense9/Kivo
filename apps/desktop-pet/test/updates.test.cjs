const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { mkdtempSync, readFileSync, readdirSync, rmSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { select, download, offer } = require("../electron/updates.cjs");
const data = Buffer.from("Kivo test only");
const name = "Kivo-Setup-0.6.0-x64.exe";
const release = {
  tag_name: "v0.6.0",
  body: "news",
  assets: [
    {
      name,
      digest: "sha256:" + createHash("sha256").update(data).digest("hex"),
      size: data.length,
    },
  ],
};
const pick = (r = release, current = "0.5.0-dev.2") =>
  select(r, current, false);
test("stable upgrades compare numerically and allow final over dev", () => {
  assert.ok(pick());
  assert.ok(pick(release, "0.6.0-dev.2"));
  assert.equal(pick(release, "0.10.0"), null);
  assert.equal(pick(release, "0.6.0"), null);
});
test("draft, prerelease, arbitrary tag and malformed versions excluded", () => {
  for (const patch of [
    { draft: true },
    { prerelease: true },
    { tag_name: "v9.9.9-beta" },
    { tag_name: "../v9.0.1" },
    { tag_name: "v2.01.2" },
  ])
    assert.equal(pick({ ...release, ...patch }), null);
});
test("portable must not receive installer, assets require valid digest", () => {
  assert.equal(select(release, "0.5.0", true).asset, null);
  assert.equal(pick({ ...release, assets: [{ name }] }).asset, null);
  assert.equal(
    pick({
      ...release,
      assets: [{ ...release.assets[0], name: "unknown.exe" }],
    }).asset,
    null,
  );
});
test("skip, defer, manual check and disabled preference", () => {
  const next = pick();
  assert.equal(offer(next, { skip: "0.6.0" }), false);
  assert.equal(offer(next, { later: Date.now() + 99999 }), false);
  assert.equal(offer(next, { enabled: false }), false);
  assert.equal(offer(next, { enabled: false, skip: "0.6.0" }, true), true);
  assert.equal(offer(next, { skip: "0.5.0" }), true);
});
test("download binds fixed repo and digest, preserves existing file", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "update-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const target = join(dir, name);
  const fake = async (url) => {
    assert.equal(
      url,
      "https://github.com/NineSense9/Kivo/releases/download/v0.6.0/" + name,
    );
    return new Response(data);
  };
  await download(pick(), target, fake);
  assert.deepEqual(readFileSync(target), data);
  await assert.rejects(download(pick(), target, fake));
  assert.deepEqual(readFileSync(target), data);
});
test("mismatch leaves no file", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bad-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const body of ["bad", "Kivo test only".replace("K", "k")])
    await assert.rejects(
      download(pick(), join(dir, name), async () => new Response(body)),
    );
  assert.deepEqual(readdirSync(dir), []);
});

test("release notes are plain text in the native prompt, with bounded length",()=>{
 const body="## 改进\n\n- **任务**：等待提示\n- [文件中心](https://example.invalid/foo)\n- `report.md`\n\n"+("a".repeat(1300));
 const notes=pick({...release,body}).notes;
 assert.ok(notes.startsWith("改进\n\n• 任务：等待提示\n• 文件中心\n• report.md"));
 assert.ok(notes.length<=900);
 assert.doesNotMatch(notes,/https|##|\*\*|`/);
});
