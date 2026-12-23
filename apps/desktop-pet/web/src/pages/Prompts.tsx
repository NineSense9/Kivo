import { useState } from "react";
import { TemplateBody, recipes } from "../components/Template";
import { fields } from "../lib/intents";
import { BookOpen, Braces, CopyPlus, Pencil, Plus, Star, Trash2 } from "lucide-react";
import { Dialog, Find, Head } from "../components/Desk";
import { useLibrary, transfer, type StudioProps, type Note } from "../lib/studio";
const blank = (): Note => ({ id: crypto.randomUUID(), title: "", body: "" });
export function Editor({
  note,
  close,
  onSave,
}: {
  note: Note;
  close: () => void;
  onSave: (n: Note) => boolean;
}) {
  const [v, set] = useState(note),
    [failed, warn] = useState(false);
  return (
    <Dialog title="保存到提示词库" close={close}>
      <label>
        提示词名称
        <input
          className="input"
          aria-label="提示词名称"
          maxLength={80}
          value={v.title}
          onChange={(e) => set({ ...v, title: e.target.value })}
        />
      </label>
      <label>
        分类标签
        <input className="input" maxLength={18} value={v.category||""} placeholder="例如 工程、写作" onChange={e=>set({...v,category:e.target.value})}/>
      </label><label>
        提示词正文
        <textarea
          className="input"
          aria-label="提示词正文"
          value={v.body}
          onChange={(e) => set({ ...v, body: e.target.value })}
        />
      </label>
      {failed && <small role="alert">无法保存，请检查本机可用存储空间。</small>}
      <small>用 {"{{项目}}"} 添加待填写变量，重复出现只需填写一次。</small>
      <br />
      <small>本机明文保存，请先移除密钥和私人内容。</small>
      <div className="desk-actions">
        <button className="btn" onClick={close}>
          取消
        </button>
        <button
          className="btn primary"
          disabled={!v.title.trim() || !v.body.trim()}
          onClick={() => {
            if (onSave({ ...v, title: v.title.trim() })) close();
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
  const { items, save, error } = useLibrary<Note>("notes");
  const [editing, set] = useState<Note>(),
    [del, remove] = useState<Note>(),
    [q, query] = useState(""),
    [picked, select] = useState(""),
    [builtIn, examples] = useState(false);
  const showing: Note[] = ((builtIn ? recipes : items) as Note[])
    .filter((n) => (n.title + "\n" + n.body+(n.category||"")).toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a: Note, b: Note) => Number(!!b.star) - Number(!!a.star));
  const current = showing.find((n) => n.id === picked) ?? showing[0];
  const toggle = (on: boolean) => {
    examples(on);
    query("");
    select("");
  };
  return (
    <div className="page-inner workdesk prompt-page">
      <Head title="提示词库">
        <button className="btn sm" onClick={() => navigate("/sessions")}>
          从会话中选取
        </button>
        <button className="btn primary" onClick={() => set(blank())}>
          <Plus />
          新建提示词
        </button>
      </Head>
      <div className="desk-tools">
        <div className="fleet-filter">
          <button aria-pressed={!builtIn} onClick={() => toggle(false)}>
            我的提示词
          </button>
          <button aria-pressed={builtIn} onClick={() => toggle(true)}>
            模板示例
          </button>
        </div>
        <Find label="搜索提示词" value={q} set={query} />
      </div>
      <div className="desk-meta">
        {builtIn
          ? "内置模板 · 填入变量后即可使用，另存副本可编辑"
          : "仅保存在本机 · 用 {{变量名}} 设置每次使用时填写的内容"}
      </div>
      {error && <p role="alert">{error}</p>}
      {!current ? (
        <div className="desk-empty desk-pane">
          <BookOpen />
          <h2>{q ? "未找到匹配项" : "把下一次还会用到的指令留在这里"}</h2>
          {!q && (
            <>
              <small>新建一条指令，或从代码审查、复现问题、回归测试等模板开始。</small>
              <button className="btn" onClick={() => toggle(true)}>
                浏览 4 个模板
              </button>
            </>
          )}
        </div>
      ) : (
        <div className="history-split">
          <div className="history-side">
            <div className="history-bar">
              <strong>
                {showing.length} 条{builtIn ? "示例" : "提示词"}
              </strong>
            </div>
            <div className="history-results">
              {showing.map((n) => (
                <button
                  key={n.id}
                  className="history-row"
                  aria-pressed={current.id === n.id}
                  onClick={() => select(n.id)}
                >
                  <span>
                    {fields(n.body).length ? <Braces /> : <BookOpen />}
                    <b className="truncate">{n.title}</b>
                    {n.star && <Star fill="currentColor" />}
                  </span>
                  <small className="truncate">{n.body}</small>
                  <small>
                    <span className="note-topic">{n.category||(builtIn?"示例":"通用")}</span> {fields(n.body).length ? fields(n.body).length + " 个变量" : "固定指令"}　·　
                    {n.body.length} 字符
                  </small>
                </button>
              ))}
            </div>
          </div>
          <div className="prompt-entry" key={current.id + current.body}>
            <div className="desk-tools">
              <h2 className="truncate">{current.title}</h2>
              <div className="spacer" />
              {builtIn ? (
                <button className="btn sm" onClick={() => set({ ...current, id: crypto.randomUUID() })}>
                  <CopyPlus />
                  另存副本
                </button>
              ) : (
                <>
                  <button
                    className="tiny"
                    aria-label="置顶"
                    title="置顶"
                    aria-pressed={!!current.star}
                    onClick={() => save(items.map((n) => (n === current ? { ...n, star: !n.star } : n)))}
                  >
                    <Star fill={current.star ? "#edbb66" : "none"} />
                  </button>
                  <button
                    className="tiny"
                    title="编辑提示词"
                    aria-label="编辑提示词"
                    onClick={() => set(current)}
                  >
                    <Pencil />
                  </button>
                  <button
                    className="tiny"
                    title="删除提示词"
                    aria-label="删除提示词"
                    onClick={() => remove(current)}
                  >
                    <Trash2 />
                  </button>
                </>
              )}
            </div>
            <TemplateBody
              body={current.body}
              label="填入派发" chat={body=>transfer(navigate,"chat",{body})}
              apply={(body) => transfer(navigate, "dispatch", { body })}
            />
          </div>
        </div>
      )}
      {editing && (
        <Editor
          note={editing}
          close={() => set(undefined)}
          onSave={(n) => {
            const ok = save([n, ...items.filter((x) => x.id !== n.id)]);
            if (ok) {
              toggle(false);
              select(n.id);
            }
            return ok;
          }}
        />
      )}
      {del && (
        <Dialog title="删除这条提示词？" close={() => remove(undefined)}>
          <p>{del.title}</p>
          <div className="desk-actions">
            <button className="btn" onClick={() => remove(undefined)}>
              取消
            </button>
            <button
              className="btn primary"
              onClick={() => {
                if (save(items.filter((x) => x.id !== del.id))) remove(undefined);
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
