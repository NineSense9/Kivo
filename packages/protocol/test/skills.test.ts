import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dedupeSkills, scanSkills, isUnsafeSkillDirectory } from "../src/skills.js";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "kivo-r102-"));
  const a = join(root, "AgentA", "alpha");
  const b = join(root, "AgentB", "alpha");
  const c = join(root, "AgentC", "alpha");
  await mkdir(join(a, "scripts"), { recursive: true });
  await mkdir(join(b, "scripts"), { recursive: true });
  await mkdir(c, { recursive: true });
  const same = "---\nname: alpha\ndescription: same skill\n---\nDo the same thing.";
  const conflict = "---\nname: alpha\ndescription: changed skill\n---\nDo a different thing.";
  await writeFile(join(a, "SKILL.md"), same);
  await writeFile(join(a, "scripts", "run.ps1"), "Write-Output ok");
  await writeFile(join(b, "SKILL.md"), same);
  await writeFile(join(b, "scripts", "run.ps1"), "Write-Output ok");
  await writeFile(join(c, "SKILL.md"), conflict);
  await writeFile(join(root, "~$locked.SKILL.md"), same);
  return { root, a, b, c };
}

test("R102 rejects unsafe recursive directories and skips system-heavy names", () => {
  assert.equal(isUnsafeSkillDirectory("C:\\Windows\\System32"), true);
  assert.equal(isUnsafeSkillDirectory("E:\\project\\node_modules\\pkg"), true);
  assert.equal(isUnsafeSkillDirectory("E:\\Kivo\\skills"), false);
});

test("R102 scans SKILL.md with directory digest, bundle bytes, and cancellation", async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  const rows = await scanSkills([f.root]);
  assert.equal(rows.length, 3);
  assert.ok(rows.every((x) => x.name === "alpha" && /^[a-f0-9]{64}$/.test(x.sha256)));
  assert.ok(rows.every((x) => x.path.endsWith("SKILL.md")));
  const rowA = rows.find((x) => x.path.includes("AgentA"));
  assert.equal(rowA?.bundleBytes, 77);
  assert.equal(rowA?.files, 2);

  // Modifying an attached script changes the directory hash
  await writeFile(join(f.b, "scripts", "run.ps1"), "Write-Output changed");
  const after = await scanSkills([f.root]);
  const hashA = after.find((x) => x.path.includes("AgentA"))?.sha256;
  const hashB = after.find((x) => x.path.includes("AgentB"))?.sha256;
  assert.notEqual(hashA, hashB);

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(scanSkills([f.root], { signal: controller.signal }), /cancelled/i);
});

test("R102 groups identical copies and exposes same-name conflicts without overwriting", async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  const rows = await scanSkills([f.root]);
  const groups = dedupeSkills(rows);
  const sameHash = rows.find((x) => x.path.includes("AgentA"))?.sha256;
  const same = groups.find((x) => x.name === "alpha" && x.sha256 === sameHash);
  assert.equal(same?.sources.length, 2);
  assert.equal(same?.conflict, true);
  assert.equal(groups.filter((x) => x.name === "alpha").length, 2);
  assert.ok(groups.some((x) => x.conflict && x.sources.length === 1));
});
