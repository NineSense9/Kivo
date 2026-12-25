import type { MachineNode } from "./types.js";

// Ignore unrelated foreground CLI sessions observed on the same computer.
export function sessionBlocker(node: MachineNode): string | null {
  if (node.cuaActive) return "等待桌面操作结束并核实回执";
  if (node.pendingApprovals.some((a) => a.status === "pending"))
    return "等待任务审批";
  for (const s of node.sessions) {
    if (s.metadata?.managedByKivo !== true && s.metadata?.source !== "agy-cli")
      continue;
    if(s.metadata?.source==="agy-cli" && s.metadata.turnStartedAt && !s.metadata.endedAt && s.state!=="idle")
      return "等待 Antigravity 退出";
    if (s.state === "paused" && s.metadata?.endedAt) continue;
    if (
      !["done", "error", "idle"].includes(s.state) ||
      (s.activeSubagents ?? 0) > 0
    )
      return "等待 Kivo 任务执行结束";
  }
  return null;
}

// IPC from the resident owner only. No network endpoint can enter maintenance mode.
export function bindUpdateGuard(service: {
  updateBlocker(hold: boolean, allowOfflineCloud?: boolean): string | null;
  releaseUpdate(): void;
}) {
  let timer: NodeJS.Timeout | undefined;
  process.on("message", (m: unknown) => {
    if (
      !m ||
      typeof m !== "object" ||
      !("kind" in m) ||
      m.kind !== "kivo:update" ||
      !("id" in m) ||
      typeof m.id !== "string" ||
      !("mode" in m)
    )
      return;
    if (m.mode === "release") {
      clearTimeout(timer);
      service.releaseUpdate();
      return;
    }
    if (
      m.mode !== "probe" &&
      m.mode !== "hold" &&
      m.mode !== "probe-offline" &&
      m.mode !== "hold-offline"
    )
      return;
    const hold = m.mode === "hold" || m.mode === "hold-offline";
    const allowOfflineCloud = m.mode === "probe-offline" || m.mode === "hold-offline";
    let reason: string | null;
    try {
      reason = service.updateBlocker(hold, allowOfflineCloud);
      if (!reason && hold) {
        clearTimeout(timer);
        timer = setTimeout(() => service.releaseUpdate(), 15000);
        timer.unref();
      }
    } catch {
      reason = "无法确认任务状态";
    }
    process.send?.({ kind: "kivo:update", id: m.id, reason }, () => {});
  });
}
