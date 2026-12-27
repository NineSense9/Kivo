const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const skillHub = require("../electron/skill-hub.cjs");

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

test("v0.8.7 mcpKivoConfigure writes & removes per-Agent HTTP MCP URLs across Codex/Claude/Antigravity/Cursor with byte-identical rollback", async () => {
  const tmpHome = await fsp.mkdtemp(path.join(os.tmpdir(), "kivo-v087-mcpcfg-"));
  try {
    const codexDir = path.join(tmpHome, ".codex");
    const agyDir = path.join(tmpHome, ".gemini", "antigravity");
    const cursorDir = path.join(tmpHome, ".cursor");
    await fsp.mkdir(codexDir, { recursive: true });
    await fsp.mkdir(agyDir, { recursive: true });
    await fsp.mkdir(cursorDir, { recursive: true });

    const origToml = [
      "# User Codex Settings",
      'model = "gpt-5.2-codex"',
      "",
      "[mcp_servers.existing_tool]",
      "command = 'npx'",
      "args = ['-y', 'demo-mcp']",
      "",
    ].join("\r\n");
    const origClaude = JSON.stringify({ theme: "dark", mcpServers: { github: { command: "gh-mcp" } } }, null, 2) + "\n";
    const origAgy = JSON.stringify({ mcpServers: { "chrome-devtools": { command: "npx" } } }, null, 2) + "\n";

    const tomlPath = path.join(codexDir, "config.toml");
    const claudePath = path.join(tmpHome, ".claude.json");
    const agyPath = path.join(agyDir, "mcp_config.json");
    const cursorPath = path.join(cursorDir, "mcp.json");

    await fsp.writeFile(tomlPath, origToml, "utf8");
    await fsp.writeFile(claudePath, origClaude, "utf8");
    await fsp.writeFile(agyPath, origAgy, "utf8");

    const origTomlSha = sha256(await fsp.readFile(tomlPath));
    const origClaudeSha = sha256(await fsp.readFile(claudePath));
    const origAgySha = sha256(await fsp.readFile(agyPath));

    // Reject non-loopback URLs
    await assert.rejects(
      () =>
        skillHub.mcpKivoConfigure(
          { agentUrls: { codex: "http://192.168.1.9:4730/mcp/kivo_mcp_codex_abc" } },
          tmpHome,
        ),
      /非本机回环/,
    );

    // 1. Write independent per-agent token URLs to all 4 targets
    const res = await skillHub.mcpKivoConfigure(
      {
        agentUrls: {
          codex: "http://127.0.0.1:4730/mcp/kivo_mcp_codex_tok111",
          "claude-code": "http://127.0.0.1:4730/mcp/kivo_mcp_claude_tok222",
          antigravity: "http://127.0.0.1:4730/mcp/kivo_mcp_agy_tok333",
          cursor: "http://127.0.0.1:4730/mcp/kivo_mcp_cursor_tok444",
        },
      },
      tmpHome,
    );
    assert.equal(res.ok, true);
    assert.equal(res.changed, 4);

    const status1 = await skillHub.mcpKivoStatus(tmpHome);
    assert.deepEqual(status1.installedAgents, {
      codex: true,
      "claude-code": true,
      antigravity: true,
      cursor: true,
    });
    assert.equal(status1.hasBackup, true);

    // Verify native schema per client + untouched sibling settings
    const tomlAfter = await fsp.readFile(tomlPath, "utf8");
    assert.equal(tomlAfter.includes("[mcp_servers.existing_tool]"), true);
    assert.equal(tomlAfter.includes("[mcp_servers.kivo-orchestrator]"), true);
    assert.equal(tomlAfter.includes("http://127.0.0.1:4730/mcp/kivo_mcp_codex_tok111"), true);

    const claudeAfter = JSON.parse(await fsp.readFile(claudePath, "utf8"));
    assert.equal(claudeAfter.theme, "dark");
    assert.equal(claudeAfter.mcpServers.github.command, "gh-mcp");
    assert.deepEqual(claudeAfter.mcpServers["kivo-orchestrator"], {
      type: "http",
      url: "http://127.0.0.1:4730/mcp/kivo_mcp_claude_tok222",
    });

    const agyAfter = JSON.parse(await fsp.readFile(agyPath, "utf8"));
    assert.deepEqual(agyAfter.mcpServers["kivo-orchestrator"], {
      serverUrl: "http://127.0.0.1:4730/mcp/kivo_mcp_agy_tok333",
    });

    const cursorAfter = JSON.parse(await fsp.readFile(cursorPath, "utf8"));
    assert.deepEqual(cursorAfter.mcpServers["kivo-orchestrator"], {
      url: "http://127.0.0.1:4730/mcp/kivo_mcp_cursor_tok444",
    });

    // 2. Rollback restores exact SHA-256 bytes of pre-existing files and deletes newly created cursor/mcp.json
    const rb = await skillHub.mcpRollback(tmpHome);
    assert.equal(rb.ok, true);
    assert.equal(sha256(await fsp.readFile(tomlPath)), origTomlSha);
    assert.equal(sha256(await fsp.readFile(claudePath)), origClaudeSha);
    assert.equal(sha256(await fsp.readFile(agyPath)), origAgySha);
    assert.equal(fs.existsSync(cursorPath), false);
  } finally {
    await fsp.rm(tmpHome, { recursive: true, force: true }).catch(() => {});
  }
});

test("v0.8.7 Electron main, preload, history & stdio MCP bridge syntax and contract audit", () => {
  const electronDir = path.resolve(__dirname, "../electron");
  for (const file of ["main.cjs", "preload.cjs", "history.cjs", "library.cjs", "library-worker.cjs", "skill-hub.cjs", "kivo-mcp-bridge.cjs"]) {
    execFileSync(process.execPath, ["--check", path.join(electronDir, file)], { stdio: "pipe" });
  }

  const mainSrc = fs.readFileSync(path.join(electronDir, "main.cjs"), "utf8");
  const preloadSrc = fs.readFileSync(path.join(electronDir, "preload.cjs"), "utf8");
  const historySrc = fs.readFileSync(path.join(electronDir, "history.cjs"), "utf8");

  // Default hotkey must be Ctrl+Alt+K (CommandOrControl+Alt+K), never Alt+Space by default
  assert.match(mainSrc, /let currentQuickHotkey = "CommandOrControl\+Alt\+K"/);
  assert.match(mainSrc, /\["resume", "unlock-screen", "on-battery", "on-ac", "suspend"\]/);
  assert.match(mainSrc, /powerMonitor\?\.on\?\./);
  assert.match(mainSrc, /kivo:stat-local-file/);
  assert.match(preloadSrc, /webUtils\.getPathForFile/);
  assert.match(preloadSrc, /getDesktopPrefs/);
  assert.match(preloadSrc, /onQuickDispatch/);
  assert.match(preloadSrc, /onPowerState/);
  // Updated local history confirmation text explaining 5 agents + local-only raw transcripts + optional redacted handoff cards
  assert.match(historySrc, /Antigravity/);
  assert.match(historySrc, /交接卡/);
});
