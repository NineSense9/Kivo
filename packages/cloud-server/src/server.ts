import crypto from "node:crypto";
import http from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import {
  buildAvatarVisualState,
  createDefaultPolicyConfig,
  evaluatePolicy,
  type AgentEvent,
  type DispatchTaskRequest,
  type DispatchTaskResult,
  type MachineNode,
  type OfflineTask,
  type PolicyConfig,
  type VoiceConfig,
  type WireMessage,
} from "@kivo/protocol";
import { CascadeVoiceSession, createDefaultVoiceConfig, streamLlmTokens } from "@kivo/voice";

export interface NotificationRecord {
  id: string;
  channel: "email" | "ntfy" | "bark" | "webhook";
  timestamp: string;
  subject: string;
  body: string;
  delivered: boolean;
  note?: string;
}

export interface AlertChannelConfig {
  ntfyUrl?: string;
  barkUrl?: string;
  resendApiKey?: string;
  alertEmail?: string;
  webhookUrl?: string;
}

export interface KivoCloudOptions {
  port?: number;
  host?: string;
  authToken?: string;
  initialPolicy?: PolicyConfig;
  voiceConfig?: Partial<VoiceConfig>;
  alerts?: AlertChannelConfig;
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
  });
  res.end(JSON.stringify(payload));
}

export class KivoCloudServer {
  private readonly host: string;
  private readonly port: number;
  private readonly authToken: string;

  private readonly nodes = new Map<string, MachineNode>();
  private readonly nodeSockets = new Map<string, WebSocket>();
  private readonly offlineQueue: OfflineTask[] = [];
  private readonly majorEvents: AgentEvent[] = [];
  private readonly notifications: NotificationRecord[] = [];
  private readonly pendingDispatchResolvers = new Map<string, (res: DispatchTaskResult) => void>();
  private readonly pendingRpc = new Map<string, (msg: { result?: unknown; error?: string }) => void>();
  private readonly chatHistory: Array<{ role: "user" | "assistant"; content: string }> = [];

  private policy: PolicyConfig;
  private voiceConfig: VoiceConfig;
  private voiceSession: CascadeVoiceSession;
  private alerts: AlertChannelConfig;
  private server?: http.Server;
  private nodeWss?: WebSocketServer;
  private consoleWss?: WebSocketServer;

  constructor(options: KivoCloudOptions = {}) {
    this.host = options.host ?? "0.0.0.0";
    this.port = options.port ?? Number(process.env.KIVO_CLOUD_PORT ?? 4730);
    this.authToken = options.authToken ?? process.env.KIVO_CLOUD_TOKEN ?? "";
    this.policy = options.initialPolicy ?? createDefaultPolicyConfig("copilot");
    this.voiceConfig = createDefaultVoiceConfig(options.voiceConfig);
    this.voiceSession = new CascadeVoiceSession(this.voiceConfig);
    this.alerts = {
      ntfyUrl: options.alerts?.ntfyUrl ?? process.env.KIVO_NTFY_URL,
      barkUrl: options.alerts?.barkUrl ?? process.env.KIVO_BARK_URL,
      resendApiKey: options.alerts?.resendApiKey ?? process.env.KIVO_RESEND_API_KEY,
      alertEmail: options.alerts?.alertEmail ?? process.env.KIVO_ALERT_EMAIL,
      webhookUrl: options.alerts?.webhookUrl ?? process.env.KIVO_WEBHOOK_URL,
    };
  }

  getAddress(): { host: string; port: number } {
    const addr = this.server?.address();
    if (addr && typeof addr === "object") {
      return { host: this.host === "0.0.0.0" ? "127.0.0.1" : this.host, port: addr.port };
    }
    return { host: this.host, port: this.port };
  }

  getClusterSnapshot() {
    const nodes = [...this.nodes.values()].sort((a, b) => Number(b.online) - Number(a.online));
    return {
      nodes,
      visual: buildAvatarVisualState(nodes),
      offlineQueue: this.offlineQueue.filter((t) => t.status === "queued"),
      majorEvents: this.majorEvents.slice(-30),
      notifications: this.notifications.slice(-20),
      policy: this.policy,
      voiceMode: this.voiceConfig.mode,
      llmProfile: {
        protocol: this.voiceConfig.llm.protocol,
        baseUrl: this.voiceConfig.llm.baseUrl,
        model: this.voiceConfig.llm.model,
        hasKey: Boolean(this.voiceConfig.llm.apiKey),
      },
      alertsConfigured: {
        ntfy: Boolean(this.alerts.ntfyUrl),
        bark: Boolean(this.alerts.barkUrl),
        email: Boolean(this.alerts.resendApiKey && this.alerts.alertEmail),
        webhook: Boolean(this.alerts.webhookUrl),
      },
    };
  }

  buildSpokenClusterSummary(): string {
    const nodes = [...this.nodes.values()];
    if (nodes.length === 0) return "当前还没有在线的本地客户端节点。";
    const online = nodes.filter((n) => n.online);
    const active = nodes
      .flatMap((n) => n.sessions)
      .filter((s) => s.state === "running" || s.state === "thinking");
    const approvals = nodes
      .flatMap((n) => n.pendingApprovals)
      .filter((a) => a.status === "pending");
    const parts = [
      `共登记 ${nodes.length} 台机器，其中 ${online.length} 台在线`,
      `${active.length} 个 Agent 任务正在运行`,
    ];
    if (approvals.length > 0) {
      parts.push(`有 ${approvals.length} 项待审批操作需要你确认`);
    }
    const queuedCount = this.offlineQueue.filter((t) => t.status === "queued").length;
    if (queuedCount > 0) {
      parts.push(`另有 ${queuedCount} 条任务在离线队列等待机器上线`);
    }
    return parts.join("，") + "。";
  }

  private broadcastCluster(): void {
    if (!this.consoleWss) return;
    const payload = JSON.stringify({ type: "cluster_snapshot", ...this.getClusterSnapshot() });
    for (const client of this.consoleWss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  }

  async notifyMajorEvent(subject: string, body: string): Promise<NotificationRecord[]> {
    const now = new Date().toISOString();
    const sent: NotificationRecord[] = [];

    // 1. Self-hosted ntfy (zero big-tech IM dependency)
    if (this.alerts.ntfyUrl) {
      let delivered = false;
      let note = "";
      try {
        const res = await fetch(this.alerts.ntfyUrl, {
          method: "POST",
          headers: { Title: `Kivo: ${subject}`, Priority: "high" },
          body,
        });
        delivered = res.ok;
        note = res.ok ? "Sent via ntfy" : `ntfy HTTP ${res.status}`;
      } catch (err) {
        note = err instanceof Error ? err.message : "ntfy delivery error";
      }
      const rec: NotificationRecord = {
        id: crypto.randomUUID(),
        channel: "ntfy",
        timestamp: now,
        subject,
        body,
        delivered,
        note,
      };
      this.notifications.push(rec);
      sent.push(rec);
    }

    // 2. Self-hosted or cloud Bark (lightweight iOS alert)
    if (this.alerts.barkUrl) {
      let delivered = false;
      let note = "";
      try {
        const endpoint = `${this.alerts.barkUrl.replace(/\/+$/, "")}/${encodeURIComponent(`Kivo · ${subject}`)}/${encodeURIComponent(body.slice(0, 240))}`;
        const res = await fetch(endpoint, { method: "GET" });
        delivered = res.ok;
        note = res.ok ? "Sent via Bark" : `Bark HTTP ${res.status}`;
      } catch (err) {
        note = err instanceof Error ? err.message : "Bark delivery error";
      }
      const rec: NotificationRecord = {
        id: crypto.randomUUID(),
        channel: "bark",
        timestamp: now,
        subject,
        body,
        delivered,
        note,
      };
      this.notifications.push(rec);
      sent.push(rec);
    }

    // 3. Independent Email (Resend / SMTP gateway)
    if (this.policy.escalateToEmail) {
      let delivered = false;
      let note = "Recorded in Kivo alert log (configure Resend API Key + Alert Email to send real emails)";
      if (this.alerts.resendApiKey && this.alerts.alertEmail) {
        try {
          const res = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${this.alerts.resendApiKey}`,
            },
            body: JSON.stringify({
              from: "Kivo Alerts <alerts@kivo.local>",
              to: [this.alerts.alertEmail],
              subject: `[Kivo] ${subject}`,
              text: body,
            }),
          });
          delivered = res.ok;
          note = res.ok ? "Sent via Resend email" : `Resend HTTP ${res.status}`;
        } catch (err) {
          note = err instanceof Error ? err.message : "Email delivery error";
        }
      }
      const rec: NotificationRecord = {
        id: crypto.randomUUID(),
        channel: "email",
        timestamp: now,
        subject,
        body,
        delivered,
        note,
      };
      this.notifications.push(rec);
      sent.push(rec);
    }

    // 4. Optional generic webhook
    if (this.alerts.webhookUrl) {
      let delivered = false;
      let note = "";
      try {
        const res = await fetch(this.alerts.webhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ source: "kivo", subject, body, timestamp: now }),
        });
        delivered = res.ok;
        note = res.ok ? "Delivered to custom webhook" : `Webhook HTTP ${res.status}`;
      } catch (err) {
        note = err instanceof Error ? err.message : "Webhook delivery error";
      }
      const rec: NotificationRecord = {
        id: crypto.randomUUID(),
        channel: "webhook",
        timestamp: now,
        subject,
        body,
        delivered,
        note,
      };
      this.notifications.push(rec);
      sent.push(rec);
    }

    this.broadcastCluster();
    return sent;
  }

  async handleStandaloneChat(message: string): Promise<{ reply: string; protocol: string; model: string }> {
    const context = this.buildSpokenClusterSummary();
    const needsKey = this.voiceConfig.llm.protocol !== "ollama-native";

    if (needsKey && !this.voiceConfig.llm.apiKey) {
      const reply = `${context}\n\n（当前未配置模型 API Key；你可以在「模型与语音」中任选协议并填入自己的 API Key，即可直接让 Kivo 用任意模型和你文字/语音对话。）`;
      this.chatHistory.push({ role: "user", content: message }, { role: "assistant", content: reply });
      return { reply, protocol: this.voiceConfig.llm.protocol, model: this.voiceConfig.llm.model };
    }

    const messages = [
      {
        role: "system" as const,
        content: `你是 Kivo，用户的独立多机多 Agent 控制面总管家。请结合当前实时多机状态简洁、清晰地回答用户问题。\n\n[实时集群状态]\n${context}`,
      },
      ...this.chatHistory.slice(-10),
      { role: "user" as const, content: message },
    ];

    let reply = "";
    for await (const token of streamLlmTokens({
      protocol: this.voiceConfig.llm.protocol,
      baseUrl: this.voiceConfig.llm.baseUrl,
      apiKey: this.voiceConfig.llm.apiKey,
      model: this.voiceConfig.llm.model,
      extraHeaders: this.voiceConfig.llm.extraHeaders,
      messages,
      maxTokens: 600,
    })) {
      reply += token;
    }

    this.chatHistory.push({ role: "user", content: message }, { role: "assistant", content: reply });
    return { reply, protocol: this.voiceConfig.llm.protocol, model: this.voiceConfig.llm.model };
  }

  private resolveTargetNode(request: DispatchTaskRequest): MachineNode | undefined {
    if (request.nodeId) {
      return this.nodes.get(request.nodeId);
    }
    const candidates = [...this.nodes.values()];
    const byTag = request.nodeTag
      ? candidates.filter((n) => n.tags.includes(request.nodeTag!))
      : candidates;

    const onlineSupporting = byTag.find(
      (n) =>
        n.online &&
        n.adapters.some((a) => a.type === request.adapterType && a.installed && a.capabilities.l2Dispatch)
    );
    if (onlineSupporting) return onlineSupporting;

    const anyOnline = byTag.find((n) => n.online);
    return anyOnline ?? byTag[0];
  }

  async dispatchTask(request: DispatchTaskRequest): Promise<DispatchTaskResult> {
    const target = this.resolveTargetNode(request);
    if (!target) {
      return {
        dispatched: false,
        nodeId: request.nodeId ?? "unknown",
        adapterType: request.adapterType,
        message: "No matching machine node registered in cloud cluster",
      };
    }

    const cloudEval = evaluatePolicy(this.policy, {
      nodeId: target.nodeId,
      adapterType: request.adapterType,
      actionClass: "cross_machine",
      workspacePath: request.workspacePath,
      command: request.prompt,
    });

    if (cloudEval.decision === "deny") {
      return {
        dispatched: false,
        nodeId: target.nodeId,
        adapterType: request.adapterType,
        message: `Denied by cloud policy: ${cloudEval.reason}`,
      };
    }

    const taskId = `task-${crypto.randomUUID().slice(0, 8)}`;
    const sock = this.nodeSockets.get(target.nodeId);

    if (!target.online || !sock || sock.readyState !== WebSocket.OPEN) {
      this.offlineQueue.push({
        taskId,
        targetNodeId: target.nodeId,
        request: { ...request, nodeId: target.nodeId },
        createdAt: new Date().toISOString(),
        status: "queued",
      });
      this.broadcastCluster();
      return {
        dispatched: false,
        queued: true,
        nodeId: target.nodeId,
        adapterType: request.adapterType,
        message: `Node "${target.displayName}" is offline; task ${taskId} queued until reconnect`,
      };
    }

    return this.sendDispatchOverSocket(sock, taskId, target.nodeId, request, cloudEval.decision);
  }

  private sendDispatchOverSocket(
    sock: WebSocket,
    taskId: string,
    nodeId: string,
    request: DispatchTaskRequest,
    cloudDecision: "allow" | "require_approval" | "deny"
  ): Promise<DispatchTaskResult> {
    const wire: WireMessage = {
      type: "dispatch_task",
      taskId,
      request: { ...request, nodeId },
      cloudDecision,
    };

    return new Promise<DispatchTaskResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingDispatchResolvers.delete(taskId);
        resolve({
          dispatched: false,
          nodeId,
          adapterType: request.adapterType,
          message: `Timed out waiting for node ${nodeId} dispatch acknowledgement`,
        });
      }, 10_000);

      this.pendingDispatchResolvers.set(taskId, (result) => {
        clearTimeout(timer);
        resolve(result);
      });

      sock.send(JSON.stringify(wire));
    });
  }

  private async flushOfflineQueueForNode(nodeId: string): Promise<void> {
    const sock = this.nodeSockets.get(nodeId);
    if (!sock || sock.readyState !== WebSocket.OPEN) return;

    const queued = this.offlineQueue.filter(
      (item) => item.targetNodeId === nodeId && item.status === "queued"
    );

    for (const item of queued) {
      item.status = "dispatched";
      const cloudEval = evaluatePolicy(this.policy, {
        nodeId,
        adapterType: item.request.adapterType,
        actionClass: "dispatch_task",
        workspacePath: item.request.workspacePath,
        command: item.request.prompt,
      });
      const res = await this.sendDispatchOverSocket(
        sock,
        item.taskId,
        nodeId,
        item.request,
        cloudEval.decision
      );
      if (!res.dispatched && !res.requiresApproval) {
        item.status = "failed";
        item.lastError = res.message;
      }
    }
    this.broadcastCluster();
  }

  private requestNodeRpc(
    nodeId: string,
    adapterType: string,
    sessionId: string,
    method: "session_detail" | "quota" = "session_detail"
  ): Promise<{ result?: unknown; error?: string }> {
    const sock = this.nodeSockets.get(nodeId);
    if (!sock || sock.readyState !== WebSocket.OPEN) {
      return Promise.resolve({ error: `Node ${nodeId} is offline` });
    }
    const requestId = `rpc-${crypto.randomUUID().slice(0, 8)}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingRpc.delete(requestId);
        resolve({ error: "Timed out waiting for node response" });
      }, 8000);
      this.pendingRpc.set(requestId, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      const wire: WireMessage = {
        type: "rpc_request",
        requestId,
        method,
        params: { adapterType, sessionId },
      };
      sock.send(JSON.stringify(wire));
    });
  }

  async start(): Promise<{ host: string; port: number }> {
    this.server = http.createServer(async (req, res) => {
      if (req.method === "OPTIONS") {
        sendJson(res, 204, {});
        return;
      }
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);

      try {
        if (req.method === "GET" && url.pathname === "/api/health") {
          sendJson(res, 200, { ok: true, nodes: this.nodes.size });
          return;
        }

        if (req.method === "GET" && url.pathname === "/api/cluster") {
          sendJson(res, 200, this.getClusterSnapshot());
          return;
        }

        if (req.method === "PUT" && url.pathname === "/api/policy") {
          const body = (await readJsonBody(req)) as Partial<PolicyConfig>;
          this.policy = { ...this.policy, ...body };
          this.broadcastCluster();
          sendJson(res, 200, this.policy);
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/dispatch") {
          const body = (await readJsonBody(req)) as DispatchTaskRequest;
          const result = await this.dispatchTask(body);
          sendJson(
            res,
            result.dispatched || result.queued || result.requiresApproval ? 200 : 403,
            result
          );
          return;
        }

        const aprMatch = url.pathname.match(/^\/api\/approvals\/([^/]+)\/([^/]+)\/resolve$/);
        if (req.method === "POST" && aprMatch) {
          const nodeId = decodeURIComponent(aprMatch[1]);
          const approvalId = decodeURIComponent(aprMatch[2]);
          const body = (await readJsonBody(req)) as {
            allow: boolean;
            resolvedBy?: string;
            reason?: string;
          };
          const sock = this.nodeSockets.get(nodeId);
          if (!sock || sock.readyState !== WebSocket.OPEN) {
            sendJson(res, 409, { error: `Node ${nodeId} is offline` });
            return;
          }
          const wire: WireMessage = {
            type: "approval_response",
            approvalId,
            allow: Boolean(body.allow),
            resolvedBy: body.resolvedBy ?? "cloud-console",
            reason: body.reason,
          };
          sock.send(JSON.stringify(wire));
          sendJson(res, 200, { ok: true, forwarded: true });
          return;
        }

        const nodeQuotaMatch = url.pathname.match(/^\/api\/nodes\/([^/]+)\/quota\/([^/]+)$/);
        if (req.method === "GET" && nodeQuotaMatch) {
          const out = await this.requestNodeRpc(decodeURIComponent(nodeQuotaMatch[1]), decodeURIComponent(nodeQuotaMatch[2]), "", "quota");
          if (out.error) sendJson(res, 502, { error: out.error });
          else if (!out.result) sendJson(res, 404, { error: "Quota not supported" });
          else sendJson(res, 200, out.result);
          return;
        }

        const nodeDetailMatch = url.pathname.match(/^\/api\/nodes\/([^/]+)\/sessions\/([^/]+)\/([^/]+)$/);
        if (req.method === "GET" && nodeDetailMatch) {
          const out = await this.requestNodeRpc(
            decodeURIComponent(nodeDetailMatch[1]),
            decodeURIComponent(nodeDetailMatch[2]),
            decodeURIComponent(nodeDetailMatch[3])
          );
          if (out.error) {
            sendJson(res, 502, { error: out.error });
          } else if (!out.result) {
            sendJson(res, 404, { error: "Session not found" });
          } else {
            sendJson(res, 200, out.result);
          }
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/llm/test") {
          const body = (await readJsonBody(req)) as { llm?: Partial<VoiceConfig["llm"]> };
          const llm = { ...this.voiceConfig.llm, ...(body.llm ?? {}) };
          const started = Date.now();
          try {
            let sample = "";
            let firstTokenMs: number | undefined;
            for await (const token of streamLlmTokens({
              protocol: llm.protocol,
              baseUrl: llm.baseUrl,
              apiKey: llm.apiKey,
              model: llm.model,
              extraHeaders: llm.extraHeaders,
              messages: [{ role: "user", content: "请只回复：连接成功" }],
              maxTokens: 24,
            })) {
              if (firstTokenMs === undefined) firstTokenMs = Date.now() - started;
              sample += token;
              if (sample.length > 60) break;
            }
            sendJson(res, 200, { ok: true, firstTokenMs, totalMs: Date.now() - started, sample });
          } catch (err) {
            sendJson(res, 200, { ok: false, error: err instanceof Error ? err.message : "LLM test failed" });
          }
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/chat") {
          const body = (await readJsonBody(req)) as { message?: string };
          if (!body.message?.trim()) {
            sendJson(res, 400, { error: "message is required" });
            return;
          }
          const result = await this.handleStandaloneChat(body.message.trim());
          sendJson(res, 200, result);
          return;
        }

        if (req.method === "GET" && url.pathname === "/api/alerts/config") {
          sendJson(res, 200, {
            ntfyUrl: this.alerts.ntfyUrl ?? "",
            barkUrl: this.alerts.barkUrl ?? "",
            alertEmail: this.alerts.alertEmail ?? "",
            webhookUrl: this.alerts.webhookUrl ?? "",
            hasResendKey: Boolean(this.alerts.resendApiKey),
          });
          return;
        }

        if (req.method === "PUT" && url.pathname === "/api/alerts/config") {
          const body = (await readJsonBody(req)) as AlertChannelConfig;
          this.alerts = {
            ntfyUrl: body.ntfyUrl !== undefined ? body.ntfyUrl.trim() || undefined : this.alerts.ntfyUrl,
            barkUrl: body.barkUrl !== undefined ? body.barkUrl.trim() || undefined : this.alerts.barkUrl,
            alertEmail:
              body.alertEmail !== undefined ? body.alertEmail.trim() || undefined : this.alerts.alertEmail,
            resendApiKey:
              body.resendApiKey !== undefined && body.resendApiKey.trim()
                ? body.resendApiKey.trim()
                : this.alerts.resendApiKey,
            webhookUrl:
              body.webhookUrl !== undefined ? body.webhookUrl.trim() || undefined : this.alerts.webhookUrl,
          };
          this.broadcastCluster();
          sendJson(res, 200, { ok: true, alertsConfigured: this.getClusterSnapshot().alertsConfigured });
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/alerts/test") {
          const body = (await readJsonBody(req)) as { subject?: string; body?: string };
          const sent = await this.notifyMajorEvent(
            body.subject ?? "Kivo 独立告警通道测试",
            body.body ?? this.buildSpokenClusterSummary()
          );
          sendJson(res, 200, { ok: true, sent });
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/voice/config") {
          const body = (await readJsonBody(req)) as Partial<VoiceConfig>;
          this.voiceConfig = createDefaultVoiceConfig({
            ...this.voiceConfig,
            ...body,
            llm: { ...this.voiceConfig.llm, ...(body.llm ?? {}) },
          });
          this.voiceSession = new CascadeVoiceSession(this.voiceConfig);
          this.broadcastCluster();
          sendJson(res, 200, {
            ok: true,
            mode: this.voiceConfig.mode,
            protocol: this.voiceConfig.llm.protocol,
            model: this.voiceConfig.llm.model,
          });
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/voice/interrupt") {
          const interrupted = this.voiceSession.interrupt();
          sendJson(res, 200, { ok: true, interrupted });
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/voice/turn") {
          const body = (await readJsonBody(req)) as { text?: string };
          const utterance = body.text?.trim();
          if (!utterance) {
            sendJson(res, 400, { error: "text is required" });
            return;
          }
          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
            "Access-Control-Allow-Origin": "*",
          });
          const summary = this.buildSpokenClusterSummary();
          for await (const ev of this.voiceSession.streamTurn(utterance, summary)) {
            res.write(`data: ${JSON.stringify(ev)}\n\n`);
          }
          res.end();
          return;
        }

        sendJson(res, 404, { error: "Not found" });
      } catch (err) {
        sendJson(res, 500, { error: err instanceof Error ? err.message : "Internal error" });
      }
    });

    this.nodeWss = new WebSocketServer({ noServer: true });
    this.consoleWss = new WebSocketServer({ noServer: true });

    this.server.on("upgrade", (req, socket, head) => {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
      if (url.pathname === "/ws/node") {
        this.nodeWss!.handleUpgrade(req, socket, head, (ws) => {
          this.nodeWss!.emit("connection", ws, req);
        });
      } else if (url.pathname === "/ws/console") {
        this.consoleWss!.handleUpgrade(req, socket, head, (ws) => {
          this.consoleWss!.emit("connection", ws, req);
        });
      } else {
        socket.destroy();
      }
    });

    this.consoleWss.on("connection", (ws) => {
      ws.send(JSON.stringify({ type: "cluster_snapshot", ...this.getClusterSnapshot() }));
    });

    this.nodeWss.on("connection", (ws) => {
      let boundNodeId: string | undefined;

      ws.on("message", async (raw) => {
        try {
          const msg = JSON.parse(raw.toString("utf8")) as WireMessage;
          if (msg.type === "hello") {
            if (this.authToken && msg.token !== this.authToken) {
              const errMsg: WireMessage = {
                type: "error",
                code: "UNAUTHORIZED",
                message: "Invalid cloud token",
              };
              ws.send(JSON.stringify(errMsg));
              ws.close();
              return;
            }
            boundNodeId = msg.node.nodeId;
            this.nodeSockets.set(boundNodeId, ws);
            this.nodes.set(boundNodeId, { ...msg.node, online: true });
            this.broadcastCluster();
            await this.flushOfflineQueueForNode(boundNodeId);
          } else if (msg.type === "heartbeat" && boundNodeId) {
            const node = this.nodes.get(boundNodeId);
            if (node) {
              node.online = true;
              node.lastHeartbeatAt = msg.timestamp;
            }
          } else if (msg.type === "state_sync" && boundNodeId) {
            const node = this.nodes.get(boundNodeId);
            if (node) {
              node.online = true;
              node.lastHeartbeatAt = new Date().toISOString();
              node.adapters = msg.adapters;
              node.sessions = msg.sessions;
              node.pendingApprovals = msg.pendingApprovals;
              this.broadcastCluster();
            }
          } else if (msg.type === "event") {
            if (
              msg.event.severity === "critical" ||
              msg.event.kind === "major_event" ||
              msg.event.kind === "approval_requested"
            ) {
              this.majorEvents.push(msg.event);
              if (this.majorEvents.length > 100) this.majorEvents.shift();
              void this.notifyMajorEvent(
                msg.event.title ?? msg.event.kind,
                msg.event.summary ?? JSON.stringify(msg.event.payload ?? {})
              );
            }
            this.broadcastCluster();
          } else if (msg.type === "rpc_response") {
            const resolver = this.pendingRpc.get(msg.requestId);
            if (resolver) {
              this.pendingRpc.delete(msg.requestId);
              resolver({ result: msg.result, error: msg.error });
            }
          } else if (msg.type === "dispatch_result") {
            const resolver = this.pendingDispatchResolvers.get(msg.taskId);
            if (resolver) {
              this.pendingDispatchResolvers.delete(msg.taskId);
              resolver(msg.result);
            }
          }
        } catch {
          // Ignore malformed node frame
        }
      });

      ws.on("close", () => {
        if (boundNodeId) {
          if (this.nodeSockets.get(boundNodeId) === ws) {
            this.nodeSockets.delete(boundNodeId);
          }
          const node = this.nodes.get(boundNodeId);
          if (node) {
            node.online = false;
            this.broadcastCluster();
          }
        }
      });
    });

    await new Promise<void>((resolve) => {
      this.server!.listen(this.port, this.host, () => resolve());
    });
    return this.getAddress();
  }

  async stop(): Promise<void> {
    this.nodeWss?.close();
    this.consoleWss?.close();
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
    }
  }
}
