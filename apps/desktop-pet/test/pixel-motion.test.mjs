import test from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";

function loadTsModule(relPath) {
  const source = buildSync({
    entryPoints: [fileURLToPath(new URL(relPath, import.meta.url))],
    bundle: true,
    format: "esm",
    write: false,
  }).outputFiles[0].contents;
  return import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
}

const sprites = await loadTsModule("../web/src/components/pixel/sprites.ts");
const seated = await loadTsModule("../web/src/components/pixel/SeatedDeskBot.tsx");

function serializeFrame(frame) {
  return JSON.stringify(
    [...frame].sort((a, b) => a.c.localeCompare(b.c)).map((p) => `${p.c}:${p.d}`),
  );
}

const ANIMATED_ACTIVITIES = [
  "idle",
  "sleeping",
  "paused",
  "thinking",
  "typing",
  "terminal",
  "searching",
  "reading",
  "operating",
  "chatting",
  "waiting",
  "error",
  "done",
  "talking",
  "listening",
];

test("S3: every animated v2 pixel state has >= 6 frames and zero identical adjacent frames", () => {
  for (const act of ANIMATED_ACTIVITIES) {
    const set = sprites.pixelFrames(act, "pearl", "#60a5fa", [0, 0], { variant: "v2" });
    const minExpected = act === "idle" ? 12 : act === "done" ? 10 : 6;
    assert.ok(
      set.frames.length >= minExpected,
      `${act} expected >= ${minExpected} frames, got ${set.frames.length}`,
    );
    for (let i = 0; i < set.frames.length; i++) {
      const curr = serializeFrame(set.frames[i]);
      const next = serializeFrame(set.frames[(i + 1) % set.frames.length]);
      assert.notEqual(
        curr,
        next,
        `${act} has identical adjacent frames at ${i} -> ${(i + 1) % set.frames.length}`,
      );
    }
  }
});

test("S3: 3-frame transition bridges exist for state changes with zero identical adjacent frames", () => {
  const pairs = [
    ["idle", "typing"],
    ["typing", "terminal"],
    ["terminal", "thinking"],
    ["thinking", "waiting"],
    ["waiting", "done"],
    ["typing", "error"],
    ["done", "idle"],
  ];
  for (const [from, to] of pairs) {
    const tr = sprites.pixelTransitionFrames(from, to, "pearl", "#60a5fa");
    assert.equal(tr.frames.length, 3, `${from}->${to} must produce 3 bridge frames`);
    assert.notEqual(serializeFrame(tr.frames[0]), serializeFrame(tr.frames[1]), `${from}->${to} tr 0==1`);
    assert.notEqual(serializeFrame(tr.frames[1]), serializeFrame(tr.frames[2]), `${from}->${to} tr 1==2`);
  }
});

test("S2: 16/24px micro frames render simplified clean sprites for all activities", () => {
  for (const act of [...ANIMATED_ACTIVITIES, "offline"]) {
    const fullMap = sprites.samplePixelFrameMap("v2", act, 0, { micro: false });
    const microMap = sprites.samplePixelFrameMap("v2", act, 0, { micro: true });
    assert.ok(microMap.size >= 80, `${act} micro frame should have visible body pixels (got ${microMap.size})`);
    assert.ok(
      microMap.size < fullMap.size,
      `${act} micro frame (${microMap.size} px) must be simpler than 32x32 full frame (${fullMap.size} px)`,
    );
  }
});

test("S2: unified v2 appearance differs from legacy v1 by >= 20% pixels across all 4 body skins", () => {
  for (const body of ["pearl", "obsidian", "mint", "sakura"]) {
    const v1 = sprites.samplePixelFrameMap("v1", "idle", 0, { body });
    const v2 = sprites.samplePixelFrameMap("v2", "idle", 0, { body });
    const allCoords = new Set([...v1.keys(), ...v2.keys()]);
    let diff = 0;
    for (const k of allCoords) {
      if (v1.get(k) !== v2.get(k)) diff++;
    }
    const ratio = diff / Math.max(1, allCoords.size);
    assert.ok(
      ratio >= 0.2,
      `v2 ${body} must differ from v1 by >= 20% pixels (got ${(ratio * 100).toFixed(1)}%)`,
    );
  }
});

test("S1 & S2: single unified character silhouette across all Agent theme accents, with 3-zone accent tinting", () => {
  const accents = ["#60a5fa", "#10b981", "#e8926a", "#38bdf8", "#a78bfa", "#34d399"];
  const baseMap = sprites.samplePixelFrameMap("v2", "idle", 0, { accent: accents[0] });
  const baseCoords = [...baseMap.keys()].sort((a, b) => a - b);

  for (const acc of accents.slice(1)) {
    const nextMap = sprites.samplePixelFrameMap("v2", "idle", 0, { accent: acc });
    const nextCoords = [...nextMap.keys()].sort((a, b) => a - b);
    assert.deepEqual(nextCoords, baseCoords, `silhouette must be 100% unified across accent ${acc}`);

    // Verify accent appears in all 3 regions: ears (x <= 7 or x >= 24), visor eyes (y in 10..16), chest lamp (y >= 19)
    let earDiff = 0;
    let eyeDiff = 0;
    let chestDiff = 0;
    for (const k of baseCoords) {
      if (baseMap.get(k) !== nextMap.get(k)) {
        const y = Math.floor(k / 32);
        const x = k % 32;
        if (x <= 7 || x >= 24) earDiff++;
        else if (y >= 9 && y <= 17) eyeDiff++;
        else if (y >= 19 && y <= 24) chestDiff++;
      }
    }
    assert.ok(earDiff > 0, `accent ${acc} must tint ears`);
    assert.ok(eyeDiff > 0, `accent ${acc} must tint eyes/halo`);
    assert.ok(chestDiff > 0, `accent ${acc} must tint chest lamp`);
  }
});

test("S3: SeatedDeskBot v2 renders 8 distinct frames per desk mode with zero identical adjacent frames", () => {
  const modes = ["typing", "terminal", "operating", "searching", "thinking", "done", "error", "idle"];
  for (const mode of modes) {
    const frames = Array.from({ length: 8 }, (_, f) =>
      JSON.stringify(seated.buildSeatedFrame(mode, f, "pearl", "#60a5fa", 0, "v2", false)),
    );
    for (let i = 0; i < 8; i++) {
      assert.notEqual(
        frames[i],
        frames[(i + 1) % 8],
        `SeatedDeskBot v2 mode=${mode} has identical adjacent frames at ${i} -> ${(i + 1) % 8}`,
      );
    }
  }
});
