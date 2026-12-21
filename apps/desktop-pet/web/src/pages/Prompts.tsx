import { useState } from "react";
import { BookOpen, Copy, Pencil, Plus, Send, Star, Trash2 } from "lucide-react";
import { Dialog, Find, Head } from "../components/Desk";
import { useLibrary, transfer, type StudioProps, type Note } from "../lib/studio";
const blank = (): Note => ({ id: crypto.randomUUID(), title: "", body: "" });
export function Editor({ note, close, onSave }: { note: Note; close: () => void; onSave: (n: Note) => boolean }) {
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
        提示词正文
        <textarea
          className="input"
          aria-label="提示词正文"
          value={v.body}
          onChange={(e) => set({ ...v, body: e.target.value })}
        />
      </label>
      {failed && <small role="alert">无法保存，请检查本机可用存储空间。</small>}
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
    [notice, tell] = useState("");
  const showing = items
    .filter((n) => (n.title + "\n" + n.body).toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => Number(!!b.star) - Number(!!a.star));
  return (
    <div className="page-inner workdesk">
      <Head title="提示词库">
        <button className="btn primary" onClick={() => set(blank())}>
          <Plus />
          新建提示词
        </button>
      </Head>
      <div className="desk-tools">
        <Find label="搜索提示词" value={q} set={query} />
        <small>{showing.length} 项 · 仅在本机保存</small>
        <div className="spacer" />
        <small role="status">{error || notice}</small>
      </div>
      {!showing.length && (
        <div className="desk-empty">
          <BookOpen />
          <h2>{q ? "未找到匹配项" : "保存常用的任务指令"}</h2>
          {!q && (
            <button className="btn" onClick={() => navigate("/sessions")}>
              从会话中选取
            </button>
          )}
        </div>
      )}
      {showing.map((n) => (
        <section key={n.id} className="desk-pane prompt-entry">
          <div className="desk-tools">
            <button
              aria-label="置顶"
              aria-pressed={!!n.star}
              onClick={() => save(items.map((x) => (x === n ? { ...x, star: !x.star } : x)))}
            >
              <Star size={16} fill={n.star ? "#efbf70" : "none"} />
            </button>
            <h2>{n.title}</h2>
            <div className="spacer" />
            <button title="编辑提示词" aria-label="编辑提示词" onClick={() => set(n)}>
              <Pencil size={15} />
            </button>
            <button title="删除提示词" aria-label="删除提示词" onClick={() => remove(n)}>
              <Trash2 size={15} />
            </button>
          </div>
          <p>{n.body}</p>
          <div className="desk-actions">
            <button
              className="btn sm"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(n.body);
                  tell("已复制");
                } catch {
                  tell("无法访问剪贴板，请手动选择正文复制");
                }
              }}
            >
              <Copy />
              复制提示词
            </button>
            <button className="btn sm" onClick={() => transfer(navigate, "dispatch", { body: n.body })}>
              <Send />
              填入派发
            </button>
          </div>
        </section>
      ))}
      {editing && (
        <Editor
          note={editing}
          close={() => set(undefined)}
          onSave={(n) => {
            query("");
            return save([n, ...items.filter((x) => x.id !== n.id)]);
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
                if (save(items.filter((x) => x !== del))) remove(undefined);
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
