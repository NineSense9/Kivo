import fs from "node:fs/promises";
import path from "node:path";
import type { UsageEvent, UsageReading } from "@kivo/protocol";
import { decodeZstdFramesWithOffset } from "./zstd.js";

type Cursor = {
  key: string;
  offset: number;
  size: number;
  mtime: number;
  model?: string;
  seen: Set<string>;
};

type FileTarget = {
  id: string;
  file: string;
  zstd: boolean;
  mtimeMs: number;
};

const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{3,127}$/;
const MODEL_RE = /^[\w][\w ./():+-]{0,95}$/;
const LOG_CANDIDATES = [
  "session.v4.jsonl.zstd",
  "session.jsonl.zstd",
  "session.v4.jsonl",
  "session.jsonl",
] as const;
const MAX_CHUNK_BYTES = 8 * 1024 * 1024;

const safeCount = (n: unknown): number | undefined =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= 1e12 ? n : undefined;

export function extractDshModelHint(raw: unknown): string | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as {
    type?: unknown;
    model?: unknown;
    data?: {
      model?: unknown;
      message?: { model?: unknown };
      header?: { config?: { model?: unknown } };
    };
  };
  const cand =
    r.data?.model ??
    r.data?.header?.config?.model ??
    r.data?.message?.model ??
    r.model;
  return typeof cand === "string" && MODEL_RE.test(cand.trim()) ? cand.trim() : undefined;
}

export function dshUsage(raw: unknown, fallbackModel?: string): { event: UsageEvent; dedupKey?: string } | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as {
    type?: unknown;
    time?: unknown;
    timestamp?: unknown;
    model?: unknown;
    data?: {
      turn?: unknown;
      step?: unknown;
      durationMs?: unknown;
      model?: unknown;
      message?: { id?: unknown; model?: unknown };
      usage?: Record<string, unknown>;
      tokenUsage?: Record<string, unknown>;
    };
    usage?: Record<string, unknown>;
  };

  const u = r.data?.usage ?? r.data?.tokenUsage ?? r.usage;
  if (!u || typeof u !== "object") return undefined;

  let at = Number.NaN;
  if (typeof r.time === "number" && Number.isFinite(r.time)) {
    at = r.time > 1e12 ? Math.trunc(r.time) : Math.trunc(r.time * 1000);
  } else if (typeof r.timestamp === "string") {
    at = Date.parse(r.timestamp);
  }
  if (!Number.isFinite(at)) return undefined;

  const input = safeCount(u.inputTokens ?? u.input_tokens ?? u.prompt_tokens);
  const cache =
    safeCount(u.cacheReadTokens ?? u.cache_read_input_tokens ?? u.prompt_cache_hit_tokens) ??
    (input !== undefined ? 0 : undefined);
  const output = safeCount(u.outputTokens ?? u.output_tokens ?? u.completion_tokens);
  const thinking = safeCount(
    u.reasoningTokens ?? u.reasoning_tokens ?? u.thinkingTokens ?? u.completion_thinking_tokens,
  );
  if (input === undefined && output === undefined) return undefined;

  const dur = typeof r.data?.durationMs === "number" ? r.data.durationMs : undefined;
  const speed =
    output && output > 0 && dur && dur >= 250
      ? Math.round((output / (dur / 1000)) * 10) / 10
      : undefined;

  const hint = extractDshModelHint(r) ?? fallbackModel;
  const model = typeof hint === "string" && MODEL_RE.test(hint) ? hint : undefined;

  const msgId = typeof r.data?.message?.id === "string" && r.data.message.id ? r.data.message.id : undefined;
  const turnStep =
    (typeof r.data?.turn === "number" || typeof r.data?.turn === "string") &&
    (typeof r.data?.step === "number" || typeof r.data?.step === "string")
      ? `ts:${r.data.turn}:${r.data.step}`
      : undefined;

  return {
    event: {
      at,
      input,
      cache,
      output,
      ...(thinking !== undefined ? { thinking } : {}),
      ...(model ? { model } : {}),
      ...(speed !== undefined ? { speed } : {}),
    },
    dedupKey: msgId ?? turnStep,
  };
}

export function dshUsageReader(sessionRoots: string[]) {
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
      const found: FileTarget[] = [];
      const seenSessionIds = new Set<string>();
      for (const root of sessionRoots) {
        const workspaces = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
        for (const ws of workspaces) {
          if (!ws.isDirectory()) continue;
          const wsDir = path.join(root, ws.name);
          const children = await fs.readdir(wsDir, { withFileTypes: true }).catch(() => []);
          for (const child of children) {
            if (!child.isDirectory() || !SESSION_ID_RE.test(child.name)) continue;
            if (seenSessionIds.has(child.name)) continue;
            const sessDir = path.join(wsDir, child.name);
            for (const cand of LOG_CANDIDATES) {
              const fp = path.join(sessDir, cand);
              const st = await fs.lstat(fp).catch(() => null);
              if (st && st.isFile() && st.size > 0) {
                seenSessionIds.add(child.name);
                found.push({
                  id: child.name,
                  file: fp,
                  zstd: cand.endsWith(".zstd"),
                  mtimeMs: st.mtimeMs,
                });
                break;
              }
            }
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
    }

    if (!targets.length) return [];

    let idle = 0;
    let bytes = 0;
    for (let n = 0; n < 16 && idle < targets.length && bytes < MAX_CHUNK_BYTES && rows.length < 256; n++) {
      const target = targets[next];
      next = (next + 1) % targets.length;
      idle++;
      let handle;
      try {
        const st = await fs.lstat(target.file);
        if (!st.isFile() || st.mtimeMs < from) continue;
        const key = [st.dev, st.ino, st.birthtimeMs].join("/");
        let c = cursors.get(target.file);
        if (!c || c.key !== key || st.size < c.size) {
          c = { key, offset: 0, size: st.size, mtime: st.mtimeMs, seen: new Set() };
          cursors.set(target.file, c);
        }
        c.size = st.size;
        c.mtime = st.mtimeMs;
        if (c.offset >= st.size) continue;

        handle = await fs.open(target.file, "r");
        const opened = await handle.stat();
        if (!opened.isFile() || st.ino !== opened.ino || st.dev !== opened.dev) continue;

        const remaining = st.size - c.offset;
        const toRead = Math.min(remaining, MAX_CHUNK_BYTES);
        const buf = Buffer.allocUnsafe(toRead);
        const { bytesRead } = await handle.read(buf, 0, toRead, c.offset);
        if (bytesRead <= 0) continue;
        bytes += bytesRead;
        const slice = buf.subarray(0, bytesRead);

        let decodedText = "";
        let advanceBytes = 0;
        if (target.zstd) {
          const { text, consumedBytes } = decodeZstdFramesWithOffset(slice);
          decodedText = text;
          advanceBytes = consumedBytes;
        } else {
          const lastLf = slice.lastIndexOf(10);
          if (c.offset + bytesRead >= st.size) {
            decodedText = slice.toString("utf8");
            advanceBytes = bytesRead;
          } else if (lastLf >= 0) {
            decodedText = slice.subarray(0, lastLf + 1).toString("utf8");
            advanceBytes = lastLf + 1;
          }
        }

        if (advanceBytes <= 0) continue;

        const lines = decodedText.split(/\r?\n/);
        let hitLimit = false;
        for (const line of lines) {
          if (!line.trim()) continue;
          let parsed: unknown;
          try {
            parsed = JSON.parse(line);
          } catch {
            continue;
          }
          const modelHint = extractDshModelHint(parsed);
          if (modelHint) c.model = modelHint;
          const extracted = dshUsage(parsed, c.model);
          if (!extracted) continue;
          const { event, dedupKey } = extracted;
          if (event.at < from || event.at > now + 300000) continue;
          if (dedupKey) {
            if (c.seen.has(dedupKey)) continue;
            if (c.seen.size >= 4096) {
              const first = c.seen.values().next().value;
              if (first) c.seen.delete(first);
            }
            c.seen.add(dedupKey);
          }
          rows.push({ ...event, sessionId: target.id });
          if (rows.length >= 256) {
            hitLimit = true;
            break;
          }
        }

        // Only advance byte offset past the chunk when all lines in it were processed
        if (!hitLimit) {
          c.offset += advanceBytes;
        }
        idle = 0;
      } catch {
        /* Unreadable log never blocks other sessions */
      } finally {
        await handle?.close().catch(() => {});
      }
    }
    return rows;
  };
}
