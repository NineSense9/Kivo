#!/usr/bin/env node
import os from "node:os";
import path from "node:path";
import { KivoCloudServer } from "./server.js";

async function main(): Promise<void> {
  const configFilePath =
    process.env.KIVO_CLOUD_CONFIG === "false"
      ? false
      : process.env.KIVO_CLOUD_CONFIG || path.join(os.homedir(), ".kivo", "cloud-config.json");
  const cloud = new KivoCloudServer({ configFilePath });
  const addr = await cloud.start();
  console.log(`[Kivo Cloud] Control plane listening on http://${addr.host}:${addr.port}`);
  console.log(`[Kivo Cloud] Node gateway:    ws://${addr.host}:${addr.port}/ws/node`);
  console.log(`[Kivo Cloud] Console stream:  ws://${addr.host}:${addr.port}/ws/console`);
  if (typeof configFilePath === "string") {
    console.log(`[Kivo Cloud] Config storage:  ${configFilePath}`);
  }

  const shutdown = async () => {
    await cloud.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("[Kivo Cloud] Fatal:", err);
  process.exit(1);
});
