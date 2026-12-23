import type {
  AgentSessionSnapshot as Session,
  MachineNode,
  PendingApproval,
  Delivery,
  HiveSession,
  HiveWorkerTask,
} from "./types";

export const labels = {
  queued: "排队中",
  detecting: "等待检测",
  retrying: "等待重试",
  sending: "发送中",
  approval: "待审批",
  unknown: "待核实",
  accepted: "已签收",
  unverified: "结果待核实",
  cancelled: "已撤销",
  closed: "已关闭",
  running: "执行中",
  finishing: "正在收尾",
  observed: "会话活跃",
  done: "已结束",
  verified: "文件已核验",
  invalidFile: "核验未通过",
  preflight: "预检失败",
  error: "执行异常",
  stopped: "已停止",
  paused: "已暂停",
  idle: "空闲",
  draft: "草稿",
  stopping: "停止中",
};
type Phase = keyof typeof labels;
export type TaskRow = {
  key: string;
  nodeId: string;
  agent: string;
  phase: Phase;
  title: string;
  path?: string;
  updated: string;
  session?: Session;
  delivery?: Delivery;
  approval?: PendingApproval;
  worker?: HiveWorkerTask;
  hive?: HiveSession;
  stopId?: string;
};
const key = (...args: unknown[]) => JSON.stringify(args);
const workerPhase: Record<HiveWorkerTask["status"], Phase> = {
  running: "running",
  reconciling: "unknown",
  stop_unconfirmed: "unknown",
  waiting_approval: "approval",
  aborted: "stopped",
  done: "done",
  error: "error",
  draft: "draft",
  queued: "queued",
};
export const bucket = (p: Phase) =>
  ["approval", "unknown", "unverified", "error","invalidFile","preflight"].includes(p)
    ? "attention"
    : ["running", "finishing", "observed", "stopping"].includes(p)
      ? "live"
      : ["queued", "detecting", "retrying", "sending", "accepted", "paused", "draft", "idle"].includes(p)
        ? "waiting"
        : "ended";

// Managed timestamps come from the execution host. Freeze completed spans on that clock.
export function turnTiming(session?: Session, now = Date.now()) {
  const m = session?.metadata;
  if (!session || m?.managedByKivo !== true || typeof m.turnEndedAt !== "string") return;
  const started = Date.parse(session.startedAt ?? "");
  const terminal = Date.parse(m.turnEndedAt);
  if (!Number.isFinite(started) || !Number.isFinite(terminal) || terminal < started) return;
  const live = session.state === "running" || session.state === "thinking";
  if (live ? m.endedAt != null || m.stopRequested : typeof m.endedAt !== "string") return;
  const end = live ? now : Date.parse(String(m.endedAt));
  if (!Number.isFinite(end) || (!live && end < terminal)) return;
  const reply = typeof m.replyAt === "string" ? Date.parse(m.replyAt) : NaN;
  const exit=typeof m.processExitedAt==="string"?Date.parse(m.processExitedAt):NaN;
  const exited=exit>=terminal&&exit<=end;
  const replyAt = reply >= started && reply <= terminal ? String(m.replyAt) : undefined;
  return {
    live,
    replyAt,
    turnEndedAt: m.turnEndedAt,
    waitMs: Math.max(0, end - terminal),
    processExitedAt:exited?String(m.processExitedAt):undefined,
    processWaitMs:exited?exit-terminal:undefined,
    drainMs:exited?end-exit:undefined,
    replyToExitMs: !live && replyAt ? end - reply : undefined,
  };
}

export function turnDuration(timing: NonNullable<ReturnType<typeof turnTiming>>) {
  const seconds = (ms: number) => ms < 1000 ? ms + " 毫秒" : (ms / 1000).toFixed(1) + " 秒";
  if (timing.drainMs!=null && timing.processWaitMs!=null && (timing.live||timing.drainMs>=50))
    return timing.live ? "等待输出流关闭 " + seconds(timing.drainMs) :
      "进程退出 " + seconds(timing.processWaitMs) + " · 输出流关闭 " + seconds(timing.drainMs);
  if (timing.live) return "已等待 " + Math.floor(timing.waitMs / 1000) + " 秒";
  return timing.replyToExitMs != null
    ? "回复至退出 " + seconds(timing.replyToExitMs)
    : "结束信号至退出 " + seconds(timing.waitMs);
}

// A display threshold only. Never changes the stored receipt, resends or stops an execution.
const followUpAfterMs = 120_000;

export interface ReceiptResult {
  approvalId?:string;
  status?: Delivery["status"];
  check?: "recorded" | "offline" | "busy" | "acknowledged" | "unavailable" | "checked";
  executionState?: "done" | "error" | "stopped";
}

export function receiptMessage(r: ReceiptResult) {
  if (r.check === "recorded" && r.executionState) return "已核实执行回执 · " + labels[r.executionState];
  if (r.check === "offline") return "目标设备离线，未重发任务";
  if (r.check === "busy") return "正在核实同一条回执，请稍候";
  if (r.check === "acknowledged") return "仅查到签收记录，暂无结束回执，未重发";
  if (r.check === "unavailable" || r.status === "unknown") return "未能核实执行结果，未重发任务";
  if (r.check === "checked" && r.status) return "设备回执 · " + labels[r.status];
  return "请查看任务中心的最新状态，未重发任务";
}

export function taskRows(nodes: MachineNode[], deliveries: Delivery[], hives: HiveSession[], now = Date.now()) {
  const result: TaskRow[] = [];
  const byNode = new Map(nodes.map((n) => [n.nodeId, n]));
  const pending = nodes.flatMap((n) =>
    n.pendingApprovals.filter((a) => a.nodeId === n.nodeId && a.status === "pending"),
  );
  const sessions = nodes.flatMap((n) => n.sessions.filter((s) => s.nodeId === n.nodeId));
  const used = new Set<Session>(),
    handled = new Set<PendingApproval>(),
    linked = new Set<Delivery>();
  function add(
    k: string,
    nodeId: string,
    agent: string,
    d?: Delivery,
    w?: HiveWorkerTask,
    h?: HiveSession,
    approval?: PendingApproval,
    extra?: Session,
  ) {
    const node = byNode.get(nodeId);
    const req = w?.attemptId || d?.requestId;
    const aid = w?.approvalId || d?.approvalId;
    const a =
      approval ??
      (aid
        ? pending.find((a) => a.nodeId === nodeId && a.adapterType === agent && a.approvalId === aid)
        : undefined);
    if (a) handled.add(a);
    // A transcript/session ID can span many turns. Only unambiguous request evidence can upgrade a receipt.
    const matches =
      req && (!d || d.status === "accepted")
        ? node?.sessions.filter(
            (s) => s.nodeId === nodeId && s.adapterType === agent && s.metadata?.requestId === req,
          )
        : undefined;
    const s =
      extra ??
      (matches?.length === 1 &&
      (!d?.sessionId ||
        matches[0].sessionId === d.sessionId ||
        (agent === "antigravity" &&
          matches[0].metadata?.source === "agy-cli" &&
          matches[0].metadata.deliverySessionId === d.sessionId))
        ? matches[0]
        : undefined);
    if (s) used.add(s);
    if (a?.sessionId)
      for (const x of node?.sessions || [])
        if (x.adapterType === agent && x.sessionId === a.sessionId && x.state === "waiting_approval")
          used.add(x);
    const m = s?.metadata,
      managed = m?.managedByKivo === true || m?.source === "agy-cli";
    let phase: Phase = w ? workerPhase[w.status] : (d?.status ?? "unknown");
    if (a) phase = "approval";
    else if (s && (!w || w.status === "running")) {
      if (
        s.state === "running" ||
        s.state === "thinking" ||
        (m?.source === "agy-cli" && m.turnStartedAt && !m.endedAt && s.state !== "idle")
      )
        phase = managed ? (m?.stopRequested ? "stopping" : "running") : "observed";
      else if (s.state === "paused" && m?.stopRequested && m.endedAt) phase = "stopped";
      else if (s.state === "waiting_approval") phase = "approval";
      else if (s.state === "offline") phase = "unknown";
      else phase = s.state;
    }
    if (
      (!node?.online && ["running", "observed", "approval", "stopping"].includes(phase)) ||
      (w?.status === "running" && !s)
    )
      phase = "unknown";
    const proof = !w && d?.status === "accepted" ? d.execution : undefined;
    if (proof && (!s || !node?.online || !["running", "thinking", "waiting_approval"].includes(s.state)))
      phase = proof.state;
    const file = proof?.artifact ?? (!d && managed ? m?.artifact as NonNullable<Delivery["execution"]>["artifact"] : undefined);
    if (!w && phase==="done" && (file || d?.artifact))
      phase=file?.status==="verified" ? "verified" : "invalidFile";
    if (phase==="closed" && d?.preflightFailed) phase="preflight";
    if (!w && d && !proof && !s && phase === "accepted" && now - Date.parse(d.updatedAt) >= followUpAfterMs)
      phase = "unverified";
    if (!w && phase === "queued" && node?.online && agent === "codex") {
      const status = node.adapters?.find(a => a.type === agent)?.codexCliStatus;
      if (status === "pending") phase = "detecting";
      if (status === "failed") phase = "retrying";
    }
    // This is still a running process. Preserve the same stop, approval and offline guards.
    const stopId =
      phase === "running" &&
      !h &&
      node?.online &&
      m?.managedByKivo === true &&
      m.canStop === true &&
      typeof m.runId === "string"
        ? m.runId
        : undefined;
    if (phase === "running" && turnTiming(s, now)?.live) phase = "finishing";
    result.push({
      key: k,
      nodeId,
      agent,
      session: s,
      delivery: d,
      approval: a,
      worker: w,
      hive: h,
      phase,
      stopId,
      title:
        w?.title ||
        a?.title ||
        (d?.artifact && "交付 " + d.artifact.output.split(/[\\/]/).at(-1)) ||
        (s && m?.managedByKivo===true && s.title === agent + " 任务" && s.workspacePath &&
          s.workspacePath.split(/[\\/]/).filter(Boolean).at(-1) + " · " + agent) ||
        s?.title ||
        d?.workspacePath?.split(/[\\/]/).filter(Boolean).at(-1) ||
        "派发请求",
      path: w?.workspacePath || d?.workspacePath || s?.workspacePath || a?.targetPath,
      updated:
        (proof?.state === phase || phase==="verified" || phase==="invalidFile" ? proof?.endedAt : undefined) ||
        s?.updatedAt ||
        a?.createdAt ||
        w?.finishedAt ||
        w?.startedAt ||
        d?.updatedAt ||
        h?.updatedAt ||
        "",
    });
  }
  for (const h of hives)
    for (const w of h.workers) {
      const d = w.attemptId
        ? deliveries.find(
            (d) =>
              d.targetNodeId === w.nodeId && d.adapterType === w.adapterType && d.requestId === w.attemptId,
          )
        : undefined;
      if (d) linked.add(d);
      add(key("worker", h.hiveId, w.workerId), w.nodeId || "", w.adapterType, d, w, h);
    }
  for (const d of deliveries)
    if (!linked.has(d)) add(key("delivery", d.taskId), d.targetNodeId, d.adapterType, d);
  for (const a of pending)
    if (!handled.has(a))
      add(
        key("approval", a.nodeId, a.approvalId),
        a.nodeId,
        a.adapterType,
        undefined,
        undefined,
        undefined,
        a,
      );
  for (const s of sessions)
    if (
      !used.has(s) &&
      (s.metadata?.managedByKivo ||
        s.metadata?.source === "agy-cli" ||
        ["running", "thinking", "waiting_approval"].includes(s.state))
    )
      add(
        key("session", s.nodeId, s.adapterType, s.sessionId, s.metadata?.runId),
        s.nodeId,
        s.adapterType,
        undefined,
        undefined,
        undefined,
        undefined,
        s,
      );
  return result.sort((a, b) => b.updated.localeCompare(a.updated));
}

// A delayed first message is not a timeout. Never infer a provider retry or
// trigger a new dispatch from this timer. Older clients lack progressVersion.
export function runProgress(session?:Session, now=Date.now()) {
  const m=session?.metadata;
  if (!session?.pid || session.adapterType!=="codex" || m?.managedByKivo!==true ||
      m.progressVersion!==1 || !["running","thinking"].includes(session.state) ||
      m.turnEndedAt || m.endedAt || m.processExitedAt || m.stopRequested || m.firstMessageAt) return;
  const start=Date.parse(session.startedAt??"");
  if (!Number.isFinite(start) || now<start) return;
  const observed=(stamp:unknown)=>typeof stamp==="string" && Date.parse(stamp)>=start && Date.parse(stamp)<=now;
  const tool=observed(m.firstToolAt), turn=observed(m.responseStartedAt);
  const label=tool?"已收到工具事件":turn?"等待首条消息":observed(m.threadReadyAt)?"已建立会话，等待本轮开始":"进程已启动，等待会话";
  const seconds=Math.floor((now-start)/1000);
  const elapsed=seconds<60?seconds+" 秒":Math.floor(seconds/60)+" 分 "+String(seconds%60).padStart(2,"0")+" 秒";
  return {label,elapsed,slow:!tool && seconds>=60,tool};
}

// A successful exit does not prove the failed operation was retried.
export function toolNote(session?: Session, receipt?: Delivery["execution"]) {
  const m = session?.metadata;
  if (!receipt && m?.managedByKivo !== true) return "";
  const failed = receipt ? receipt.failedTools : m?.failedTools;
  const total = receipt ? receipt.toolCalls : m?.toolCalls;
  if (typeof failed !== "number" || typeof total !== "number" || !Number.isSafeInteger(failed) ||
      failed <= 0 || !Number.isSafeInteger(total) || total < failed) return "";
  const state = receipt?.state ?? session?.state;
  const text = failed + " 次工具调用未成功";
  if (state === "running" || state === "thinking") {
    if (m?.stopRequested) return "";
    return text + (m?.turnEndedAt ? "，正在等待最终结果" : "，任务仍在执行");
  }
  if (state !== "done") return "";
  const file = receipt ? receipt.artifact : m?.artifact as {status?:string} | undefined;
  return text + (file?.status === "verified" ? "，交付文件已核验通过" : "，请在时间线核对执行细节");
}

// Only compare events from this same execution node. Missing milestones stay absent.
export function stageDurations(run:Record<string,unknown>){
  const result:{label:string;ms:number}[]=[];
  const time=(key:string)=>typeof run[key]==="string"?Date.parse(run[key] as string):NaN;
  function add(label:string,left:string,right:string){
    const ms=time(right)-time(left);
    if(ms>=0)result.push({label,ms});
  }
  add("批准至启动","approvedAt","startedAt");
  add("启动至首段输出","startedAt","firstOutputAt");
  add("会话初始化","startedAt","threadReadyAt");
  add("准备本轮","threadReadyAt","responseStartedAt");
  add("等待首条消息",Number.isFinite(time("responseStartedAt"))?"responseStartedAt":"startedAt","firstMessageAt");
  add("启动至首次工具","startedAt","firstToolAt");
  add("启动至后续工具成功","startedAt","recoveredAt");
  if(Array.isArray(run.toolSpans)){
    const gaps=run.toolSpans.filter(s=>s?.kind==="command"&&Number.isSafeInteger(s.gapMs)&&s.gapMs>=0);
    if(gaps.length)result.push({label:"命令间等待",ms:gaps.reduce((n,s)=>n+s.gapMs,0)});
  }
  add("文件核验","endedAt","verifiedAt");
  add("CLI 收尾","turnEndedAt","processExitedAt");
  add("关闭输出流","processExitedAt","endedAt");
  return result;
}
