import fsp from "node:fs/promises";
import zlib from "node:zlib";

type ZstdSync = (buf: Buffer) => Buffer;
const zstdDecompressSync = (zlib as unknown as { zstdDecompressSync?: ZstdSync }).zstdDecompressSync;
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

export function zstdSupported(): boolean {
  return typeof zstdDecompressSync === "function";
}

/**
 * Decode a buffer made of one or more concatenated zstd frames.
 * Frames are located by magic number; if a split lands inside compressed data
 * we merge with the following segment and retry.
 */
export function decodeZstdFrames(buf: Buffer): string {
  if (!zstdDecompressSync) return "";
  const starts: number[] = [];
  let i = buf.indexOf(MAGIC);
  while (i !== -1) {
    starts.push(i);
    i = buf.indexOf(MAGIC, i + 4);
  }
  let out = "";
  let k = 0;
  while (k < starts.length) {
    let decoded = false;
    let end = k + 1;
    while (end <= starts.length && end - k <= 6) {
      const seg = buf.subarray(starts[k], end < starts.length ? starts[end] : buf.length);
      try {
        out += zstdDecompressSync(seg).toString("utf8");
        decoded = true;
        break;
      } catch {
        end++;
      }
    }
    k = decoded ? end : k + 1;
  }
  return out;
}

export async function readZstdTail(file: string, maxBytes: number): Promise<string> {
  const fh = await fsp.open(file, "r");
  try {
    const st = await fh.stat();
    const start = Math.max(0, st.size - maxBytes);
    const len = st.size - start;
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, start);
    return decodeZstdFrames(buf);
  } finally {
    await fh.close();
  }
}
