import type { DeliverySuggestion } from "./pilotPlan";
import { useState } from "react";
import type { AgentGroup } from "./aggregate";
import type { AgentSessionSnapshot } from "./types";

export type StudioProps = { groups: AgentGroup[]; navigate: (path: string) => void };
export type Note = { category?:string; id: string; title: string; body: string; star?: boolean };
export type Addon = {
  name: string;
  description: string;
  kind: "Skill" | "插件";
  actions: { title: string; body: string }[];
  agents: string[];
};
export type Project = { name: string; node: string; agent: string; dir: string; origin: string };
export const sessionRoute = (s: AgentSessionSnapshot) =>
  "/agent/" +
  encodeURIComponent(s.adapterType) +
  "?" +
  new URLSearchParams({ node: s.nodeId, session: s.nodeId + ":" + s.sessionId });
export function stored<T>(key: string): T[] {
  try {
    const arr = JSON.parse(localStorage.getItem("kivo.desk." + key) || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}
export function useLibrary<T>(key: string) {
  const [items, set] = useState(() => stored<T>(key));
  const [error, fail] = useState("");
  function save(next: T[]) {
    try {
      localStorage.setItem("kivo.desk." + key, JSON.stringify(next));
      set(next);
      fail("");
      return true;
    } catch {
      fail("本机存储不可用或空间不足，修改未保存。");
      return false;
    }
  }
  return { items, save, error };
}
export function saveFile(name: string, data: string, type = "application/json") {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
export function parseAddon(name: string, raw: string): Addon {
  if (raw.length > 128000 || raw.includes("\0")) throw Error("请使用 128 KB 内的文本文件");
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (name.toLowerCase() === "skill.md") {
    const match = /^---\n([\s\S]*?)\n---\s*\n([\s\S]+)$/.exec(text);
    const field = (k: string) =>
      match?.[1]
        .split("\n")
        .find((l) => l.startsWith(k + ":"))
        ?.slice(k.length + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
    const title = field("name"),
      description = field("description");
    if (!title || title.length > 80 || !description || !match?.[2].trim())
      throw Error("SKILL.md 需要 name、description 和指令正文");
    return {
      name: title,
      kind: "Skill",
      description: description.slice(0, 300),
      actions: [{ title, body: match[2].trim() }],
      agents: [],
    };
  }
  if (!name.endsWith(".json")) throw Error("仅支持 SKILL.md 和 Kivo 指令插件 JSON");
  const v = JSON.parse(text);
  const valid = (s: unknown, n: number) => typeof s === "string" && s.trim() && s.length <= n;
  if (
    !valid(v?.name, 80) ||
    !Array.isArray(v?.prompts) ||
    !v.prompts.length ||
    v.prompts.length > 24 ||
    !v.prompts.every((p: Note) => valid(p?.title, 80) && valid(p?.body, 64000)) ||
    Object.keys(v).some((k) => !["name", "description", "prompts"].includes(k))
  )
    throw Error("请选择符合示例格式的指令插件");
  return {
    name: v.name.trim(),
    kind: "插件",
    description: String(v.description || "").slice(0, 300),
    actions: v.prompts.map((p: Note) => ({ title: p.title, body: p.body })),
    agents: [],
  };
}
export type HandoffDraftMeta = {
  sourceNodeId?: string;
  sourceNodeName: string;
  sourceAdapter: string;
  sessionId: string;
  repoBasename?: string;
  cached?: boolean;
  cachedAt?: string;
  sourceOffline?: boolean;
  git?: {
    isGitRepo: boolean;
    remoteUrl?: string;
    branch?: string;
    commit?: string;
    dirtyFiles: string[];
    dirtyCount: number;
  } | null;
};
// Transient handoff only. No prompt, path or task data in the URL or browser history.
export type Draft = {
  lean?: boolean;
  utf8?: boolean;
  body: string;
  agent?: string;
  node?: string;
  dir?: string;
  label?: string;
  origin?: string;
  delivery?: DeliverySuggestion;
  handoff?: HandoffDraftMeta;
};
const drafts = new Map<string, Draft>();
export function transfer(navigate: StudioProps["navigate"], route: string, draft: Draft) {
  const id = crypto.randomUUID();
  drafts.clear();
  drafts.set(id, draft);
  navigate("/" + route + "?draft=" + id);
}
export function getDraft() {
  const key = new URLSearchParams(location.hash.split("?")[1]).get("draft");
  return key ? drafts.get(key) : undefined;
}
export function clearDraft() {
  drafts.clear();
}
export function directoryValid(dir: string, platform: string) {
  if (!dir || dir.trim() !== dir || /[\0\r\n]/.test(dir) || dir.split(/[\\/]/).includes("..")) return false;
  return platform === "win32" ? /^[A-Za-z]:[\\/]/.test(dir) : dir.startsWith("/");
}
