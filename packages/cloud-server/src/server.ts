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
import { CascadeVoiceSession, createDefaultVoiceConfig } from "@kivo/voice";

export interface NotificationRecord {
  id: string;
  channel: "email" | "im";
  timestamp: string;
  subject: string;
  body: string;
  delivered: boolean;
  note?: string;
}

export interface KivoCloudOptions {
  port?: number;
  host?: string;
  authToken?: string;
  initialPolicy?: PolicyConfig;
  voiceConfig?: Partial<VoiceConfig>;
  resendApiKey?: string;
  alertEmail?: string;
  imWebhookUrl?: string;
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
  private readonly resendApiKey?: string;
  private readonly alertEmail?: string;
  private readonly imWebhookUrl?: string;

  private readonly nodes = new Map<string, MachineNode>();
  private readonly nodeSockets = new Map<string, WebSocket>();
  private readonly offlineQueue: OfflineTask[] = [];
  private readonly majorEvents: AgentEvent[] = [];
  private readonly notifications: NotificationRecord[] = [];
  private readonly pendingDispatchResolvers = new Map<string, (res: DispatchTaskResult) => void>();

  private policy: PolicyConfig;
  private voiceConfig: VoiceConfig;
  private voiceSession: CascadeVoiceSession;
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
    this.resendApiKey = options.resendApiKey ?? process.env.KIVO_RESEND_API_KEY;
    this.alertEmail = options.alertEmail ?? process.env.KIVO_ALERT_EMAIL;
    this.imWebhookUrl = options.imWebhookUrl ?? process.env.KIVO_IM_WEBHOOK_URL;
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
    };
  }

  buildSpokenClusterSummary(): string {
    const nodes = [...this.nodes.values()];
    if (nodes.length === 0) return "当前还没有在线的本地客户端节点。";
    const online = nodes.filter((n) => n.online);
    const active = nodes.flatMap((n) => n.sessions).filter((s) => s.state === "running" || s.state === "thinking");
    const approvals = nodes.flatMap((n) => n.pendingApprovals).filter((a) => a.status === "pending");
    const parts = [
      `共登记 ${nodes.length} 台机器，其中 ${online.length} 台在线`,
      `${active.length} 个 Agent 任务正在运行`,
    ];
    if (approvals.length > 0) {
      parts.push(`有 ${approvals.length} 项待审批操作需要你确认`);
    }
    if (this.offlineQueue.some((t) => t.status === "queued")) {
      const qCount = this.offlineQueue.filter((t) => t.status === "queued").length;
      parts.push(`另有 ${qCount} 条任务在离线队列等待机器上线`);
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

  private async notifyMajorEvent(subject: string, body: string): Promise<void> {
    const now = new Date().toISOString();

    if (this.policy.escalateToEmail) {
      let delivered = false;
      let note = "Logged locally (set KIVO_RESEND_API_KEY + KIVO_ALERT_EMAIL for live email)";
      if (this.resendApiKey && this.alertEmail) {
        try {
          const res = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${this.resendApiKey}`,
            },
            body: JSON.stringify({
              from: "Kivo Alerts <alerts@kivo.local>",
              to: [this.alertEmail],
              subject: `[Kivo] ${subject}`,
              text: body,
            }),
          });
          delivered = res.ok;
          note = res.ok ? "Sent via Resend" : `Resend HTTP ${res.status}`;
        } catch (err) {
          note = err instanceof Error ? err.message : "Email delivery error";
        }
      }
      this.notifications.push({
        id: crypto.randomUUID(),
        channel: "email",
        timestamp: now,
        subject,
        body,
        delivered,
        note,
      });
    }

    if (this.policy.escalateToIm && this.imWebhookUrl) {
      let delivered = false;
      let note = "";
      try {
        const res = await fetch(this.imWebhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ msg_type: "text", content: { text: `[Kivo] ${subject}\n${body}` } }),
        });
        delivered = res.ok;
        note = res.ok ? "Delivered to IM webhook" : `IM HTTP ${res.status}`;
      } catch (err) {
        note = err instanceof Error ? err.message : "IM webhook error";
      }
      this.notifications.push({
        id: crypto.randomUUID(),
        channel: "im",
        timestamp: now,
        subject,
        body,
        delivered,
        note,
      });
    }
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
          sendJson(res, result.dispatched || result.queued || result.requiresApproval ? 200 : 403, result);
          return;
        }

        const aprMatch = url.pathname.match(/^\/api\/approvals\/([^/]+)\/([^/]+)\/resolve$/);
        if (req.method === "POST" && aprMatch) {
          const nodeId = decodeURIComponent(aprMatch[1]);
          const approvalId = decodeURIComponent(aprMatch[2]);
          const body = (await readJsonBody(req)) as { allow: boolean; resolvedBy?: string; reason?: string };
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

        if (req.method === "POST" && url.pathname === "/api/voice/config") {
          const body = (await readJsonBody(req)) as Partial<VoiceConfig>;
          this.voiceConfig = createDefaultVoiceConfig({
            ...this.voiceConfig,
            ...body,
            llm: { ...this.voiceConfig.llm, ...(body.llm ?? {}) },
          });
          this.voiceSession = new CascadeVoiceSession(this.voiceConfig);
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

        const imMatch = url.pathname.match(/^\/api\/webhooks\/im\/([^/]+)$/);
        if (req.method === "POST" && imMatch) {
          const body = (await readJsonBody(req)) as { text?: string };
          const reply = this.buildSpokenClusterSummary();
          sendJson(res, 200, {
            channel: decodeURIComponent(imMatch[1]),
            received: body.text ?? "",
            reply,
          });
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
              const errMsg: WireMessage = { type: "error", code: "UNAUTHORIZED", message: "Invalid cloud token" };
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
            if (msg.event.severity === "critical" || msg.event.kind === "major_event" || msg.event.kind === "approval_requested") {
              this.majorEvents.push(msg.event);
              if (this.majorEvents.length > 100) this.majorEvents.shift();
              void this.notifyMajorEvent(
                msg.event.title ?? msg.event.kind,
                msg.event.summary ?? JSON.stringify(msg.event.payload ?? {})
              );
            }
            this.broadcastCluster();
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
