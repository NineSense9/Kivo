const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const hub = require("../electron/skill-hub.cjs");

async function setupHome() {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-r102-hub-"));
  const codexAlpha = path.join(home, ".codex", "skills", "doc-style");
  const agyAlpha = path.join(home, ".gemini", "config", "plugins", "writing", "skills", "doc-style");
  const claudeConflict = path.join(home, ".claude", "skills", "doc-style");
  const unmanagedExisting = path.join(home, ".codex", "skills", "existing-personal");

  await fs.mkdir(path.join(codexAlpha, "scripts"), { recursive: true });
  await fs.mkdir(path.join(agyAlpha, "scripts"), { recursive: true });
  await fs.mkdir(claudeConflict, { recursive: true });
  await fs.mkdir(unmanagedExisting, { recursive: true });

  const v1 = "---\nname: doc-style\ndescription: 统一文档与论文格式规范\n---\n按标准模板输出 Markdown 与 DOCX。";
  const v2 = "---\nname: doc-style\ndescription: 精简版文档规范（冲突测试）\n---\n仅检查标题层级与参考文献格式。";
  const personal = "---\nname: existing-personal\ndescription: 未纳管的个人 Skill\n---\n绝不能被误删。";

  await fs.writeFile(path.join(codexAlpha, "SKILL.md"), v1, "utf8");
  await fs.writeFile(path.join(codexAlpha, "scripts", "lint.py"), "print('v1')\n", "utf8");
  await fs.writeFile(path.join(agyAlpha, "SKILL.md"), v1, "utf8");
  await fs.writeFile(path.join(agyAlpha, "scripts", "lint.py"), "print('v1')\n", "utf8");
  await fs.writeFile(path.join(claudeConflict, "SKILL.md"), v2, "utf8");
  await fs.writeFile(path.join(unmanagedExisting, "SKILL.md"), personal, "utf8");

  return { home, codexAlpha, agyAlpha, claudeConflict, unmanagedExisting };
}

test("R102 scan discovers nested plugin skills, merges identical bundles, and detects same-name conflicts", async (t) => {
  const env = await setupHome();
  t.after(() => fs.rm(env.home, { recursive: true, force: true }));

  const progressEvents = [];
  const rows = await hub.scan(null, { home: env.home, progress: (p) => progressEvents.push(p) });
  assert.ok(progressEvents.length > 0);

  const docGroups = rows.filter((r) => r.name === "doc-style");
  assert.equal(docGroups.length, 2, "must split same-name different-content into 2 conflict groups");
  assert.ok(docGroups.every((g) => g.conflict === true));

  const merged = docGroups.find((g) => g.sources.length === 2);
  assert.ok(merged, "identical Codex + Antigravity plugin copies must merge");
  assert.equal(merged.files, 2);
  assert.ok(merged.sourceLabels.includes("Codex"));
  assert.ok(merged.sourceLabels.includes("Antigravity 插件"));

  // Modifying an attached script breaks hash equality immediately
  await fs.writeFile(path.join(env.agyAlpha, "scripts", "lint.py"), "print('v1-edited')\n", "utf8");
  const afterEdit = await hub.scan(null, { home: env.home });
  assert.equal(afterEdit.filter((r) => r.name === "doc-style").length, 3);
});

test("R102 safeSkillSlug and path boundary checks block traversal attacks", async (t) => {
  const env = await setupHome();
  t.after(() => fs.rm(env.home, { recursive: true, force: true }));

  assert.throws(() => hub.safeSkillSlug(".."), /非法/);
  assert.equal(hub.safeSkillSlug("../../Windows/System32").includes(".."), false);
  await assert.rejects(
    hub.sync(
      {
        confirmed: true,
        changes: [
          {
            skill: "evil",
            slug: "evil",
            agent: "codex",
            action: "add",
            from: env.codexAlpha,
            to: path.join(env.home, "outside-target"),
          },
        ],
      },
      env.home,
    ),
    /越界/,
  );
});

test("R102 adopt copies full bundle into isolated hub, supports conflict rename, and never mutates originals", async (t) => {
  const env = await setupHome();
  t.after(() => fs.rm(env.home, { recursive: true, force: true }));

  const rows = await hub.scan(null, { home: env.home });
  const v1Group = rows.find((r) => r.name === "doc-style" && r.sources.length === 2);
  const v2Group = rows.find((r) => r.name === "doc-style" && r.sources.length === 1);

  const cat = await hub.adopt([v1Group, { ...v2Group, aliasName: "doc-style-lite" }], env.home);
  assert.equal(cat.length, 2);
  const adoptedV1 = cat.find((x) => x.name === "doc-style");
  const adoptedV2 = cat.find((x) => x.name === "doc-style-lite");
  assert.ok(adoptedV1 && adoptedV2);
  assert.ok(hub.isWithin(hub.rootDir(env.home), adoptedV1.managedPath));

  // Verify attached script was copied cleanly
  const copiedScript = await fs.readFile(path.join(adoptedV1.managedPath, "scripts", "lint.py"), "utf8");
  assert.equal(copiedScript, "print('v1')\n");

  // Original directories remain untouched
  const origMd = await fs.readFile(path.join(env.claudeConflict, "SKILL.md"), "utf8");
  assert.match(origMd, /精简版文档规范/);
});

test("R102 plan/sync/rollback use real Agent paths, preserve unmanaged skills, isolate backups, and truly restore", async (t) => {
  const env = await setupHome();
  t.after(() => fs.rm(env.home, { recursive: true, force: true }));

  const rows = await hub.scan(null, { home: env.home });
  const v1Group = rows.find((r) => r.name === "doc-style" && r.sources.length === 2);
  const cat = await hub.adopt([v1Group], env.home);

  // Sync doc-style to claude-code (overwrite existing v2 -> update) & dsh (new -> add), remove from codex (unchecked!)
  const plan = await hub.plan({
    skills: cat,
    bindings: [
      { skill: "doc-style", agent: "claude-code" },
      { skill: "doc-style", agent: "dsh" },
    ],
    home: env.home,
  });

  // Unmanaged existing-personal in codex MUST NOT be proposed for deletion!
  assert.equal(plan.changes.some((c) => c.skill === "existing-personal"), false);
  const claudeChange = plan.changes.find((c) => c.agent === "claude-code");
  const dshChange = plan.changes.find((c) => c.agent === "dsh");
  const codexChange = plan.changes.find((c) => c.agent === "codex");

  assert.equal(claudeChange?.action, "update");
  assert.equal(claudeChange?.to, path.join(env.home, ".claude", "skills", "doc-style"));
  assert.equal(dshChange?.action, "add");
  assert.equal(dshChange?.to, path.join(env.home, ".dsh", "skills", "doc-style"));
  assert.equal(codexChange?.action, "remove");

  // Must refuse sync without confirmed=true
  await assert.rejects(hub.sync({ confirmed: false, changes: plan.changes }, env.home), /预览/);

  const syncRes = await hub.sync({ confirmed: true, changes: plan.changes }, env.home);
  assert.equal(syncRes.ok, true);

  // Backups live inside ~/.kivo/skills-hub/backups, NOT polluting .claude/skills
  const claudeDirEntries = await fs.readdir(path.join(env.home, ".claude", "skills"));
  assert.equal(claudeDirEntries.some((n) => n.includes(".kivo-backup-")), false);

  // Verify synced state on disk
  assert.match(await fs.readFile(path.join(env.home, ".claude", "skills", "doc-style", "SKILL.md"), "utf8"), /统一文档/);
  assert.match(await fs.readFile(path.join(env.home, ".dsh", "skills", "doc-style", "scripts", "lint.py"), "utf8"), /v1/);
  assert.equal(await fs.stat(path.join(env.home, ".codex", "skills", "doc-style")).then(() => true).catch(() => false), false);
  assert.equal(await fs.stat(env.unmanagedExisting).then(() => true).catch(() => false), true);

  // Rollback MUST genuinely restore claude v2, restore codex v1, and delete newly added dsh copy!
  const rb = await hub.rollback(undefined, env.home);
  assert.equal(rb.restored, 3);
  assert.match(await fs.readFile(path.join(env.home, ".claude", "skills", "doc-style", "SKILL.md"), "utf8"), /精简版文档规范/);
  assert.match(await fs.readFile(path.join(env.home, ".codex", "skills", "doc-style", "SKILL.md"), "utf8"), /统一文档/);
  assert.equal(await fs.stat(path.join(env.home, ".dsh", "skills", "doc-style")).then(() => true).catch(() => false), false);
});
