// Run from the release workstation only. The signing key is protected by Windows DPAPI
// for this user and is stored outside both the repository and the app profile.
const {
  generateKeyPairSync,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
  createHash,
} = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");
const [mode, keyPath, ...files] = process.argv.slice(2);
const pubPath = path.resolve(__dirname, "../electron/release-public.pem");
function protect(bytes, operation) {
  const command =
    "Add-Type -AssemblyName System.Security; $ErrorActionPreference='Stop';" +
    "$data=[Convert]::FromBase64String([Console]::ReadLine());" +
    "$result=[Security.Cryptography.ProtectedData]::" +
    operation +
    "($data,$null,'CurrentUser');" +
    "[Console]::WriteLine([Convert]::ToBase64String($result))";
  return Buffer.from(
    execFileSync(
      path.join(
        process.env.SystemRoot,
        "System32/WindowsPowerShell/v1.0/powershell.exe",
      ),
      ["-NoProfile", "-NonInteractive", "-Command", command],
      {
        windowsHide: true,
        input: bytes.toString("base64") + "\n",
        encoding: "utf8",
      },
    ).trim(),
    "base64",
  );
}
assert.equal(process.platform, "win32");
assert.ok(path.isAbsolute(keyPath));
if (mode === "init") {
  assert.ok(!fs.existsSync(pubPath) && !fs.existsSync(keyPath));
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  fs.writeFileSync(
    keyPath,
    protect(privateKey.export({ type: "pkcs8", format: "der" }), "Protect"),
    { flag: "wx" },
  );
  fs.writeFileSync(pubPath, publicKey.export({ type: "spki", format: "pem" }), {
    flag: "wx",
  });
} else {
  assert.ok(mode === "sign" && files.length > 0);
  const privateKey = createPrivateKey({
    key: protect(fs.readFileSync(keyPath), "Unprotect"),
    type: "pkcs8",
    format: "der",
  });
  const publicKey = createPublicKey(fs.readFileSync(pubPath));
  assert.ok(publicKey.equals(createPublicKey(privateKey)));
  for (const file of files) {
    const name = path.basename(file);
    assert.match(name, /^Kivo-(Setup|Portable)-\d+\.\d+\.\d+-x64\.exe$/);
    const digest =
      "sha256:" +
      createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    const msg = Buffer.from(name + "\n" + digest + "\n");
    const sig = sign(null, msg, privateKey);
    assert.ok(verify(null, msg, publicKey, sig));
    fs.writeFileSync(file + ".sig", sig, { flag: "wx" });
    console.log(name, digest, "verified");
  }
}
