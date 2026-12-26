const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const skillHub = require("../electron/skill-hub.cjs");

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

test("v0.8.4 MCP sync supports Codex config.toml & DeepSeek Harness cordis.patch.yml with secret redaction and byte-identical rollback", async () => {
  const tmpHome = await fsp.mkdtemp(path.join(os.tmpdir(), "kivo-v084-mcp-"));
  try {
    const codexDir = path.join(tmpHome, ".codex");
    const agyDir = path.join(tmpHome, ".gemini", "antigravity");
    const dshDir = path.join(tmpHome, ".dsh", "profiles", "desktop");
    await fsp.mkdir(codexDir, { recursive: true });
    await fsp.mkdir(agyDir, { recursive: true });
    await fsp.mkdir(dshDir, { recursive: true });

    const origToml = [
      "# User custom Codex global config",
      'model = "gpt-5.2-codex"',
      "",
      "[mcp_servers.matlab]",
      "args = ['--headless']",
      "command = 'C:\\Users\\Demo\\.matlab\\matlab-mcp-server.exe'",
      "",
      "[projects.'E:\\Kivo-Dev\\Kivo']",
      'trust_level = "trusted"',
      "",
      '[plugins."browser@openai-bundled"]',
      "enabled = true",
      "",
    ].join("\r\n");

    const origDshYaml = [
      "# Your patch layer for this dsh profile, applied after every bundle layer:",
      "- id: ui-settings-general",
      '  name: "@deepseek-ai/dsh-client-ui-settings-general"',
      "  config:",
      "    welcomeNoticeVersion: 2026-08-13.1",
      "- id: ui-theme",
      '  name: "@deepseek-ai/dsh-client-ui-theme"',
      "  config:",
      "    preference: dark",
      "",
    ].join("\n");

    const origAgyJson =
      JSON.stringify(
        {
          mcpServers: {
            "chrome-devtools": {
              command: "npx",
              args: ["-y", "chrome-devtools-mcp@latest"],
              env: {
                DEVTOOLS_API_KEY: "sk-live-supersecret99999",
              },
            },
          },
        },
        null,
        2,
      ) + "\n";

    const tomlPath = path.join(codexDir, "config.toml");
    const dshPath = path.join(dshDir, "cordis.patch.yml");
    const agyPath = path.join(agyDir, "mcp_config.json");
    await fsp.writeFile(tomlPath, origToml, "utf8");
    await fsp.writeFile(dshPath, origDshYaml, "utf8");
    await fsp.writeFile(agyPath, origAgyJson, "utf8");

    const origTomlHash = sha256(await fsp.readFile(tomlPath));
    const origDshHash = sha256(await fsp.readFile(dshPath));

    // 1. Scan discovers Codex TOML + Antigravity JSON + DSH YAML and redacts secrets
    const scanned = await skillHub.mcpScan(tmpHome);
    assert.equal(scanned.agents.some((a) => a.agent === "codex" && a.exists && a.count === 1), true);
    assert.equal(scanned.agents.some((a) => a.agent === "dsh" && a.exists && a.count === 0), true);
    const chromeSrv = scanned.servers.find((s) => s.name === "chrome-devtools");
    const matlabSrv = scanned.servers.find((s) => s.name === "matlab");
    assert.ok(chromeSrv, "chrome-devtools discovered");
    assert.ok(matlabSrv, "matlab discovered from Codex config.toml");
    assert.equal(chromeSrv.envPreview.DEVTOOLS_API_KEY.includes("supersecret"), false, "secret must be redacted");

    // 2. Preview & Apply: add chrome-devtools to Codex & DSH, keep matlab in Codex
    const bindings = [
      { server: "matlab", agent: "codex" },
      { server: "chrome-devtools", agent: "antigravity" },
      { server: "chrome-devtools", agent: "codex" },
      { server: "chrome-devtools", agent: "dsh" },
    ];
    const preview = await skillHub.mcpPreview({ bindings }, tmpHome);
    assert.equal(preview.summary.add, 2);
    assert.equal(preview.summary.remove, 0);

    const applied = await skillHub.mcpApply({ bindings }, tmpHome);
    assert.equal(applied.ok, true);
    assert.equal(applied.changed, 2);

    // Verify untouched TOML & YAML sections survived intact
    const nextToml = await fsp.readFile(tomlPath, "utf8");
    assert.equal(nextToml.includes("# User custom Codex global config"), true);
    assert.equal(nextToml.includes("[projects.'E:\\Kivo-Dev\\Kivo']"), true);
    assert.equal(nextToml.includes('[plugins."browser@openai-bundled"]'), true);
    assert.equal(nextToml.includes("[mcp_servers.chrome-devtools]"), true);

    const nextDsh = await fsp.readFile(dshPath, "utf8");
    assert.equal(nextDsh.includes("id: ui-settings-general"), true);
    assert.equal(nextDsh.includes("id: ui-theme"), true);
    assert.equal(nextDsh.includes("id: mcp-chrome-devtools"), true);

    const rescanned = await skillHub.mcpScan(tmpHome);
    const chromeAfter = rescanned.servers.find((s) => s.name === "chrome-devtools");
    assert.deepEqual(chromeAfter.installedIn.sort(), ["antigravity", "codex", "dsh"]);

    // 3. Rollback restores exact SHA-256 bytes of both config.toml and cordis.patch.yml
    const rb = await skillHub.mcpRollback(tmpHome);
    assert.equal(rb.ok, true);
    assert.equal(sha256(await fsp.readFile(tomlPath)), origTomlHash);
    assert.equal(sha256(await fsp.readFile(dshPath)), origDshHash);
  } finally {
    await fsp.rm(tmpHome, { recursive: true, force: true }).catch(() => {});
  }
});

test("v0.8.4 full-repo copy & dialog audit: zero non-regex '主控' strings across web/electron/packages and zero raw showErrorBox", () => {
  const repoRoot = path.resolve(__dirname, "../../..");
  const scanRoots = [
    path.join(repoRoot, "apps/desktop-pet/web/src"),
    path.join(repoRoot, "apps/desktop-pet/electron"),
    path.join(repoRoot, "packages/cloud-server/src"),
    path.join(repoRoot, "packages/local-daemon/src"),
    path.join(repoRoot, "packages/protocol/src"),
  ];

  function walk(dir) {
    const out = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) out.push(...walk(full));
      else if (/\.(ts|tsx|cjs)$/.test(ent.name)) out.push(full);
    }
    return out;
  }

  const offenders = [];
  for (const root of scanRoots) {
    for (const file of walk(root)) {
      const rel = path.relative(repoRoot, file).replace(/\\/g, "/");
      const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
      lines.forEach((line, idx) => {
        if (!line.includes("主控")) return;
        // Spoken user-input regex aliases in pilotPlan.ts are intentionally preserved so users saying "传到主控" still parse
        if (rel === "apps/desktop-pet/web/src/lib/pilotPlan.ts" && /\/.*主控.*\//.test(line)) return;
        offenders.push(`${rel}:${idx + 1}: ${line.trim()}`);
      });
    }
  }
  assert.deepEqual(offenders, [], `Found legacy '主控' strings:\n${offenders.join("\n")}`);

  // Native dialog audit across electron/*.cjs AND renderer web/src/**
  const electronDir = path.join(repoRoot, "apps/desktop-pet/electron");
  const nativeElectronHits = [];
  for (const file of walk(electronDir)) {
    const rel = path.relative(repoRoot, file).replace(/\\/g, "/");
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (line.includes("showErrorBox")) {
        nativeElectronHits.push(`${rel}:${idx + 1}: ${line.trim()}`);
      }
      if (line.includes("showMessageBox")) {
        // Only the single destroyed-window headless fallback inside confirmInConsole in main.cjs is permitted
        const isHeadlessFallback =
          rel === "apps/desktop-pet/electron/main.cjs" &&
          lines.slice(Math.max(0, idx - 3), idx + 1).some((l) => l.includes("destroyed-window emergency fallback"));
        if (!isHeadlessFallback) {
          nativeElectronHits.push(`${rel}:${idx + 1}: ${line.trim()}`);
        }
      }
    });
  }
  assert.deepEqual(nativeElectronHits, [], `Found native Electron dialogs outside headless fallback:\n${nativeElectronHits.join("\n")}`);

  const webSrcDir = path.join(repoRoot, "apps/desktop-pet/web/src");
  const nativeWebHits = [];
  for (const file of walk(webSrcDir)) {
    const rel = path.relative(repoRoot, file).replace(/\\/g, "/");
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (/\bwindow\.(confirm|alert|prompt)\s*\(/.test(line) || /(?:^|[^.\w])(alert|prompt)\s*\(/.test(line)) {
        nativeWebHits.push(`${rel}:${idx + 1}: ${line.trim()}`);
      }
    });
  }
  assert.deepEqual(nativeWebHits, [], `Found native browser window.confirm/alert/prompt calls in renderer:\n${nativeWebHits.join("\n")}`);

  const mainSrc = fs.readFileSync(path.join(repoRoot, "apps/desktop-pet/electron/main.cjs"), "utf8");
  assert.equal(mainSrc.includes("kivo:confirm-request"), true, "main.cjs must send in-app kivo:confirm-request");

  // S5.5 Guard: every runtime dependency of local-daemon and cloud-server must be staged into runtime/node_modules in electron-builder.yml
  const builderYml = fs.readFileSync(path.join(repoRoot, "apps/desktop-pet/electron-builder.yml"), "utf8");
  for (const pkgRel of ["packages/local-daemon/package.json", "packages/cloud-server/package.json"]) {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, pkgRel), "utf8"));
    for (const dep of Object.keys(pkg.dependencies || {})) {
      if (dep === "@kivo/daemon" || dep === "@kivo/cloud") continue;
      assert.equal(
        builderYml.includes(`to: runtime/node_modules/${dep}`),
        true,
        `${pkgRel} runtime dependency '${dep}' is missing from electron-builder.yml extraResources!`,
      );
    }
  }
});
