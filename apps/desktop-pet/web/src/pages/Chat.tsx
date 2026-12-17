import { useEffect, useRef, useState } from "react";
import { ArrowUp, Cpu, Phone, Sparkles } from "lucide-react";
import { KivoAvatar } from "../components/ui";
import { useKivo } from "../lib/store";
import { useModelProfiles, protocolLabel } from "../lib/models";

interface Msg {
  id: number;
  role: "me" | "kivo";
  text: string;
  pending?: boolean;
}

const QUICK = ["现在谁在干活？", "汇总一下各设备的任务进度", "有没有需要我确认的操作？", "哪个 Agent 输出最快？"];

export function Chat({ onCall, navigate }: { onCall: () => void; navigate: (p: string) => void }) {
  const { chat, llmProfile, link } = useKivo();
  const { active } = useModelProfiles();
  const [msgs, setMsgs] = useState<Msg[]>([
    { id: 0, role: "kivo", text: "你好，我是 Kivo。我能看到你所有设备上的 Agent 在做什么，问我任何事情，或者直接点右上角呼叫我。" },
  ]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [msgs]);

  const send = async (text: string) => {
    const t = text.trim();
    if (!t || busy) return;
    setInput("");
    setBusy(true);
    const id = Date.now();
    setMsgs((m) => [...m, { id, role: "me", text: t }, { id: id + 1, role: "kivo", text: "", pending: true }]);
    try {
      const reply = await chat(t);
      setMsgs((m) => m.map((x) => (x.id === id + 1 ? { ...x, text: reply, pending: false } : x)));
    } catch (e) {
      setMsgs((m) => m.map((x) => (x.id === id + 1 ? { ...x, text: `出错了：${e instanceof Error ? e.message : String(e)}`, pending: false } : x)));
    } finally {
      setBusy(false);
    }
  };

  const modelName = llmProfile ? `${llmProfile.model}` : (active?.model ?? "未配置模型");

  return (
    <div className="page-inner">
      <div className="page-head">
        <div>
          <div className="page-title">对话与呼叫</div>
          <div className="page-desc">不依赖任何第三方 IM。Kivo 用你自己接入的模型，结合实时的多机 Agent 状态回答你。</div>
        </div>
        <div className="page-actions">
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
                <div className="msg-bubble">
                  {m.pending ? (
                    <span className="typing">
                      <i />
                      <i />
                      <i />
                    </span>
                  ) : (
                    m.text
                  )}
                </div>
              </div>
            ))}
          </div>
          <div className="composer">
            <textarea
              className="textarea"
              rows={1}
              placeholder={link.cloud === "online" ? "问 Kivo 任何事…（Enter 发送，Shift+Enter 换行）" : "云端服务未连接，启动 npm run dev:cloud 后即可对话"}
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
                {llmProfile ? `${protocolLabel(llmProfile.protocol)} · ${llmProfile.hasKey || llmProfile.protocol === "ollama-native" ? "已就绪" : "缺少 API Key"}` : "尚未连接云端模型"}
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
