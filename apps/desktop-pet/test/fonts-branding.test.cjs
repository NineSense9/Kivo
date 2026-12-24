const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const desktopDir = path.resolve(__dirname, "..");
const publicDir = path.join(desktopDir, "public");
const fontsDir = path.join(publicDir, "fonts");
const srcDir = path.join(desktopDir, "web", "src");

test("R104 zero third-party brand names in font presets and all 4 Kivo preset names present", () => {
  const settingsSrc = fs.readFileSync(path.join(srcDir, "pages", "Settings.tsx"), "utf8");
  for (const forbidden of ["Claude 书卷", "Kimi 清润", "极客等宽风"]) {
    assert.equal(settingsSrc.includes(forbidden), false, `Forbidden preset label found: ${forbidden}`);
  }
  for (const expected of ["现代无衬线", "书卷衬线", "清润人文", "等宽极客"]) {
    assert.ok(settingsSrc.includes(expected), `Missing Kivo font preset: ${expected}`);
  }
});

test("R104 bundled open-license woff2 font suites exist in public/fonts and index.html is not bloated", () => {
  const cssPath = path.join(fontsDir, "kivo-fonts.css");
  const licPath = path.join(fontsDir, "LICENSES.md");
  const htmlPath = path.join(publicDir, "index.html");
  assert.ok(fs.existsSync(cssPath), "public/fonts/kivo-fonts.css missing");
  assert.ok(fs.existsSync(licPath), "public/fonts/LICENSES.md missing");
  assert.ok(fs.existsSync(htmlPath), "public/index.html missing");

  const css = fs.readFileSync(cssPath, "utf8");
  for (const family of ["Kivo Inter", "Kivo Source Serif", "Kivo Manrope", "Kivo JetBrains Mono", "Kivo WenKai", "Noto Sans SC Variable", "Noto Serif SC Variable"]) {
    assert.ok(css.includes(family), `Missing @font-face family: ${family}`);
  }
  // Verify every url(...) referenced in kivo-fonts.css actually exists on disk
  const refs = [...css.matchAll(/url\(["']?(\.\/[^)"']+)["']?\)/g)].map((m) => m[1]);
  assert.ok(refs.length >= 250, `Expected full unicode-range font slices, got ${refs.length}`);
  for (const rel of refs) {
    const abs = path.resolve(fontsDir, rel);
    assert.ok(fs.existsSync(abs), `Missing font asset referenced by CSS: ${rel}`);
  }

  const htmlBytes = fs.statSync(htmlPath).size;
  assert.ok(htmlBytes < 2 * 1024 * 1024, `public/index.html should stay lean (<2 MiB), got ${htmlBytes}`);
  const html = fs.readFileSync(htmlPath, "utf8");
  assert.ok(html.includes("./fonts/kivo-fonts.css"), "index.html must link relative ./fonts/kivo-fonts.css");
  assert.equal(html.includes("Claude 书卷"), false);
  assert.equal(html.includes("Kimi 清润"), false);
});

test("R104 updates.cjs uses in-app UpdateModal instead of native dialog.showMessageBox", () => {
  const updatesSrc = fs.readFileSync(path.join(desktopDir, "electron", "updates.cjs"), "utf8");
  assert.equal(updatesSrc.includes("showMessageBox"), false, "updates.cjs must not call native showMessageBox");
});
