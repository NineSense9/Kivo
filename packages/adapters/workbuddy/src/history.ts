import fs from "node:fs/promises";
import path from "node:path";
import type { UsageEvent, UsageReading } from "@kivo/protocol";

type Cursor = {
  key: string;
  offset: number;
  size: number;
  mtime: number;
  skip: boolean;
  waiting?: boolean;
  model?: string;
  seenMsgIds: Set<string>;
};

type FileTarget = {
  id: string;
  file: string;
  mtimeMs: number;
};

const SESSION_FILE_RE = /^([A-Za-z0-9][A-Za-z0-9._:-]{3,127})\.jsonl$/;
const MODEL_RE = /^[\w][\w ./():+-]{0,95}$/;
const BLOCK = 512 * 1024;
const MAX_LINE = 16 * 1024 * 1024;

const safeCount = (n: unknown): number | undefined =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= 1e12 ? n : undefined;

export function workbuddyUsage(
  raw: unknown,
  fallbackModel?: string,
): { event: UsageEvent; messageId?: string } | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as {
    timestamp?: unknown;
    model?: unknown;
    usage?: Record<string, unknown>;
    providerData?: {
      messageId?: unknown;
      model?: unknown;
      requestModelName?: unknown;
      rawUsage?: Record<string, unknown>;
    };
  };
  const pd = r.providerData;
  const ru = pd?.rawUsage ?? r.usage;
  if (!ru || typeof ru !== "object") return undefined;

  let at = Number.NaN;
  if (typeof r.timestamp === "number" && Number.isFinite(r.timestamp)) {
    at = r.timestamp > 1e12 ? Math.trunc(r.timestamp) : Math.trunc(r.timestamp * 1000);
  } else if (typeof r.timestamp === "string" && r.timestamp.trim()) {
    at = Date.parse(r.timestamp);
  }
  if (!Number.isFinite(at)) return undefined;

  const promptDetails = ru.prompt_tokens_details as { cached_tokens?: unknown } | undefined;
  const compDetails = ru.completion_tokens_details as { reasoning_tokens?: unknown } | undefined;

  const cacheHit =
    safeCount(ru.prompt_cache_hit_tokens) ??
    safeCount(ru.cache_read_input_tokens) ??
    safeCount(ru.cached_tokens) ??
    safeCount(promptDetails?.cached_tokens) ??
    0;
  const cacheWrite =
    safeCount(ru.cache_creation_input_tokens) ??
    safeCount(ru.prompt_cache_write_tokens) ??
    0;
  const miss = safeCount(ru.prompt_cache_miss_tokens);
  const promptTotal = safeCount(ru.prompt_tokens) ?? safeCount(ru.input_tokens);

  // In WorkBuddy rawUsage, prompt_tokens === prompt_cache_hit_tokens + prompt_cache_miss_tokens.
  // UsageLedger expects `input` = non-cached new input tokens and `cache` = cached read tokens.
  const input =
    miss !== undefined
      ? miss + cacheWrite
      : promptTotal !== undefined
        ? Math.max(0, promptTotal - cacheHit)
        : undefined;
  const cache = input !== undefined || promptTotal !== undefined ? cacheHit : undefined;
  const output = safeCount(ru.completion_tokens) ?? safeCount(ru.output_tokens);
  const thinking =
    safeCount(ru.completion_thinking_tokens) ??
    safeCount(compDetails?.reasoning_tokens) ??
    safeCount(ru.reasoning_tokens);

  if (input === undefined && output === undefined) return undefined;

  const rawModel =
    (typeof pd?.model === "string" && pd.model.trim() ? pd.model.trim() : undefined) ??
    (typeof pd?.requestModelName === "string" && pd.requestModelName.trim() ? pd.requestModelName.trim() : undefined) ??
    (typeof r.model === "string" && r.model.trim() ? r.model.trim() : undefined) ??
    fallbackModel;
  const model = typeof rawModel === "string" && MODEL_RE.test(rawModel) ? rawModel : undefined;
  const messageId = typeof pd?.messageId === "string" && pd.messageId.trim() ? pd.messageId.trim() : undefined;

  return {
    event: {
      at,
      input,
      cache,
      output,
      ...(thinking !== undefined ? { thinking } : {}),
      ...(model ? { model } : {}),
    },
    messageId,
  };
}

export function workbuddyUsageReader(workbuddyHome: string) {
  const projectsDir = path.join(workbuddyHome, "projects");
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
        const stRoot = await fs.lstat(projectsDir).catch(() => null);
        if (!stRoot || !stRoot.isDirectory()) {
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
            const m = SESSION_FILE_RE.exec(entry.name);
            if (!m) continue;
            const file = path.join(sub, entry.name);
            const st = await fs.lstat(file).catch(() => null);
            if (st && st.isFile() && st.size > 0) {
              found.push({ id: m[1], file, mtimeMs: st.mtimeMs });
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
    for (let n = 0; n < 24 && idle < targets.length && bytes < 4 * BLOCK && rows.length < 256; n++) {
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
          c = { key, offset: 0, size: st.size, mtime: st.mtimeMs, skip: false, seenMsgIds: new Set() };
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

        let length = BLOCK;
        for (;;) {
          const buf = Buffer.allocUnsafe(Math.min(length, st.size - c.offset));
          const { bytesRead } = await handle.read(buf, 0, buf.length, c.offset);
          bytes += bytesRead;
          const data = buf.subarray(0, bytesRead);
          if (bytesRead === length && !data.includes(10)) {
            if (length < MAX_LINE && !c.skip) {
              length = Math.min(MAX_LINE, length * 2);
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
            if (!c.skip && (tail || part.includes("rawUsage") || part.includes("usage") || part.includes("model"))) {
              try {
                const parsed = JSON.parse(part.toString("utf8")) as {
                  providerData?: { model?: unknown; requestModelName?: unknown };
                };
                const mHint = parsed?.providerData?.model ?? parsed?.providerData?.requestModelName;
                if (typeof mHint === "string" && MODEL_RE.test(mHint.trim())) c.model = mHint.trim();
                const extracted = workbuddyUsage(parsed, c.model);
                if (extracted) {
                  const { event, messageId } = extracted;
                  if (event.at >= from && event.at <= now + 300000) {
                    const skipDup = messageId ? c.seenMsgIds.has(messageId) : false;
                    if (!skipDup) {
                      if (messageId) {
                        if (c.seenMsgIds.size >= 4096) {
                          const first = c.seenMsgIds.values().next().value;
                          if (first) c.seenMsgIds.delete(first);
                        }
                        c.seenMsgIds.add(messageId);
                      }
                      rows.push({ ...event, sessionId: target.id });
                    }
                  }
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
