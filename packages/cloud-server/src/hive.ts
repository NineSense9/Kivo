import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  AgentAdapterType,
  AgentSessionSnapshot,
  DispatchTaskRequest,
  DispatchTaskResult,
  HiveBlackboardEntry,
  HiveQueenConfig,
  HiveSession,
  HiveWorkerTask,
  MachineNode,
  SessionDetail,
  VoiceConfig,
} from "@kivo/protocol";
import { streamLlmTokens } from "@kivo/voice";

export interface HiveManagerDeps {
  persistPath?: string;
  getNodes: () => MachineNode[];
  getVoiceConfig: () => VoiceConfig;
  dispatchTask: (req: DispatchTaskRequest) => Promise<DispatchTaskResult>;
  lookupDispatch?: (nodeId:string, adapterType:string, attemptId:string) => Promise<DispatchTaskResult | null>;
  withdrawApproval?: (nodeId: string, approvalId: string) => Promise<boolean>;
  abortSession: (nodeId: string, adapterType: AgentAdapterType, sessionId: string) => Promise<boolean>;
  fetchSessionDetail: (
    nodeId: string,
    adapterType: AgentAdapterType,
    sessionId: string
  ) => Promise<SessionDetail | null>;
  notifyMajorEvent: (subject: string, body: string) => Promise<unknown>;
  onChange: () => void;
}

export interface CreateHiveInput {
  title?: string;
  goal: string;
  queen: HiveQueenConfig;
  maxConcurrency?: number;
  workers?: Array<Partial<HiveWorkerTask>>;
  autoPlan?: boolean;
  approvalEach?: boolean;
}

interface RawPlanWorker {
  workerId?: string;
  id?: string;
  role?: string;
  title?: string;
  prompt?: string;
  nodeId?: string;
  adapterType?: string;
  agent?: string;
  model?: string;
  workspacePath?: string;
  dependsOn?: string[];
}

interface RawHivePlan {
  title?: string;
  summary?: string;
  notes?: string[];
  workers?: RawPlanWorker[];
}

export function extractHivePlanFromText(text: string): RawHivePlan | null {
  if (!text || !text.trim()) return null;
  const candidates: string[] = [];

  // 1. Prefer explicitly tagged ```kivo-hive-plan blocks (take the last one in case of examples earlier)
  const tagged = [...text.matchAll(/```kivo-hive-plan\s*([\s\S]*?)```/gi)];
  for (let i = tagged.length - 1; i >= 0; i -= 1) {
    if (tagged[i][1]?.trim()) candidates.push(tagged[i][1].trim());
  }

  // 2. Any fenced ```json block containing "workers"
  const jsonBlocks = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  for (let i = jsonBlocks.length - 1; i >= 0; i -= 1) {
    const body = jsonBlocks[i][1]?.trim();
    if (body && body.includes('"workers"')) candidates.push(body);
  }

  // 3. Raw JSON object containing "workers"
  const trimmed = text.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    candidates.push(trimmed);
  } else {
    const first = trimmed.indexOf("{");
    const last = trimmed.lastIndexOf("}");
    if (first >= 0 && last > first) {
      const slice = trimmed.slice(first, last + 1);
      if (slice.includes('"workers"')) candidates.push(slice);
    }
  }

  for (const raw of candidates) {
    try {
      const parsed = JSON.parse(raw) as RawHivePlan;
      if (parsed && Array.isArray(parsed.workers) && parsed.workers.length > 0) {
        return parsed;
      }
    } catch {
      /* try next candidate */
    }
  }
  return null;
}

export class HivePlanError extends Error {}

function validateGraph(workers: HiveWorkerTask[]): void {
  if (workers.length > 16) throw new HivePlanError("每份计划最多支持 16 个子任务");
  const byId = new Map(workers.map(w => [w.workerId, w]));
  if (byId.size !== workers.length) throw new HivePlanError("子任务编号重复");
  const visiting = new Set<string>();
  const visited = new Set<string>();
  function visit(id: string): void {
    if (visited.has(id)) return;
    if (visiting.has(id)) throw new HivePlanError("检测到循环依赖：" + id);
    const worker = byId.get(id);
    if (!worker) throw new HivePlanError("依赖的子任务不存在：" + id);
    visiting.add(id);
    for (const dep of worker.dependsOn ?? []) visit(dep);
    visiting.delete(id);
    visited.add(id);
  }
  for (const w of workers) visit(w.workerId);
}

function concurrency(value: unknown): number {
  const n = Number(value ?? 4);
  return Number.isFinite(n) ? Math.min(12, Math.max(1, Math.trunc(n))) : 4;
}

function assertEditable(hive: HiveSession): void {
  if (hive.queenApprovalId || hive.status === "running" || hive.status === "reviewing" ||
      hive.workers.some(w => w.status === "stop_unconfirmed" || w.status === "reconciling")) {
    throw new HivePlanError("请先停止执行并核实中止结果，再修改计划");
  }
}

function prepare(w: HiveWorkerTask): void {
  w.status = "queued";
  w.attemptId = crypto.randomUUID();
  w.currentStep = w.summary = w.sessionId = w.approvalId = w.startedAt = w.finishedAt = undefined;
  w.tokPerSec = w.outputTokens = undefined;
}

export class HiveManager {
  private readonly hives = new Map<string, HiveSession>();
  private readonly deps: HiveManagerDeps;
  private readonly persistPath?: string;
  private readonly planningStartedAt = new Map<string, number>();
  private tickTimer?: NodeJS.Timeout;
  private ticking = false;
  private writes: Promise<void> = Promise.resolve();
  private snapshotFailed = false;

  constructor(deps: HiveManagerDeps) {
    this.deps = deps;
    this.persistPath = deps.persistPath;
    this.loadPersisted();
  }

  private loadPersisted(): void {
    if (!this.persistPath || !fs.existsSync(this.persistPath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.persistPath, "utf8")) as { hives?: HiveSession[] };
      for (const h of raw.hives ?? []) {
        if (!h?.hiveId || !Array.isArray(h.workers)) continue;
        if (h.status === "running" && h.workers.some(w => w.status === "queued" && !w.attemptId)) {
          h.status = "error";
          h.queenStatusNote = "旧版排队记录缺少派发编号，已暂停自动派发，请核实原设备";
          for (const w of h.workers) {
            if (w.status === "queued" && !w.attemptId) {
              w.status = "aborted";
              w.summary = "旧版排队任务未自动恢复";
            }
          }
        }
        if (h.status === "running") {
          for (const w of h.workers) {
            if (w.status === "running" && !w.sessionId && w.attemptId) this.awaitReceipt(w);
          }
        }
        this.hives.set(h.hiveId, h);
      }
    } catch {
      /* ignore malformed hives.json */
    }
  }

  private emitChanged(): void {
    const file = this.persistPath;
    if (file) {
      // Snapshot now, serialize writers, then publish one complete file on the same volume.
      const sorted = this.listHives();
      const keep = sorted.filter((h, i) => i < 30 || ["running", "planning", "reviewing"].includes(h.status)
        || h.workers.some(w => w.status === "stop_unconfirmed"));
      const content = JSON.stringify({ hives: keep }, null, 2);
      this.writes = this.writes.then(async () => {
        await fsp.mkdir(path.dirname(file), { recursive: true });
        const tmp = file + "." + crypto.randomUUID() + ".tmp";
        try {
          await fsp.writeFile(tmp, content, { encoding: "utf8", mode: 0o600 });
          await fsp.rename(tmp, file);
          this.snapshotFailed = false;
        } finally {
          await fsp.rm(tmp, { force: true });
        }
      }).catch(err => {
        this.snapshotFailed = true;
        console.error("Hive snapshot could not be saved", err instanceof Error ? err.message : err);
      });
    }
    this.deps.onChange();
  }

  start(): void {
    if (this.tickTimer) return;
    this.tickTimer = setInterval(() => {
      void this.tick();
    }, 3000);
  }

  async stop(): Promise<void> {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = undefined;
    }
    await this.writes;
  }

  get updateBusy() {
    return this.ticking || this.snapshotFailed || this.listHives().some(h =>
      ["planning","running","reviewing"].includes(h.status) || !!h.queenApprovalId ||
      h.workers.some(w => ["queued","running","waiting_approval","reconciling","stop_unconfirmed"].includes(w.status)));
  }

  listHives(): HiveSession[] {
    return [...this.hives.values()].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  }

  getHive(hiveId: string): HiveSession | undefined {
    return this.hives.get(hiveId);
  }

  private appendBlackboard(
    hive: HiveSession,
    author: string,
    kind: HiveBlackboardEntry["kind"],
    content: string
  ): void {
    const clean = content.trim();
    if (!clean) return;
    hive.blackboard.push({
      id: `bb-${crypto.randomUUID().slice(0, 8)}`,
      author,
      kind,
      content: clean.slice(0, 2000),
      createdAt: new Date().toISOString(),
    });
    if (hive.blackboard.length > 80) {
      hive.blackboard.splice(0, hive.blackboard.length - 80);
    }
    hive.updatedAt = new Date().toISOString();
  }

  private buildFleetSummary(): string {
    const nodes = this.deps.getNodes();
    if (nodes.length === 0) return "（当前暂无在线设备）";
    const lines: string[] = [];
    for (const n of nodes) {
      const dispatchable = n.adapters.filter((a) => a.installed && a.capabilities.l2Dispatch);
      if (dispatchable.length === 0) continue;
      const parts = dispatchable.map((a) => {
        const models = (a.availableModels ?? []).slice(0, 4).map((m) => m.id).join(", ");
        return `${a.type}${models ? `[models: ${models}]` : ""}`;
      });
      lines.push(`- nodeId="${n.nodeId}" (${n.displayName}, ${n.online ? "在线" : "离线"}): ${parts.join(" | ")}`);
    }
    return lines.length > 0 ? lines.join("\n") : "（当前暂无支持派活的 Agent）";
  }

  private pickDefaultSlot(preferredAdapter?: string, preferredNodeId?: string): {
    nodeId?: string;
    adapterType: AgentAdapterType;
    model?: string;
  } {
    const nodes = this.deps.getNodes();
    const online = nodes.filter((n) => n.online);
    const pool = online.length > 0 ? online : nodes;

    const findMatch = (nId?: string, aType?: string) => {
      for (const n of pool) {
        if (nId && n.nodeId !== nId) continue;
        const a = n.adapters.find((x) => x.installed && x.capabilities.l2Dispatch && (!aType || x.type === aType));
        if (a) return { nodeId: n.nodeId, adapterType: a.type, model: a.availableModels?.[0]?.id };
      }
      return null;
    };

    return (
      (preferredNodeId && preferredAdapter ? findMatch(preferredNodeId, preferredAdapter) : null) ??
      (preferredAdapter ? findMatch(undefined, preferredAdapter) : null) ??
      (preferredNodeId ? findMatch(preferredNodeId, undefined) : null) ??
      findMatch(undefined, "antigravity") ??
      findMatch(undefined, "codex") ??
      findMatch(undefined, "claude-code") ??
      findMatch(undefined, "dsh") ??
      findMatch(undefined, undefined) ?? {
        nodeId: preferredNodeId ?? pool[0]?.nodeId,
        adapterType: (preferredAdapter as AgentAdapterType) || "antigravity",
      }
    );
  }

  private normalizeWorkers(hive: HiveSession, rawWorkers: RawPlanWorker[]): HiveWorkerTask[] {
    const nodes = this.deps.getNodes();
    const dispatchSlots: Array<{ nodeId: string; adapterType: AgentAdapterType }> = [];
    for (const n of nodes.filter((x) => x.online)) {
      for (const a of n.adapters) {
        if (a.installed && a.capabilities.l2Dispatch) {
          dispatchSlots.push({ nodeId: n.nodeId, adapterType: a.type });
        }
      }
    }

    if (rawWorkers.length > 16) throw new HivePlanError("每份计划最多支持 16 个子任务");
    const workers = rawWorkers.map((w, idx): HiveWorkerTask => {
      if (!w || typeof w !== "object" || (w.dependsOn !== undefined &&
          (!Array.isArray(w.dependsOn) || w.dependsOn.some(d => typeof d !== "string" || !d.trim())))) {
        throw new HivePlanError("子任务或依赖列表格式错误");
      }
      const requestedAdapter = (w.adapterType ?? w.agent ?? "").trim();
      const requestedNode = w.nodeId?.trim();
      const fallbackSlot =
        dispatchSlots.length > 0
          ? dispatchSlots[idx % dispatchSlots.length]
          : this.pickDefaultSlot(requestedAdapter, requestedNode);

      const resolved = this.pickDefaultSlot(
        requestedAdapter || fallbackSlot.adapterType,
        requestedNode || fallbackSlot.nodeId
      );

      // Never retarget explicitly assigned work simply because its owner is offline.
      if (requestedNode) resolved.nodeId = requestedNode;
      if (requestedAdapter) resolved.adapterType = requestedAdapter as AgentAdapterType;
      const workerId = (w.workerId ?? w.id ?? `w-${idx + 1}`).trim() || `w-${idx + 1}`;
      const title = (w.title ?? w.role ?? `子任务 ${idx + 1}`).trim().slice(0, 80);
      const role = (w.role ?? title).trim().slice(0, 32);
      const prompt = (w.prompt ?? title).trim();
      const workspacePath =
        w.workspacePath?.trim() ||
        (resolved.nodeId === hive.queen.nodeId ? hive.queen.workspacePath : undefined);

      return {
        workerId,
        role,
        title,
        prompt,
        nodeId: resolved.nodeId,
        adapterType: resolved.adapterType,
        model: w.model?.trim() || undefined,
        workspacePath,
        dependsOn: Array.isArray(w.dependsOn)
          ? [...new Set(w.dependsOn.map(d => d.trim()))]
          : undefined,
        status: "draft",
      };
    });
    validateGraph(workers);
    return workers;
  }

  async createHive(input: CreateHiveInput): Promise<HiveSession> {
    const hiveId = `hive-${crypto.randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();
    const planFilePath = path.join(os.homedir(), ".kivo", "hives", hiveId, "plan.json");

    const queen: HiveQueenConfig = {
      mode: input.queen?.mode === "llm" ? "llm" : "agent",
      nodeId: input.queen?.nodeId,
      adapterType: input.queen?.adapterType,
      model: input.queen?.model?.trim() || undefined,
      sessionId: input.queen?.sessionId?.trim() || undefined,
      workspacePath: input.queen?.workspacePath?.trim() || undefined,
    };

    const hive: HiveSession = {
      hiveId,
      title: input.title?.trim() || input.goal.trim().slice(0, 42) || "未命名蜂巢任务",
      goal: input.goal.trim(),
      approvalEach: input.approvalEach === true,
      status: input.autoPlan ? "planning" : "ready",
      queen,
      planFilePath,
      maxConcurrency: concurrency(input.maxConcurrency),
      workers: [],
      blackboard: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    if (Array.isArray(input.workers) && input.workers.length > 0) {
      hive.workers = this.normalizeWorkers(hive, input.workers as RawPlanWorker[]);
      hive.status = "ready";
    }

    this.appendBlackboard(
      hive,
      "蜂巢系统",
      "decision",
      `创建蜂巢任务（并发上限 ${hive.maxConcurrency}，蜂后模式：${queen.mode === "agent" ? `客户端 Agent (${queen.adapterType ?? "自动"})` : "自配大模型 API"}）。`
    );

    this.hives.set(hiveId, hive);
    this.emitChanged();

    if (input.autoPlan) {
      await this.requestQueenPlan(hiveId);
    }

    return hive;
  }

  async updateHive(
    hiveId: string,
    patch: Partial<Pick<HiveSession, "title" | "goal" | "maxConcurrency" | "queen" | "workers">>
  ): Promise<HiveSession | null> {
    const hive = this.hives.get(hiveId);
    if (!hive) return null;
    if (patch.workers || patch.queen) assertEditable(hive);
    const replacement = Array.isArray(patch.workers) ? this.normalizeWorkers(hive, patch.workers) : undefined;
    if (patch.title !== undefined && patch.title.trim()) hive.title = patch.title.trim().slice(0, 80);
    if (patch.goal !== undefined && patch.goal.trim()) hive.goal = patch.goal.trim();
    if (patch.maxConcurrency !== undefined) {
      hive.maxConcurrency = concurrency(patch.maxConcurrency);
    }
    if (patch.queen) {
      hive.queen = { ...hive.queen, ...patch.queen };
    }
    if (replacement) {
      // Editing a plan creates new drafts. Never accept caller-supplied execution receipts.
      hive.workers = replacement;
      hive.status = "ready";
    }
    hive.updatedAt = new Date().toISOString();
    this.emitChanged();
    return hive;
  }

  deleteHive(hiveId: string): boolean {
    const hive = this.hives.get(hiveId);
    if (hive) {
      assertEditable(hive);
      if (hive.status === "planning") throw new HivePlanError("请先中止规划");
    }
    const ok = this.hives.delete(hiveId);
    if (ok) {
      this.planningStartedAt.delete(hiveId);
      this.emitChanged();
    }
    return ok;
  }

  addBlackboardNote(
    hiveId: string,
    content: string,
    author = "老板（指令）",
    kind: HiveBlackboardEntry["kind"] = "note"
  ): HiveSession | null {
    const hive = this.hives.get(hiveId);
    if (!hive) return null;
    this.appendBlackboard(hive, author, kind, content);
    this.emitChanged();
    return hive;
  }

  private buildQueenPlanPrompt(hive: HiveSession): string {
    const fleet = this.buildFleetSummary();
    return [
      `你是 Kivo 蜂巢模式（Hive Mode）的「蜂后（Lead Architect）」。你的唯一职责是：先快速理解需求与项目结构，再把大目标拆解为 2~6 个边界清晰、可并行（或通过 dependsOn 分阶段）的工蜂子任务。`,
      `注意：规划阶段请不要自己把所有代码都改完，而是专注做好架构拆解和精准的任务说明书！`,
      ``,
      `【总目标】`,
      hive.goal,
      hive.queen.workspacePath ? `\n【主项目目录】\n${hive.queen.workspacePath}` : "",
      ``,
      `【当前在线可用设备与工蜂 Agent】`,
      fleet,
      ``,
      `【输出契约（必须严格遵守）】`,
      `请在最终回复末尾输出一个 \`\`\`kivo-hive-plan 代码块（纯合法 JSON，不要注释），同时如果允许写文件，也请将同一份 JSON 写入：${hive.planFilePath}`,
      `JSON 结构如下：`,
      "```kivo-hive-plan",
      JSON.stringify(
        {
          title: "简短蜂巢标题",
          summary: "一句话说明拆解思路与关键约束",
          notes: ["共享给所有工蜂的架构约定或接口规范"],
          workers: [
            {
              workerId: "w-1",
              role: "后端接口工蜂",
              title: "实现核心接口与数据校验",
              nodeId: hive.queen.nodeId ?? "",
              adapterType: "codex",
              workspacePath: hive.queen.workspacePath ?? "",
              dependsOn: [],
              prompt: "具体、自包含的执行说明，明确涉及文件范围与验收标准。",
            },
          ],
        },
        null,
        2
      ),
      "```",
    ]
      .filter((line) => line !== undefined)
      .join("\n");
  }

  async requestQueenPlan(hiveId: string): Promise<HiveSession | null> {
    const hive = this.hives.get(hiveId);
    if (!hive) return null;

    assertEditable(hive);
    if (hive.status === "planning" && this.planningStartedAt.has(hiveId)) return hive;
    const replan = Boolean(hive.queenAttemptId || hive.queenSessionId);
    const attempt = hive.queenAttemptId = crypto.randomUUID();
    hive.queenApprovalId = undefined;
    hive.queenSessionId = undefined;
    if (hive.planFilePath && replan) {
      hive.planFilePath = path.join(path.dirname(hive.planFilePath), attempt + ".json");
    }
    hive.status = "planning";
    hive.queenStatusNote = "正在向蜂后下发拆单请求…";
    hive.updatedAt = new Date().toISOString();
    this.planningStartedAt.set(hiveId, Date.now());
    this.emitChanged();

    const prompt = this.buildQueenPlanPrompt(hive);

    if (hive.queen.mode === "llm") {
      const vc = this.deps.getVoiceConfig();
      if (!vc.llm.apiKey && vc.llm.protocol !== "ollama-native") {
        hive.status = "error";
        hive.queenStatusNote = "尚未配置大模型 API Key，请在「模型接入」填写，或切换为「客户端顶级 Agent 当蜂后」。";
        this.appendBlackboard(hive, "蜂巢系统", "warning", hive.queenStatusNote);
        this.emitChanged();
        return hive;
      }
      try {
        let full = "";
        for await (const tok of streamLlmTokens({
          protocol: vc.llm.protocol,
          baseUrl: vc.llm.baseUrl,
          apiKey: vc.llm.apiKey,
          model: vc.llm.model,
          extraHeaders: vc.llm.extraHeaders,
          messages: [
            {
              role: "system",
              content:
                "你是 Kivo 蜂巢模式的任务规划师。请严格按照用户给出的 ```kivo-hive-plan JSON 契约拆解子任务，确保 JSON 合法可解析。",
            },
            { role: "user", content: prompt },
          ],
          maxTokens: 2200,
        })) {
          full += tok;
        }
        if (hive.status !== "planning" || hive.queenAttemptId !== attempt) return hive;
        const ok = this.applyParsedPlan(hive, full, `蜂后 · ${vc.llm.model}`);
        if (!ok) {
          hive.status = "error";
          hive.queenStatusNote = "大模型返回中未能解析出合法的 workers JSON，请重试或手动添加工蜂。";
          this.appendBlackboard(hive, `蜂后 · ${vc.llm.model}`, "warning", full.slice(0, 600));
        }
      } catch (err) {
        hive.status = "error";
        hive.queenStatusNote = `蜂后 API 调用失败：${err instanceof Error ? err.message : String(err)}`;
        this.appendBlackboard(hive, "蜂巢系统", "warning", hive.queenStatusNote);
      }
      this.emitChanged();
      return hive;
    }

    // Mode A: Client Top-Tier Agent as Queen Bee (e.g. Antigravity Gemini 4 Neon / Codex / Claude Code)
    const slot = this.pickDefaultSlot(hive.queen.adapterType, hive.queen.nodeId);
    if (hive.queen.nodeId) slot.nodeId = hive.queen.nodeId;
    if (hive.queen.adapterType) slot.adapterType = hive.queen.adapterType;
    if (!this.deps.getNodes().some(n => n.nodeId === slot.nodeId && n.online &&
        n.adapters.some(a => a.installed && a.type === slot.adapterType && a.capabilities.l2Dispatch))) {
      hive.status = "error";
      hive.queenStatusNote = "蜂后目标设备离线或当前 Agent 无法派发，请连接后重试";
      this.emitChanged();
      return hive;
    }
    hive.queen.nodeId = slot.nodeId;
    hive.queen.adapterType = slot.adapterType;

    // Ensure plan parent directory exists when running on the cloud host
    if (hive.planFilePath) {
      await fsp.mkdir(path.dirname(hive.planFilePath), { recursive: true }).catch(() => undefined);
    }

    if (hive.status !== "planning" || hive.queenAttemptId !== attempt) return hive;
    const res = await this.deps.dispatchTask({
      requestId: attempt,
      nodeId: hive.queen.nodeId,
      adapterType: hive.queen.adapterType,
      sessionId: hive.queen.sessionId || undefined,
      model: hive.queen.model || undefined,
      workspacePath: hive.queen.workspacePath || undefined,
      title: `[蜂后拆单] ${hive.title}`,
      prompt,
      source: "cloud",
    });

    if (hive.status !== "planning" || hive.queenAttemptId !== attempt) {
      if (res.approvalId) await this.deps.withdrawApproval?.(res.nodeId, res.approvalId).catch(() => false);
      else if (res.sessionId) await this.deps.abortSession(res.nodeId, res.adapterType, res.sessionId).catch(() => false);
      return hive;
    }
    if (res.dispatched) {
      hive.queenSessionId = res.sessionId;
      hive.queenStatusNote = `蜂后（${hive.queen.adapterType}${hive.queen.model ? ` · ${hive.queen.model}` : ""}）正在阅读项目并拆解工蜂清单，完成后将自动同步到看板…`;
      this.appendBlackboard(hive, `蜂后 · ${hive.queen.adapterType}`, "decision", hive.queenStatusNote);
    } else if (res.requiresApproval) {
      hive.queenApprovalId = res.approvalId;
      hive.queenStatusNote = `蜂后派发等待审批（${res.approvalId ?? ""}），请先在审批中心放行。`;
      this.appendBlackboard(hive, "蜂巢系统", "warning", hive.queenStatusNote);
    } else {
      hive.status = "error";
      hive.queenStatusNote = `无法唤醒蜂后：${res.message}`;
      this.appendBlackboard(hive, "蜂巢系统", "warning", hive.queenStatusNote);
    }

    hive.updatedAt = new Date().toISOString();
    this.emitChanged();
    return hive;
  }

  private applyParsedPlan(hive: HiveSession, rawText: string, sourceLabel: string): boolean {
    const plan = extractHivePlanFromText(rawText);
    if (!plan?.workers?.length) return false;

    assertEditable(hive);
    const workers = this.normalizeWorkers(hive, plan.workers);
    if (plan.title?.trim()) hive.title = plan.title.trim().slice(0, 80);
    hive.workers = workers;
    hive.status = "ready";
    hive.queenStatusNote = `蜂后已完成拆单：共 ${hive.workers.length} 只工蜂就绪，检查后点击「放蜂并行」即可开跑。`;
    this.planningStartedAt.delete(hive.hiveId);

    const noteLines: string[] = [];
    if (plan.summary?.trim()) noteLines.push(plan.summary.trim());
    for (const n of plan.notes ?? []) {
      if (typeof n === "string" && n.trim()) noteLines.push(`• ${n.trim()}`);
    }
    this.appendBlackboard(
      hive,
      sourceLabel,
      "decision",
      noteLines.length > 0 ? noteLines.join("\n") : `已生成 ${hive.workers.length} 个工蜂子任务。`
    );
    hive.updatedAt = new Date().toISOString();
    return true;
  }

  applyManualPlan(hiveId: string, rawText: string): { ok: boolean; hive?: HiveSession; error?: string } {
    const hive = this.hives.get(hiveId);
    if (!hive) return { ok: false, error: "蜂巢不存在" };
    let ok: boolean;
    try {
      ok = this.applyParsedPlan(hive, rawText, "手动导入计划");
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "无效计划" };
    }
    if (!ok) {
      return { ok: false, error: "未识别到合法的 workers JSON，请检查格式" };
    }
    this.emitChanged();
    return { ok: true, hive };
  }

  async launchHive(hiveId: string): Promise<HiveSession | null> {
    const hive = this.hives.get(hiveId);
    if (!hive) return null;
    if (hive.workers.length === 0) return hive;

    if (hive.queenApprovalId || hive.status === "planning" || hive.status === "reviewing") throw new HivePlanError("当前阶段无法启动");
    validateGraph(hive.workers);
    if (hive.workers.some(w => w.status === "stop_unconfirmed" || w.status === "reconciling")) throw new HivePlanError("尚有派发或中止结果待确认");
    for (const w of hive.workers) {
      if (w.status === "draft" || (hive.status !== "running" && (w.status === "aborted" || w.status === "error"))) {
        prepare(w);
      }
    }
    hive.status = "running";
    hive.updatedAt = new Date().toISOString();
    this.appendBlackboard(
      hive,
      "蜂巢系统",
      "decision",
      `开始放蜂并行：共 ${hive.workers.filter((w) => w.status === "queued").length} 只工蜂入队（最大并发 ${hive.maxConcurrency}）。`
    );
    this.emitChanged();
    await this.scheduleHiveWorkers(hive);
    return hive;
  }

  async launchSingleWorker(hiveId: string, workerId: string): Promise<HiveSession | null> {
    const hive = this.hives.get(hiveId);
    if (!hive) return null;
    const worker = hive.workers.find((w) => w.workerId === workerId);
    if (!worker) return null;

    validateGraph(hive.workers);
    if (hive.queenApprovalId || hive.status === "planning" || hive.status === "reviewing" ||
        hive.workers.some(w => w.status === "stop_unconfirmed" || w.status === "reconciling")) throw new HivePlanError("当前阶段无法启动");
    if (worker.status === "running" || worker.status === "waiting_approval" || worker.status === "queued") return hive;
    if (hive.status === "running" && worker.status !== "draft") {
      throw new HivePlanError("还有任务正在执行，请结束本轮后再重跑");
    }
    if (worker.dependsOn?.some(id => !hive.workers.some(w => w.workerId === id && w.status === "done"))) {
      throw new HivePlanError("请先完成上游依赖");
    }
    // Results of transitive descendants no longer describe the rerun.
    const stale = new Set([workerId]);
    for (let pass = 0; pass < hive.workers.length; pass++) {
      for (const w of hive.workers) {
        if (stale.has(w.workerId) || !w.dependsOn?.some(id => stale.has(id))) continue;
        stale.add(w.workerId);
        if (w.status !== "draft") {
          prepare(w);
          w.status = "draft";
          w.attemptId = undefined;
        }
      }
    }
    prepare(worker);
    hive.status = "running";
    hive.updatedAt = new Date().toISOString();
    this.emitChanged();
    await this.scheduleHiveWorkers(hive);
    return hive;
  }

  private async stopWorker(w: HiveWorkerTask): Promise<void> {
    const prior = w.status;
    const attempt = w.attemptId;
    if (prior === "done" || prior === "aborted" || prior === "error" || prior === "draft") return;
    w.status = "stop_unconfirmed";
    w.summary = "正在请求中止";
    w.tokPerSec = undefined;
    let confirmed = prior === "queued";
    if (!confirmed && !w.sessionId && !w.approvalId && w.nodeId && attempt && this.deps.lookupDispatch) {
      const evidence = await this.deps.lookupDispatch(w.nodeId,w.adapterType,attempt).catch(()=>null);
      if (w.attemptId !== attempt) return;
      if (evidence && evidence.nodeId === w.nodeId && evidence.adapterType === w.adapterType && !evidence.uncertain) {
        if (evidence.dispatched) w.sessionId = evidence.sessionId;
        else if (evidence.requiresApproval) w.approvalId = evidence.approvalId;
        else confirmed = true;
      }
    }
    if (!confirmed && w.nodeId) {
      if (w.sessionId) {
        confirmed = await this.deps.abortSession(w.nodeId, w.adapterType, w.sessionId).catch(() => false);
      } else if (w.approvalId && this.deps.withdrawApproval) {
        confirmed = await this.deps.withdrawApproval(w.nodeId, w.approvalId).catch(() => false);
      }
    }
    if (w.attemptId !== attempt) return;
    w.status = confirmed ? "aborted" : "stop_unconfirmed";
    w.summary = confirmed ? (prior === "queued" ? "已撤销排队" : "节点已处理停止请求") : "未收到中止确认，请检查目标设备并重试";
    w.finishedAt = confirmed ? new Date().toISOString() : undefined;
  }

  async abortSingleWorker(hiveId: string, workerId: string): Promise<HiveSession | null> {
    const hive = this.hives.get(hiveId);
    const worker = hive?.workers.find(w => w.workerId === workerId);
    if (!hive || !worker) return null;
    await this.stopWorker(worker);
    this.appendBlackboard(hive, "工蜂 " + workerId, "warning", worker.summary ?? "中止请求");
    this.emitChanged();
    return hive;
  }

  async abortHive(hiveId: string): Promise<HiveSession | null> {
    const hive = this.hives.get(hiveId);
    if (!hive) return null;
    const planning = hive.status === "planning";
    hive.status = "aborted"; // close the scheduling gate before any network await
    this.planningStartedAt.delete(hiveId);
    const stops = hive.workers.map(w => this.stopWorker(w));
    let queenStopped = true;
    if (hive.queenApprovalId && hive.queen.nodeId) {
      queenStopped = await this.deps.withdrawApproval?.(hive.queen.nodeId, hive.queenApprovalId).catch(() => false) ?? false;
      if (queenStopped) hive.queenApprovalId = undefined;
    } else if (planning && hive.queenSessionId && hive.queen.nodeId && hive.queen.adapterType) {
      queenStopped = await this.deps.abortSession(hive.queen.nodeId, hive.queen.adapterType, hive.queenSessionId).catch(() => false);
    }
    await Promise.all(stops);
    const pending = hive.workers.filter(w => w.status === "stop_unconfirmed").length;
    if (pending || !queenStopped) hive.status = "error";
    hive.queenStatusNote = pending || !queenStopped
      ? "已停止调度，仍有中止请求未确认，请检查目标设备"
      : "调度已停止，排队任务已撤销";
    this.appendBlackboard(hive, "老板（急停）", "warning", hive.queenStatusNote);
    this.emitChanged();
    return hive;
  }

  async reviewHive(hiveId: string): Promise<HiveSession | null> {
    const hive = this.hives.get(hiveId);
    if (!hive) return null;

    if (hive.status !== "completed" || !hive.workers.length || !hive.workers.every(w => w.status === "done")) {
      throw new HivePlanError("所有工蜂成功结束后才可请求汇总");
    }
    const workerReport = hive.workers
      .map(
        (w) =>
          `- [${w.workerId}] ${w.role} (${w.adapterType}@${w.nodeId ?? "auto"}, 状态=${w.status}): ${w.title}\n  产出摘要：${w.summary ?? w.currentStep ?? "（暂无摘要）"}`
      )
      .join("\n");

    const bbText = hive.blackboard
      .slice(-12)
      .map((b) => `- [${b.author}] ${b.content}`)
      .join("\n");

    const reviewPrompt = [
      `你是 Kivo 蜂巢「${hive.title}」的蜂后，请对以下全部工蜂的执行结果做一次简洁严格的验收汇报：`,
      `1. 哪些子任务已达标，哪些还有风险或遗漏；`,
      `2. 是否存在跨模块冲突或需要额外补单修复的地方；`,
      `3. 给出下一步建议（如果还需要补充工蜂，可附上新的 \`\`\`kivo-hive-plan JSON）。`,
      ``,
      `【总目标】`,
      hive.goal,
      ``,
      `【工蜂执行汇总】`,
      workerReport,
      ``,
      `【共享黑板记录】`,
      bbText || "（无）",
    ].join("\n");

    hive.status = "reviewing";
    hive.queenStatusNote = "正在由蜂后汇总验收全部工蜂成果…";
    hive.updatedAt = new Date().toISOString();
    this.emitChanged();

    if (hive.queen.mode === "llm") {
      const vc = this.deps.getVoiceConfig();
      if (!vc.llm.apiKey && vc.llm.protocol !== "ollama-native") {
        hive.status = "completed";
        hive.queenStatusNote = "未配置大模型 API Key，无法自动验收。";
        this.emitChanged();
        return hive;
      }
      try {
        let reply = "";
        for await (const tok of streamLlmTokens({
          protocol: vc.llm.protocol,
          baseUrl: vc.llm.baseUrl,
          apiKey: vc.llm.apiKey,
          model: vc.llm.model,
          extraHeaders: vc.llm.extraHeaders,
          messages: [
            { role: "system", content: "你是严谨的工程验收负责人，请用简洁清晰的中文输出验收报告。" },
            { role: "user", content: reviewPrompt },
          ],
          maxTokens: 1600,
        })) {
          reply += tok;
        }
        this.appendBlackboard(hive, `蜂后验收 · ${vc.llm.model}`, "review", reply);
        hive.status = "completed";
        hive.queenStatusNote = "蜂后验收报告已写入共享黑板。";
      } catch (err) {
        hive.status = "completed";
        hive.queenStatusNote = `蜂后验收失败：${err instanceof Error ? err.message : String(err)}`;
        this.appendBlackboard(hive, "蜂巢系统", "warning", hive.queenStatusNote);
      }
      this.emitChanged();
      return hive;
    }

    const slot = this.pickDefaultSlot(hive.queen.adapterType, hive.queen.nodeId);
    if (hive.queen.nodeId) slot.nodeId = hive.queen.nodeId;
    if (hive.queen.adapterType) slot.adapterType = hive.queen.adapterType;
    const canResumeQueen =
      Boolean(hive.queenSessionId) &&
      !String(hive.queenSessionId).startsWith("agy-cli-") &&
      !String(hive.queenSessionId).startsWith("agy-pending-");

    const res = await this.deps.dispatchTask({
      nodeId: slot.nodeId,
      adapterType: slot.adapterType,
      sessionId: canResumeQueen ? hive.queenSessionId : undefined,
      model: hive.queen.model || undefined,
      workspacePath: hive.queen.workspacePath || undefined,
      title: `[蜂后验收] ${hive.title}`,
      prompt: reviewPrompt,
      source: "cloud",
    });

    if (res.dispatched) {
      hive.queenSessionId = res.sessionId ?? hive.queenSessionId;
      hive.queenStatusNote = `已将全部工蜂产出回传给蜂后（${slot.adapterType}）进行验收，可点击查看蜂后会话。`;
      this.appendBlackboard(hive, `蜂后验收 · ${slot.adapterType}`, "review", hive.queenStatusNote);
    } else {
      hive.queenStatusNote = `回传蜂后失败：${res.message}`;
      this.appendBlackboard(hive, "蜂巢系统", "warning", hive.queenStatusNote);
    }
    hive.status = "completed";
    hive.updatedAt = new Date().toISOString();
    this.emitChanged();
    return hive;
  }

  private buildWorkerPrompt(hive: HiveSession, worker: HiveWorkerTask): string {
    const depSummaries = (worker.dependsOn ?? [])
      .map((depId) => hive.workers.find((w) => w.workerId === depId))
      .filter((w): w is HiveWorkerTask => Boolean(w && w.summary))
      .map((w) => `- 上游 [${w.workerId} ${w.role}]：${w.summary}`);

    const sharedNotes = hive.blackboard
      .filter((b) => b.kind === "note" || b.kind === "decision")
      .slice(-6)
      .map((b) => `- [${b.author}] ${b.content}`);

    const header = [
      `[Kivo 蜂巢任务 · ${hive.title} | 你的工蜂角色：${worker.role} (${worker.workerId})]`,
      `总目标：${hive.goal}`,
      sharedNotes.length > 0 ? `共享黑板约定：\n${sharedNotes.join("\n")}` : "",
      depSummaries.length > 0 ? `前置工蜂产出：\n${depSummaries.join("\n")}` : "",
      `---`,
      `你的具体任务：`,
      worker.prompt,
      `---`,
      `请严格聚焦自己的职责范围，不要随意改动无关文件；完成后用 2~3 句话简要总结改动的文件与验证结果。`,
    ]
      .filter(Boolean)
      .join("\n");

    return header;
  }

  private async dispatchWorker(hive: HiveSession, worker: HiveWorkerTask): Promise<void> {
    const slot = this.pickDefaultSlot(worker.adapterType, worker.nodeId);
    worker.nodeId = worker.nodeId ?? slot.nodeId;
    worker.adapterType = worker.adapterType || slot.adapterType;
    const attempt = worker.attemptId ??= crypto.randomUUID();
    worker.startedAt = new Date().toISOString();
    worker.status = "running";
    worker.currentStep = "正在启动工蜂…";
    this.emitChanged();

    // Never hand work to a node before the recovery key has reached the cloud snapshot.
    if (this.persistPath) {
      await this.writes;
      if (worker.attemptId !== attempt || worker.status !== "running" || hive.status !== "running") return;
      if (this.snapshotFailed) {
        worker.status = "error";
        worker.summary = "无法保存派发编号，未启动任务";
        worker.currentStep = undefined;
        this.emitChanged();
        return;
      }
    }
    const res = await this.deps.dispatchTask({
      requestId: attempt,
      nodeId: worker.nodeId,
      adapterType: worker.adapterType,
      model: worker.model || undefined,
      workspacePath: worker.workspacePath || undefined,
      title: `[${worker.workerId}] ${worker.title}`,
      prompt: this.buildWorkerPrompt(hive, worker),
      approvalEach: hive.approvalEach,
      source: "cloud",
    }).catch((err): DispatchTaskResult => ({
      dispatched: false, uncertain: true, nodeId: worker.nodeId ?? "", adapterType: worker.adapterType,
      message: err instanceof Error ? err.message : "未收到派发回执",
    }));

    if (worker.attemptId !== attempt) return;
    if (worker.status !== "running" || hive.status !== "running") {
      worker.sessionId = res.sessionId;
      worker.approvalId = res.approvalId;
      if (res.dispatched || res.requiresApproval) await this.stopWorker(worker);
      else if (!res.uncertain) {
        worker.status = "aborted";
        worker.summary = "已撤销派发";
      }
      this.emitChanged();
      return;
    }
    worker.currentStep = undefined;
    if (res.dispatched) {
      worker.status = "running";
      worker.sessionId = res.sessionId;
      worker.currentStep = res.message;
      this.appendBlackboard(
        hive,
        `工蜂 ${worker.workerId}`,
        "note",
        `已派发「${worker.title}」到 ${worker.adapterType}@${worker.nodeId ?? "auto"}${worker.model ? ` (${worker.model})` : ""}`
      );
    } else if (res.requiresApproval) {
      worker.status = "waiting_approval";
      worker.approvalId = res.approvalId;
      worker.summary = res.message;
      this.appendBlackboard(hive, `工蜂 ${worker.workerId}`, "warning", `等待审批：${res.message}`);
    } else if (res.uncertain) {
      this.awaitReceipt(worker);
    } else if (res.queued) {
      worker.status = "queued";
      worker.summary = res.message;
    } else {
      worker.status = "error";
      worker.summary = res.message;
      worker.finishedAt = new Date().toISOString();
      this.appendBlackboard(hive, `工蜂 ${worker.workerId}`, "warning", `派发失败：${res.message}`);
    }
    hive.updatedAt = new Date().toISOString();
    this.emitChanged();
  }

  private async scheduleHiveWorkers(hive: HiveSession): Promise<void> {
    if (hive.status !== "running") return;
    try {
      validateGraph(hive.workers); // persisted v0.4 plans may predate validation
    } catch (err) {
      hive.status = "error";
      hive.queenStatusNote = err instanceof Error ? err.message : "无效任务图";
      this.emitChanged();
      return;
    }
    // Iterate to a fixed point, including reverse-ordered dependency chains.
    let skipped = false;
    let changed: boolean;
    do {
      changed = false;
      for (const w of hive.workers) {
        if (w.status !== "queued") continue;
        if (!w.dependsOn?.some(id => hive.workers.some(d => d.workerId === id &&
            ["error", "aborted", "stop_unconfirmed"].includes(d.status)))) continue;
        w.status = "aborted";
        w.summary = "上游失败、中止或结果未知，已跳过";
        w.finishedAt = new Date().toISOString();
        changed = skipped = true;
      }
    } while (changed);
    if (skipped) this.emitChanged();

    for (const w of hive.workers) {
      if (hive.status !== "running" || hive.workers.some(d => d.status === "stop_unconfirmed" || d.status === "reconciling")) return;
      // Re-evaluate after every await, including simultaneous manual starts and ticks.
      if (hive.workers.filter(d => d.status === "running" || d.status === "waiting_approval").length >= hive.maxConcurrency) return;
      if (w.status !== "queued") continue;
      if (w.dependsOn?.some(id => !hive.workers.some(d => d.workerId === id && d.status === "done"))) continue;
      if (w.nodeId && !this.deps.getNodes().some(n => n.nodeId === w.nodeId && n.online)) {
        if (w.summary !== "等待目标设备上线") {
          w.summary = "等待目标设备上线";
          this.emitChanged();
        }
        continue;
      }
      w.summary = undefined;
      await this.dispatchWorker(hive, w);
    }
  }

  private findMatchingLiveSession(
    nodeId: string | undefined, adapterType: string, sessionId?: string, attemptId?: string
  ): AgentSessionSnapshot | undefined {
    const node = this.deps.getNodes().find(n => n.nodeId === nodeId && n.online);
    const matches = node?.sessions.filter(s => {
      if (s.adapterType !== adapterType || (s.nodeId && s.nodeId !== nodeId)) return false;
      if (attemptId && s.metadata?.requestId) return s.metadata.requestId === attemptId;
      return Boolean(sessionId) && s.sessionId === sessionId;
    });
    return matches?.length === 1 ? matches[0] : undefined;
  }

  private async pollPlanningHive(hive: HiveSession): Promise<void> {
    if (hive.status !== "planning" || hive.queen.mode !== "agent") return;
    const attempt = hive.queenAttemptId;

    if (hive.queenApprovalId) {
      const node = this.deps.getNodes().find(n => n.nodeId === hive.queen.nodeId);
      const apr = node?.pendingApprovals.find(a => a.approvalId === hive.queenApprovalId);
      if (!apr && attempt && node?.online && hive.queen.adapterType && this.deps.lookupDispatch) {
        const adapter = hive.queen.adapterType;
        const r = await this.deps.lookupDispatch(node.nodeId,adapter,attempt).catch(()=>null);
        if (hive.status !== "planning" || hive.queenAttemptId !== attempt || !r || r.uncertain ||
            r.nodeId !== node.nodeId || r.adapterType !== adapter || r.requiresApproval) return;
        hive.queenApprovalId = undefined;
        if (!r.dispatched) {
          hive.status = "error";
          hive.queenStatusNote = "蜂后审批已失效，请重新发起规划";
        } else hive.queenSessionId = r.sessionId;
        this.emitChanged();
        return;
      }
      if (!apr || apr.status === "pending" || (apr.status === "approved" && !apr.dispatchResult)) return;
      hive.queenApprovalId = undefined;
      if (!apr.dispatchResult?.dispatched) {
        hive.status = "error";
        hive.queenStatusNote = "蜂后审批未通过或派发失败";
        this.emitChanged();
        return;
      }
      hive.queenSessionId = apr.dispatchResult.sessionId;
      hive.queenStatusNote = "审批已通过，等待蜂后生成计划";
      this.emitChanged();
    }
    // Channel 1: local plan.json written by the Queen Bee
    if (hive.planFilePath && fs.existsSync(hive.planFilePath)) {
      try {
        const raw = await fsp.readFile(hive.planFilePath, "utf8");
        if (hive.status !== "planning" || hive.queenAttemptId !== attempt) return;
        if (this.applyParsedPlan(hive, raw, `蜂后 · ${hive.queen.adapterType ?? "Agent"}`)) {
          this.emitChanged();
          return;
        }
      } catch {
        /* ignore half-written file */
      }
    }

    // Channel 2: inspect Queen Bee live session detail via node RPC (works across remote PCs too!)
    if (hive.queen.nodeId && hive.queen.adapterType) {
      const matched = this.findMatchingLiveSession(
        hive.queen.nodeId,
        hive.queen.adapterType,
        hive.queenSessionId,
        hive.queenAttemptId
      );
      const targetSid = matched?.sessionId ?? hive.queenSessionId;
      if (matched && matched.sessionId !== hive.queenSessionId) {
        hive.queenSessionId = matched.sessionId;
      }
      if (targetSid && !targetSid.startsWith("agy-cli-")) {
        const detail = await this.deps
          .fetchSessionDetail(hive.queen.nodeId, hive.queen.adapterType, targetSid)
          .catch(() => null);
        if (hive.status !== "planning" || hive.queenAttemptId !== attempt) return;
        if (detail?.steps?.length) {
          for (let i = detail.steps.length - 1; i >= 0; i -= 1) {
            const st = detail.steps[i];
            if (st.kind === "message" && st.detail && st.detail.includes('"workers"')) {
              if (this.applyParsedPlan(hive, st.detail, `蜂后 · ${hive.queen.adapterType}`)) {
                this.emitChanged();
                return;
              }
            }
          }
          if (detail.currentStep) {
            hive.queenStatusNote = `蜂后正在规划：${detail.currentStep.slice(0, 72)}`;
          }
        }
      }
    }
  }

  private awaitReceipt(w: HiveWorkerTask): void {
    w.status = "reconciling";
    w.currentStep = undefined;
    w.summary = "等待目标设备确认是否接单，未自动重发";
  }

  private async reconcile(hive: HiveSession, w: HiveWorkerTask): Promise<boolean> {
    const {nodeId,adapterType,attemptId,status} = w;
    if (!this.deps.lookupDispatch || !nodeId || !attemptId ||
        !this.deps.getNodes().some(n=>n.online && n.nodeId===nodeId)) return false;
    const r = await this.deps.lookupDispatch(nodeId,adapterType,attemptId).catch(()=>null);
    if (hive.status !== "running" || w.status !== status || w.attemptId !== attemptId ||
        !r || r.nodeId !== nodeId || r.adapterType !== adapterType) return false;
    if (r.uncertain) {
      if (w.status === "reconciling") return false;
      this.awaitReceipt(w);
    } else if (r.dispatched && r.sessionId) {
      w.sessionId = r.sessionId;
      w.status = "running";
      w.approvalId = w.summary = undefined;
      w.currentStep = "已找回签收记录，等待会话更新";
    } else if (r.requiresApproval && r.approvalId) {
      if (w.approvalId && r.approvalId !== w.approvalId) return false;
      if (w.status === "waiting_approval") return false;
      w.approvalId = r.approvalId;
      w.status = "waiting_approval";
      w.summary = "等待原审批";
    } else if (!r.dispatched && !r.requiresApproval && !r.queued) {
      w.status = "aborted";
      w.summary = r.message || "原请求已关闭";
      w.finishedAt = new Date().toISOString();
    } else return false;
    return true;
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      for (const hive of this.hives.values()) {
        if (hive.status === "planning") {
          try {
            await this.pollPlanningHive(hive);
          } catch (err) {
            if (hive.status === "planning") {
              hive.status = "error";
              hive.queenStatusNote = err instanceof Error ? err.message : "无法读取计划";
              this.planningStartedAt.delete(hive.hiveId);
              this.emitChanged();
            }
          }
          continue;
        }
        if (hive.status !== "running") continue;

        let changed = false;
        for (const w of hive.workers) {
          if (w.status === "reconciling") {
            if (await this.reconcile(hive,w)) changed = true;
            continue;
          }
          if (w.status === "waiting_approval" && w.approvalId && w.nodeId) {
            const node = this.deps.getNodes().find((n) => n.nodeId === w.nodeId);
            const apr = node?.pendingApprovals.find((a) => a.approvalId === w.approvalId);
            if (!apr) {
              if (await this.reconcile(hive,w)) changed = true;
            } else if (apr.status === "denied" || apr.status === "expired") {
              w.status = "aborted";
              w.summary = apr.status === "denied" ? "审批已拒绝" : "审批已超时";
              w.finishedAt = new Date().toISOString();
              changed = true;
            } else if (apr?.status === "approved") {
              const result = apr.dispatchResult;
              if (!result) continue;
              if (result.uncertain || result.nodeId !== w.nodeId || result.adapterType !== w.adapterType) {
                this.awaitReceipt(w);
                changed = true;
                continue;
              }
              w.status = result.dispatched ? "running" : "error";
              w.sessionId = result.sessionId;
              w.summary = result.dispatched ? undefined : result.message;
              w.currentStep = result.message;
              if (!result.dispatched) w.finishedAt = new Date().toISOString();
              changed = true;
            }
            continue;
          }

          if (w.status !== "running") continue;
          const live = this.findMatchingLiveSession(w.nodeId, w.adapterType, w.sessionId, w.attemptId);
          if (!live) continue;

          if (live.sessionId !== w.sessionId) {
            w.sessionId = live.sessionId;
            changed = true;
          }
          if (live.currentStep && live.currentStep !== w.currentStep) {
            w.currentStep = live.currentStep;
            changed = true;
          }
          if (live.tokPerSec !== w.tokPerSec) {
            w.tokPerSec = live.tokPerSec;
            changed = true;
          }
          if (live.outputTokens !== w.outputTokens) {
            w.outputTokens = live.outputTokens;
            changed = true;
          }

          if (live.state === "done") {
            w.status = "done";
            w.finishedAt = new Date().toISOString();
            w.summary = live.currentStep || live.summary || "已完成子任务";
            w.tokPerSec = undefined;
            this.appendBlackboard(hive, `工蜂 ${w.workerId} · ${w.role}`, "result", `${w.title} 已完成：${w.summary}`);
            changed = true;
          } else if (live.state === "error") {
            w.status = "error";
            w.finishedAt = new Date().toISOString();
            w.summary = live.currentStep || live.summary || "执行异常";
            w.tokPerSec = undefined;
            this.appendBlackboard(hive, `工蜂 ${w.workerId} · ${w.role}`, "warning", `${w.title} 出错：${w.summary}`);
            changed = true;
          }
        }

        await this.scheduleHiveWorkers(hive);

        const stillActive = hive.workers.some(
          (w) => w.status === "reconciling" || w.status === "queued" || w.status === "running" || w.status === "waiting_approval"
        );
        const uncertain = hive.workers.some(w => w.status === "stop_unconfirmed");
        const tracking = hive.workers.some(w => w.status === "reconciling" || w.status === "running" || w.status === "waiting_approval");
        if ((!stillActive || (uncertain && !tracking)) && hive.workers.length > 0 && hive.status === "running") {
          const doneCount = hive.workers.filter((w) => w.status === "done").length;
          const errCount = hive.workers.filter((w) => w.status === "error").length;
          hive.status = uncertain || errCount ? "error" : hive.workers.some(w => w.status === "aborted") ? "aborted"
            : doneCount === hive.workers.length ? "completed" : "ready";
          hive.updatedAt = new Date().toISOString();
          const msg = uncertain ? "已暂停调度，请核实未确认的任务状态" : `蜂巢「${hive.title}」执行完毕：${doneCount}/${hive.workers.length} 只工蜂完成${errCount > 0 ? `，${errCount} 只异常` : ""}。`;
          this.appendBlackboard(hive, "蜂巢系统", "decision", msg);
          if (hive.status === "completed") void this.deps.notifyMajorEvent(`Kivo 蜂巢任务完成：${hive.title}`, msg);
          changed = true;
        }

        if (changed) {
          hive.updatedAt = new Date().toISOString();
          this.emitChanged();
        }
      }
    } finally {
      this.ticking = false;
    }
  }
}
