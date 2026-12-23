import type { PolicyConfig } from "./types";

type SaveStatus = "saved" | "offline" | "auth" | "failed" | "demo";
export interface PolicySaveResult {
  local: SaveStatus;
  cloud: SaveStatus;
}
interface Targets {
  localUrl: string;
  cloudUrl: string;
  cloudHeaders: Record<string, string>;
  localOnline: boolean;
  cloudOnline: boolean;
  confirmTurbo?:boolean;
  modeOnly?:boolean;
  demo: boolean;
}

// Object key order can change on the server. Rule and list order must match.
export function policyKey(value: unknown): string {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]]))
      : v
  );
}

export async function savePolicyTargets(
  policy: PolicyConfig,
  targets: Targets,
  send: typeof fetch = fetch,
): Promise<PolicySaveResult> {
  if (targets.demo) return { local: "demo", cloud: "demo" };
  // A quick switch must not copy this node's allowlist or rules to the controller.
  if (targets.modeOnly && !policy.mode) return {local:"failed",cloud:"failed"};
  const body = JSON.stringify(targets.modeOnly ? {mode:policy.mode} : policy);
  const put = async (url: string, online: boolean, headers: Record<string, string>): Promise<SaveStatus> => {
    if (!online) return "offline";
    try {
      const response = await send(url.replace(/\/+$/, "") + "/api/policy", {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...headers, ...(targets.confirmTurbo?{"X-Kivo-Risk":"confirm-turbo-v1"}:{}) },
        redirect: "error",
        signal: AbortSignal.timeout(8000),
        body,
      });
      if (response.status === 401 || response.status === 403) return "auth";
      if (!response.ok) return "failed";
      const applied = await response.json();
      const matched = targets.modeOnly ? applied?.mode === policy.mode : policyKey(applied) === policyKey(policy);
      return matched ? "saved" : "failed";
    } catch {
      return "failed";
    }
  };
  const [local, cloud] = await Promise.all([
    put(targets.localUrl, targets.localOnline, {}),
    put(targets.cloudUrl, targets.cloudOnline, targets.cloudHeaders),
  ]);
  return { local, cloud };
}
