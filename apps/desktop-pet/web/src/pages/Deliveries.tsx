import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronRight,
  Copy,
  Folder,
  Inbox,
  ListFilter,
  Monitor,
  Plus,
  RefreshCw,
  Server,
  WifiOff,
  X,
} from "lucide-react";
import { Head, Find } from "../components/Desk";
import { AgentIcon } from "../components/ui";
import { desktop, type ServiceStatus, type WorkerStatus } from "../lib/desktop";
import type { Delivery } from "../lib/types";
import { bucket, taskRows, receiptMessage, labels as taskLabels } from "../lib/taskRows";
import { agentMeta } from "../lib/agents";
import { useKivo } from "../lib/store";
import "../styles/deliveries.css";
const hints = {
  queued: "仅在原设备重新上线后投递，届时会重新检查权限和 Agent 能力。",
  approval: "请在审批中心核对任务内容和执行目录。",
  sending: "正在等待设备响应，请勿重复提交。",
  unknown: "设备可能已接收。核实只查询回执，不会重发任务。",
  cancelled: "已从派发队列撤销，目标设备不会再收到这条请求。",
  accepted: "设备确认接收。可在对应 Agent 的会话中查看执行进展。",
  closed: "未确认启动。请检查审批结果、设备身份、权限和 Agent 能力。",
};
const states = {
  running: "运行中",
  unhealthy: "无响应",
  blocked: "等待控制面",
  failed: "重试已停止",
  conflict: "端口冲突",
  external: "外部服务",
  starting: "启动中",
  retrying: "等待重启",
  stopped: "已停止",
};
export function samples(): Delivery[] {
  const data: [Delivery["status"], string, string, string, string][] = [
    ["queued", "lab-gpu", "dsh", "/home/lab/kivo/bench", "518ba320"],
    ["approval", "studio-win32", "workbuddy", "C:\\Users\\kivo\\Desktop", "9c8adb30"],
    ["unknown", "macbook-air", "codex", "/Users/studio/Kivo/web", "65c8e7f4"],
    ["accepted", "studio-win32", "antigravity", "D:\\Kivo", "ced81b96"],
    ["accepted", "macbook-air", "codex", "/Users/studio/Projects/Kivo", "ab54dd0e"],
    ["cancelled", "lab-gpu", "dsh", "/home/lab/archive", "f30b35d8"],
  ];
  return data.map(([status, targetNodeId, adapterType, workspacePath, id], i) => {
    const time = new Date(Date.now() - (i * i + 1) * 91000).toISOString();
    return {
      taskId: id,
      ...(status==="approval"?{approvalId:"demo-apr-1"}:{}),
      requestId: "demo-" + id,
      status,
      targetNodeId,
      adapterType,
      workspacePath,
      createdAt: time,
      updatedAt: time,
    };
  });
}
const clock = (s: string) =>
  new Date(s).toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit" });
function ServicePanel({ demo }: { demo: boolean }) {
  const [real, set] = useState<ServiceStatus>();
  const [message, tell] = useState("");
  const [working, lock] = useState(false);
  const generation = useRef(0);
  const call = desktop?.services;
  const [model, update] = useState({ active: true, keep: false });
  const fake: ServiceStatus = {
    supported: true,
    ...model,
    cloud: { state: model.active ? "running" : "stopped", port: 4730 },
    node: { state: model.active ? "running" : "stopped", port: 4720, connected: model.active },
  };
  const info = demo ? fake : real;
  useEffect(() => {
    if (demo || !call || working) return;
    const token = ++generation.current;
    const refresh = () =>
      call("status")
        .then((v) => {
          if (token === generation.current) set(v);
        })
        .catch(() => {
          if (token === generation.current) set(undefined);
        });
    void refresh();
    const timer = setInterval(() => void refresh(), 4000);
    return () => {
      clearInterval(timer);
      generation.current++;
    };
  }, [demo, call, working]);
  async function act(a: "start" | "stop" | "keep" | "restart") {
    if (working) return;
    if (demo) {
      update((m) => (a === "keep" ? { ...m, keep: !m.keep } : { ...m, active: a !== "stop" }));
      tell("预览操作仅在本页生效");
      return;
    }
    if (!call) return;
    generation.current++;
    lock(true);
    tell("");
    try {
      set(await call(a, !info?.keep));
    } catch {
      tell("操作未确认，请重新检查本机后台。");
    } finally {
      lock(false);
    }
  }
  if (!demo && (!call || !real?.supported))
    return (
      <div className="delivery-foot">
        <Monitor size={15} />
        {call && !real
          ? "正在检查本机后台，如无响应请重新打开桌面端。"
          : "后台的启动与常驻设置可在 Kivo 桌面版中管理。"}
      </div>
    );
  function worker(label: string, w: WorkerStatus) {
    const ok = ["running", "external"].includes(w.state);
    return (
      <div className="resident-unit">
        {label === "本地控制面" ? <Server /> : <Monitor />}
        <div>
          <b>{label}</b>
          <span className={"worker-dot " + (ok ? "up" : w.state === "stopped" ? "off" : "")} />
          {states[w.state]}
          <small>
            {w.port ? "端口 " + w.port : "本机"}
            {w.localOnly
              ? " · 仅本机"
              : w.connected !== undefined && ok
                ? w.connected
                  ? " · 已连接"
                  : " · 未连接控制面"
                : ""}
            {w.restarts ? " · 重启 " + w.restarts + " 次" : ""}
          </small>
        </div>
      </div>
    );
  }
  return (
    <section aria-label="本机后台" className="resident-pane">
      <div className="resident-line">
        {worker("本地控制面", info!.cloud)}
        {worker("节点", info!.node)}
        <div className="resident-actions">
          {info?.active && (
            <button className="btn ghost sm" disabled={working} onClick={() => void act("restart")}>
              <RefreshCw />
              重启
            </button>
          )}
          <button
            className="btn sm"
            disabled={working}
            onClick={() => void act(info?.active ? "stop" : "start")}
          >
            {working ? "处理中…" : info?.active ? "停止后台" : "启动后台"}
          </button>
        </div>
      </div>
      <div className="resident-pref">
        <div>
          <b>退出 Kivo 后保持后台运行</b>
          <small>
            {info?.keep
              ? "退出后仍可接单，审批规则继续生效。注销或关机后停止。"
              : "关闭到托盘仍可接单，完全退出时停止托管服务。"}
          </small>
        </div>
        <button
          className={"switch" + (info?.keep ? " on" : "")}
          aria-label="退出 Kivo 后保持后台运行"
          aria-pressed={!!info?.keep}
          disabled={working}
          onClick={() => void act("keep")}
        />
      </div>
      {info?.versionMismatch && <p>后台版本与桌面端不同，请在空闲时重启后台。</p>}
      {[info?.cloud.state, info?.node.state].includes("external") && (
        <p>外部服务由原程序管理，停止后台不会关闭它。</p>
      )}
      {[info?.cloud.state, info?.node.state].includes("conflict") && (
        <p>端口已被其他程序占用，请释放端口后重启后台。</p>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
export function Deliveries({ navigate }: { navigate: (route: string) => void }) {
  const { nodes, link, isDemo, deliveryMode, deliveries, deliveryAction, authLocked } = useKivo();
  const [sample, change] = useState(samples);
  const [query, search] = useState("");
  const [scope, select] = useState(0);
  const [detail, open] = useState("");
  const [cancel, confirm] = useState("");
  const [busy, lock] = useState("");
  const [message, tell] = useState("");
  const [copied, copy] = useState("");
  useEffect(() => {
    confirm("");
    open("");
    tell("");
  }, [isDemo, link.cloud]);
  const online = link.cloud === "online";
  const rows = isDemo ? sample : deliveries;
  const tasks = new Map(taskRows(nodes, rows, []).flatMap(t => t.delivery ? [[t.delivery.taskId, t] as const] : []));
  const name = (x: Delivery) => nodes.find((n) => n.nodeId === x.targetNodeId)?.displayName ?? x.targetNodeId;
  const group = (x: Delivery) => {
    const state = bucket(tasks.get(x.taskId)?.phase ?? x.status);
    return state === "attention" ? 1 : state === "ended" ? 3 : 2;
  };
  const count = [rows.length, 0, 0, 0];
  for (const row of rows) count[group(row)]++;
  const list = rows
    .filter(
      (x) =>
        (!scope || group(x) === scope) &&
        [name(x), x.targetNodeId, x.requestId, x.workspacePath, agentMeta(x.adapterType).name]
          .join(" ")
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
    )
    .sort((a, b) => Date.parse(tasks.get(b.taskId)?.updated || b.updatedAt) -
      Date.parse(tasks.get(a.taskId)?.updated || a.updatedAt));
  const selected = rows.find((t) => t.taskId === cancel);
  const writable = isDemo || (online && !!deliveryMode && deliveryMode !== "error");
  async function act(x: Delivery, a: "cancel" | "check") {
    if (!writable || busy) return;
    lock(x.taskId);
    tell("");
    confirm("");
    try {
      if (isDemo) {
        change((prev) =>
          prev.map((t) =>
            t.taskId === x.taskId
              ? {
                  ...t,
                  status: a === "check" ? "accepted" : "cancelled",
                  updatedAt: new Date().toISOString(),
                }
              : t,
          ),
        );
        tell(a === "check" ? "模拟回执已核实，未重发任务。" : "已撤销演示任务。");
      } else {
        const r = await deliveryAction(x.taskId, a);
        tell(a === "cancel" ? "排队任务已撤销。" : receiptMessage(r));
      }
    } catch {
      tell("操作未确认，请检查设备连接和最新状态。");
    } finally {
      lock("");
    }
  }
  return (
    <div className="page-inner workdesk delivery-page">
      <Head title="派发记录">
        <button className="btn primary sm" onClick={() => navigate("/dispatch")}>
          <Plus />
          新建派发
        </button>
      </Head>
      <h2>本机后台</h2>
      <ServicePanel key={isDemo ? "demo" : "live"} demo={isDemo} />
      <div className="delivery-title">
        <h2>跨设备派发</h2>
        <small>
          {isDemo
            ? "演示队列"
            : !online
              ? "控制面未连接"
              : deliveryMode === "disk"
                ? "已启用本地保存"
                : deliveryMode === "error"
                  ? "存储不可用"
                  : deliveryMode === "memory"
                    ? "仅内存，重启后清空"
                    : "当前服务不支持记录"}
        </small>
      </div>
      <div className="delivery-tools">
        <div className="delivery-filters">
          {["全部", "需处理", "未结束", "已结束"].map((label, i) => (
            <button
              key={label}
              aria-pressed={scope === i}
              onClick={() => {
                select(i);
                confirm("");
                tell("");
              }}
            >
              {label}
              <span>{count[i]}</span>
            </button>
          ))}
        </div>
        <Find label="搜索设备、目录或请求号" value={query} set={search} />
      </div>
      {message && (
        <div className="delivery-info" role="status">
          {message}
          <button aria-label="关闭提示" onClick={() => tell("")}>
            <X size={15} />
          </button>
        </div>
      )}
      {deliveryMode === "error" && !isDemo && (
        <div className="banner">无法写入派发记录，已暂停接单。请检查存储空间和记录文件。</div>
      )}
      {selected?.status === "queued" && (
        <div className="delivery-confirm" role="alert">
          <div>
            撤销发往 {name(selected)} 的任务？
            <small>
              {selected.workspacePath ?? "默认目录"} · {selected.requestId}
            </small>
          </div>
          <button className="btn sm" onClick={() => confirm("")}>
            保留任务
          </button>
          <button
            className="btn sm"
            disabled={!!busy || !writable}
            onClick={() => void act(selected, "cancel")}
          >
            确认撤销
          </button>
        </div>
      )}
      <div className="delivery-table">
        <div className="delivery-columns">
          <span>Agent</span>
          <span>设备与目录</span>
          <span>任务状态</span>
          <span>最近更新</span>
          <span>操作</span>
        </div>
        {list.map((x) => {
          const id = x.taskId,
            expanded = detail === id;
          const actDisabled = !!busy || !writable;
          const t = tasks.get(id);
          const phase = t?.phase ?? x.status;
          const localDate = new Date(t?.updated || x.updatedAt);
          const review = phase === "unverified";
          return (
            <div key={id} className={"delivery-row" + (expanded ? " expanded" : "")}>
              <button
                className="delivery-main"
                aria-expanded={expanded}
                onClick={() => {
                  open(expanded ? "" : id);
                  copy("");
                }}
              >
                <span>
                  <ChevronRight size={13} />
                  <AgentIcon type={x.adapterType} size={19} />
                  <b className="truncate" title={agentMeta(x.adapterType).name}>
                    {agentMeta(x.adapterType).name}
                  </b>
                </span>
                <span>
                  <b>{name(x)}</b>
                  <small>{x.workspacePath ?? "默认目录"}</small>
                </span>
                <span className={"delivery-state " + phase}>{taskLabels[phase]}</span>
                <time title={localDate.toLocaleString()}>
                  {localDate.toDateString() === new Date().toDateString()
                    ? clock(t?.updated || x.updatedAt)
                    : localDate.toLocaleDateString("zh-CN")}
                </time>
              </button>
              {x.status === "queued" ? (
                <button className="btn sm ghost" disabled={actDisabled} onClick={() => confirm(id)}>
                  撤销
                </button>
              ) : x.status === "unknown" || review ? (
                <button className="btn sm ghost" disabled={actDisabled} onClick={() => void act(x, "check")}>
                  {busy === id ? "查询中…" : "核实回执"}
                </button>
              ) : x.status === "approval" ? (
                <button className="btn sm ghost" onClick={() => navigate("/approvals")}>
                  去审批
                </button>
              ) : (
                <button className="btn sm ghost" onClick={() => open(expanded ? "" : id)}>
                  {expanded ? "收起" : "详情"}
                </button>
              )}
              {expanded && (
                <div className="delivery-detail">
                  <b>{review ? "设备已签收，未找到对应会话或结束回执。核实只查询记录，不会重发。" :
                    phase === "detecting" || phase === "retrying" ? "设备已上线，正在等待 Codex 检测结果。任务尚未下发。" :
                    phase==="preflight" ? "文件预检失败，未启动 Agent。请在任务中心核对。" :
                    x.execution ? "已存执行回执 · " + taskLabels[phase] +
                      (x.execution.exitCode != null ? " · 退出码 " + x.execution.exitCode : "") :
                    hints[x.status]}</b>
                  <button className="delivery-jump" onClick={() => navigate("/tasks?id=" + encodeURIComponent(id))}>查看任务<ChevronRight size={13}/></button>
                  <div>
                    {x.targetNodeId} · {x.workspacePath ?? "默认目录"}
                  </div>
                  <div>
                    请求号 {x.requestId}{" "}
                    <button
                      title="复制请求号"
                      onClick={() =>
                        void Promise.resolve()
                          .then(() => navigator.clipboard.writeText(x.requestId))
                          .then(() => copy(id))
                          .catch(() => tell("无法使用剪贴板，请手动复制。"))
                      }
                    >
                      {copied === id ? <Check /> : <Copy />}
                    </button>
                  </div>
                  <div>
                    创建于 {new Date(x.createdAt).toLocaleString()}
                    {x.sessionId ? " · 会话 " + x.sessionId : ""}
                  </div>
                </div>
              )}
            </div>
          );
        })}
        {!list.length && (
          <div className="delivery-empty">
            {online || isDemo ? <Inbox /> : <WifiOff />}
            <b>
              {!isDemo && authLocked
                ? "需要验证访问令牌"
                : !online && !isDemo
                  ? "本地控制面连接中断"
                  : rows.length
                    ? "没有匹配的派发"
                    : "暂无跨设备派发"}
            </b>
            {rows.length ? (
              <button
                className="btn sm"
                onClick={() => {
                  search("");
                  select(0);
                }}
              >
                清空筛选
              </button>
            ) : (
              <button className="btn sm" onClick={() => navigate(!online && !isDemo ? "/devices" : "/pilot")}>
                {!online && !isDemo ? "查看设备" : "前往 Kivo 调度"}
              </button>
            )}
          </div>
        )}
      </div>
      <div className="delivery-foot">
        <ListFilter size={14} />
        仅显示经控制面派发的托管任务。签收后按匹配的会话和执行回执更新状态。
      </div>
    </div>
  );
}
