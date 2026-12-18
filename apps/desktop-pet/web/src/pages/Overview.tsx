import { Activity, ArrowUpRight, BarChart3, Gauge, MonitorSmartphone, Phone, Send, ShieldAlert, SlidersHorizontal, Zap } from "lucide-react";
import { AgentBot, AgentIcon, OsIcon, Sparkline, StateDot, TpsChip } from "../components/ui";
import { ACTIVITY_LABEL } from "../components/pixel/sprites";
import { activityFor } from "../lib/activity";
import type { AgentGroup } from "../lib/aggregate";
import { agentMeta, STATE_META } from "../lib/agents";
import { fmtNum, fmtTps, greeting, relTime } from "../lib/format";
import { sessionDisplayTitle } from "../lib/settings";
import { useKivo } from "../lib/store";
import { useEffect, useRef, useState } from "react";

interface Props {
  groups: AgentGroup[];
  hiddenCount?: number;
  navigate: (path: string) => void;
  onCall: () => void;
  onManageAgents?: () => void;
}

function bubbleText(g: AgentGroup): { text: string; tone?: string } {
  if (!g.installed) return { text: "还没有安装", tone: "quiet" };
  if (!g.online) return { text: "设备离线，休息中…", tone: "quiet" };
  if (g.state === "waiting_approval") return { text: `等你批准：${g.approvals[0]?.title ?? "一项操作"}`, tone: "warn" };
  if (g.state === "error") return { text: `出了点问题：${g.lead?.currentStep ?? g.lead?.title ?? ""}`, tone: "warn" };
  if (g.active.length > 0) return { text: g.lead?.currentStep ?? g.lead?.title ?? "正在工作" };
  if (g.state === "done") return { text: "刚完成一项任务 ✓" };
  const idleMin = g.lastActivityMs ? (Date.now() - g.lastActivityMs) / 60000 : Infinity;
  return { text: idleMin > 30 ? "Zzz… 有活叫我" : "空闲中，随时待命", tone: "quiet" };
}

export function Overview({ groups, hiddenCount = 0, navigate, onCall, onManageAgents }: Props) {
  const { nodes, settings, events, localNodeId } = useKivo();
  const hiddenSet = new Set(settings.hiddenAgents ?? []);
  const installed = groups.filter((g) => g.installed);
  const working = groups.filter((g) => g.active.length > 0);
  const approvals = groups.reduce((n, g) => n + g.approvals.length, 0);
  const totalTps = groups.reduce((n, g) => n + g.tokPerSec, 0);
  const online = nodes.filter((n) => n.online);
  const runningSessions = groups.reduce((n, g) => n + g.active.length, 0);
  const recentOutput = groups.flatMap((g) => g.sessions).reduce((n, s) => n + (s.outputTokens ?? 0), 0);

  const agentStats = installed.map((g) => {
    const outTok = g.sessions.reduce((sum, s) => sum + (s.outputTokens ?? 0), 0);
    const tpsSamples = g.sessions.map((s) => s.tokPerSec ?? 0).filter((v) => v > 0);
    const peakTps = tpsSamples.length ? Math.max(...tpsSamples) : 0;
    return {
      group: g,
      outTok,
      peakTps,
      sessions: g.sessions.length,
      active: g.active.length,
    };
  });
  const maxAgentTok = Math.max(1, ...agentStats.map((x) => x.outTok));

  // keep a short rolling history of the cluster-wide speed for the KPI sparkline
  const [tpsHistory, setTpsHistory] = useState<number[]>([]);
  const lastPush = useRef(0);
  useEffect(() => {
    if (Date.now() - lastPush.current < 1500) return;
    lastPush.current = Date.now();
    setTpsHistory((h) => [...h.slice(-29), Math.round(totalTps * 10) / 10]);
  }, [totalTps]);

  const name = settings.userName || nodes.find((n) => n.nodeId === localNodeId)?.displayName || "";

  const feed = events.filter((e) => !hiddenSet.has(e.adapterType)).slice(0, 7);
  const sessionFeed = nodes
    .flatMap((n) => n.sessions.filter((s) => !hiddenSet.has(s.adapterType)).map((s) => ({ s, node: n })))
    .sort((a, b) => Date.parse(b.s.updatedAt) - Date.parse(a.s.updatedAt))
    .slice(0, 7);

  return (
    <div className="page-inner">
      <div className="hero">
        <div>
          <div className="hero-hello">
            {greeting()}
            {name ? "，" : ""}
            <span>{name}</span>
          </div>
          <div className="hero-sub">
            {working.length > 0 ? (
              <>
                <b>{working.length}</b> 个 Agent 正在为你工作
              </>
            ) : (
              "所有 Agent 都在待命"
            )}
            {approvals > 0 && (
              <>
                ，<b style={{ color: "var(--warn)" }}>{approvals}</b> 项操作等你确认
              </>
            )}
            {" · "}
            {online.length}/{nodes.length} 台设备在线
          </div>
        </div>
        <div className="page-actions">
          <button className="btn" onClick={onCall}>
            <Phone />
            呼叫
          </button>
          <button className="btn primary" onClick={() => navigate("/dispatch")}>
            <Send />
            派发任务
          </button>
        </div>
      </div>

      <section className="stage">
        <div className="stage-floor" />
        <div className="stage-head">
          <div className="card-title">
            <Activity />
            Agent 工位
          </div>
          <div className="hstack" style={{ gap: 10 }}>
            <span className="card-sub">点击任意机器人查看任务细节</span>
            {onManageAgents && (
              <button type="button" className="btn sm ghost" onClick={onManageAgents}>
                <SlidersHorizontal />
                管理显示{hiddenCount > 0 ? `（已隐藏 ${hiddenCount}）` : ""}
              </button>
            )}
          </div>
        </div>
        {groups.length === 0 ? (
          <div style={{ padding: "36px 20px", textAlign: "center" }}>
            <div className="muted" style={{ marginBottom: 12 }}>当前隐藏了所有 Agent 工位</div>
            {onManageAgents && (
              <button type="button" className="btn primary sm" onClick={onManageAgents}>
                <SlidersHorizontal />
                重新开启 Agent
              </button>
            )}
          </div>
        ) : (
        <div className="stage-grid">
          {groups.slice(0, 8).map((g) => {
            const b = bubbleText(g);
            return (
              <button
                key={g.type}
                className={`desk${g.active.length > 0 || g.state === "waiting_approval" ? " is-active" : ""}`}
                style={{ ["--accent" as string]: g.meta.accent }}
                onClick={() => navigate(`/agent/${g.type}`)}
              >
                <div className={`bubble ${b.tone ?? ""}`} key={b.text}>
                  {b.text}
                </div>
                <div className="desk-spot" />
                <AgentBot type={g.type} state={g.state} size={96} lastActivityMs={g.lastActivityMs} tool={g.lead?.currentTool} step={g.lead?.currentStep} />
                <div className="desk-pad" />
                <div className="desk-name hstack" style={{ gap: 8, justifyContent: "center" }}>
                  <AgentIcon type={g.type} size={20} />
                  {g.meta.name}
                </div>
                <div className="desk-meta">
                  {g.installed
                    ? `${ACTIVITY_LABEL[activityFor(g.state, { tool: g.lead?.currentTool, step: g.lead?.currentStep, lastActivityMs: g.lastActivityMs })]} · ${g.hosts.length} 台设备 · ${g.sessions.length} 个会话`
                    : g.meta.vendor}
                </div>
                <div className="desk-foot">
                  <span className={`pill sm ${STATE_META[g.state].tone}`}>
                    <span className={`dot ${STATE_META[g.state].tone}`} />
                    {STATE_META[g.state].label}
                  </span>
                  <TpsChip value={g.tokPerSec} />
                  {g.activeSubagents > 0 && (
                    <span className="pill sm run" title={`${g.activeSubagents} 个子代理正在并行工作`}>
                      +{g.activeSubagents} 子代理
                    </span>
                  )}
                  {g.lead?.progress && g.active.length > 0 && (
                    <span className="tag num">
                      {g.lead.progress.done}/{g.lead.progress.total}
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
        )}
      </section>

      <div className="grid g-4" style={{ marginBottom: 16 }}>
        <div className="card kpi">
          <div className="kpi-label">
            <span className="kpi-icon" style={{ color: "#93c5fd" }}>
              <Gauge />
            </span>
            实时总输出速度
          </div>
          <div className="kpi-value">
            {fmtTps(totalTps)}
            <small>tok/s</small>
          </div>
          <div className="kpi-foot">{runningSessions} 个会话正在生成</div>
          <div className="kpi-spark">
            <Sparkline data={tpsHistory.length > 1 ? tpsHistory : [0, 0]} width={130} height={46} />
          </div>
        </div>
        <div className="card kpi">
          <div className="kpi-label">
            <span className="kpi-icon" style={{ color: "#5eead4" }}>
              <Zap />
            </span>
            活跃 Agent
          </div>
          <div className="kpi-value">
            {working.length}
            <small>/ {installed.length}</small>
          </div>
          <div className="kpi-foot">近期输出 {fmtNum(recentOutput)} tokens</div>
        </div>
        <div className="card kpi">
          <div className="kpi-label">
            <span className="kpi-icon" style={{ color: "#c4b5fd" }}>
              <MonitorSmartphone />
            </span>
            在线设备
          </div>
          <div className="kpi-value">
            {online.length}
            <small>/ {nodes.length}</small>
          </div>
          <div className="kpi-foot">{nodes.length - online.length > 0 ? `${nodes.length - online.length} 台离线，任务会排队` : "全部在线"}</div>
        </div>
        <button className="card kpi" style={{ textAlign: "left" }} onClick={() => navigate("/approvals")}>
          <div className="kpi-label">
            <span className="kpi-icon" style={{ color: "#fcd34d" }}>
              <ShieldAlert />
            </span>
            待审批
          </div>
          <div className="kpi-value" style={{ color: approvals > 0 ? "var(--warn)" : undefined }}>
            {approvals}
          </div>
          <div className="kpi-foot hstack" style={{ gap: 4 }}>
            {approvals > 0 ? "前往审批中心" : "暂无需要确认的操作"}
            {approvals > 0 && <ArrowUpRight style={{ width: 13, height: 13 }} />}
          </div>
        </button>
      </div>

      <div className="grid" style={{ gridTemplateColumns: "minmax(0, 1.5fr) minmax(0, 1fr)" }}>
        <div className="card">
          <div className="card-head">
            <div className="card-title">
              <Activity />
              最近动态
            </div>
            <span className="card-sub">跨设备实时同步</span>
          </div>
          <div className="feed" style={{ padding: "10px 0 6px" }}>
            {(feed.length > 0
              ? feed.map((e) => ({
                  key: e.eventId,
                  type: e.adapterType,
                  state: e.state ?? (e.kind === "approval_requested" ? "waiting_approval" : "idle"),
                  title: e.title ?? e.kind,
                  sub: `${agentMeta(e.adapterType).name} · ${e.summary ?? ""}`,
                  time: e.timestamp,
                  href:
                    e.kind === "approval_requested"
                      ? "/approvals"
                      : e.sessionId
                        ? `/agent/${e.adapterType}?session=${encodeURIComponent(`${e.nodeId}:${e.sessionId}`)}`
                        : `/agent/${e.adapterType}`,
                }))
              : sessionFeed.map(({ s, node }) => ({
                  key: `${s.adapterType}:${s.sessionId}`,
                  type: s.adapterType,
                  state: s.state,
                  title: sessionDisplayTitle(s, settings.sessionMeta),
                  sub: `${agentMeta(s.adapterType).name} · ${node.displayName}${s.currentStep ? ` · ${s.currentStep}` : ""}`,
                  time: s.updatedAt,
                  href: `/agent/${s.adapterType}?session=${encodeURIComponent(`${s.nodeId}:${s.sessionId}`)}`,
                }))
            ).map((row) => (
              <button type="button" className="feed-item feed-item-btn" key={row.key} onClick={() => navigate(row.href)}>
                <AgentIcon type={row.type} size={30} />
                <div style={{ minWidth: 0 }}>
                  <div className="feed-title truncate">{row.title}</div>
                  <div className="feed-sub truncate">{row.sub}</div>
                </div>
                <span className="dim" style={{ fontSize: 12 }}>
                  {relTime(row.time)}
                </span>
              </button>
            ))}
          </div>
        </div>

        <div className="card">
          <div className="card-head">
            <div className="card-title">
              <MonitorSmartphone />
              设备
            </div>
            <button className="btn sm ghost" onClick={() => navigate("/devices")}>
              管理
            </button>
          </div>
          <div style={{ padding: "10px 0 6px" }}>
            {nodes.map((n, i) => (
              <div className="dev-row" key={n.nodeId} style={i === 0 ? { borderTop: "none" } : undefined}>
                <span className="dev-icon">
                  <OsIcon platform={n.osPlatform} tags={n.tags} />
                  <span className={`dot ${n.online ? "ok" : "muted"}`} />
                </span>
                <div style={{ minWidth: 0 }}>
                  <div className="dev-name truncate">{n.displayName}</div>
                  <div className="dev-sub truncate">
                    {n.nodeId === localNodeId ? "此电脑 · " : ""}
                    {n.online
                      ? `${n.adapters.filter((a) => a.installed && !hiddenSet.has(a.type)).length} 个 Agent · ${n.sessions.filter((s) => !hiddenSet.has(s.adapterType) && (s.state === "running" || s.state === "thinking")).length} 个运行中`
                      : `离线 · ${relTime(n.lastHeartbeatAt)}`}
                  </div>
                </div>
                <span className="hstack" style={{ gap: 4 }}>
                  {n.adapters
                    .filter((a) => a.installed && !hiddenSet.has(a.type))
                    .slice(0, 4)
                    .map((a) => {
                      const st = n.sessions.find((s) => s.adapterType === a.type && (s.state === "running" || s.state === "thinking"))?.state;
                      return <StateDot key={a.type} state={n.online ? (st ?? "idle") : "offline"} />;
                    })}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
      {agentStats.length > 0 && (
        <div className="card" style={{ marginTop: 16 }}>
          <div className="card-head">
            <div className="card-title">
              <BarChart3 />
              算力与效率概览
            </div>
            <span className="card-sub">按 Agent 汇总近期窗口输出 Token、会话数与峰值速度</span>
          </div>
          <div className="analytics-grid">
            {agentStats.map(({ group: g, outTok, peakTps, sessions: cnt, active: act }) => {
              const pct = outTok > 0 ? Math.max(6, Math.round((outTok / maxAgentTok) * 100)) : 2;
              return (
                <button key={g.type} className="analytics-row" onClick={() => navigate(`/agent/${g.type}`)}>
                  <div className="hstack" style={{ gap: 10, minWidth: 0 }}>
                    <AgentIcon type={g.type} size={24} />
                    <span style={{ fontWeight: 700, fontSize: 13 }} className="truncate">{g.meta.name}</span>
                    {act > 0 && <span className="pill sm run">{act} 活跃</span>}
                  </div>
                  <div className="analytics-track">
                    <div className="analytics-fill" style={{ width: `${pct}%`, background: g.meta.accent }} />
                  </div>
                  <div className="analytics-nums num">
                    <span>{fmtNum(outTok)} tok</span>
                    <span className="dim">{cnt} 会话</span>
                    <span style={{ color: peakTps > 0 ? "#a5c8ff" : "var(--text-3)" }}>
                      {peakTps > 0 ? `${fmtTps(peakTps)} t/s` : "—"}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
