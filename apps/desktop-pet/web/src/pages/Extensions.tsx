import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDownToLine,
  Check,
  ChevronDown,
  Cloud,
  FileDiff,
  FolderSearch,
  HardDrive,
  Layers,
  Plug,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";
import { Dialog, Head } from "../components/Desk";
import { KivoLocalMcpCard } from "../components/KivoLocalMcpCard";
import { AgentIcon } from "../components/ui";
import { agentMeta } from "../lib/agents";
import { desktop } from "../lib/desktop";
import { relTime } from "../lib/format";
import { useKivo, type PeerSharedSkillItem } from "../lib/store";
import type { StudioProps } from "../lib/studio";

function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

interface SkillSourceItem {
  path: string;
  skillDir: string;
  source: string;
  sourceLabel?: string;
  bundleBytes: number;
  files?: number;
  updatedAt?: string;
  preview?: string;
}

interface SkillRow {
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
  managedPath?: string;
  sourceLabels?: string[];
  sources: SkillSourceItem[];
  conflict: boolean;
  recommended?: boolean;
  recommendAmbiguous?: boolean;
  recommendReason?: string;
}

interface InstalledSkill {
  agent: string;
  agentLabel?: string;
  dirName?: string;
  skill: string;
  slug?: string;
  sha256: string;
  to: string;
}

interface SyncChange {
  id: string;
  skill: string;
  slug: string;
  sha256: string;
  agent: string;
  agentLabel?: string;
  from: string;
  to: string;
  action: "add" | "update" | "remove";
  hasExisting?: boolean;
}

interface SyncPlan {
  id: string;
  createdAt: string;
  expiresAt: string;
  changes: SyncChange[];
  summary?: { add: number; update: number; remove: number };
}

interface SkillDiffResult {
  leftPath: string;
  rightPath: string;
  leftLabel?: string;
  rightLabel?: string;
  leftTotalLines: number;
  rightTotalLines: number;
  diffCount: number;
  truncated?: boolean;
  rows: Array<{ line: number; left: string; right: string; same: boolean }>;
}

interface McpServerRow {
  name: string;
  transport: string;
  commandOrUrl: string;
  envPreview?: Record<string, string>;
  primaryAgent: string;
  fingerprint: string;
  installedIn: string[];
  conflict: boolean;
}

interface McpScanState {
  agents: Array<{ agent: string; label: string; display: string; exists: boolean; count: number }>;
  servers: McpServerRow[];
  hasLastBackup: boolean;
}

const MATRIX_AGENTS: string[] = ["codex", "antigravity", "claude-code", "dsh", "cursor", "workbuddy"];
const MCP_AGENTS: string[] = ["codex", "claude-code", "antigravity", "dsh", "cursor", "workbuddy"];

const DEMO_DISCOVERED: SkillRow[] = [
  {
    name: "thesis-writing-spec",
    version: "1.2.0",
    description: "中文学术论文与毕业设计排版规范、图表编号及参考文献校对规则。",
    preview: "统一标题层级、三线表与参考文献 GB/T 7714 格式，交付前自动检查图表交叉引用。",
    sha256: "7f41e9a2c8104b6f832d5e19a4c2f903e5a1d82c61b0947e3f18c620a5d3b410",
    bundleBytes: 18420,
    files: 4,
    fileList: ["SKILL.md", "references/gb7714.md", "scripts/check_refs.py", "assets/template.docx"],
    updatedAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
    sourceLabels: ["Codex", "Antigravity"],
    sources: [
      {
        path: "C:\\Users\\Demo\\.codex\\skills\\thesis-writing-spec\\SKILL.md",
        skillDir: "C:\\Users\\Demo\\.codex\\skills\\thesis-writing-spec",
        source: "C:\\Users\\Demo\\.codex\\skills",
        sourceLabel: "Codex",
        bundleBytes: 18420,
        files: 4,
        updatedAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
      },
      {
        path: "C:\\Users\\Demo\\.gemini\\config\\skills\\thesis-writing-spec\\SKILL.md",
        skillDir: "C:\\Users\\Demo\\.gemini\\config\\skills\\thesis-writing-spec",
        source: "C:\\Users\\Demo\\.gemini\\config\\skills",
        sourceLabel: "Antigravity",
        bundleBytes: 18420,
        files: 4,
        updatedAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
      },
    ],
    conflict: false,
  },
  {
    name: "code-review-strict",
    version: "2.1.0",
    description: "全量 diff 红线审计，聚焦安全边界、空值回退与性能回退验证。",
    preview: "按 P0/P1/P2 分级给出可复现行号与最小修补方案，附单测补齐建议。",
    sha256: "9b12c4d7e0513f8821c0a376f49e1120c8b75d34e2a6f918d7c54e32a10f8912",
    bundleBytes: 11240,
    files: 2,
    fileList: ["SKILL.md", "references/security-checklist.md"],
    updatedAt: new Date(Date.now() - 35 * 60_000).toISOString(),
    sourceLabels: ["Codex"],
    sources: [
      {
        path: "C:\\Users\\Demo\\.codex\\skills\\code-review-strict\\SKILL.md",
        skillDir: "C:\\Users\\Demo\\.codex\\skills\\code-review-strict",
        source: "C:\\Users\\Demo\\.codex\\skills",
        sourceLabel: "Codex",
        bundleBytes: 11240,
        files: 2,
        updatedAt: new Date(Date.now() - 35 * 60_000).toISOString(),
      },
    ],
    conflict: true,
    recommended: true,
    recommendReason: "版本号较新 (v2.1.0)",
  },
  {
    name: "code-review-strict",
    version: "1.0.0",
    description: "轻量快速 CR 规则（偏前端 UI 布局与可访问性检查，与 Codex 版本不同）。",
    preview: "检查水平溢出、深浅主题对比度、键盘焦点与无障碍属性，跳过后端深度分析。",
    sha256: "3d80f1a6b7249c5102e4b98d73a1f62049e5c1b8a0d2f7634e91c580b2a34711",
    bundleBytes: 7680,
    files: 1,
    fileList: ["SKILL.md"],
    updatedAt: new Date(Date.now() - 18 * 3600_000).toISOString(),
    sourceLabels: ["Claude Code"],
    sources: [
      {
        path: "C:\\Users\\Demo\\.claude\\skills\\code-review-strict\\SKILL.md",
        skillDir: "C:\\Users\\Demo\\.claude\\skills\\code-review-strict",
        source: "C:\\Users\\Demo\\.claude\\skills",
        sourceLabel: "Claude Code",
        bundleBytes: 7680,
        files: 1,
        updatedAt: new Date(Date.now() - 18 * 3600_000).toISOString(),
      },
    ],
    conflict: true,
    recommended: false,
  },
];

const DEMO_MANAGED: SkillRow[] = [
  {
    ...DEMO_DISCOVERED[0],
    managedPath: "C:\\Users\\Demo\\.kivo\\skills-hub\\managed\\thesis-writing-spec-7f41e9a2c810",
    adoptedAt: new Date(Date.now() - 90 * 60_000).toISOString(),
  },
  {
    name: "dsh-cua-windows",
    description: "Windows 原生窗口无障碍树观察与后台安全操控协议。",
    preview: "先 getAccessibilityTree 再 invoke，严禁盲点与破坏性操作。",
    sha256: "e12a98b7c6543d210fe98dc76ba543219876fedcba0123456789abcdef012345",
    bundleBytes: 9820,
    files: 3,
    fileList: ["SKILL.md", "references/api.md", "scripts/check.ps1"],
    updatedAt: new Date(Date.now() - 5 * 3600_000).toISOString(),
    adoptedAt: new Date(Date.now() - 4 * 3600_000).toISOString(),
    managedPath: "C:\\Users\\Demo\\.kivo\\skills-hub\\managed\\dsh-cua-windows-e12a98b7c654",
    sourceLabels: ["Antigravity 插件", "DeepSeek Harness"],
    sources: [],
    conflict: false,
  },
];

const DEMO_MATRIX: Record<string, boolean> = {
  "thesis-writing-spec\0codex": true,
  "thesis-writing-spec\0antigravity": true,
  "thesis-writing-spec\0claude-code": true,
  "dsh-cua-windows\0antigravity": true,
  "dsh-cua-windows\0dsh": true,
};

const DEMO_MCP: McpScanState = {
  agents: [
    { agent: "codex", label: "Codex", display: "~/.codex/config.toml", exists: true, count: 1 },
    { agent: "claude-code", label: "Claude Code", display: "~/.claude.json", exists: true, count: 2 },
    { agent: "antigravity", label: "Antigravity", display: "~/.gemini/antigravity/mcp_config.json", exists: true, count: 2 },
    { agent: "dsh", label: "DeepSeek Harness", display: "~/.dsh/profiles/desktop/cordis.patch.yml", exists: true, count: 0 },
    { agent: "cursor", label: "Cursor", display: "~/.cursor/mcp.json", exists: false, count: 0 },
    { agent: "workbuddy", label: "WorkBuddy", display: "~/.workbuddy/mcp.json", exists: false, count: 0 },
  ],
  servers: [
    {
      name: "chrome-devtools",
      transport: "stdio",
      commandOrUrl: "npx -y chrome-devtools-mcp@latest",
      primaryAgent: "antigravity",
      fingerprint: "a1b2c3d4e5f6",
      installedIn: ["codex", "antigravity", "claude-code"],
      conflict: false,
    },
    {
      name: "dsh-cua_mcp",
      transport: "stdio",
      commandOrUrl: "dsh-cua-mcp --stdio",
      primaryAgent: "antigravity",
      fingerprint: "f6e5d4c3b2a1",
      installedIn: ["antigravity"],
      conflict: false,
    },
  ],
  hasLastBackup: false,
};

function rowKey(row: SkillRow) {
  return `${row.name}\0${row.sha256}`;
}

function cellKey(skillName: string, agent: string) {
  return `${skillName}\0${agent}`;
}

function compareSemverClient(a?: string, b?: string): number {
  if (!a || !b || a === b) return 0;
  const pa = a.replace(/^v/i, "").split(/[.-]/);
  const pb = b.replace(/^v/i, "").split(/[.-]/);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const na = Number(pa[i]);
    const nb = Number(pb[i]);
    if (Number.isFinite(na) && Number.isFinite(nb)) {
      if (na !== nb) return na > nb ? 1 : -1;
    } else {
      const sa = pa[i] ?? "";
      const sb = pb[i] ?? "";
      if (sa !== sb) return sa.localeCompare(sb);
    }
  }
  return 0;
}

export function Extensions({ groups }: StudioProps) {
  const { isDemo, peerSkills, notifySkillsChanged, pullPeerSkill } = useKivo();
  const hasDesktopBridge = Boolean(desktop?.skills);
  const demoView = isDemo || !hasDesktopBridge;

  const [rows, setRows] = useState<SkillRow[]>(() => (demoView ? DEMO_DISCOVERED : []));
  const [catalog, setCatalog] = useState<SkillRow[]>(() => (demoView ? DEMO_MANAGED : []));
  const [drives, setDrives] = useState<string[]>(() => (demoView ? ["C:\\", "D:\\", "E:\\"] : []));
  const [matrix, setMatrix] = useState<Record<string, boolean>>(() => (demoView ? DEMO_MATRIX : {}));
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [adoptModeMap, setAdoptModeMap] = useState<Record<string, string>>({});
  const [aliasDrafts, setAliasDrafts] = useState<Record<string, string>>({});
  const [discoverQuery, setDiscoverQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [diffModal, setDiffModal] = useState<SkillDiffResult | null>(null);
  const [plan, setPlan] = useState<SyncPlan | null>(null);
  const [hasReceipt, setHasReceipt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [scanJob, setScanJob] = useState("");
  const [progress, setProgress] = useState<{ scannedDirs: number; discovered: number; stage: string; currentDir?: string } | null>(null);
  const [message, setMessage] = useState("");
  const [activeTab, setActiveTab] = useState<"matrix" | "discover" | "mcp">("matrix");

  // MCP Sync State
  const [mcpState, setMcpState] = useState<McpScanState>(() => (demoView ? DEMO_MCP : { agents: [], servers: [], hasLastBackup: false }));
  const [mcpMatrix, setMcpMatrix] = useState<Record<string, boolean>>({});
  const [mcpPreview, setMcpPreview] = useState<{ changes: Array<{ agent: string; agentLabel: string; display: string; server: string; action: string }>; summary: { add: number; remove: number } } | null>(null);

  const masterCheckRef = useRef<HTMLInputElement>(null);
  const lastClickedIdxRef = useRef<number | null>(null);

  const agents = useMemo(() => {
    const known = new Set<string>(MATRIX_AGENTS);
    for (const g of groups) {
      if (known.has(g.type)) continue;
    }
    return MATRIX_AGENTS;
  }, [groups]);

  async function refreshMcp() {
    if (demoView) {
      const m: Record<string, boolean> = {};
      for (const s of DEMO_MCP.servers) {
        for (const a of s.installedIn) m[cellKey(s.name, a)] = true;
      }
      setMcpMatrix(m);
      return;
    }
    try {
      const st = (await desktop!.skills!("mcp-scan")) as McpScanState;
      if (st && Array.isArray(st.servers)) {
        setMcpState(st);
        const m: Record<string, boolean> = {};
        for (const s of st.servers) {
          for (const a of s.installedIn) m[cellKey(s.name, a)] = true;
        }
        setMcpMatrix(m);
      }
    } catch {
      /* ignore */
    }
  }

  async function refreshHub() {
    if (demoView) {
      await refreshMcp();
      return;
    }
    try {
      const [cat, targetRows, driveList, receipt] = await Promise.all([
        desktop!.skills!("catalog"),
        desktop!.skills!("targets"),
        desktop!.skills!("drives").catch(() => []),
        desktop!.skills!("last-receipt"),
      ]);
      const catList = Array.isArray(cat) ? (cat as SkillRow[]) : [];
      const instList = Array.isArray(targetRows) ? (targetRows as InstalledSkill[]) : [];
      setCatalog(catList);
      setDrives(Array.isArray(driveList) ? driveList : []);
      setHasReceipt(Boolean(receipt?.operations?.length));
      const nextMatrix: Record<string, boolean> = {};
      for (const item of instList) {
        const matched = catList.find((c) => c.name === (item.dirName ?? item.skill));
        if (matched) nextMatrix[cellKey(matched.name, item.agent)] = true;
      }
      setMatrix(nextMatrix);
      await refreshMcp();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "读取 Skill 状态失败，请重新打开本页");
    }
  }

  useEffect(() => {
    void refreshHub();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demoView]);

  useEffect(() => {
    if (!plan?.changes.length) return;
    const timer = window.setTimeout(() => {
      setPlan(null);
      setMessage("预览已过期，重新生成后可继续同步");
    }, Math.max(0, Date.parse(plan.expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [plan]);

  const conflictGroups = useMemo(() => {
    const byName = new Map<string, SkillRow[]>();
    for (const r of rows) {
      if (!r.conflict) continue;
      byName.set(r.name, [...(byName.get(r.name) ?? []), r]);
    }
    return [...byName.entries()];
  }, [rows]);

  // Available distinct source labels for filtering
  const sourceOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of rows) {
      for (const lbl of r.sourceLabels ?? []) set.add(lbl);
    }
    return [...set].sort();
  }, [rows]);

  const filteredDiscoverRows = useMemo(() => {
    const kw = discoverQuery.trim().toLowerCase();
    return rows.filter((r) => {
      if (sourceFilter && !(r.sourceLabels ?? []).includes(sourceFilter)) return false;
      if (!kw) return true;
      return `${r.name}\n${r.description}\n${(r.sourceLabels ?? []).join(" ")}\n${r.sources[0]?.path ?? ""}`
        .toLowerCase()
        .includes(kw);
    });
  }, [rows, sourceFilter, discoverQuery]);

  // Detect newer versions on disk for already-managed catalog items
  const availableUpdatesByManagedName = useMemo(() => {
    const map = new Map<string, SkillRow>();
    for (const c of catalog) {
      const candidates = rows.filter(
        (r) => (r.name === c.name || r.name === c.originalName) && r.sha256 !== c.sha256 && (!r.conflict || r.recommended),
      );
      for (const cand of candidates) {
        const verCmp = compareSemverClient(cand.version, c.version);
        const candTs = Date.parse(cand.updatedAt || "") || 0;
        const catTs = Date.parse(c.updatedAt || "") || 0;
        if (verCmp > 0 || candTs > catTs + 1000) {
          map.set(c.name, cand);
          break;
        }
      }
    }
    return map;
  }, [catalog, rows]);

  // Peer-shared skills not yet identical in local catalog
  const pullablePeerSkills = useMemo(() => {
    const localShas = new Set(catalog.map((c) => c.sha256));
    return peerSkills.filter((p) => !localShas.has(p.sha256));
  }, [peerSkills, catalog]);

  const selectedRows = useMemo(() => rows.filter((r) => selected[rowKey(r)]), [rows, selected]);
  const allFilteredChecked =
    filteredDiscoverRows.length > 0 && filteredDiscoverRows.every((r) => Boolean(selected[rowKey(r)]));
  const someFilteredChecked =
    filteredDiscoverRows.some((r) => Boolean(selected[rowKey(r)])) && !allFilteredChecked;

  useEffect(() => {
    if (masterCheckRef.current) {
      masterCheckRef.current.indeterminate = someFilteredChecked;
    }
  }, [someFilteredChecked, allFilteredChecked]);

  const agentCounts = useMemo(
    () =>
      agents.map((a) => ({
        agent: a,
        count: catalog.filter((s) => Boolean(matrix[cellKey(s.name, a)])).length,
      })),
    [agents, catalog, matrix],
  );

  function selectAllFiltered(on: boolean) {
    setSelected((prev) => {
      const next = { ...prev };
      for (const r of filteredDiscoverRows) {
        if (on) next[rowKey(r)] = true;
        else delete next[rowKey(r)];
      }
      return next;
    });
  }

  function invertFilteredSelection() {
    setSelected((prev) => {
      const next = { ...prev };
      for (const r of filteredDiscoverRows) {
        const k = rowKey(r);
        if (next[k]) delete next[k];
        else next[k] = true;
      }
      return next;
    });
  }

  function selectOnlyUnmanaged() {
    const managedShas = new Set(catalog.map((c) => c.sha256));
    const next: Record<string, boolean> = {};
    for (const r of filteredDiscoverRows) {
      if (managedShas.has(r.sha256)) continue;
      if (r.conflict && !r.recommended) continue;
      next[rowKey(r)] = true;
    }
    setSelected(next);
  }

  function selectRecommendedVersionsOnly() {
    const next: Record<string, boolean> = {};
    for (const r of filteredDiscoverRows) {
      if (!r.conflict || r.recommended) next[rowKey(r)] = true;
    }
    setSelected(next);
  }

  function handleDiscoverRowToggle(idx: number, row: SkillRow, checked: boolean, shiftKey: boolean) {
    const k = rowKey(row);
    if (shiftKey && lastClickedIdxRef.current !== null && lastClickedIdxRef.current !== idx) {
      const lo = Math.min(lastClickedIdxRef.current, idx);
      const hi = Math.max(lastClickedIdxRef.current, idx);
      setSelected((prev) => {
        const next = { ...prev };
        for (let i = lo; i <= hi; i++) {
          const item = filteredDiscoverRows[i];
          if (!item) continue;
          if (checked) next[rowKey(item)] = true;
          else delete next[rowKey(item)];
        }
        return next;
      });
    } else {
      setSelected((prev) => {
        const next = { ...prev };
        if (checked) next[k] = true;
        else delete next[k];
        return next;
      });
    }
    lastClickedIdxRef.current = idx;
  }

  async function openSkillDiff(left: SkillRow, right: SkillRow) {
    const leftPath = left.sources[0]?.path || "";
    const rightPath = right.sources[0]?.path || "";
    if (demoView || !leftPath || !rightPath) {
      const lLines = `${left.description}\n${left.preview || ""}`.split("\n");
      const rLines = `${right.description}\n${right.preview || ""}`.split("\n");
      const len = Math.max(lLines.length, rLines.length);
      const diffRows = Array.from({ length: len }, (_, i) => ({
        line: i + 1,
        left: lLines[i] ?? "",
        right: rLines[i] ?? "",
        same: (lLines[i] ?? "") === (rLines[i] ?? ""),
      }));
      setDiffModal({
        leftPath: leftPath || "版本 A",
        rightPath: rightPath || "版本 B",
        leftLabel: (left.sourceLabels ?? []).join(" / ") || "版本 A",
        rightLabel: (right.sourceLabels ?? []).join(" / ") || "版本 B",
        leftTotalLines: lLines.length,
        rightTotalLines: rLines.length,
        diffCount: diffRows.filter((x) => !x.same).length,
        rows: diffRows,
      });
      return;
    }
    setBusy(true);
    try {
      const res = (await desktop!.skills!("diff-skill", { leftPath, rightPath })) as SkillDiffResult;
      setDiffModal({
        ...res,
        leftLabel: `${(left.sourceLabels ?? []).join(" / ")}${left.recommended ? "（推荐新版）" : ""}`,
        rightLabel: `${(right.sourceLabels ?? []).join(" / ")}${right.recommended ? "（推荐新版）" : ""}`,
      });
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "读取 SKILL.md 差异失败");
    } finally {
      setBusy(false);
    }
  }

  async function runScan(customRoots?: string[], label?: string) {
    if (demoView) {
      setRows(DEMO_DISCOVERED);
      setActiveTab("discover");
      const presel: Record<string, boolean> = {};
      for (const r of DEMO_DISCOVERED) {
        if (!r.conflict || r.recommended) presel[rowKey(r)] = true;
      }
      setSelected(presel);
      setMessage(`演示扫描完成（${label || "本机 Agent 目录"}）· 发现 ${DEMO_DISCOVERED.length} 组 Skill，已自动预选推荐新版`);
      return;
    }
    setBusy(true);
    setMessage("");
    setProgress({ scannedDirs: 0, discovered: 0, stage: label ? `正在扫描 ${label}` : "正在扫描本机 Agent 目录" });
    try {
      const started = await desktop!.skills!("scan", customRoots ? { roots: customRoots } : {});
      const job = started?.jobId || "";
      setScanJob(job);
      let out: any = null;
      while (job) {
        out = await desktop!.skills!("poll", { jobId: job });
        if (out?.progress) setProgress(out.progress);
        if (out?.done) break;
        await new Promise((r) => setTimeout(r, 140));
      }
      const found = Array.isArray(out?.rows) ? (out.rows as SkillRow[]) : [];
      setRows(found);
      setActiveTab("discover");
      // Default pre-select unmanaged non-conflict skills + recommended newest conflict variants
      const managedShas = new Set(catalog.map((c) => c.sha256));
      const presel: Record<string, boolean> = {};
      for (const r of found) {
        if (managedShas.has(r.sha256)) continue;
        if (!r.conflict || r.recommended) presel[rowKey(r)] = true;
      }
      setSelected(presel);
      const conflicts = new Set(found.filter((x) => x.conflict).map((x) => x.name)).size;
      setMessage(
        `扫描完成 · 共发现 ${found.length} 组 Skill${conflicts ? `（含 ${conflicts} 组同名异版，已按新版优先智能预选）` : "，同内容副本已按 SHA-256 自动合并"}`,
      );
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "扫描失败或已取消");
    } finally {
      setScanJob("");
      setProgress(null);
      setBusy(false);
    }
  }

  async function cancelScan() {
    if (!scanJob || demoView) return;
    await desktop!.skills!("cancel", { jobId: scanJob });
    setMessage("正在安全停止扫描…");
  }

  async function pickFolderAndScan() {
    if (demoView) {
      await runScan(["E:\\MySkills"], "E:\\MySkills");
      return;
    }
    const dir = await desktop?.pickDirectory?.();
    if (dir) await runScan([dir], dir);
  }

  async function adoptItems(items: Array<SkillRow & { aliasName?: string }>) {
    setPlan(null);
    if (!items.length) {
      setMessage("请先勾选要纳管到 Kivo 托管仓的 Skill");
      return;
    }
    // Prevent two variants with the exact same final target name in one batch: keep recommended/first, auto-suffix rest if user force-checked both
    const usedNames = new Set<string>();
    const normalizedBatch = items.map((item, idx) => {
      let desired = (item.aliasName || item.name).trim();
      if (usedNames.has(desired)) {
        desired = `${desired}-v${idx + 1}`;
      }
      usedNames.add(desired);
      return desired === item.name ? item : { ...item, aliasName: desired };
    });

    if (demoView) {
      const next = [...catalog];
      for (const item of normalizedBatch) {
        const finalName = (item.aliasName || item.name).trim();
        const idx = next.findIndex((x) => x.name === finalName);
        const managedItem: SkillRow = {
          ...item,
          name: finalName,
          conflict: false,
          adoptedAt: new Date().toISOString(),
          managedPath: `C:\\Users\\Demo\\.kivo\\skills-hub\\managed\\${finalName}-${item.sha256.slice(0, 12)}`,
        };
        if (idx >= 0) next[idx] = managedItem;
        else next.push(managedItem);
      }
      setCatalog(next);
      setSelected({});
      setActiveTab("matrix");
      setMessage(`已完整复制 ${normalizedBatch.length} 组 Skill 到 Kivo 独立托管仓（演示），原目录未做任何改动`);
      return;
    }
    setBusy(true);
    try {
      const next = await desktop!.skills!("adopt", normalizedBatch);
      setCatalog(Array.isArray(next) ? next : catalog);
      setSelected({});
      await refreshHub();
      void notifySkillsChanged();
      setActiveTab("matrix");
      setMessage(`已完整复制 ${normalizedBatch.length} 组 Skill 到 Kivo 独立托管仓并通知关联设备，原 Agent 目录零改动`);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "纳管失败");
    } finally {
      setBusy(false);
    }
  }

  async function pullSharedSkill(item: PeerSharedSkillItem) {
    setBusy(true);
    try {
      const localNameConflict = catalog.some((c) => c.name === item.name && c.sha256 !== item.sha256);
      const res = await pullPeerSkill({
        peerId: item.originPeerId,
        originNodeId: item.originNodeId,
        name: item.name,
        sha256: item.sha256,
        ...(localNameConflict ? { aliasName: `${item.name}-${(item.originDisplayName || "peer").replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]/g, "").slice(0, 12) || "peer"}` } : {}),
      });
      if (!res.ok) {
        setMessage(res.error || "拉取关联设备 Skill 失败");
        return;
      }
      await refreshHub();
      setMessage(`已从关联设备「${item.originDisplayName || "对端"}」加密拉取并校验 SHA-256 纳管「${res.adoptedName || item.name}」，可直接在下方勾选配发`);
    } finally {
      setBusy(false);
    }
  }

  async function pullAllSharedSkills() {
    if (!pullablePeerSkills.length) return;
    setBusy(true);
    let okCount = 0;
    try {
      for (const item of pullablePeerSkills) {
        const res = await pullPeerSkill({
          peerId: item.originPeerId,
          originNodeId: item.originNodeId,
          name: item.name,
          sha256: item.sha256,
        });
        if (res.ok) okCount++;
      }
      await refreshHub();
      setMessage(`已从关联设备批量拉取并校验纳管 ${okCount} / ${pullablePeerSkills.length} 组托管 Skill`);
    } finally {
      setBusy(false);
    }
  }

  async function removeFromCatalog(name: string) {
    setPlan(null);
    if (demoView) {
      setCatalog((list) => list.filter((x) => x.name !== name));
      setMessage(`已从 Kivo 托管仓移除 ${name}（原 Agent 目录未改动）`);
      return;
    }
    setBusy(true);
    try {
      const next = await desktop!.skills!("remove-managed", { name });
      setCatalog(next);
      void notifySkillsChanged();
      setMessage(`已从 Kivo 托管仓移除 ${name}，已分发到各 Agent 的文件保持原状`);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "移除托管失败");
    } finally {
      setBusy(false);
    }
  }

  async function generatePreview() {
    setPlan(null);
    if (!catalog.length) {
      setMessage("托管仓暂无 Skill，请先扫描并纳管至少一项");
      return;
    }
    const bindings: Array<{ skill: string; agent: string }> = [];
    for (const s of catalog) {
      for (const a of agents) {
        if (matrix[cellKey(s.name, a)]) bindings.push({ skill: s.name, agent: a });
      }
    }
    if (demoView) {
      const demoChanges: SyncChange[] = [];
      for (const s of catalog) {
        for (const a of agents) {
          const want = Boolean(matrix[cellKey(s.name, a)]);
          const had = Boolean(DEMO_MATRIX[cellKey(s.name, a)]);
          if (want && !had) {
            demoChanges.push({
              id: `${s.name}-${a}-add`,
              skill: s.name,
              slug: s.name,
              sha256: s.sha256,
              agent: a,
              agentLabel: agentMeta(a).name,
              from: s.managedPath || "",
              to: `C:\\Users\\Demo\\.${a === "antigravity" ? "gemini\\config" : a === "claude-code" ? "claude" : a}\\skills\\${s.name}`,
              action: "add",
            });
          } else if (!want && had) {
            demoChanges.push({
              id: `${s.name}-${a}-rm`,
              skill: s.name,
              slug: s.name,
              sha256: s.sha256,
              agent: a,
              agentLabel: agentMeta(a).name,
              from: "",
              to: `C:\\Users\\Demo\\.${a === "antigravity" ? "gemini\\config" : a === "claude-code" ? "claude" : a}\\skills\\${s.name}`,
              action: "remove",
              hasExisting: true,
            });
          }
        }
      }
      setPlan({
        id: "demo-plan",
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 180_000).toISOString(),
        changes: demoChanges,
        summary: {
          add: demoChanges.filter((c) => c.action === "add").length,
          update: 0,
          remove: demoChanges.filter((c) => c.action === "remove").length,
        },
      });
      setMessage(demoChanges.length ? `已生成 ${demoChanges.length} 项变更预览，请核对目标路径后再确认同步` : "当前矩阵与各 Agent 目录一致，无需同步");
      return;
    }
    setBusy(true);
    try {
      const skills = catalog.map(({ name, sha256 }) => ({ name, sha256 }));
      const out = (await desktop!.skills!("plan", { skills, bindings })) as SyncPlan;
      setPlan(out);
      setMessage(
        out?.changes?.length
          ? `已生成 ${out.changes.length} 项变更预览（新增 ${out.summary?.add ?? 0} · 更新 ${out.summary?.update ?? 0} · 移除 ${out.summary?.remove ?? 0}），确认后执行`
          : "当前多 Agent 矩阵与目标目录已完全同步，无待执行变更",
      );
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "生成变更预览失败");
    } finally {
      setBusy(false);
    }
  }

  async function generateMcpPlan() {
    const bindings: Array<{ server: string; agent: string }> = [];
    for (const s of mcpState.servers) {
      for (const a of MCP_AGENTS) {
        if (mcpMatrix[cellKey(s.name, a)]) bindings.push({ server: s.name, agent: a });
      }
    }
    if (demoView) {
      setMcpPreview({
        changes: [{ agent: "cursor", agentLabel: "Cursor", display: "~/.cursor/mcp.json", server: "chrome-devtools", action: "add" }],
        summary: { add: 1, remove: 0 },
      });
      return;
    }
    setBusy(true);
    try {
      const out = await desktop!.skills!("mcp-preview", { bindings });
      setMcpPreview(out);
      setMessage(out?.changes?.length ? `已生成 ${out.changes.length} 项 MCP 配置同步预览` : "各 Agent 的 MCP 配置与当前勾选一致");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "生成 MCP 预览失败");
    } finally {
      setBusy(false);
    }
  }

  async function applyMcpSync() {
    const bindings: Array<{ server: string; agent: string }> = [];
    for (const s of mcpState.servers) {
      for (const a of MCP_AGENTS) {
        if (mcpMatrix[cellKey(s.name, a)]) bindings.push({ server: s.name, agent: a });
      }
    }
    if (demoView) {
      setMcpPreview(null);
      setMessage("已同步 MCP 配置并自动留存原文件备份（演示）");
      return;
    }
    setBusy(true);
    try {
      const res = await desktop!.skills!("mcp-apply", { bindings });
      setMcpPreview(null);
      await refreshMcp();
      setMessage(`已安全写入 ${res?.changed ?? 0} 项 MCP 服务配置（原配置文件已自动备份，可一键回滚）`);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "同步 MCP 配置失败");
    } finally {
      setBusy(false);
    }
  }

  async function rollbackMcpSync() {
    if (demoView) return;
    setBusy(true);
    try {
      const res = await desktop!.skills!("mcp-rollback", {});
      setMcpPreview(null);
      await refreshMcp();
      setMessage(`已回滚并恢复 ${res?.restored ?? 0} 份 Agent MCP 配置文件`);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "回滚 MCP 配置失败");
    } finally {
      setBusy(false);
    }
  }

  async function confirmSync() {
    if (!plan || !plan.changes.length) return;
    if (demoView) {
      setPlan(null);
      setHasReceipt(true);
      setMessage(`已安全同步 ${plan.changes.length} 项变更（演示），原目录覆盖前已自动留存快照，可一键回滚`);
      return;
    }
    setBusy(true);
    try {
      setPlan(null);
      const res = await desktop!.skills!("sync", { ...plan, confirmed: true });
      setHasReceipt(Boolean(res?.receipt?.operations?.length));
      setMessage(`已同步 ${res?.operations?.length ?? 0} 项变更。撤销时如发现后续改动，将保留当前文件并提示冲突。`);
      await refreshHub();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "同步失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleRollback() {
    setPlan(null);
    if (demoView) {
      setMatrix(DEMO_MATRIX);
      setHasReceipt(false);
      setMessage("已撤销最近一次矩阵同步，恢复至同步前快照（演示）");
      return;
    }
    setBusy(true);
    try {
      const res = await desktop!.skills!("rollback", {});
      if (!res?.ok) {
        setMessage(res?.message || "撤销失败，请检查目标目录和备份");
        return;
      }
      const saved = res.retained?.length ? `。撤销前的文件已另存至 ${res.retained.join("、")}` : "";
      setMessage(res.restored ? `已回滚最近一次同步，共恢复 ${res.restored} 项目标目录${saved}` : "没有可撤销的同步");
      await refreshHub();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "撤销失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page-inner workdesk skill-hub-page">
      <Head title="Skill Hub">
        <button className="btn primary" onClick={() => void runScan()} disabled={busy}>
          <FolderSearch />
          扫描本机 Agent Skills
        </button>
        <button className="btn" onClick={() => void pickFolderAndScan()} disabled={busy}>
          选择目录扫描
        </button>
        {busy && scanJob && (
          <button className="btn danger sm" onClick={() => void cancelScan()}>
            <X />
            取消扫描
          </button>
        )}
      </Head>

      <div className="desk-meta">
        统一扫描本机与关联设备的 <code>SKILL.md</code> 及 MCP 服务，按完整目录 SHA-256 去重与新版本优先推荐，复制进 Kivo 独立托管仓（不改原目录），再跨设备/跨 Agent 预览分发与一键回滚。
      </div>

      {/* KPI + Drive Quick Scan Bar */}
      <div className="skill-hub-toolbar card">
        <div className="skill-hub-kpis">
          <div>
            <small>本机已纳管</small>
            <b className="num">{catalog.length}</b>
          </div>
          <div>
            <small>关联设备可拉取</small>
            <b className="num">{pullablePeerSkills.length}</b>
          </div>
          <div>
            <small>最近扫描发现</small>
            <b className="num">{rows.length}</b>
          </div>
          <div>
            <small>同名异版冲突</small>
            <b className={`num${conflictGroups.length ? " tone-warn" : ""}`}>{conflictGroups.length}</b>
          </div>
        </div>
        <div className="skill-drive-bar">
          <span className="dim hstack" style={{ gap: 6, fontSize: 12 }}>
            <HardDrive size={14} />
            指定盘符检索：
          </span>
          {drives.map((d) => (
            <button key={d} className="btn sm ghost" disabled={busy} onClick={() => void runScan([d], d)}>
              {d}
            </button>
          ))}
          <span className="dim" style={{ fontSize: 11.5, marginLeft: "auto" }}>
            <ShieldCheck size={13} style={{ verticalAlign: "-2px", marginRight: 4 }} />
            自动跳过系统目录 / node_modules / .git / 符号链接
          </span>
        </div>
        {progress && (
          <div className="skill-scan-status" role="status">
            <strong>{progress.stage}</strong>
            <span className="num">已扫 {progress.scannedDirs} 个目录 · 发现 {progress.discovered} 个 Skill</span>
            {progress.currentDir && <code className="truncate">{progress.currentDir}</code>}
          </div>
        )}
      </div>

      {message && (
        <p role="status" className="banner info">
          {message}
        </p>
      )}

      {/* Mode Switcher */}
      <div className="skill-hub-tabs">
        <button className={activeTab === "matrix" ? "on" : ""} onClick={() => setActiveTab("matrix")}>
          <Layers size={14} />
          多 Agent 分发矩阵
          <span className="count">{catalog.length}</span>
          {pullablePeerSkills.length > 0 && <span className="pill sm run">关联共享 +{pullablePeerSkills.length}</span>}
        </button>
        <button className={activeTab === "discover" ? "on" : ""} onClick={() => setActiveTab("discover")}>
          <Sparkles size={14} />
          扫描发现与去重
          <span className="count">{rows.length}</span>
          {conflictGroups.length > 0 && <span className="pill sm warn">异版 {conflictGroups.length}</span>}
        </button>
        <button className={activeTab === "mcp" ? "on" : ""} onClick={() => setActiveTab("mcp")}>
          <Plug size={14} />
          MCP 服务互通
          <span className="count">{mcpState.servers.length}</span>
        </button>
      </div>

      {/* Tab 1: Multi-Agent Skill Matrix + Peer Shared Skills */}
      {activeTab === "matrix" && (
        <>
          {pullablePeerSkills.length > 0 && (
            <section className="card skill-peer-shared-card" style={{ marginBottom: 14 }}>
              <div className="card-head">
                <div className="card-title">
                  <Cloud size={16} style={{ color: "var(--run)" }} />
                  关联设备共享的托管 Skill（{pullablePeerSkills.length} 项尚未拉取到本机）
                </div>
                <button type="button" className="btn primary sm" disabled={busy} onClick={() => void pullAllSharedSkills()}>
                  <ArrowDownToLine size={14} />
                  一键全部拉取到本机 ({pullablePeerSkills.length})
                </button>
              </div>
              <div className="skill-peer-shared-list">
                {pullablePeerSkills.map((p) => (
                  <div key={`${p.originPeerId}-${p.name}-${p.sha256}`} className="skill-peer-row">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="hstack" style={{ gap: 8, flexWrap: "wrap" }}>
                        <strong>{p.name}</strong>
                        {p.version && <span className="tag">v{p.version.replace(/^v/i, "")}</span>}
                        <span className="pill sm ok">来自 {p.originDisplayName || "关联设备"}</span>
                        <code>{p.sha256.slice(0, 12)}</code>
                        <small className="dim">
                          {p.files ?? 1} 文件 · {p.bundleBytes ? fmtBytes(p.bundleBytes) : "—"}
                        </small>
                      </div>
                      <small className="dim" style={{ display: "block", marginTop: 3 }}>
                        {p.description || "无描述"}
                      </small>
                    </div>
                    <button type="button" className="btn sm" disabled={busy} onClick={() => void pullSharedSkill(p)}>
                      <ArrowDownToLine size={13} />
                      拉取到本机
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="card skill-matrix-card">
            <div className="card-head">
              <div className="card-title">
                <Layers size={16} />
                Kivo 托管仓 · 多 Agent 分发矩阵
              </div>
              <div className="hstack" style={{ gap: 8 }}>
                {hasReceipt && (
                  <button className="btn sm ghost" disabled={busy} onClick={() => void handleRollback()}>
                    <RotateCcw size={13} />
                    撤销最近同步
                  </button>
                )}
                <button className="btn primary sm" disabled={busy || !catalog.length} onClick={() => void generatePreview()}>
                  生成变更预览
                </button>
              </div>
            </div>

            {catalog.length === 0 ? (
              <div className="desk-empty">
                <FolderSearch />
                <h2>托管仓暂无已纳管的 Skill</h2>
                <small>点击顶部「扫描本机 Agent Skills」一键全选纳管，或直接从上方拉取关联电脑已纳管的 Skill。</small>
              </div>
            ) : (
              <div className="skill-matrix-wrap">
                <table className="skill-matrix-table">
                  <thead>
                    <tr>
                      <th className="col-skill">Skill · 托管摘要</th>
                      <th className="col-meta">来源与体积</th>
                      {agentCounts.map(({ agent, count }) => (
                        <th key={agent} className="col-agent" title={agentMeta(agent).name}>
                          <div className="agent-col-head">
                            <AgentIcon type={agent} size={18} />
                            <span>{agentMeta(agent).short}</span>
                            <b className="num">{count}</b>
                          </div>
                        </th>
                      ))}
                      <th className="col-act">管理</th>
                    </tr>
                  </thead>
                  <tbody>
                    {catalog.map((s) => {
                      const newer = availableUpdatesByManagedName.get(s.name);
                      return (
                        <tr key={s.name}>
                          <td className="col-skill">
                            <div className="skill-cell-main">
                              <div className="hstack" style={{ gap: 8, flexWrap: "wrap" }}>
                                <strong>{s.name}</strong>
                                {s.version && <span className="tag">v{s.version.replace(/^v/i, "")}</span>}
                                {newer && (
                                  <button
                                    type="button"
                                    className="pill sm warn"
                                    style={{ cursor: "pointer", border: "none" }}
                                    title="磁盘原路径检测到更新版本，点击更新托管包"
                                    disabled={busy}
                                    onClick={() => void adoptItems([{ ...newer, aliasName: s.name }])}
                                  >
                                    可更新 · 升级新版
                                  </button>
                                )}
                              </div>
                              <small>{s.description || "无描述"}</small>
                              <div className="skill-badges">
                                <code>{s.sha256.slice(0, 12)}</code>
                                {s.files != null && <span className="tag">{s.files} 个文件</span>}
                                {(s.sourceLabels ?? []).map((lbl) => (
                                  <span key={lbl} className="tag">
                                    {lbl}
                                  </span>
                                ))}
                              </div>
                            </div>
                          </td>
                          <td className="col-meta">
                            <div className="dim num" style={{ fontSize: 12 }}>
                              {s.bundleBytes ? fmtBytes(s.bundleBytes) : "—"}
                            </div>
                            <small className="dim">{s.adoptedAt ? `纳管于 ${relTime(s.adoptedAt)}` : "本地托管"}</small>
                          </td>
                          {agents.map((a) => {
                            const checked = Boolean(matrix[cellKey(s.name, a)]);
                            return (
                              <td key={a} className="col-agent">
                                <button
                                  type="button"
                                  className={`matrix-toggle${checked ? " on" : ""}`}
                                  aria-label={`为 ${agentMeta(a).name} ${checked ? "关闭" : "启用"} ${s.name}`}
                                  aria-pressed={checked}
                                  disabled={busy}
                                  onClick={() => {
                                    setPlan(null);
                                    setMatrix((prev) => ({
                                      ...prev,
                                      [cellKey(s.name, a)]: !prev[cellKey(s.name, a)],
                                    }));
                                  }}
                                >
                                  {checked && <Check size={14} />}
                                </button>
                              </td>
                            );
                          })}
                          <td className="col-act">
                            <button
                              type="button"
                              className="btn icon sm ghost"
                              title="从 Kivo 托管仓移除（不删原 Agent 目录）"
                              aria-label={`移除托管 ${s.name}`}
                              disabled={busy}
                              onClick={() => void removeFromCatalog(s.name)}
                            >
                              <Trash2 size={14} />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* Change Preview Panel */}
            {plan && (
              <div className="skill-plan-panel">
                <div className="skill-plan-head">
                  <div>
                    <strong>同步变更预览</strong>
                    <small className="dim" style={{ marginLeft: 10 }}>
                      新增 {plan.summary?.add ?? 0} · 更新 {plan.summary?.update ?? 0} · 移除 {plan.summary?.remove ?? 0} · 覆盖前自动备份 · 有效至 {new Date(plan.expiresAt).toLocaleTimeString()}
                    </small>
                  </div>
                  <div className="hstack" style={{ gap: 8 }}>
                    <button className="btn sm ghost" onClick={() => setPlan(null)}>
                      取消
                    </button>
                    <button className="btn primary sm" disabled={busy || !plan.changes.length} onClick={() => void confirmSync()}>
                      确认安全同步 ({plan.changes.length})
                    </button>
                  </div>
                </div>
                {plan.changes.length === 0 ? (
                  <p className="dim" style={{ margin: "8px 0 0", fontSize: 12.5 }}>
                    所有勾选状态与磁盘目录完全一致，无需写入。
                  </p>
                ) : (
                  <ul className="skill-plan-list">
                    {plan.changes.map((c) => (
                      <li key={c.id}>
                        <span className={`pill sm ${c.action === "add" ? "ok" : c.action === "update" ? "warn" : "err"}`}>
                          {c.action === "add" ? "新增" : c.action === "update" ? "更新" : "移除"}
                        </span>
                        <b>{c.skill}</b>
                        <span className="tag">{c.agentLabel || c.agent}</span>
                        <code className="truncate">{c.to}</code>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </section>
        </>
      )}

      {/* Tab 2: Discovery, Deduplication, Batch Select & Newest-First Conflict Resolution */}
      {activeTab === "discover" && (
        <>
          {conflictGroups.length > 0 && (
            <section className="card skill-conflict-card">
              <div className="card-head">
                <div className="card-title" style={{ color: "var(--warn)" }}>
                  <AlertTriangle size={16} />
                  发现 {conflictGroups.length} 组「同名异版」（默认按新版本优先推荐，可展开比对）
                </div>
                {conflictGroups.some(([, vars]) => vars.some((v) => v.recommended)) && (
                  <button
                    type="button"
                    className="btn primary sm"
                    disabled={busy}
                    onClick={() => {
                      const picks = conflictGroups
                        .map(([, vars]) => vars.find((v) => v.recommended))
                        .filter((x): x is SkillRow => Boolean(x));
                      void adoptItems(picks);
                    }}
                  >
                    <Check size={14} />
                    一键全部按推荐新版纳管
                  </button>
                )}
              </div>
              <div className="skill-conflict-compact-list">
                {conflictGroups.map(([name, variants]) => {
                  const rec = variants.find((v) => v.recommended);
                  return (
                    <details key={name} className="skill-conflict-accordion">
                      <summary className="skill-conflict-summary">
                        <ChevronDown size={14} />
                        <strong>{name}</strong>
                        <span className="pill sm warn">{variants.length} 个版本</span>
                        {rec ? (
                          <span className="pill sm ok">
                            推荐：{(rec.sourceLabels ?? []).join(" / ")} · {rec.recommendReason || "较新版本"}
                          </span>
                        ) : (
                          <span className="tag">时间接近 · 请展开确认</span>
                        )}
                        <div className="spacer" />
                        {variants.length >= 2 && (
                          <button
                            type="button"
                            className="btn sm ghost"
                            disabled={busy}
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              void openSkillDiff(variants[0], variants[1]);
                            }}
                          >
                            <FileDiff size={13} />
                            对比差异
                          </button>
                        )}
                        {rec && (
                          <button
                            type="button"
                            className="btn sm primary"
                            disabled={busy}
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              void adoptItems([rec]);
                            }}
                          >
                            纳管推荐新版
                          </button>
                        )}
                      </summary>
                      <div className="skill-conflict-variants" style={{ padding: "10px 14px 14px" }}>
                        {variants.map((v, idx) => {
                          const k = rowKey(v);
                          const mode = adoptModeMap[k] ?? "keep";
                          const draft = aliasDrafts[k] ?? `${name}-v${idx + 1}`;
                          return (
                            <div key={k} className={`skill-variant-box${v.recommended ? " is-recommended" : ""}`}>
                              <div className="hstack" style={{ justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                                <div className="hstack" style={{ gap: 6, flexWrap: "wrap" }}>
                                  {v.recommended ? (
                                    <span className="pill sm ok">推荐 · {v.recommendReason || "较新"}</span>
                                  ) : (
                                    <span className="tag">旧版 / 备选</span>
                                  )}
                                  {v.version && <span className="tag">v{v.version.replace(/^v/i, "")}</span>}
                                  {(v.sourceLabels ?? []).map((lbl) => (
                                    <span key={lbl} className="tag on">
                                      {lbl}
                                    </span>
                                  ))}
                                  <code>{v.sha256.slice(0, 12)}</code>
                                </div>
                                <small className="dim num">
                                  {v.files ?? 1} 文件 · {v.bundleBytes ? fmtBytes(v.bundleBytes) : "—"} · {v.updatedAt ? relTime(v.updatedAt) : ""}
                                </small>
                              </div>
                              <p className="skill-variant-desc">{v.description || "无描述"}</p>
                              <code className="skill-variant-path truncate">{v.sources[0]?.path}</code>
                              <div className="skill-variant-actions">
                                <select
                                  className="input"
                                  style={{ height: 30, width: "auto", minWidth: 165, fontSize: 12, padding: "0 8px" }}
                                  aria-label={`选择 ${name} 纳管方式`}
                                  value={mode}
                                  onChange={(e) => setAdoptModeMap((prev) => ({ ...prev, [k]: e.target.value }))}
                                >
                                  <option value="keep">保留原名「{name}」</option>
                                  <option value="alias">改名另存到托管仓…</option>
                                </select>
                                {mode === "alias" && (
                                  <input
                                    className="input"
                                    style={{ height: 30, width: 150, fontSize: 12 }}
                                    aria-label={`改名纳管 ${name}`}
                                    value={draft}
                                    onChange={(e) => setAliasDrafts((prev) => ({ ...prev, [k]: e.target.value }))}
                                  />
                                )}
                                <button
                                  type="button"
                                  className={`btn sm ${v.recommended ? "primary" : ""}`}
                                  disabled={busy || (mode === "alias" && !draft.trim())}
                                  onClick={() => void adoptItems([mode === "alias" ? { ...v, aliasName: draft.trim() } : v])}
                                >
                                  纳管此版
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </details>
                  );
                })}
              </div>
            </section>
          )}

          <section className="card skill-discover-card">
            <div className="card-head" style={{ flexWrap: "wrap", gap: 10 }}>
              <div className="card-title">
                <Sparkles size={16} />
                扫描结果（同内容按 SHA-256 自动合并 · 支持 Shift 连选）
              </div>
              <button
                className="btn primary sm"
                disabled={busy || selectedRows.length === 0}
                onClick={() => void adoptItems(selectedRows)}
              >
                <UploadCloud size={14} />
                纳管所选 ({selectedRows.length})
              </button>
            </div>

            {rows.length > 0 && (
              <div className="skill-batch-bar">
                <label className="hstack" style={{ gap: 7, cursor: "pointer", fontSize: 12.5, fontWeight: 600 }}>
                  <input
                    ref={masterCheckRef}
                    type="checkbox"
                    checked={allFilteredChecked}
                    onChange={(e) => selectAllFiltered(e.target.checked)}
                  />
                  {allFilteredChecked ? `取消全选 (${filteredDiscoverRows.length})` : `全选当前 (${filteredDiscoverRows.length})`}
                </label>
                <button type="button" className="btn sm ghost" onClick={invertFilteredSelection}>
                  反选
                </button>
                <button type="button" className="btn sm ghost" onClick={selectOnlyUnmanaged}>
                  只选未纳管
                </button>
                {conflictGroups.length > 0 && (
                  <button type="button" className="btn sm ghost" onClick={selectRecommendedVersionsOnly}>
                    只选推荐新版
                  </button>
                )}
                <select
                  className="input"
                  aria-label="按来源筛选"
                  value={sourceFilter}
                  onChange={(e) => setSourceFilter(e.target.value)}
                  style={{ height: 30, width: "auto", minWidth: 125, fontSize: 12, padding: "0 8px", marginLeft: "auto" }}
                >
                  <option value="">全部来源 ({rows.length})</option>
                  {sourceOptions.map((src) => (
                    <option key={src} value={src}>
                      {src}
                    </option>
                  ))}
                </select>
                <div className="studio-input" style={{ minWidth: 200, height: 30 }}>
                  <Search size={14} />
                  <input
                    type="search"
                    aria-label="搜索扫描结果"
                    placeholder="搜索 Skill 名称或描述…"
                    value={discoverQuery}
                    onChange={(e) => setDiscoverQuery(e.target.value)}
                  />
                  {discoverQuery && (
                    <button type="button" aria-label="清除搜索" onClick={() => setDiscoverQuery("")}>
                      <X size={13} />
                    </button>
                  )}
                </div>
              </div>
            )}

            {rows.length === 0 ? (
              <div className="desk-empty">
                <FolderSearch />
                <h2>还没有扫描记录</h2>
                <small>点击顶部「扫描本机 Agent Skills」或任一盘符，只读检索本机所有 SKILL.md。</small>
              </div>
            ) : filteredDiscoverRows.length === 0 ? (
              <div className="desk-empty">
                <h2>没有匹配当前筛选条件的 Skill</h2>
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => {
                    setDiscoverQuery("");
                    setSourceFilter("");
                  }}
                >
                  重置筛选
                </button>
              </div>
            ) : (
              <div className="skill-discover-list">
                {filteredDiscoverRows.map((r, idx) => {
                  const k = rowKey(r);
                  const isChecked = Boolean(selected[k]);
                  const alreadyManaged = catalog.some((c) => c.sha256 === r.sha256);
                  return (
                    <div
                      key={k}
                      className={`skill-discover-row${r.conflict ? " is-conflict" : ""}${isChecked ? " is-selected" : ""}`}
                      onClick={(e) => {
                        if ((e.target as HTMLElement).tagName.toLowerCase() === "input") return;
                        handleDiscoverRowToggle(idx, r, !isChecked, e.shiftKey);
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          const shift = (e.nativeEvent as MouseEvent).shiftKey;
                          handleDiscoverRowToggle(idx, r, e.target.checked, Boolean(shift));
                        }}
                      />
                      <div className="skill-discover-body">
                        <div className="hstack" style={{ gap: 8, flexWrap: "wrap" }}>
                          <strong>{r.name}</strong>
                          {r.version && <span className="tag">v{r.version.replace(/^v/i, "")}</span>}
                          {r.conflict ? (
                            r.recommended ? (
                              <span className="pill sm ok">同名异版 · 推荐新版</span>
                            ) : (
                              <span className="pill sm warn">同名异版 · 旧版/备选</span>
                            )
                          ) : r.sources.length > 1 ? (
                            <span className="pill sm ok">已去重 · 合并 {r.sources.length} 份同源</span>
                          ) : (
                            <span className="pill sm ok">唯一版本</span>
                          )}
                          {alreadyManaged && <span className="tag on">已在托管仓</span>}
                          {(r.sourceLabels ?? []).map((lbl) => (
                            <span key={lbl} className="tag">
                              {lbl}
                            </span>
                          ))}
                        </div>
                        <small>{r.description || "无描述"}</small>
                        <div className="skill-discover-meta">
                          <code>SHA {r.sha256.slice(0, 12)}</code>
                          <span>{r.files ?? 1} 个文件 · {r.bundleBytes ? fmtBytes(r.bundleBytes) : "—"}</span>
                          {r.updatedAt && <span>更新于 {relTime(r.updatedAt)}</span>}
                          <span className="truncate">{r.sources[0]?.path}</span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {selectedRows.length > 0 && (
              <div className="skill-sticky-footer">
                <span>
                  已选 <b>{selectedRows.length}</b> 组 Skill
                  {selectedRows.some((r) => r.conflict) && (
                    <small className="dim" style={{ marginLeft: 8 }}>
                      （含同名异版项，将自动使用所选版本）
                    </small>
                  )}
                </span>
                <div className="hstack" style={{ gap: 8 }}>
                  <button type="button" className="btn sm ghost" disabled={busy} onClick={() => setSelected({})}>
                    清空已选
                  </button>
                  <button type="button" className="btn primary sm" disabled={busy} onClick={() => void adoptItems(selectedRows)}>
                    <UploadCloud size={14} />
                    一键纳管所选 ({selectedRows.length})
                  </button>
                </div>
              </div>
            )}
          </section>
        </>
      )}

      {/* Tab 3: Cross-Agent MCP Server Sync */}
      {activeTab === "mcp" && (
        <>
        <KivoLocalMcpCard onAfterApply={() => void refreshMcp()} />
        <section className="card skill-matrix-card">
          <div className="card-head">
            <div className="card-title">
              <Plug size={16} />
              MCP 服务跨 Agent 一键互通（自动脱敏展示 · 写入前独立备份）
            </div>
            <div className="hstack" style={{ gap: 8 }}>
              <button type="button" className="btn sm ghost" disabled={busy} onClick={() => void refreshMcp()}>
                <RefreshCw size={13} />
                重新扫描
              </button>
              {mcpState.hasLastBackup && (
                <button type="button" className="btn sm ghost" disabled={busy} onClick={() => void rollbackMcpSync()}>
                  <RotateCcw size={13} />
                  回滚上次 MCP 同步
                </button>
              )}
              <button
                type="button"
                className="btn primary sm"
                disabled={busy || mcpState.servers.length === 0}
                onClick={() => void generateMcpPlan()}
              >
                生成 MCP 同步预览
              </button>
            </div>
          </div>

          {mcpState.servers.length === 0 ? (
            <div className="desk-empty">
              <Plug />
              <h2>暂未在本机配置文件中发现 MCP 服务</h2>
              <small>已检测 ~/.claude.json、~/.gemini/antigravity/mcp_config.json、~/.cursor/mcp.json 与 ~/.workbuddy/mcp.json。</small>
            </div>
          ) : (
            <div className="skill-matrix-wrap">
              <table className="skill-matrix-table">
                <thead>
                  <tr>
                    <th className="col-skill">MCP 服务名 · 启动命令 / 地址</th>
                    <th className="col-meta">协议与环境变量</th>
                    {MCP_AGENTS.map((a) => (
                      <th key={a} className="col-agent" title={agentMeta(a).name}>
                        <div className="agent-col-head">
                          <AgentIcon type={a} size={18} />
                          <span>{agentMeta(a).short}</span>
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {mcpState.servers.map((srv) => (
                    <tr key={srv.name}>
                      <td className="col-skill">
                        <div className="skill-cell-main">
                          <div className="hstack" style={{ gap: 8 }}>
                            <strong>{srv.name}</strong>
                            {srv.conflict && <span className="pill sm warn">各端参数略有差异</span>}
                          </div>
                          <code className="truncate" style={{ fontSize: 11.5, color: "var(--text-2)" }}>
                            {srv.commandOrUrl}
                          </code>
                        </div>
                      </td>
                      <td className="col-meta">
                        <span className="tag">{srv.transport}</span>
                        {srv.envPreview && (
                          <small className="dim" style={{ display: "block", marginTop: 4 }}>
                            {Object.entries(srv.envPreview)
                              .map(([k, v]) => `${k}=${v}`)
                              .join(" · ")}
                          </small>
                        )}
                      </td>
                      {MCP_AGENTS.map((a) => {
                        const checked = Boolean(mcpMatrix[cellKey(srv.name, a)]);
                        return (
                          <td key={a} className="col-agent">
                            <button
                              type="button"
                              className={`matrix-toggle${checked ? " on" : ""}`}
                              aria-pressed={checked}
                              disabled={busy}
                              onClick={() => {
                                setMcpPreview(null);
                                setMcpMatrix((prev) => ({
                                  ...prev,
                                  [cellKey(srv.name, a)]: !prev[cellKey(srv.name, a)],
                                }));
                              }}
                            >
                              {checked && <Check size={14} />}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {mcpPreview && (
            <div className="skill-plan-panel">
              <div className="skill-plan-head">
                <div>
                  <strong>MCP 配置变更预览</strong>
                  <small className="dim" style={{ marginLeft: 10 }}>
                    新增 {mcpPreview.summary.add} · 移除 {mcpPreview.summary.remove} · 原 JSON 配置文件其它字段完整保留
                  </small>
                </div>
                <div className="hstack" style={{ gap: 8 }}>
                  <button type="button" className="btn sm ghost" onClick={() => setMcpPreview(null)}>
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn primary sm"
                    disabled={busy || mcpPreview.changes.length === 0}
                    onClick={() => void applyMcpSync()}
                  >
                    确认同步 MCP ({mcpPreview.changes.length})
                  </button>
                </div>
              </div>
              {mcpPreview.changes.length > 0 && (
                <ul className="skill-plan-list">
                  {mcpPreview.changes.map((c, idx) => (
                    <li key={idx}>
                      <span className={`pill sm ${c.action === "add" ? "ok" : "err"}`}>
                        {c.action === "add" ? "新增" : "移除"}
                      </span>
                      <b>{c.server}</b>
                      <span className="tag">{c.agentLabel}</span>
                      <code>{c.display}</code>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>
        </>
      )}

      {/* Side-by-Side SKILL.md Diff Modal */}
      {diffModal && (
        <Dialog title={`对比同名异版 SKILL.md（共 ${diffModal.diffCount} 行差异）`} close={() => setDiffModal(null)}>
          <div className="hstack" style={{ justifyContent: "space-between", fontSize: 12, marginBottom: 8, gap: 12 }}>
            <span className="truncate" title={diffModal.leftPath}>
              <b>左：{diffModal.leftLabel || "版本 A"}</b> ({diffModal.leftTotalLines} 行)
            </span>
            <span className="truncate" title={diffModal.rightPath}>
              <b>右：{diffModal.rightLabel || "版本 B"}</b> ({diffModal.rightTotalLines} 行)
            </span>
          </div>
          <div className="skill-diff-scroll">
            <table className="skill-diff-table">
              <tbody>
                {diffModal.rows.map((r) => (
                  <tr key={r.line} className={r.same ? "" : "is-diff"}>
                    <td className="ln">{r.line}</td>
                    <td className="code">{r.left}</td>
                    <td className="code">{r.right}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="desk-actions" style={{ marginTop: 12 }}>
            <button type="button" className="btn primary sm" onClick={() => setDiffModal(null)}>
              关闭对比
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
