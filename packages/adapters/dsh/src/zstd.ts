import fsp from "node:fs/promises";
import zlib from "node:zlib";

type ZstdSync = (buf: Buffer) => Buffer;
const zstdDecompressSync = (zlib as unknown as { zstdDecompressSync?: ZstdSync }).zstdDecompressSync;
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

/** Decode concatenated zstd frames and report the byte offset of complete frames consumed. */
export function decodeZstdFramesWithOffset(buf: Buffer): { text: string; consumedBytes: number } {
  if (!zstdDecompressSync || buf.length === 0) return { text: "", consumedBytes: 0 };
  const starts: number[] = [];
  let i = buf.indexOf(MAGIC);
  while (i !== -1) {
    starts.push(i);
    i = buf.indexOf(MAGIC, i + 4);
  }
  if (!starts.length) return { text: "", consumedBytes: 0 };
  let out = "";
  let consumedBytes = starts[0];
  let k = 0;
  while (k < starts.length) {
    let decoded = false;
    let end = k + 1;
    while (end <= starts.length && end - k <= 6) {
      const segEnd = end < starts.length ? starts[end] : buf.length;
      const seg = buf.subarray(starts[k], segEnd);
      try {
        out += zstdDecompressSync(seg).toString("utf8");
        consumedBytes = segEnd;
        decoded = true;
        break;
      } catch {
        end++;
      }
    }
    if (!decoded) {
      // If this is the trailing frame in the file, leave it unconsumed so future appends complete it.
      if (k === starts.length - 1) break;
      k += 1;
      consumedBytes = starts[k];
    } else {
      k = end;
    }
  }
  return { text: out, consumedBytes };
}

/** Decode a buffer made of one or more concatenated zstd frames. */
export function decodeZstdFrames(buf: Buffer): string {
  return decodeZstdFramesWithOffset(buf).text;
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
