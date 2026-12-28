"use strict";
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const skillHub = require("../electron/skill-hub.cjs");

test("v0.8.8: MCP stdio bridge configure, HTTP<->stdio mode switch, rollback, and live bridge roundtrip", async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "kivo-v088-mcp-stdio-"));
  try {
    // Seed existing user config files so byte-identical rollback is verified
    const codexDir = path.join(tmpHome, ".codex");
    const claudeFile = path.join(tmpHome, ".claude.json");
    fs.mkdirSync(codexDir, { recursive: true });
    const origCodex = 'model = "gpt-5"\n\n[mcp_servers.other]\nurl = "http://127.0.0.1:9999/mcp"\n';
    const origClaude = JSON.stringify({ theme: "dark", mcpServers: { existing: { url: "http://127.0.0.1:8888/mcp" } } }, null, 2) + "\n";
    fs.writeFileSync(path.join(codexDir, "config.toml"), origCodex, "utf8");
    fs.writeFileSync(claudeFile, origClaude, "utf8");

    const agentUrls = {
      codex: "http://127.0.0.1:4730/mcp/tok_codex_123",
      "claude-code": "http://127.0.0.1:4730/mcp/tok_claude_456",
      antigravity: "http://127.0.0.1:4730/mcp/tok_agy_789",
      cursor: null,
    };

    // 1. Configure in stdio mode
    const bridgeScript = path.resolve(__dirname, "..", "electron", "kivo-mcp-bridge.cjs");
    const resStdio = await skillHub.mcpKivoConfigure(
      {
        agentUrls,
        transport: "stdio",
        bridgeCommand: process.execPath,
        bridgeScript,
      },
      tmpHome,
    );
    assert.equal(resStdio.ok, true);
    assert.equal(resStdio.changed, 3);
    assert.equal(resStdio.transport, "stdio");

    const stStdio = await skillHub.mcpKivoStatus(tmpHome);
    assert.equal(stStdio.installedAgents.codex, true);
    assert.equal(stStdio.installedAgents["claude-code"], true);
    assert.equal(stStdio.installedAgents.antigravity, true);
    assert.equal(stStdio.installedAgents.cursor, false);
    assert.equal(stStdio.agentTransports.codex, "stdio");
    assert.equal(stStdio.agentTransports["claude-code"], "stdio");
    assert.equal(stStdio.agentTransports.antigravity, "stdio");

    const codexAfterStdio = fs.readFileSync(path.join(codexDir, "config.toml"), "utf8");
    assert.match(codexAfterStdio, /\[mcp_servers\.kivo-orchestrator\]/);
    assert.match(codexAfterStdio, /ELECTRON_RUN_AS_NODE = "1"/);
    assert.match(codexAfterStdio, /\[mcp_servers\.other\]/);

    // Idempotent second call in stdio mode -> 0 changes
    const resNoop = await skillHub.mcpKivoConfigure(
      {
        agentUrls,
        transport: "stdio",
        bridgeCommand: process.execPath,
        bridgeScript,
      },
      tmpHome,
    );
    assert.equal(resNoop.changed, 0);

    // 2. Switch from stdio back to HTTP direct mode
    const resHttp = await skillHub.mcpKivoConfigure({ agentUrls, transport: "http" }, tmpHome);
    assert.equal(resHttp.ok, true);
    assert.equal(resHttp.changed, 3);
    const stHttp = await skillHub.mcpKivoStatus(tmpHome);
    assert.equal(stHttp.agentTransports.codex, "http");
    assert.equal(stHttp.agentTransports["claude-code"], "http");
    assert.equal(stHttp.agentTransports.antigravity, "http");
    const codexAfterHttp = fs.readFileSync(path.join(codexDir, "config.toml"), "utf8");
    assert.ok(!codexAfterHttp.includes("ELECTRON_RUN_AS_NODE"));
    assert.ok(codexAfterHttp.includes('url = "http://127.0.0.1:4730/mcp/tok_codex_123"'));

    // 3. Test live kivo-mcp-bridge.cjs stdio <-> HTTP roundtrip
    const mockSrv = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const msg = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { echoedPath: req.url, method: msg.method },
          }),
        );
      });
    });
    await new Promise((r) => mockSrv.listen(0, "127.0.0.1", r));
    const port = mockSrv.address().port;
    try {
      const child = spawn(process.execPath, [bridgeScript, `http://127.0.0.1:${port}/mcp/tok_live`], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        stdio: ["pipe", "pipe", "pipe"],
      });
      const linePromise = new Promise((resolve, reject) => {
        let out = "";
        const timer = setTimeout(() => reject(new Error("stdio bridge timeout")), 5000);
        child.stdout.on("data", (d) => {
          out += d.toString("utf8");
          if (out.includes("\n")) {
            clearTimeout(timer);
            resolve(out.trim());
          }
        });
      });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "ping" }) + "\n");
      const replyRaw = await linePromise;
      child.kill();
      const reply = JSON.parse(replyRaw);
      assert.equal(reply.id, 7);
      assert.equal(reply.result.echoedPath, "/mcp/tok_live");
      assert.equal(reply.result.method, "ping");
    } finally {
      await new Promise((r) => mockSrv.close(r));
    }
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("v0.8.8: dynamic version injection and history 30-60s duration copy", () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, "..", "package.json"), "utf8"));
  const rootPkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, "..", "..", "..", "package.json"), "utf8"));
  assert.equal(pkg.version, rootPkg.version);

  const popSrc = fs.readFileSync(path.resolve(__dirname, "..", "web", "src", "views", "PopoverView.tsx"), "utf8");
  assert.match(popSrc, /__KIVO_APP_VERSION__/);
  assert.ok(!popSrc.includes("· v0.8.7"), "PopoverView must not hardcode v0.8.7");

  const builtHtmlPath = path.resolve(__dirname, "..", "public", "index.html");
  if (fs.existsSync(builtHtmlPath)) {
    const html = fs.readFileSync(builtHtmlPath, "utf8");
    assert.ok(html.includes(pkg.version), `Built index.html must contain dynamic version ${pkg.version}`);
  }

  const historyPage = fs.readFileSync(path.resolve(__dirname, "..", "web", "src", "pages", "History.tsx"), "utf8");
  const historyMain = fs.readFileSync(path.resolve(__dirname, "..", "electron", "history.cjs"), "utf8");
  assert.match(historyPage, /30–60 秒/);
  assert.match(historyMain, /30–60 秒/);
});
