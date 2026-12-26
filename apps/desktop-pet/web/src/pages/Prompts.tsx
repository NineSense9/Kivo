import { useEffect, useMemo, useRef, useState } from "react";
import {
  mergePromptLibrary,
  sanitizePromptLibrary,
  sanitizePromptNote,
  type PromptLibraryDocument,
  type PromptNoteItem,
} from "../../../../../packages/protocol/src/memory";
import { TemplateBody, recipes } from "../components/Template";
import { fields } from "../lib/intents";
import { BookOpen, Braces, Cloud, CopyPlus, HardDrive, Pencil, Plus, Star, Trash2 } from "lucide-react";
import { Dialog, Find, Head } from "../components/Desk";
import { useKivo } from "../lib/store";
import { stored, transfer, type StudioProps, type Note } from "../lib/studio";

const DOC_STORAGE_KEY = "kivo.prompts.doc.v1";
const LEGACY_NOTES_KEY = "kivo.desk.notes";
const CATEGORY_PRESETS = ["文档规范", "学术写作", "代码审查", "工程调试"] as const;

function loadLocalPromptDoc(): PromptLibraryDocument {
  try {
    const raw = localStorage.getItem(DOC_STORAGE_KEY);
    if (raw) {
      const parsed = sanitizePromptLibrary(JSON.parse(raw) as PromptLibraryDocument);
      if (parsed.items.length > 0 || parsed.version > 0) return parsed;
    }
  } catch {
    /* fall through to legacy migration */
  }
  const legacy = stored<Note>("notes");
  if (!legacy.length) return { version: 0, updatedAt: 0, items: [] };
  const now = Date.now();
  const migrated = sanitizePromptLibrary({
    version: 1,
    updatedAt: now,
    items: legacy.map((n, idx) => ({
      id: n.id || crypto.randomUUID(),
      title: n.title,
      body: n.body,
      category: n.category,
      star: n.star,
      version: 1,
      updatedAt: now - idx,
    })),
  });
  try {
    localStorage.setItem(DOC_STORAGE_KEY, JSON.stringify(migrated));
  } catch {
    /* ignore */
  }
  return migrated;
}

function persistLocalPromptDoc(doc: PromptLibraryDocument): boolean {
  try {
    localStorage.setItem(DOC_STORAGE_KEY, JSON.stringify(doc));
    const activeNotes: Note[] = doc.items
      .filter((x) => !x.deleted)
      .map((x) => ({
        id: x.id,
        title: x.title,
        body: x.body,
        ...(x.category ? { category: x.category } : {}),
        ...(x.star ? { star: true } : {}),
      }));
    localStorage.setItem(LEGACY_NOTES_KEY, JSON.stringify(activeNotes));
    return true;
  } catch {
    return false;
  }
}

function docFingerprint(doc?: PromptLibraryDocument): string {
  if (!doc) return "";
  return JSON.stringify(
    doc.items.map((x) => [x.id, x.version, x.updatedAt, Boolean(x.deleted), Boolean(x.star), x.category ?? "", x.title, x.body.length]),
  );
}

const blank = (): Note => ({ id: crypto.randomUUID(), title: "", body: "", category: "文档规范" });

export function Editor({
  note,
  close,
  onSave,
}: {
  note: Note;
  close: () => void;
  onSave: (n: Note) => boolean;
}) {
  const [v, set] = useState(note);
  const [failed, warn] = useState(false);
  return (
    <Dialog title="保存到提示词库" close={close}>
      <label>
        提示词名称
        <input
          className="input"
          aria-label="提示词名称"
          maxLength={80}
          placeholder="例如：毕设文档与排版规范"
          value={v.title}
          onChange={(e) => set({ ...v, title: e.target.value })}
        />
      </label>
      <label>
        分类标签
        <input
          className="input"
          maxLength={18}
          value={v.category || ""}
          placeholder="例如 文档规范、工程、学术写作"
          onChange={(e) => set({ ...v, category: e.target.value })}
        />
        <div className="hstack" style={{ gap: 6, flexWrap: "wrap", marginTop: 6 }}>
          {CATEGORY_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              className={`btn sm${v.category === preset ? " primary" : " ghost"}`}
              style={{ height: 24, padding: "0 9px", fontSize: 11.5 }}
              onClick={() => set({ ...v, category: preset })}
            >
              {preset}
            </button>
          ))}
        </div>
      </label>
      <label>
        提示词正文
        <textarea
          className="input"
          aria-label="提示词正文"
          rows={7}
          placeholder="输入可复用的规范或指令，支持用 {{变量名}} 预留填空项…"
          value={v.body}
          onChange={(e) => set({ ...v, body: e.target.value })}
        />
      </label>
      {failed && <small role="alert">无法保存，请检查本机可用存储空间。</small>}
      <small>用 {"{{项目}}"} 添加待填写变量，重复出现只需填写一次。</small>
      <br />
      <small>关联设备在线时自动跨机合并同步，形如 API Key / Token 的敏感凭据会自动过滤。</small>
      <div className="desk-actions">
        <button className="btn" onClick={close}>
          取消
        </button>
        <button
          className="btn primary"
          disabled={!v.title.trim() || !v.body.trim()}
          onClick={() => {
            if (onSave({ ...v, title: v.title.trim(), category: v.category?.trim() || undefined })) close();
            else warn(true);
          }}
        >
          保存提示词
        </button>
      </div>
    </Dialog>
  );
}

export function Prompts({ navigate }: StudioProps) {
  const { cloudPrompts, link, settings, isDemo } = useKivo();
  const [doc, setDoc] = useState<PromptLibraryDocument>(() => loadLocalPromptDoc());
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<Note>();
  const [del, setDel] = useState<PromptNoteItem>();
  const [q, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [picked, setPicked] = useState("");
  const [builtIn, setBuiltIn] = useState(false);
  const syncingRef = useRef(false);
  const lastPushedFp = useRef("");

  const pushToCloud = async (nextDoc: PromptLibraryDocument) => {
    if (isDemo || link.cloud !== "online") return;
    const fp = docFingerprint(nextDoc);
    if (fp === lastPushedFp.current || syncingRef.current) return;
    syncingRef.current = true;
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (settings.cloudToken.trim()) headers.Authorization = `Bearer ${settings.cloudToken.trim()}`;
      const res = await fetch(`${settings.cloudUrl.replace(/\/+$/, "")}/api/preferences`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ prompts: nextDoc }),
      });
      if (res.ok) {
        const body = (await res.json().catch(() => ({}))) as { prompts?: PromptLibraryDocument };
        if (body.prompts) {
          const merged = mergePromptLibrary(nextDoc, body.prompts);
          lastPushedFp.current = docFingerprint(merged);
          persistLocalPromptDoc(merged);
          setDoc(merged);
        } else {
          lastPushedFp.current = fp;
        }
      }
    } catch {
      /* Offline edits remain safely persisted in localStorage and auto-merge on reconnect */
    } finally {
      syncingRef.current = false;
    }
  };

  useEffect(() => {
    if (isDemo || link.cloud !== "online") return;
    if (!cloudPrompts) {
      if (doc.items.length > 0) void pushToCloud(doc);
      return;
    }
    const merged = mergePromptLibrary(doc, cloudPrompts);
    const localFp = docFingerprint(doc);
    const cloudFp = docFingerprint(cloudPrompts);
    const mergedFp = docFingerprint(merged);
    if (mergedFp !== localFp) {
      persistLocalPromptDoc(merged);
      setDoc(merged);
    }
    if (mergedFp !== cloudFp) {
      void pushToCloud(merged);
    } else {
      lastPushedFp.current = mergedFp;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cloudPrompts, link.cloud, isDemo]);

  const applyDocChange = (mutator: (prev: PromptLibraryDocument) => PromptLibraryDocument): boolean => {
    const next = sanitizePromptLibrary(mutator(doc));
    if (!persistLocalPromptDoc(next)) {
      setError("本机存储不可用或空间不足，修改未保存。");
      return false;
    }
    setError("");
    setDoc(next);
    void pushToCloud(next);
    return true;
  };

  const activeItems = useMemo(() => doc.items.filter((x) => !x.deleted), [doc.items]);
  const sourceList: Array<Note & { version?: number; updatedAt?: number }> = builtIn ? (recipes as Note[]) : activeItems;
  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const item of sourceList) {
      const c = item.category?.trim();
      if (c) set.add(c);
    }
    return [...set];
  }, [sourceList]);

  const activeCategory = categories.includes(categoryFilter) || categoryFilter === "__star__" ? categoryFilter : "";
  const showing = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return sourceList
      .filter((n) => {
        if (activeCategory === "__star__" && !n.star) return false;
        if (activeCategory && activeCategory !== "__star__" && (n.category || "") !== activeCategory) return false;
        if (!kw) return true;
        return `${n.title}\n${n.body}\n${n.category || ""}`.toLowerCase().includes(kw);
      })
      .sort((a, b) => Number(!!b.star) - Number(!!a.star));
  }, [sourceList, activeCategory, q]);

  const current = showing.find((n) => n.id === picked) ?? showing[0];
  const toggleBuiltIn = (on: boolean) => {
    setBuiltIn(on);
    setQuery("");
    setCategoryFilter("");
    setPicked("");
  };

  return (
    <div className="page-inner workdesk prompt-page">
      <Head title="提示词库">
        <button className="btn sm" onClick={() => navigate("/sessions")}>
          从会话中选取
        </button>
        <button className="btn primary" onClick={() => setEditing(blank())}>
          <Plus />
          新建提示词
        </button>
      </Head>
      <div className="desk-tools" style={{ flexWrap: "wrap", gap: 8 }}>
        <div className="fleet-filter">
          <button aria-pressed={!builtIn} onClick={() => toggleBuiltIn(false)}>
            我的提示词 ({activeItems.length})
          </button>
          <button aria-pressed={builtIn} onClick={() => toggleBuiltIn(true)}>
            精选模板 ({recipes.length})
          </button>
        </div>
        {(categories.length > 0 || (!builtIn && activeItems.some((x) => x.star))) && (
          <div className="fleet-filter" aria-label="按分类筛选">
            <button aria-pressed={activeCategory === ""} onClick={() => setCategoryFilter("")}>
              全部
            </button>
            {!builtIn && activeItems.some((x) => x.star) && (
              <button aria-pressed={activeCategory === "__star__"} onClick={() => setCategoryFilter("__star__")}>
                ★ 常用置顶
              </button>
            )}
            {categories.map((cat) => (
              <button key={cat} aria-pressed={activeCategory === cat} onClick={() => setCategoryFilter(cat)}>
                {cat}
              </button>
            ))}
          </div>
        )}
        <Find label="搜索提示词" value={q} set={setQuery} />
      </div>
      <div className="desk-meta hstack" style={{ gap: 8, flexWrap: "wrap" }}>
        {builtIn ? (
          <span>内置精选模板 · 填入变量后即可一键复制、发给 Kivo 对话或派发任务，点「另存到我的库」可自由定制</span>
        ) : link.cloud === "online" && !isDemo ? (
          <span className="hstack" style={{ gap: 5 }}>
            <Cloud size={13} style={{ color: "var(--ok)" }} />
            已跨关联设备自动同步（自动过滤敏感密钥） · 用 {"{{变量名}}"} 预留每次动态填写项
          </span>
        ) : (
          <span className="hstack" style={{ gap: 5 }}>
            <HardDrive size={13} />
            本机已保存（关联设备上线后自动合并同步） · 用 {"{{变量名}}"} 预留每次动态填写项
          </span>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {!current ? (
        <div className="desk-empty desk-pane">
          <BookOpen />
          <h2>{q || activeCategory ? "未找到匹配的提示词" : "把经常复用的文档规范与工程指令存进这里"}</h2>
          {!q && !activeCategory && (
            <>
              <small>支持 {"{{变量}}"} 动态填空、一键复制或直发对话，并在你所有已配对电脑之间自动同步。</small>
              <button className="btn" onClick={() => toggleBuiltIn(true)}>
                浏览 {recipes.length} 个精选模板
              </button>
            </>
          )}
        </div>
      ) : (
        <div className="history-split">
          <div className="history-side">
            <div className="history-bar">
              <strong>
                {showing.length} 条{builtIn ? "模板" : "提示词"}
              </strong>
            </div>
            <div className="history-results">
              {showing.map((n) => (
                <button
                  key={n.id}
                  className="history-row"
                  aria-pressed={current.id === n.id}
                  onClick={() => setPicked(n.id)}
                >
                  <span>
                    {fields(n.body).length ? <Braces /> : <BookOpen />}
                    <b className="truncate">{n.title}</b>
                    {n.star && <Star fill="currentColor" />}
                  </span>
                  <small className="truncate">{n.body}</small>
                  <small>
                    <span className="note-topic">{n.category || (builtIn ? "示例" : "通用")}</span>{" "}
                    {fields(n.body).length ? `${fields(n.body).length} 个变量` : "固定规范"} · {n.body.length} 字符
                  </small>
                </button>
              ))}
            </div>
          </div>
          <div className="prompt-entry" key={current.id + current.body}>
            <div className="desk-tools">
              <span className="note-topic">{current.category || (builtIn ? "示例" : "通用")}</span>
              <h2 className="truncate">{current.title}</h2>
              <div className="spacer" />
              {builtIn ? (
                <button
                  className="btn sm"
                  onClick={() => setEditing({ ...current, id: crypto.randomUUID() })}
                >
                  <CopyPlus />
                  另存到我的库
                </button>
              ) : (
                <>
                  <button
                    className="tiny"
                    aria-label="置顶"
                    title="常用置顶"
                    aria-pressed={!!current.star}
                    onClick={() =>
                      applyDocChange((prev) => {
                        const now = Date.now();
                        return {
                          version: prev.version + 1,
                          updatedAt: now,
                          items: prev.items.map((x) =>
                            x.id === current.id ? { ...x, star: !x.star, version: x.version + 1, updatedAt: now } : x,
                          ),
                        };
                      })
                    }
                  >
                    <Star fill={current.star ? "#edbb66" : "none"} />
                  </button>
                  <button
                    className="tiny"
                    title="编辑提示词"
                    aria-label="编辑提示词"
                    onClick={() => setEditing(current)}
                  >
                    <Pencil />
                  </button>
                  <button
                    className="tiny"
                    title="删除提示词"
                    aria-label="删除提示词"
                    onClick={() => {
                      const found = activeItems.find((x) => x.id === current.id);
                      if (found) setDel(found);
                    }}
                  >
                    <Trash2 />
                  </button>
                </>
              )}
            </div>
            <TemplateBody
              body={current.body}
              label="填入派发"
              chat={(body) => transfer(navigate, "chat", { body })}
              apply={(body) => transfer(navigate, "dispatch", { body })}
            />
          </div>
        </div>
      )}
      {editing && (
        <Editor
          note={editing}
          close={() => setEditing(undefined)}
          onSave={(n) => {
            const now = Date.now();
            const existing = doc.items.find((x) => x.id === n.id);
            const sanitized = sanitizePromptNote({
              id: n.id,
              title: n.title,
              body: n.body,
              category: n.category,
              star: existing?.star ?? n.star,
              version: (existing?.version ?? 0) + 1,
              updatedAt: now,
            });
            if (!sanitized) return false;
            const ok = applyDocChange((prev) => ({
              version: prev.version + 1,
              updatedAt: now,
              items: [sanitized, ...prev.items.filter((x) => x.id !== sanitized.id)],
            }));
            if (ok) {
              toggleBuiltIn(false);
              setPicked(sanitized.id);
            }
            return ok;
          }}
        />
      )}
      {del && (
        <Dialog title="删除这条提示词？" close={() => setDel(undefined)}>
          <p>{del.title}</p>
          <small className="muted">删除后将在所有已关联设备间同步移除。</small>
          <div className="desk-actions">
            <button className="btn" onClick={() => setDel(undefined)}>
              取消
            </button>
            <button
              className="btn primary"
              onClick={() => {
                const now = Date.now();
                const tombstone: PromptNoteItem = {
                  id: del.id,
                  title: "",
                  body: "",
                  category: del.category,
                  version: del.version + 1,
                  updatedAt: now,
                  deleted: true,
                  deletedAt: now,
                };
                if (
                  applyDocChange((prev) => ({
                    version: prev.version + 1,
                    updatedAt: now,
                    items: [...prev.items.filter((x) => x.id !== del.id), tombstone],
                  }))
                ) {
                  setDel(undefined);
                }
              }}
            >
              确认删除
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
