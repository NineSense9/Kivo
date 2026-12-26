import {SessionSort,localPrices,usageStats} from "../components/SessionSort";
import { useEffect, useState } from "react";
import { Activity, ArrowUpRight, ChevronRight, Gauge, LayoutGrid, List, MessageSquareText, MonitorSmartphone,
  Plus, Radio, Search, ShieldCheck, SlidersHorizontal, X } from "lucide-react";
import { AgentBot, AgentIcon, OsIcon, TpsChip } from "../components/ui";
import { MoreMenu } from "../components/Desk";
import { QuotaStrip } from "../components/QuotaStrip";
import { ACTIVITY_LABEL } from "../components/pixel/sprites";
import { activityFor } from "../lib/activity";
import type { AgentGroup } from "../lib/aggregate";
import { STATE_META } from "../lib/agents";
import { fmtNum, fmtTps, relTime } from "../lib/format";
import { isExperimentWorkspacePath, sessionDisplayTitle } from "../lib/settings";
import { useKivo } from "../lib/store";


interface Props {
  groups: AgentGroup[];
  hiddenCount?: number;
  navigate: (path: string) => void;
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

type Scope = "all" | "running" | "attention";
const VIEW_KEY = "kivo.overview.view";

export function Overview({ groups, hiddenCount = 0, navigate, onManageAgents }: Props) {
  const { nodes, settings, source, events } = useKivo();
  const [view, setView] = useState(() => localStorage.getItem(VIEW_KEY) === "office" ? "office" : "list");
  const [nodeId, setNodeId] = useState("");
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<Scope>("all");
  const [limit, setLimit] = useState(20);
  const [hideExp, setHideExp] = useState(() => localStorage.getItem("kivo.sessions.hideTestDirs") === "1");
  const [showEvents, setShowEvents] = useState(false);
  const selected = nodes.find(n => n.nodeId === nodeId);
  const visible = new Set(groups.map(g => g.type));
  const running = groups.flatMap(g => g.active);
  const approvals = groups.reduce((n, g) => n + g.approvals.length, 0);
  const speed = groups.reduce((n, g) => n + g.tokPerSec, 0);
  const output = groups.flatMap(g => g.sessions).reduce((sum, s) => sum + (s.outputTokens ?? 0), 0);
  const target = selected && groups.find(g => g.hosts.some(h => h.node.nodeId === selected.nodeId &&
    h.adapter.capabilities.l2Dispatch));
  const [sort,setSort]=useState("updated-desc");
  const prices=localPrices(), metric=sort.split("-")[0] as "updated"|"tokens"|"cost";
  const allNodeSessions = groups.flatMap(g => g.sessions.map(s => ({ s, g, node: nodes.find(n => n.nodeId === s.nodeId) })))
    .filter(row => !nodeId || row.s.nodeId === nodeId);
  const expSessionCount = allNodeSessions.filter(row => isExperimentWorkspacePath(row.s.workspacePath)).length;
  const scoped = allNodeSessions
    .filter(row => !hideExp || !isExperimentWorkspacePath(row.s.workspacePath))
    .map(({s, g, node}) => {
      const title = sessionDisplayTitle(s, settings.sessionMeta);
      const state = node?.online ? s.state : "offline";
      const active = state === "running" || state === "thinking";
      const attention = state === "waiting_approval" || state === "error";
      const rank = attention ? 0 : active ? 1 : 2;
      return {s, g, node, title, state, active, attention, rank,stats:usageStats(s,prices)};
    }).sort((a, b) => Number(a.stats[metric]==null)-Number(b.stats[metric]==null) ||
        ((a.stats[metric]??0)-(b.stats[metric]??0))*(sort.endsWith("asc")?1:-1)||a.rank-b.rank);
  const q = query.trim().toLowerCase();
  const rows = scoped.filter(r => (scope === "all" || (scope === "running" ? r.active : r.attention)) &&
    (!q || [r.title, r.g.meta.name, r.s.model, r.node?.displayName, r.s.workspacePath, r.s.currentStep]
      .join(" ").toLowerCase().includes(q)));
  const tabs = [
    ["all", "全部", scoped.length], ["running", "运行中", scoped.filter(r => r.active).length],
    ["attention", "待处理", scoped.filter(r => r.attention).length],
  ] as const;
  const feed = events.filter(e => visible.has(e.adapterType)).slice(0, 10);
  const reset = () => { setQuery(""); setNodeId(""); setScope("all"); };
  useEffect(() => setLimit(20), [scope, nodeId, query]);
  const switchView = (v: string) => { setView(v); localStorage.setItem(VIEW_KEY, v); };

  return (
    <div className="page-inner studio">
      <header className="studio-heading">
        <h1>工作室总览</h1>
        {source === "demo" && <span className="sample-badge" title="当前使用模拟数据">演示数据</span>}
        <button className="btn primary sm" style={{ marginLeft: "auto" }} onClick={() => navigate("/chat")} title="用自然语言或语音让 Kivo 调度跨机任务">
          <MessageSquareText />对话调度
        </button>
        <MoreMenu
          items={[
            {
              label: view === "office" ? "切换为会话列表视图" : "切换为像素工位视图",
              icon: view === "office" ? <List size={14} /> : <LayoutGrid size={14} />,
              onClick: () => switchView(view === "office" ? "list" : "office"),
            },
            {
              label: "派发新任务",
              icon: <Plus size={14} />,
              onClick: () => navigate("/dispatch"),
            },
            ...(onManageAgents
              ? [
                  {
                    label: `管理 Agent 显示${hiddenCount > 0 ? `（已隐藏 ${hiddenCount}）` : ""}`,
                    icon: <SlidersHorizontal size={14} />,
                    onClick: onManageAgents,
                  },
                ]
              : []),
          ]}
        />
      </header>
      <section className="pulse-strip" aria-label="全部设备概况">
        <button onClick={() => navigate("/devices")} title="管理设备">
          <span><MonitorSmartphone />在线设备<ArrowUpRight /></span>
          <strong>{nodes.filter(n => n.online).length}<small> / {nodes.length}</small></strong>
        </button>
        <button onClick={() => { switchView("list"); reset(); setScope("running"); }} title="仅查看所有设备的运行会话">
          <span><Radio />活跃会话<ArrowUpRight /></span>
          <strong>{running.length}<small> / {groups.reduce((sum,g) => sum + g.sessions.length, 0)}</small></strong>
        </button>
        <button className={approvals ? "alert" : ""} onClick={() => navigate("/approvals")}>
          <span><ShieldCheck />待审批<ArrowUpRight /></span><strong>{approvals}</strong>
        </button>
        <div title="仅统计在线设备正在执行或思考的会话"><span><Gauge />实时速度</span>
          <strong>{fmtTps(speed)} <small>tok/s</small></strong></div>
        <button onClick={()=>navigate("/usage")} title="查看当前可见会话的上报覆盖和输出分布"><span><Activity />近期输出<ArrowUpRight/></span>
          <strong>{output ? fmtNum(output) : "—"} <small>tokens</small></strong></button>
      </section>
      {view === "office" ? (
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
      ) : (
        <section className="sessions" aria-label="跨设备会话">
          <div className="session-tools" style={{flexWrap:"wrap"}}><SessionSort value={sort} change={setSort}/>
            <div className="session-tabs">
              {tabs.map(([key, label, count]) => <button key={key} aria-pressed={scope === key}
                onClick={() => setScope(key)}>{label}<span>{count}</span></button>)}
            </div>
            <label className="studio-input device-filter"><MonitorSmartphone />
              <select aria-label="筛选设备" value={nodeId} onChange={e => setNodeId(e.target.value)}>
                <option value="">全部设备</option>
                {nodeId && !selected && <option value={nodeId}>已断开</option>}
                {nodes.map(n => <option value={n.nodeId} key={n.nodeId}>{n.displayName}{n.online ? "" : " · 离线"}</option>)}
              </select>
            </label>
            <div className="studio-input query">
              <Search /><input aria-label="搜索会话" type="search" placeholder="搜索会话、模型…" value={query}
                onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === "Escape") setQuery(""); }} />
              {query && <button aria-label="清空搜索" onClick={() => setQuery("")}><X /></button>}
            </div>
            {expSessionCount > 0 && (
              <button
                type="button"
                className={`btn sm${hideExp ? " primary" : " ghost"}`}
                onClick={() => {
                  const next = !hideExp;
                  setHideExp(next);
                  localStorage.setItem("kivo.sessions.hideTestDirs", next ? "1" : "0");
                }}
                title="隐藏或显示 test / Kivo-Test / R108D 等实验目录会话"
              >
                {hideExp ? `已隐藏实验 (${expSessionCount})` : `隐藏实验 (${expSessionCount})`}
              </button>
            )}
          </div>
          <div className="session-table">
            <div className="session-columns session-labels">
              <span>会话 / 当前步骤</span><span>Agent</span><span>设备</span><span>状态</span>
              <span>速度 <small>tok/s</small></span><span>更新</span><span />
            </div>
            {rows.slice(0, limit).map(({s, g, title, node, state, active}) => {
              const meta = STATE_META[state];
              const sub = s.currentStep || s.model || s.workspacePath || s.summary;
              return (
                <button key={JSON.stringify([s.nodeId, g.type, s.sessionId])} className="session-columns session-row"
                  onClick={() => navigate("/agent/" + encodeURIComponent(g.type) + "?session=" + encodeURIComponent(s.nodeId + ":" + s.sessionId) + "&node=" + encodeURIComponent(s.nodeId))}>
                  <span className="session-name" title={[title, sub, s.model, s.workspacePath].filter(Boolean).join("\n")}>
                    <b className="truncate"><code className="thread-id">{s.sessionId.slice(-7)}</code>{title}</b>{sub && <small className="truncate">{sub}</small>}
                  </span>
                  <span className="client-cell" title={g.meta.name}><AgentIcon type={g.type} size={21} /><span className="truncate">{g.meta.name}</span></span>
                  <span className="machine-cell" title={node?.displayName}><OsIcon platform={node?.osPlatform ?? ""} tags={node?.tags} />
                    <span className="truncate">{node?.displayName ?? s.nodeId}</span></span>
                  <span className={"state-cell " + meta.tone}><i />{meta.label}</span>
                  <span className={"rate num" + (active ? " live" : "")}>{active ? fmtTps(s.tokPerSec) : "—"}</span>
                  <span title={new Date(s.updatedAt).toLocaleString()}>{relTime(s.updatedAt)}</span><ChevronRight />
                </button>
              );
            })}
            {!rows.length && <div className="studio-empty">
              {nodeId || scope !== "all" || q ? <>没有匹配的会话<button onClick={reset}>清除筛选</button></> :
                groups.length ? <>暂无会话<button onClick={() => navigate("/devices")}>查看设备</button></> :
                  <>所有 Agent 均已隐藏<button onClick={onManageAgents}>管理显示</button></>}
            </div>}
            {rows.length > limit && <button className="more-sessions" onClick={() => setLimit(n => n + 20)}>加载更多 · 剩余 {rows.length - limit} 条</button>}
          </div>
        </section>
      )}
      <QuotaStrip groups={groups} nodeId={view === "list" ? nodeId : ""} navigate={navigate} />
      {feed.length > 0 && <section className="studio-events">
        <button aria-expanded={showEvents} onClick={() => setShowEvents(!showEvents)}><Activity />最近动态 · {feed.length}<ChevronRight /></button>
        {showEvents && feed.map(e => <button key={e.eventId} onClick={() => navigate(e.kind === "approval_requested"
          ? "/approvals" : "/agent/" + e.adapterType + (e.sessionId ? "?session=" + encodeURIComponent(e.nodeId + ":" + e.sessionId) : ""))}>
          <AgentIcon type={e.adapterType} size={19} /><span className="truncate">{e.title ?? e.summary ?? e.kind}</span>{relTime(e.timestamp)}
        </button>)}
      </section>}
    </div>
  );
}
