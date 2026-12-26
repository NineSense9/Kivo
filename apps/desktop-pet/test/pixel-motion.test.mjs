import test from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import fs from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

// Bundle to a real file next to this test (not a data: URL) so `react` stays external and resolves to the
// same single copy that react-dom/server uses below.
async function loadTsModule(relPath) {
  const entry = fileURLToPath(new URL(relPath, import.meta.url));
  const out = fileURLToPath(new URL(`./.tmp-${relPath.replace(/[^\w]+/g, "_")}.mjs`, import.meta.url));
  buildSync({
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    outfile: out,
    external: ["react", "react-dom", "react/jsx-runtime"],
    logLevel: "silent",
  });
  try {
    return await import(pathToFileURL(out).href + `?t=${Date.now()}`);
  } finally {
    fs.rmSync(out, { force: true });
  }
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

test("S3: '减少动态效果' renders exactly one visible representative frame (no hidden sprite, no transition layer)", async () => {
  const pix = await loadTsModule("../web/src/components/pixel/PixelBot.tsx");
  const seat = await loadTsModule("../web/src/components/pixel/SeatedDeskBot.tsx");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const React = await import("react");
  for (const variant of ["v1", "v2"]) {
    const html = renderToStaticMarkup(
      React.createElement(pix.PixelBot, { activity: "typing", size: 64, variant, reduced: true }),
    );
    assert.equal((html.match(/class="pxf"/g) || []).length, 1, `${variant} reduced must render 1 frame`);
    assert.doesNotMatch(html, /animation:/, "reduced mode must not attach any frame animation");
    assert.doesNotMatch(html, /pxf-tr/);
    const full = renderToStaticMarkup(
      React.createElement(pix.PixelBot, { activity: "typing", size: 64, variant, reduced: false }),
    );
    assert.ok((full.match(/class="pxf"/g) || []).length >= 6, `${variant} normal motion keeps all frames`);
    assert.equal((full.match(/animation:/g) || []).length, 1, `${variant}: exactly ONE running animation per bot (sprite strip)`);
    assert.match(full, /steps\(\d+\)/);
  }
  const seatHtml = renderToStaticMarkup(
    React.createElement(seat.SeatedDeskBot, { activity: "typing", variant: "v2", reduced: true }),
  );
  assert.equal((seatHtml.match(/class="pxf"/g) || []).length, 1);
  const seatFull = renderToStaticMarkup(React.createElement(seat.SeatedDeskBot, { activity: "typing", variant: "v2", reduced: false }));
  assert.equal((seatFull.match(/class="pxf"/g) || []).length, 8);
  assert.equal((seatFull.match(/animation:/g) || []).length, 1, "seated v2: one strip animation instead of 8");
  assert.equal(pix.LIVE_BOT_VARIANT, "v2", "user approved v2 as the site-wide default");
});

test("S3: long-idle stretch frames differ from the normal idle loop", () => {
  const normal = sprites.pixelFrames("idle", "pearl", "#60a5fa", [0, 0], { variant: "v2" });
  const stretch = sprites.pixelFrames("idle", "pearl", "#60a5fa", [0, 0], { variant: "v2", longIdle: true });
  assert.equal(normal.frames.length, stretch.frames.length);
  const changed = normal.frames.filter((f, i) => serializeFrame(f) !== serializeFrame(stretch.frames[i])).length;
  assert.ok(changed >= 2, `long idle must add stretch poses (changed ${changed} frames)`);
});

test("Perf: rasterised SeatedDeskBot paths paint exactly the same opaque pixels as the original rect list, with far fewer nodes", () => {
  const W = 48, H = 42;
  const paintRects = (rects) => {
    const g = new Array(W * H);
    for (const r of rects) {
      if (r.o !== undefined && r.o < 1) continue;
      for (let y = Math.max(0, Math.floor(r.y)); y < Math.min(H, Math.ceil(r.y + r.h)); y++)
        for (let x = Math.max(0, Math.floor(r.x)); x < Math.min(W, Math.ceil(r.x + r.w)); x++) g[y * W + x] = r.c;
    }
    return g;
  };
  const paintPaths = (parts) => {
    const g = new Array(W * H);
    for (const p of parts) {
      if (p.o !== undefined && p.o < 1) continue;
      for (const m of p.d.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
        const x = +m[1], y = +m[2], w = +m[3];
        for (let i = 0; i < w; i++) g[y * W + x + i] = p.c;
      }
    }
    return g;
  };
  let rectNodes = 0, pathNodes = 0;
  for (const mode of ["typing", "terminal", "operating", "searching", "thinking", "done", "error", "idle"]) {
    for (let f = 0; f < 8; f++) {
      for (const light of [false, true]) {
        const rects = seated.buildSeatedFrame(mode, f, "pearl", "#60a5fa", f % 5, "v2", light);
        const parts = seated.rasterizeSeatedFrame(rects);
        assert.deepEqual(paintPaths(parts), paintRects(rects), `${mode} f${f} light=${light}`);
        rectNodes += rects.length;
        pathNodes += parts.length;
      }
    }
  }
  assert.ok(pathNodes * 2 < rectNodes, `expected >=2x fewer DOM nodes (rects ${rectNodes} -> paths ${pathNodes})`);
});

test("Perf: KivoBot v2 renders GPU-composited CSS box/root-svg layers with zero animated internal SVG <g> and honors reduced motion", async () => {
  const vec = await loadTsModule("../web/src/components/KivoBot.tsx");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const React = await import("react");
  for (const mood of ["idle", "running", "thinking", "waiting_approval", "done", "error", "sleeping", "offline"]) {
    const html = renderToStaticMarkup(
      React.createElement(vec.KivoBot, { mood, size: 64, accent: "#60a5fa", variant: "v2", shadow: true }),
    );
    assert.match(html, /^<span class="kbot kbot-v2 kbot--/, `v2 ${mood} must mount composited span stage`);
    // Internal <g> elements inside v2 layers must never carry animation classes (all animations live on span/svg boxes)
    assert.doesNotMatch(html, /<g[^>]*class="/, `v2 ${mood} must have zero animated internal <g> elements`);
  }
  const reducedHtml = renderToStaticMarkup(
    React.createElement(vec.KivoBot, { mood: "running", size: 64, variant: "v2", reduced: true }),
  );
  assert.match(reducedHtml, /kbot--reduced/, "reduced=true must attach kbot--reduced class");
});
