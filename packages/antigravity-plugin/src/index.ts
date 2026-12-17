#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_URI = "ui://kivo/console.html";
const DAEMON_URL = process.env.KIVO_DAEMON_URL ?? "http://127.0.0.1:4720";
const CLOUD_URL = process.env.KIVO_CLOUD_HTTP_URL ?? "http://127.0.0.1:4730";

function loadConsoleHtml(): string {
  const uiPath = path.resolve(__dirname, "..", "..", "..", "apps", "desktop-pet", "public", "index.html");
  if (fs.existsSync(uiPath)) {
    return fs.readFileSync(uiPath, "utf8");
  }
  return "<!doctype html><html><body><h2>Kivo Control Plane</h2><p>Run npm run dev:daemon on :4720.</p></body></html>";
}

async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(url, init);
  return res.json();
}

const server = new Server(
  { name: "kivo-antigravity-plugin", version: "0.1.0" },
  { capabilities: { tools: {}, resources: {} } }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: "Kivo Control Plane UI",
      description: "Minimalist orb & multi-machine agent orchestrator UI",
      mimeType: "text/html;profile=mcp-app",
      _meta: {
        ui: {
          prefersBorder: false,
          csp: {
            connectDomains: [
              DAEMON_URL,
              DAEMON_URL.replace(/^http/, "ws"),
              CLOUD_URL,
              CLOUD_URL.replace(/^http/, "ws"),
            ],
          },
        },
      },
    },
  ],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
  if (req.params.uri !== APP_URI) {
    throw new Error(`Unknown resource URI: ${req.params.uri}`);
  }
  return {
    contents: [
      {
        uri: APP_URI,
        mimeType: "text/html;profile=mcp-app",
        text: loadConsoleHtml(),
      },
    ],
  };
});

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "kivo_open_console",
      description: "Open Kivo multi-machine AI agent control plane and minimalist orb in Antigravity.",
      inputSchema: { type: "object", properties: {} },
      _meta: {
        ui: { resourceUri: APP_URI },
        "com.google.antigravity/ui": {
          entrypoints: [
            { type: "aux_pane", title: "Kivo", hideFloatingComposer: true },
            { type: "global", title: "Kivo" },
          ],
        },
      },
    },
    {
      name: "kivo_get_state",
      description: "Fetch live status of local and cloud-connected Kivo machines, adapters, sessions, and approvals.",
      inputSchema: {
        type: "object",
        properties: {
          scope: { type: "string", enum: ["local", "cloud"], default: "local" },
        },
      },
    },
    {
      name: "kivo_dispatch_task",
      description: "Dispatch a task to Antigravity, DSH, Codex, or WorkBuddy through Kivo's permission policy engine.",
      inputSchema: {
        type: "object",
        required: ["adapterType", "prompt"],
        properties: {
          nodeId: { type: "string" },
          adapterType: { type: "string" },
          prompt: { type: "string" },
          workspacePath: { type: "string" },
          scope: { type: "string", enum: ["local", "cloud"], default: "local" },
        },
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params;

  if (name === "kivo_open_console") {
    let summary = "Kivo Console opened.";
    try {
      const state = (await fetchJson(`${DAEMON_URL}/api/state`)) as {
        visual?: { onlineNodes: number; activeSessions: number; pendingApprovals: number };
      };
      if (state.visual) {
        summary = `Kivo online: ${state.visual.onlineNodes} node(s), ${state.visual.activeSessions} active session(s), ${state.visual.pendingApprovals} pending approval(s).`;
      }
    } catch {
      summary = "Kivo Console opened (start local daemon via `npm run dev:daemon` on :4720).";
    }
    return {
      content: [{ type: "text", text: summary }],
    };
  }

  if (name === "kivo_get_state") {
    const scope = (args as { scope?: string }).scope === "cloud" ? "cloud" : "local";
    const endpoint = scope === "cloud" ? `${CLOUD_URL}/api/cluster` : `${DAEMON_URL}/api/state`;
    try {
      const data = await fetchJson(endpoint);
      return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
    } catch (err) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Failed to reach Kivo ${scope} endpoint (${endpoint}): ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
      };
    }
  }

  if (name === "kivo_dispatch_task") {
    const typed = args as {
      nodeId?: string;
      adapterType: string;
      prompt: string;
      workspacePath?: string;
      scope?: string;
    };
    const base = typed.scope === "cloud" ? CLOUD_URL : DAEMON_URL;
    try {
      const data = await fetchJson(`${base}/api/dispatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nodeId: typed.nodeId,
          adapterType: typed.adapterType,
          prompt: typed.prompt,
          workspacePath: typed.workspacePath,
          source: "plugin",
        }),
      });
      return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `Dispatch error: ${err instanceof Error ? err.message : String(err)}` }],
      };
    }
  }

  throw new Error(`Unknown tool: ${name}`);
});

const transport = new StdioServerTransport();
await server.connect(transport);
