import { RefreshCw, SlidersHorizontal, Check } from "lucide-react";
import { UsageMeter } from "../components/UsageMeter";
import { AgentProbePanel } from "../components/AgentProbePanel";
import { AccountsSection } from "./Accounts";
import { hashQuery } from "../lib/router";
import "../styles/meter.css";
import { useEffect, useState } from "react";
import { ArrowDownUp, ArrowDownToLine, ChevronRight } from "lucide-react";
import { Find, Filter, Head, MoreMenu } from "../components/Desk";
import { AgentIcon } from "../components/ui";
import { useKivo } from "../lib/store";
import { fmtNum, fmtTps, relTime } from "../lib/format";
import { sessionDisplayTitle } from "../lib/settings";
import { saveFile, sessionRoute, type StudioProps } from "../lib/studio";
import { STATE_META } from "../lib/agents";

const colors = ["#77afff", "#54d9bf", "#bd9aff", "#f1b76a", "#fa849c"];
type Sample = { at: number; values: Record<string, number> };
const clock = (at: number) => new Date(at).toLocaleTimeString("zh-CN", { hour12: false });
const valid = (n?: number) => n !== undefined && Number.isFinite(n) && n >= 0;
function RatePlot({
  points,
  series,
}: {
  points: Sample[];
  series: { name: string; color: string; id: string }[];
}) {
  const [cursor, move] = useState<number>();
  const idx =
    cursor === undefined ? -1 : Math.min(points.length - 1, Math.max(0, Math.round(cursor * (points.length - 1))));
  const top = Math.max(10, ...points.flatMap((p) => Object.values(p.values))) / 10;
  const ceiling = Math.ceil(top) * 10;
  const x = (i: number) => (1000 * i) / Math.max(1, points.length - 1);
  const y = (v: number) => 146 - (140 * v) / ceiling;
  return (
    <div className="plot-wrap">
      <div
        className="plot-body"
        onMouseLeave={() => move(undefined)}
        onMouseMove={(e) => {
          const b = e.currentTarget.getBoundingClientRect();
          move((e.clientX - b.x) / b.width);
        }}
      >
        {[0, 0.5, 1].map((v) => (
          <i className="plot-grid" style={{ bottom: 4 + v * 92 + "%" }} key={v}>
            <span>{ceiling * v}</span>
          </i>
        ))}
        <svg viewBox="0 0 1000 152" preserveAspectRatio="none" role="img" aria-label="各 Agent 活跃会话输出速度">
          {series.map((t) => {
            let d = "",
              prev = false;
            points.forEach((p, i) => {
              const n = p.values[t.id];
              if (valid(n)) d += (prev ? " L" : " M") + x(i) + " " + y(n);
              prev = valid(n);
            });
            return (
              <path
                key={t.id}
                d={d}
                fill="none"
                vectorEffect="non-scaling-stroke"
                stroke={t.color}
                strokeWidth="2"
                strokeLinejoin="round"
              />
            );
          })}
        </svg>
        {points.length < 2 && <small className="plot-wait">正在等待速度样本</small>}
        {idx >= 0 && (
          <>
            <i className="plot-marker" style={{ left: x(idx) / 10 + "%" }} />
            <div className="plot-tip" style={{ left: Math.min(64, x(idx) / 10) + "%" }}>
              {clock(points[idx].at)}
              {series.map((t) => (
                <div key={t.id} style={{ color: t.color }}>
                  {t.name}　{fmtTps(points[idx].values[t.id])}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
      <div className="plot-time">
        {points.length > 1 &&
          [0, 0.33, 0.67, 1].map((f) => (
            <span key={f}>{clock(points[Math.round(f * (points.length - 1))].at)}</span>
          ))}
      </div>
    </div>
  );
}
export function Usage({
  groups,
  navigate,
  initialTab = "usage",
}: StudioProps & { initialTab?: "usage" | "accounts" | "probe" | "live" }) {
  const { tick, nodes, settings, isDemo, source, refresh } = useKivo();
  const [tab, setTab] = useState<"usage" | "accounts" | "probe" | "live">(() => {
    const qTab = hashQuery().get("tab");
    if (qTab === "accounts" || qTab === "probe" || qTab === "live" || qTab === "usage") return qTab;
    return initialTab;
  });
  useEffect(() => {
    const syncTab = () => {
      const qTab = hashQuery().get("tab");
      if (qTab === "accounts" || qTab === "probe" || qTab === "live" || qTab === "usage") {
        setTab(qTab);
      } else if (window.location.hash.startsWith("#/usage") && !qTab) {
        setTab(initialTab);
      }
    };
    window.addEventListener("hashchange", syncTab);
    return () => window.removeEventListener("hashchange", syncTab);
  }, [initialTab]);
  const live = tab === "live";
  const [prices,showPrices]=useState(false),[busy,setBusy]=useState(false);
  const [quotaRefresh, setQuotaRefresh] = useState(0);
  const [sync,showSync]=useState("");
  async function reload() {
    setBusy(true);
    try {
      await refresh();
      setQuotaRefresh((n) => n + 1);
      showSync(clock(Date.now()));
    }
    catch { showSync("刷新失败"); }
    finally { setBusy(false); }
  }
  const [node, setNode] = useState(""),
    [agent, setAgent] = useState(""),
    [q, search] = useState("");
  const [sort, order] = useState(0),
    [range, windowSize] = useState(60),
    [samples, record] = useState<Sample[]>([]);
  const allRows = groups
    .flatMap((g) =>
      g.sessions.map((s) => ({
        s,
        g,
        title: sessionDisplayTitle(s, settings.sessionMeta),
        host: nodes.find((n) => n.nodeId === s.nodeId)?.displayName || s.nodeId,
      })),
    );
  const rows = allRows.filter(
      (r) =>
        (!node || node === r.s.nodeId) &&
        (!agent || agent === r.g.type) &&
        [r.title, r.s.model, r.host, r.g.meta.name].join(" ").toLowerCase().includes(q.trim().toLowerCase()),
    )
    .sort((a, b) => {
      const x = a.s.outputTokens,
        y = b.s.outputTokens;
      return !sort
        ? Date.parse(b.s.updatedAt) - Date.parse(a.s.updatedAt)
        : valid(x) && valid(y)
          ? sort * (y! - x!)
          : Number(valid(y)) - Number(valid(x));
    });
  const reported = rows.filter((r) => valid(r.s.outputTokens));
  const total = reported.reduce((a, r) => a + r.s.outputTokens!, 0);
  const running = rows.filter((r) => r.s.state === "running" || r.s.state === "thinking");
  const series = groups
    .map((g, i) => {
      const own = reported.filter((r) => r.g === g);
      const active = running.filter((r) => r.g === g && valid(r.s.tokPerSec));
      const tokens = own.reduce((a, r) => a + r.s.outputTokens!, 0);
      return {
        id: g.type,
        name: g.meta.name,
        color: colors[i % colors.length],
        tokens,
        has: !!own.length,
        speed: active.length ? active.reduce((a, r) => a + r.s.tokPerSec!, 0) : undefined,
      };
    })
    .filter((g) => rows.some((r) => r.g.type === g.id));
  const key = JSON.stringify([
    node,
    agent,
    q,
    source,
    settings.hiddenAgents,
    settings.cloudUrl,
    settings.localUrl,
  ]);
  useEffect(() => {
    record([]);
  }, [key]);
  useEffect(() => {
    const now = Date.now();
    const sample = (at: number): Sample => ({
      at,
      values: Object.fromEntries(
        series
          .filter((t) => valid(t.speed))
          .map((t, i) => [
            t.id,
            isDemo
              ? Math.max(
                  0,
                  t.speed! *
                    (0.84 +
                      0.22 * Math.sin(at / 3200 + i * 3) +
                      0.105 * Math.cos(at / 870 + i * 2) +
                      0.11 * Math.sin(at / 410 + i)),
                )
              : t.speed!,
          ]),
      ),
    });
    record((old) => {
      const prior =
        isDemo && !old.length ? Array.from({ length: 300 }, (_, i) => sample(now - (300 - i) * 1000)) : old;
      return [
        ...prior.filter((p) => now - p.at > 450 && now - p.at <= 300000),
        { at: now, values: Object.fromEntries(series.filter((t) => valid(t.speed)).map((t) => [t.id, t.speed!])) },
      ].slice(-301);
    });
  }, [tick, key]);
  const points = samples.filter((p) => samples.at(-1)!.at - p.at <= range * 1000);
  const speed = running.reduce((v, r) => v + (valid(r.s.tokPerSec) ? r.s.tokPerSec! : 0), 0);
  const reset = () => {
    setNode("");
    setAgent("");
    search("");
  };
  const exportRows = () => {
    const devices = new Map<string, number>();
    const csv = ["source,device,agent,state,output_tokens,active_tok_s,updated_utc"];
    rows.forEach(({ s, g }) => {
      if (!devices.has(s.nodeId)) devices.set(s.nodeId, devices.size + 1);
      csv.push(
        [
          source,
          "node-" + devices.get(s.nodeId),
          /^[a-z][\w-]{0,32}$/i.test(g.type) ? g.type : "custom",
          Object.hasOwn(STATE_META, s.state) ? s.state : "unknown",
          valid(s.outputTokens) ? s.outputTokens : "",
          ["running", "thinking"].includes(s.state) && valid(s.tokPerSec) ? s.tokPerSec : "",
          Number.isFinite(Date.parse(s.updatedAt)) ? new Date(s.updatedAt).toISOString() : "",
        ].join(","),
      );
    });
    saveFile("Kivo-" + source + "-sessions.csv", csv.join("\r\n"), "text/csv");
  };
  let angle = 0;
  const stops = series
    .filter((t) => t.tokens)
    .map((t) => {
      const a = angle;
      angle += (360 * t.tokens) / total;
      return t.color + " " + a + "deg " + angle + "deg";
    });
  return (
    <div className="page-inner workdesk usage">
      <Head title="用量与额度">
        <div className="fleet-filter meter-mode">
          <button aria-pressed={tab === "usage"} onClick={() => setTab("usage")}>用量统计</button>
          <button aria-pressed={tab === "accounts"} onClick={() => setTab("accounts")}>账号额度</button>
          <button aria-pressed={tab === "probe"} onClick={() => setTab("probe")}>账号测智</button>
          <button aria-pressed={tab === "live"} onClick={() => setTab("live")}>实时速度</button>
        </div>
        {sync && <small aria-live="polite">{sync}</small>}
        <button className="btn sm" onClick={() => void reload()} disabled={busy}>
          <RefreshCw className={busy ? "spin" : ""} />
          {busy ? "刷新中" : "刷新"}
        </button>
        <MoreMenu
          items={[
            ...(tab === "usage"
              ? [
                  {
                    label: prices ? "收起模型参考单价" : "配置模型参考单价",
                    icon: prices ? <Check size={14} /> : <SlidersHorizontal size={14} />,
                    onClick: () => showPrices(!prices),
                  },
                ]
              : []),
            ...(tab === "live"
              ? [
                  {
                    label: "导出当前快照 CSV",
                    icon: <ArrowDownToLine size={14} />,
                    disabled: !rows.length,
                    onClick: exportRows,
                  },
                ]
              : []),
            {
              label: "管理 Agent 与额度显示",
              icon: <SlidersHorizontal size={14} />,
              onClick: () => navigate("/settings/agents"),
            },
          ]}
        />
      </Head>
      <div className="desk-tools usage-tools">
        <Filter
          label="用量设备"
          all="全部设备"
          options={nodes.map((n) => [n.nodeId, n.displayName])}
          value={node}
          set={setNode}
        />
        {tab !== "accounts" && tab !== "probe" && (
          <>
            <div className="meter-agents" aria-label="筛选 Agent">
              <button aria-pressed={!agent} onClick={()=>setAgent("")}>全部</button>
              {groups.filter(g=>g.installed||g.sessions.length).map(g=>
                <button key={g.type} aria-label={"筛选 "+g.meta.name} title={g.meta.name} aria-pressed={agent===g.type}
                  onClick={()=>setAgent(agent===g.type?"":g.type)}><AgentIcon type={g.type} size={17}/></button>)}
            </div>
            <Find label="用量搜索" set={search} value={q} />
          </>
        )}
        {(q || agent || node) && (
          <button className="text-link" onClick={reset}>
            清除筛选
          </button>
        )}
      </div>
      {tab === "probe" ? (
        <AgentProbePanel groups={groups} deviceFilter={node} />
      ) : tab === "accounts" ? (
        <AccountsSection groups={groups} navigate={navigate} deviceFilter={node} refreshSeed={quotaRefresh} />
      ) : !live ? (
        <UsageMeter rows={allRows} navigate={navigate} edit={prices} filters={{node,agent,q}} refresh={sync} />
      ) : <>
      <div className="usage-metrics desk-pane">
        {[
          ["已上报输出", reported.length ? fmtNum(total) : "—", "tokens"],
          ["会话上报覆盖", reported.length + " / " + rows.length, ""],
          ["活跃会话", String(running.length), ""],
          ["当前速度", fmtTps(speed), "tok/s"],
        ].map(([label, n, unit]) => (
          <div key={label}>
            <small>{label}</small>
            <strong>
              {n} <em>{unit}</em>
            </strong>
          </div>
        ))}
      </div>
      <div className="usage-split">
        <section className="usage-line desk-pane">
          <div className="desk-tools">
            <h2>
              速度趋势 <small>tok/s</small>
            </h2>
            <div className="spacer" />
            <div className="fleet-filter">
              {[60, 300].map((n) => (
                <button key={n} aria-pressed={range === n} onClick={() => windowSize(n)}>
                  {n / 60} 分钟
                </button>
              ))}
            </div>
          </div>
          <RatePlot points={points} series={series} />
          <small>{isDemo ? "演示曲线 · 模拟采样" : "本页采集的活跃会话速度 · 切换筛选后重新采样"}</small>
        </section>
        <section className="desk-pane">
          <h2>输出分布</h2>
          <div className="usage-ring-list">
            <div
              className="usage-ring"
              style={{ background: total ? "conic-gradient(" + stops.join(",") + ")" : undefined }}
            >
              <div>
                <b>{reported.length ? fmtNum(total) : "—"}</b>
                <small>tokens</small>
              </div>
            </div>
            <div>
              {series.map((t) => (
                <button
                  key={t.id}
                  aria-label={"按 " + t.name + " 筛选"}
                  onClick={() => setAgent(t.id === agent ? "" : t.id)}
                >
                  <i style={{ background: t.color }} />
                  <span className="truncate">{t.name}</span>
                  <b>{t.has && total ? ((100 * t.tokens) / total).toFixed(1) + "%" : "—"}</b>
                </button>
              ))}
            </div>
          </div>
        </section>
      </div>
      <div className="desk-tools">
        <h2>会话明细</h2>
        <small>当前快照的累计输出 · 缺失不计入合计 · 不代表账单</small>
      </div>
      <div className="usage-table">
        <div className="usage-head">
          <span>会话</span>
          <span>Agent</span>
          <span>设备</span>
          <button aria-label="按输出量排序" onClick={() => order(sort === 1 ? -1 : 1)}>
            输出量 <ArrowDownUp size={13} />
            {sort === 1 ? " ↓" : sort === -1 ? " ↑" : ""}
          </button>
          <span>更新</span>
          <span />
        </div>
        {rows.map(({ s, g, title, host }) => (
          <button key={sessionRoute(s)} className="usage-record" onClick={() => navigate(sessionRoute(s))}>
            <span className="truncate">{title}</span>
            <span>
              <AgentIcon type={g.type} size={19} />
              {g.meta.name}
            </span>
            <span className="truncate">{host}</span>
            <b title={String(s.outputTokens ?? "未上报")}>
              {valid(s.outputTokens) ? fmtNum(s.outputTokens) : "—"}
            </b>
            <small>{relTime(s.updatedAt)}</small>
            <ChevronRight size={14} />
          </button>
        ))}
        {!rows.length && <div className="desk-empty">当前筛选下没有会话</div>}
      </div>
      </>}
    </div>
  );
}
