import { useState, useEffect } from "react";
import {
  Download, Terminal, FilePenLine, Plug, Wrench, ArrowUpRight,
  Check,
  ChevronRight,
  Copy,
  Folder,
  Hexagon,
  Inbox,
  Monitor,
  Plus,
  RefreshCw,
  Sparkles,
  Square,
  WifiOff,
  ShieldCheck,
  Clock3,
  Activity,
  CircleCheck,
  FileCheck2,
  FileWarning,
} from "lucide-react";
import {saveFile} from "../lib/studio";
import { Head, Find, Filter, Dialog, MoreMenu } from "../components/Desk";
import { AgentIcon, useToast } from "../components/ui";
import { useKivo } from "../lib/store";
import { agentMeta } from "../lib/agents";
import { relTime, basename } from "../lib/format";
import { hashQuery } from "../lib/router";
import { sessionRoute, transfer, directoryValid, type StudioProps } from "../lib/studio";
import { stageDurations, toolNote, taskRows, labels, bucket, receiptMessage, runProgress, turnTiming, turnDuration, type TaskRow } from "../lib/taskRows";
import { unavailableLabel } from "../lib/dispatchHosts";
import { FileCenter, FileTransfer } from "../components/FileCenter";
import { samples } from "./Deliveries";
import "../styles/tasks.css";
import type { ArtifactProof } from "../lib/types";

const fileHint = {
  missing:"目标目录中没有找到输出文件，请核对任务中的输出路径。",
  empty:"输出文件为空，请检查 Agent 的执行记录。",
  unchanged:"文件内容与执行前相同，无法确认本次产生了新结果。",
  mismatch:"输出与执行前的原文不一致，请检查复制方式和编码。",
  source_changed:"原文件已变化或被移除，无法确认复制结果。",
  unreadable:"无法稳定读取文件，请检查链接、读写权限和 16 MiB 限制。",
  preflight:"核验预检失败，未启动 Agent。请检查原文件存在且非空，文件路径不含链接，单文件不超过 16 MiB。",
};
function rowProof(t:TaskRow) {
  const p=t.delivery?.execution;
  return p && (p.state===t.phase || (p.state==="done" && ["verified","invalidFile"].includes(t.phase))) ? p : undefined;
}

const tabs = [
  ["all", "全部"],
  ["live", "进行中"],
  ["attention", "需处理"],
  ["waiting", "等待中"],
  ["ended", "已结束"],
] as const;
const short = (s: string) => (s.length > 15 ? s.slice(0, 6) + "…" + s.slice(-6) : s);
const stamp = (s: string) =>
  s
    ? new Date(s).toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      })
    : "—";
function PhaseBar({session}:{session:NonNullable<TaskRow["session"]>}){
  const m=session.metadata!;
  const spans=Array.isArray(m.toolSpans)?m.toolSpans:[];
  const current=spans.find(x=>x&&!x.endedAt);
  const last=spans.at(-1);
  const command=spans.filter(x=>x?.kind==="command").indexOf(current)+1;
  const pending=m.processExitedAt||m.turnEndedAt;
  const phase=pending?3:current?2:(last||m.firstMessageAt||m.firstToolAt)?2:m.responseStartedAt?1:0;
  const title=pending?m.processExitedAt?"等待输出流关闭":"收尾核验 · 等待 CLI 退出":
    current?command?"正在执行第 "+command+" 条命令":"正在调用工具":
    phase===2?"等待下一轮模型指令":phase===1?"等待模型首条消息":m.threadReadyAt?"会话就绪，等待本轮开始":"正在初始化会话";
  const at=pending||current?.startedAt||last?.endedAt||m.firstMessageAt||m.firstToolAt||m.responseStartedAt||m.threadReadyAt||session.startedAt;
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),500);return ()=>clearInterval(timer)},[]);
  const seconds=Math.floor((now-Date.parse(String(at)))/1000);
  return <section className="live-phase" aria-label="执行进度">
    <header><Activity size={15}/><strong>{title}</strong><time>{seconds>=0?Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0"):"计时中"}</time></header>
    <ol>{["初始化","首条响应","执行","收尾"].map((name,i)=><li key={name} data-past={i<phase} aria-current={i===phase?"step":undefined}>{name}</li>)}</ol>
    {phase===1&&seconds>=30&&<small>仍在等待响应。可以离开此页，任务会继续执行。</small>}
  </section>;
}

function ExecutionTrace({ t }: { t: TaskRow }) {
  const d = t.delivery;
  if (!d || t.worker) return null;
  const proof = rowProof(t);
  const accepted = d.status === "accepted",
    closed = ["closed", "cancelled"].includes(d.status);
  const second = accepted
    ? "已签收"
    : closed
      ? labels[t.phase]
      : t.phase === "approval"
        ? "待审批"
        : t.phase === "unknown"
          ? "待核实"
          : t.phase === "detecting" || t.phase === "retrying" ? labels[t.phase] : "待签收";
  const last = proof
    ? labels[t.phase]
    : t.phase === "accepted"
      ? "待回执"
      : accepted
        ? labels[t.phase]
        : closed
          ? "未执行"
          : "待执行";
  return (
    <section className="exec-proof" aria-label="派发进度">
      <ol>
        {["已提交", second, last].map((text, i) => (
          <li
            key={i}
            className={
              i === 0 || (i === 1 && accepted) || (i === 2 && proof?.state === "done" && t.phase!=="invalidFile")
                ? "ok"
                : (i === 1 && closed) || (i === 2 && proof)
                  ? "closed"
                  : (i === 1 && !accepted) || (i === 2 && accepted)
                    ? "current"
                    : ""
            }
          >
            <i />
            {text}
          </li>
        ))}
      </ol>
      {(proof || d.codexSandbox) && (
        <div>
          {d.codexSandbox && <span>{d.codexSandbox === "workspace-write" ? "工作区写入" : "只读"}</span>}
          {proof && <span title={new Date(proof.endedAt).toLocaleString()}>已存回执</span>}
          {proof?.exitCode != null && <span>退出码 {proof.exitCode}</span>}
          {proof?.startedAt && (
            <span>{((Date.parse(proof.endedAt) - Date.parse(proof.startedAt)) / 1000).toFixed(1)} 秒</span>
          )}
          {proof?.toolCalls != null && <span>{proof.toolCalls} 次工具调用{proof.failedTools && proof.state!=="done" ? " · 失败 "+proof.failedTools+" 次" : ""}</span>}
          {proof?.outputTokens != null && <span>输出 {proof.outputTokens.toLocaleString()} tokens</span>}
        </div>
      )}
    </section>
  );
}
function summary(t: TaskRow, online: boolean) {
  if (t.phase==="error" && t.delivery?.execution?.failure==="incomplete") return "本轮或工具的结束记录不完整。请在原设备核实结果，避免重复执行。";
  if (t.phase==="error" && t.delivery?.execution?.failure==="turn") return "Agent 报告本轮失败，请查看会话中的最后一步。";
  if (t.phase==="preflight") return fileHint.preflight;
  if (t.phase==="error" && t.delivery?.execution?.failedTools && t.delivery.execution.failedTools===t.delivery.execution.toolCalls)
    return "工具调用全部失败，请在执行设备检查 Agent 运行环境和工具权限。";
  if (t.phase==="error" && t.delivery?.execution?.failure==="tools")
    return "有文件修改失败，请核对执行时间线与目标文件。";
  if (t.phase === "unverified")
    return online
      ? "设备已签收超过 2 分钟，尚无匹配的执行会话或结束回执。可核实回执，或在目标电脑检查文件。核实不会重新执行任务。"
      : "设备已签收，当前离线。重连后请核实执行结果，避免重复派发。";
  if (t.phase === "detecting") return "设备已上线，正在检测 Codex。检测结束后将重新核对设备和权限，可随时撤销排队。";
  if (t.phase === "retrying") return "暂未确认 Codex 可用，等待设备重新检测。任务仍在队列里，可撤销排队。";
  if (t.phase==="verified" && !t.session) return "已从执行回执恢复文件核验结果。";
  if (t.phase==="invalidFile" && !t.session) return "文件未通过核验。请先确认目标目录中的实际内容。";
  if (
    t.delivery?.execution &&
    t.phase === t.delivery.execution.state &&
    (!t.session || t.session.state !== t.phase)
  )
    return t.phase === "error"
      ? "执行端报告异常，请核对原设备日志。"
      : t.phase === "stopped"
        ? "执行端已确认停止。"
        : "进程正常退出。请在目标目录核对实际产物。";
  if (t.phase === "unknown")
    return t.worker?.status === "stop_unconfirmed"
      ? "尚未确认停止，请在蜂巢中复核。"
      : "尚未收到可靠的执行状态。请先核实回执，避免重复派发。";
  if (t.phase === "accepted") return "设备已签收，尚无匹配本次请求的执行结果。";
  if (t.phase === "queued")
    return t.worker ? "等待依赖或空闲工位。" : "目标设备上线后，控制面会重新检查权限和可用性。";
  if (t.phase === "approval") return t.approval?.detail || "等待审批结果。";
  return (
    t.session?.currentStep ||
    t.session?.summary ||
    t.worker?.summary ||
    t.worker?.currentStep ||
    (
      {
        cancelled: "请求已撤销。",
        closed: "未确认启动，请核对权限和设备。",
        sending: "等待设备响应，请勿重复发送。",
      } as Record<string, string>
    )[t.phase] ||
    labels[t.phase]
  );
}
function State({ t }: { t: TaskRow }) {
  return (
    <span className={"tk-status " + bucket(t.phase) + " " + t.phase}>
      <i />
      {labels[t.phase]}
    </span>
  );
}
export function Tasks({ navigate }: Pick<StudioProps, "navigate">) {
  const {
    nodes,
    settings,
    link,
    pairedDevices,
    deliveries,
    deliveryMode,
    deliveryAction,
    hives,
    isDemo,
    refresh,
    abortSession,
    authLocked,
  } = useKivo();
  const [toast, say] = useToast(),
    [demo] = useState(samples);
  const [scope, setScope] = useState("all"),
    [agent, pickAgent] = useState(""),
    [node, pickNode] = useState(""),
    [query, search] = useState("");
  const standalone=location.hash.split("?")[0]==="#/files";
  const view = standalone?"files":hashQuery().get("view");
  const files = view === "files", caps = view === "caps";
  const taskRoute = (query: Record<string,string>) => {
    const params = new URLSearchParams(query);
    if (hashQuery().get("demo") === "1") params.set("demo", "1");
    navigate("/tasks" + (params.size ? "?" + params : ""));
  };
  const {controllerPolicy,policy}=useKivo();
  const [busy, lock] = useState(false);
  const [selected, choose] = useState<string | undefined>(() => {
    const id = hashQuery().get("id");
    return id ? JSON.stringify(["delivery", id]) : undefined;
  });
  const [confirm, ask] = useState<{
    key: string;
    action: "stop" | "cancel";
    identity: string;
  }>();
  const visible = (type: string) => !settings.hiddenAgents.includes(type);
  const devices = nodes.map((n) => ({
    ...n,
    online: n.online && !pairedDevices.some((x) => x.nodeId === n.nodeId && x.status === "revoked"),
    sessions: n.sessions.map((s) => {
      if (isDemo && s.sessionId === "demo-agy-1")
        return {
          ...s,
          metadata: { source: "agy-cli", requestId: "demo-ced81b96" },
        };
      if (isDemo && s.sessionId === "demo-cdx-2")
        return {
          ...s,
          metadata: { managedByKivo: true, requestId: "demo-ab54dd0e" },
        };
      return s;
    }),
  }));
  const name = (id: string) => devices.find((n) => n.nodeId === id)?.displayName || id || "未分配设备";
  const rows = taskRows(devices, isDemo ? demo : deliveries, !isDemo && link.cloud === "online" ? hives : []);
  const matches = (...values: (string | undefined)[]) =>
    values.join(" ").toLowerCase().includes(query.trim().toLowerCase());
  const filtered = rows.filter(
    (t) =>
      (!agent || t.agent === agent) &&
      (!node || t.nodeId === node) &&
      matches(
        t.title,
        t.agent,
        agentMeta(t.agent).name,
        name(t.nodeId),
        t.nodeId,
        t.path,
        t.delivery?.artifact?.source,
        t.delivery?.artifact?.output,
        t.delivery?.taskId,
        t.delivery?.requestId,
        t.hive?.title,
        t.session?.sessionId,
      ),
  );
  const list = filtered.filter((t) => scope === "all" || bucket(t.phase) === scope);
  const t = list.find((x) => x.key === selected) ?? (!selected ? list[0] : undefined);
  const n = devices.find((x) => x.nodeId === t?.nodeId),
    s = t?.session,
    d = t?.delivery,
    m = s?.metadata;
  const proof = t && rowProof(t);
  const timing = t && (t.phase === "finishing" || (s?.metadata?.endedAt && t.phase !== "unknown"))
    ? turnTiming(s) : undefined;
  const stepNote=t && ["verified","running","done","finishing"].includes(t.phase) ? toolNote(s,proof) : "";
  const progress=t?.phase==="running" && n?.online ? runProgress(s) : undefined;
  const file = proof?.artifact ?? (!d ? m?.artifact as ArtifactProof | undefined : undefined);
  const changes = m?.managedByKivo && Array.isArray(m.changedFiles) ?
    m.changedFiles.filter((x):x is string=>typeof x==="string").slice(0,12) : [];
  const startedAt =
    proof?.startedAt ?? (typeof m?.turnStartedAt === "string" ? m.turnStartedAt : s?.startedAt);
  const endedAt = proof?.endedAt ?? (typeof m?.endedAt === "string" ? m.endedAt : undefined);
  const marker=(value:unknown)=>{
    if (!startedAt || typeof value!=="string") return;
    const delta=Date.parse(value)-Date.parse(startedAt);
    if (!Number.isFinite(delta)||delta<0||Date.parse(value)>Date.parse(endedAt??new Date().toISOString())) return;
    return stamp(value)+" · +"+(delta/1000).toFixed(1)+" 秒";
  };
  const stages=t?.agent==="codex"&& (proof||m?.managedByKivo)?stageDurations(proof?{...proof}:{...m,startedAt}):[];
  const firstTool=marker(proof?.firstToolAt??m?.firstToolAt);
  const firstMessage=marker(proof?.firstMessageAt??m?.firstMessageAt);
  const options = devices.flatMap((n) =>
    n.adapters.filter((a) => a.installed && visible(a.type)).map((a) => ({ n, a })),
  );
  const tools = options.filter(
    ({ n, a }) =>
      (!agent || a.type === agent) &&
      (!node || n.nodeId === node) &&
      matches(n.nodeId, n.displayName, a.type, agentMeta(a.type).name),
  );
  const canRoute = (type: string) =>
    n?.online &&
    visible(type) &&
    n.adapters.some(
      (a) =>
        a.installed &&
        a.type === type &&
        a.capabilities.l2Dispatch &&
        a.capabilities.workspaceDispatch !== false,
    );
  const again = t && t.path && n && canRoute(t.agent) && directoryValid(t.path, n.osPlatform);
  const back = () => {
    choose(undefined);
    ask(undefined);
  };
  const reset = () => {
    search("");
    pickNode("");
    pickAgent("");
    setScope("all");
    back();
  };
  const canChange =
    !isDemo && link.cloud === "online" && !authLocked && !!deliveryMode && deliveryMode !== "error";
  const identity = JSON.stringify([t?.stopId, d?.requestId, settings.localUrl, settings.cloudUrl, isDemo]);
  const act = async (action: "stop" | "cancel" | "check") => {
    if (busy || !t || isDemo) return;
    lock(true);
    ask(undefined);
    try {
      if (action === "stop" && t.stopId && s) {
        const ok = await abortSession(t.nodeId, t.agent, s.sessionId, t.stopId);
        say(ok ? "已确认 CLI 退出" : "尚未确认停止，请刷新检查");
      } else if (action !== "stop" && d && canChange) {
        const result = await deliveryAction(d.taskId, action);
        say(action === "cancel" ? "已撤销排队请求" : receiptMessage(result));
      }
    } catch {
      say("操作未确认，请刷新状态");
    } finally {
      lock(false);
    }
  };
  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      say("已复制");
    } catch {
      say("无法访问剪贴板，请选中文字复制");
    }
  };
  const info = (label: string, value?: string, compact = false) =>
    value ? (
      <div className="tk-pair">
        <dt>{label}</dt>
        <dd title={value}>{compact ? short(value) : value}</dd>
        {compact && (
          <button className="tk-copy" aria-label={"复制" + label} onClick={() => void copy(value)}>
            <Copy size={13} />
          </button>
        )}
      </div>
    ) : null;
  return (
    <div className="page-inner workdesk tasks">
      <Head title={standalone?"文件中心":"任务中心"}>
        <button className="btn primary sm" onClick={() => navigate("/dispatch")}>
          <Plus />
          新建任务
        </button>
        <MoreMenu
          items={[
            {
              label: busy ? "正在刷新…" : "刷新任务状态",
              icon: <RefreshCw size={14} />,
              disabled: busy,
              onClick: () => {
                void (async () => {
                  lock(true);
                  try {
                    await refresh();
                    say("已刷新");
                  } catch {
                    say("刷新失败");
                  } finally {
                    lock(false);
                  }
                })();
              },
            },
            ...(!standalone
              ? [
                  {
                    label: "智能调度（项目别名）",
                    icon: <Sparkles size={14} />,
                    onClick: () => navigate("/pilot"),
                  },
                  {
                    label: "蜂巢多 Agent 协同",
                    icon: <Hexagon size={14} />,
                    onClick: () => navigate("/hive"),
                  },
                ]
              : []),
            {
              label: "派发记录与后台服务",
              icon: <Clock3 size={14} />,
              onClick: () => navigate("/deliveries"),
            },
            ...(!isDemo &&
            !authLocked &&
            settings.cloudToken &&
            link.cloud === "online" &&
            /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/*$/i.test(settings.cloudUrl)
              ? [
                  {
                    label: "导出近 24h 脱敏摘要",
                    icon: <Download size={14} />,
                    title: "近 24 小时的传输与任务耗时、校验摘要，不含正文和路径",
                    onClick: () => {
                      void (async () => {
                        try {
                          const res = await fetch(settings.cloudUrl.replace(/\/+$/, "") + "/api/v1/diagnostics", {
                            headers: { Authorization: "Bearer " + settings.cloudToken },
                            cache: "no-store",
                            redirect: "error",
                          });
                          if (!res.ok) throw Error();
                          const data = await res.json();
                          if (data.schema !== 1 || !Array.isArray(data.transfers) || !Array.isArray(data.tasks))
                            throw Error();
                          saveFile("Kivo-diagnostics-" + Date.now() + ".json", JSON.stringify(data, null, 2));
                          say("已发起导出 · 近 24 小时脱敏摘要");
                        } catch {
                          say("导出失败，请检查本机控制面连接状态。");
                        }
                      })();
                    },
                  },
                ]
              : []),
          ]}
        />
      </Head>
      {!standalone&&<nav className="tk-nav" aria-label="任务视图">
        {([["", "任务列表"], ["caps", "执行能力"], ["files", "文件中心"]] as const).map(([mode, label]) => (
          <button
            key={mode}
            aria-pressed={mode === (files || caps ? view : "")}
            onClick={() => {
              reset();
              taskRoute(mode ? {view:mode} : {});
            }}
          >
            {label}
          </button>
        ))}
        <div className="spacer" />
        <small>
          <Monitor size={14} />
          {devices.filter((n) => n.online).length} / {devices.length} 台在线
        </small>
      </nav>}
      {!isDemo && (authLocked || (link.cloud !== "online" && link.local !== "online")) && (
        <p className="tk-note">
          <WifiOff size={14} />
          {authLocked ? "当前访问已加锁，请先解锁后查看完整数据。" : "本机后台服务连接中，暂仅显示缓存数据。"}
        </p>
      )}
      {!files && <div className="desk-tools tk-tools">
        <Find
          label={caps ? "搜索设备或 Agent" : "搜索任务、文件、目录或请求号"}
          value={query}
          set={(v) => {
            search(v);
            back();
          }}
        />
        <Filter
          value={node}
          set={(v) => {
            pickNode(v);
            back();
          }}
          label="筛选设备"
          all="全部设备"
          options={[
            ...new Set([...devices.map((n) => n.nodeId), ...rows.map((r) => r.nodeId).filter(Boolean)]),
          ].map((id) => [id, name(id)])}
        />
        <Filter
          value={agent}
          set={(v) => {
            pickAgent(v);
            back();
          }}
          label="筛选 Agent"
          all="全部 Agent"
          options={[...new Set([...options.map((o) => o.a.type), ...rows.map((r) => r.agent)])].map((id) => [
            id,
            agentMeta(id).name,
          ])}
        />
      </div>}
      {files ? (
        <FileCenter rows={rows} openTask={(id) => taskRoute({id})}/>
      ) : caps ? (
        <section className="tk-caps">
          <div className="tk-cap">
            <span>Agent / 设备</span>
            <span>会话观察</span>
            <span>派发任务</span>
            <span>指定目录</span>
            <span>可停止进程</span>
            <span />
          </div>
          {tools.map(({ n, a }) => {
            const c = a.capabilities,
              can = n.online && c.l2Dispatch;
            const count = n.sessions.filter(
              (x) =>
                x.adapterType === a.type && x.metadata?.canStop === true && x.metadata.managedByKivo === true,
            ).length;
            const flag = (v: boolean) =>
              !n.online ? "离线" : v ? <Check aria-label="支持" size={16} /> : "—";
            return (
              <div className="tk-cap" key={JSON.stringify([n.nodeId, a.type])}>
                <div>
                  <AgentIcon type={a.type} size={26} />
                  <div>
                    <b>{agentMeta(a.type).name}</b>
                    <small>{n.displayName}</small>
                  </div>
                </div>
                <span>{flag(c.l1Watch)}</span>
                <span>{can ? flag(true) : n.online ? unavailableLabel(a) : "离线"}</span>
                <span>{flag(can && c.workspaceDispatch !== false)}</span>
                <span>{n.online && count ? count + " 个" : "—"}</span>
                <button
                  className="btn sm"
                  aria-label={"派发至 " + n.displayName + " " + agentMeta(a.type).name}
                  disabled={!can}
                  onClick={() =>
                    navigate("/dispatch?" + new URLSearchParams({ node: n.nodeId, agent: a.type }))
                  }
                >
                  派发
                  <ArrowUpRight />
                </button>
              </div>
            );
          })}
          {!tools.length && <p className="tk-blank">没有匹配的 Agent</p>}
          <footer>由各设备上报，登录与额度需另行确认。仅显示能精确停止的托管进程。</footer>
        </section>
      ) : (
        <>
          <div className="tk-filters">
            {tabs.map(([key, title]) => (
              <button
                key={key}
                aria-pressed={key === scope}
                onClick={() => {
                  setScope(key);
                  back();
                }}
              >
                {title}
                <span>
                  {key === "all" ? filtered.length : filtered.filter((x) => bucket(x.phase) === key).length}
                </span>
              </button>
            ))}
          </div>
          {!list.length ? (
            <div className="tk-blank">
              <Inbox />
              <b>{rows.length ? "没有匹配的任务" : "还没有任务"}</b>
              <button className="btn sm" onClick={() => (rows.length ? reset() : navigate("/pilot"))}>
                {rows.length ? "清空筛选" : "前往 Kivo 调度"}
              </button>
            </div>
          ) : (
            <div className="tk-split">
              <section className="tk-list" aria-label="任务">
                {list.map((r) => (
                  <button
                    className="tk-row"
                    key={r.key}
                    aria-pressed={t?.key === r.key}
                    onClick={() => choose(r.key)}
                  >
                    <AgentIcon type={r.agent} size={25} />
                    <div>
                      <b>{r.title}</b>
                      <small>
                        {agentMeta(r.agent).short} <span>·</span> {name(r.nodeId)}
                        {r.path && "  /  " + basename(r.path)}
                      </small>
                    </div>
                    <div>
                      <State t={r} />
                      <small title={stamp(r.updated)}>{relTime(r.updated)}</small>
                    </div>
                  </button>
                ))}
              </section>
              {!t ? (
                <aside className="tk-blank">
                  <b>此任务已不在当前列表</b>
                  <button className="btn sm" onClick={reset}>
                    返回全部任务
                  </button>
                </aside>
              ) : (
                <aside key={t.key} className="tk-detail">
                  <div className="tk-kicker">
                    <span>
                      {t.hive
                        ? "蜂巢 · " + t.hive.title
                        : t.approval
                          ? "权限审批"
                          : d
                            ? "普通派发"
                            : m?.managedByKivo
                              ? "Kivo 托管"
                              : "会话观察"}
                    </span>
                    <State t={t} />
                  </div>
                  <h2>{t.title}</h2>
                  <div className="tk-owner">
                    <AgentIcon type={t.agent} size={18} />
                    {agentMeta(t.agent).name}
                    <ChevronRight size={13} />
                    {name(t.nodeId)}
                  </div>
                  <ExecutionTrace t={t} />
                  {n?.online&&s&&s.adapterType==="codex"&&m?.managedByKivo===true&&["running","finishing"].includes(t.phase)&&!m.endedAt&&<PhaseBar session={s}/>}
                  {stages.length>0 && <details className="phase-detail"><summary>执行分段耗时</summary><section className="pull-stages" aria-label="执行分段耗时">
                    {stages.map(({label,ms})=><div key={label}><span>{label}</span>
                      <b>{ms<1000?ms+" ms":(ms/1000).toFixed(2)+" 秒"}</b></div>)}
                  </section>
                    {proof?.toolSpans?.map((step,i)=><div className="phase-step" key={i}>
                      <span className={"trace-kind "+step.kind}>
                        {step.kind==="command"?<Terminal/>:step.kind==="file"?<FilePenLine/>:step.kind==="mcp"?<Plug/>:<Wrench/>}
                        {i+1} · {step.kind==="command"?"命令":step.kind==="file"?"文件修改":step.kind==="mcp"?"MCP 工具"+(step.name?" · "+step.name:""):"工具"}
                        {step.failed&&<em>{step.reason==="timeout"?"超时":step.reason==="denied"?"访问被拒绝":step.reason==="exit"?"非零退出":"失败"}</em>}
                      </span>
                      <span>{stamp(step.startedAt)} → {stamp(step.endedAt||"")}</span>
                      <span>{step.endedAt?Date.parse(step.endedAt)-Date.parse(step.startedAt):"—"} ms{step.gapMs!==undefined?" · 间隔 "+step.gapMs+" ms":""}</span>
                    </div>)}
                    <small>各项可能重叠。命令间等待包括模型、网络和其他步骤，缺失事件不作估算。</small>
                  </details>}
                  {!!m?.turnEndedAt && !proof && !m.endedAt && t.phase==="finishing" ?
                    <small>本轮已返回，仍在等待 CLI 退出和文件核验。无需重复派发。</small>:null}
                  {stepNote && <div className="run-tool-note" role="status">{stepNote}</div>}
                  {(t.phase==="verified" || t.phase==="invalidFile") && (
                    <section className={"tk-file "+t.phase} aria-label="文件核验结果">
                      <strong>{t.phase==="verified" ? <FileCheck2/> : <FileWarning/>}
                        {d?.artifact?.output || "输出文件"}
                      </strong>
                      {file?.status==="verified" ? <>
                        <p>{d?.artifact?.source ? "与 "+d.artifact.source+" 原文一致，源文件内容未变" : "非空文件已新增或内容已更新"} · {file.bytes?.toLocaleString()} 字节</p>
                        {d?.artifact?.collect && <FileTransfer d={d}/>}
                        {file.sha256 && <div title={file.sha256}><span>SHA-256</span><code>{short(file.sha256)}</code>
                          <button className="tk-copy" aria-label="复制文件摘要" onClick={()=>void copy(file.sha256!)}><Copy size={13}/></button></div>}
                      </> : <p>{file ? fileHint[file.status] : "缺少与本次规则匹配的核验记录，请在执行设备核对文件。"}</p>}
                    </section>
                  )}
                  {(!progress || progress.tool || changes.length>0 || s?.progress) && <section className={"tk-summary" + (["unverified","error","preflight"].includes(t.phase) ? " review" : "")}>
                    <strong>
                      {t.phase === "approval" ? (
                        <ShieldCheck />
                      ) : t.phase === "done" ? (
                        <CircleCheck />
                      ) : t.phase === "queued" ? (
                        <Clock3 />
                      ) : (
                        <Activity />
                      )}
                      {t.phase === "approval" ? "审批内容" : t.phase === "unverified" ? "缺少执行结果" :
                        t.phase === "finishing" && timing ? turnDuration(timing) :
                        t.phase==="invalidFile" && s ? "Agent 回复 · 以文件核验为准" :
                        t.phase==="error" || t.phase==="preflight" ? "需要处理" : s && ["verified","done"].includes(t.phase) ? "执行摘要" : s ? "最近动态" : "当前进度"}
                    </strong>
                    <p>{summary(t, !!n?.online)}</p>
                    {t.phase==="finishing" && t.delivery?.artifact?.output && (
                      <div className="run-pending-file"><Clock3 size={14}/>待核验 · <bdi>{t.delivery.artifact.output}</bdi></div>
                    )}
                    {t.phase === "finishing" && <>
                      {timing?.replyAt && s?.summary && <div className="tk-reply">
                        <button type="button" className="btn ghost sm" onClick={()=>void copy(s.summary!)}>
                          <Copy size={13}/>复制回复摘要
                        </button>
                        <p>{s.summary}</p>
                      </div>}
                      <small>{timing&&timing.waitMs>=10000?"可以切换页面，无需重复派发。":""}
                        {d?.artifact ? "收尾后自动核验文件，请以核验结果为准。" : "收尾后确认执行结果。"}</small>
                    </>}
                    {changes.length>0 && <details className="tk-changes" open={changes.length<4}>
                      <summary>Agent 报告的文件改动 · 未独立核验</summary>
                      {changes.map((path,i)=><button type="button" key={i} title="复制相对路径" onClick={()=>void copy(path)}><code>{path}</code><Copy size={13}/></button>)}
                    </details>}
                    {s?.progress && s.progress.total > 0 && (
                      <div className="tk-progress">
                        <progress value={s.progress.done} max={s.progress.total} />
                        {s.progress.done} / {s.progress.total}
                      </div>
                    )}
                  </section>}
                  {t.path && (
                    <div className="tk-path">
                      <Folder />
                      <span>{t.path}</span>
                      <button className="tk-copy" aria-label="复制目录" onClick={() => void copy(t.path!)}>
                        <Copy size={14} />
                      </button>
                    </div>
                  )}
                  <dl>
                    {(d?.createdAt || t.approval?.createdAt) &&
                      info("提交时间", stamp(d?.createdAt || t.approval?.createdAt || ""))}
                    {!startedAt && !endedAt && info("最近更新", stamp(t.updated))}
                    {startedAt && info("启动时间", stamp(startedAt))}
                    {firstTool && info("首次工具事件",firstTool)}
                    {firstMessage && info("首条消息",firstMessage)}
                    {timing?.replyAt && info("最后回复", stamp(timing.replyAt))}
                    {(timing?.turnEndedAt||proof?.turnEndedAt) && info("结束信号", stamp((timing?.turnEndedAt||proof?.turnEndedAt)!))}
                    {(timing?.processExitedAt||proof?.processExitedAt) && info("进程退出", stamp((timing?.processExitedAt||proof?.processExitedAt)!))}
                    {endedAt && info((timing?.processExitedAt||proof?.processExitedAt)?"收尾完成":"退出时间", stamp(endedAt))}
                    {timing && !timing.live && info("收尾用时", turnDuration(timing))}
                    {!proof && typeof m?.exitCode === "number" && info("退出码", String(m.exitCode))}
                    {info(
                      "请求编号",
                      d?.requestId ||
                        t.worker?.attemptId ||
                        (typeof m?.requestId === "string" ? m.requestId : undefined),
                      true,
                    )}
                    {info("会话编号", s?.sessionId || d?.sessionId, true)}
                    {info("模型", s?.model)}
                  </dl>
                  {m?.wrapper === true && <small>批处理启动器仅跟踪入口进程。请在目标电脑核实子进程。</small>}
                  <div className="tk-actions">
                    {t.phase === "approval" && n?.online && (
                      <button
                        className="btn sm primary"
                        onClick={() =>
                          navigate(
                            "/approvals?" +
                              new URLSearchParams({
                                node: t.nodeId,
                                ...(t.approval ? { approval: t.approval.approvalId } : {}),
                              }),
                          )
                        }
                      >
                        核对审批
                        <ChevronRight />
                      </button>
                    )}
                    {s && (
                      <button className="btn sm" onClick={() => navigate(sessionRoute(s))}>
                        查看会话
                        <ArrowUpRight />
                      </button>
                    )}
                    {t.hive && (
                      <button className="btn sm" onClick={() => navigate("/hive")}>
                        查看蜂巢
                      </button>
                    )}
                    {again && (
                      <button
                        className="btn sm"
                        onClick={() =>
                          transfer(navigate, "dispatch", {
                            node: t.nodeId,
                            agent: t.agent,
                            dir: t.path,
                            body: "",
                            origin: JSON.stringify([
                              isDemo ? "demo" : "live",
                              settings.cloudUrl,
                              settings.localUrl,
                            ]),
                          })
                        }
                      >
                        在此目录新建
                      </button>
                    )}
                    {d &&
                      (d.status === "unknown" || (d.status === "accepted" && !d.execution && !t.stopId)) && (
                        <button
                          disabled={!canChange || busy || !n?.online}
                          title={n?.online ? "只核实当前请求，不重发任务" : "设备上线后可核实"}
                          className={t.phase === "unverified" ? "btn sm primary" : "btn sm"}
                          onClick={() => void act("check")}
                        >
                          核实回执
                        </button>
                      )}
                    {d?.status === "queued" && (
                      <button
                        disabled={!canChange || busy}
                        className="btn sm"
                        onClick={() => ask({ key: t.key, identity, action: "cancel" })}
                      >
                        撤销排队
                      </button>
                    )}
                    {t.stopId && !isDemo && (
                      <button
                        disabled={busy}
                        className="btn danger sm"
                        onClick={() => (controllerPolicy??policy)?.mode==="turbo"?void act("stop"):ask({ key: t.key, identity, action: "stop" })}
                      >
                        <Square />
                        停止执行
                      </button>
                    )}
                  </div>
                  {confirm?.key === t.key &&
                    confirm.identity === identity &&
                    ((confirm.action === "stop" && t.stopId) ||
                      (confirm.action === "cancel" && d?.status === "queued")) && (
                      <Dialog
                        title={confirm.action === "stop" ? "停止此执行？" : "撤销排队请求？"}
                        close={() => ask(undefined)}
                      >
                        <p>
                          {name(t.nodeId)} · {agentMeta(t.agent).name} · {t.title}
                        </p>
                        <p>
                          {confirm.action === "stop"
                            ? "将请求终止本次 CLI 进程。已写入的文件会保留，独立子进程可能继续运行。"
                            : "撤销后不会再向目标设备投递此请求。"}
                        </p>
                        <div className="tk-actions">
                          <button className="btn" onClick={() => ask(undefined)}>
                            取消
                          </button>
                          <button className="btn danger" onClick={() => void act(confirm.action)}>
                            确认{confirm.action === "stop" ? "停止" : "撤销"}
                          </button>
                        </div>
                      </Dialog>
                    )}
                </aside>
              )}
            </div>
          )}
        </>
      )}
      {toast}
    </div>
  );
}
