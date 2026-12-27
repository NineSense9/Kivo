import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import type { AgentSessionSnapshot, SessionDetail } from "@kivo/protocol";

const execFileAsync = promisify(execFile);
const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const MAX_CARD_BYTES = 6000;

type ZstdSync = (buf: Buffer) => Buffer;
const zstdDecompressSync = (zlib as unknown as { zstdDecompressSync?: ZstdSync }).zstdDecompressSync;

export interface SessionHandoffGitInfo {
  isGitRepo: boolean;
  remoteUrl?: string;
  branch?: string;
  commit?: string;
  dirtyFiles: string[];
  dirtyCount: number;
}

export interface SessionHandoffTurn {
  role: "user" | "assistant";
  text: string;
  time?: string;
}

export interface SessionHandoffCard {
  cardId: string;
  nodeId: string;
  nodeName: string;
  adapterType: string;
  sessionId: string;
  title: string;
  workspacePath?: string;
  repoBasename?: string;
  updatedAt: string;
  generatedAt: string;
  initialGoal: string;
  recentTurns: SessionHandoffTurn[];
  touchedFiles: string[];
  git?: SessionHandoffGitInfo;
  markdown: string;
}

export interface HandoffSearchRoots {
  codexHome?: string;
  claudeHome?: string;
  agyAppData?: string;
  dshDirs?: string[];
  workbuddyHome?: string;
}

export function redactHandoffSecrets(raw: string): string {
  if (!raw) return "";
  return String(raw)
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]")
    .replace(/(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, "$1[REDACTED]@")
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, "sk-[REDACTED]")
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, "AIza[REDACTED]")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "gh_[REDACTED]")
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, "AKIA[REDACTED]")
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{12,}\b/g, "xox-[REDACTED]")
    .replace(/\bBearer\s+[A-Za-z0-9._\-+/=]{12,}\b/gi, "Bearer [REDACTED]")
    .replace(
      /\b(api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|client[_-]?secret|shared[_-]?secret|cloud[_-]?token|secret|password|passwd)\s*([:=])\s*(["']?)[^\s"',;`]{6,}\3/gi,
      "$1$2$3[REDACTED]$3",
    );
}

export function truncateUtf8Safe(input: string, maxBytes: number, suffix = "\n…(已截断至 6KB 交接上限)"): string {
  if (Buffer.byteLength(input, "utf8") <= maxBytes) return input;
  const suffixBytes = Buffer.byteLength(suffix, "utf8");
  const target = Math.max(32, maxBytes - suffixBytes);
  let acc = "";
  let used = 0;
  for (const ch of input) {
    const b = Buffer.byteLength(ch, "utf8");
    if (used + b > target) break;
    acc += ch;
    used += b;
  }
  return acc.trimEnd() + suffix;
}

function decodeMultiFrameZstd(buf: Buffer): string {
  if (!zstdDecompressSync) return "";
  const starts: number[] = [];
  let i = buf.indexOf(ZSTD_MAGIC);
  while (i !== -1) {
    starts.push(i);
    i = buf.indexOf(ZSTD_MAGIC, i + 4);
  }
  if (!starts.length) {
    try {
      return zstdDecompressSync(buf).toString("utf8");
    } catch {
      return "";
    }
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

function extractContentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((x) => x && typeof x === "object" && ["text", "input_text", "output_text", undefined].includes((x as any).type))
      .map((x) => (typeof (x as any).text === "string" ? (x as any).text : ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function cleanUserPromptText(raw: string): string {
  if (!raw) return "";
  if (/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/i.test(raw) && !/<USER_REQUEST>/i.test(raw)) {
    const rest = raw.replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, "").trim();
    if (!rest) return "";
  }
  const ur = raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  let s = ur?.[1] ? ur[1] : raw;
  s = s
    .replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/gi, " ")
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, " ")
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, " ")
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, " ")
    .replace(/<environment_context>[\s\S]*?<\/environment_context>/gi, " ")
    .replace(/<permissions instructions>[\s\S]*?<\/permissions instructions>/gi, " ")
    .replace(/<collaboration_mode>[\s\S]*?<\/collaboration_mode>/gi, " ")
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, " ")
    .trim();
  const reqMatches = [...s.matchAll(/(?:^|\n)##\s*My request(?:\s+for\s+Codex)?\s*:\s*/gi)];
  if (reqMatches.length > 0) {
    const last = reqMatches[reqMatches.length - 1]!;
    const tail = s.slice((last.index ?? 0) + last[0].length).trim();
    if (tail) s = tail;
  }
  return s.trim();
}

export async function inspectWorkspaceGit(workspacePath?: string): Promise<SessionHandoffGitInfo | undefined> {
  if (!workspacePath || !fs.existsSync(workspacePath)) return undefined;
  try {
    const st = await fsp.stat(workspacePath);
    if (!st.isDirectory()) return undefined;
  } catch {
    return undefined;
  }
  const runGit = async (args: string[]) => {
    try {
      const { stdout } = await execFileAsync("git", args, {
        cwd: workspacePath,
        timeout: 1500,
        windowsHide: true,
        maxBuffer: 512 * 1024,
      });
      return stdout.trim();
    } catch {
      return "";
    }
  };
  const inside = await runGit(["rev-parse", "--is-inside-work-tree"]);
  if (inside !== "true") return { isGitRepo: false, dirtyFiles: [], dirtyCount: 0 };

  const [branch, commit, rawRemote, porcelain] = await Promise.all([
    runGit(["rev-parse", "--abbrev-ref", "HEAD"]),
    runGit(["rev-parse", "--short", "HEAD"]),
    runGit(["config", "--get", "remote.origin.url"]),
    runGit(["status", "--porcelain"]),
  ]);
  const dirtyLines = porcelain
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const dirtyFiles = dirtyLines
    .slice(0, 16)
    .map((line) => line.replace(/^[MADRCU?!]{1,2}\s+/, "").trim())
    .filter(Boolean);
  return {
    isGitRepo: true,
    remoteUrl: rawRemote ? redactHandoffSecrets(rawRemote) : undefined,
    branch: branch || undefined,
    commit: commit || undefined,
    dirtyFiles,
    dirtyCount: dirtyLines.length,
  };
}

async function findFileMatching(
  root: string,
  maxDepth: number,
  predicate: (fullPath: string, name: string) => boolean,
): Promise<string | undefined> {
  if (!root || !fs.existsSync(root)) return undefined;
  const walk = async (dir: string, depth: number): Promise<string | undefined> => {
    if (depth > maxDepth) return undefined;
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return undefined;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isFile() && predicate(full, e.name)) return full;
    }
    for (const e of entries) {
      if (e.isDirectory() && !e.isSymbolicLink()) {
        const hit = await walk(path.join(dir, e.name), depth + 1);
        if (hit) return hit;
      }
    }
    return undefined;
  };
  return walk(root, 0);
}

async function resolveSessionTranscriptPath(
  adapterType: string,
  sessionId: string,
  roots: HandoffSearchRoots = {},
): Promise<string | undefined> {
  const cleanId = sessionId.trim();
  if (!cleanId || /[\\/\0]/.test(cleanId)) return undefined;
  const home = os.homedir();

  if (adapterType === "antigravity") {
    if (!UUID_RE.test(cleanId)) return undefined;
    const appData = roots.agyAppData ?? process.env.KIVO_AGY_APPDATA ?? path.join(home, ".gemini", "antigravity");
    const p = path.join(appData, "brain", cleanId, ".system_generated", "logs", "transcript.jsonl");
    return fs.existsSync(p) ? p : undefined;
  }

  if (adapterType === "codex") {
    const codexHome = roots.codexHome ?? process.env.CODEX_HOME ?? path.join(home, ".codex");
    for (const sub of ["sessions", "archived_sessions"]) {
      const hit = await findFileMatching(
        path.join(codexHome, sub),
        5,
        (_full, name) => /^rollout-.+\.jsonl(?:\.zstd?)?$/i.test(name) && name.includes(cleanId),
      );
      if (hit) return hit;
    }
    return undefined;
  }

  if (adapterType === "claude-code") {
    const claudeHome = roots.claudeHome ?? process.env.CLAUDE_CONFIG_DIR ?? path.join(home, ".claude");
    return findFileMatching(
      path.join(claudeHome, "projects"),
      3,
      (_full, name) => name === `${cleanId}.jsonl` || (name.endsWith(".jsonl") && name.includes(cleanId)),
    );
  }

  if (adapterType === "workbuddy") {
    const wbHome = roots.workbuddyHome ?? process.env.KIVO_WORKBUDDY_HOME ?? path.join(home, ".workbuddy");
    return findFileMatching(
      path.join(wbHome, "projects"),
      3,
      (_full, name) => name === `${cleanId}.jsonl` || (name.endsWith(".jsonl") && name.includes(cleanId)),
    );
  }

  if (adapterType === "dsh") {
    const dirs = roots.dshDirs ?? [
      ...(process.env.KIVO_DSH_HOME ? [path.join(process.env.KIVO_DSH_HOME, "sessions")] : []),
      "D:\\dsh\\home\\sessions",
      path.join(home, ".dsh", "sessions"),
      path.join(home, ".dsh", "home", "sessions"),
    ];
    for (const d of dirs) {
      const hit = await findFileMatching(
        d,
        4,
        (full, name) => /\.jsonl(?:\.zstd?)?$/i.test(name) && (full.includes(cleanId) || name.includes(cleanId)),
      );
      if (hit) return hit;
    }
  }
  return undefined;
}

function recordTouchedPath(set: Set<string>, rawPath: unknown, workspacePath?: string) {
  if (typeof rawPath !== "string") return;
  const p = rawPath.trim();
  if (!p || p.length > 260 || p.includes("\n") || /\.gemini[\\/]antigravity[\\/]brain/i.test(p)) return;
  if (workspacePath && p.toLowerCase().startsWith(workspacePath.toLowerCase())) {
    const rel = p.slice(workspacePath.length).replace(/^[\\/]+/, "");
    if (rel) {
      set.add(rel);
      return;
    }
  }
  if (/^[A-Za-z]:[\\/]/.test(p) || p.startsWith("/") || /[\\/]/.test(p)) {
    set.add(p);
  }
}

export async function parseFullSessionForHandoff(
  filePath: string,
  adapterType: string,
  knownWorkspace?: string,
): Promise<{
  turns: SessionHandoffTurn[];
  workspacePath?: string;
  title?: string;
  touchedFiles: string[];
}> {
  const st = await fsp.stat(filePath);
  // Read up to 24 MiB safely; for enormous logs read head (2 MiB for initial goal) + tail (8 MiB for recent turns)
  let rawText = "";
  if (/\.zstd?$/i.test(filePath)) {
    const maxCompressed = Math.min(st.size, 24 * 1024 * 1024);
    const buf = Buffer.alloc(maxCompressed);
    const fh = await fsp.open(filePath, "r");
    try {
      await fh.read(buf, 0, maxCompressed, 0);
    } finally {
      await fh.close();
    }
    rawText = decodeMultiFrameZstd(buf);
  } else if (st.size <= 16 * 1024 * 1024) {
    rawText = await fsp.readFile(filePath, "utf8");
  } else {
    const fh = await fsp.open(filePath, "r");
    try {
      const headBuf = Buffer.alloc(2 * 1024 * 1024);
      const tailLen = 6 * 1024 * 1024;
      const tailBuf = Buffer.alloc(tailLen);
      await fh.read(headBuf, 0, headBuf.length, 0);
      await fh.read(tailBuf, 0, tailLen, st.size - tailLen);
      const headStr = headBuf.toString("utf8");
      const tailStr = tailBuf.toString("utf8");
      const headCut = headStr.lastIndexOf("\n");
      const tailCut = tailStr.indexOf("\n");
      rawText = (headCut > 0 ? headStr.slice(0, headCut) : headStr) + "\n" + (tailCut >= 0 ? tailStr.slice(tailCut + 1) : tailStr);
    } finally {
      await fh.close();
    }
  }

  const turns: SessionHandoffTurn[] = [];
  const touched = new Set<string>();
  let dir = knownWorkspace;
  let explicitTitle: string | undefined;
  let lastCodexUser = "";
  let lastCodexAssistant = "";

  for (const line of rawText.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let row: any;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (!row || typeof row !== "object") continue;

    if (adapterType === "codex") {
      const p = row.payload || {};
      if (row.type === "session_meta" || row.type === "turn_context") {
        if (typeof p.cwd === "string" && p.cwd.trim()) dir = dir || p.cwd.trim();
        continue;
      }
      if (row.type === "response_item" && p.type === "function_call" && typeof p.arguments === "string") {
        try {
          const args = JSON.parse(p.arguments);
          recordTouchedPath(touched, args.path ?? args.file_path ?? args.workdir, dir);
        } catch {
          /* ignore */
        }
      }
      let role: "user" | "assistant" | undefined;
      let body = "";
      if (row.type === "event_msg" && (p.type === "user_message" || p.type === "agent_message")) {
        role = p.type === "user_message" ? "user" : "assistant";
        body = typeof p.message === "string" ? p.message : "";
      } else if (row.type === "response_item" && p.type === "message" && (p.role === "user" || p.role === "assistant")) {
        role = p.role;
        body = extractContentText(p.content);
      }
      if (!role || !body.trim()) continue;
      if (role === "user" && /^\s*<(?:environment_context|permissions instructions|collaboration_mode|local-command-)/i.test(body)) {
        continue;
      }
      const cleaned = role === "user" ? cleanUserPromptText(body) : body.trim();
      if (!cleaned) continue;
      if (role === "user" && cleaned === lastCodexUser) continue;
      if (role === "assistant" && cleaned === lastCodexAssistant) continue;
      if (role === "user") lastCodexUser = cleaned;
      else lastCodexAssistant = cleaned;
      turns.push({ role, text: cleaned, time: typeof row.timestamp === "string" ? row.timestamp : undefined });
    } else if (adapterType === "claude-code") {
      if (row.isSidechain || row.isMeta) continue;
      if (typeof row.cwd === "string" && row.cwd.trim()) dir = dir || row.cwd.trim();
      if (Array.isArray(row.message?.content)) {
        for (const blk of row.message.content) {
          if (blk?.type === "tool_use" && blk.input && typeof blk.input === "object") {
            recordTouchedPath(touched, blk.input.file_path ?? blk.input.path, dir);
          }
        }
      }
      if (row.type === "user" || row.type === "assistant") {
        const rawBody = extractContentText(row.message?.content);
        const cleaned = row.type === "user" ? cleanUserPromptText(rawBody) : rawBody.trim();
        if (cleaned) turns.push({ role: row.type, text: cleaned, time: typeof row.timestamp === "string" ? row.timestamp : undefined });
      }
    } else if (adapterType === "antigravity") {
      if (row.type === "USER_INPUT" && typeof row.content === "string") {
        const cleaned = cleanUserPromptText(row.content);
        if (cleaned) turns.push({ role: "user", text: cleaned, time: row.created_at });
      } else if (row.type === "PLANNER_RESPONSE") {
        if (Array.isArray(row.tool_calls)) {
          for (const tc of row.tool_calls) {
            const args = tc?.args || {};
            const p = args.Path ?? args.AbsolutePath ?? args.path;
            if (typeof p === "string" && !dir && /^[A-Za-z]:[\\/]/.test(p) && !/\.gemini[\\/]antigravity/i.test(p)) {
              const parts = p.split(/[\\/]/);
              if (parts.length >= 3) dir = parts.slice(0, 3).join(path.sep);
            }
            recordTouchedPath(touched, p, dir);
          }
        }
        if (typeof row.content === "string" && row.content.trim()) {
          turns.push({ role: "assistant", text: row.content.trim(), time: row.created_at });
        }
      }
    } else if (adapterType === "dsh") {
      const tIso = typeof row.time === "number" && Number.isFinite(row.time) ? new Date(row.time).toISOString() : undefined;
      if (row.type === "session" && typeof row.cwd === "string") {
        dir = dir || row.cwd;
      } else if (row.type === "session/title" && typeof row.data?.title === "string") {
        explicitTitle = row.data.title.trim() || explicitTitle;
      } else if (row.type === "tool/call" && row.data?.arguments && typeof row.data.arguments === "object") {
        recordTouchedPath(touched, row.data.arguments.path ?? row.data.arguments.file_path, dir);
      } else if (row.type === "user/message") {
        const cleaned = cleanUserPromptText(extractContentText(row.data?.content));
        if (cleaned) turns.push({ role: "user", text: cleaned, time: tIso });
      } else if (row.type === "assistant/message") {
        const txt = extractContentText(row.data?.message?.content ?? row.data?.content ?? row.data?.text).trim();
        if (txt) turns.push({ role: "assistant", text: txt, time: tIso });
      }
    } else if (adapterType === "workbuddy") {
      if (typeof row.cwd === "string" && row.cwd.trim()) dir = dir || row.cwd.trim();
      if (row.type === "ai-title" && typeof row.aiTitle === "string" && row.aiTitle.trim()) {
        explicitTitle = row.aiTitle.trim();
      } else if (row.type === "function_call" && typeof row.arguments === "string") {
        try {
          const args = JSON.parse(row.arguments);
          recordTouchedPath(touched, args.path ?? args.file_path, dir);
        } catch {
          /* ignore */
        }
      } else if (row.type === "message" && (row.role === "user" || row.role === "assistant")) {
        const rawBody = extractContentText(row.content);
        const cleaned = row.role === "user" ? cleanUserPromptText(rawBody) : rawBody.trim();
        if (cleaned) {
          const ts = typeof row.timestamp === "number" ? new Date(row.timestamp > 1e12 ? row.timestamp : row.timestamp * 1000).toISOString() : undefined;
          turns.push({ role: row.role, text: cleaned, time: ts });
        }
      }
    }
  }

  return {
    turns,
    workspacePath: dir,
    title: explicitTitle,
    touchedFiles: [...touched].slice(0, 16),
  };
}

export function composeHandoffMarkdown(card: Omit<SessionHandoffCard, "markdown">): string {
  const lines: string[] = [];
  lines.push(`# 跨设备 / 跨 Agent 续接交接卡`);
  lines.push(`- **原会话**: ${card.title}`);
  lines.push(`- **来源**: ${card.adapterType} @ ${card.nodeName} (\`${card.sessionId.slice(0, 16)}\`)`);
  if (card.workspacePath) {
    lines.push(`- **原工作目录**: \`${card.workspacePath}\``);
  }
  if (card.git?.isGitRepo) {
    const gitMeta = [
      card.git.branch ? `分支 \`${card.git.branch}\`` : "",
      card.git.commit ? `提交 \`${card.git.commit}\`` : "",
      card.git.remoteUrl ? `远程 ${card.git.remoteUrl}` : "",
      card.git.dirtyCount > 0 ? `未提交改动 ${card.git.dirtyCount} 个文件` : "工作区干净",
    ]
      .filter(Boolean)
      .join(" · ");
    lines.push(`- **Git 状态**: ${gitMeta}`);
    if (card.git.dirtyFiles.length > 0) {
      lines.push(`- **原机未提交文件**: ${card.git.dirtyFiles.slice(0, 10).map((f) => `\`${f}\``).join(", ")}${card.git.dirtyCount > 10 ? " 等" : ""}`);
    }
  } else if (card.workspacePath) {
    lines.push(`- **Git 状态**: 非 Git 仓库（若换到另一台电脑续接，请先通过 Kivo 文件中心或手动同步项目文件）`);
  }
  if (card.touchedFiles.length > 0) {
    lines.push(`- **近期涉及文件**: ${card.touchedFiles.slice(0, 10).map((f) => `\`${f}\``).join(", ")}`);
  }

  lines.push("");
  lines.push(`## 一、原始任务目标`);
  lines.push(card.initialGoal || card.title);

  if (card.recentTurns.length > 0) {
    lines.push("");
    lines.push(`## 二、最近关键对话与进展摘录`);
    for (const t of card.recentTurns) {
      const speaker = t.role === "user" ? "用户" : `原 Agent (${card.adapterType})`;
      lines.push(`### ${speaker}`);
      lines.push(t.text);
    }
  }

  lines.push("");
  lines.push(`## 三、本次续接要求`);
  lines.push(`请基于以上交接上下文与当前工作目录中的实际代码状态继续推进（先快速核对当前目录代码状态，再接着完成后续工作）：`);
  lines.push("");

  const redacted = redactHandoffSecrets(lines.join("\n"));
  return truncateUtf8Safe(redacted, MAX_CARD_BYTES);
}

export async function buildSessionHandoffCard(params: {
  nodeId: string;
  nodeName: string;
  adapterType: string;
  sessionId: string;
  snapshot?: AgentSessionSnapshot | null;
  detailFallback?: SessionDetail | null;
  roots?: HandoffSearchRoots;
}): Promise<SessionHandoffCard | null> {
  const { nodeId, nodeName, adapterType, sessionId, snapshot, detailFallback, roots } = params;
  const filePath = await resolveSessionTranscriptPath(adapterType, sessionId, roots);

  let turns: SessionHandoffTurn[] = [];
  let workspacePath = snapshot?.workspacePath ?? detailFallback?.workspacePath;
  let parsedTitle: string | undefined;
  let touchedFiles: string[] = [];

  if (filePath) {
    try {
      const parsed = await parseFullSessionForHandoff(filePath, adapterType, workspacePath);
      turns = parsed.turns;
      workspacePath = workspacePath || parsed.workspacePath;
      parsedTitle = parsed.title;
      touchedFiles = parsed.touchedFiles;
    } catch {
      /* fall through to detailFallback */
    }
  }

  if (turns.length === 0 && detailFallback?.steps?.length) {
    for (const st of detailFallback.steps) {
      if (st.kind === "user" && (st.detail || st.title)) {
        turns.push({ role: "user", text: cleanUserPromptText(st.detail || st.title), time: st.startedAt });
      } else if (st.kind === "message" && (st.detail || st.title)) {
        turns.push({ role: "assistant", text: (st.detail || st.title).trim(), time: st.startedAt });
      }
    }
  }

  if (turns.length === 0 && !snapshot && !detailFallback) {
    return null;
  }

  const firstUser = turns.find((t) => t.role === "user")?.text ?? snapshot?.title ?? detailFallback?.title ?? sessionId;
  const initialGoal = redactHandoffSecrets(firstUser).slice(0, 900);
  const rawTitle = parsedTitle || snapshot?.title || detailFallback?.title || firstUser.replace(/\s+/g, " ").slice(0, 88) || sessionId;
  const title = redactHandoffSecrets(cleanUserPromptText(rawTitle) || rawTitle).replace(/\s+/g, " ").slice(0, 100);

  // Pick last up to 6 turns (3 user/assistant pairs), capping each turn cleanly so total fits inside 6 KB
  const tailSlice = turns.slice(-6).map((t) => ({
    role: t.role,
    time: t.time,
    text: redactHandoffSecrets(t.text.length > 680 ? `${t.text.slice(0, 660).trimEnd()}…` : t.text),
  }));

  const git = await inspectWorkspaceGit(workspacePath);
  const repoBasename = workspacePath ? workspacePath.replace(/[\\/]+$/, "").split(/[\\/]/).pop() : undefined;
  const updatedAt = snapshot?.updatedAt ?? detailFallback?.updatedAt ?? turns[turns.length - 1]?.time ?? new Date().toISOString();
  const generatedAt = new Date().toISOString();

  const baseCard: Omit<SessionHandoffCard, "markdown"> = {
    cardId: `${nodeId}:${adapterType}:${sessionId}`,
    nodeId,
    nodeName,
    adapterType,
    sessionId,
    title,
    workspacePath,
    repoBasename,
    updatedAt,
    generatedAt,
    initialGoal,
    recentTurns: tailSlice,
    touchedFiles: touchedFiles.map((f) => redactHandoffSecrets(f)),
    git,
  };

  return {
    ...baseCard,
    markdown: composeHandoffMarkdown(baseCard),
  };
}

export class HandoffCardCache {
  private readonly cache = new Map<string, { updatedAt: string; card: SessionHandoffCard }>();

  async getOrBuild(params: {
    nodeId: string;
    nodeName: string;
    adapterType: string;
    sessionId: string;
    snapshot?: AgentSessionSnapshot | null;
    detailFallback?: SessionDetail | null;
    roots?: HandoffSearchRoots;
    forceFresh?: boolean;
  }): Promise<SessionHandoffCard | null> {
    const key = `${params.adapterType}:${params.sessionId}`;
    const snapUpdated = params.snapshot?.updatedAt;
    const hit = this.cache.get(key);
    if (!params.forceFresh && hit && snapUpdated && hit.updatedAt === snapUpdated) {
      return { ...hit.card, nodeId: params.nodeId, nodeName: params.nodeName };
    }
    const card = await buildSessionHandoffCard(params);
    if (card) {
      if (this.cache.size >= 160) {
        const oldest = this.cache.keys().next().value;
        if (oldest) this.cache.delete(oldest);
      }
      this.cache.set(key, { updatedAt: card.updatedAt, card });
    }
    return card;
  }

  async collectRecentForPeerSync(params: {
    nodeId: string;
    nodeName: string;
    sessions: AgentSessionSnapshot[];
    roots?: HandoffSearchRoots;
    maxAgeMs?: number;
    maxItems?: number;
  }): Promise<SessionHandoffCard[]> {
    const maxAgeMs = params.maxAgeMs ?? 48 * 3600_000;
    const maxItems = params.maxItems ?? 40;
    const cutoff = Date.now() - maxAgeMs;
    const eligible = params.sessions
      .filter((s) => ["codex", "claude-code", "antigravity", "dsh", "workbuddy"].includes(s.adapterType))
      .filter((s) => {
        const t = Date.parse(s.updatedAt);
        return Number.isFinite(t) && t >= cutoff;
      })
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, maxItems);

    const out: SessionHandoffCard[] = [];
    for (const snap of eligible) {
      const card = await this.getOrBuild({
        nodeId: params.nodeId,
        nodeName: params.nodeName,
        adapterType: snap.adapterType,
        sessionId: snap.sessionId,
        snapshot: snap,
        roots: params.roots,
      });
      if (card) out.push(card);
    }
    return out;
  }
}
