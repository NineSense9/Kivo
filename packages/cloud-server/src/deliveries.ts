import { artifactKey, terminalSessions, cleanExecution, type ExecutionProof } from "@kivo/protocol";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DispatchTaskRequest, DispatchTaskResult, MachineNode } from "@kivo/protocol";

type State = "queued" | "sending" | "approval" | "unknown" | "accepted" | "cancelled" | "closed";
export interface Delivery {
  taskId: string;
  requestId: string;
  targetNodeId: string;
  device: string;
  adapterType: string;
  workspacePath?: string;
  artifact?: DispatchTaskRequest["artifact"];
  autoCollect?: true;
  autoSave?: "saved" | "failed";
  signature: string;
  lean?:true;
  codexSandbox?: DispatchTaskRequest["codexSandbox"];
  execution?: ExecutionProof;
  createdAt: string;
  updatedAt: string;
  status: State;
  request?: DispatchTaskRequest;
  approvalId?: string;
  preflightFailed?: boolean;
  sessionId?: string;
}
const done = (t: Delivery) => ["accepted", "closed", "cancelled"].includes(t.status);
const hash = (v: unknown) => crypto.createHash("sha256").update(JSON.stringify(v)).digest("hex");
export const signature = (r: DispatchTaskRequest) =>
  hash([
    r.nodeId,
    r.nodeTag,
    r.adapterType,
    r.prompt,
    r.title,
    r.workspacePath,
    r.sessionId,
    r.source,
    r.model,
    ...(r.lean ? ["lean-v1"] : []),
    ...(r.codexSandbox === undefined ? [] : [r.codexSandbox]),
    ...(r.artifact ? [artifactKey(r.artifact)] : []),
    ...(r.autoCollect ? ["auto"] : []),
  ]);
export const deviceKey = (n: MachineNode, pairing?: string) =>
  hash([n.nodeId, n.hostname, n.osPlatform, pairing || ""]);
export const supports = (n: MachineNode, r: DispatchTaskRequest) =>
  n.adapters.some(
    (a) =>
      a.type === r.adapterType &&
      a.installed &&
      (!r.lean || a.capabilities.leanCodex===true) &&
      (r.codexSandbox === undefined || a.capabilities.codexSandbox === true) &&
      (!r.artifact?.collect || a.capabilities.artifactCollect === true) &&
      (r.artifact === undefined || a.capabilities.artifactCheck === true) &&
      a.capabilities.l2Dispatch &&
      (r.workspacePath === undefined || a.capabilities.workspaceDispatch !== false),
  );

function boundProof(t: Delivery, value:unknown) {
  const proof=cleanExecution(value);
  if (proof?.artifact && (!t.artifact || proof.artifact.ruleHash !== artifactKey(t.artifact))) delete proof.artifact;
  return proof;
}

export function reply(t: Delivery): DispatchTaskResult {
  const message = {
    queued: "已排队，等待原设备上线",
    sending: "正在发送，请勿重复提交",
    approval: "等待设备审批",
    unknown: "回执待核实，未自动重发",
    accepted: "设备已签收",
    cancelled: "已撤销排队",
    closed: "任务已关闭，未再次派发",
  }[t.status];
  return {
    taskId: t.taskId,
    requestId: t.requestId,
    nodeId: t.targetNodeId,
    adapterType: t.adapterType,
    dispatched: t.status === "accepted",
    queued: t.status === "queued",
    requiresApproval: t.status === "approval",
    uncertain: t.status === "unknown" || t.status === "sending",
    approvalId: t.approvalId,
    sessionId: t.sessionId,
    execution: t.execution,
    message,
  };
}

// Single-writer per control profile. Only queued tasks need their original prompt.
// Commit the sending marker *before* writing the socket. Ambiguity never implies permission to retry.
export class Deliveries {
  private file?: string;
  private items: Delivery[] = [];
  fault = false;
  constructor(config?: string) {
    if (!config) return;
    this.file = config + ".deliveries-v1.json";
    try {
      const { data, checksum } = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (!Array.isArray(data) || hash(data) !== checksum) throw Error("bad queue");
      const keys = new Set<string>();
      for (const item of data) {
        if (
          !item.requestId ||
          keys.has(item.requestId) ||
          !["queued", "sending", "approval", "unknown", "accepted", "closed", "cancelled"].includes(
            item.status,
          ) ||
          (item.status === "queued" &&
            (!item.request ||
              item.requestId !== item.request.requestId ||
              item.targetNodeId !== item.request.nodeId ||
              item.signature !== signature(item.request)))
        )
          throw Error("bad entry");
        if (item.execution) item.execution = boundProof(item,item.execution);
        keys.add(item.requestId);
        if (item.status === "sending") item.status = "unknown";
      }
      this.items = data;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") this.fault = true;
    }
  }
  get mode() {
    return this.fault ? "error" : this.file ? "disk" : "memory";
  }
  get queue() {
    return this.items.filter((t) => t.status === "queued");
  }
  forNode(id: string) {
    return this.items.filter((t) => t.targetNodeId === id && !done(t));
  }
  find(id: string) {
    return this.items.find((t) => t.requestId === id);
  }
  list() {
    return this.items.map(({ signature, device, request, ...item }) => item).reverse();
  }
  markSaved(taskId:string,autoSave:"saved"|"failed") {
    this.commit(this.items.map(t=>t.taskId===taskId && t.autoCollect ? {...t,autoSave} : t));
  }
  private commit(next: Delivery[]) {
    if (this.fault) throw Error("派发记录不可用");
    const data = next.filter((x) => !done(x)),
      history = next.filter(done).slice(-256);
    if (data.length > 512) throw Error("待处理任务已满");
    const rows = [...history, ...data];
    if (this.file) {
      const tmp = this.file + "." + crypto.randomUUID() + ".tmp";
      const body = JSON.stringify({ data: rows, checksum: hash(rows) });
      if (Buffer.byteLength(body) > 16 * 1024 * 1024) throw Error("派发记录过大");
      try {
        fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
        const fd = fs.openSync(tmp, "wx", 0o600);
        try {
          fs.writeFileSync(fd, body);
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
        fs.renameSync(tmp, this.file);
      } catch {
        this.fault = true;
        try {
          fs.rmSync(tmp, { force: true });
        } catch {}
        throw Error("派发记录无法保存");
      }
    }
    this.items = rows;
  }
  add(r: DispatchTaskRequest, device: string, online: boolean) {
    const now = new Date().toISOString();
    const item: Delivery = {
      taskId: "task-" + crypto.randomUUID(),
      requestId: r.requestId!,
      targetNodeId: r.nodeId!,
      adapterType: r.adapterType,
      workspacePath: r.workspacePath,
      artifact: r.artifact && {...r.artifact},
      autoCollect:r.autoCollect,
      device,
      signature: signature(r),
      lean:r.lean, codexSandbox: r.codexSandbox,
      createdAt: now,
      updatedAt: now,
      status: online ? "sending" : "queued",
      request: online ? undefined : { ...r, artifact:r.artifact && {...r.artifact} },
    };
    this.commit([...this.items, item]);
    return item;
  }
  change(t: Delivery, status: State, proof?: DispatchTaskResult) {
    if (!this.items.includes(t) || done(t)) return;
    const next: Delivery = {
      ...t,
      status,
      request: undefined,
      updatedAt: new Date().toISOString(),
      approvalId: proof?.approvalId ?? t.approvalId,
      preflightFailed: status==="closed" && proof?.preflightFailed===true ? true : undefined,
      sessionId: proof?.sessionId,
      execution: status === "accepted" ? boundProof(t,proof?.execution) : undefined,
    };
    this.commit([...this.items.filter((row) => row !== t), next]);
    return next;
  }
  cancel(id: string) {
    const item = this.queue.find((t) => t.taskId === id);
    return !!item && !!this.change(item, "cancelled");
  }
  cancelNode(id: string) {
    const tasks = this.queue.filter((t) => t.targetNodeId === id);
    if (tasks.length)
      this.commit(
        this.items.map((t) =>
          tasks.includes(t)
            ? {
                ...t,
                status: "cancelled",
                updatedAt: new Date().toISOString(),
                request: undefined,
              }
            : t,
        ),
      );
  }
  observe(n: MachineNode, device: string) {
    const byId = terminalSessions(n.nodeId, n.sessions);
    if (!byId.size) return;
    let changed = false;
    const next = this.items.map((t) => {
      if (t.status !== "accepted" || t.execution || t.device !== device || t.targetNodeId !== n.nodeId)
        return t;
      const proof = byId.get(t.requestId);
      if (!proof || proof.adapterType !== t.adapterType || proof.sessionId !== t.sessionId) return t;
      changed = true;
      return { ...t, execution: boundProof(t, proof.execution) };
    });
    if (changed) this.commit(next);
  }
  pendingEvidence(id: string) {
    return this.items
      .filter((t) => t.targetNodeId === id && t.status === "accepted" && !t.execution)
      .slice(-16);
  }
  gaps(id:string, now:number) {
    return this.items.filter(t=> t.targetNodeId===id && !t.execution &&
      (t.status==="unknown" || t.status==="approval" || t.status==="accepted") &&
      now-Date.parse(t.updatedAt)>=30_000);
  }
  resolve(t: Delivery, r: DispatchTaskResult) {
    if (t.status === "accepted") {
      const execution = boundProof(t,r.execution);
      if (
        !this.items.includes(t) ||
        t.execution ||
        !execution ||
        r.nodeId !== t.targetNodeId ||
        r.adapterType !== t.adapterType ||
        r.uncertain ||
        r.requiresApproval ||
        r.dispatched !== true ||
        r.sessionId !== t.sessionId
      )
        return;
      const next = { ...t, execution };
      this.commit(this.items.map((row) => (row === t ? next : row)));
      return next;
    }
    if (r.nodeId !== t.targetNodeId || r.adapterType !== t.adapterType || r.uncertain)
      return this.change(t, "unknown");
    if (r.dispatched === true && !r.requiresApproval && typeof r.sessionId === "string" && r.sessionId.trim())
      return this.change(t, "accepted", r);
    if (
      r.dispatched === false &&
      r.requiresApproval === true &&
      typeof r.approvalId === "string" &&
      r.approvalId.trim()
    )
      return this.change(t, "approval", r);
    return this.change(
      t,
      r.dispatched || r.requiresApproval || r.dispatched !== false ? "unknown" : "closed",
      r.preflightFailed===true ? {...r, sessionId:undefined, approvalId:undefined} : undefined,
    );
  }
}
