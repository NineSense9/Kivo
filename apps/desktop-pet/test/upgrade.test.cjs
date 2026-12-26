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

test("verified installer cache avoids re-downloading after cancel/restart and rejects tampered cache", async (t) => {
  const cacheDir = fs.mkdtempSync(join(os.tmpdir(), "kivo-cache-"));
  t.after(() => fs.rmSync(cacheDir, { force: true, recursive: true }));

  let pkgDownloads = 0;
  let sigDownloads = 0;
  const reqCounting = async (url) => {
    if (url.endsWith(".sig")) {
      sigDownloads++;
      return new Response(sig);
    }
    pkgDownloads++;
    return new Response(data);
  };

  // Run 1: downloads & caches verified installer, then user cancels while waiting on disconnected cloud
  const c1 = new AbortController();
  const h1 = harness(t, {
    cacheDir,
    signal: c1.signal,
    request: reqCounting,
    probe: async () => {
      c1.abort();
      return "关联控制面连接中断，等待恢复";
    },
  });
  await assert.rejects(async () => await h1.run(), { name: "AbortError" });
  assert.equal(pkgDownloads, 1);
  assert.equal(sigDownloads, 1);
  assert.deepEqual(fs.readdirSync(h1.dir), []);
  assert.ok(fs.existsSync(join(cacheDir, asset.name)), "Verified installer must remain in cacheDir after cancel");

  // Run 2: restart & click update -> MUST verify .sig + cache SHA-256 and skip downloading the package!
  const h2 = harness(t, {
    cacheDir,
    request: reqCounting,
  });
  await h2.run();
  assert.equal(pkgDownloads, 1, "Must NOT re-download verified cached installer");
  assert.equal(sigDownloads, 2, "Must still re-verify Ed25519 signature");
  assert.ok(h2.events.some((e) => e.phase === "downloading" && e.cached === true));
  assert.equal(h2.calls.length, 1);

  // Run 3: if cached file is corrupted on disk, MUST detect mismatch and re-download cleanly!
  fs.writeFileSync(join(cacheDir, asset.name), Buffer.alloc(data.length, 0x42));
  const h3 = harness(t, {
    cacheDir,
    request: reqCounting,
  });
  await h3.run();
  assert.equal(pkgDownloads, 2, "Corrupted cached file must trigger fresh download");
  assert.equal(h3.calls.length, 1);
});

test("disconnected cloud wait exposes canBypassOffline and forwards allowOfflineCloud on user override", async (t) => {
  let allowOffline = false;
  const installOptsSeen = [];
  const h = harness(t, {
    shouldAllowOfflineCloud: () => allowOffline,
    probe: async (opts) => {
      if (opts?.allowOfflineCloud) return null;
      allowOffline = true;
      return "关联控制面连接中断，等待恢复";
    },
    install: async (file, _u, opts) => {
      installOptsSeen.push(opts);
      assert.deepEqual(fs.readFileSync(file), data);
      return null;
    },
  });
  await h.run();
  assert.ok(h.events.some((e) => e.phase === "waiting" && e.canBypassOffline === true));
  assert.deepEqual(installOptsSeen, [{ allowOfflineCloud: true }]);
});
