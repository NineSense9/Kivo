import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  FolderSearch,
  HardDrive,
  Layers,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";
import { Head } from "../components/Desk";
import { AgentIcon } from "../components/ui";
import { agentMeta } from "../lib/agents";
import { desktop } from "../lib/desktop";
import { relTime } from "../lib/format";
import { useKivo } from "../lib/store";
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

const MATRIX_AGENTS: string[] = [
  "codex",
  "antigravity",
  "claude-code",
  "dsh",
  "cursor",
  "workbuddy",
];

const DEMO_DISCOVERED: SkillRow[] = [
  {
    name: "thesis-writing-spec",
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
  },
  {
    name: "code-review-strict",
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

function rowKey(row: SkillRow) {
  return `${row.name}\0${row.sha256}`;
}

function cellKey(skillName: string, agent: string) {
  return `${skillName}\0${agent}`;
}

export function Extensions({ groups }: StudioProps) {
  const { isDemo } = useKivo();
  const hasDesktopBridge = Boolean(desktop?.skills);
  const demoView = isDemo || !hasDesktopBridge;

  const [rows, setRows] = useState<SkillRow[]>(() => (demoView ? DEMO_DISCOVERED : []));
  const [catalog, setCatalog] = useState<SkillRow[]>(() => (demoView ? DEMO_MANAGED : []));
  const [drives, setDrives] = useState<string[]>(() => (demoView ? ["C:\\", "D:\\", "E:\\"] : []));
  const [matrix, setMatrix] = useState<Record<string, boolean>>(() => (demoView ? DEMO_MATRIX : {}));
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [aliasDrafts, setAliasDrafts] = useState<Record<string, string>>({});
  const [plan, setPlan] = useState<SyncPlan | null>(null);
  const [hasReceipt, setHasReceipt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [scanJob, setScanJob] = useState("");
  const [progress, setProgress] = useState<{ scannedDirs: number; discovered: number; stage: string; currentDir?: string } | null>(null);
  const [message, setMessage] = useState("");
  const [activeTab, setActiveTab] = useState<"matrix" | "discover">("matrix");

  const agents = useMemo(() => {
    const known = new Set<string>(MATRIX_AGENTS);
    for (const g of groups) {
      if (known.has(g.type)) continue;
    }
    return MATRIX_AGENTS;
  }, [groups]);

  async function refreshHub() {
    if (demoView) return;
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

  const agentCounts = useMemo(
    () =>
      agents.map((a) => ({
        agent: a,
        count: catalog.filter((s) => Boolean(matrix[cellKey(s.name, a)])).length,
      })),
    [agents, catalog, matrix],
  );

  async function runScan(customRoots?: string[], label?: string) {
    if (demoView) {
      setRows(DEMO_DISCOVERED);
      setActiveTab("discover");
      setMessage(`演示扫描完成（${label || "本机 Agent 目录"}）· 发现 ${DEMO_DISCOVERED.length} 组 Skill（含 1 组同名异版冲突）`);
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
      const conflicts = found.filter((x) => x.conflict).length;
      setMessage(
        `扫描完成 · 共发现 ${found.length} 组 Skill${conflicts ? `（含 ${conflicts} 条同名异版待确认）` : "，同内容副本已按 SHA-256 自动合并"}`,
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
    if (demoView) {
      const next = [...catalog];
      for (const item of items) {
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
      setMessage(`已完整复制 ${items.length} 组 Skill 到 Kivo 独立托管仓（演示），原目录未做任何改动`);
      return;
    }
    setBusy(true);
    try {
      const next = await desktop!.skills!("adopt", items);
      setCatalog(Array.isArray(next) ? next : catalog);
      setSelected({});
      await refreshHub();
      setActiveTab("matrix");
      setMessage(`已完整复制 ${items.length} 组 Skill（含附属脚本与参考资料）到 Kivo 独立托管仓，原 Agent 目录未改动`);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "纳管失败");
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
        统一扫描本机各 Agent 与自选磁盘中的 <code>SKILL.md</code>，按完整目录 SHA-256 去重合并，复制进 Kivo 独立托管仓（不改原目录），再通过多 Agent 矩阵预览并安全分发。
      </div>

      {/* KPI + Drive Quick Scan Bar */}
      <div className="skill-hub-toolbar card">
        <div className="skill-hub-kpis">
          <div>
            <small>Kivo 已纳管</small>
            <b className="num">{catalog.length}</b>
          </div>
          <div>
            <small>最近扫描发现</small>
            <b className="num">{rows.length}</b>
          </div>
          <div>
            <small>同名异版冲突</small>
            <b className={`num${conflictGroups.length ? " tone-warn" : ""}`}>{conflictGroups.length}</b>
          </div>
          <div>
            <small>已同步格位</small>
            <b className="num">{agentCounts.reduce((n, x) => n + x.count, 0)}</b>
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
        </button>
        <button className={activeTab === "discover" ? "on" : ""} onClick={() => setActiveTab("discover")}>
          <Sparkles size={14} />
          扫描发现与去重
          <span className="count">{rows.length}</span>
          {conflictGroups.length > 0 && <span className="pill sm err">冲突 {conflictGroups.length}</span>}
        </button>
      </div>

      {/* Tab 1: CC-Switch Multi-Agent Matrix */}
      {activeTab === "matrix" && (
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
              <small>先点击「扫描本机 Agent Skills」或「选择目录扫描」，去重后一键复制到 Kivo 独立托管仓。</small>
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
                  {catalog.map((s) => (
                    <tr key={s.name}>
                      <td className="col-skill">
                        <div className="skill-cell-main">
                          <strong>{s.name}</strong>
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
                  ))}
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
      )}

      {/* Tab 2: Discovery, Deduplication & Conflict Comparison */}
      {activeTab === "discover" && (
        <>
          {conflictGroups.length > 0 && (
            <section className="card skill-conflict-card">
              <div className="card-head">
                <div className="card-title" style={{ color: "var(--warn)" }}>
                  <AlertTriangle size={16} />
                  发现 {conflictGroups.length} 组「同名异版」冲突（不会静默覆盖，请人工比对）
                </div>
              </div>
              <div className="skill-conflict-list">
                {conflictGroups.map(([name, variants]) => (
                  <div key={name} className="skill-conflict-group">
                    <div className="skill-conflict-name">
                      <strong>{name}</strong>
                      <span className="pill sm warn">{variants.length} 个不同内容版本</span>
                    </div>
                    <div className="skill-conflict-variants">
                      {variants.map((v, idx) => {
                        const k = rowKey(v);
                        const draft = aliasDrafts[k] ?? `${name}-v${idx + 1}`;
                        return (
                          <div key={k} className="skill-variant-box">
                            <div className="hstack" style={{ justifyContent: "space-between", gap: 8 }}>
                              <div className="hstack" style={{ gap: 6, flexWrap: "wrap" }}>
                                {(v.sourceLabels ?? []).map((lbl) => (
                                  <span key={lbl} className="pill sm ok">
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
                            {v.preview && <blockquote className="skill-variant-preview">{v.preview}</blockquote>}
                            <code className="skill-variant-path truncate">{v.sources[0]?.path}</code>
                            <div className="skill-variant-actions">
                              <button className="btn sm primary" disabled={busy} onClick={() => void adoptItems([v])}>
                                按原名「{name}」纳管
                              </button>
                              <input
                                className="input"
                                style={{ height: 30, width: 150, fontSize: 12 }}
                                aria-label={`改名纳管 ${name}`}
                                value={draft}
                                onChange={(e) => setAliasDrafts((prev) => ({ ...prev, [k]: e.target.value }))}
                              />
                              <button
                                className="btn sm"
                                disabled={busy || !draft.trim()}
                                onClick={() => void adoptItems([{ ...v, aliasName: draft.trim() }])}
                              >
                                改名纳管
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="card skill-discover-card">
            <div className="card-head">
              <div className="card-title">
                <Sparkles size={16} />
                扫描结果（同内容按 SHA-256 自动合并来源）
              </div>
              <button
                className="btn primary sm"
                disabled={busy || !rows.some((r) => selected[rowKey(r)])}
                onClick={() => void adoptItems(rows.filter((r) => selected[rowKey(r)]))}
              >
                <UploadCloud size={14} />
                纳管所选 ({rows.filter((r) => selected[rowKey(r)]).length})
              </button>
            </div>
            {rows.length === 0 ? (
              <div className="desk-empty">
                <FolderSearch />
                <h2>还没有扫描记录</h2>
                <small>点击顶部「扫描本机 Agent Skills」或任一盘符，只读检索本机所有 SKILL.md。</small>
              </div>
            ) : (
              <div className="skill-discover-list">
                {rows.map((r) => {
                  const k = rowKey(r);
                  const alreadyManaged = catalog.some((c) => c.sha256 === r.sha256);
                  return (
                    <label key={k} className={`skill-discover-row${r.conflict ? " is-conflict" : ""}`}>
                      <input
                        type="checkbox"
                        checked={Boolean(selected[k])}
                        onChange={(e) => setSelected((prev) => ({ ...prev, [k]: e.target.checked }))}
                      />
                      <div className="skill-discover-body">
                        <div className="hstack" style={{ gap: 8, flexWrap: "wrap" }}>
                          <strong>{r.name}</strong>
                          {r.conflict ? (
                            <span className="pill sm err">同名异版</span>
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
                          <span className="truncate">{r.sources[0]?.path}</span>
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
