import { usageReader } from "./history.js";
import { storeLookup } from "./storeLookup.js";
import { codexEvent } from "./events.js";
import { codexProcessEnv, leanArgs } from "./env.js";
import { validateSandbox } from "@kivo/protocol";
import { dispatchCwd, ManagedRuns } from "@kivo/protocol";
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  planProgress,
  type AgentAdapter,
  type AgentDiscoveryResult,
  type AgentModelOption,
  type AgentSessionSnapshot,
  type AgentQuota,
  type DispatchTaskRequest,
  type SessionDetail,
} from "@kivo/protocol";
import { parseCodexRollout, cleanCodexPromptTitle, type ParsedRollout } from "./rollout.js";
import { readZstdTail } from "./zstd.js";

export { parseCodexRollout, cleanCodexPromptTitle } from "./rollout.js";

export interface CodexAdapterOptions {
  codexHome?: string;
  codexBin?: string;
  maxSessions?: number;
}

interface CodexIndexRecord {
  id?: string;
  thread_name?: string;
  updated_at?: string;
}


interface RolloutCacheEntry {
  mtimeMs: number;
  size: number;
  maxBytes: number;
  checkedAt: number;
  parsed: ParsedRollout;
}

interface CodexRateWindow {
  used_percent?: number;
  window_minutes?: number;
  resets_at?: number;
  resets_in_seconds?: number;
}

interface CodexRateLimits {
  primary?: CodexRateWindow | null;
  secondary?: CodexRateWindow | null;
  credits?: { has_credits?: boolean; unlimited?: boolean; balance?: string | number } | null;
  plan_type?: string;
}

export class CodexAdapter implements AgentAdapter {
  readonly type = "codex" as const;
  readonly displayName = "Codex";
  private readonly codexHome: string;
  private readonly maxSessions: number;
  private readonly managedRuns = new ManagedRuns(this.type);
  hasActiveWork() { return this.managedRuns.active; }
  private readonly opts: CodexAdapterOptions;
  private rolloutIndex = new Map<string, string>();
  private sizes = new Map<string,number>();
  private async changedRollouts() {
    const sizes = new Map<string,number>(), changed = new Set<string>();
    const files = [...this.rolloutIndex].filter(([,file]) => file.startsWith(path.join(this.codexHome,"sessions")+path.sep));
    // Bound concurrent stat calls. Never open every transcript to find one active writer.
    for (let i=0;i<files.length;i+=32) await Promise.all(files.slice(i,i+32).map(async ([id,file])=>{
      try {
        const {size} = await fsp.stat(file);
        sizes.set(id,size);
        const prev=this.sizes.get(id), state=this.lastKnown.get(id)?.state;
        if ((prev!==undefined && prev!==size) || state==="thinking" || state==="running") changed.add(id);
      } catch { /* rotated */ }
    }));
    this.sizes=sizes;
    return changed;
  }

  private async threads() {
    const file=path.join(this.codexHome,"state_5.sqlite");
    if(!fs.existsSync(file))return [];
    try {
      const {DatabaseSync}=await import("node:sqlite");
      const db=new DatabaseSync(file,{readOnly:true});
      try {
        return db.prepare("SELECT id,title,updated_at FROM threads ORDER BY updated_at DESC LIMIT 512").all()
          .flatMap(row=>{
            const id=String(row.id).toLowerCase(), n=Number(row.updated_at), ts=n<1e12?n*1000:n;
            const file=this.rolloutIndex.get(id);
            if(!file?.startsWith(path.join(this.codexHome,"sessions")+path.sep)|| !Number.isFinite(ts)||ts<=0||ts>8e15)return [];
            return [{id,title:cleanCodexPromptTitle(String(row.title||"")).slice(0,112),updatedAt:new Date(ts).toISOString()}];
          });
      } finally { db.close(); }
    } catch { return []; } // absent SQLite, busy database or unknown schema
  }

  private rolloutIndexBuiltAt = 0;
  private readonly rolloutCache = new Map<string, RolloutCacheEntry>();
  private readonly lastKnown = new Map<string, AgentSessionSnapshot>();
  private cachedCli: string | undefined;
  private readonly store = storeLookup((timeout) => this.findWindowsStoreCodexCli(timeout));

  constructor(options: CodexAdapterOptions = {}) {
    this.opts = options;
    this.codexHome = options.codexHome ?? process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex");
    this.maxSessions = options.maxSessions ?? 15;
  }

  private async findWindowsStoreCodexCli(timeout: number): Promise<string | undefined> {
    if (process.platform !== "win32") return undefined;
    return new Promise((resolve, reject) => {
      execFile(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "$p = Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction SilentlyContinue | Select-Object -First 1; if ($p) { Write-Output $p.InstallLocation }",
        ],
        { windowsHide: true, timeout },
        (err, stdout) => {
          if (err) return reject(err);
          const loc = (stdout ?? "").trim().split(/\r?\n/)[0]?.trim();
          if (!loc) return resolve(undefined);
          for (const rel of [
            path.join("app", "resources", "codex.exe"),
            path.join("resources", "codex.exe"),
            "codex.exe",
          ]) {
            const full = path.join(loc, rel);
            if (fs.existsSync(full)) return resolve(full);
          }
          resolve(undefined);
        }
      );
    });
  }

  private async findCodexCli(forDispatch = false): Promise<string | undefined> {
    if (this.opts.codexBin && fs.existsSync(this.opts.codexBin)) return this.opts.codexBin;
    if (process.env.KIVO_CODEX_BIN && fs.existsSync(process.env.KIVO_CODEX_BIN)) {
      return process.env.KIVO_CODEX_BIN;
    }
    if (this.cachedCli && fs.existsSync(this.cachedCli)) return this.cachedCli;

    const pathDirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
    const names = process.platform === "win32" ? ["codex.exe", "codex.cmd"] : ["codex"];
    for (const dir of pathDirs) {
      for (const name of names) {
        const candidate = path.join(dir, name);
        if (fs.existsSync(candidate)) {
          this.cachedCli = candidate;
          return candidate;
        }
      }
    }

    const extraCandidates =
      process.platform === "win32"
        ? [
            path.join(process.env.APPDATA ?? "", "npm", "codex.cmd"),
            path.join(os.homedir(), ".cargo", "bin", "codex.exe"),
            path.join(os.homedir(), ".local", "bin", "codex.exe"),
          ]
        : [
            "/Applications/Codex.app/Contents/Resources/codex",
            "/opt/homebrew/bin/codex",
            "/usr/local/bin/codex",
            path.join(os.homedir(), ".local", "bin", "codex"),
          ];
    for (const c of extraCandidates) {
      if (c && fs.existsSync(c)) {
        this.cachedCli = c;
        return c;
      }
    }

    if (process.platform !== "win32") return undefined;
    return forDispatch ? this.store.resolve(fs.existsSync) : this.store.read(fs.existsSync);
  }

  private readAvailableModels(sessions: AgentSessionSnapshot[]): AgentModelOption[] {
    const out: AgentModelOption[] = [];
    const push = (id?: string, suffix?: string) => {
      const v = id?.trim();
      if (!v || out.some((m) => m.id === v)) return;
      out.push({ id: v, label: suffix ? `${v} (${suffix})` : v });
    };
    try {
      const cfgPath = path.join(this.codexHome, "config.toml");
      if (fs.existsSync(cfgPath)) {
        const raw = fs.readFileSync(cfgPath, "utf8");
        const m = raw.match(/^\s*model\s*=\s*"([^"]+)"/m);
        if (m?.[1]) push(m[1], "当前默认");
      }
    } catch {
      /* ignore config.toml parse error */
    }
    for (const s of sessions) {
      if (s.model) push(s.model);
    }
    for (const preset of ["gpt-6.3-astra", "gpt-5.4", "o3", "codex-mini-latest"]) {
      push(preset);
    }
    return out;
  }

  async discover(): Promise<AgentDiscoveryResult> {
    const hasHome = fs.existsSync(this.codexHome);
    const cli = await this.findCodexCli();
    const installed = hasHome || Boolean(cli);
    const storeState = this.store.state();
    const codexCliStatus = cli ? "ready" : storeState === "idle" || storeState === "ready" ? "missing" : storeState;
    const sessions = installed ? await this.listSessions("local-probe") : [];
    const running = sessions.some((s) => s.state === "running" || s.state === "thinking");
    const availableModels = installed ? this.readAvailableModels(sessions) : [];

    return {
      type: this.type,
      displayName: this.displayName,
      installed,
      running,
      installPath: cli,
      codexCliStatus,
      dataDir: hasHome ? this.codexHome : undefined,
      availableModels: availableModels.length > 0 ? availableModels : undefined,
      capabilities: {
        l1Watch: installed,
        l2Dispatch: Boolean(cli),
        workspaceDispatch: Boolean(cli),
        artifactCheck: Boolean(cli),
        codexSandbox: Boolean(cli), leanCodex: Boolean(cli),
        l2Approve: false,
        l2Abort: true,
        l2FocusWindow: false,
      },
      notes: cli
        ? `已检测到 Codex CLI：${cli}`
        : codexCliStatus === "pending"
          ? "正在查找 Windows 商店中的 Codex CLI，检测后自动刷新"
          : codexCliStatus === "failed"
            ? "Codex CLI 查询失败，稍后自动重试"
            : "未找到 Codex CLI，请检查目标设备上的 Codex 安装或 KIVO_CODEX_BIN 配置",
    };
  }

  private async scanTodayRollouts(): Promise<string[]> {
    const todayIds: string[] = [];
    const d = new Date();
    const dates = [d, new Date(d.getTime() - 24 * 3600_000)];
    for (const dt of dates) {
      const dir = path.join(
        this.codexHome,
        "sessions",
        String(dt.getFullYear()),
        String(dt.getMonth() + 1).padStart(2, "0"),
        String(dt.getDate()).padStart(2, "0")
      );
      let entries: fs.Dirent[];
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        if (!e.isFile() || !e.name.startsWith("rollout-") || !/\.jsonl(\.zst)?$/.test(e.name)) continue;
        const m = e.name.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
        if (m) {
          const id = m[1].toLowerCase();
          this.rolloutIndex.set(id, path.join(dir, e.name));
          todayIds.push(id);
        }
      }
    }
    return todayIds;
  }

  openUsageReader() {
    return usageReader(async()=>{await this.buildRolloutIndex();return this.rolloutIndex;});
  }

  private async buildRolloutIndex(force = false): Promise<void> {
    if (!force && Date.now() - this.rolloutIndexBuiltAt < 15_000) return;
    const index = new Map<string, string>();
    const walk = async (dir: string, depth: number) => {
      if (depth > 5) return;
      let entries: fs.Dirent[];
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) await walk(p, depth + 1);
        else if (e.isFile() && e.name.startsWith("rollout-") && /\.jsonl(\.zst)?$/.test(e.name)) {
          const m = e.name.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
          if (m && !index.has(m[1].toLowerCase())) index.set(m[1].toLowerCase(), p);
        }
      }
    };
    await walk(path.join(this.codexHome, "sessions"), 0);
    await walk(path.join(this.codexHome, "archived_sessions"), 0);
    this.rolloutIndex = index;
    this.rolloutIndexBuiltAt = Date.now();
  }

  private async loadRollout(sessionId: string, maxBytes: number): Promise<ParsedRollout | null> {
    await this.buildRolloutIndex();
    let file = this.rolloutIndex.get(sessionId.toLowerCase());
    if (!file) {
      await this.buildRolloutIndex(true);
      file = this.rolloutIndex.get(sessionId.toLowerCase());
    }
    if (!file) return null;

    let st: fs.Stats;
    try {
      st = await fsp.stat(file);
    } catch {
      return null;
    }
    const cached = this.rolloutCache.get(file);
    // Note: on Windows NTFS, an open append-only .jsonl handle grows st.size while st.mtimeMs stays frozen.
    // Re-parse whenever size or mtime changes, or every 5s while a turn is active (to refresh staleness / open buffers).
    const sameFile = cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size && cached.maxBytes >= maxBytes;
    if (sameFile && (!cached.parsed.activeTurn || Date.now() - cached.checkedAt < 5_000)) {
      return cached.parsed;
    }
    try {
      let readCap = maxBytes;
      let parsed: ParsedRollout | null = null;
      // Adaptive tail expansion: a single base64 screenshot tool output in Codex can exceed 2 MB.
      for (const cap of [maxBytes, Math.max(maxBytes, 6 * 1024 * 1024)]) {
        readCap = cap;
        const text = file.endsWith(".zst") ? await readZstdTail(file, cap) : await this.readPlainTail(file, cap);
        if (!text) break;
        parsed = parseCodexRollout(text,{previous:cached?.parsed.usage});
        // On first read, use the existing bounded expansion to look for a missing preceding context.
        const needContext=!cached && parsed.usage.some(e=>!e.model);
        if ((!needContext && parsed.steps.length >= 4) || st.size <= cap || file.endsWith(".zst")) break;
      }
      if (!parsed) return null;
      this.rolloutCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, maxBytes: readCap, checkedAt: Date.now(), parsed });
      return parsed;
    } catch {
      return null;
    }
  }

  private async readPlainTail(file: string, maxBytes: number): Promise<string> {
    const fh = await fsp.open(file, "r");
    try {
      const st = await fh.stat();
      const start = Math.max(0, st.size - maxBytes);
      const buf = Buffer.alloc(st.size - start);
      await fh.read(buf, 0, buf.length, start);
      return buf.toString("utf8");
    } finally {
      await fh.close();
    }
  }

  async listSessions(nodeId: string): Promise<AgentSessionSnapshot[]> {
    const results = this.managedRuns.snapshots(nodeId);

    const indexPath = path.join(this.codexHome, "session_index.jsonl");
    if (fs.existsSync(indexPath)) {
      try {
        const content = await fsp.readFile(indexPath, "utf8");
        const lines = content.split(/\r?\n/).filter((l) => l.trim().length > 0);
        const dedup = new Map<string, CodexIndexRecord>();
        for (const line of lines.slice(-300)) {
          try {
            const parsed = JSON.parse(line) as CodexIndexRecord;
            if (parsed.id) dedup.set(parsed.id, parsed);
          } catch {
            // ignore partial line
          }
        }

        const sorted = [...dedup.values()].sort(
          (a, b) => (b.updated_at ? Date.parse(b.updated_at) : 0) - (a.updated_at ? Date.parse(a.updated_at) : 0)
        );

        for (const rec of sorted.slice(0, this.maxSessions)) {
          const id = rec.id ?? "unknown";
          if (this.managedRuns.has(id)) continue;
          const cleanedIdxTitle = cleanCodexPromptTitle(rec.thread_name);
          results.push({
            sessionId: id,
            nodeId,
            adapterType: this.type,
            title: cleanedIdxTitle || `Codex ${id.slice(0, 8)}`,
            state: "idle",
            updatedAt: rec.updated_at ?? new Date().toISOString(),
            metadata: { source: "session_index.jsonl" },
          });
        }
      } catch {
        // ignore
      }
    }

    // Also pick up any rollout files from today/yesterday not yet indexed in session_index.jsonl.
    await this.buildRolloutIndex();
    const todayIds = await this.scanTodayRollouts();
    const changed=await this.changedRollouts(), threads=await this.threads();
    const seen = new Set(results.map((r) => r.sessionId.toLowerCase()));
    for (const id of new Set([...changed,...threads.slice(0,this.maxSessions).map(x=>x.id),...todayIds])) {
      if (seen.has(id) || this.managedRuns.has(id)) continue;
      seen.add(id);
      results.unshift({
        sessionId: id,
        nodeId,
        adapterType: this.type,
        title: `Codex ${id.slice(0, 8)}`,
        state: "idle",
        updatedAt: new Date(0).toISOString(),
        metadata: { source: "rollout-scan" },
      });
    }

    // Always inspect the most recent rollouts + today's rollouts for true live state and timestamps.
    // session_index.jsonl only records thread creation time, and Windows NTFS freezes mtime while a handle is open.
    const database=new Map(threads.map(x=>[x.id,x]));
    for(const row of results){
      const rec=database.get(row.sessionId.toLowerCase());
      if(rec && !row.metadata?.managedByKivo){row.title=rec.title||row.title;row.updatedAt=rec.updatedAt}
    }
    results.sort((a,b)=>Date.parse(b.updatedAt)-Date.parse(a.updatedAt));
    const todaySet = new Set(todayIds);
    const toInspect = results
      .filter((s) => !s.metadata?.managedByKivo)
      .filter((s, idx) => idx < this.maxSessions || todaySet.has(s.sessionId.toLowerCase()) || changed.has(s.sessionId.toLowerCase()));

    await Promise.all(
      toInspect.map(async (s) => {
        const prevKnown = this.lastKnown.get(s.sessionId);
        const parsed = await this.loadRollout(s.sessionId, 1024 * 1024);
        if (!parsed) return;
        if (/^Codex [\da-f]{8}$/i.test(s.title) || /^#\s*(?:Files mentioned by the user|Context from my IDE setup)/i.test(s.title)) {
          const first=parsed.steps.find(step=>step.kind==="user"&&step.detail)?.detail;
          const prevClean = prevKnown?.title ? cleanCodexPromptTitle(prevKnown.title) : "";
          s.title=(prevClean && !/^Codex [\da-f]{8}$/i.test(prevClean)) ? prevClean :
            cleanCodexPromptTitle(first).slice(0,80)||s.title;
        }
        s.usage = parsed.usage;
        s.state = parsed.inferredState;
        s.currentStep = parsed.currentStep;
        s.currentTool = parsed.currentTool;
        s.model = parsed.metrics.model ?? prevKnown?.model;
        s.progress = planProgress(parsed.plan);
        s.outputTokens = parsed.metrics.outputTokens || prevKnown?.outputTokens;
        const activeSub = parsed.subagents.filter((sub) => sub.state === "running" || sub.state === "thinking").length;
        if (activeSub > 0) s.activeSubagents = activeSub;
        s.workspacePath = s.workspacePath ?? parsed.workspacePath ?? prevKnown?.workspacePath;
        if (parsed.lastActivityMs) {
          const prev = Date.parse(s.updatedAt) || 0;
          s.updatedAt = new Date(Math.max(prev, parsed.lastActivityMs)).toISOString();
        }
        if (s.state === "running" || s.state === "thinking") {
          s.tokPerSec = parsed.metrics.lastTokPerSec ?? prevKnown?.tokPerSec;
        }
      })
    );

    const active=(s:AgentSessionSnapshot)=>Number(s.state==="running"||s.state==="thinking");
    results.sort((a, b) => active(b)-active(a)||Date.parse(b.updatedAt)-Date.parse(a.updatedAt));
    let observed=0;
    const final = results.filter(s=>s.metadata?.managedByKivo || observed++ < this.maxSessions);
    for (const s of final) this.lastKnown.set(s.sessionId, s);
    return final;
  }

  async getSessionDetail(nodeId: string, sessionId: string): Promise<SessionDetail | null> {
    const known = this.lastKnown.get(sessionId);
    const managed = this.managedRuns.detail(nodeId, sessionId);
    if (managed) return managed;

    const parsed = await this.loadRollout(sessionId, 4 * 1024 * 1024);
    if (!parsed) return null;
    const prevTs = known?.updatedAt ? Date.parse(known.updatedAt) : 0;
    const bestTs = Math.max(prevTs || 0, parsed.lastActivityMs ?? 0) || Date.now();
    return {
      sessionId,
      nodeId,
      adapterType: this.type,
      title: known?.title ?? `Codex ${sessionId.slice(0, 8)}`,
      state: parsed.inferredState,
      workspacePath: known?.workspacePath ?? parsed.workspacePath,
      currentStep: parsed.currentStep,
      currentTool: parsed.currentTool,
      plan: parsed.plan,
      steps: parsed.steps,
      subagents: parsed.subagents,
      metrics: parsed.metrics,
      updatedAt: new Date(bestTs).toISOString(),
      source: "rollout",
    };
  }

  async getQuota(): Promise<AgentQuota | null> {
    await this.buildRolloutIndex();
    const files = [...this.rolloutIndex.values()]
      .map((f) => {
        try {
          return { f, m: fs.statSync(f).mtimeMs };
        } catch {
          return { f, m: 0 };
        }
      })
      .sort((a, b) => b.m - a.m)
      .slice(0, 12);

    for (const { f } of files) {
      let text = "";
      try {
        text = f.endsWith(".zst") ? await readZstdTail(f, 3 * 1024 * 1024) : await this.readPlainTail(f, 3 * 1024 * 1024);
      } catch {
        continue;
      }
      const lines = text.split(/\r?\n/);
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i].includes('"rate_limits":{')) continue;
        try {
          const o = JSON.parse(lines[i]) as { timestamp?: string; payload?: { rate_limits?: CodexRateLimits } };
          const rl = o.payload?.rate_limits;
          if (!rl) continue;
          const items: AgentQuota["items"] = [];
          const win = (label: string, w?: CodexRateWindow | null) => {
            if (!w || typeof w.used_percent !== "number") return;
            const minutes = w.window_minutes ?? 0;
            const name = minutes >= 7 * 24 * 60 - 1 ? "每周额度" : minutes >= 24 * 60 ? `${Math.round(minutes / 1440)} 天额度` : minutes > 0 ? `${Math.round(minutes / 60)} 小时额度` : label;
            const resetAt =
              typeof w.resets_at === "number"
                ? new Date(w.resets_at * 1000).toISOString()
                : typeof w.resets_in_seconds === "number" && o.timestamp
                  ? new Date(Date.parse(o.timestamp) + w.resets_in_seconds * 1000).toISOString()
                  : undefined;
            items.push({ label: name, remainingFraction: Math.max(0, 1 - w.used_percent / 100), resetAt, note: `已用 ${w.used_percent}%` });
          };
          win("主额度", rl.primary);
          win("次额度", rl.secondary);
          if (rl.credits && (rl.credits.has_credits || rl.credits.unlimited)) {
            items.push({ label: "Credits", remaining: Number(rl.credits.balance ?? 0), unit: "credits", note: rl.credits.unlimited ? "不限量" : undefined });
          }
          return {
            adapterType: this.type,
            plan: rl.plan_type ? rl.plan_type.toUpperCase() : undefined,
            items,
            updatedAt: o.timestamp ?? new Date().toISOString(),
            source: "rollout rate_limits",
            note: "来自最近一次 Codex 会话上报的速率限制",
          };
        } catch {
          continue;
        }
      }
    }
    return { adapterType: this.type, items: [], updatedAt: new Date().toISOString(), source: "rollout rate_limits", note: "最近的 Codex 会话里没有额度记录，用一次 Codex 后会自动出现" };
  }

  async dispatchTask(req: DispatchTaskRequest, onSettled?: (session:AgentSessionSnapshot)=>void,
    onProgress?: (session:AgentSessionSnapshot)=>void): Promise<{ sessionId: string; message?: string }> {
    const cli = await this.findCodexCli(true);
    if (!cli) {
      throw new Error("未检测到 Codex CLI（可安装 Codex 桌面端或设置环境变量 KIVO_CODEX_BIN）。");
    }

    validateSandbox(req, true);
    const requestedId = req.sessionId?.trim();
    const resumeTarget = requestedId
      ? (this.managedRuns.get(requestedId)?.threadId ??
          (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestedId) ? requestedId : undefined))
      : undefined;

    if (requestedId && !resumeTarget) throw Error("没有找到可续接的 Codex 线程，请改用新会话。");
    const sessionId = resumeTarget ?? `kivo-codex-${crypto.randomUUID().slice(0, 8)}`;
    const cwd = dispatchCwd(req.workspacePath);

    // Scope to this managed process. All exit, stream and artifact checks still run.
    const leanFlags=req.lean?await leanArgs(flags=>new Promise<string>((resolve,reject)=>{
      execFile(cli,["mcp","list","--json",...flags],{cwd,env:codexProcessEnv(),windowsHide:true,
        timeout:12000,maxBuffer:1024*1024,encoding:"utf8"},(err,out)=>err?reject(Error("MCP")):resolve(out));
    })):[];
    const modelArgs = ["-c", "analytics.enabled=false", ...leanFlags, ...(req.model?.trim() ? ["-m", req.model.trim()] : [])];
    const args = resumeTarget
      ? ["exec", "resume", ...modelArgs, "--skip-git-repo-check", "--json", resumeTarget, "-"]
      : ["exec", ...modelArgs, ...(req.codexSandbox ? ["--sandbox",req.codexSandbox] : []), "--cd", cwd, "--skip-git-repo-check", "--json", "-"];

    await this.managedRuns.launch(req,sessionId,cli,args,cwd,{onSettled, onProgress,
      threadId: resumeTarget, stdin:true, initial:resumeTarget ? "正在原 Codex 会话中继续执行追问" : "由 Kivo 启动的 Codex 任务",
      structured:true, onLine:codexEvent, env:codexProcessEnv(),
    });

    return {
      sessionId,
      message: resumeTarget ? "已向原 Codex 会话发送追问" : `已在 ${cwd} 启动 Codex 任务`,
    };
  }

  async abortSession(sessionId: string, runId?: string): Promise<void> {
    await this.managedRuns.stop(sessionId, runId);
  }
}
