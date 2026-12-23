import {PermissionMode} from "../components/PermissionMode";
import { localAction, currentProjects, validProject } from "../lib/localActions";
import { transfer, type Draft } from "../lib/studio";
import { agentMeta } from "../lib/agents";
import { Head } from "../components/Desk";
import { ArrowUpRight, FolderOpen, Keyboard, Monitor, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ArrowUp, CheckCircle2, Cpu, Phone, RotateCcw, ShieldAlert, Sparkles, XCircle } from "lucide-react";
import { KivoAvatar } from "../components/ui";
import { useKivo } from "../lib/store";
import { useModelProfiles, protocolLabel } from "../lib/models";
import type { ChatActionOutcome } from "../lib/types";

interface Msg {
  id: number;
  role: "me" | "kivo";
  text: string;
  pending?: boolean;
  local?: boolean;
  draft?: Draft;
  label?: string;
  actions?: ChatActionOutcome[];
}

const WELCOME: Msg = {
  id: 0,
  role: "kivo",
  text: "你好，今天想处理什么？",
};
const QUICK = ["汇总当前状态", "打开本机历史", "打开提示词库", "去审批中心"];

export function Chat({ onCall, navigate }: { onCall: () => void; navigate: (p: string) => void }) {
  const ctx = useKivo();
  const { chatStream, resetChat, llmProfile, link } = ctx;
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
  const [msgs, setMsgs] = useState<Msg[]>([WELCOME]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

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
    setMsgs([WELCOME]);
    if (remote) await resetChat();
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
      const key = Date.now();
      setMsgs((m) => [
        ...m.map((x) =>
          local.draft && x.draft ? { ...x, draft: undefined, text: "草稿已替换，未发送。" } : x,
        ),
        { role: "me", id: key, text: t, local: true },
        { role: "kivo", id: key + 1, ...local, local: true },
      ]);
      return;
    }
    setBusy(true);
    const id = Date.now();
    const replyId = id + 1;
    setMsgs((m) => [
      ...m,
      { id, role: "me", text: t },
      { id: replyId, role: "kivo", text: "", pending: true, actions: [] },
    ]);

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
        controller.signal,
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
        setMsgs((rows) =>
          rows.map((x) =>
            x.id === replyId && x.pending
              ? { ...x, pending: false, text: "回复中断，请先核对任务状态。" }
              : x,
          ),
        );
      }
    }
  };

  const modelName = llmProfile ? `${llmProfile.model}` : (active?.model ?? "未配置模型");
  const modelReady = Boolean(llmProfile && (llmProfile.hasKey || llmProfile.protocol === "ollama-native"));

  return (
    <div className="page-inner workdesk chat-studio">
      <Head title="对话与呼叫">
        {msgs.length > 1 && (
          <button className="btn ghost" onClick={() => void clear()} title="清空上下文">
            <RotateCcw />
            清空对话
          </button>
        )}
        <button className="btn" onClick={() => navigate("/models")}>
          <Cpu />
          {modelName}
        </button>
        <button className="btn primary" onClick={onCall}>
          <Phone />
          语音呼叫
        </button>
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
                <div key={m.id} className={`msg${m.role === "me" ? " me" : ""}`}>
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
                </div>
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
          <div className="chat-hint"><PermissionMode/>
            <Keyboard /> Enter 发送　·　Shift + Enter 换行 <div className="spacer" />
            {!ctx.isDemo && link.cloud === "online" && modelReady
              ? protocolLabel(llmProfile!.protocol) + " · 模型可用"
              : "本机指令可用"}
          </div>
        </div>
        <aside>
          <section>
            <h3>
              <Sparkles />
              本机快捷指令
            </h3>
            {QUICK.map((q) => (
              <button key={q} onClick={() => void send(q)}>
                {q}
                <ArrowUpRight />
              </button>
            ))}
          </section>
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
            <p>快捷指令直接调用 Kivo 功能。“派给”只创建草稿，普通模型对话可能触发操作与审批。</p>
          </section>
        </aside>
      </div>
    </div>
  );
}
