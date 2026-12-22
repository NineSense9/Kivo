import type { AgentGroup } from "./aggregate";
import type { AgentDiscoveryResult, MachineNode } from "./types";

export function unavailableLabel(a: AgentDiscoveryResult) {
  if (a.codexCliStatus === "pending") return "检测中";
  if (a.codexCliStatus === "failed") return "待重试";
  return "仅监控";
}

export function groupAvailability(hosts: AgentGroup["hosts"]) {
  const online = hosts.filter(h => h.node.online);
  if (!online.length) return hosts.length ? "设备离线" : "未安装";
  if (online.some(h => h.adapter.capabilities.l2Dispatch)) return "可派发";
  if (online.some(h => h.adapter.codexCliStatus === "pending")) return "检测中";
  if (online.some(h => h.adapter.codexCliStatus === "failed")) return "待重试";
  return "仅监控";
}

export function dispatchSummary(hosts: AgentGroup["hosts"], active: number) {
  const enabled = hosts.filter((h) => h.adapter.capabilities.l2Dispatch);
  const online = enabled.filter((h) => h.node.online).length;
  if (!enabled.length) {
    const state = groupAvailability(hosts);
    if (state === "检测中")
      return "正在检测 Codex CLI";
    if (state === "待重试")
      return "检测失败 · 稍后重试";
    if (state === "设备离线") return state;
    return "仅监控 · 不可派发";
  }
  if (!online) return "仅离线排队 · " + enabled.length + " 台";
  const count = online + "/" + hosts.length + " 台";
  return active ? active + " 任务运行中 · 可派发 " + count : "可接单 " + count;
}

export function targetStatus(node: MachineNode | undefined, disk: boolean, selected?: AgentGroup["hosts"][number]) {
  if (!node && selected?.node.online) {
    const label = unavailableLabel(selected.adapter);
    return selected.node.displayName + (label === "检测中" ? " 正在检测 Codex CLI" :
      label === "待重试" ? " 检测失败，稍后自动重试" : " 仅支持监控，请选择其他设备");
  }
  if (!node) return "等待选择支持派发的设备";
  if (node.online) return node.displayName + " 在线 · 本地拒绝优先";
  return disk
    ? "设备离线 · 排队正文将明文保存在主控"
    : "设备离线 · 暂存于主控端内存";
}
