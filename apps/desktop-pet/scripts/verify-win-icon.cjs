// Verify the first icon group (shortcut index zero) in the executable, not just the installer artwork.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { createRequire } = require("node:module");
const { NtExecutable, NtExecutableResource, Resource } = createRequire(require.resolve("app-builder-lib"))("resedit");

const icon = fs.readFileSync(path.resolve(__dirname, "../assets/kivo.ico"));
const hash = b => createHash("sha256").update(b).digest("hex");
const bytes = fs.readFileSync(process.argv[2]);
const { entries } = NtExecutableResource.from(NtExecutable.from(bytes, { ignoreCert: true }));
const [group] = Resource.IconGroupEntry.fromEntries(entries);
const expectedCount = icon.readUInt16LE(4);
const sizes = Array.from({ length: expectedCount }, (_, i) => {
  const pos = 6 + 16 * i;
  const width = icon[pos] || 256, height = icon[pos + 1] || 256;
  const offset = icon.readUInt32LE(pos + 12);
  const raw = icon.subarray(offset, offset + icon.readUInt32LE(pos + 8));
  const frame = group?.icons.find(g => (g.width || 256) === width && (g.height || 256) === height);
  const item = frame && entries.find(e => e.type === 3 && e.id === frame.iconID && e.lang === group.lang);
  const actual = item && Buffer.from(item.bin);
  return { width, height, source: hash(raw), embedded: actual && hash(actual), matches: !!actual && actual.equals(raw) };
});
const result = {
  executable: path.basename(process.argv[2]), sha256: hash(bytes), group: group?.id, sizes,
  passed: expectedCount > 0 && group?.icons.length === expectedCount && sizes.every(s => s.matches),
};
console.log(JSON.stringify(result, null, 2));
if (!result.passed) process.exitCode = 1;
