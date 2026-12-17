import type {
  ActionClass,
  PolicyConfig,
  PolicyDecision,
  PolicyEvaluationRequest,
  PolicyEvaluationResult,
} from "./types.js";

const DECISION_STRICTNESS: Record<PolicyDecision, number> = {
  allow: 0,
  require_approval: 1,
  deny: 2,
};

export const DEFAULT_COMMAND_BLACKLIST = [
  "rm -rf /",
  "rm -rf ~",
  "del /f /s /q c:\\",
  "format ",
  "mkfs.",
  "shutdown",
  "git push --force",
  "git push -f",
  "drop database",
];

export function createDefaultPolicyConfig(tier: PolicyConfig["tier"] = "copilot"): PolicyConfig {
  return {
    tier,
    approvalTimeoutSec: 180,
    escalateToIm: true,
    escalateToEmail: true,
    workspaceWhitelist: [],
    commandBlacklist: [...DEFAULT_COMMAND_BLACKLIST],
    rules: [],
  };
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");
}

function isWithinWhitelist(workspacePath: string | undefined, whitelist: string[]): boolean {
  if (whitelist.length === 0) return true;
  if (!workspacePath) return false;
  const target = normalizePath(workspacePath);
  return whitelist.some((allowed) => {
    const normAllowed = normalizePath(allowed);
    return target === normAllowed || target.startsWith(`${normAllowed}/`);
  });
}

function matchesRule(
  req: PolicyEvaluationRequest,
  rule: PolicyConfig["rules"][number]
): boolean {
  if (rule.scopeNode !== "*" && rule.scopeNode !== req.nodeId) return false;
  if (rule.scopeAgent !== "*" && rule.scopeAgent !== req.adapterType) return false;
  if (rule.actionClass !== "*" && rule.actionClass !== req.actionClass) return false;

  if (rule.pathPrefix) {
    if (!req.workspacePath) return false;
    const normTarget = normalizePath(req.workspacePath);
    const normPrefix = normalizePath(rule.pathPrefix);
    if (normTarget !== normPrefix && !normTarget.startsWith(`${normPrefix}/`)) {
      return false;
    }
  }

  if (rule.commandPattern) {
    if (!req.command) return false;
    try {
      const regex = new RegExp(rule.commandPattern, "i");
      if (!regex.test(req.command)) return false;
    } catch {
      if (!req.command.toLowerCase().includes(rule.commandPattern.toLowerCase())) {
        return false;
      }
    }
  }

  return true;
}

const READ_ONLY_ACTIONS = new Set<ActionClass>(["read_status", "read_logs"]);
const SENSITIVE_ACTIONS = new Set<ActionClass>([
  "delete_files",
  "git_push",
  "desktop_cua",
  "cross_machine",
]);

export function evaluatePolicy(
  config: PolicyConfig,
  req: PolicyEvaluationRequest
): PolicyEvaluationResult {
  // 1. Hard command blacklist ALWAYS blocks first.
  if (req.command) {
    const lowerCmd = req.command.toLowerCase();
    for (const blocked of config.commandBlacklist) {
      if (blocked && lowerCmd.includes(blocked.toLowerCase())) {
        return {
          decision: "deny",
          reason: `Command matched blacklisted pattern: "${blocked}"`,
          tierApplied: config.tier,
        };
      }
    }
  }

  // 2. Explicit user-defined rules sorted by descending priority.
  const sortedRules = [...config.rules].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  for (const rule of sortedRules) {
    if (matchesRule(req, rule)) {
      return {
        decision: rule.decision,
        reason: rule.name ? `Matched custom rule: ${rule.name}` : `Matched custom rule: ${rule.id}`,
        matchedRuleId: rule.id,
        tierApplied: config.tier,
      };
    }
  }

  // 3. Read-only actions are always allowed across all tiers.
  if (READ_ONLY_ACTIONS.has(req.actionClass)) {
    return {
      decision: "allow",
      reason: "Read-only observation action allowed",
      tierApplied: config.tier,
    };
  }

  // 4. Tier defaults.
  if (config.tier === "observer") {
    return {
      decision: "deny",
      reason: `Tier "observer" denies mutating action "${req.actionClass}"`,
      tierApplied: config.tier,
    };
  }

  if (config.tier === "copilot") {
    if (SENSITIVE_ACTIONS.has(req.actionClass)) {
      return {
        decision: "require_approval",
        reason: `Tier "copilot" requires approval for sensitive action "${req.actionClass}"`,
        tierApplied: config.tier,
      };
    }
    if (!isWithinWhitelist(req.workspacePath, config.workspaceWhitelist)) {
      return {
        decision: "require_approval",
        reason: `Workspace "${req.workspacePath ?? "<unspecified>"}" is outside configured whitelist`,
        tierApplied: config.tier,
      };
    }
    return {
      decision: "allow",
      reason: `Tier "copilot" allows "${req.actionClass}" within workspace scope`,
      tierApplied: config.tier,
    };
  }

  // Autopilot tier: allow within whitelist (except blacklisted commands already caught above).
  if (!isWithinWhitelist(req.workspacePath, config.workspaceWhitelist)) {
    return {
      decision: "require_approval",
      reason: `Tier "autopilot" requires approval outside whitelisted workspaces`,
      tierApplied: config.tier,
    };
  }

  return {
    decision: "allow",
    reason: `Tier "autopilot" allows "${req.actionClass}"`,
    tierApplied: config.tier,
  };
}

/**
 * Defense-in-depth combiner: the stricter decision between Cloud and Local always wins.
 */
export function mergeLocalAndCloudDecisions(
  cloudDecision: PolicyDecision,
  localDecision: PolicyDecision
): PolicyDecision {
  return DECISION_STRICTNESS[localDecision] >= DECISION_STRICTNESS[cloudDecision]
    ? localDecision
    : cloudDecision;
}
