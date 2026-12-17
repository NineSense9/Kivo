import { useEffect, useMemo, useState, type DragEvent } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock3,
  FolderOpen,
  FolderSearch,
  History,
  Info,
  Laptop,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  XCircle,
} from "lucide-react";
import { AgentBot, AgentIcon, StateDot, useToast } from "../components/ui";
import type { AgentGroup } from "../lib/aggregate";
import { desktop } from "../lib/desktop";
import { basename, relTime } from "../lib/format";
import { hashQuery } from "../lib/router";
import { useKivo } from "../lib/store";

const TIER_LABEL = { observer: "只读观察", copilot: "半托管", autopilot: "全托管" } as const;
const RECENT_WS_KEY = "kivo:recent-workspaces";

const STARTERS: Array<{ label: string; prompt: string }> = [
  { label: "跑单测并修复", prompt: "跑一遍当前项目的单元测试，定位并修复所有失败的用例，最后汇总改动点。" },
  { label: "审查最近改动", prompt: "审查当前仓库最近未提交的改动，指出潜在 bug、边界条件和可精简的逻辑。" },
  { label: "排查报错根因", prompt: "查看最近的运行日志与错误堆栈，定位根因并给出最小可行修复方案。" },
  { label: "梳理代码与待办", prompt: "快速梳理当前工作目录的核心模块结构，列出接下来最值得推进的 3 项待办。" },
];

function readSavedWorkspaces(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_WS_KEY);
    const arr = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string" && x.trim().length > 0) : [];
  } catch {
    return [];
  }
}

function rememberWorkspace(dir: string): string[] {
  const clean = dir.trim();
  if (!clean) return readSavedWorkspaces();
  const next = [clean, ...readSavedWorkspaces().filter((x) => x.toLowerCase() !== clean.toLowerCase())].slice(0, 8);
  try {
    localStorage.setItem(RECENT_WS_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  return next;
}

export function Dispatch({ groups, navigate }: { groups: AgentGroup[]; navigate: (p: string) => void }) {
  const { dispatch, policy } = useKivo();
  const initial = hashQuery().get("agent") ?? groups.find((g) => g.canDispatch)?.type ?? "antigravity";
  const [agent, setAgent] = useState(initial);
  const group = groups.find((g) => g.type === agent) ?? groups[0];
  const hosts = group?.hosts.filter((h) => h.adapter.capabilities.l2Dispatch) ?? [];
  const [nodeId, setNodeId] = useState<string | undefined>(hosts[0]?.node.nodeId);
  const [savedWorkspaces, setSavedWorkspaces] = useState<string[]>(() => readSavedWorkspaces());
  const [workspace, setWorkspace] = useState(() => readSavedWorkspaces()[0] ?? "");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [toast, showToast] = useToast();

  const chosenNode = hosts.find((h) => h.node.nodeId === nodeId)?.node ?? hosts[0]?.node;

  // Merge user-picked recent folders + active sessions' workspaces + policy whitelist into 1-click quick chips.
  const recentWorkspaces = useMemo(() => {
    const out: string[] = [];
    const push = (w?: string) => {
      const v = w?.trim();
      if (!v || out.some((x) => x.toLowerCase() === v.toLowerCase())) return;
      out.push(v);
    };
    for (const w of savedWorkspaces) push(w);
    for (const s of group?.sessions ?? []) push(s.workspacePath);
    for (const g of groups) {
      for (const s of g.sessions) push(s.workspacePath);
    }
    for (const w of policy?.workspaceWhitelist ?? []) push(w);
    return out.slice(0, 6);
  }, [savedWorkspaces, group, groups, policy]);

  useEffect(() => {
    if (!workspace && recentWorkspaces[0]) {
      setWorkspace(recentWorkspaces[0]);
    }
  }, [recentWorkspaces, workspace]);

  const browseFolder = async () => {
    if (!desktop?.pickDirectory) {
      showToast("浏览器模式不支持系统文件夹弹窗，可在下方点选常用目录或手动输入");
      return;
    }
    const picked = await desktop.pickDirectory(workspace || undefined);
    if (picked) {
      setWorkspace(picked);
      setSavedWorkspaces(rememberWorkspace(picked));
    }
  };

  const onDropFolder = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0] as (File & { path?: string }) | undefined;
    if (file?.path) {
      setWorkspace(file.path);
      setSavedWorkspaces(rememberWorkspace(file.path));
      showToast(`已填入目录：${basename(file.path) || file.path}`);
    }
  };

  const preview = useMemo(() => {
    if (!policy) return { tone: "info" as const, outcome: "节点默认策略", text: "未读取到权限配置，将使用节点默认策略。" };
    if (policy.tier === "observer") return { tone: "err" as const, outcome: "将被拦截", text: "当前为「只读观察」模式，所有远程派活都会被拒绝。" };
    const wl = policy.workspaceWhitelist;
    const inWl = wl.length === 0 || (workspace && wl.some((w) => workspace.toLowerCase().startsWith(w.toLowerCase())));
    if (!inWl) return { tone: "warn" as const, outcome: "需人工审批", text: "目录不在白名单内，任务会先进入审批中心等待你确认。" };
    if (chosenNode && !chosenNode.online) return { tone: "warn" as const, outcome: "离线排队", text: "目标设备当前离线，任务会暂存云端，上线后自动执行。" };
    return { tone: "ok" as const, outcome: "直接执行", text: "符合双重安全策略，下发后会立即启动执行。" };
  }, [policy, workspace, chosenNode]);

  const submit = async () => {
    if (!prompt.trim() || !group || hosts.length === 0) return;
    setBusy(true);
    setResult(null);
    if (workspace.trim()) setSavedWorkspaces(rememberWorkspace(workspace));
    try {
      const r = await dispatch({
        nodeId: chosenNode?.nodeId,
        adapterType: group.type,
        prompt: prompt.trim(),
        workspacePath: workspace.trim() || undefined,
        source: "pet",
      });
      setResult({ ok: r.dispatched || Boolean(r.queued) || Boolean(r.requiresApproval), message: r.message });
      if (r.dispatched) {
        showToast(`已派发给 ${group.meta.name} ✓`);
        setPrompt("");
      }
    } catch (e) {
      setResult({ ok: false, message: e instanceof Error ? e.message : "派发失败" });
    } finally {
      setBusy(false);
    }
  };

  const accent = group?.meta.accent ?? "#60a5fa";
  const recentSessions = (group?.sessions ?? []).slice(0, 4);

  return (
    <div className="page-inner dispatch-page" style={{ ["--accent" as string]: accent }}>
      <div className="page-head">
        <div>
          <div className="page-title">派发任务</div>
          <div className="page-desc">选好 Agent、设备与项目目录，写下一句话即可跨机调度；云端与本机双层策略会自动护航。</div>
        </div>
        <div className="page-actions">
          <button className="btn sm" onClick={() => navigate("/policy")}>
            <ShieldCheck />
            策略 · {policy ? TIER_LABEL[policy.tier] : "默认"}
          </button>
        </div>
      </div>

      {/* Top visual Agent roster deck */}
      <section className="dispatch-roster" aria-label="选择目标 Agent">
        {groups.map((g) => {
          const selected = group?.type === g.type;
          const busyNow = g.active.length > 0;
          return (
            <button
              key={g.type}
              type="button"
              className={`d-agent${selected ? " on" : ""}${!g.canDispatch ? " locked" : ""}`}
              style={{ ["--a-accent" as string]: g.meta.accent }}
              disabled={!g.canDispatch}
              title={g.canDispatch ? `派发给 ${g.meta.name}` : `${g.meta.name} 当前为仅监控模式（未检测到 CLI 派活入口）`}
              onClick={() => {
                setAgent(g.type);
                setNodeId(g.hosts.find((h) => h.adapter.capabilities.l2Dispatch)?.node.nodeId);
              }}
            >
              <div className="d-agent-top">
                <AgentIcon type={g.type} size={34} />
                <div className="d-agent-bot">
                  <AgentBot
                    type={g.type}
                    state={selected ? (busyNow ? g.state : "running") : g.state}
                    activity={selected ? (busyNow ? undefined : "typing") : undefined}
                    size={40}
                    shadow={false}
                    tool={g.lead?.currentTool}
                    step={g.lead?.currentStep}
                    seed={`disp-${g.type}`}
                  />
                </div>
              </div>
              <div className="d-agent-name">{g.meta.name}</div>
              <div className="d-agent-sub">
                {g.canDispatch ? (
                  <>
                    <StateDot state={g.state} />
                    <span>{busyNow ? `${g.active.length} 任务运行中` : "空闲可接单"}</span>
                    <span className="dim">· {g.hosts.length} 台</span>
                  </>
                ) : (
                  <span className="dim">仅实时监控 · 不可派活</span>
                )}
              </div>
            </button>
          );
        })}
      </section>

      <div className="dispatch-grid">
        {/* Left: Unified Command Composer */}
        <section
          className={`card mission-box${dragOver ? " drag-over" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={onDropFolder}
        >
          <div className="composer-top">
            <div className="composer-ctx-group">
              <span className="composer-ctx-label">
                <Laptop />
                设备
              </span>
              <div className="composer-pills">
                {hosts.length === 0 ? (
                  <span className="muted" style={{ fontSize: 12 }}>
                    暂无可派活设备
                  </span>
                ) : (
                  hosts.map((h) => (
                    <button
                      key={h.node.nodeId}
                      type="button"
                      className={`c-pill${chosenNode?.nodeId === h.node.nodeId ? " on" : ""}`}
                      onClick={() => setNodeId(h.node.nodeId)}
                    >
                      <span className={`dot ${h.node.online ? "ok" : "muted"}`} />
                      <span>{h.node.displayName}</span>
                      <span className="dim">{h.node.online ? "在线" : "离线排队"}</span>
                    </button>
                  ))
                )}
              </div>
            </div>

            <div className="composer-ctx-group composer-ws">
              <span className="composer-ctx-label">
                <FolderOpen />
                目录
              </span>
              <div className="composer-ws-box">
                <input
                  className="composer-ws-input mono"
                  placeholder="可选，点右侧选择或拖入文件夹"
                  value={workspace}
                  onChange={(e) => setWorkspace(e.target.value)}
                />
                {workspace && (
                  <button type="button" className="composer-ws-clear" onClick={() => setWorkspace("")} title="不指定工作目录">
                    ×
                  </button>
                )}
                <button
                  type="button"
                  className="composer-browse"
                  onClick={() => void browseFolder()}
                  title="打开系统文件夹选择器"
                >
                  <FolderSearch />
                  选择文件夹
                </button>
              </div>
            </div>
          </div>

          {recentWorkspaces.length > 0 && (
            <div className="composer-ws-quick">
              <span className="dim">常用目录</span>
              {recentWorkspaces.map((w) => (
                <button
                  key={w}
                  type="button"
                  className={`ws-chip mono${workspace.toLowerCase() === w.toLowerCase() ? " on" : ""}`}
                  onClick={() => {
                    setWorkspace(w);
                    setSavedWorkspaces(rememberWorkspace(w));
                  }}
                  title={w}
                >
                  <FolderOpen />
                  {basename(w) || w}
                </button>
              ))}
              {workspace && (
                <button type="button" className="ws-chip ghost" onClick={() => setWorkspace("")}>
                  不限目录
                </button>
              )}
            </div>
          )}

          <div className="composer-body">
            <textarea
              className="composer-textarea"
              placeholder={`告诉 ${group?.meta.name ?? "Agent"} 你想做什么…\n例如：跑一遍单元测试，把失败的用例修好，并总结修改了哪些文件`}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void submit();
              }}
            />

            <div className="composer-starters">
              <span className="composer-starters-tag">
                <Sparkles />
                快捷指令
              </span>
              {STARTERS.map((st) => (
                <button
                  key={st.label}
                  type="button"
                  className="starter-chip"
                  onClick={() => setPrompt(st.prompt)}
                >
                  {st.label}
                </button>
              ))}
            </div>
          </div>

          {result && (
            <div className="composer-result-wrap">
              <div className={`banner ${result.ok ? "info" : ""}`} style={{ marginBottom: 0 }}>
                {result.ok ? <CheckCircle2 /> : <Info />}
                <span className="grow">{result.message}</span>
                {result.ok && (
                  <button
                    className="btn sm"
                    onClick={() =>
                      navigate(result.message.includes("审批") || result.message.includes("approval") ? "/approvals" : `/agent/${group?.type ?? agent}`)
                    }
                  >
                    查看进度
                    <ArrowUpRight />
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="composer-foot">
            <div className={`preflight-pill tone-${preview.tone}`} title={preview.text}>
              {preview.tone === "ok" ? (
                <CheckCircle2 />
              ) : preview.tone === "err" ? (
                <XCircle />
              ) : (
                <AlertTriangle />
              )}
              <span>{preview.outcome}</span>
              <span className="preflight-note truncate">{preview.text}</span>
            </div>

            <div className="hstack" style={{ gap: 10, flexShrink: 0 }}>
              <kbd className="kbd">Ctrl ↵</kbd>
              <button
                type="button"
                className="btn primary composer-send"
                disabled={busy || !prompt.trim() || hosts.length === 0}
                onClick={() => void submit()}
              >
                <Send />
                {busy ? "派发中…" : `派发给 ${group?.meta.short ?? "Agent"}`}
              </button>
            </div>
          </div>
        </section>

        {/* Right rail: Flight Check Pipeline + Recent Sessions */}
        <aside className="dispatch-rail">
          <div className="card flight-card">
            <div className="flight-head">
              <div className="hstack" style={{ gap: 10 }}>
                {group && <AgentIcon type={group.type} size={28} />}
                <div>
                  <div className="flight-title">调度链路预演</div>
                  <div className="dim" style={{ fontSize: 11.5 }}>
                    {group?.meta.name} @ {chosenNode?.displayName ?? "未选设备"}
                  </div>
                </div>
              </div>
              <span className={`pill sm ${preview.tone === "ok" ? "ok" : preview.tone === "err" ? "err" : "warn"}`}>
                {policy ? TIER_LABEL[policy.tier] : "默认"}
              </span>
            </div>

            <div className="flight-steps">
              <div className="flight-step">
                <span className={`flight-dot ${preview.tone === "err" ? "err" : "ok"}`}>
                  {preview.tone === "err" ? <ShieldAlert /> : <ShieldCheck />}
                </span>
                <div>
                  <div className="flight-step-name">1. 云端策略校验</div>
                  <div className="flight-step-sub">
                    {policy?.tier === "observer" ? "只读模式将拦截所有写入与派活" : "校验权限档位与目录白名单"}
                  </div>
                </div>
              </div>

              <div className="flight-step">
                <span className={`flight-dot ${chosenNode?.online ? "ok" : "warn"}`}>
                  {chosenNode?.online ? <Terminal /> : <Clock3 />}
                </span>
                <div>
                  <div className="flight-step-name">2. 本机节点复核</div>
                  <div className="flight-step-sub">
                    {chosenNode?.online ? `${chosenNode.displayName} 在线 · 本地拒绝优先` : "设备离线 · 将进入持久化队列"}
                  </div>
                </div>
              </div>

              <div className="flight-step">
                <span className={`flight-dot ${preview.tone === "ok" ? "run" : preview.tone === "err" ? "err" : "warn"}`}>
                  {preview.tone === "ok" ? <Send /> : preview.tone === "err" ? <XCircle /> : <AlertTriangle />}
                </span>
                <div>
                  <div className="flight-step-name">3. {preview.outcome}</div>
                  <div className="flight-step-sub">
                    敏感动作（删文件 / git push / 桌面操控）会触发人工确认
                  </div>
                </div>
              </div>
            </div>

            <button className="btn sm" style={{ width: "100%", marginTop: 12 }} onClick={() => navigate("/policy")}>
              <ShieldCheck />
              管理白名单与权限档位
            </button>
          </div>

          {recentSessions.length > 0 && (
            <div className="card recent-card">
              <div className="card-head" style={{ paddingBottom: 8 }}>
                <div className="card-title">
                  <History />
                  {group?.meta.short} 最近任务
                </div>
                <button className="tl-link" onClick={() => group && navigate(`/agent/${group.type}`)}>
                  详情
                </button>
              </div>
              <div className="recent-list">
                {recentSessions.map((s) => (
                  <div key={`${s.nodeId}:${s.sessionId}`} className="recent-row">
                    <button
                      type="button"
                      className="recent-main"
                      onClick={() => navigate(`/agent/${s.adapterType}`)}
                      title={s.title}
                    >
                      <StateDot state={s.state} />
                      <span className="truncate">{s.title}</span>
                    </button>
                    <div className="recent-sub">
                      <span>{relTime(s.updatedAt)}</span>
                      {s.workspacePath && (
                        <button
                          type="button"
                          className="recent-ws mono"
                          onClick={() => {
                            setWorkspace(s.workspacePath ?? "");
                            if (s.workspacePath) setSavedWorkspaces(rememberWorkspace(s.workspacePath));
                          }}
                          title={`填入目录：${s.workspacePath}`}
                        >
                          用此目录 · {basename(s.workspacePath)}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </aside>
      </div>
      {toast}
    </div>
  );
}
