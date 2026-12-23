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

export function validModeChange(prev:PolicyConfig,next:Partial<PolicyConfig>,confirmed=false) {
  if (!Object.hasOwn(next,"mode")) return true;
  return next.mode==="strict"||next.mode==="smart"||next.mode==="turbo"&&(prev.mode==="turbo"||confirmed);
}

// Only positively identified routine requests may skip review. Explicit commands require approval.
function routine(config:PolicyConfig,req:PolicyEvaluationRequest) {
  const file=req.workspacePath?.replace(/\\/g,"/")||"";
  if (!/^(?:[A-Za-z]:\/|\/[^/])/.test(file)||file.replace(/^[A-Za-z]:/,"").includes(":")||
      file.split("/").some(part=>/[. ]$/.test(part)))return false;
  if (!config.workspaceWhitelist.some(path=>{
    const prefix=path.replace(/\\/g,"/").replace(/\/+$/,"");
    if(!prefix||/^[A-Za-z]:$/.test(prefix))return false;
    return /^[A-Za-z]:/.test(file)?isWithinWhitelist(file,[prefix]):file===prefix||file.startsWith(prefix+"/");
  }))return false;
  if(!["modify_files","cross_machine","dispatch_task"].includes(req.actionClass))return false;
  const text=(req.command||"").normalize("NFKC").trim().toLowerCase();
  if(!text)return req.actionClass==="modify_files";
  if(/传给|传到|传至|发给|寄给|分享|投递|通知|外传|公布|推到|邮件|清除|抹除|擦除|删除|移除|删|清空|清理|覆盖|推送|提交|发布|上传|外发|发送|联网|运行|执行|终端|命令|脚本|共享|授权|权限|安装|下载|移动|销毁|格式化|转发|粘贴|打开|忽略|外部|同步|网络|微信|邮箱|远程|系统|[&|;<>\x60$\\/:]|\.\.|\b(?:rm|del|delete|push|post|send|export|publish|curl|wget|upload|remove|move|exec|run|shell|powershell|cmd|git|http|ssh)\b/i.test(text))return false;
  if(/[，,;；。\n]/.test(text.replace(/[。.]$/,"")))return false;
  return /^(?:请)?(?:生成|整理|读取|查询|查看|汇总|检查|统计|复制|修改|写入|更新|新增|分析|总结|根据|copy\b|read\b|write\b|summarize\b|create\b)/i.test(text);
}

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
      if(config.mode && rule.decision==="allow")continue;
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

  if(config.mode) {
    const allow=config.mode==="turbo" || (config.mode==="smart" && routine(config,req));
    return {decision:allow?"allow":"require_approval",tierApplied:config.tier,
      reason:allow?"当前模式允许，本次操作留痕":config.mode==="strict"?"严格模式逐项批准":"目录或操作需要人工确认"};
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
