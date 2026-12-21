#!/usr/bin/env node
import { bindUpdateGuard } from "@kivo/protocol";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { KivoCloudServer } from "./server.js";

function resolveUiHtmlPath(): string | false {
  if (process.env.KIVO_SERVE_UI === "false") return false;
  if (process.env.KIVO_UI_HTML && fs.existsSync(process.env.KIVO_UI_HTML)) {
    return process.env.KIVO_UI_HTML;
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "../../../../apps/desktop-pet/public/index.html"),
    path.resolve(process.cwd(), "apps/desktop-pet/public/index.html"),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? false;
}

async function main(): Promise<void> {
  const configFilePath =
    process.env.KIVO_CLOUD_CONFIG === "false"
      ? false
      : process.env.KIVO_CLOUD_CONFIG || path.join(os.homedir(), ".kivo", "cloud-config.json");
  const uiHtmlPath = resolveUiHtmlPath();
  const cloud = new KivoCloudServer({ configFilePath, uiHtmlPath, managed: process.env.KIVO_MANAGED === "1" });
  const addr = await cloud.start();
  console.log(`[Kivo Cloud] Control plane listening on http://${addr.host}:${addr.port}`);
  console.log(`[Kivo Cloud] Node gateway:    ws://${addr.host}:${addr.port}/ws/node`);
  console.log(`[Kivo Cloud] Console stream:  ws://${addr.host}:${addr.port}/ws/console`);
  if (typeof uiHtmlPath === "string") {
    console.log(`[Kivo Cloud] Web Studio UI:   http://${addr.host}:${addr.port}/`);
  }
  if (typeof configFilePath === "string") {
    console.log(`[Kivo Cloud] Config storage:  ${configFilePath}`);
  }

  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    setTimeout(() => process.exit(1), 2000).unref();
    await cloud.stop();
    process.exit(0);
  };
  if (process.send && process.env.KIVO_MANAGED === "1") {
    bindUpdateGuard(cloud);
    process.on("message", msg => { if (msg === "kivo:stop") void shutdown(); });
    process.once("disconnect", shutdown);
    if (!process.connected) await shutdown();
  }
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("[Kivo Cloud] Fatal:", err);
  process.exit(1);
});
