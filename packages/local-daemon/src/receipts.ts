import { artifactKey, cleanExecution, terminalSessions, type ExecutionProof, type AgentSessionSnapshot } from "@kivo/protocol";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DispatchTaskRequest, DispatchTaskResult, PolicyDecision } from "@kivo/protocol";

type Stage = "intent" | "pending" | "launching" | "accepted" | "closed";
interface Receipt {
  schema: 1;
  key: string;
  fingerprint: string;
  workspaceHash?: string;
  adapterType: string;
  stage: Stage;
  execution?:ExecutionProof;
  ownerPid: number;
  preflightFailed?: boolean;
  approvalId?: string;
  sessionId?: string;
}

const hash = (value: string) => crypto.createHash("sha256").update(value).digest("hex");
export function fingerprint(req: DispatchTaskRequest, decision: PolicyDecision): string {
  return hash(JSON.stringify([req.nodeId, req.nodeTag, req.adapterType, req.sessionId, req.prompt,
    req.title, req.workspacePath, req.model, req.source, decision, ...(req.codexSandbox===undefined?[]:[req.codexSandbox]),
    ...(req.lean ? ["lean-v1"] : []),
    ...(req.artifact ? [artifactKey(req.artifact)] : []), ...(req.autoCollect ? ["auto"] : [])]));
}

export function unknownDispatch(nodeId: string, adapterType: string): DispatchTaskResult {
  return {nodeId, adapterType, dispatched:false, uncertain:true, message:"执行回执待核实，已阻止自动重发"};
}

// One file per attempt. Admission is exclusive even if multiple processes race.
// Never store prompts, paths, adapter messages, credentials or the raw request id.
export class DispatchJournal {
  constructor(private readonly dir: string, private readonly nodeId: string) {}

  private file(id: string) {
    const key = hash(JSON.stringify([this.nodeId, id]));
    return {key, file:path.join(this.dir, key + ".json")};
  }

  private read(id: string): Receipt {
    const {key, file} = this.file(id);
    const r: Receipt = JSON.parse(fs.readFileSync(file, "utf8"));
    if (r.schema !== 1 || r.key !== key || !/^[0-9a-f]{64}$/.test(r.fingerprint)
      || typeof r.adapterType !== "string" || !Number.isSafeInteger(r.ownerPid) || r.ownerPid <= 0
      || (r.stage === "pending" && !r.approvalId) || (r.stage === "accepted" && !r.sessionId)
      || (r.approvalId !== undefined && typeof r.approvalId !== "string")
      || (r.sessionId !== undefined && typeof r.sessionId !== "string")
      || !["intent","pending","launching","accepted","closed"].includes(r.stage)) throw Error("Invalid receipt");
    return r;
  }

  private write(fd: number, r: Receipt): void {
    try {
      fs.writeFileSync(fd, JSON.stringify(r), "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }

  // v0.5.8 receipts have no workspaceHash. Renewal still needs explicit path approval and matching proof.
  matchesWorkspace(id:string, dir:string) {
    const r=this.read(id);
    return r.stage==="accepted" && !!r.approvalId && (r.workspaceHash===undefined || r.workspaceHash===hash(dir));
  }

  claim(id: string, adapterType: string, fp: string, workspace?:string): boolean {
    const {file, key} = this.file(id);
    fs.mkdirSync(this.dir, {recursive:true,mode:0o700});
    let fd: number;
    try { fd = fs.openSync(file, "wx", 0o600); }
    catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw err;
    }
    this.write(fd,{schema:1,key,adapterType,fingerprint:fp,workspaceHash:workspace ? hash(workspace) : undefined,stage:"intent",ownerPid:process.pid});
    return true;
  }

  advance(id: string, stage: Exclude<Stage,"intent">, approvalId?: string, sessionId?: string, preflightFailed?:boolean): void {
    const {file} = this.file(id);
    const current = this.read(id);
    const allowed = current.stage === "intent" ? ["pending","launching","closed"]
      : current.stage === "pending" ? ["launching","closed"]
      : current.stage === "launching" ? ["accepted","closed"] : [];
    if (!allowed.includes(stage) || current.ownerPid !== process.pid ||
        (current.approvalId && current.approvalId !== approvalId)) throw Error("Unexpected receipt state");
    this.replace(file,{...current,stage,approvalId,sessionId,preflightFailed});
  }

  private readonly recorded = new Set<string>();
  observe(sessions:AgentSessionSnapshot[]) {
    for(const [id,proof] of terminalSessions(this.nodeId,sessions)){
      if(this.recorded.has(id))continue;
      try{
        const r=this.read(id);
        if(r.stage!=="accepted" || r.sessionId!==proof.sessionId || r.adapterType!==proof.adapterType ||
          r.ownerPid!==process.pid || r.execution)continue;
        this.replace(this.file(id).file,{...r,execution:proof.execution});
        if(this.recorded.size>=1024)this.recorded.delete(this.recorded.values().next().value!);
        this.recorded.add(id);
      }catch{ /* Keep the original admission lock. Retry on the next snapshot. */ }
    }
  }

  private replace(file:string,receipt:Receipt){
    const tmp = file + "." + crypto.randomUUID() + ".tmp";
    try {
      this.write(fs.openSync(tmp,"wx",0o600),receipt);
      fs.renameSync(tmp,file);
    } finally { fs.rmSync(tmp,{force:true}); }
  }

  lookup(id: string, adapterType: string, pending: (a: string)=>boolean, fp?: string): DispatchTaskResult | null {
    let r: Receipt;
    try { r = this.read(id); }
    catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      return unknownDispatch(this.nodeId,adapterType);
    }
    const base = {nodeId:this.nodeId,adapterType,dispatched:false};
    if (r.adapterType !== adapterType || (fp && r.fingerprint !== fp)) {
      return fp ? {...base,message:"Request ID already used for different work"} : null;
    }
    if (r.stage === "accepted") return {...base,dispatched:true,sessionId:r.sessionId,execution:cleanExecution(r.execution),message:"已签收，复用原会话"};
    if (r.stage === "pending" && r.approvalId) {
      if (pending(r.approvalId)) return {...base,requiresApproval:true,approvalId:r.approvalId,message:"等待原审批"};
      // A different, still active daemon might own the approval. Do not claim it was cancelled.
      {
        try { process.kill(r.ownerPid,0); return unknownDispatch(this.nodeId,adapterType); }
        catch (err) { if ((err as NodeJS.ErrnoException).code !== "ESRCH") return unknownDispatch(this.nodeId,adapterType); }
      }
      return {...base,message:"原审批随节点重启失效，未自动执行"};
    }
    if (r.stage === "closed") return {...base,preflightFailed:r.preflightFailed,message:"该请求已关闭，未重新派发"};
    return unknownDispatch(this.nodeId,adapterType);
  }
}
