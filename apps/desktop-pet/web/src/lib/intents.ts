const token = /\{\{\s*([\p{L}_][\p{L}\p{N}_ -]{0,39}?)\s*\}\}/gu;
export const fields = (s: string) => Array.from(new Set(Array.from(s.matchAll(token), (m) => m[1])));
export function fill(s: string, data: Map<string, string>) {
  if (fields(s).some((f) => !data.get(f)?.trim())) return null;
  return s.replace(token, (_, k: string) => data.get(k)!);
}
const pages = new Map([
  ["会话库", "sessions"],
  ["本机历史", "sessions/local"],
  ["历史会话", "sessions/local"],
  ["提示词库", "prompts"],
  ["审批中心", "approvals"],
  ["待审批", "approvals"],
  ["设备中心", "devices"],
  ["调度中心", "pilot"],
  ["Kivo 调度", "pilot"],
  ["用量分析", "usage"],
  ["账号与额度", "accounts"],
  ["偏好设置", "settings"],
  ["工作室总览", ""],
]);
export type Shortcut = { page: string } | { name: string; body: string } | { invalid: true };
export function shortcut(s: string): Shortcut | null {
  const text = s.trim().replace(/^(?:请)?(?:帮我)?\s*/, "");
  const match = /^(?:打开|进入|去|看看|切换到)\s*(.+?)[。！!，,？?]?$/u.exec(text);
  if (match && pages.has(match[1])) return { page: pages.get(match[1])! };
  if (!text.startsWith("派给")) return null;
  const draft = /^派给\s*([^：:\n]{1,40})[：:]([\s\S]+)$/.exec(text);
  if (!draft?.[1].trim() || !draft[2].trim()) return { invalid: true };
  return { name: draft[1].trim(), body: draft[2].trim() };
}
export function projectMatch<T extends { name: string; origin: string }>(
  projects: T[],
  origin: string,
  name: string,
): T | undefined {
  const exact = projects.filter((x) => x.origin === origin && x.name === name);
  return exact.length === 1 ? exact[0] : undefined;
}
