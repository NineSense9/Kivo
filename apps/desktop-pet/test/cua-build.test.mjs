import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { syncBridgeArtifact } = require("../../../packages/local-daemon/native/build.cjs");

test("daemon build syncs freshly compiled CuaBridge.exe and ReadGuard.exe to runtime dist", () => {
  const root = mkdtempSync(join(tmpdir(), "kivo-cua-build-"));
  try {
    mkdirSync(join(root, "native", "dist"), { recursive: true });
    for (const bin of ["CuaBridge.exe", "ReadGuard.exe"]) {
      const source = join(root, "native", "dist", bin);
      const target = join(root, "daemon", "dist", bin);
      writeFileSync(source, Buffer.from(`fresh ${bin} bytes`));
      syncBridgeArtifact(source, target);
      assert.deepEqual(readFileSync(target), readFileSync(source));
    }
    const buildSrc = readFileSync(new URL("../../../packages/local-daemon/native/build.cjs", import.meta.url), "utf8");
    assert.ok(buildSrc.includes('"CuaBridge.exe"') && buildSrc.includes('"ReadGuard.exe"'));
    assert.ok(buildSrc.includes('syncBridgeArtifact(path.join(nativeDist, "ReadGuard.exe")'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
