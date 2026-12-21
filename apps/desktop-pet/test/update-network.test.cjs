const { test } = require("node:test");
const assert = require("node:assert/strict");
const { lookup, upgrade, register } = require("../electron/updates.cjs");
const repo = "https://github.com/NineSense9/Kivo/releases";
const api = "https://api.github.com/repos/NineSense9/Kivo/releases/latest";
const tag = "v0.5.2";
const rate = () =>
  new Response("limited", {
    status: 403,
    headers: {
      "x-ratelimit-remaining": "0",
      "x-ratelimit-reset": "1797865114",
    },
  });
const redirect = (to = repo + "/tag/" + tag) =>
  new Response(null, { status: 302, headers: { location: to } });
const name = "Kivo-Setup-0.5.2-x64.exe",
  digest = "c".repeat(64);
const list = digest + "  " + name + "\n" + digest + "  " + name + ".sig\n";
const normal = () => [
  rate(),
  redirect(),
  new Response(list),
  new Response(null, { headers: { "content-length": "12345" } }),
];
function route(steps, seen = []) {
  return async (url, opts) => {
    seen.push([url, opts.method ?? "GET"]);
    const r = steps.shift();
    if (r instanceof Error) throw r;
    if (!r) throw Error("unexpected request");
    return r;
  };
}
test("rate limit uses fixed GitHub release paths and exact asset identity", async () => {
  const seen = [],
    r = await lookup("0.5.1", false, route(normal(), seen));
  assert.equal(r.asset.digest, "sha256:" + digest);
  assert.equal(r.asset.size, 12345);
  assert.ok(r.signed);
  assert.deepEqual(seen, [
    [api, "GET"],
    [repo + "/latest", "GET"],
    [repo + "/download/" + tag + "/SHA256SUMS.txt", "GET"],
    [repo + "/download/" + tag + "/" + name, "HEAD"],
  ]);
});
test("fallback never accepts foreign tags, malformed manifests, missing signatures or sizes", async () => {
  for (const [i, bad] of [
    [1, redirect("https://foreign.invalid/tag/v1.2.3")],
    [1, redirect(repo + "/tag/0.5.2-beta")],
    [2, new Response(list + list)],
    [2, new Response(list.split("\n")[0])],
    [2, new Response("x".repeat(16385))],
    [2, new Response(list.replaceAll(name, "../" + name))],
    [3, new Response(null, { headers: { "content-length": "629145601" } })],
    [3, new Response(null)],
  ]) {
    const seq = normal();
    seq[i] = bad;
    await assert.rejects(lookup("0.5.1", false, route(seq)), /限流|额度/);
  }
});
test("429 and transport failure can locate portable release; same version skips downloads", async () => {
  for (const reason of [
    new Response(null, { status: 429 }),
    new Response(null, { status: 503 }),
    Error("offline"),
  ]) {
    const seq = normal();
    seq[0] = reason;
    seq[2] = new Response(list.replaceAll("Setup", "Portable"));
    assert.equal(
      (await lookup("0.5.1", true, route(seq))).asset.name,
      name.replace("Setup", "Portable"),
    );
  }
  const seen = [];
  assert.equal(await lookup("0.5.2", false, route(normal(), seen)), null);
  assert.equal(seen.length, 2);
});
test("API success stays one request and plain 403 does not switch channels", async () => {
  const seen = [];
  const result = await lookup(
    "0.5.1",
    false,
    route([Response.json({ tag_name: tag, assets: [] })], seen),
  );
  assert.equal(result.version, "0.5.2");
  assert.equal(seen.length, 1);
  await assert.rejects(
    lookup("0.5.1", false, route([new Response(null, { status: 403 })])),
    /403/,
  );
});

test("fallback signature listed but invalid blocks the program download", async () => {
  const { readFileSync } = require("node:fs");
  const key = readFileSync(require.resolve("../electron/release-public.pem"));
  const found = await lookup("0.5.1", false, route(normal()));
  const seen = [];
  await assert.rejects(
    upgrade(found, {
      key,
      signal: new AbortController().signal,
      publish: () => {},
      request: route([new Response(Buffer.alloc(64))], seen),
    }),
    /签名无效/,
  );
  assert.deepEqual(seen, [
    [repo + "/download/" + tag + "/" + name + ".sig", "GET"],
  ]);
});
test("manual check gives a local retry time when both paths fail, then recovers", async (t) => {
  const { pathToFileURL } = require("node:url");
  const webContents = {
    mainFrame: {},
    getURL: () => pathToFileURL(__filename).href,
  };
  const e = { sender: webContents, senderFrame: webContents.mainFrame };
  let handle,
    saves = 0;
  register({
    app: { isPackaged: false },
    ui: __filename,
    ipcMain: {
      handle: (_, cb) => {
        handle = cb;
      },
    },
    readState: () => ({}),
    writeState: () => saves++,
    window: () => ({ webContents, isDestroyed: () => false }),
  });
  const reset = Math.floor(Date.now() / 1000) + 3600;
  const network = route([
    new Response(null, {
      status: 403,
      headers: {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": String(reset),
      },
    }),
    Error("private detail"),
    Response.json({ tag_name: "0.0.1" }),
  ]);
  t.mock.method(globalThis, "fetch", network);
  const result = await handle(e, "check");
  assert.match(result.message, /限流/);
  assert.ok(
    result.message.includes(
      new Date(reset * 1000).toLocaleTimeString("zh-CN", { hour12: false }),
    ),
  );
  assert.doesNotMatch(result.message, /private detail/);
  assert.equal(saves, 0);
  assert.match((await handle(e, "check")).message, /最新版本/);
  assert.equal(saves, 1);
});
test("404 does not switch channels and an old fallback never downgrades", async () => {
  const seen = [];
  await assert.rejects(
    lookup("0.5.1", false, route([new Response(null, { status: 404 })], seen)),
    /暂未找到/,
  );
  assert.equal(seen.length, 1);
  assert.equal(await lookup("0.5.3", false, route(normal())), null);
});
