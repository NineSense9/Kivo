"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

test("v0.8.9: Models.tsx protects unsaved voice form state against cluster_snapshot heartbeats", () => {
  const modelsSrc = fs.readFileSync(
    path.resolve(__dirname, "..", "web", "src", "pages", "Models.tsx"),
    "utf8",
  );
  assert.match(modelsSrc, /voiceDirtyRef/);
  assert.match(modelsSrc, /lastVoiceFpRef/);
  assert.match(modelsSrc, /if \(fp === lastVoiceFpRef\.current\) return;/);
  assert.match(modelsSrc, /if \(lastVoiceFpRef\.current && voiceDirtyRef\.current\) return;/);
  assert.match(modelsSrc, /markVoiceDirty\(\)/);
  assert.match(modelsSrc, /有未保存改动/);
});

test("v0.8.9: store.tsx stabilizes voiceProfile/llmProfile and sends cloudHeaders on testModel & alerts endpoints", () => {
  const storeSrc = fs.readFileSync(
    path.resolve(__dirname, "..", "web", "src", "lib", "store.tsx"),
    "utf8",
  );
  assert.match(storeSrc, /stableVoiceProfileJson/);
  assert.match(storeSrc, /stableLlmProfileJson/);
  assert.match(storeSrc, /\/api\/llm\/test`[\s\S]{0,120}headers: cloudHeaders/);
  assert.match(storeSrc, /\/api\/alerts\/config`[\s\S]{0,120}headers: cloudHeaders/);
  assert.match(storeSrc, /\/api\/alerts\/test`[\s\S]{0,120}headers: cloudHeaders/);
});
