import test from "node:test";
import assert from "node:assert/strict";
import { encodeQrMatrix, encodeQrSvgPath } from "../web/src/lib/qrcode.ts";

function parseCombinedPairingText(text) {
  const raw = String(text ?? "").trim();
  if (!raw) return {};
  const urlMatch = raw.match(/https?:\/\/[^\s"'<>]+/i);
  let url = urlMatch ? urlMatch[0].replace(/\/+$/, "") : undefined;
  let codeFromUrl;
  if (url) {
    const qMatch = url.match(/[?&]pair=(\d{6})\b/);
    if (qMatch) codeFromUrl = qMatch[1];
    url = url.replace(/\/?#\/\?pair=\d{6}.*$/i, "").replace(/\?pair=\d{6}.*$/i, "").replace(/\/+$/, "");
  }
  const withoutUrl = urlMatch ? raw.replace(urlMatch[0], " ") : raw;
  const codeMatch = withoutUrl.match(/(?:(?:配对|关联)码[^\d]*)?(\d{3}[\s-]?\d{3})\b/);
  const code = codeFromUrl ?? (codeMatch ? codeMatch[1].replace(/\D/g, "") : undefined);
  return { ...(url ? { url } : {}), ...(code && code.length === 6 ? { code } : {}) };
}

test("offline ISO/IEC 18004 QR encoder generates valid finder, timing, dark module and format symmetry across versions", () => {
  for (const sample of [
    "http://10.0.0.2:4730/#/?pair=482910",
    "http://192.168.31.128:4730/#/?pair=903412",
    "http://100.89.14.22:4730/#/?pair=123456&via=tailscale-overlay-network-endpoint",
  ]) {
    const m = encodeQrMatrix(sample);
    assert.ok(m, `Expected QR matrix for ${sample}`);
    const n = m.length;
    assert.equal((n - 21) % 4, 0, "QR size must be 21 + 4*(V-1)");
    assert.equal(m[0].length, n);

    // Top-left, top-right, bottom-left 7x7 finder outer & center checks
    for (const [top, left] of [[0, 0], [0, n - 7], [n - 7, 0]]) {
      assert.equal(m[top][left], true);
      assert.equal(m[top][left + 6], true);
      assert.equal(m[top + 6][left], true);
      assert.equal(m[top + 3][left + 3], true);
      assert.equal(m[top + 1][left + 1], false);
    }
    // Timing pattern alternating modules & dark module at (n - 8, 8)
    assert.equal(m[6][8], true);
    assert.equal(m[6][9], false);
    assert.equal(m[8][6], true);
    assert.equal(m[9][6], false);
    assert.equal(m[n - 8][8], true);

    // Format info copies must match exactly (MSB bit 14 at (8,0) === (n-1,8), LSB bit 0 at (0,8) === (8,n-1))
    assert.equal(m[8][0], m[n - 1][8]);
    assert.equal(m[8][7], m[n - 7][8]);
    assert.equal(m[8][8], m[8][n - 8]);
    assert.equal(m[0][8], m[8][n - 1]);

    const svgPath = encodeQrSvgPath(m);
    assert.ok(svgPath.startsWith("M0 0h7v1h-7z"));
  }
  // Payloads exceeding V6-L capacity return null gracefully
  assert.equal(encodeQrMatrix("x".repeat(200)), null);
});

test("combined pairing paste parser splits URL and 6-digit pairing code without false-matching ports", () => {
  assert.deepEqual(
    parseCombinedPairingText("设备地址：http://172.26.45.188:4730\n关联码：609645"),
    { url: "http://172.26.45.188:4730", code: "609645" },
  );
  assert.deepEqual(
    parseCombinedPairingText("主控地址：http://192.168.31.10:4730\n配对码：482910"),
    { url: "http://192.168.31.10:4730", code: "482910" },
  );
  assert.deepEqual(
    parseCombinedPairingText("主控地址：http://100.88.12.5:4730\n配对码：482 910"),
    { url: "http://100.88.12.5:4730", code: "482910" },
  );
  assert.deepEqual(
    parseCombinedPairingText("http://100.88.12.5:4730/#/?pair=903412"),
    { url: "http://100.88.12.5:4730", code: "903412" },
  );
  assert.deepEqual(
    parseCombinedPairingText("http://192.168.1.2:4730"),
    { url: "http://192.168.1.2:4730" },
  );
});
