import { projectMatch, shortcut } from "./intents";
import { stored, directoryValid, type Project, type Draft } from "./studio";
import type { KivoSettings } from "./settings";
import type { MachineNode } from "./types";

type Context = {
  settings: KivoSettings;
  nodes: MachineNode[];
  isDemo: boolean;
  pairedDevices: Array<{ nodeId: string; status: string }>;
  updateSettings: (patch: Partial<KivoSettings>) => void;
};
export type LocalAnswer = { text: string; page?: string; draft?: Draft; label?: string };
export function originFor(c: Context) {
  return JSON.stringify([c.isDemo ? "demo" : "live", c.settings.cloudUrl, c.settings.localUrl]);
}
export function validProject(p: Project, c: Context) {
  const n = c.nodes.find((n) => n.nodeId === p.node && n.online);
  return (
    !!n &&
    p.origin === originFor(c) &&
    !c.pairedDevices.some((x) => x.nodeId === n.nodeId && x.status === "revoked") &&
    !c.settings.hiddenAgents.includes(p.agent) &&
    n.adapters.some(
      (a) =>
        a.type === p.agent &&
        a.installed &&
        a.capabilities.l2Dispatch &&
        a.capabilities.workspaceDispatch !== false,
    ) &&
    directoryValid(p.dir, n.osPlatform)
  );
}
export const currentProjects = (c: Context) =>
  stored<Project>("projects").filter(
    (p) => p && typeof p.name === "string" && typeof p.dir === "string" && p.origin === originFor(c),
  );
export function localAction(text: string, c: Context): LocalAnswer | null {
  const t = text.trim().replace(/[。！？?!]+$/u, "");
  if (/^(请)?(帮我)?(汇总当前状态|现在谁在工作|谁在干活|现在谁在干活|查看工作状态)$/.test(t)) {
    const active = c.nodes.filter((n) => n.online);
    const jobs = active.flatMap((n) =>
      n.sessions
        .filter(
          (s) =>
            ["running", "thinking"].includes(s.state) && !c.settings.hiddenAgents.includes(s.adapterType),
        )
        .map((s) => n.displayName + " · " + s.title),
    );
    return {
      text:
        active.length +
        " 台设备在线，" +
        jobs.length +
        " 个会话在运行。" +
        (jobs.length ? "\n\n" + jobs.slice(0, 8).join("\n") : ""),
    };
  }
  if (/^(开启|关闭)(紧凑模式|减少动态效果)$/.test(t)) {
    const enabled = t.startsWith("开启");
    c.updateSettings(t.includes("紧凑") ? { compact: enabled } : { reduced: enabled });
    return { text: "已" + t + "。" };
  }
  const action = shortcut(text);
  if (!action) return null;
  if ("page" in action) return { page: action.page, text: "已打开对应页面。" };
  if ("invalid" in action) return { text: "请用「派给 项目名：任务内容」创建草稿。没有发送任务。" };
  const project = projectMatch(currentProjects(c), originFor(c), action.name);
  if (!project) return { text: "找不到唯一匹配的常用项目。请在 Kivo 调度中检查名称，没有发送任务。" };
  if (!validProject(project, c))
    return { text: "项目对应的设备或 Agent 当前不可用。已保留原目标，没有发送任务。" };
  const host = c.nodes.find((x) => x.nodeId === project.node)!;
  return {
    text: "任务待核对，尚未发送。",
    label: host.displayName,
    draft: {
      agent: project.agent,
      node: project.node,
      dir: project.dir,
      label: project.name,
      body: action.body,
      origin: project.origin,
    },
  };
}
