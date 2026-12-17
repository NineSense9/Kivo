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
  actions?: ChatActionOutcome[];
}

const WELCOME: Msg = {
  id: 0,
  role: "kivo",
  text: "你好，我是 Kivo。我能实时看到你所有设备上的 Agent、子代理和任务进度；你也可以直接对我说“让 Codex 在 D:\\Kivo 跑一下测试”来自然语言派活，或点右上角语音呼叫我。",
};

const QUICK = [
  "现在谁在干活？进度怎么样？",
  "汇总一下本机各 Agent 的支持能力和最近任务",
  "有没有等待我确认的审批操作？",
  "哪个 Agent 当前输出速度最快？",
];

export function Chat({ onCall, navigate }: { onCall: () => void; navigate: (p: string) => void }) {
  const { chatStream, resetChat, llmProfile, link } = useKivo();
  const { active } = useModelProfiles();
  const [msgs, setMsgs] = useState<Msg[]>([WELCOME]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [msgs]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const clear = async () => {
    abortRef.current?.abort();
    setBusy(false);
    setMsgs([WELCOME]);
    await resetChat();
  };

  const send = async (text: string) => {
    const t = text.trim();
    if (!t || busy) return;
    setInput("");
    setBusy(true);
    const id = Date.now();
    const replyId = id + 1;
    setMsgs((m) => [...m, { id, role: "me", text: t }, { id: replyId, role: "kivo", text: "", pending: true, actions: [] }]);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await chatStream(
        t,
        (ev) => {
          if (ev.type === "token" && ev.text) {
            setMsgs((m) =>
              m.map((x) => (x.id === replyId ? { ...x, text: x.text + ev.text, pending: false } : x))
            );
          } else if (ev.type === "action" && ev.action) {
            setMsgs((m) =>
              m.map((x) =>
                x.id === replyId ? { ...x, actions: [...(x.actions ?? []), ev.action!], pending: false } : x
              )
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
                  : x
              )
            );
          } else if (ev.type === "error") {
            setMsgs((m) =>
              m.map((x) => (x.id === replyId ? { ...x, text: `出错了：${ev.error ?? "流式连接中断"}`, pending: false } : x))
            );
          }
        },
        controller.signal
      );
    } catch (e) {
      if (!controller.signal.aborted) {
        setMsgs((m) =>
          m.map((x) =>
            x.id === replyId ? { ...x, text: `出错了：${e instanceof Error ? e.message : String(e)}`, pending: false } : x
          )
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const modelName = llmProfile ? `${llmProfile.model}` : (active?.model ?? "未配置模型");
  const modelReady = Boolean(llmProfile && (llmProfile.hasKey || llmProfile.protocol === "ollama-native"));

  return (
    <div className="page-inner">
      <div className="page-head">
        <div>
          <div className="page-title">对话与呼叫</div>
          <div className="page-desc">流式直连你自己的模型：实时感知多机 Agent 状态，也支持用自然语言派活或处理审批（全链路过权限策略校验）。</div>
        </div>
        <div className="page-actions">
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
        </div>
      </div>

      <div className="chat-layout">
        <div className="card chat-pane">
          <div className="chat-scroll" ref={scroller}>
            {msgs.map((m) => (
              <div key={m.id} className={`msg${m.role === "me" ? " me" : ""}`}>
                {m.role === "kivo" && <KivoAvatar mood={m.pending ? "thinking" : "idle"} size={32} shadow={false} />}
                <div className="msg-bubble" style={{ whiteSpace: "pre-wrap" }}>
                  {m.pending && !m.text ? (
                    <span className="typing">
                      <i />
                      <i />
                      <i />
                    </span>
                  ) : (
                    <>
                      {m.text}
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
            ))}
          </div>
          <div className="composer">
            <textarea
              className="textarea"
              rows={1}
              placeholder={link.cloud === "online" ? "问 Kivo 任何事，或直接说“让 Codex 在 D:\\Kivo …”" : "云端服务未连接，启动 npm run dev:cloud 后即可对话"}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send(input);
                }
              }}
            />
            <button className="btn primary icon" disabled={busy || !input.trim()} onClick={() => void send(input)}>
              <ArrowUp />
            </button>
          </div>
        </div>

        <div className="stack">
          <div className="card card-pad stack" style={{ alignItems: "center", textAlign: "center" }}>
            <KivoAvatar mood={busy ? "thinking" : "idle"} size={96} activity={busy ? "thinking" : "chatting"} />
            <div>
              <div style={{ fontWeight: 800, fontSize: 16 }}>Kivo</div>
              <div className="muted" style={{ fontSize: 12.5 }}>
                {llmProfile
                  ? `${protocolLabel(llmProfile.protocol)} · ${modelReady ? "已就绪" : "缺少 API Key"}`
                  : "尚未连接云端模型"}
              </div>
            </div>
            <button className="btn primary" style={{ width: "100%" }} onClick={onCall}>
              <Phone />
              开始语音通话
            </button>
          </div>
          <div className="card card-pad stack">
            <div className="card-title">
              <Sparkles />
              试试这样问
            </div>
            {QUICK.map((q) => (
              <button key={q} className="chip" style={{ justifyContent: "flex-start" }} onClick={() => void send(q)}>
                {q}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
