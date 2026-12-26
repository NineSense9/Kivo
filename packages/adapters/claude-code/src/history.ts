import fs from "node:fs/promises";
import path from "node:path";
import type { UsageEvent, UsageReading } from "@kivo/protocol";

type Cursor = { key: string; offset: number; size: number; mtime: number; skip: boolean; waiting?: boolean; model?: string };
type FileTarget = { id: string; file: string; mtimeMs: number };

const uuidFile = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/i;
const block = 512 * 1024;
const maxLine = 16 * 1024 * 1024;
const safeCount = (n: unknown): number | undefined =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= 1e12 ? n : undefined;

export function claudeUsage(raw: unknown, fallbackModel?: string, speed?: number): UsageEvent | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as {
    timestamp?: unknown;
    message?: {
      model?: unknown;
      usage?: {
        input_tokens?: unknown;
        cache_creation_input_tokens?: unknown;
        cache_read_input_tokens?: unknown;
        output_tokens?: unknown;
      };
    };
  };
  if (typeof r.timestamp !== "string" || !r.message?.usage) return undefined;
  const at = Date.parse(r.timestamp);
  if (!Number.isFinite(at)) return undefined;
  const u = r.message.usage;
  const baseIn = safeCount(u.input_tokens);
  const cacheCreate = safeCount(u.cache_creation_input_tokens) ?? 0;
  const input = baseIn !== undefined ? baseIn + cacheCreate : safeCount(u.cache_creation_input_tokens);
  const cache = safeCount(u.cache_read_input_tokens) ?? (input !== undefined ? 0 : undefined);
  const output = safeCount(u.output_tokens);
  if (input === undefined && output === undefined) return undefined;
  const rawModel = typeof r.message.model === "string" ? r.message.model : fallbackModel;
  const model = typeof rawModel === "string" && /^[\w][\w ./():+-]{0,95}$/.test(rawModel) ? rawModel : undefined;
  return { at, input, cache, output, model, speed };
}

export function claudeUsageReader(claudeHome: string) {
  const projectsDir = path.join(claudeHome, "projects");
  const cursors = new Map<string, Cursor>();
  let targets: FileTarget[] = [];
  let next = 0;
  let refresh = 0;

  return async function read(): Promise<UsageReading[]> {
    const now = Date.now();
    const from = now - 30 * 86400000;
    const rows: UsageReading[] = [];

    if (now >= refresh) {
      refresh = now + 15000;
      try {
        if (!(await fs.lstat(projectsDir)).isDirectory()) {
          targets = [];
          return [];
        }
        const projectFolders = (await fs.readdir(projectsDir, { withFileTypes: true })).filter((d) => d.isDirectory());
        const found: FileTarget[] = [];
        for (const folder of projectFolders) {
          const sub = path.join(projectsDir, folder.name);
          const entries = await fs.readdir(sub, { withFileTypes: true }).catch(() => []);
          for (const entry of entries) {
            if (!entry.isFile()) continue;
            const m = uuidFile.exec(entry.name);
            if (!m) continue;
            const file = path.join(sub, entry.name);
            const st = await fs.lstat(file).catch(() => null);
            if (st && st.isFile() && st.size > 0) {
              found.push({ id: m[1].toLowerCase(), file, mtimeMs: st.mtimeMs });
            }
          }
        }
        found.sort((a, b) => b.mtimeMs - a.mtimeMs || a.id.localeCompare(b.id));
        const keep = new Set(found.map((f) => f.file));
        for (const k of cursors.keys()) if (!keep.has(k)) cursors.delete(k);
        const resume = targets[next]?.file;
        targets = found;
        const idx = resume ? targets.findIndex((t) => t.file === resume) : 0;
        next = Math.max(0, idx);
      } catch {
        targets = [];
        return [];
      }
    }

    let idle = 0;
    let bytes = 0;
    for (let n = 0; n < 24 && idle < targets.length && bytes < 4 * block && rows.length < 256; n++) {
      const target = targets[next];
      next = (next + 1) % targets.length;
      idle++;
      let handle;
      try {
        const st = await fs.lstat(target.file);
        if (!st.isFile()) continue;
        const key = [st.dev, st.ino, st.birthtimeMs].join("/");
        let c = cursors.get(target.file);
        if (!c || c.key !== key || st.size < c.size || (st.size === c.size && st.mtimeMs !== c.mtime)) {
          c = { key, offset: 0, size: st.size, mtime: st.mtimeMs, skip: false };
          cursors.set(target.file, c);
        } else if (c.size === st.size && c.mtime === st.mtimeMs && c.offset < st.size && c.waiting) {
          continue;
        }
        c.size = st.size;
        c.mtime = st.mtimeMs;
        c.waiting = false;
        if (c.offset >= st.size) continue;

        handle = await fs.open(target.file, "r");
        const opened = await handle.stat();
        if (!opened.isFile() || st.ino !== opened.ino || st.dev !== opened.dev) continue;

        let length = block;
        for (;;) {
          const buf = Buffer.allocUnsafe(Math.min(length, st.size - c.offset));
          const { bytesRead } = await handle.read(buf, 0, buf.length, c.offset);
          bytes += bytesRead;
          const data = buf.subarray(0, bytesRead);
          if (bytesRead === length && !data.includes(10)) {
            if (length < maxLine && !c.skip) {
              length = Math.min(maxLine, length * 2);
              continue;
            }
            c.skip = true;
            c.offset += bytesRead;
            break;
          }
          let pos = 0;
          while (pos < bytesRead && rows.length < 256) {
            const lf = data.indexOf(10, pos);
            const tail = lf < 0;
            if (tail && c.offset + bytesRead < st.size) {
              if (!pos && bytesRead === length) {
                c.skip = true;
                pos = bytesRead;
              }
              break;
            }
            const part = data.subarray(pos, tail ? bytesRead : lf);
            if (!c.skip && (tail || part.includes("usage"))) {
              try {
                const parsed = JSON.parse(part.toString("utf8")) as { message?: { model?: unknown } };
                if (typeof parsed?.message?.model === "string") c.model = parsed.message.model;
                const event = claudeUsage(parsed, c.model);
                if (event && event.at >= from && event.at <= now + 300000) {
                  rows.push({ ...event, sessionId: target.id });
                }
              } catch {
                if (tail) {
                  c.waiting = true;
                  break;
                }
              }
            }
            c.skip = false;
            pos = tail ? bytesRead : lf + 1;
          }
          if (pos) {
            c.offset += pos;
            idle = 0;
          }
          break;
        }
      } catch {
        /* Unavailable log file never blocks other sessions */
      } finally {
        await handle?.close().catch(() => {});
      }
    }
    return rows;
  };
}
