import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  AgentAdapter,
  AgentDiscoveryResult,
  AgentSessionSnapshot,
  AgentState,
  DispatchTaskRequest,
} from "@kivo/protocol";

export interface AntigravityAdapterOptions {
  appDataDir?: string;
  lsAddress?: string;
  csrfToken?: string;
  projectId?: string;
  maxSessions?: number;
}

interface AgyConversationWire {
  id?: string;
  conversationId?: string;
  title?: string;
  state?: {
    summary?: string;
    runState?: string;
    status?: string;
    updateTime?: string;
  };
  updatedAt?: string;
  createdAt?: string;
}

export class AntigravityAdapter implements AgentAdapter {
  readonly type = "antigravity" as const;
  readonly displayName = "Antigravity";
  private readonly appDataDir: string;
  private readonly maxSessions: number;
  private readonly opts: AntigravityAdapterOptions;

  constructor(options: AntigravityAdapterOptions = {}) {
    this.opts = options;
    this.appDataDir =
      options.appDataDir ??
      process.env.ANTIGRAVITY_APP_DATA_DIR ??
      path.join(os.homedir(), ".gemini", "antigravity");
    this.maxSessions = options.maxSessions ?? 15;
  }

  private getLsConfig(): { address?: string; csrfToken?: string; projectId?: string } {
    return {
      address: this.opts.lsAddress ?? process.env.ANTIGRAVITY_LS_ADDRESS,
      csrfToken: this.opts.csrfToken ?? process.env.ANTIGRAVITY_CSRF_TOKEN,
      projectId: this.opts.projectId ?? process.env.ANTIGRAVITY_PROJECT_ID,
    };
  }

  private getCliPath(): string | undefined {
    const candidates = [
      process.env.LOCALAPPDATA
        ? path.join(process.env.LOCALAPPDATA, "agy", "bin", "agy.exe")
        : undefined,
      path.join(os.homedir(), ".local", "bin", "agy"),
    ].filter((v): v is string => Boolean(v));

    return candidates.find((p) => fs.existsSync(p));
  }

  async discover(): Promise<AgentDiscoveryResult> {
    const brainDir = path.join(this.appDataDir, "brain");
    const hasDir = fs.existsSync(this.appDataDir);
    const hasBrain = fs.existsSync(brainDir);
    const cliPath = this.getCliPath();
    const { address, csrfToken } = this.getLsConfig();
    const hasLsApi = Boolean(address && csrfToken);

    let lsReachable = false;
    if (hasLsApi) {
      try {
        const res = await this.callConversationService("ListConversations", { pageSize: 1 });
        lsReachable = res !== null;
      } catch {
        lsReachable = false;
      }
    }

    const installed = hasDir || Boolean(cliPath) || lsReachable;
    const running = lsReachable || (hasBrain && (await this.hasRecentBrainActivity(brainDir, 120_000)));

    return {
      type: this.type,
      displayName: this.displayName,
      installed,
      running,
      version: process.env.ANTIGRAVITY_LS_VERSION,
      installPath: cliPath,
      dataDir: hasDir ? this.appDataDir : undefined,
      capabilities: {
        l1Watch: installed,
        l2Dispatch: lsReachable,
        l2Approve: false,
        l2Abort: false,
        l2FocusWindow: false,
      },
      notes: lsReachable
        ? "Connected to local Antigravity ConversationService"
        : "Using local brain directory observer (set ANTIGRAVITY_LS_ADDRESS + ANTIGRAVITY_CSRF_TOKEN for live dispatch)",
    };
  }

  async listSessions(nodeId: string): Promise<AgentSessionSnapshot[]> {
    const { address, csrfToken } = this.getLsConfig();
    if (address && csrfToken) {
      const apiResult = await this.callConversationService<{ conversations?: AgyConversationWire[] }>(
        "ListConversations",
        { pageSize: this.maxSessions, includeArchived: false }
      );
      if (apiResult?.conversations) {
        return apiResult.conversations.map((conv) => this.mapConversation(nodeId, conv));
      }
    }

    return this.scanBrainDir(nodeId);
  }

  async dispatchTask(req: DispatchTaskRequest): Promise<{ sessionId: string; message?: string }> {
    const { address, csrfToken, projectId } = this.getLsConfig();
    if (!address || !csrfToken) {
      throw new Error(
        "Antigravity live dispatch requires ANTIGRAVITY_LS_ADDRESS and ANTIGRAVITY_CSRF_TOKEN"
      );
    }

    const payload: Record<string, unknown> = {
      title: req.title ?? req.prompt.slice(0, 48),
      model: req.model ?? "flash",
      tags: ["kivo"],
      prompt: [{ text: req.prompt }],
    };
    if (projectId) {
      payload.projectId = projectId;
    }

    const res = await this.callConversationService<{ conversation?: AgyConversationWire }>(
      "CreateConversation",
      payload
    );
    const id = res?.conversation?.id ?? res?.conversation?.conversationId;
    if (!id) {
      throw new Error("Antigravity CreateConversation did not return a conversation ID");
    }

    return {
      sessionId: id,
      message: "Dispatched new conversation to local Antigravity ConversationService",
    };
  }

  private async callConversationService<T = Record<string, unknown>>(
    method: string,
    body: Record<string, unknown>
  ): Promise<T | null> {
    const { address, csrfToken } = this.getLsConfig();
    if (!address || !csrfToken) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const response = await fetch(
        `http://${address}/product.v1.ConversationService/${method}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Connect-Protocol-Version": "1",
            "x-antigravity-csrf-token": csrfToken,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        }
      );
      if (!response.ok) return null;
      return (await response.json()) as T;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private mapConversation(nodeId: string, conv: AgyConversationWire): AgentSessionSnapshot {
    const rawState = (conv.state?.runState ?? conv.state?.status ?? "")
      .toUpperCase()
      .replace(/^CONVERSATION_/, "")
      .replace(/^RUN_STATE_/, "");

    let state: AgentState = "idle";
    if (rawState === "RUNNING" || rawState === "STREAMING" || rawState === "ACTIVE") {
      state = "running";
    } else if (rawState.includes("WAIT") || rawState.includes("APPROVAL") || rawState.includes("INPUT")) {
      state = "waiting_approval";
    } else if (rawState.includes("ERR") || rawState.includes("FAIL")) {
      state = "error";
    } else if (rawState === "PAUSED" || rawState === "CANCELLED") {
      state = "paused";
    }

    const id = conv.id ?? conv.conversationId ?? "unknown";
    return {
      sessionId: id,
      nodeId,
      adapterType: this.type,
      title: conv.title || conv.state?.summary || `Conversation ${id.slice(0, 8)}`,
      state,
      summary: conv.state?.summary,
      updatedAt: conv.state?.updateTime ?? conv.updatedAt ?? new Date().toISOString(),
      startedAt: conv.createdAt,
    };
  }

  private async hasRecentBrainActivity(brainDir: string, withinMs: number): Promise<boolean> {
    try {
      const entries = await fsp.readdir(brainDir, { withFileTypes: true });
      const now = Date.now();
      for (const entry of entries.slice(0, 50)) {
        if (!entry.isDirectory()) continue;
        const st = await fsp.stat(path.join(brainDir, entry.name));
        if (now - st.mtimeMs <= withinMs) return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  private async scanBrainDir(nodeId: string): Promise<AgentSessionSnapshot[]> {
    const brainDir = path.join(this.appDataDir, "brain");
    if (!fs.existsSync(brainDir)) return [];

    try {
      const entries = await fsp.readdir(brainDir, { withFileTypes: true });
      const stats = await Promise.all(
        entries
          .filter((e) => e.isDirectory() && !e.name.startsWith("."))
          .map(async (e) => {
            const fullPath = path.join(brainDir, e.name);
            const st = await fsp.stat(fullPath);
            return { id: e.name, mtimeMs: st.mtimeMs, fullPath };
          })
      );

      stats.sort((a, b) => b.mtimeMs - a.mtimeMs);
      const recent = stats.slice(0, this.maxSessions);
      const now = Date.now();

      return recent.map((item) => {
        const ageMs = now - item.mtimeMs;
        const state: AgentState = ageMs < 90_000 ? "running" : "idle";
        return {
          sessionId: item.id,
          nodeId,
          adapterType: this.type,
          title: `Antigravity ${item.id.slice(0, 8)}`,
          state,
          updatedAt: new Date(item.mtimeMs).toISOString(),
          metadata: { source: "brain-dir" },
        };
      });
    } catch {
      return [];
    }
  }
}
