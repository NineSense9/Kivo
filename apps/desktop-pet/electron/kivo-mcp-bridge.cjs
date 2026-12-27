"use strict";
// Optional stdio -> local Kivo HTTP MCP fallback bridge.
// Runs with zero external dependencies using Kivo.exe (ELECTRON_RUN_AS_NODE=1).
const http = require("node:http");
const readline = require("node:readline");

const targetUrlStr = process.argv[2] || process.env.KIVO_MCP_URL || "http://127.0.0.1:4730/mcp";
const bearerToken = process.argv[3] || process.env.KIVO_MCP_TOKEN || "";
const targetUrl = new URL(targetUrlStr);
const agent = new http.Agent({ keepAlive: true, maxSockets: 4 });

function postJsonRpc(lineText) {
  return new Promise((resolve) => {
    const body = Buffer.from(lineText, "utf8");
    const headers = {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": String(body.length),
    };
    if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: Number(targetUrl.port || 4730),
        path: targetUrl.pathname + targetUrl.search,
        method: "POST",
        headers,
        agent,
        timeout: 45_000,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8").trim();
          resolve(res.statusCode === 202 || !text ? null : text);
        });
      },
    );
    req.on("error", (err) => {
      try {
        const parsed = JSON.parse(lineText);
        if (parsed && parsed.id !== undefined) {
          resolve(
            JSON.stringify({
              jsonrpc: "2.0",
              id: parsed.id,
              error: { code: -32000, message: `Kivo 本地控制面未响应: ${err.message}` },
            }),
          );
          return;
        }
      } catch {
        /* ignore */
      }
      resolve(null);
    });
    req.write(body);
    req.end();
  });
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let chain = Promise.resolve();
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  chain = chain.then(async () => {
    const out = await postJsonRpc(trimmed);
    if (out) process.stdout.write(out.replace(/\r?\n/g, "") + "\n");
  });
});
