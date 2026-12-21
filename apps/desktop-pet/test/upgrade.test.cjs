const { test } = require("node:test");
const assert = require("node:assert/strict");
const { join } = require("node:path"),
  fs = require("node:fs"),
  os = require("node:os");
const { generateKeyPairSync, sign, createHash } = require("node:crypto");
const api = require("../electron/updates.cjs");
const data = Buffer.from("package fixture");
const asset = {
  name: "Kivo-Setup-0.6.0-x64.exe",
  size: data.length,
  digest: "sha256:" + createHash("sha256").update(data).digest("hex"),
};
const release = {
  tag_name: "0.6.0",
  assets: [asset, { name: asset.name + ".sig", size: 64 }],
};
const keys = generateKeyPairSync("ed25519");
const sig = sign(
  null,
  Buffer.from(asset.name + "\n" + asset.digest + "\n"),
  keys.privateKey,
);
function harness(t, extra = {}) {
  const dir = fs.mkdtempSync(join(os.tmpdir(), "kivo-test-"));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const events = [],
    calls = [],
    waits = [];
  const base = {
    current: "0.5.1",
    portable: false,
    dir,
    key: keys.publicKey,
    signal: new AbortController().signal,
    request: async (url) => new Response(url.endsWith(".sig") ? sig : data),
    publish: (v) => events.push(v),
    probe: async () => null,
    pause: async () => {
      waits.push(1);
      assert.ok(waits.length < 60);
    },
    install: async (file) => {
      calls.push(file);
      assert.deepEqual(fs.readFileSync(file), data);
      return null;
    },
  };
  return {
    dir,
    calls,
    events,
    run: () =>
      api.upgrade(api.select(release, base.current, false), {
        ...base,
        ...extra,
      }),
  };
}
test("busy -> clear -> new work during countdown -> restart countdown -> install once", async (t) => {
  assert.equal(typeof api.upgrade, "function");
  let i = 0;
  const h = harness(t, {
    probe: async () => ([1, 5].includes(++i) ? "等待审批" : null),
  });
  await h.run();
  assert.equal(h.calls.length, 1);
  assert.equal(
    h.events.filter((e) => e.phase === "countdown" && e.seconds === 10).length,
    2,
  );
  assert.ok(
    h.events.some((e) => e.phase === "waiting" && e.message.includes("审批")),
  );
  assert.ok(
    h.events.some((e) => e.phase === "downloading" && e.bytes === data.length),
  );
  assert.ok(h.calls[0].startsWith(h.dir));
});
test("late busy at final guard goes back to waiting", async (t) => {
  let entered = 0;
  const h = harness(t, {
    install: async () => (++entered === 1 ? "任务执行中" : null),
  });
  await h.run();
  assert.equal(entered, 2);
  assert.ok(h.events.some((v) => v.phase === "waiting"));
});
test("cancel and failure of task inspection both prevent handoff", async (t) => {
  const c = new AbortController();
  const h = harness(t, {
    signal: c.signal,
    probe: async () => {
      c.abort();
      return "任务执行中";
    },
  });
  await assert.rejects(async () => await h.run(), { name: "AbortError" });
  assert.deepEqual(h.calls, []);
  const b = harness(t, {
    probe: async () => {
      throw Error("offline");
    },
  });
  await assert.rejects(async () => await b.run(), /offline/);
  assert.deepEqual(b.calls, []);
  assert.deepEqual(fs.readdirSync(b.dir), []);
});
test("signature substitution and corrupt payload never reach installer", async (t) => {
  for (const corrupt of ["signature", "package"]) {
    const h = harness(t, {
      request: async (url) =>
        new Response(
          url.endsWith(".sig")
            ? corrupt === "signature"
              ? Buffer.alloc(64)
              : sig
            : corrupt === "package"
              ? Buffer.alloc(data.length)
              : data,
        ),
    });
    await assert.rejects(async () => await h.run(), /签名|校验/);
    assert.deepEqual(h.calls, []);
    assert.deepEqual(fs.readdirSync(h.dir), []);
  }
});
test("cancel during download removes partial files", async (t) => {
  const c = new AbortController();
  const h = harness(t, {
    signal: c.signal,
    request: async (url) => {
      if (url.endsWith(".sig")) return new Response(sig);
      c.abort();
      return new Response(data);
    },
  });
  await assert.rejects(async () => await h.run(), { name: "AbortError" });
  assert.deepEqual(h.calls, []);
  assert.deepEqual(fs.readdirSync(h.dir), []);
});
test("old tag, missing signature, unsupported platform and unpackaged exe cannot auto-install", () => {
  assert.equal(typeof api.canInstall, "function");
  const x = api.select(release, "0.5.1", false);
  assert.equal(api.canInstall(x, true, "win32", "x64"), true);
  assert.equal(
    api.canInstall(
      api.select({ ...release, assets: [asset] }, "0.5.1", false),
      true,
      "win32",
      "x64",
    ),
    false,
  );
  assert.equal(api.canInstall(x, false, "win32", "x64"), false);
  assert.equal(api.canInstall(x, true, "darwin", "x64"), false);
  assert.equal(
    api.canInstall(api.select(release, "0.6.0", false), true, "win32", "x64"),
    false,
  );
});
