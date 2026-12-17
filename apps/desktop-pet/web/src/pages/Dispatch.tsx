import { useMemo, useState } from "react";
import { CheckCircle2, FolderOpen, Info, Send, ShieldCheck } from "lucide-react";
import { AgentIcon, useToast } from "../components/ui";
import type { AgentGroup } from "../lib/aggregate";
import { hashQuery } from "../lib/router";
import { useKivo } from "../lib/store";

const TIER_LABEL = { observer: "只读观察", copilot: "半托管", autopilot: "全托管" } as const;

export function Dispatch({ groups, navigate }: { groups: AgentGroup[]; navigate: (p: string) => void }) {
  const { dispatch, policy } = useKivo();
  const initial = hashQuery().get("agent") ?? groups.find((g) => g.canDispatch)?.type ?? "antigravity";
  const [agent, setAgent] = useState(initial);
  const group = groups.find((g) => g.type === agent);
  const hosts = group?.hosts.filter((h) => h.adapter.capabilities.l2Dispatch) ?? [];
  const [nodeId, setNodeId] = useState<string | undefined>(hosts[0]?.node.nodeId);
  const [workspace, setWorkspace] = useState("");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [toast, showToast] = useToast();

  const chosenNode = hosts.find((h) => h.node.nodeId === nodeId)?.node ?? hosts[0]?.node;

  const preview = useMemo(() => {
    if (!policy) return { tone: "info", text: "未读取到权限配置，将使用节点默认策略。" };
    if (policy.tier === "observer") return { tone: "err", text: "当前为「只读观察」模式，所有派活都会被拒绝。" };
    const wl = policy.workspaceWhitelist;
    const inWl = wl.length === 0 || (workspace && wl.some((w) => workspace.toLowerCase().startsWith(w.toLowerCase())));
    if (!inWl) return { tone: "warn", text: "工作目录不在白名单内，任务会先进入审批中心等待你确认。" };
    if (chosenNode && !chosenNode.online) return { tone: "warn", text: "目标设备离线，任务会进入离线队列，设备上线后自动执行。" };
    return { tone: "ok", text: "符合当前策略，将直接下发执行。" };
  }, [policy, workspace, chosenNode]);

  const submit = async () => {
    if (!prompt.trim()) return;
    setBusy(true);
    setResult(null);
    try {
      const r = await dispatch({ nodeId: chosenNode?.nodeId, adapterType: agent, prompt: prompt.trim(), workspacePath: workspace.trim() || undefined, source: "pet" });
      setResult({ ok: r.dispatched || Boolean(r.queued) || Boolean(r.requiresApproval), message: r.message });
      if (r.dispatched) {
        showToast("任务已下发 ✓");
        setPrompt("");
      }
    } catch (e) {
      setResult({ ok: false, message: e instanceof Error ? e.message : "派发失败" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page-inner">
      <div className="page-head">
        <div>
          <div className="page-title">派发任务</div>
          <div className="page-desc">把一句话交给任意设备上的任意 Agent。Kivo 会先经过云端与本机的双重权限校验，再决定直接执行、排队还是等你批准。</div>
        </div>
      </div>

      <div className="grid" style={{ gridTemplateColumns: "minmax(0, 1fr) 320px", alignItems: "start" }}>
        <div className="card card-pad stack">
          <div className="field">
            <div className="field-label">1 · 选择 Agent</div>
            <div className="choice-grid">
              {groups.map((g) => (
                <button
                  key={g.type}
                  className={`choice${agent === g.type ? " on" : ""}`}
                  disabled={!g.canDispatch}
                  title={g.canDispatch ? "" : "该 Agent 暂不支持远程派活（仅监控）"}
                  onClick={() => {
                    setAgent(g.type);
                    setNodeId(g.hosts.find((h) => h.adapter.capabilities.l2Dispatch)?.node.nodeId);
                  }}
                >
                  <span style={{ opacity: g.canDispatch ? 1 : 0.5, filter: g.canDispatch ? undefined : "grayscale(1)" }}>
                    <AgentIcon type={g.type} size={44} />
                  </span>
                  <span className="choice-name">{g.meta.name}</span>
                  <span className="choice-sub">{g.canDispatch ? `${g.hosts.length} 台设备` : "仅监控"}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <div className="field-label">2 · 目标设备</div>
            <div className="chips">
              {hosts.length === 0 && <span className="muted">没有可以接收此 Agent 任务的设备</span>}
              {hosts.map((h) => (
                <button key={h.node.nodeId} className={`chip${chosenNode?.nodeId === h.node.nodeId ? " on" : ""}`} onClick={() => setNodeId(h.node.nodeId)}>
                  <span className={`dot ${h.node.online ? "ok" : "muted"}`} />
                  {h.node.displayName}
                  <span className="dim">{h.node.online ? "在线" : "离线排队"}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <div className="field-label">3 · 工作目录（可选）</div>
            <div style={{ position: "relative" }}>
              <FolderOpen style={{ position: "absolute", left: 12, top: 11, width: 16, height: 16, color: "var(--text-3)" }} />
              <input className="input mono" style={{ paddingLeft: 36 }} placeholder="例如 D:\Kivo" value={workspace} onChange={(e) => setWorkspace(e.target.value)} />
            </div>
          </div>

          <div className="field">
            <div className="field-label">4 · 任务描述</div>
            <textarea className="textarea" placeholder="例如：跑一遍单元测试，把失败的用例修好，然后告诉我改了什么" value={prompt} onChange={(e) => setPrompt(e.target.value)} onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void submit();
            }} />
            <div className="field-hint">Ctrl + Enter 快速发送</div>
          </div>

          {result && (
            <div className={`banner ${result.ok ? "info" : ""}`} style={{ marginBottom: 0 }}>
              {result.ok ? <CheckCircle2 /> : <Info />}
              <span className="grow">{result.message}</span>
              {result.ok && (
                <button className="btn sm" onClick={() => navigate(result.message.includes("审批") || result.message.includes("approval") ? "/approvals" : `/agent/${agent}`)}>
                  查看
                </button>
              )}
            </div>
          )}

          <div className="row-between">
            <span className="muted" style={{ fontSize: 12.5 }}>
              将发送给 <b style={{ color: "var(--text-0)" }}>{group?.meta.name}</b>
              {chosenNode ? ` @ ${chosenNode.displayName}` : ""}
            </span>
            <button className="btn primary" disabled={busy || !prompt.trim() || hosts.length === 0} onClick={() => void submit()}>
              <Send />
              {busy ? "派发中…" : "派发任务"}
            </button>
          </div>
        </div>

        <div className="card card-pad stack">
          <div className="card-title">
            <ShieldCheck />
            权限预检
          </div>
          <div>
            <div className="muted" style={{ fontSize: 12.5 }}>当前策略</div>
            <div style={{ fontWeight: 800, fontSize: 18, marginTop: 2 }}>{policy ? TIER_LABEL[policy.tier] : "—"}</div>
          </div>
          <div className={`banner ${preview.tone === "ok" ? "info" : ""}`} style={{ marginBottom: 0 }}>
            <Info />
            <span className="grow">{preview.text}</span>
          </div>
          <div className="divider" />
          <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.7 }}>
            · 删除文件、git push、跨机器执行、桌面操控等敏感动作会强制弹出审批。
            <br />· 本机节点会再独立校验一次，本地拒绝优先。
          </div>
          <button className="btn sm" onClick={() => navigate("/policy")}>
            调整权限策略
          </button>
        </div>
      </div>
      {toast}
    </div>
  );
}
