import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import { KivoCloudServer } from "../src/index.js";

function fixture() {
  return new KivoCloudServer({ host: "127.0.0.1", port: 0, configFilePath: false });
}

test("repeated snapshots reuse only LAN hints, return copies and expire after two seconds", (t) => {
  const hub = fixture();
  let now = 10000;
  t.mock.method(Date, "now", () => now);
  const read = t.mock.method(os, "networkInterfaces", () => ({}));
  const first = hub.getClusterSnapshot();
  first.serverInfo.lanUrls.push("changed");
  now += 1999;
  assert.deepEqual(hub.getClusterSnapshot().serverInfo.lanUrls, []);
  assert.equal(read.mock.callCount(), 1);
  now++;
  hub.getClusterSnapshot();
  assert.equal(read.mock.callCount(), 2);
  fixture().getClusterSnapshot();
  assert.equal(read.mock.callCount(), 3);
});

test("an interface lookup failure does not prevent cluster snapshots", (t) => {
  const hub = fixture();
  t.mock.method(os, "networkInterfaces", () => { throw Error("unavailable"); });
  assert.deepEqual(hub.getClusterSnapshot().serverInfo.lanUrls, []);
});

test("pairing refreshes LAN hints immediately and updates subsequent snapshots", async (t) => {
  const hub = fixture();
  const { port } = await hub.start();
  try {
    let address = "192.0.2.12";
    const read = t.mock.method(os, "networkInterfaces", () => ({
      network: [{ address, family: "IPv4", internal: false }]
    }));
    assert.deepEqual(hub.getClusterSnapshot().serverInfo.lanUrls, ["http://192.0.2.12:" + port]);
    address = "192.0.2.13";
    const res = await fetch("http://127.0.0.1:" + port + "/api/pairing/code", { method: "POST" });
    assert.equal(res.status, 200);
    const body = await res.json() as { lanUrls: string[] };
    assert.deepEqual(body.lanUrls, ["http://192.0.2.13:" + port]);
    assert.deepEqual(hub.getClusterSnapshot().serverInfo.lanUrls, body.lanUrls);
    assert.equal(read.mock.callCount(), 2);
  } finally {
    await hub.stop();
  }
});
