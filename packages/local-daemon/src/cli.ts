#!/usr/bin/env node
import { bindUpdateGuard } from "@kivo/protocol";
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

  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    setTimeout(() => process.exit(1), 2000).unref();
    await daemon.stop();
    process.exit(0);
  };
  if (process.send && process.env.KIVO_MANAGED === "1") {
    bindUpdateGuard(daemon);
    process.on("message", msg => {
      if (msg === "kivo:stop") void shutdown();
      if (typeof msg === "string" && msg.startsWith("hud:")) daemon.cua.confirmPaint(msg.slice(4));
    });
    process.once("disconnect", shutdown);
    if (!process.connected) await shutdown();
  }
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("[Kivo Daemon] Fatal:", err);
  process.exit(1);
});
