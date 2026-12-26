import {compactContext,memoryBudget,type Dialogue} from "../../../../../packages/protocol/src/compact";
import {extractMemoryCandidates,mergeMemoryDocument,sanitizeDocument,type MemoryDocument} from "../../../../../packages/protocol/src/memory";
import { localAction, currentProjects, validProject } from "../lib/localActions";
import { getDraft,clearDraft,transfer } from "../lib/studio";
import { agentMeta } from "../lib/agents";
import { Head, MoreMenu } from "../components/Desk";
import { Memory } from "./Memory";
import { ArrowUpRight, FolderOpen, Keyboard, Monitor, Plus, Square, Brain } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ArrowUp, CheckCircle2, Cpu, Phone, RotateCcw, ShieldAlert, Sparkles, XCircle } from "lucide-react";
import { KivoAvatar } from "../components/ui";
import { useKivo } from "../lib/store";
import { desktop } from "../lib/desktop";
import { useModelProfiles, protocolLabel } from "../lib/models";
import {
  clearThread, queueCompanion, receiveCompanion, restoreHistory, saveHistory, switchThread as selectThread,
  withCompanionAnchor, newChatId, type Msg, type Thread,
} from "../lib/chatHistory";
const QUICK = ["汇总当前状态", "打开本机历史", "打开提示词库", "去审批中心"];

export function Chat(props:{onCall:()=>void;navigate:(p:string)=>void}){
  const {authLocked}=useKivo();
  const scope="kivo.conversations.v2.main";
  return authLocked?<p>解锁后查看会话</p>:<Conversation key={scope} {...props} scope={scope}/>;
}
function Conversation({ onCall, navigate,scope }: { scope:string;onCall: () => void; navigate: (p: string) => void }) {
  const ctx = useKivo();
  const { chatStream, resetChat, llmProfile, link, cloudMemory, cloudCompanion } = ctx;
  const [memoryDoc, setMemoryDoc] = useState<MemoryDocument>({version:0,updatedAt:0,entries:[]});
  const [memoryDrawerOpen, setMemoryDrawerOpen] = useState(false);
  const [storage] = useState(() => restoreHistory(scope));
  const [threads, save] = useState<Thread[]>(storage.threads);
  const current = threads[0];
  const { msgs, manual } = current;
  const updateCurrent = (fn: (t: Thread) => Thread) => save(list => [fn(list[0]), ...list.slice(1)]);
  const setMsgs = (fn: (rows: Msg[]) => Msg[]) => updateCurrent(t => ({ ...t, msgs: fn(t.msgs) }));
  const outbox = threads.find(t => t.main)?.outbox;
  const projects = currentProjects(ctx);
  const field = useRef<HTMLTextAreaElement>(null);
  const newInput = (s: string) => {
    setInput(s);
    field.current?.focus();
  };
  const cancel = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setBusy(false);
    setMsgs((m) =>
      m.map((x) =>
        x.pending
          ? { ...x, pending: false, text: x.text || "已停止接收回复。已发出的任务请到工作室核对。" }
          : x,
      ),
    );
  };
  const { active } = useModelProfiles();
  const [failed,warn]=useState(false);
  const remote=msgs.filter(m=>m.id&&!m.local&&!m.pending);
  const turns:Dialogue[]=remote.map(m=>({role:m.role==="me"?"user":"assistant",content:[m.text,...(m.actions??[]).map(a=>a.summary)].join("\n")}));
  const memory=compactContext(turns,manual);
  const ratio=Math.min(100,Math.ceil(100*memory.chars/memoryBudget));
  const running=ctx.deliveries.filter(d=>!d.execution&&["sending","queued","approval","accepted"].includes(d.status));
  function switchThread(id?:string){
    if(busy)return;
    save(list => selectThread(list, id));
    setInput("");
  }
  const [input, setInput] = useState(()=>getDraft()?.body??"");
  const [busy, setBusy] = useState(false);
  const activeMemoEntries = memoryDoc.entries.filter((e) => !e.deleted);
  const candidates = extractMemoryCandidates(turns, activeMemoEntries);
  const enabledMemoryCount = activeMemoEntries.filter((e) => e.enabled).length;
  useEffect(()=>{clearDraft()},[]);
  useEffect(()=>{
    void (async () => {
      let local: MemoryDocument = { version: 0, updatedAt: 0, entries: [] };
      try {
        const raw = desktop?.memory ? await desktop.memory("get") : JSON.parse(localStorage.getItem("kivo.memory.local.v1") || "null");
        if (raw) local = sanitizeDocument(raw);
      } catch { /* ignore */ }
      const merged = cloudMemory ? mergeMemoryDocument(local, cloudMemory) : local;
      setMemoryDoc(merged);
    })();
  },[cloudMemory]);
  useEffect(() => {
    if (ctx.isDemo || !cloudCompanion || busy) return;
    save(list => {
      const main = list.find(t => t.main);
      if (!main) return list;
      const merged = receiveCompanion(main, cloudCompanion);
      return main === merged ? list : list.map(t => t === main ? merged : t);
    });
  }, [cloudCompanion, ctx.isDemo, busy]);

  const { cloudToken, cloudUrl } = ctx.settings;
  useEffect(() => {
    if (ctx.isDemo || !cloudToken || link.cloud !== "online" || !outbox) return;
    const controller = new AbortController();
    void fetch(cloudUrl.replace(/\/+$/, "") + "/api/preferences", {
      method: "PUT",
      signal: controller.signal,
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + cloudToken },
      body: JSON.stringify({ companion: outbox }),
    }).then(response => {
      if (!response.ok || controller.signal.aborted) return;
      // Never acknowledge a later local edit on behalf of this request.
      save(list => list.map(t => t.outbox === outbox ? { ...t, outbox: undefined } : t));
    }).catch(() => { /* Keep the same IDs queued for the next connection. */ });
    return () => controller.abort();
  }, [ctx.isDemo, link.cloud, cloudUrl, cloudToken, outbox]);
  const scroller = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (busy) return;
    try {
      saveHistory(scope, storage, threads);
      warn(false);
    } catch { warn(true); }
  }, [threads, busy, scope, storage]);
  useEffect(() => {
    scroller.current?.scrollTo({
      top: scroller.current.scrollHeight,
      behavior: ctx.settings.reduced ? "auto" : "smooth",
    });
  }, [msgs]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const clear = async () => {
    const remote = msgs.some((m) => m.role === "me" && !m.local);
    abortRef.current?.abort();
    setBusy(false);
    updateCurrent(clearThread);
    if (remote && current.main) await resetChat();
  };

  const send = async (text: string) => {
    const t = text.trim();
    if (!t || busy) return;
    setInput("");
    const local = localAction(t, ctx);
    if (local) {
      if (local.page !== undefined) {
        navigate("/" + local.page);
        return;
      }
      const key = newChatId();
      const createdAt = Date.now();
      setMsgs((m) => [
        ...m.map((x) =>
          local.draft && x.draft ? { ...x, draft: undefined, text: "草稿已替换，未发送。" } : x,
        ),
        { role: "me", id: key + "-0", createdAt, text: t, local: true },
        { role: "kivo", id: key + "-1", createdAt, ...local, local: true },
      ]);
      return;
    }
    setBusy(true);
    const turn = newChatId();
    const id = turn + "-0";
    const replyId = turn + "-1";
    const createdAt = Date.now();
    setMsgs((m) => [
      ...m,
      { id, createdAt, role: "me", text: t, local: ctx.isDemo || undefined },
      { id: replyId, createdAt, role: "kivo", text: "", pending: true, actions: [], local: ctx.isDemo || undefined },
    ]);
    let completed = false;

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await chatStream(
        t,
        (ev) => {
          if (controller.signal.aborted) return;
          if (ev.type === "token" && ev.text) {
            setMsgs((m) =>
              m.map((x) => (x.id === replyId ? { ...x, text: x.text + ev.text, pending: false } : x)),
            );
          } else if (ev.type === "action" && ev.action) {
            setMsgs((m) =>
              m.map((x) =>
                x.id === replyId ? { ...x, actions: [...(x.actions ?? []), ev.action!], pending: false } : x,
              ),
            );
          } else if (ev.type === "done") {
            completed = true;
            setMsgs((m) =>
              m.map((x) =>
                x.id === replyId
                  ? {
                      ...x,
                      text: ev.reply || x.text || "（已处理）",
                      actions: ev.actions?.length ? ev.actions : x.actions,
                      pending: false,
                    }
                  : x,
              ),
            );
          } else if (ev.type === "error") {
            setMsgs((m) =>
              m.map((x) =>
                x.id === replyId
                  ? { ...x, text: `出错了：${ev.error ?? "流式连接中断"}`, pending: false }
                  : x,
              ),
            );
          }
        },
        controller.signal, withCompanionAnchor(current, memory.items), memoryDoc,
      );
    } catch (e) {
      if (!controller.signal.aborted) {
        setMsgs((m) =>
          m.map((x) =>
            x.id === replyId
              ? { ...x, text: `出错了：${e instanceof Error ? e.message : String(e)}`, pending: false }
              : x,
          ),
        );
      }
    } finally {
      if (abortRef.current === controller) {
        setBusy(false);
        const finishedAt = Date.now();
        updateCurrent(thread => {
          const finished = { ...thread, msgs: thread.msgs.map(x => x.id === replyId && x.pending
            ? { ...x, pending: false, text: "回复中断，请先核对任务状态。" } : x) };
          return ctx.isDemo || !completed ? finished : queueCompanion(finished, [id, replyId], finishedAt);
        });
      }
    }
  };

  const modelName = llmProfile ? `${llmProfile.model}` : (active?.model ?? "未配置模型");
  const modelReady = Boolean(llmProfile && (llmProfile.hasKey || llmProfile.protocol === "ollama-native"));

  return (
    <div className="page-inner workdesk chat-studio">
      <Head title="对话与呼叫">
        <button
          type="button"
          className={`btn sm${memoryDrawerOpen ? " on" : ""}`}
          aria-pressed={memoryDrawerOpen}
          onClick={() => setMemoryDrawerOpen((v) => !v)}
          title="在侧边抽屉查看或编辑跨设备用户备忘录"
        >
          <Brain size={14} />
          用户备忘录{enabledMemoryCount > 0 ? ` · ${enabledMemoryCount}` : ""}
        </button>
        <button className="btn primary" onClick={onCall}>
          <Phone />
          语音呼叫
        </button>
        <MoreMenu
          items={[
            {
              label: "新建会话线程",
              icon: <Plus size={14} />,
              disabled: busy,
              onClick: () => switchThread(),
            },
            {
              label: `模型与语音接入（${modelName}）`,
              icon: <Cpu size={14} />,
              onClick: () => navigate("/models"),
            },
            ...(msgs.length > 1
              ? [
                  {
                    label: "清空当前对话上下文",
                    icon: <RotateCcw size={14} />,
                    danger: true,
                    onClick: () => void clear(),
                  },
                ]
              : []),
            {
              label: "独立打开用户备忘录页",
              icon: <Brain size={14} />,
              onClick: () => navigate("/memory"),
            },
          ]}
        />
      </Head>
      <div className="chat-layout">
        <div className="chat-pane desk-pane">
          <div className="chat-scroll" aria-live="polite" ref={scroller}>
            {msgs.length === 1 ? (
              <div className="chat-welcome">
                <KivoAvatar mood="idle" size={94} shadow={false} />
                <h2>今天想处理什么？</h2>
                <p>查看设备状态，或告诉我把任务交给哪个项目。</p>
                <div>
                  {QUICK.slice(0, 2).map((s) => (
                    <button className="btn sm" onClick={() => void send(s)} key={s}>
                      {s}
                      <ArrowUpRight />
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              msgs.map((m) => (
                <div key={m.id}>{memory.cut>0&&m.id===remote[memory.cut]?.id&&<div className="memory-cut">{manual?"上下文已压缩":"上下文已自动压缩"} · 保留近期原文</div>}
                <div className={`msg${m.role === "me" ? " me" : ""}`}>
                  {m.role === "kivo" && (
                    <KivoAvatar mood={m.pending ? "thinking" : "idle"} size={32} shadow={false} />
                  )}
                  <div className="msg-bubble" style={{ whiteSpace: "pre-wrap" }}>
                    {m.pending && !m.text ? (
                      <span className="typing">
                        <i />
                        <i />
                        <i />
                      </span>
                    ) : (
                      <>
                        {m.local && m.role === "kivo" && (
                          <small className="local-note">
                            <Monitor aria-hidden="true" />
                            本机处理
                          </small>
                        )}
                        {m.text}
                        {m.draft && (
                          <div className="chat-draft">
                            <b>{m.draft.label}</b>
                            <small>
                              <Monitor />
                              {m.label} · {agentMeta(m.draft.agent!).name}
                            </small>
                            <small>
                              <FolderOpen />
                              {m.draft.dir}
                            </small>
                            <p>{m.draft.body}</p>
                            <div className="desk-actions">
                              <button
                                className="btn sm"
                                onClick={() =>
                                  setMsgs((rows) =>
                                    rows.map((x) =>
                                      x.id === m.id
                                        ? { ...x, text: "已取消草稿，没有发送任务。", draft: undefined }
                                        : x,
                                    ),
                                  )
                                }
                              >
                                取消草稿
                              </button>
                              <button
                                className="btn primary sm"
                                disabled={
                                  !validProject(
                                    {
                                      name: m.draft.label!,
                                      origin: m.draft.origin!,
                                      node: m.draft.node!,
                                      agent: m.draft.agent!,
                                      dir: m.draft.dir!,
                                    },
                                    ctx,
                                  )
                                }
                                onClick={() => transfer(navigate, "dispatch", m.draft!)}
                              >
                                核对派发
                                <ArrowUpRight />
                              </button>
                            </div>
                          </div>
                        )}
                        {m.actions && m.actions.length > 0 && (
                          <div className="chat-actions">
                            {m.actions.map((act, idx) => (
                              <div
                                key={idx}
                                className={`chat-action-chip ${act.status === "requires_approval" ? "warn" : act.ok ? "ok" : "err"}`}
                              >
                                {act.status === "requires_approval" ? (
                                  <ShieldAlert style={{ width: 14, height: 14, flexShrink: 0 }} />
                                ) : act.ok ? (
                                  <CheckCircle2 style={{ width: 14, height: 14, flexShrink: 0 }} />
                                ) : (
                                  <XCircle style={{ width: 14, height: 14, flexShrink: 0 }} />
                                )}
                                <span className="grow">{act.summary}</span>
                                {act.status === "requires_approval" && (
                                  <button className="btn sm ghost" onClick={() => navigate("/approvals")}>
                                    去审批
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </div></div>
              ))
            )}
          </div>
          <div className="composer">
            <textarea
              ref={field}
              aria-label="对 Kivo 说"
              className="textarea"
              rows={1}
              placeholder={
                !ctx.isDemo && link.cloud === "online"
                  ? "问 Kivo，或输入「派给 项目名：任务内容」"
                  : "可用本机指令，例如「打开会话库」"
              }
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send(input);
                }
              }}
            />
            {busy ? (
              <button className="btn icon" aria-label="停止回复" onClick={cancel}>
                <Square />
              </button>
            ) : (
              <button
                aria-label="发送消息"
                className="btn primary icon"
                disabled={!input.trim()}
                onClick={() => void send(input)}
              >
                <ArrowUp />
              </button>
            )}
          </div>
          <div className="chat-hint">
            <button type="button" className="btn sm ghost" disabled={busy||turns.length===0} onClick={()=>{
              const picked = candidates.length ? candidates : [{id:newChatId(),category:"操作习惯与工作流",text:turns.slice(-1)[0].content,enabled:true,version:1,updatedAt:Date.now()}];
              sessionStorage.setItem("kivo.memory.candidate",JSON.stringify(picked));
              navigate("/memory");
            }}><Brain size={14}/>{candidates.length ? `提炼进备忘录 (${candidates.length})` : "提炼进备忘录"}</button>
            <button type="button" className="btn sm ghost" title={memory.chars+" / "+memoryBudget+" 字符 · 上下文预算"} disabled={busy||turns.length<=6} onClick={() => {
              const now = Date.now();
              updateCurrent(t => {
                const compressed = { ...t, manual: true };
                return ctx.isDemo ? compressed : queueCompanion(compressed, [], now);
              });
            }}>
              <i className="memory-ring" style={{background:"conic-gradient(#75a2ef "+ratio+"%,var(--line-2) 0)"}}/>{ratio}% · 压缩记忆</button>
            {failed&&"本地存储失败"} <div className="spacer" />
            {!ctx.isDemo && link.cloud === "online" && modelReady
              ? protocolLabel(llmProfile!.protocol) + " · 模型可用"
              : "本机指令可用"}
          </div>
        </div>
        <aside>
          <section><h3><Monitor/>总管工作台</h3>
            <select className="input" aria-label="切换本地对话" disabled={busy} value={threads[0].id} onChange={ev=>switchThread(ev.target.value)}>
            {threads.map((t,i)=><option key={t.id} value={t.id}>{(i?t.msgs:msgs).find(m=>m.role==="me")?.text.slice(0,26)||"新会话"}</option>)}</select>
            <h3>在途任务 · {running.length}</h3>
            {running.slice(0,4).map(r=><button key={r.requestId} onClick={()=>navigate("/tasks?id="+encodeURIComponent(r.taskId))}><span className="truncate">{r.adapterType} · {r.targetNodeId}</span><small>{r.status==="approval"?"待审批":"跟踪中"}</small></button>)}
            {!running.length&&<p>当前没有待跟进的任务</p>}
          </section>
          {msgs.length > 1 && (
            <section>
              <h3>
                <Sparkles />
                快捷跳转
              </h3>
              {QUICK.map((q) => (
                <button key={q} onClick={() => void send(q)}>
                  {q}
                  <ArrowUpRight />
                </button>
              ))}
            </section>
          )}
          <section>
            <h3>
              <FolderOpen />
              常用项目
            </h3>
            {projects.slice(0, 4).map((p, i) => (
              <button
                disabled={!validProject(p, ctx)}
                key={i}
                onClick={() => newInput("派给 " + p.name + "：")}
              >
                <span className="truncate">{p.name}</span>
                <small>{agentMeta(p.agent).name}</small>
              </button>
            ))}
            {!projects.length && <p>保存项目后，点选项目即可填写任务。</p>}
            <button className="text-link" onClick={() => navigate("/pilot")}>
              管理常用项目
              <ArrowUpRight />
            </button>
          </section>
          <section>
            <h3>
              <Cpu />
              执行方式
            </h3>
            <p>快捷指令直接调用 Kivo 功能。“派给”只创建草稿，明确派发仍按权限策略执行。会话明文保存在本机，历史摘要仅作参考。</p>
          </section>
        </aside>
      </div>
      {memoryDrawerOpen && (
        <div className="chat-drawer-backdrop" onClick={() => setMemoryDrawerOpen(false)}>
          <aside className="chat-memory-drawer" onClick={(e) => e.stopPropagation()} aria-label="用户备忘录抽屉">
            <Memory embedded navigate={navigate} onClose={() => setMemoryDrawerOpen(false)} />
          </aside>
        </div>
      )}
    </div>
  );
}
