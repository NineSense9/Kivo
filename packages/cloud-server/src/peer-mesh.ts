import { execFile } from "node:child_process";
import crypto from "node:crypto";
import dgram from "node:dgram";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import type {
  CompanionContext,
  MemoryDocument,
  PeerLinkSummary,
  PromptLibraryDocument,
  VoiceConfig,
} from "@kivo/protocol";

export interface PeerSessionMetaItem {
  alias?: string;
  pinned?: boolean;
}

export interface DeviceNameStamp {
  name: string;
  updatedAt: number;
}

export interface PeerLinkRecord {
  peerId: string;
  nodeId: string;
  displayName: string;
  osPlatform?: string;
  sharedSecret: string; // 64-char hex (32 bytes)
  endpoints: string[];
  activeEndpoint?: string;
  tokenHashIssuedToPeer: string;
  tokenForUsToJoinPeer: string;
  status: "allowed" | "revoked";
  pairedAt: string;
  lastSeenAt?: string;
  lastSyncAt?: string;
  remoteHasExternalAlerts?: boolean;
}

export interface EncryptedSecretBox {
  iv: string;
  tag: string;
  ciphertext: string;
}

export interface PeerManagedSkillMeta {
  name: string;
  originalName?: string;
  version?: string;
  description: string;
  preview?: string;
  sha256: string;
  bundleBytes?: number;
  files?: number;
  fileList?: string[];
  updatedAt?: string;
  adoptedAt?: string;
  sourceLabels?: string[];
  originPeerId?: string;
  originNodeId?: string;
  originDisplayName?: string;
}

export interface PeerHandoffCard {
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
  touchedFiles: string[];
  git?: {
    isGitRepo: boolean;
    remoteUrl?: string;
    branch?: string;
    commit?: string;
    dirtyFiles: string[];
    dirtyCount: number;
  };
  markdown: string;
}

export interface PeerSyncBundle {
  senderPeerId: string;
  senderNodeId?: string;
  senderDisplayName?: string;
  senderEndpoints?: string[];
  policyMode?: { mode: "strict" | "smart" | "turbo"; updatedAt: number };
  hiddenAgents?: { items: string[]; updatedAt: number };
  sessionMeta?: { items: Record<string, PeerSessionMetaItem>; updatedAt: number };
  deviceNames?: Record<string, DeviceNameStamp>;
  memory?: MemoryDocument;
  companion?: CompanionContext;
  prompts?: PromptLibraryDocument;
  managedSkills?: PeerManagedSkillMeta[];
  hasExternalAlerts?: boolean;
  handoffCards?: {
    enabled: boolean;
    updatedAt: number;
    items: PeerHandoffCard[];
  };
  encryptedVoiceConfig?: EncryptedSecretBox & { updatedAt: number };
}

export function normalizeHttpEndpoint(raw: string): string {
  let clean = String(raw ?? "").trim();
  if (!clean) return "";
  if (!/^(https?|wss?):\/\//i.test(clean)) clean = `http://${clean}`;
  clean = clean
    .replace(/^ws(s?):\/\//i, "http$1://")
    .replace(/\/ws\/node\/?$/i, "")
    .replace(/\/+$/, "");
  try {
    const u = new URL(clean);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    return `${u.protocol}//${u.host}`;
  } catch {
    return "";
  }
}

export function normalizePeerProbeEndpoint(raw: string, defaultPort = 4730): string {
  let clean = String(raw ?? "").trim();
  if (!clean) return "";
  if (!/^(https?|wss?):\/\//i.test(clean)) clean = `http://${clean}`;
  clean = clean
    .replace(/^ws(s?):\/\//i, "http$1://")
    .replace(/\/ws\/node\/?$/i, "")
    .replace(/\/+$/, "");
  try {
    const u = new URL(clean);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    const hasExplicitPort = Boolean(u.port) || /:\d+(?:\/|$)/.test(clean.replace(/^[a-z]+:\/\//i, ""));
    if (!hasExplicitPort && u.protocol === "http:" && defaultPort > 0) {
      u.port = String(defaultPort);
    }
    return `${u.protocol}//${u.host}`;
  } catch {
    return "";
  }
}

export interface TailscalePeerEntry {
  hostName: string;
  dnsLabel: string;
  ipv4: string;
  online: boolean;
  lastSeen?: string;
}

export interface TailscaleStatusSnapshot {
  selfRunning: boolean;
  selfIpv4?: string;
  peers: TailscalePeerEntry[];
}

function isTailscaleCgnatIpv4(ip: string): boolean {
  const m = ip.trim().match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const [a, b, c, d] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  return a === 100 && b >= 64 && b <= 127 && c >= 0 && c <= 255 && d >= 0 && d <= 255;
}

export function parseTailscaleStatusJson(rawJson: string): TailscaleStatusSnapshot | null {
  try {
    const doc = JSON.parse(rawJson) as {
      BackendState?: string;
      Self?: { TailscaleIPs?: string[] };
      Peer?: Record<
        string,
        {
          HostName?: string;
          DNSName?: string;
          TailscaleIPs?: string[];
          Online?: boolean;
          LastSeen?: string;
        }
      >;
    };
    if (!doc || typeof doc !== "object") return null;
    const selfRunning = doc.BackendState === "Running";
    const selfIpv4 = Array.isArray(doc.Self?.TailscaleIPs)
      ? doc.Self!.TailscaleIPs!.find((ip) => typeof ip === "string" && isTailscaleCgnatIpv4(ip))
      : undefined;
    const peers: TailscalePeerEntry[] = [];
    for (const entry of Object.values(doc.Peer ?? {})) {
      if (!entry || typeof entry !== "object") continue;
      const ipv4 = Array.isArray(entry.TailscaleIPs)
        ? entry.TailscaleIPs.find((ip) => typeof ip === "string" && isTailscaleCgnatIpv4(ip))
        : undefined;
      if (!ipv4) continue;
      const hostName = String(entry.HostName ?? "").trim();
      const dnsLabel = String(entry.DNSName ?? "")
        .trim()
        .split(".")[0]
        .trim();
      peers.push({
        hostName,
        dnsLabel,
        ipv4,
        online: Boolean(entry.Online),
        ...(typeof entry.LastSeen === "string" && entry.LastSeen ? { lastSeen: entry.LastSeen } : {}),
      });
    }
    return { selfRunning, selfIpv4, peers };
  } catch {
    return null;
  }
}

export async function queryLocalTailscaleStatus(timeoutMs = 2200): Promise<TailscaleStatusSnapshot | null> {
  const candidates =
    process.platform === "win32"
      ? [
          "C:\\Program Files\\Tailscale\\tailscale.exe",
          "C:\\Program Files (x86)\\Tailscale\\tailscale.exe",
          "tailscale",
        ]
      : ["tailscale", "/usr/bin/tailscale", "/usr/local/bin/tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"];
  for (const bin of candidates) {
    if (bin.includes(os.platform() === "win32" ? "\\" : "/") && !fs.existsSync(bin)) continue;
    const out = await new Promise<string | null>((resolve) => {
      try {
        execFile(bin, ["status", "--json"], { timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (err, stdout) => {
          if (err || !stdout) {
            resolve(null);
            return;
          }
          resolve(String(stdout));
        });
      } catch {
        resolve(null);
      }
    });
    if (out) {
      const parsed = parseTailscaleStatusJson(out);
      if (parsed) return parsed;
    }
  }
  return null;
}

export async function queryLocalArpNeighborIps(maxItems = 16, timeoutMs = 1800): Promise<string[]> {
  const selfIps = new Set<string>();
  const smallLanPrefixes: Array<{ net: number; mask: number }> = [];
  const ipToInt = (ip: string): number | null => {
    const p = ip.split(".").map(Number);
    if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return null;
    return (((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3]) >>> 0;
  };
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const info of entries ?? []) {
      if (info.family !== "IPv4" || info.internal || !info.netmask) continue;
      selfIps.add(info.address);
      const addrInt = ipToInt(info.address);
      const maskInt = ipToInt(info.netmask);
      if (addrInt === null || maskInt === null) continue;
      // Only probe ARP neighbors on /22..30 private LANs (skip /18 campus networks)
      if (maskInt >= 0xfffffc00) {
        smallLanPrefixes.push({ net: (addrInt & maskInt) >>> 0, mask: maskInt });
      }
    }
  }
  if (!smallLanPrefixes.length) return [];
  const raw = await new Promise<string | null>((resolve) => {
    try {
      execFile("arp", ["-a"], { timeout: timeoutMs, windowsHide: true, maxBuffer: 512 * 1024 }, (err, stdout) => {
        resolve(err || !stdout ? null : String(stdout));
      });
    } catch {
      resolve(null);
    }
  });
  if (!raw) return [];
  const found: string[] = [];
  const seen = new Set<string>();
  for (const m of raw.matchAll(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/g)) {
    const ip = m[1];
    if (seen.has(ip) || selfIps.has(ip)) continue;
    const val = ipToInt(ip);
    if (val === null) continue;
    const first = (val >>> 24) & 0xff;
    const last = val & 0xff;
    if (first === 127 || first >= 224 || last === 0 || last === 1 || last === 255) continue;
    if (!smallLanPrefixes.some((p) => ((val & p.mask) >>> 0) === p.net)) continue;
    seen.add(ip);
    found.push(ip);
    if (found.length >= maxItems) break;
  }
  return found;
}

export function matchTailscalePeerForRecord(
  peer: Pick<PeerLinkRecord, "displayName" | "nodeId" | "endpoints">,
  tsPeers: TailscalePeerEntry[],
): TailscalePeerEntry | undefined {
  for (const ep of peer.endpoints) {
    try {
      const host = new URL(ep).hostname;
      const byIp = tsPeers.find((p) => p.ipv4 === host);
      if (byIp) return byIp;
    } catch {
      /* ignore */
    }
  }
  const cleanTokens = [peer.displayName, peer.nodeId.replace(/-(?:win32|darwin|linux)$/i, ""), peer.nodeId]
    .map((s) => String(s ?? "").trim().toLowerCase())
    .filter((s) => s.length >= 2);
  for (const tok of cleanTokens) {
    const hit = tsPeers.find(
      (p) =>
        (p.hostName && p.hostName.toLowerCase() === tok) ||
        (p.dnsLabel && p.dnsLabel.toLowerCase() === tok),
    );
    if (hit) return hit;
  }
  return undefined;
}

export function endpointChannelKind(url?: string): "lan" | "tailscale" | "zerotier" {
  if (!url) return "lan";
  try {
    const host = new URL(url).hostname;
    const m = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
    if (m) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      if (a === 100 && b >= 64 && b <= 127) return "tailscale";
    }
  } catch {
    /* ignore */
  }
  return "lan";
}

function sha256Hex(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function deriveAesKey(sharedSecretHex: string, context: string): Buffer {
  const ikm = Buffer.from(sharedSecretHex, "hex");
  return Buffer.from(
    crypto.hkdfSync("sha256", ikm, Buffer.from("kivo-peer-mesh-v1", "utf8"), Buffer.from(context, "utf8"), 32),
  );
}

export function sealPeerVoiceConfig(sharedSecretHex: string, voiceConfig: VoiceConfig): EncryptedSecretBox {
  const key = deriveAesKey(sharedSecretHex, "voice-config-aes256gcm");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const plaintext = Buffer.from(JSON.stringify(voiceConfig), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString("base64url"),
    tag: tag.toString("base64url"),
    ciphertext: encrypted.toString("base64url"),
  };
}

export function openPeerVoiceConfig(sharedSecretHex: string, box: EncryptedSecretBox): Partial<VoiceConfig> | null {
  try {
    const key = deriveAesKey(sharedSecretHex, "voice-config-aes256gcm");
    const iv = Buffer.from(box.iv, "base64url");
    const tag = Buffer.from(box.tag, "base64url");
    const ciphertext = Buffer.from(box.ciphertext, "base64url");
    if (iv.length !== 12 || tag.length !== 16) return null;
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    const parsed = JSON.parse(decrypted);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Partial<VoiceConfig>) : null;
  } catch {
    return null;
  }
}

export function signPeerHttpHeaders(params: {
  senderPeerId: string;
  senderHttpPort?: number;
  sharedSecret: string;
  method: string;
  pathname: string;
  rawBody: string;
  ts?: number;
  nonce?: string;
}): Record<string, string> {
  const ts = params.ts ?? Date.now();
  const nonce = params.nonce ?? crypto.randomBytes(16).toString("hex");
  const bodyHash = sha256Hex(params.rawBody);
  const canonical = `${params.method.toUpperCase()}:${params.pathname}:${ts}:${nonce}:${bodyHash}`;
  const sig = crypto
    .createHmac("sha256", Buffer.from(params.sharedSecret, "hex"))
    .update(canonical, "utf8")
    .digest("hex");
  return {
    "X-Kivo-Peer-Id": params.senderPeerId,
    "X-Kivo-Peer-Ts": String(ts),
    "X-Kivo-Peer-Nonce": nonce,
    "X-Kivo-Peer-Sig": sig,
    ...(params.senderHttpPort ? { "X-Kivo-Peer-Port": String(params.senderHttpPort) } : {}),
  };
}

export function computeHelloAckProof(sharedSecretHex: string, nonce: string, peerId: string): string {
  return crypto
    .createHmac("sha256", Buffer.from(sharedSecretHex, "hex"))
    .update(`hello-ack:v1:${peerId}:${nonce}`, "utf8")
    .digest("hex");
}

export class PeerHttpAuthenticator {
  private readonly seenNonces = new Map<string, number>();

  verify(
    req: http.IncomingMessage,
    pathname: string,
    rawBody: string,
    lookupPeer: (peerId: string) => PeerLinkRecord | undefined,
  ): { ok: true; peer: PeerLinkRecord; nonce: string; senderPort?: number } | { ok: false; error: string } {
    const peerId = String(req.headers["x-kivo-peer-id"] ?? "").trim();
    const tsRaw = String(req.headers["x-kivo-peer-ts"] ?? "").trim();
    const nonce = String(req.headers["x-kivo-peer-nonce"] ?? "").trim();
    const sig = String(req.headers["x-kivo-peer-sig"] ?? "").trim();
    const portRaw = Number(req.headers["x-kivo-peer-port"] ?? 0);
    if (!peerId || !tsRaw || !nonce || !sig || nonce.length < 16 || nonce.length > 64) {
      return { ok: false, error: "MISSING_PEER_AUTH" };
    }
    const peer = lookupPeer(peerId);
    if (!peer || peer.status !== "allowed" || !/^[0-9a-f]{64}$/i.test(peer.sharedSecret)) {
      return { ok: false, error: "PEER_NOT_ALLOWED" };
    }
    const ts = Number(tsRaw);
    const now = Date.now();
    if (!Number.isFinite(ts) || Math.abs(now - ts) > 120_000) {
      return { ok: false, error: "CLOCK_SKEW" };
    }
    for (const [k, at] of this.seenNonces) {
      if (now - at > 180_000) this.seenNonces.delete(k);
    }
    const replayKey = `${peerId}:${nonce}`;
    if (this.seenNonces.has(replayKey)) {
      return { ok: false, error: "REPLAY" };
    }

    const bodyHash = sha256Hex(rawBody);
    const canonical = `${(req.method ?? "GET").toUpperCase()}:${pathname}:${ts}:${nonce}:${bodyHash}`;
    const expected = crypto
      .createHmac("sha256", Buffer.from(peer.sharedSecret, "hex"))
      .update(canonical, "utf8")
      .digest("hex");
    const a = Buffer.from(sig, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { ok: false, error: "BAD_SIGNATURE" };
    }

    if (this.seenNonces.size >= 4096) {
      const oldest = this.seenNonces.keys().next().value;
      if (oldest) this.seenNonces.delete(oldest);
    }
    this.seenNonces.set(replayKey, now);
    return {
      ok: true,
      peer,
      nonce,
      senderPort: Number.isInteger(portRaw) && portRaw > 0 && portRaw <= 65535 ? portRaw : undefined,
    };
  }
}

export async function detectOutboundLocalEndpoint(targetHttpUrl: string, localHttpPort: number): Promise<string | null> {
  try {
    const u = new URL(targetHttpUrl);
    const targetPort = Number(u.port || (u.protocol === "https:" ? 443 : 80));
    const targetHost = u.hostname;
    const sock = dgram.createSocket("udp4");
    return await new Promise<string | null>((resolve) => {
      const finish = (val: string | null) => {
        try {
          sock.close();
        } catch {
          /* ignore */
        }
        resolve(val);
      };
      const timer = setTimeout(() => finish(null), 500);
      sock.once("error", () => {
        clearTimeout(timer);
        finish(null);
      });
      sock.connect(targetPort, targetHost, () => {
        clearTimeout(timer);
        try {
          const addr = sock.address();
          if (addr && typeof addr === "object" && addr.address && addr.address !== "0.0.0.0") {
            finish(`http://${addr.address}:${localHttpPort}`);
            return;
          }
        } catch {
          /* ignore */
        }
        finish(null);
      });
    });
  } catch {
    return null;
  }
}

export function extractRemoteIpv4Endpoint(remoteAddress: string | undefined, remotePort?: number): string | null {
  if (!remoteAddress || !remotePort || remotePort <= 0 || remotePort > 65535) return null;
  const ipv4 = remoteAddress.startsWith("::ffff:") ? remoteAddress.slice(7) : remoteAddress;
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ipv4)) return null;
  return `http://${ipv4}:${remotePort}`;
}

export function toPeerLinkSummary(peer: PeerLinkRecord, nodeOnline: boolean, offlineHint?: string): PeerLinkSummary {
  const ep = peer.activeEndpoint ?? peer.endpoints[0];
  const online = nodeOnline && peer.status === "allowed";
  return {
    peerId: peer.peerId,
    nodeId: peer.nodeId,
    displayName: peer.displayName,
    osPlatform: peer.osPlatform,
    endpoints: [...peer.endpoints],
    activeEndpoint: ep,
    channelKind: endpointChannelKind(ep),
    ...(!online && peer.status === "allowed" && offlineHint ? { offlineHint } : {}),
    status: peer.status,
    online,
    pairedAt: peer.pairedAt,
    lastSeenAt: peer.lastSeenAt,
    lastSyncAt: peer.lastSyncAt,
  };
}

interface UdpBeaconPacket {
  kivo: 1;
  ts: number;
  nonce: string;
  httpPort: number;
  tags: string[];
}

export function computeBeaconTag(sharedSecretHex: string, ts: number, nonce: string, httpPort: number): string {
  return crypto
    .createHmac("sha256", Buffer.from(sharedSecretHex, "hex"))
    .update(`beacon:v1:${ts}:${nonce}:${httpPort}`, "utf8")
    .digest("hex")
    .slice(0, 32);
}

function listIpv4BroadcastAddresses(port: number): Array<{ host: string; port: number }> {
  const out = new Map<string, { host: string; port: number }>();
  out.set(`255.255.255.255:${port}`, { host: "255.255.255.255", port });
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family !== "IPv4" || info.internal || !info.netmask) continue;
      const ipParts = info.address.split(".").map(Number);
      const maskParts = info.netmask.split(".").map(Number);
      if (ipParts.length !== 4 || maskParts.length !== 4) continue;
      if (ipParts[0] === 169 && ipParts[1] === 254) continue;
      const bcast = ipParts.map((octet, idx) => (octet | (~maskParts[idx] & 0xff)) & 0xff).join(".");
      out.set(`${bcast}:${port}`, { host: bcast, port });
    }
  }
  return [...out.values()];
}

/**
 * Privacy-preserving LAN UDP discovery beacon.
 * Emits only rolling 128-bit HMAC tags (zero cleartext nodeId, hostname, or peerId on campus/dorm Wi-Fi)
 * so paired devices automatically rediscover each other after router DHCP IP reassignment.
 */
export class PeerDiscoveryBeacon {
  private socket?: dgram.Socket;
  private timer?: NodeJS.Timeout;
  private boundPort = 0;
  private readonly seenNonces = new Map<string, number>();
  private readonly extraTargets = new Set<string>();

  constructor(
    private readonly opts: {
      listenPort: number;
      intervalMs?: number;
      initialTargets?: string[];
      getHttpPort: () => number;
      getAllowedPeers: () => PeerLinkRecord[];
      onCandidateEndpoint: (peer: PeerLinkRecord, candidateHttpUrl: string) => void;
    },
  ) {
    for (const t of opts.initialTargets ?? []) {
      if (t.trim()) this.extraTargets.add(t.trim());
    }
  }

  addTarget(hostPort: string): void {
    if (hostPort.trim()) this.extraTargets.add(hostPort.trim());
  }

  getPort(): number {
    return this.boundPort;
  }

  async start(): Promise<number> {
    if (this.socket) return this.boundPort;
    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    sock.on("error", () => {
      /* never crash control plane on UDP firewall/socket errors */
    });
    sock.on("message", (msg, rinfo) => {
      this.handleDatagram(msg, rinfo.address);
    });

    const ok = await new Promise<boolean>((resolve) => {
      const onErr = () => resolve(false);
      sock.once("error", onErr);
      try {
        sock.bind(this.opts.listenPort, "0.0.0.0", () => {
          sock.off("error", onErr);
          try {
            sock.setBroadcast(true);
          } catch {
            /* ignore if broadcast not supported on loopback-only OS */
          }
          resolve(true);
        });
      } catch {
        resolve(false);
      }
    });

    if (!ok) {
      try {
        sock.close();
      } catch {
        /* ignore */
      }
      return 0;
    }

    const addr = sock.address();
    this.boundPort = typeof addr === "object" ? addr.port : this.opts.listenPort;
    this.socket = sock;
    const interval = this.opts.intervalMs ?? 5000;
    this.timer = setInterval(() => this.broadcastOnce(), interval);
    this.timer.unref();
    setTimeout(() => this.broadcastOnce(), 120).unref();
    return this.boundPort;
  }

  broadcastOnce(): void {
    if (!this.socket) return;
    const peers = this.opts.getAllowedPeers().slice(0, 8);
    if (peers.length === 0) return;
    const httpPort = this.opts.getHttpPort();
    if (!httpPort || httpPort <= 0) return;

    const ts = Date.now();
    const nonce = crypto.randomBytes(8).toString("hex");
    this.rememberNonce(nonce, ts);
    const pkt: UdpBeaconPacket = {
      kivo: 1,
      ts,
      nonce,
      httpPort,
      tags: peers.map((p) => computeBeaconTag(p.sharedSecret, ts, nonce, httpPort)),
    };
    const buf = Buffer.from(JSON.stringify(pkt), "utf8");

    const targets: Array<{ host: string; port: number }> = [];
    if (this.opts.listenPort > 0) {
      targets.push(...listIpv4BroadcastAddresses(this.opts.listenPort));
    }
    for (const raw of this.extraTargets) {
      const idx = raw.lastIndexOf(":");
      if (idx <= 0) continue;
      const host = raw.slice(0, idx);
      const port = Number(raw.slice(idx + 1));
      if (host && Number.isInteger(port) && port > 0 && port <= 65535) {
        targets.push({ host, port });
      }
    }

    for (const t of targets) {
      try {
        this.socket.send(buf, t.port, t.host);
      } catch {
        /* ignore unreachable subnet broadcast */
      }
    }
  }

  private rememberNonce(nonce: string, now: number): void {
    for (const [k, at] of this.seenNonces) {
      if (now - at > 90_000) this.seenNonces.delete(k);
    }
    if (this.seenNonces.size >= 2048) {
      const oldest = this.seenNonces.keys().next().value;
      if (oldest) this.seenNonces.delete(oldest);
    }
    this.seenNonces.set(nonce, now);
  }

  private handleDatagram(buf: Buffer, senderAddress: string): void {
    if (buf.length > 2048) return;
    let pkt: UdpBeaconPacket;
    try {
      pkt = JSON.parse(buf.toString("utf8")) as UdpBeaconPacket;
    } catch {
      return;
    }
    if (
      !pkt ||
      pkt.kivo !== 1 ||
      typeof pkt.ts !== "number" ||
      typeof pkt.nonce !== "string" ||
      pkt.nonce.length < 8 ||
      pkt.nonce.length > 32 ||
      !Number.isInteger(pkt.httpPort) ||
      pkt.httpPort <= 0 ||
      pkt.httpPort > 65535 ||
      !Array.isArray(pkt.tags) ||
      pkt.tags.length === 0 ||
      pkt.tags.length > 16
    ) {
      return;
    }
    const now = Date.now();
    if (Math.abs(now - pkt.ts) > 60_000) return;
    if (this.seenNonces.has(pkt.nonce)) return;
    this.rememberNonce(pkt.nonce, now);

    const ipv4 = senderAddress.startsWith("::ffff:") ? senderAddress.slice(7) : senderAddress;
    if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ipv4)) return;

    const peers = this.opts.getAllowedPeers();
    for (const peer of peers) {
      const expected = computeBeaconTag(peer.sharedSecret, pkt.ts, pkt.nonce, pkt.httpPort);
      const matched = pkt.tags.some((tag) => {
        if (typeof tag !== "string" || tag.length !== expected.length) return false;
        return crypto.timingSafeEqual(Buffer.from(tag, "utf8"), Buffer.from(expected, "utf8"));
      });
      if (matched) {
        this.opts.onCandidateEndpoint(peer, `http://${ipv4}:${pkt.httpPort}`);
        break;
      }
    }
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    const sock = this.socket;
    this.socket = undefined;
    this.boundPort = 0;
    if (sock) {
      await new Promise<void>((resolve) => {
        try {
          sock.close(() => resolve());
        } catch {
          resolve();
        }
      });
    }
  }
}
