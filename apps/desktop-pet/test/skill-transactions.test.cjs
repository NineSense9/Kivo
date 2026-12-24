const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const hub = require("../electron/skill-hub.cjs");

async function put(dir, file, text) {
  await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true });
  await fs.writeFile(path.join(dir, file), text);
}

const read = (dir, file = "SKILL.md") => fs.readFile(path.join(dir, file), "utf8");
const confirm = (plan, home) => hub.sync({ ...plan, confirmed: true }, home);

async function setup(t, names = ["one", "two"]) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "kivo-r112-skill-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const agent = "codex";
  const root = hub.targetDir(agent, home);
  const targets = names.map(name => path.join(root, name));
  const rows = [];
  for (const name of names) {
    const skillDir = path.join(home, "sources", name);
    await put(skillDir, "SKILL.md", "new-" + name);
    await put(path.join(root, name), "SKILL.md", "old-" + name);
    rows.push({ name, skillDir, ...await hub.digestDirectory(skillDir) });
  }
  const skills = await hub.adopt(rows, home);
  const bindings = names.map(skill => ({ skill, agent }));
  const preview = () => hub.plan({ skills, bindings, home });
  const contents = () => Promise.all(targets.map(dir => read(dir).catch(error => error.code)));
  return { home, root, skills, bindings, targets, preview, contents, rows };
}

for (const [name, mutate] of [
  ["expired timestamp", p => { p.expiresAt = new Date(0).toISOString(); }],
  ["extended timestamp", p => { p.expiresAt = new Date(Date.now() + 600000).toISOString(); }],
  ["unknown id", p => { p.id = "unknown"; }],
  ["changed action", p => { p.changes[0].action = "remove"; }],
  ["omitted operation", p => { p.changes.pop(); }],
  ["substituted source", p => { p.changes[1].from = p.changes[0].from; }],
]) {
  test("R112 rejects altered preview, " + name, async t => {
    const { home, preview, contents } = await setup(t);
    const plan = await preview();
    mutate(plan);
    await assert.rejects(confirm(plan, home), /预览/);
    assert.deepEqual(await contents(), ["old-one", "old-two"]);
  });
}

test("R112 main-process expiration works without trusting caller timestamps", async t => {
  const { home, preview, contents } = await setup(t);
  const plan = await preview();
  t.mock.method(Date, "now", () => Date.parse(plan.expiresAt));
  await assert.rejects(confirm(plan, home), /过期/);
  assert.deepEqual(await contents(), ["old-one", "old-two"]);
});

test("R112 concurrent replay applies exactly one batch, even with an IPC clone", async t => {
  const { home, preview, contents } = await setup(t);
  const plan = await preview();
  const results = await Promise.allSettled([confirm(structuredClone(plan), home), confirm(plan, home)]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  await hub.rollback(null, home);
  assert.deepEqual(await contents(), ["old-one", "old-two"]);
  await assert.rejects(confirm(plan, home), /预览/);
});

for (const [name, mutate] of [
  ["second source missing", async p => fs.rename(p.changes[1].from, p.changes[1].from + "-gone")],
  ["second source changed", async p => put(p.changes[1].from, "SKILL.md", "edited")],
  ["target changed, including skipped files", async p => put(p.changes[1].to, ".git/HEAD", "local")],
]) {
  test("R112 no partial sync when " + name, async t => {
    const { home, preview, contents } = await setup(t);
    const plan = await preview();
    await mutate(plan);
    await assert.rejects(confirm(plan, home));
    assert.deepEqual(await contents(), ["old-one", "old-two"]);
    assert.equal(await hub.lastReceipt(home), null);
  });
}

test("R112 rejects a target root redirected after preview", async t => {
  const { home, preview, root, contents } = await setup(t);
  const plan = await preview();
  const moved = path.join(home, "relocated");
  await fs.rename(root, moved);
  await fs.symlink(moved, root, "junction");
  await assert.rejects(confirm(plan, home), /链接|边界/);
  assert.deepEqual(await contents(), ["old-one", "old-two"]);
});

test("R112 a non-Skill directory cannot be overwritten as a new installation", async t => {
  const { home, preview, targets } = await setup(t);
  await fs.rename(path.join(targets[1], "SKILL.md"), path.join(targets[1], "notes.md"));
  await assert.rejects(preview(), /已存在|冲突|目标/);
  assert.equal(await read(targets[1], "notes.md"), "old-two");
  assert.equal(await hub.lastReceipt(home), null);
});

test("R112 catalog is authoritative, stale source selection cannot overwrite a managed copy", async t => {
  const { home, rows, skills, bindings } = await setup(t);
  await put(rows[0].skillDir, "SKILL.md", "modified after scan");
  await assert.rejects(hub.adopt(rows, home), /摘要|变更|变化/);
  assert.equal(await read(skills[0].managedPath), "new-one");
  const fake = structuredClone(skills);
  fake[0].managedPath = rows[0].skillDir;
  const plan = await hub.plan({ skills: fake, bindings, current: [], home });
  assert.equal(plan.changes[0].from, skills[0].managedPath);
  assert.equal(plan.changes[0].action, "update");
});

test("R112 staging verifies copied bytes before moving any target", async t => {
  const { home, preview, contents } = await setup(t);
  const plan = await preview();
  const copyFile = fs.copyFile;
  t.mock.method(fs, "copyFile", async (from, to, ...args) => {
    await copyFile(from, to, ...args);
    if (path.dirname(from) === plan.changes[1].from) await fs.writeFile(to, "corrupted");
  });
  await assert.rejects(confirm(plan, home), /摘要|校验/);
  assert.deepEqual(await contents(), ["old-one", "old-two"]);
});

test("R112 retains excluded files, directory contents and empty directories on rollback", async t => {
  const { home, preview, targets } = await setup(t);
  const files = [".git/HEAD", "node_modules/a/b", "~$notes", "data.tmp"];
  for (const rel of files) await put(targets[0], rel, rel);
  await fs.mkdir(path.join(targets[0], "empty"));
  const { receipt } = await confirm(await preview(), home);
  assert.equal((await hub.rollback(receipt, home)).restored, 2);
  for (const rel of files) assert.equal(await read(targets[0], rel), rel);
  assert.deepEqual(await fs.readdir(path.join(targets[0], "empty")), []);
  assert.equal(await hub.lastReceipt(home), null);
});

for (const [name, changed] of [
  ["new notes", op => put(op.target, "notes.md", "mine")],
  ["ignored file", op => put(op.target, ".git/HEAD", "mine")],
  ["edited Skill", op => put(op.target, "SKILL.md", "mine")],
  ["missing backup", op => fs.rename(op.backup, op.backup + "-unavailable")],
  ["damaged backup", op => put(op.backup, "SKILL.md", "damaged")],
]) {
  test("R112 refuses rollback of the whole batch on " + name, async t => {
    const { home, preview, contents } = await setup(t);
    const { receipt } = await confirm(await preview(), home);
    const first = receipt.operations[0];
    await changed(first);
    const before = await contents();
    const result = await hub.rollback(null, home);
    assert.equal(result.ok, false);
    assert.equal(result.restored, 0);
    assert.match(result.message, /冲突|备份|变更/);
    assert.deepEqual(await contents(), before);
    if (name === "new notes") assert.equal(await read(first.target, "notes.md"), "mine");
    if (name === "ignored file") assert.equal(await read(first.target, ".git/HEAD"), "mine");
    assert.equal((await hub.lastReceipt(home)).id, receipt.id);
  });
}

test("R112 rollback reads the persisted receipt and rejects caller substitutions", async t => {
  const { home, preview, contents } = await setup(t);
  const { receipt } = await confirm(await preview(), home);
  receipt.operations[0].backup = null;
  await assert.rejects(hub.rollback(receipt, home), /回执/);
  assert.deepEqual(await contents(), ["new-one", "new-two"]);
});

test("R112 legacy undo preserves otherwise unverified current files in an explicit archive", async t => {
  const { home, targets } = await setup(t);
  const backup = path.join(hub.backupsDir(home), "codex-one-old");
  await put(backup, "SKILL.md", "prior");
  await put(targets[0], "notes.md", "mine");
  const legacy = { id: "legacy", syncedAt: new Date().toISOString(), home, operations: [
    { agent: "codex", skill: "one", target: targets[0], action: "update", existed: true, backup },
  ] };
  await put(hub.rootDir(home), "last-receipt.json", JSON.stringify(legacy));
  assert.equal((await hub.lastReceipt(home)).id, legacy.id);
  const result = await hub.rollback(null, home);
  assert.equal(result.ok, true);
  assert.equal(await read(targets[0]), "prior");
  assert.ok(result.retained?.[0]);
  assert.equal(await read(result.retained[0], "notes.md"), "mine");
  assert.equal(await hub.lastReceipt(home), null);
});

test("R112 receipt write failure restores both targets and the previous receipt", async t => {
  const { home, preview, contents } = await setup(t);
  const prior = { id: "previous", home, operations: [] };
  await put(hub.rootDir(home), "last-receipt.json", JSON.stringify(prior));
  const plan = await preview();
  const fail = () => { throw Object.assign(Error("ENOSPC"), { code: "ENOSPC" }); };
  const rename = fs.rename;
  const writeFile = fs.writeFile;
  t.mock.method(fs, "rename", async (from, to) => path.basename(to) === "last-receipt.json" ? fail() : rename(from, to));
  t.mock.method(fs, "writeFile", async (to, ...args) => path.basename(to) === "last-receipt.json" ? fail() : writeFile(to, ...args));
  await assert.rejects(confirm(plan, home), /ENOSPC/);
  assert.deepEqual(await contents(), ["old-one", "old-two"]);
  assert.deepEqual(await hub.lastReceipt(home), prior);
});

for (const undo of [false, true]) {
  test("R112 child interrupted while moving the second target during " + (undo ? "rollback" : "sync"), async t => {
    const { home, preview, contents, targets, bindings } = await setup(t);
    const receipt = undo ? (await confirm(await preview(), home)).receipt : null;
    const child = async (modulePath, home, targets, bindings, undo) => {
      const fs = require("node:fs/promises");
      const hub = require(modulePath);
      const plan = undo ? null : await hub.plan({ skills: await hub.catalog(home), home, bindings });
      const rename = fs.rename;
      const rm = fs.rm;
      let count = 0;
      const afterMove = from => {
        if (targets.includes(from) && ++count === 2) process.exit(71);
      };
      fs.rename = async (from, to) => { await rename(from, to); afterMove(from); };
      fs.rm = async (from, options) => { await rm(from, options); afterMove(from); };
      if (undo) await hub.rollback(null, home);
      else await hub.sync({ ...plan, confirmed: true }, home);
    };
    const args = [require.resolve("../electron/skill-hub.cjs"), home, targets, bindings, undo];
    const code = "(" + child.toString() + ")(..." + JSON.stringify(args) + ").catch(e=>{console.error(e);process.exitCode=1})";
    const result = spawnSync(process.execPath, ["-e", code], { encoding: "utf8", windowsHide: true, timeout: 15000 });
    assert.equal(result.status, 71, result.stderr);
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.deepEqual(await hub.lastReceipt(home), receipt);
      assert.deepEqual(await contents(), undo ? ["new-one", "new-two"] : ["old-one", "old-two"]);
    }
    if (undo) assert.equal((await hub.rollback(null, home)).restored, 2);
    assert.deepEqual(await contents(), ["old-one", "old-two"]);
  });
}

test("R112 undo receipt failure leaves every current folder and backup retryable", async t => {
  const { home, preview, contents } = await setup(t);
  const { receipt } = await confirm(await preview(), home);
  const rename = fs.rename;
  const fault = t.mock.method(fs, "rename", async (from, to) => {
    if (path.basename(to) === "last-receipt.json") throw Error("ENOSPC");
    return rename(from, to);
  });
  await assert.rejects(hub.rollback(null, home), /ENOSPC/);
  fault.mock.restore();
  assert.deepEqual(await hub.lastReceipt(home), receipt);
  assert.deepEqual(await contents(), ["new-one", "new-two"]);
  assert.equal((await hub.rollback(null, home)).restored, 2);
  assert.deepEqual(await contents(), ["old-one", "old-two"]);
});

test("R112 published receipts survive exit before journal cleanup", async t => {
  const { home, preview, contents } = await setup(t);
  const unlink = fs.unlink;
  const fault = t.mock.method(fs, "unlink", async file => {
    if (path.basename(file) === "pending-transaction.json") throw Error("EPERM");
    return unlink(file);
  });
  const { receipt } = await confirm(await preview(), home);
  fault.mock.restore();
  assert.deepEqual(await hub.lastReceipt(home), receipt);
  assert.deepEqual(await contents(), ["new-one", "new-two"]);
  assert.equal((await hub.rollback(null, home)).restored, 2);
  assert.deepEqual(await contents(), ["old-one", "old-two"]);
});

test("R112 a failed directory switch restores targets without accumulating staged copies", async t => {
  const { home, preview, contents, targets } = await setup(t);
  const rename = fs.rename;
  const fault = t.mock.method(fs, "rename", async (from, to) => {
    if (to === targets[1] && path.basename(from).startsWith(".stage-")) throw Error("EPERM");
    return rename(from, to);
  });
  await assert.rejects(confirm(await preview(), home), /EPERM/);
  fault.mock.restore();
  assert.deepEqual(await contents(), ["old-one", "old-two"]);
  assert.deepEqual(await fs.readdir(hub.backupsDir(home)), []);
});

test("R112 no dangling preview if rollback makes no change to the previewed destination", async t => {
  const { home, skills } = await setup(t);
  const first = await hub.plan({ home, skills: skills.slice(0, 1), bindings: [{ skill: "one", agent: "codex" }] });
  await confirm(first, home);
  const second = await hub.plan({ home, skills: skills.slice(1), bindings: [{ skill: "two", agent: "codex" }] });
  await hub.rollback(null, home);
  await assert.rejects(confirm(second, home), /预览/);
});

test("R112 refuses a missing managed source for a removal-only preview", async t => {
  const { home, skills, contents } = await setup(t);
  const plan = await hub.plan({ home, skills, bindings: [] });
  await fs.rename(skills[1].managedPath, skills[1].managedPath + "-unavailable");
  await assert.rejects(confirm(plan, home), /源目录/);
  assert.deepEqual(await contents(), ["old-one", "old-two"]);
});

test("R112 renderer sends the whole preview and reports rollback conflicts and archives", async () => {
  const source = await fs.readFile(require.resolve("../web/src/pages/Extensions.tsx"), "utf8");
  const sync = source.slice(source.indexOf("async function confirmSync"), source.indexOf("async function handleRollback"));
  const rollback = source.slice(source.indexOf("async function handleRollback"), source.indexOf('<div className="page-inner'));
  assert.match(sync, /\.\.\.plan,/);
  assert.match(rollback, /res\??\.ok/);
  assert.match(rollback, /res\??\.message/);
  assert.match(rollback, /res\??\.retained/);
});

test("R112 main process starts recovery and limits the IPC plan to available catalog selections", async () => {
  const source = await fs.readFile(require.resolve("../electron/main.cjs"), "utf8");
  const handler = source.slice(source.indexOf('ipcMain.handle("kivo:skills"'), source.indexOf('ipcMain.handle("kivo:memory"'));
  assert.doesNotMatch(handler, /hub\.plan\(payload\)/);
  assert.match(source, /require\("\.\/skill-hub\.cjs"\)\.recover\(\)/);
});

for (const damaged of [false, true]) {
  test("R112 recovery stops before displacing the only remaining copy on " + (damaged ? "damaged" : "missing") + " prior backup", async t => {
    const { home, preview, contents, targets } = await setup(t);
    const rename = fs.rename;
    let backup;
    const fault = t.mock.method(fs, "rename", async (from, to) => {
      if (from === targets[0]) backup = to;
      if (from === targets[1]) {
        if (damaged) await put(backup, "SKILL.md", "damage");
        else await rename(backup, backup + "-offline");
        throw Error("EPERM");
      }
      return rename(from, to);
    });
    await assert.rejects(confirm(await preview(), home), /EPERM/);
    fault.mock.restore();
    assert.deepEqual(await contents(), ["new-one", "old-two"]);
    await assert.rejects(hub.recover(home), /恢复冲突/);
    if (damaged) await put(backup, "SKILL.md", "old-one");
    else await fs.rename(backup + "-offline", backup);
    await hub.recover(home);
    assert.deepEqual(await contents(), ["old-one", "old-two"]);
    assert.equal(await hub.lastReceipt(home), null);
  });
}

test("R112 journal write failure leaves no temporary copies or changes", async t => {
  const { home, preview, contents } = await setup(t);
  const writeFile = fs.writeFile;
  const fault = t.mock.method(fs, "writeFile", async (to, ...args) => {
    if (path.basename(to).startsWith("pending-transaction.json")) throw Error("ENOSPC");
    return writeFile(to, ...args);
  });
  await assert.rejects(confirm(await preview(), home), /ENOSPC/);
  fault.mock.restore();
  assert.deepEqual(await contents(), ["old-one", "old-two"]);
  assert.deepEqual(await fs.readdir(hub.backupsDir(home)), []);
});

test("R112 malformed previous receipt is preserved and reported before any switch", async t => {
  const { home, preview, contents } = await setup(t);
  const plan = await preview();
  await put(hub.rootDir(home), "last-receipt.json", "{");
  await assert.rejects(confirm(plan, home), /回执/);
  assert.deepEqual(await contents(), ["old-one", "old-two"]);
  assert.equal(await read(hub.rootDir(home), "last-receipt.json"), "{");
});
