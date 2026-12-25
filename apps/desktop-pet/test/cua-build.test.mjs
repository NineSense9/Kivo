import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { syncBridgeArtifact } = require("../../../packages/local-daemon/native/build.cjs");

test("daemon build syncs the freshly compiled CuaBridge to its runtime path", () => {
  const root = mkdtempSync(join(tmpdir(), "kivo-cua-build-"));
  try {
    const source = join(root, "native", "dist", "CuaBridge.exe");
    const target = join(root, "daemon", "dist", "CuaBridge.exe");
    mkdirSync(join(root, "native", "dist"), { recursive: true });
    writeFileSync(source, Buffer.from("fresh bridge bytes"));
    syncBridgeArtifact(source, target);
    assert.deepEqual(readFileSync(target), readFileSync(source));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
