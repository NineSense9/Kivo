#!/usr/bin/env node
import { createDefaultDaemon } from "./index.js";

async function main(): Promise<void> {
  const daemon = createDefaultDaemon();
  const addr = await daemon.start();
  const snap = daemon.getNodeSnapshot();

  console.log(`[Kivo Daemon] Listening on http://${addr.host}:${addr.port}`);
  console.log(`[Kivo Daemon] Node: ${snap.displayName} (${snap.nodeId})`);
  for (const a of snap.adapters) {
    console.log(
      `  - ${a.displayName}: installed=${a.installed}, running=${a.running}, l2Dispatch=${a.capabilities.l2Dispatch}`
    );
  }
  console.log(`[Kivo Daemon] Discovered ${snap.sessions.length} recent session(s).`);

  const shutdown = async () => {
    await daemon.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("[Kivo Daemon] Fatal:", err);
  process.exit(1);
});
