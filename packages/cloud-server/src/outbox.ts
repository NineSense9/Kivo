import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const OUTBOX_TTL_MS = 24 * 3600_000;
const MAX_PUSH_FILE_BYTES = 512 * 1024 * 1024; // 512 MiB hard safety ceiling
const DEFAULT_CHUNK_BYTES = 1024 * 1024; // 1 MiB binary (1.33 MiB base64 JSON)

export interface OutboxStagedItem {
  itemId: string;
  targetPeerId: string;
  targetNodeId: string;
  fileName: string;
  bytes: number;
  sha256: string;
  createdAt: number;
  expiresAt: number;
}

export interface InboxFileReceipt {
  transferId: string;
  senderPeerId: string;
  senderNodeId: string;
  senderName: string;
  fileName: string;
  savedPath: string;
  savedDir: string;
  bytes: number;
  sha256: string;
  receivedAt: string;
  elapsedMs: number;
}

export function sanitizeDropFileName(rawName: string): string {
  let base = path.basename(String(rawName || "").trim());
  base = base
    .replace(/[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, "_")
    .replace(/[. ]+$/g, "")
    .replace(/^\.+/, "");
  if (!base || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..+)?$/i.test(base)) {
    base = `file-${Date.now()}.bin`;
  }
  if (base.length > 140) {
    const ext = path.extname(base).slice(0, 20);
    base = base.slice(0, 140 - ext.length) + ext;
  }
  return base;
}

async function computeFileSha256(filePath: string): Promise<string> {
  const hash = crypto.createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    const rs = fs.createReadStream(filePath);
    rs.on("data", (c) => hash.update(c));
    rs.on("end", () => resolve());
    rs.on("error", reject);
  });
  return hash.digest("hex");
}

export class OutboxTransferManager {
  private readonly outboxRoot: string;
  private readonly inboxRoot: string;
  private readonly inboxHistory: InboxFileReceipt[] = [];
  private readonly onReceived?: (receipt: InboxFileReceipt) => void;

  constructor(opts: {
    outboxRoot?: string;
    inboxRoot?: string;
    onReceived?: (receipt: InboxFileReceipt) => void;
  } = {}) {
    this.outboxRoot = opts.outboxRoot ?? path.join(os.homedir(), ".kivo", "outbox");
    this.inboxRoot = opts.inboxRoot ?? path.join(os.homedir(), "Downloads", "Kivo");
    this.onReceived = opts.onReceived;
  }

  getInboxRoot(): string {
    return this.inboxRoot;
  }

  listInboxReceipts(): InboxFileReceipt[] {
    return [...this.inboxHistory];
  }

  async pruneExpired(now = Date.now()): Promise<number> {
    if (!fs.existsSync(this.outboxRoot)) return 0;
    let removed = 0;
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(this.outboxRoot, { withFileTypes: true });
    } catch {
      return 0;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const dir = path.join(this.outboxRoot, ent.name);
      const metaPath = path.join(dir, "meta.json");
      try {
        if (!fs.existsSync(metaPath)) {
          const st = await fsp.stat(dir);
          if (now - st.mtimeMs > OUTBOX_TTL_MS) {
            await fsp.rm(dir, { recursive: true, force: true });
            removed++;
          }
          continue;
        }
        const meta = JSON.parse(await fsp.readFile(metaPath, "utf8")) as OutboxStagedItem;
        if (!meta.expiresAt || now >= meta.expiresAt) {
          await fsp.rm(dir, { recursive: true, force: true });
          removed++;
        }
      } catch {
        /* ignore */
      }
    }
    return removed;
  }

  async stageOutgoingFile(params: {
    sourcePath: string;
    targetPeerId: string;
    targetNodeId: string;
  }): Promise<OutboxStagedItem> {
    await this.pruneExpired();
    const src = path.resolve(String(params.sourcePath || "").trim());
    const lst = await fsp.lstat(src).catch(() => null);
    if (!lst || !lst.isFile() || lst.isSymbolicLink()) {
      throw new Error("只能投递本地普通文件（不支持目录或符号链接）");
    }
    if (lst.size > MAX_PUSH_FILE_BYTES) {
      throw new Error("单次投递文件大小不能超过 512 MB");
    }

    const itemId = crypto.randomUUID();
    const itemDir = path.join(this.outboxRoot, itemId);
    await fsp.mkdir(itemDir, { recursive: true, mode: 0o700 });
    const payloadPath = path.join(itemDir, "payload.bin");

    const hash = crypto.createHash("sha256");
    let copiedBytes = 0;
    await new Promise<void>((resolve, reject) => {
      const rs = fs.createReadStream(src);
      const ws = fs.createWriteStream(payloadPath, { mode: 0o600 });
      rs.on("data", (chunk: Buffer | string) => {
        const b = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        copiedBytes += b.length;
        hash.update(b);
      });
      rs.on("error", reject);
      ws.on("error", reject);
      ws.on("finish", () => resolve());
      rs.pipe(ws);
    });

    const now = Date.now();
    const meta: OutboxStagedItem = {
      itemId,
      targetPeerId: params.targetPeerId,
      targetNodeId: params.targetNodeId,
      fileName: sanitizeDropFileName(path.basename(src)),
      bytes: copiedBytes,
      sha256: hash.digest("hex"),
      createdAt: now,
      expiresAt: now + OUTBOX_TTL_MS,
    };
    await fsp.writeFile(path.join(itemDir, "meta.json"), JSON.stringify(meta, null, 2), { mode: 0o600 });
    return meta;
  }

  private async loadAuthorizedItem(itemId: string, requestingPeerId: string): Promise<{ meta: OutboxStagedItem; payloadPath: string; itemDir: string }> {
    if (!/^[0-9a-f-]{36}$/i.test(itemId)) throw new Error("INVALID_ITEM_ID");
    const itemDir = path.join(this.outboxRoot, itemId);
    const metaPath = path.join(itemDir, "meta.json");
    const payloadPath = path.join(itemDir, "payload.bin");
    if (!fs.existsSync(metaPath) || !fs.existsSync(payloadPath)) {
      throw new Error("OUTBOX_ITEM_NOT_FOUND");
    }
    const meta = JSON.parse(await fsp.readFile(metaPath, "utf8")) as OutboxStagedItem;
    if (meta.targetPeerId !== requestingPeerId) {
      throw new Error("OUTBOX_FORBIDDEN_PEER");
    }
    if (Date.now() >= meta.expiresAt) {
      await fsp.rm(itemDir, { recursive: true, force: true }).catch(() => {});
      throw new Error("OUTBOX_ITEM_EXPIRED");
    }
    return { meta, payloadPath, itemDir };
  }

  async readStagedChunk(params: {
    itemId: string;
    requestingPeerId: string;
    offset?: number;
    length?: number;
  }): Promise<{
    itemId: string;
    fileName: string;
    totalBytes: number;
    offset: number;
    bytesRead: number;
    chunkBase64: string;
    eof: boolean;
    sha256: string;
  }> {
    const { meta, payloadPath } = await this.loadAuthorizedItem(params.itemId, params.requestingPeerId);
    const offset = Math.max(0, Math.floor(Number(params.offset ?? 0) || 0));
    const maxLen = Math.max(4096, Math.min(2 * 1024 * 1024, Math.floor(Number(params.length ?? DEFAULT_CHUNK_BYTES) || DEFAULT_CHUNK_BYTES)));
    const toRead = Math.max(0, Math.min(maxLen, meta.bytes - offset));
    const buf = Buffer.alloc(toRead);
    if (toRead > 0) {
      const fh = await fsp.open(payloadPath, "r");
      try {
        await fh.read(buf, 0, toRead, offset);
      } finally {
        await fh.close();
      }
    }
    return {
      itemId: meta.itemId,
      fileName: meta.fileName,
      totalBytes: meta.bytes,
      offset,
      bytesRead: toRead,
      chunkBase64: buf.toString("base64"),
      eof: offset + toRead >= meta.bytes,
      sha256: meta.sha256,
    };
  }

  async ackAndCleanupItem(itemId: string, requestingPeerId: string): Promise<boolean> {
    const { itemDir } = await this.loadAuthorizedItem(itemId, requestingPeerId);
    await fsp.rm(itemDir, { recursive: true, force: true }).catch(() => {});
    return true;
  }

  async pullIntoInbox(params: {
    itemId: string;
    fileName: string;
    expectedBytes: number;
    expectedSha256: string;
    senderPeerId: string;
    senderNodeId: string;
    senderName: string;
    fetchChunk: (offset: number, length: number) => Promise<{
      chunkBase64: string;
      bytesRead: number;
      totalBytes: number;
      eof: boolean;
      sha256: string;
    }>;
    ackCompleted?: () => Promise<void>;
  }): Promise<InboxFileReceipt> {
    if (!/^[0-9a-f-]{36}$/i.test(params.itemId)) throw new Error("INVALID_TRANSFER_ID");
    if (!/^[0-9a-f]{64}$/i.test(params.expectedSha256)) throw new Error("INVALID_SHA256");
    if (!Number.isSafeInteger(params.expectedBytes) || params.expectedBytes < 0 || params.expectedBytes > MAX_PUSH_FILE_BYTES) {
      throw new Error("INVALID_FILE_SIZE");
    }

    const started = Date.now();
    const safeName = sanitizeDropFileName(params.fileName);
    const dayTag = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const batchDir = path.join(this.inboxRoot, `peer-${dayTag}-${params.itemId.slice(0, 8)}`);
    await fsp.mkdir(batchDir, { recursive: true });
    const partPath = path.join(batchDir, `${safeName}.part`);
    const finalPath = path.join(batchDir, safeName);

    let offset = 0;
    if (fs.existsSync(partPath)) {
      const pst = await fsp.stat(partPath).catch(() => null);
      if (pst && pst.size > 0 && pst.size <= params.expectedBytes) {
        offset = pst.size;
      } else {
        await fsp.unlink(partPath).catch(() => {});
      }
    }

    const fh = await fsp.open(partPath, offset > 0 ? "r+" : "w");
    try {
      while (offset < params.expectedBytes || (params.expectedBytes === 0 && offset === 0)) {
        const chunk = await params.fetchChunk(offset, DEFAULT_CHUNK_BYTES);
        if (chunk.sha256.toLowerCase() !== params.expectedSha256.toLowerCase() || chunk.totalBytes !== params.expectedBytes) {
          throw new Error("OUTBOX_METADATA_MISMATCH");
        }
        const buf = Buffer.from(chunk.chunkBase64, "base64");
        if (buf.length !== chunk.bytesRead) throw new Error("CHUNK_CORRUPTED");
        if (buf.length > 0) {
          await fh.write(buf, 0, buf.length, offset);
          offset += buf.length;
        }
        if (chunk.eof || params.expectedBytes === 0) break;
        if (buf.length === 0) throw new Error("UNEXPECTED_EMPTY_CHUNK");
      }
      await fh.sync();
    } finally {
      await fh.close();
    }

    const actualSha = await computeFileSha256(partPath);
    if (actualSha.toLowerCase() !== params.expectedSha256.toLowerCase()) {
      await fsp.unlink(partPath).catch(() => {});
      throw new Error("SHA256_MISMATCH");
    }

    await fsp.rename(partPath, finalPath);
    if (params.ackCompleted) {
      await params.ackCompleted().catch(() => {});
    }

    const receipt: InboxFileReceipt = {
      transferId: params.itemId,
      senderPeerId: params.senderPeerId,
      senderNodeId: params.senderNodeId,
      senderName: params.senderName,
      fileName: safeName,
      savedPath: finalPath,
      savedDir: batchDir,
      bytes: params.expectedBytes,
      sha256: actualSha,
      receivedAt: new Date().toISOString(),
      elapsedMs: Math.max(1, Date.now() - started),
    };
    this.inboxHistory.unshift(receipt);
    if (this.inboxHistory.length > 60) this.inboxHistory.length = 60;
    this.onReceived?.(receipt);
    return receipt;
  }
}
