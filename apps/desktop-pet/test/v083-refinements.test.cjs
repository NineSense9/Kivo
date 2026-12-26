const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const store = require("../electron/memory-store.cjs");
const hub = require("../electron/skill-hub.cjs");

test("v0.8.3 global rules: bounded marker injection preserves hand-written AGENTS.md, updates in-place, redacts secrets, and rolls back byte-identically", async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-v083-rules-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));

  const codexDir = path.join(home, ".codex");
  await fs.mkdir(codexDir, { recursive: true });
  const originalAgentsMd = "# My Personal Rules\n\n- Always run tests first.\n- Keep commits atomic.\n";
  await fs.writeFile(path.join(codexDir, "AGENTS.md"), originalAgentsMd, "utf8");

  // 1. Preview apply to Codex (existing file) and Claude Code (new file)
  const preview = await store.globalRulesPreview(
    {
      promptId: "doc-spec-1",
      title: "毕设文档规范",
      body: "中文正文使用宋体，首行缩进 2 字符。\n测试密钥 sk-abcdefghijklmnopqrstuvwxyz123456 绝不入库。",
      agents: ["codex", "claude-code"],
      mode: "apply",
    },
    home,
  );
  assert.equal(preview.items.length, 2);
  assert.equal(preview.items.find((i) => i.agent === "codex").action, "update");
  assert.equal(preview.items.find((i) => i.agent === "claude-code").action, "create");

  // 2. Apply and verify user's hand-written content is untouched while secret is redacted
  const applied = await store.globalRulesApply(
    {
      promptId: "doc-spec-1",
      title: "毕设文档规范",
      body: "中文正文使用宋体，首行缩进 2 字符。\n测试密钥 sk-abcdefghijklmnopqrstuvwxyz123456 绝不入库。",
      agents: ["codex", "claude-code"],
    },
    home,
  );
  assert.equal(applied.changed, 2);
  const afterCodex = await fs.readFile(path.join(codexDir, "AGENTS.md"), "utf8");
  assert.ok(afterCodex.startsWith("# My Personal Rules\n\n- Always run tests first."));
  assert.ok(afterCodex.includes("<!-- KIVO:PROMPT:doc-spec-1:START -->"));
  assert.ok(afterCodex.includes("中文正文使用宋体"));
  assert.equal(afterCodex.includes("sk-abcdefghijklmnopqrstuvwxyz123456"), false);

  // 3. Re-applying updated body updates in-place (still exactly 1 START marker!)
  await store.globalRulesApply(
    {
      promptId: "doc-spec-1",
      title: "毕设文档规范 v2",
      body: "中文使用宋体，英文使用 Times New Roman。",
      agents: ["codex"],
    },
    home,
  );
  const updatedCodex = await fs.readFile(path.join(codexDir, "AGENTS.md"), "utf8");
  assert.equal((updatedCodex.match(/<!-- KIVO:PROMPT:doc-spec-1:START -->/g) || []).length, 1);
  assert.ok(updatedCodex.includes("Times New Roman"));
  assert.ok(updatedCodex.includes("# My Personal Rules"));

  // 4. Remove removes ONLY the bounded marker block and keeps user's hand-written rules intact
  await store.globalRulesRemove({ promptId: "doc-spec-1", agents: ["codex"] }, home);
  const afterRemove = await fs.readFile(path.join(codexDir, "AGENTS.md"), "utf8");
  assert.equal(afterRemove, originalAgentsMd);

  // 5. Rollback of a fresh apply restores exact original bytes and deletes newly created file
  const home2 = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-v083-rules-rb-"));
  t.after(() => fs.rm(home2, { recursive: true, force: true }));
  await fs.mkdir(path.join(home2, ".codex"), { recursive: true });
  await fs.writeFile(path.join(home2, ".codex", "AGENTS.md"), originalAgentsMd, "utf8");

  await store.globalRulesApply(
    {
      promptId: "rule-rb",
      title: "回滚测试",
      body: "严格校对图表编号。",
      agents: ["codex", "antigravity"],
    },
    home2,
  );
  assert.equal(
    await fs.stat(path.join(home2, ".gemini", "GEMINI.md")).then(() => true).catch(() => false),
    true,
  );
  const rb = await store.globalRulesRollback({}, home2);
  assert.equal(rb.restored, 2);
  assert.equal(await fs.readFile(path.join(home2, ".codex", "AGENTS.md"), "utf8"), originalAgentsMd);
  assert.equal(
    await fs.stat(path.join(home2, ".gemini", "GEMINI.md")).then(() => true).catch(() => false),
    false,
  );
});

test("v0.8.3 Skill Hub conflict recommendation follows version > mtime(>=60s) > source tier > ambiguous, and diffSkillFiles works", async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-v083-skill-rec-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));

  // Case 1: explicit frontmatter version wins even if timestamps match
  const vOldDir = path.join(home, ".claude", "skills", "paper-cite");
  const vNewDir = path.join(home, ".codex", "skills", "paper-cite");
  await fs.mkdir(vOldDir, { recursive: true });
  await fs.mkdir(vNewDir, { recursive: true });
  await fs.writeFile(path.join(vOldDir, "SKILL.md"), "---\nname: paper-cite\nversion: 1.1.0\ndescription: old\n---\nOld line\n", "utf8");
  await fs.writeFile(path.join(vNewDir, "SKILL.md"), "---\nname: paper-cite\nversion: 2.0.0\ndescription: new\n---\nNew line\n", "utf8");

  // Case 2: no version, timestamps within 60s -> native agent dir beats Antigravity plugin dir
  const plugDir = path.join(home, ".gemini", "config", "plugins", "chem", "skills", "pubmed-db");
  const nativeDir = path.join(home, ".gemini", "config", "skills", "pubmed-db");
  await fs.mkdir(plugDir, { recursive: true });
  await fs.mkdir(nativeDir, { recursive: true });
  await fs.writeFile(path.join(plugDir, "SKILL.md"), "---\nname: pubmed-db\ndescription: plugin copy\n---\nPlugin\n", "utf8");
  await fs.writeFile(path.join(nativeDir, "SKILL.md"), "---\nname: pubmed-db\ndescription: user tuned\n---\nTuned\n", "utf8");

  // Case 3: no version, both inside plugin dirs, timestamps >= 3 days apart -> newer mtime wins
  const plugOld = path.join(home, ".gemini", "config", "plugins", "p1", "skills", "wf-creator");
  const plugNew = path.join(home, ".gemini", "config", "plugins", "p2", "skills", "wf-creator");
  await fs.mkdir(plugOld, { recursive: true });
  await fs.mkdir(plugNew, { recursive: true });
  const oldFile = path.join(plugOld, "SKILL.md");
  const newFile = path.join(plugNew, "SKILL.md");
  await fs.writeFile(oldFile, "---\nname: wf-creator\ndescription: 7d ago\n---\n7d\n", "utf8");
  await fs.writeFile(newFile, "---\nname: wf-creator\ndescription: 1d ago\n---\n1d\n", "utf8");
  const nowSec = Date.now() / 1000;
  await fs.utimes(oldFile, nowSec - 7 * 86400, nowSec - 7 * 86400);
  await fs.utimes(newFile, nowSec - 86400, nowSec - 86400);

  const scanned = await hub.scan(null, { home });

  const citeRec = scanned.find((r) => r.name === "paper-cite" && r.recommended);
  assert.ok(citeRec);
  assert.equal(citeRec.version, "2.0.0");
  assert.match(citeRec.recommendReason, /版本号较新/);

  const pubmedRec = scanned.find((r) => r.name === "pubmed-db" && r.recommended);
  assert.ok(pubmedRec);
  assert.ok(pubmedRec.sourceLabels.includes("Antigravity"));

  const wfRec = scanned.find((r) => r.name === "wf-creator" && r.recommended);
  assert.ok(wfRec);
  assert.equal(wfRec.description, "1d ago");

  // Diff two SKILL.md files
  const diff = await hub.diffSkillFiles({ leftPath: oldFile, rightPath: newFile });
  assert.ok(diff.diffCount >= 2);
  await assert.rejects(hub.diffSkillFiles({ leftPath: oldFile, rightPath: path.join(home, "other.txt") }), /SKILL\.md/);
});

test("v0.8.3 MCP cross-agent scan, secret-redacted preview, atomic apply, and byte-identical rollback", async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-v083-mcp-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));

  const claudeJsonPath = path.join(home, ".claude.json");
  const originalClaudeObj = {
    theme: "dark",
    numStartups: 42,
    mcpServers: {
      "chrome-devtools": {
        command: "npx",
        args: ["-y", "chrome-devtools-mcp@latest"],
        env: { BROWSER_API_KEY: "sk-super-secret-value-9999" },
      },
    },
  };
  const originalBytes = Buffer.from(JSON.stringify(originalClaudeObj, null, 2) + "\n", "utf8");
  await fs.writeFile(claudeJsonPath, originalBytes);

  const scan1 = await hub.mcpScan(home);
  assert.equal(scan1.servers.length, 1);
  assert.equal(scan1.servers[0].name, "chrome-devtools");
  // Secret env value MUST be redacted in UI scan output
  assert.equal(String(scan1.servers[0].envPreview.BROWSER_API_KEY).includes("super-secret"), false);

  const preview = await hub.mcpPreview(
    {
      bindings: [
        { server: "chrome-devtools", agent: "claude-code" },
        { server: "chrome-devtools", agent: "cursor" },
      ],
    },
    home,
  );
  assert.equal(preview.summary.add, 1);
  assert.equal(preview.changes[0].agent, "cursor");

  const applied = await hub.mcpApply(
    {
      bindings: [
        { server: "chrome-devtools", agent: "claude-code" },
        { server: "chrome-devtools", agent: "cursor" },
      ],
    },
    home,
  );
  assert.equal(applied.changed, 1);

  const cursorDoc = JSON.parse(await fs.readFile(path.join(home, ".cursor", "mcp.json"), "utf8"));
  assert.equal(cursorDoc.mcpServers["chrome-devtools"].env.BROWSER_API_KEY, "sk-super-secret-value-9999");

  const rb = await hub.mcpRollback(home);
  assert.equal(rb.restored, 1);
  assert.equal(
    await fs.stat(path.join(home, ".cursor", "mcp.json")).then(() => true).catch(() => false),
    false,
  );
  assert.deepEqual(await fs.readFile(claudeJsonPath), originalBytes);
});

test("v0.8.3 UI copy sweep: zero legacy '主控权限' or 'npm run dev:cloud' in frontend pages", async () => {
  const dispatchSrc = await fs.readFile(require.resolve("../web/src/pages/Dispatch.tsx"), "utf8");
  const alertsSrc = await fs.readFile(require.resolve("../web/src/pages/Alerts.tsx"), "utf8");
  const storeSrc = await fs.readFile(require.resolve("../web/src/lib/store.tsx"), "utf8");
  const appCss = await fs.readFile(require.resolve("../web/src/styles/app.css"), "utf8");

  assert.equal(dispatchSrc.includes("主控权限"), false);
  assert.equal(dispatchSrc.includes("允许主控取回文件"), false);
  assert.equal(alertsSrc.includes("npm run dev:cloud"), false);
  assert.equal(storeSrc.includes("npm run dev:cloud"), false);
  assert.ok(appCss.includes('input[type="checkbox"]'), "unified vector checkbox CSS must exist");
});
