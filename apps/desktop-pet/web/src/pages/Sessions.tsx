import {localPrices,SessionSort,usageStats} from "../components/SessionSort";
import { History } from "./History";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRightLeft, ChevronDown, ChevronRight, Clock3, Folder, RefreshCw } from "lucide-react";
import { Find, Filter, Head } from "../components/Desk";
import { AgentIcon } from "../components/ui";
import { basename, fmtClock, fmtWallTime, relTime, fmtNum } from "../lib/format";
import { useKivo, type HandoffCardData } from "../lib/store";
import { isExperimentWorkspacePath, isWorkBuddyTempWorkspace, sessionDisplayTitle } from "../lib/settings";
import { agentMeta, STATE_META } from "../lib/agents";
import type { SessionDetail, AgentSessionSnapshot } from "../lib/types";
import { transfer, useLibrary, sessionRoute, type StudioProps, type Note } from "../lib/studio";
import { Editor } from "./Prompts";

export function Sessions({ groups, navigate }: StudioProps) {
  const [local, switchTab] = useState(() => location.hash.split("?")[0] === "#/sessions/local");
  const { settings, nodes, localNodeId, fetchDetail, fetchSessionHandoff, fetchCachedHandoffs, source } = useKivo();
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [handoffErr, setHandoffErr] = useState("");
  const [offlineCards, setOfflineCards] = useState<Array<HandoffCardData & { cachedAt: string; peerOnline: boolean }>>([]);
  const [type, filter] = useState(""),
    [q, query] = useState(""),
    [mode, group] = useState(true),
    [hideExp, setHideExp] = useState(() => localStorage.getItem("kivo.sessions.hideTestDirs") === "1");
  const [pick, select] = useState(""),
    [detail, load] = useState<SessionDetail | null>(),
    [tab, set] = useState("全部");
  const [draft, edit] = useState<Note>(),
    [word, search] = useState(""),
    [tick, refresh] = useState(0);
  const notes = useLibrary<Note>("notes");
  const [saved, mark] = useState(false);
  const sessionKey = (s: AgentSessionSnapshot) => JSON.stringify([s.nodeId, s.adapterType, s.sessionId]);
  const [sort,order]=useState("updated-desc");
  const prices=localPrices(), by=sort.split("-")[0] as "tokens"|"updated"|"cost";
  const stats=(s:AgentSessionSnapshot)=>usageStats(s,prices);
  const all = groups
    .flatMap((g) => g.sessions)
    .sort((a, b) => Number(stats(a)[by]==null)-Number(stats(b)[by]==null) ||
      ((stats(a)[by]??0)-(stats(b)[by]??0))*(sort.endsWith("asc")?1:-1));
  const host = (s: AgentSessionSnapshot) => nodes.find((n) => n.nodeId === s.nodeId)?.displayName || s.nodeId;
  const title = (s: AgentSessionSnapshot) => sessionDisplayTitle(s, settings.sessionMeta);
  const active = all.find((s) => sessionKey(s) === pick);
  const ref = useRef(fetchDetail);
  ref.current = fetchDetail;
  useEffect(() => {
    load(undefined);
    let live = true;
    if (active && active.state !== "offline")
      void ref.current(active.nodeId, active.adapterType, active.sessionId).then((d) => {
        if (live)
          load(
            d &&
              d.nodeId === active.nodeId &&
              d.adapterType === active.adapterType &&
              d.sessionId === active.sessionId
              ? d
              : null,
          );
      });
    return () => {
      live = false;
    };
  }, [
    pick,
    tick,
    source,
    !!active,
    active?.state === "offline",
    settings.cloudUrl,
    settings.localUrl,
    settings.cloudToken,
  ]);
  const expCount = useMemoIfPossible(all);
  function useMemoIfPossible(list: AgentSessionSnapshot[]) {
    return list.filter((s) => isExperimentWorkspacePath(s.workspacePath)).length;
  }
  const matched = all.filter(
    (s) =>
      (!hideExp || !isExperimentWorkspacePath(s.workspacePath)) &&
      (!type || s.adapterType === type) &&
      [
        title(s),
        s.title,
        s.workspacePath,
        s.sessionId,
        s.summary,
        s.model,
        host(s),
        agentMeta(s.adapterType).name,
      ]
        .join(" ")
        .toLowerCase()
        .includes(q.trim().toLowerCase()),
  );
  const clusters = new Map<string, { label: string; sub: string; rows: AgentSessionSnapshot[] }>();
  for (const s of matched) {
    let key = "all";
    let label = "全部会话";
    let sub = "";
    if (mode) {
      if (isWorkBuddyTempWorkspace(s.workspacePath, s.adapterType)) {
        key = JSON.stringify([s.nodeId, "__workbuddy_temp__"]);
        label = "WorkBuddy 临时会话";
        sub = `${host(s)}　自动合并按时间戳生成的单次目录`;
      } else if (!s.workspacePath) {
        key = JSON.stringify([s.nodeId, "__unreported__", s.adapterType]);
        label = `${agentMeta(s.adapterType).name} · 独立会话`;
        sub = `${host(s)}　客户端未绑定固定工作目录`;
      } else {
        key = JSON.stringify([s.nodeId, s.workspacePath]);
        label = basename(s.workspacePath) || s.workspacePath;
        sub = `${host(s)}　${s.workspacePath}`;
      }
    }
    if (!clusters.has(key)) clusters.set(key, { label, sub, rows: [] });
    clusters.get(key)!.rows.push(s);
  }
  const steps = (detail?.steps || []).filter(
    (s) =>
      (tab === "全部" || (tab === "工具" ? s.kind === "tool" : ["user", "message"].includes(s.kind))) &&
      [s.title, s.detail, s.tool].join(" ").toLowerCase().includes(word.trim().toLowerCase()),
  );

  useEffect(() => {
    if (local) return;
    let alive = true;
    void fetchCachedHandoffs().then((cards) => {
      if (alive) setOfflineCards(cards.filter((c) => !c.peerOnline));
    });
    return () => {
      alive = false;
    };
  }, [local, nodes, fetchCachedHandoffs]);

  async function startSessionHandoff(target: { nodeId: string; adapterType: string; sessionId: string }) {
    if (handoffBusy) return;
    setHandoffBusy(true);
    setHandoffErr("");
    try {
      const res = await fetchSessionHandoff(target.nodeId, target.adapterType, target.sessionId);
      if (!res.ok || !res.card) {
        setHandoffErr(res.error || "源设备离线，无法读取会话内容");
        return;
      }
      const c = res.card;
      const sourceNodeOnline = nodes.some((n) => n.nodeId === target.nodeId && n.online);
      let nextNodeId: string | undefined = target.nodeId;
      let nextAgent: string | undefined = ["codex", "claude-code", "antigravity", "dsh"].includes(c.adapterType)
        ? c.adapterType
        : undefined;
      if (res.sourceOffline || !sourceNodeOnline) {
        const onlineContinuationNode =
          nodes.find((n) => n.online && localNodeId && n.nodeId === localNodeId) ??
          nodes.find((n) => n.online);
        if (onlineContinuationNode) {
          nextNodeId = onlineContinuationNode.nodeId;
          const hasSameAgent = onlineContinuationNode.adapters.some(
            (a) => a.type === nextAgent && a.installed && a.capabilities.l2Dispatch,
          );
          if (!hasSameAgent) {
            const fallbackAdapter = onlineContinuationNode.adapters.find(
              (a) => a.installed && a.capabilities.l2Dispatch,
            );
            if (fallbackAdapter) nextAgent = fallbackAdapter.type;
          }
        } else {
          nextNodeId = undefined;
        }
      }
      transfer(navigate, "dispatch", {
        body: c.markdown,
        dir: c.workspacePath,
        agent: nextAgent,
        node: nextNodeId,
        handoff: {
          sourceNodeId: target.nodeId,
          sourceNodeName: c.nodeName,
          sourceAdapter: c.adapterType,
          sessionId: c.sessionId,
          repoBasename: c.repoBasename,
          cached: res.cached,
          cachedAt: res.cachedAt,
          sourceOffline: res.sourceOffline,
          git: c.git,
        },
      });
    } finally {
      setHandoffBusy(false);
    }
  }
  return (
    <div className="page-inner workdesk">
      <Head title={pick ? "会话回放" : "会话库"}>
        {!pick && (
          <div className="fleet-filter">
            <button aria-pressed={!local} onClick={() => switchTab(false)}>
              当前设备
            </button>
            <button aria-pressed={local} onClick={() => switchTab(true)}>
              本机历史
            </button>
          </div>
        )}
        {pick && (
          <button
            className="btn sm"
            onClick={() => {
              select("");
              search("");
              set("全部");
              mark(false);
            }}
          >
            <ArrowLeft />
            返回列表
          </button>
        )}
      </Head>
      {local ? (
        <History navigate={navigate} />
      ) : !pick ? (
        <>
          <div className="desk-tools">
            <SessionSort value={sort} change={x=>{order(x);group(false)}}/><Filter
              value={type}
              set={filter}
              label="会话 Agent"
              all="全部 Agent"
              options={groups.map((g) => [g.type, g.meta.name])}
            />
            <Find label="搜索历史会话" value={q} set={query} />
            <div className="fleet-filter">
              {["按时间", "按项目"].map((x, i) => (
                <button key={x} aria-pressed={mode === !!i} onClick={() => group(!!i)}>
                  {x}
                </button>
              ))}
            </div>
            {expCount > 0 && (
              <button
                type="button"
                className={`btn sm${hideExp ? " primary" : " ghost"}`}
                onClick={() => {
                  const next = !hideExp;
                  setHideExp(next);
                  localStorage.setItem("kivo.sessions.hideTestDirs", next ? "1" : "0");
                }}
                title="一键折叠或显示 test / Kivo-Test / R108D 等实验目录会话"
              >
                {hideExp ? `已隐藏实验目录 (${expCount})` : `隐藏实验目录 (${expCount})`}
              </button>
            )}
          </div>
          <div className="desk-meta">
            跨设备会话快照 · {matched.length} 个会话 · 可搜索标题、设备、目录和会话 ID
          </div>
          {handoffErr && <p role="alert" className="banner warn">{handoffErr}</p>}
          {offlineCards.length > 0 && (
            <section className="desk-pane" style={{ marginBottom: 12, display: "grid", gap: 8 }}>
              <div className="hstack" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                <strong className="hstack" style={{ gap: 6, fontSize: 13 }}>
                  <Clock3 size={14} />
                  离线设备已预缓存的交接卡（{offlineCards.length} 条 · 48 小时内有效）
                </strong>
                <small className="dim">源设备断电/离线时仍可直接读取脱敏交接摘要并在当前设备续接</small>
              </div>
              <div style={{ display: "grid", gap: 6 }}>
                {offlineCards.slice(0, 8).map((c) => (
                  <div
                    key={c.cardId}
                    className="hstack"
                    style={{
                      justifyContent: "space-between",
                      gap: 10,
                      padding: "8px 11px",
                      borderRadius: 9,
                      border: "1px solid var(--line-2)",
                      background: "var(--bg-1)",
                    }}
                  >
                    <div className="hstack" style={{ gap: 8, minWidth: 0, flex: 1 }}>
                      <AgentIcon type={c.adapterType} size={20} />
                      <div style={{ minWidth: 0 }}>
                        <div className="truncate" style={{ fontWeight: 650, fontSize: 12.5 }}>
                          {c.title}
                        </div>
                        <small className="dim truncate" style={{ display: "block", fontSize: 11.5 }}>
                          {c.nodeName} 离线 · 缓存于 {fmtWallTime(c.cachedAt)}{c.workspacePath ? ` · ${c.workspacePath}` : ""}
                        </small>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn sm primary"
                      disabled={handoffBusy}
                      onClick={() => void startSessionHandoff({ nodeId: c.nodeId || "", adapterType: c.adapterType, sessionId: c.sessionId })}
                    >
                      <ArrowRightLeft size={13} />
                      在此设备续接
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}
          <section className="archive">
            {[...clusters].map(([key, groupInfo]) => (
              <details open key={key}>
                <summary>
                  <ChevronDown />
                  <Folder />
                  <b>{groupInfo.label}</b>
                  {mode && groupInfo.sub && <small className="truncate">{groupInfo.sub}</small>}
                  <div className="spacer" />
                  {groupInfo.rows.length}
                </summary>
                {groupInfo.rows.map((s) => (
                  <button key={sessionKey(s)} className="archive-item" onClick={() => select(sessionKey(s))}>
                    <AgentIcon type={s.adapterType} size={21} />
                    <b className="truncate"><code className="thread-id">{s.sessionId.slice(-7)}</code>{title(s)}
                    <small className="library-cost">{stats(s).tokens?.toLocaleString()??"—"} tokens · 估算 {stats(s).cost==null?"—":"$"+stats(s).cost!.toFixed(4)}</small></b>
                    <span>{agentMeta(s.adapterType).name}</span>
                    <small>{STATE_META[s.state].label}</small>
                    <small>{relTime(s.updatedAt)}</small>
                    <ChevronRight />
                  </button>
                ))}
              </details>
            ))}
            {!matched.length && <div className="desk-empty">当前范围暂无会话</div>}
          </section>
        </>
      ) : !active ? (
        <p>会话已不在设备快照中。</p>
      ) : (
        <>
          <div className="desk-tools">
            <AgentIcon type={active.adapterType} size={24} />
            <h2 className="truncate">{title(active)}</h2>
            <small>{host(active)}</small>
            <div className="spacer" />
            <button aria-label="重新读取" onClick={() => refresh((v) => v + 1)}>
              <RefreshCw size={14} />
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={handoffBusy}
              onClick={() => void startSessionHandoff(active)}
            >
              <ArrowRightLeft size={13} />
              {handoffBusy ? "生成交接卡…" : "换设备 / 换 Agent 续接"}
            </button>
            <button className="btn sm" onClick={() => navigate(sessionRoute(active))}>
              查看会话详情
              <ChevronRight />
            </button>
          </div>
          {handoffErr && <p role="alert" className="banner warn">{handoffErr}</p>}
          {!detail ? (
            <p className="desk-empty">
              {active.state === "offline"
                ? "设备离线，暂时无法读取。"
                : detail === undefined
                  ? "正在读取…"
                  : "没有可用的匹配记录。"}
            </p>
          ) : (
            <>
              <div className="desk-meta">
                {active.workspacePath || "未上报目录"}　·　{detail.metrics?.toolCalls ?? "—"}{" "}
                次工具调用　·　输出 {fmtNum(detail.metrics?.outputTokens)} tokens　·　仅显示适配器提供的步骤
              </div>
              <div className="desk-tools">
                <div className="fleet-filter">
                  {["全部", "对话", "工具"].map((x) => (
                    <button key={x} aria-pressed={tab === x} onClick={() => set(x)}>
                      {x}
                    </button>
                  ))}
                </div>
                <Find value={word} set={search} label="搜索步骤" />
                {saved && <small>已保存到提示词库</small>}
              </div>
              <div className="read-layout">
                <div className="read-main">
                  {steps.map((s, i) => (
                    <section className={"read-step " + s.kind} id={"step-" + i} key={i}>
                      <small>
                        <span>{s.kind === "user" ? "我" : s.tool || agentMeta(active.adapterType).name}</span>
                        <time dateTime={s.startedAt}>{new Date(s.startedAt).toLocaleTimeString()}</time>
                      </small>
                      <b>{s.title}</b>
                      {s.detail && s.detail !== s.title && <p>{s.detail}</p>}
                      {s.kind === "user" && (
                        <button
                          className="btn sm"
                          onClick={() =>
                            edit({
                              id: crypto.randomUUID(),
                              title: title(active).slice(0, 80),
                              body: s.detail || s.title,
                            })
                          }
                        >
                          存为提示词
                        </button>
                      )}
                    </section>
                  ))}
                  {!steps.length && <div className="desk-empty">没有匹配的步骤</div>}
                </div>
                <aside>
                  <h3>步骤目录 · {steps.length}</h3>
                  {steps.map((s, i) => (
                    <button
                      className="truncate"
                      key={i}
                      title={s.title}
                      onClick={() =>
                        document.getElementById("step-" + i)?.scrollIntoView({ block: "nearest" })
                      }
                    >
                      {i + 1}　{s.title}
                    </button>
                  ))}
                </aside>
              </div>
            </>
          )}
        </>
      )}
      {notes.error && <p role="alert">{notes.error}</p>}
      {draft && (
        <Editor
          note={draft}
          close={() => edit(undefined)}
          onSave={(n) => {
            const ok = notes.save([n, ...notes.items]);
            mark(ok);
            return ok;
          }}
        />
      )}
    </div>
  );
}
