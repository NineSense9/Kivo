import type { AgentGroup } from "./aggregate";
import type { MachineNode } from "./types";

export function dispatchSummary(hosts: AgentGroup["hosts"], active: number) {
  const enabled = hosts.filter((h) => h.adapter.capabilities.l2Dispatch);
  const online = enabled.filter((h) => h.node.online).length;
  if (!enabled.length) {
    if (hosts.some((h) => h.adapter.codexCliStatus === "pending"))
      return "正在检测 Codex CLI";
    if (hosts.some((h) => h.adapter.codexCliStatus === "failed"))
      return "检测失败 · 稍后重试";
    return "仅监控 · 不可派发";
  }
  if (!online) return "仅离线排队 · " + enabled.length + " 台";
  const count = online + "/" + hosts.length + " 台";
  return active ? active + " 任务运行中 · 可派发 " + count : "可接单 " + count;
}

export function targetStatus(node: MachineNode | undefined, disk: boolean) {
  if (!node) return "等待选择支持派发的设备";
  if (node.online) return node.displayName + " 在线 · 本地拒绝优先";
  return disk
    ? "设备离线 · 排队正文将明文保存在主控"
    : "设备离线 · 暂存于主控端内存";
}
