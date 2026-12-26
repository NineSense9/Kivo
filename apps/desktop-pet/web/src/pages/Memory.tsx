import { useEffect, useMemo, useState } from "react";
import {
  Brain,
  Check,
  Cloud,
  Edit3,
  MessageSquareText,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { Head, MoreMenu } from "../components/Desk";
import { desktop } from "../lib/desktop";
import { relTime } from "../lib/format";
import { useKivo } from "../lib/store";
import {
  MEMORY_CATEGORIES,
  mergeMemoryDocument,
  sanitizeDocument,
  type MemoryDocument,
  type MemoryEntry,
} from "../../../../../packages/protocol/src/memory";

const DEMO_MEMORY: MemoryDocument = {
  version: 5,
  updatedAt: Date.now() - 12 * 60_000,
  anchor:
    "PC 全能力优先打磨，手机端最后收官。Kivo 定位是多机多 Agent 总管，不直接替用户写代码；交付前必须经单测、双节点与深浅主题截图核验。",
  entries: [
    {
      id: "demo-1",
      category: "操作习惯与工作流",
      text: "默认保留同一条长期陪伴主对话流；长任务完成后先给精炼结论和可点击文件路径，不堆砌冗长过程。",
      enabled: true,
      version: 2,
      updatedAt: Date.now() - 40 * 60_000,
    },
    {
      id: "demo-2",
      category: "文档与代码规范",
      text: "毕业设计与实验报告表格统一使用标准三线表规范，每次实验保留红测与复测原始记录。",
      enabled: true,
      version: 3,
      updatedAt: Date.now() - 95 * 60_000,
    },
    {
      id: "demo-3",
      category: "常用设备与 Agent 分工",
      text: "主力台式机（WIN-0U9MBD4ERIP）负责重编译与实验回归，笔记本 Theresa 负责便携巡检与远程验收。",
      enabled: true,
      version: 2,
      updatedAt: Date.now() - 3 * 3600_000,
    },
    {
      id: "demo-4",
      category: "偏好与禁忌",
      text: "Kivo 自有界面与字体预设名严禁出现第三方产品品牌名称；绝不向本机安装包捆绑低质臃肿本地语音模型。",
      enabled: true,
      version: 2,
      updatedAt: Date.now() - 5 * 3600_000,
    },
  ],
};

const EMPTY_DOC: MemoryDocument = { version: 0, updatedAt: 0, anchor: "", entries: [] };
const LOCAL_KEY = "kivo.memory.local.v1";

function loadBrowserMemory(): MemoryDocument {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    if (raw) return sanitizeDocument(JSON.parse(raw));
  } catch {
    /* ignore */
  }
  return EMPTY_DOC;
}

function saveBrowserMemory(doc: MemoryDocument) {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(doc));
  } catch {
    /* ignore */
  }
}

function createEntry(category: string): MemoryEntry {
  return {
    id: crypto.randomUUID(),
    category,
    text: "",
    enabled: true,
    version: 1,
    updatedAt: Date.now(),
  };
}

export function Memory({
  navigate,
  embedded = false,
  onClose,
}: {
  navigate?: (path: string) => void;
  embedded?: boolean;
  onClose?: () => void;
}) {
  const { settings, link, isDemo, cloudMemory } = useKivo();
  const [doc, setDoc] = useState<MemoryDocument>(() => (isDemo ? DEMO_MEMORY : loadBrowserMemory()));
  const [filter, setFilter] = useState<string>("全部");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [syncState, setSyncState] = useState<"本机" | "同步中" | "已同步" | "离线">(() =>
    isDemo ? "已同步" : link.cloud === "online" ? "已同步" : "本机",
  );
  const [candidates, setCandidates] = useState<MemoryEntry[]>([]);
  const [ignoreTestBanner, setIgnoreTestBanner] = useState(
    () => localStorage.getItem("kivo.memory.ignoreTestHint") === "1",
  );

  async function pullAndMerge(manual = false) {
    if (isDemo) {
      if (manual) setMessage("演示模式下已展示跨设备合并后的长期备忘录");
      return;
    }
    setBusy(true);
    try {
      const localRaw = desktop?.memory ? ((await desktop.memory("get")) as MemoryDocument | undefined) : loadBrowserMemory();
      let merged = sanitizeDocument(localRaw ?? EMPTY_DOC);

      if (link.cloud === "online" && settings.cloudToken) {
        setSyncState("同步中");
        try {
          const res = await fetch(`${settings.cloudUrl.replace(/\/+$/, "")}/api/cluster`, {
            headers: { Authorization: `Bearer ${settings.cloudToken}` },
          });
          const snap = await res.json();
          if (snap?.preferences?.memory) {
            merged = mergeMemoryDocument(merged, snap.preferences.memory);
          }
          setSyncState("已同步");
        } catch {
          setSyncState("离线");
        }
      } else if (cloudMemory) {
        merged = mergeMemoryDocument(merged, cloudMemory);
      } else {
        setSyncState("本机");
      }

      setDoc(merged);
      setDirty(false);
      saveBrowserMemory(merged);
      if (desktop?.memory) await desktop.memory("save", merged);
      if (manual) {
        const liveCount = merged.entries.filter((e) => !e.deleted).length;
        setMessage(`已从控制面拉取并按版本号合并备忘录（v${merged.version} · ${liveCount} 条）`);
      }
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void pullAndMerge(false);
    try {
      const raw = sessionStorage.getItem("kivo.memory.candidate");
      if (raw) {
        const parsed = JSON.parse(raw);
        setCandidates(Array.isArray(parsed) ? parsed : [parsed]);
        sessionStorage.removeItem("kivo.memory.candidate");
      }
    } catch {
      /* ignore */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link.cloud, settings.cloudUrl, settings.cloudToken, isDemo]);

  // Real-time merge when another paired device updates memory over WebSocket
  useEffect(() => {
    if (isDemo || !cloudMemory || dirty) return;
    setDoc((prev) => {
      const merged = mergeMemoryDocument(prev, cloudMemory);
      if (merged.version === prev.version && JSON.stringify(merged.entries) === JSON.stringify(prev.entries) && merged.anchor === prev.anchor) {
        return prev;
      }
      saveBrowserMemory(merged);
      void desktop?.memory?.("save", merged);
      setSyncState("已同步");
      return merged;
    });
  }, [cloudMemory, isDemo, dirty]);

  const activeEntries = useMemo(() => doc.entries.filter((e) => !e.deleted), [doc.entries]);
  const suspectedTestEntries = useMemo(
    () => activeEntries.filter((e) => /^(?:R\d{2,3}[A-Z]?\s|TEST[-_:\s])/i.test(e.text.trim())),
    [activeEntries],
  );
  const visible = useMemo(
    () => activeEntries.filter((e) => filter === "全部" || e.category === filter),
    [activeEntries, filter],
  );
  const enabledCount = useMemo(() => activeEntries.filter((e) => e.enabled).length, [activeEntries]);

  function updateEntry(id: string, patch: Partial<MemoryEntry>) {
    setDirty(true);
    setDoc((prev) => ({
      ...prev,
      entries: prev.entries.map((e) =>
        e.id === id ? { ...e, ...patch, version: (e.version || 0) + 1, updatedAt: Date.now() } : e,
      ),
    }));
  }

  function removeEntry(id: string) {
    setDirty(true);
    const now = Date.now();
    setDoc((prev) => ({
      ...prev,
      entries: prev.entries.flatMap((e) => {
        if (e.id !== id) return [e];
        // Unsaved brand-new blank entry can be dropped cleanly; synced/persisted entries emit a tombstone
        if (!e.text.trim() && (e.version || 0) <= 1) return [];
        return [
          {
            ...e,
            text: "",
            enabled: false,
            deleted: true,
            deletedAt: now,
            version: (e.version || 0) + 1,
            updatedAt: now,
          },
        ];
      }),
    }));
  }

  function addBlankEntry() {
    setDirty(true);
    const cat = filter === "全部" ? MEMORY_CATEGORIES[0] : filter;
    setDoc((prev) => ({
      ...prev,
      entries: [createEntry(cat), ...prev.entries],
    }));
  }

  function acceptCandidate(item: MemoryEntry) {
    setDirty(true);
    setDoc((prev) => ({
      ...prev,
      entries: [{ ...item, id: crypto.randomUUID(), version: 1, updatedAt: Date.now() }, ...prev.entries],
    }));
    setCandidates((list) => list.filter((x) => x.id !== item.id));
    setMessage("已加入编辑区，点击「保存并同步」即可写入本地并同步至所有配对设备");
  }

  async function cleanSuspectedTestEntries() {
    if (suspectedTestEntries.length === 0) return;
    const ids = new Set(suspectedTestEntries.map((e) => e.id));
    const now = Date.now();
    const cleanedDoc = sanitizeDocument({
      ...doc,
      version: (doc.version || 0) + 1,
      updatedAt: now,
      entries: doc.entries.map((e) =>
        ids.has(e.id)
          ? {
              ...e,
              text: "",
              enabled: false,
              deleted: true,
              deletedAt: now,
              version: (e.version || 0) + 1,
              updatedAt: now,
            }
          : e,
      ),
    });
    setBusy(true);
    try {
      const saved = !isDemo && desktop?.memory ? ((await desktop.memory("save", cleanedDoc)) as MemoryDocument) : cleanedDoc;
      saveBrowserMemory(saved);
      let finalDoc = saved;
      if (!isDemo && link.cloud === "online" && settings.cloudToken) {
        const res = await fetch(`${settings.cloudUrl.replace(/\/+$/, "")}/api/preferences`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${settings.cloudToken}` },
          body: JSON.stringify({ memory: saved }),
        });
        if (res.ok) {
          const data = await res.json();
          if (data?.memory) {
            finalDoc = mergeMemoryDocument(saved, data.memory);
            saveBrowserMemory(finalDoc);
            if (desktop?.memory) await desktop.memory("save", finalDoc);
          }
          setSyncState("已同步");
        }
      }
      setDoc(finalDoc);
      setDirty(false);
      setMessage(`已墓碑清理 ${ids.size} 条历史验收测试记录并同步至所有关联设备（不会复活）`);
    } finally {
      setBusy(false);
    }
  }

  async function saveAll() {
    setBusy(true);
    setSyncState("同步中");
    try {
      const now = Date.now();
      const next = sanitizeDocument({
        ...doc,
        version: (doc.version || 0) + 1,
        updatedAt: now,
      });
      if (isDemo) {
        setDoc(next);
        setDirty(false);
        setSyncState("已同步");
        setMessage("已保存备忘录（演示），敏感凭证已自动拦截");
        return;
      }
      const saved = desktop?.memory ? ((await desktop.memory("save", next)) as MemoryDocument) : next;
      saveBrowserMemory(saved);
      let finalDoc = saved;

      if (link.cloud === "online" && settings.cloudToken) {
        const res = await fetch(`${settings.cloudUrl.replace(/\/+$/, "")}/api/preferences`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${settings.cloudToken}`,
          },
          body: JSON.stringify({ memory: saved }),
        });
        if (res.ok) {
          const data = await res.json();
          if (data?.memory) {
            finalDoc = mergeMemoryDocument(saved, data.memory);
            saveBrowserMemory(finalDoc);
            if (desktop?.memory) await desktop.memory("save", finalDoc);
          }
          setSyncState("已同步");
        } else {
          setSyncState("离线");
        }
      } else {
        setSyncState("本机");
      }

      setDoc(finalDoc);
      setDirty(false);
      setMessage("备忘录已保存并按版本号安全合并；切换任何底层大模型 API 均不会丢失记忆");
    } catch (error) {
      setSyncState("离线");
      setMessage(error instanceof Error ? error.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={embedded ? "workdesk memory-page memory-embedded" : "page-inner workdesk memory-page"}>
      <Head title="用户备忘录">
        <span className={`pill sm ${syncState === "已同步" ? "ok" : syncState === "离线" ? "warn" : "run"}`}>
          <Cloud size={13} />
          {syncState}
        </span>
        <button className="btn primary sm" disabled={busy} onClick={() => void saveAll()}>
          <Save size={14} />
          {dirty ? "保存并同步 *" : "保存并同步"}
        </button>
        <MoreMenu
          items={[
            {
              label: "添加新记忆条目",
              icon: <Plus size={14} />,
              onClick: addBlankEntry,
            },
            {
              label: "立即与关联设备同步",
              icon: <RefreshCw size={14} />,
              disabled: busy,
              onClick: () => void pullAndMerge(true),
            },
            ...(!embedded && navigate
              ? [
                  {
                    label: "返回主对话",
                    icon: <MessageSquareText size={14} />,
                    onClick: () => navigate("/chat"),
                  },
                ]
              : []),
            ...(embedded && navigate
              ? [
                  {
                    label: "全屏管理备忘录",
                    icon: <Brain size={14} />,
                    onClick: () => {
                      onClose?.();
                      navigate("/memory");
                    },
                  },
                ]
              : []),
          ]}
        />
        {embedded && onClose && (
          <button type="button" className="btn sm ghost" aria-label="收起备忘录抽屉" onClick={onClose}>
            <X size={15} />
          </button>
        )}
      </Head>

      <div className="desk-meta">
        长期记忆独立存储在 Kivo 本机并通过控制面在关联设备间按版本合并同步；更换任何底层大模型 API 都不会失忆。
        <span style={{ marginLeft: 8 }}>
          <ShieldCheck size={13} style={{ verticalAlign: "-2px", marginRight: 3 }} />
          API Key / Token / 密码会在本地与控制面双重拦截脱敏。
        </span>
      </div>

      {message && (
        <p role="status" className="banner info">
          {message}
        </p>
      )}

      {!isDemo && !ignoreTestBanner && suspectedTestEntries.length > 0 && (
        <div className="banner" role="region" aria-label="测试数据清理提醒" style={{ marginBottom: 14 }}>
          <Trash2 size={15} />
          <span className="grow">
            检测到 <b>{suspectedTestEntries.length}</b> 条疑似历史验收测试记录（如「
            {suspectedTestEntries[0].text.trim().slice(0, 24)}…」），可一键墓碑删除并跨设备同步清除。
          </span>
          <button
            type="button"
            className="btn sm ghost"
            onClick={() => {
              setIgnoreTestBanner(true);
              localStorage.setItem("kivo.memory.ignoreTestHint", "1");
            }}
          >
            保留不提示
          </button>
          <button type="button" className="btn primary sm" disabled={busy} onClick={() => void cleanSuspectedTestEntries()}>
            一键清理并同步
          </button>
        </div>
      )}

      {candidates.length > 0 && (
        <section className="card memory-candidate-box">
          <div className="card-head">
            <div className="card-title">
              <Brain size={15} />
              从主对话提炼出 {candidates.length} 条候选记忆
            </div>
            <button className="btn sm ghost" onClick={() => setCandidates([])}>
              全部忽略
            </button>
          </div>
          <div className="memory-candidate-list">
            {candidates.map((c) => (
              <div key={c.id} className="memory-candidate-item">
                <div>
                  <span className="tag on">{c.category}</span>
                  <p>{c.text}</p>
                </div>
                <div className="hstack" style={{ gap: 6 }}>
                  <button className="btn primary sm" onClick={() => acceptCandidate(c)}>
                    <Check size={13} />
                    采纳
                  </button>
                  <button className="btn ghost sm" onClick={() => setCandidates((list) => list.filter((x) => x.id !== c.id))}>
                    忽略
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="card memory-anchor-card">
        <div className="card-head">
          <div className="card-title">
            <Brain size={16} />
            长期陪伴锚点
          </div>
          <span className="card-sub num">
            v{doc.version} · 已启用 {enabledCount}/{activeEntries.length} 条 · {doc.updatedAt ? `更新于 ${relTime(new Date(doc.updatedAt).toISOString())}` : "尚未保存"}
          </span>
        </div>
        <div style={{ padding: "12px 18px 16px" }}>
          <textarea
            className="textarea"
            rows={3}
            value={doc.anchor || ""}
            onChange={(e) => {
              setDirty(true);
              setDoc((d) => ({ ...d, anchor: e.target.value }));
            }}
            placeholder="记录你的长期主线目标、工作节奏与整体约束，每次进入主对话自动作为背景上下文…"
          />
        </div>
      </section>

      <div className="memory-filters">
        {["全部", ...MEMORY_CATEGORIES].map((cat) => {
          const count = cat === "全部" ? activeEntries.length : activeEntries.filter((e) => e.category === cat).length;
          return (
            <button key={cat} className={filter === cat ? "on" : ""} onClick={() => setFilter(cat)}>
              <span>{cat}</span>
              <small className="num">{count}</small>
            </button>
          );
        })}
      </div>

      {visible.length === 0 ? (
        <div className="card desk-empty">
          <Brain />
          <h2>当前分类暂无备忘录条目</h2>
          <small>点击右上角「添加条目」，或在「对话与呼叫」中直接点击「提炼进备忘录」。</small>
        </div>
      ) : (
        <div className="memory-list">
          {visible.map((entry) => (
            <article key={entry.id} className={`card memory-item${entry.enabled ? "" : " is-off"}`}>
              <div className="memory-item-top">
                <select
                  className="select memory-cat-select"
                  aria-label="备忘录分类"
                  value={entry.category}
                  onChange={(e) => updateEntry(entry.id, { category: e.target.value })}
                >
                  {MEMORY_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <span className={`pill sm ${entry.enabled ? "ok" : "muted"}`}>
                  <Edit3 size={11} />
                  {entry.enabled ? "注入主对话" : "已停用"}
                </span>
                <span className="dim num" style={{ fontSize: 11.5, marginLeft: "auto" }}>
                  v{entry.version || 1}
                </span>
                <button
                  type="button"
                  className={`switch${entry.enabled ? " on" : ""}`}
                  aria-label={`启用备忘录条目 ${entry.category}`}
                  aria-pressed={entry.enabled}
                  onClick={() => updateEntry(entry.id, { enabled: !entry.enabled })}
                />
                <button
                  type="button"
                  className="btn icon sm ghost"
                  aria-label="删除备忘录条目"
                  onClick={() => removeEntry(entry.id)}
                >
                  <Trash2 size={14} />
                </button>
              </div>
              <textarea
                className="textarea memory-item-text"
                rows={2}
                value={entry.text}
                placeholder="写下你的工作习惯、文档规范、设备分工或明确禁忌…"
                onChange={(e) => updateEntry(entry.id, { text: e.target.value })}
              />
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
