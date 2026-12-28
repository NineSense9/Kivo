import {SessionSort,localPrices} from "../components/SessionSort";
import { useEffect, useState, useRef } from "react";
import {
  ArrowRightLeft,
  BookMarked,
  ChevronLeft,
  ChevronRight,
  Copy,
  Database,
  Folder,
  History as Clock,
  Pin,
  RefreshCw,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { Dialog, Find, Filter } from "../components/Desk";
import { AgentIcon } from "../components/ui";
import { useKivo, type HandoffCardData } from "../lib/store";
import { desktop } from "../lib/desktop";
import { agentMeta } from "../lib/agents";
import { transfer, useLibrary, type Note } from "../lib/studio";
import { basename, relTime } from "../lib/format";
import { Editor } from "./Prompts";

type Entry = {
  id: string;
  agent: string;
  title: string;
  dir: string;
  updated: string;
  star: number;
  count: number;
  sid: string;
  tokens?:number;
  cost?:number;
  hit?: number;
  excerpt?: string;
};
type Turn = { role: string; body: string; time: string; pos: number };
type Info = {
  total: number;
  messages: number;
  pinned: number;
  last?: string;
  invalid?: number;
  unreadable?: number;
  indexed?: number;
  removed?: number;
  unchanged?: number;
};
type Result = { total: number; rows: Entry[] };
type Page = Entry & { items: Turn[] };
const fixtures = [
  [
    "codex",
    "Kivo",
    "整理多设备的任务重试策略",
    "请对比电脑休眠前后的派发记录，标记没有拿到回执的任务。",
    "有 3 条记录需要核实。已按设备和尝试编号整理，保留原始记录。",
  ],
  [
    "claude-code",
    "Kivo",
    "优化提示词模板的输入体验",
    "请审查模板变量的默认值，特别注意项目目录里有空格的情况。",
    "已核对项目目录和多行输入。建议在复制前展示完整预览。",
  ],
  [
    "codex",
    "Acoustic Lab",
    "核对声音异常检测的实验记录",
    "整理实验结果，对比不同种子下的方差，保留所有对照。",
    "已按机器分组，另存复核表格。训练记录与正式测试分开统计。",
  ],
  [
    "codex",
    "Mobile",
    "移动端审批页布局调整",
    "在窄屏上保留审批摘要，先列出改动建议。",
    "优先显示设备和项目目录，次要信息放到详情中。",
  ],
  [
    "claude-code",
    "Kivo",
    "为任务队列设计重启测试",
    "测试重复提交、连接断开和进程重启。",
    "建议区分已收到和已完成，避免把丢失回执直接判为执行失败。",
  ],
  [
    "codex",
    "Notes",
    "把会议记录整理成周报",
    "列出本周已完成内容和下周待办。",
    "已按开发、验证、文档三个部分整理。",
  ],
].map(([agent, project, title, ask, answer], i) => {
  const updated = new Date(Date.now() - (i + 1) ** 2 * 3600000).toISOString();
  return {
    agent,
    id: "sample-" + i,
    sid: "sample-" + i,
    dir: "E:\\Projects\\" + project,
    title,
    updated,
    star: i === 0 ? 1 : 0,
    count: 2,
    items: [
      { role: "user", time: updated, body: ask, pos: 0 },
      { role: "assistant", time: updated, body: answer, pos: 1 },
    ],
  } as Page;
});
function Hi({ text, q }: { text: string; q: string }) {
  const i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  return i < 0 ? (
    <>{text}</>
  ) : (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + q.length)}</mark>
      {text.slice(i + q.length)}
    </>
  );
}
const failure = (e: unknown) => String(e).split("Error: ").pop() || "无法读取本机历史";
export function History({ navigate }: { navigate?: (path: string) => void } = {}) {
  const { isDemo, nodes, localNodeId } = useKivo();
  const [sort,setSort]=useState("updated-desc");
  const api = desktop?.history;
  const [q, query] = useState(""),
    [agent, filter] = useState(""),
    [star, favorites] = useState(false),
    [page, go] = useState(0);
  const [info, stats] = useState<Info>(),
    [data, show] = useState<Result>(),
    [busy, progress] = useState<number | null>(null),
    [notice, tell] = useState(""),
    [issue, fail] = useState("");
  const [focus, select] = useState<Entry>(),
    [doc, load] = useState<Page>(),
    [start, setStart] = useState(0),
    [revision, refresh] = useState(0),
    [confirmAction, setConfirmAction] = useState<"scan" | "clear" | null>(null);
  const [draft, edit] = useState<Note>(),
    notes = useLibrary<Note>("notes");
  const mounted = useRef(true);
  const retain = useRef("");
  const term = q.trim(),
    sample = !api && isDemo;
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    mounted.current = true;
    if (!api) {
      stats({ total: fixtures.length, pinned: fixtures.filter((x) => x.star).length, messages: 12 });
      return;
    }
    let active = true;
    const update = async () => {
      try {
        const state = await api<{ visited: number } | null>("status");
        if (!active) return;
        if (state) {
          progress(state.visited);
          return;
        }
        stats(await api<Info>("info"));
      } catch (e) {
        if (active) fail(failure(e));
      }
    };
    void update();
    return () => {
      active = false;
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (busy === null || !api) return;
    let active = true;
    const t = setInterval(async () => {
      try {
        const v = await api<{ visited: number } | null>("status");
        if (!active) return;
        if (v) progress(v.visited);
        else {
          clearInterval(t);
          progress(null);
          stats(await api<Info>("info"));
          refresh((x) => x + 1);
        }
      } catch (e) {
        if (active) {
          progress(null);
          fail(failure(e));
        }
      }
    }, 500);
    return () => {
      clearInterval(t);
      active = false;
    };
  }, [busy !== null]);
  useEffect(() => {
    if (!info?.last && api) return;
    if (busy !== null) return;
    let active = true;
    const t = setTimeout(
      async () => {
        try {
          let r: Result;
          if (api) r = await api<Result>("search", { agent, q: term, star, page,by:sort.split("-")[0],asc:sort.endsWith("asc"),prices:localPrices() });
          else {
            const test = (s: string) => s.toLowerCase().includes(term.toLowerCase());
            const rows = fixtures
              .filter((x) => (!star || x.star) && (!agent || agent === x.agent))
              .map((x) => ({ ...x, hit: x.items.find((y) => test(y.body))?.pos }))
              .filter((x) => x.hit !== undefined || [x.title, x.dir, x.sid].some(test))
              .map((x) => ({ ...x, excerpt: x.items[x.hit ?? 0]?.body }))
              .sort((a, b) => (Date.parse(a.updated)-Date.parse(b.updated))*(sort.endsWith("asc")?1:-1));
            r = { rows, total: rows.length };
          }
          if (!active) return;
          if (page > 0 && !r.rows.length) {
            go(page - 1);
            return;
          }
          show(r);
          listRef.current?.scrollTo(0, 0);
          const first = r.rows.find((x) => x.id === retain.current) ?? r.rows[0];
          retain.current = "";
          select(first);
          setStart(Math.floor((first?.hit || 0) / 80) * 80);
        } catch (e) {
          if (active) fail(failure(e));
        }
      },
      term ? 160 : 0,
    );
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [sort,term, agent, star, page, revision, info?.last, busy !== null]);
  useEffect(() => {
    load(undefined);
    if (!focus) return;
    let active = true;
    void (async () => {
      try {
        const d = api
          ? await api<Page>("read", { id: focus.id, start })
          : fixtures.find((x) => x.id === focus.id);
        if (active && d?.id === focus.id) load(d);
      } catch (e) {
        if (active) fail(failure(e));
      }
    })();
    return () => {
      active = false;
    };
  }, [focus, start]);
  useEffect(() => {
    const el = document.querySelector(".history-content");
    if (el) el.scrollTop = 0;
    if (doc && focus?.hit != null)
      document.getElementById("turn-" + focus.hit)?.scrollIntoView({ block: "nearest" });
  }, [doc]);
  async function mutate(action: "scan" | "clear") {
    if (!api || busy !== null) return;
    fail("");
    tell("");
    progress(0);
    select(undefined);
    show(undefined);
    try {
      const next = await api<Info | null>(action, { confirmed: true });
      if (next) {
        stats(next);
        go(0);
        tell(
          action === "scan"
            ? "更新 " +
                next.indexed +
                " 份，未变 " +
                next.unchanged +
                " 份，移除 " +
                next.removed +
                " 份，跳过 " +
                next.invalid +
                " 行，不可读 " +
                next.unreadable +
                " 份。"
            : "已清除本机索引。",
        );
      }
    } catch (e) {
      fail(failure(e));
    } finally {
      if (mounted.current) {
        progress(null);
        refresh((x) => x + 1);
      }
    }
  }
  async function pin(r: Entry) {
    retain.current = r.id;
    try {
      if (api) stats(await api<Info>("pin", { id: r.id, value: !r.star }));
      else {
        const v = fixtures.find((x) => x.id === r.id)!;
        v.star = 1 - v.star;
        stats({ total: fixtures.length, messages: 12, pinned: fixtures.filter((x) => x.star).length });
      }
      refresh((x) => x + 1);
    } catch (e) {
      fail(failure(e));
    }
  }
  function reset() {
    go(0);
    select(undefined);
    show(undefined);
    tell("");
    fail("");
  }
  const button = (label: string, func: () => void, disabled: boolean, icon: React.ReactNode) => (
    <button
      type="button"
      aria-label={label}
      title={label}
      className="tiny"
      disabled={disabled}
      onClick={func}
    >
      {icon}
    </button>
  );
  if (!api && !sample)
    return (
      <div className="desk-empty desk-pane">
        <Database />
        <h2>本机历史仅在桌面端可用</h2>请在保存会话的电脑上打开 Kivo 客户端。
      </div>
    );
  return (
    <div className="history-page">
      <div className="desk-tools">
        <Find
          label="搜索对话正文、项目、会话 ID"
          value={q}
          set={(v) => {
            reset();
            query(v.slice(0, 240));
          }}
        />
        <Filter
          label="历史来源"
          value={agent}
          set={(v) => {
            reset();
            filter(v);
          }}
          all="全部来源"
          options={[
            ["codex", "Codex"],
            ["claude-code", "Claude Code"],
            ["antigravity", "Antigravity"],
            ["dsh", "DeepSeek Harness"],
            ["workbuddy", "WorkBuddy"],
          ]}
        />
        <button
          className="btn sm"
          aria-pressed={star}
          onClick={() => {
            reset();
            favorites(!star);
          }}
        >
          <Star fill={star ? "currentColor" : "none"} />
          收藏 {info?.pinned || 0}
        </button>
        {api && busy === null && (
          <>
            <button className="btn sm" onClick={() => setConfirmAction("scan")}>
              <RefreshCw /> {info?.last ? "更新索引" : "建立索引"}
            </button>
            {info?.last && button("清除索引", () => setConfirmAction("clear"), false, <Trash2 />)}
          </>
        )}
        {busy !== null && api && (
          <button className="btn" onClick={() => void api("cancel")}>
            <X />
            取消索引
          </button>
        )}
      </div>
      <div className="desk-meta history-status" role="status">
        <Database size={14} />
        {sample
          ? "示例历史 · 桌面版可建立本机索引"
          : busy !== null
            ? "正在更新 · 已检查 " + busy + " 份文件"
            : info?.last
              ? "上次更新 " + relTime(info.last) + " · 本机明文索引"
              : "仅在本机读取，经你确认后开始"}
        {info && (
          <span>
            {info.total} 份会话 · {info.messages} 条消息
          </span>
        )}
        <span>{notice}</span>
      </div>
      {issue && <p role="alert">{issue}</p>}
      {confirmAction && (
        <Dialog
          title={confirmAction === "scan" ? (info?.last ? "更新本机对话索引" : "建立本机对话索引") : "清除本机对话索引与收藏"}
          close={() => setConfirmAction(null)}
        >
          <p style={{ margin: "4px 0 14px", lineHeight: 1.65, color: "var(--text-1)", fontSize: 13 }}>
            {confirmAction === "scan"
              ? "首次建立全量索引约需 30–60 秒（在后台线程运行，可随时切换页面或取消），后续更新仅增量扫描有变动的文件。仅从本机 Codex / Claude Code / Antigravity / DSH / WorkBuddy 只读提取用户与助手正文，每 50 个文件分批存入本机 SQLite 全文索引库。原始日志零改动且对话原文只留在本机；开启交接卡预缓存时，仅最近 48 小时活跃会话的脱敏交接卡（≤6 KB）会同步给已关联设备。"
              : "将移除本机全文索引库与收藏标记，不会删除任何 Agent 的原始会话文件或已保存的提示词。清除后可随时重新建立索引。"}
          </p>
          <div className="desk-actions">
            <button type="button" className="btn sm" onClick={() => setConfirmAction(null)}>
              取消
            </button>
            <button
              type="button"
              className={`btn sm ${confirmAction === "clear" ? "danger" : "primary"}`}
              onClick={() => {
                const act = confirmAction;
                setConfirmAction(null);
                void mutate(act);
              }}
            >
              {confirmAction === "scan" ? "开始建立索引" : "确认清除索引"}
            </button>
          </div>
        </Dialog>
      )}
      {busy !== null ? (
        <div className="desk-empty">
          <RefreshCw className="spin" />
          可切换页面，索引会在后台继续。
        </div>
      ) : api && !info?.last ? (
        <div className="desk-empty desk-pane">
          <Clock />
          <h2>找回之前的对话</h2>
          <p>支持只读索引本机 Codex（含归档）、Claude Code、Antigravity、DeepSeek Harness 与 WorkBuddy 的用户与助手正文。</p>
          <p>对话原文仅保存在此设备不上传（仅最近 48 小时活跃会话的脱敏交接卡可在关联设备间缓存）。可随时清除索引，原始文件保持不变。</p>
        </div>
      ) : (
        <div className="history-split">
          <div className="history-side">
            <div className="history-bar" style={{flexWrap:"wrap"}}><SessionSort value={sort} change={x=>{setSort(x);go(0)}}/>
              <strong>{data ? data.total + " 份会话" : "正在查找…"}</strong>
              <div className="spacer" />
              {data && data.total > 40 && (
                <>
                  {page + 1}/{Math.ceil(data.total / 40)}
                  {button("上一页", () => go(page - 1), !page, <ChevronLeft />)}
                  {button("下一页", () => go(page + 1), (page + 1) * 40 >= data.total, <ChevronRight />)}
                </>
              )}
            </div>
            <div className="history-results" ref={listRef}>
              {data?.rows.map((r) => (
                <button
                  key={r.id}
                  className="history-row"
                  aria-pressed={focus?.id === r.id}
                  onClick={() => {
                    select(r);
                    setStart(Math.floor((r.hit || 0) / 80) * 80);
                  }}
                >
                  <span>
                    <AgentIcon type={r.agent} size={19} />
                    <b className="truncate">
                      <code className="thread-id">{r.sid.slice(-7)}</code><Hi text={[basename(r.dir),r.title].filter(Boolean).join(" / ")} q={term} />
                    </b>
                    {!!r.star && <Pin />}
                  </span>
                  <small className="truncate">
                    {r.excerpt ? (
                      <Hi text={r.excerpt} q={term} />
                    ) : (
                      basename(r.dir) || agentMeta(r.agent).name
                    )}
                  </small>
                  <small>
                    {r.tokens?.toLocaleString()??"—"} tokens · {r.cost==null?"—":"$"+r.cost.toFixed(4)} · {relTime(r.updated)}
                  </small>
                </button>
              ))}
              {data && !data.total && <div className="desk-empty">没有匹配的记录</div>}
            </div>
          </div>
          {doc && doc.id === focus?.id ? (
            <div className="history-reader">
              <div className="history-title">
                <div>
                  <b className="truncate" title={doc.title}>
                    {doc.title}
                  </b>
                  <small className="truncate">
                    <Folder size={13} />
                    {doc.dir || "未记录目录"}
                  </small>
                </div>
                {navigate && (
                  <button
                    type="button"
                    className="btn sm"
                    onClick={async () => {
                      const localName = nodes.find((n) => n.nodeId === localNodeId)?.displayName || "本机";
                      try {
                        const card = api
                          ? await api<HandoffCardData>("handoff", { id: doc.id, nodeName: localName })
                          : ({
                              cardId: `local:${doc.agent}:${doc.sid}`,
                              nodeName: localName,
                              adapterType: doc.agent,
                              sessionId: doc.sid,
                              title: doc.title,
                              workspacePath: doc.dir || undefined,
                              repoBasename: doc.dir ? basename(doc.dir) : undefined,
                              updatedAt: doc.updated,
                              generatedAt: new Date().toISOString(),
                              markdown: `# 跨设备 / 跨 Agent 续接交接卡\n- **原会话**: ${doc.title}\n- **来源**: ${doc.agent} @ ${localName}\n- **原工作目录**: \`${doc.dir}\`\n\n## 一、原始任务目标\n${doc.items[0]?.body || doc.title}\n\n## 三、本次续接要求\n请基于以上交接上下文继续推进：\n`,
                            } as HandoffCardData);
                        transfer(navigate, "dispatch", {
                          body: card.markdown,
                          dir: card.workspacePath,
                          agent: ["codex", "claude-code", "antigravity", "dsh"].includes(doc.agent) ? doc.agent : undefined,
                          node: localNodeId,
                          handoff: {
                            sourceNodeId: localNodeId,
                            sourceNodeName: localName,
                            sourceAdapter: doc.agent,
                            sessionId: doc.sid,
                            repoBasename: card.repoBasename,
                            cached: false,
                            git: card.git,
                          },
                        });
                      } catch (e) {
                        fail(failure(e));
                      }
                    }}
                  >
                    <ArrowRightLeft size={13} />
                    换设备 / 换 Agent 续接
                  </button>
                )}
                {button(
                  doc.star ? "取消收藏" : "收藏会话",
                  () => void pin(doc),
                  false,
                  <Star fill={doc.star ? "#edbb66" : "none"} />,
                )}
              </div>
              <div className="history-content">
                {doc.items.map((item) => (
                  <article key={item.pos} id={"turn-" + item.pos} className={"history-turn " + item.role}>
                    <div>
                      {item.role === "user" ? (
                        <b>我</b>
                      ) : (
                        <>
                          <AgentIcon type={doc.agent} size={18} />
                          <b>{agentMeta(doc.agent).name}</b>
                        </>
                      )}
                      <small>
                        {item.time && new Date(item.time).toLocaleString("zh-CN", { hour12: false })}
                      </small>
                      <div className="spacer" />
                      {button(
                        "复制消息",
                        async () => {
                          try {
                            await navigator.clipboard.writeText(item.body);
                            tell("已复制");
                          } catch {
                            fail("无法访问剪贴板，请手动复制");
                          }
                        },
                        false,
                        <Copy />,
                      )}
                      {button(
                        "保存为提示词",
                        () =>
                          edit({ id: crypto.randomUUID(), title: doc.title.slice(0, 80), body: item.body }),
                        false,
                        <BookMarked />,
                      )}
                    </div>
                    <p>
                      <Hi text={item.body} q={term} />
                    </p>
                  </article>
                ))}
              </div>
              <div className="history-bar">
                <small>
                  只读回放 · {start + 1}–{start + doc.items.length} / {doc.count}
                </small>
                <div className="spacer" />
                {doc.count > 80 && (
                  <>
                    {button("前 80 条", () => setStart(start - 80), !start, <ChevronLeft />)}
                    {button(
                      "后 80 条",
                      () => setStart(start + 80),
                      start + 80 >= doc.count,
                      <ChevronRight />,
                    )}
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="desk-empty">{focus ? "正在读取…" : "选择左侧会话查看正文"}</div>
          )}
        </div>
      )}
      {draft && (
        <Editor
          note={draft}
          close={() => edit(undefined)}
          onSave={(n) => {
            const ok = notes.save([n, ...notes.items]);
            if (ok) tell("已存入提示词库");
            return ok;
          }}
        />
      )}
    </div>
  );
}
