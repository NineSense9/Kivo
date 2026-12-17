#!/usr/bin/env node
import { KivoCloudServer } from "./server.js";

async function main(): Promise<void> {
  const cloud = new KivoCloudServer();
  const addr = await cloud.start();
  console.log(`[Kivo Cloud] Control plane listening on http://${addr.host}:${addr.port}`);
  console.log(`[Kivo Cloud] Node gateway:    ws://${addr.host}:${addr.port}/ws/node`);
  console.log(`[Kivo Cloud] Console stream:  ws://${addr.host}:${addr.port}/ws/console`);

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
