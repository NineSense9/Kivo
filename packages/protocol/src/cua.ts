import { sanitizeMemory } from "./memory.js";

export type CuaRouteTier = "api_cli_mcp" | "uia_native" | "browser_dom" | "vision_fallback";

export type CuaRiskLevel = "observe" | "reversible" | "irreversible_commit";

export interface CuaBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CuaWindowInfo {
  hwnd: string;
  pid: number;
  processName: string;
  title: string;
  bounds: CuaBounds;
  isForeground: boolean;
  isMinimized: boolean;
}

export interface CuaWindowListResult {
  nodeId?: string;
  desktopLocked: boolean;
  capturedAt: string;
  windows: CuaWindowInfo[];
  error?: string;
}

export interface CuaControlNode {
  refId: string;
  runtimeId?: string;
  controlType: string;
  name: string;
  automationId?: string;
  className?: string;
  bounds: CuaBounds;
  relativeCenter?: { rx: number; ry: number };
  enabled: boolean;
  focused: boolean;
  isPassword?: boolean;
  valuePreview?: string;
  patterns: string[];
  depth: number;
}

export interface CuaTreeSnapshot {
  snapshotId?: string;
  hwnd: string;
  pid: number;
  processName: string;
  title: string;
  windowBounds?: CuaBounds;
  desktopLocked: boolean;
  capturedAt: string;
  totalNodes: number;
  redactedPasswords: number;
  sampleTruncated?: boolean;
  writableControls?: number;
  recommendedTier?: "l1_background" | "l2_foreground";
  controls: CuaControlNode[];
  imageBase64?: string;
  imageMime?: string;
  imageWidth?: number;
  imageHeight?: number;
  capturedViaPrintWindow?: boolean;
  /** Visual delta telemetry against previous frame of the same window (16x16 grid diff) */
  frameChangedRatio?: number;
  frameStatic?: boolean;
  dirtyRegion?: { rx: number; ry: number; rw: number; rh: number };
  roiImageBase64?: string;
  roiImageMime?: string;
  gridOverlayDrawn?: boolean;
  elapsedMs?: number;
  error?: string;
}

export type CuaActionKind =
  | "focus"
  | "show_background"
  | "read_text"
  | "scroll"
  | "scroll_point"
  | "invoke"
  | "click_control"
  | "click_point"
  | "double_click_point"
  | "right_click_point"
  | "click_and_type"
  | "set_value"
  | "type_text"
  | "send_keys"
  | "attach_file";

export type CuaInputTier = "auto" | "l1_background" | "l2_foreground";

export interface CuaActionStep {
  stepId: string;
  kind: CuaActionKind;
  label: string;
  /** Short snapshot reference ID (e.g. "c-3") or exact Windows UIA RuntimeId (e.g. "42/131586/4") */
  targetRefId?: string;
  targetRuntimeId?: string;
  /** Target UIA control matcher (prefer refId, automationId, or name) */
  targetName?: string;
  targetAutomationId?: string;
  targetControlType?: string;
  /** Snapshot epoch ID to reject stale coordinate clicks if window resized */
  snapshotId?: string;
  /** Window-relative normalized thousandths (0..999) or screenshot pixel coordinates */
  rx?: number;
  ry?: number;
  x?: number;
  y?: number;
  relative?: boolean;
  /** Execution channel: L1 background UIA/Win32 (default) vs L2 explicitly-authorized foreground SendInput */
  inputTier?: CuaInputTier;
  allowForegroundInput?: boolean;
  /** When using click_and_type, select-all & clear the focused field before typing */
  clearFirst?: boolean;
  /** Keep false by default; legacy field rejected by CuaBridge in favor of explicit allowForegroundInput */
  useSystemInput?: boolean;
  /** For controlled native readback. Never returned in the receipt. */
  expectedValue?: string;
  /** Draft text, file path, key chord, or scroll direction ("up" | "down" | "pageUp" | "pageDown") */
  value?: string;
  /** Explicit override forcing the irreversible commit gate before executing this step */
  irreversible?: boolean;
  /** Optional delay after action for UI settling (ms, bounded 0..2000) */
  settleMs?: number;
}

export interface CuaWindowGrant {
  grantId: string;
  nodeId: string;
  hwnd: string;
  pid: number;
  processName: string;
  title: string;
  allowedMaxRisk: CuaRiskLevel;
  maxSteps: number;
  stepsUsed: number;
  createdAt: string;
  expiresAt: string;
  revoked: boolean;
}

export interface CuaStepReceipt {
  stepId: string;
  kind: CuaActionKind;
  label: string;
  risk: CuaRiskLevel;
  status: "done" | "waiting_commit_approval" | "skipped" | "failed" | "stopped";
  startedAt: string;
  endedAt?: string;
  changed?: boolean;
  windowIdentityValid?: boolean;
  summary: string;
  errorCode?: string;
}

export type CuaRunState =
  | "running"
  | "waiting_commit_approval"
  | "completed"
  | "stopped"
  | "failed";

export interface CuaRunSnapshot {
  runId: string;
  nodeId: string;
  templateId?: string;
  autonomous?: boolean;
  goal?: string;
  title: string;
  activeStepLabel?: string;
  route: CuaRouteTier;
  state: CuaRunState;
  grant: CuaWindowGrant;
  steps: CuaActionStep[];
  receipts: CuaStepReceipt[];
  currentStepIndex: number;
  approvalId?: string;
  pendingCommitStep?: {
    phase?: "start" | "commit";
    stepId: string;
    label: string;
    targetName?: string;
    kind: CuaActionKind;
    reason: string;
  };
  createdAt: string;
  updatedAt: string;
  endedAt?: string;
  stopReason?: string;
}

export interface CuaHudSnapshot {
  paintId?: string;
  windowBounds?: CuaBounds;
  active: boolean;
  nodeId: string;
  runId?: string;
  state?: CuaRunState;
  windowTitle?: string;
  processName?: string;
  goalOrTitle?: string;
  stepLabel?: string;
  stepNumber?: number;
  pendingCommit?: {
    phase?: "start" | "commit";
    approvalId: string;
    label: string;
    targetName?: string;
    reason: string;
  };
}

export interface CuaWorkflowTemplate {
  id: string;
  name: string;
  tagline: string;
  route: CuaRouteTier;
  windowHintPatterns: string[];
  requiresDraftText?: boolean;
  supportsAttachment?: boolean;
  hasIrreversibleCommit: boolean;
}

export const CUA_WORKFLOW_TEMPLATES: CuaWorkflowTemplate[] = [
  {
    id: "wechat-file-transfer",
    name: "微信文件传输助手",
    tagline: "定位微信「文件传输助手」→ 自动预填文字草稿 → 在「发送」前停住等待人工确认",
    route: "uia_native",
    windowHintPatterns: ["微信", "wechat", "weixin"],
    requiresDraftText: true,
    supportsAttachment: false,
    hasIrreversibleCommit: true,
  },
  {
    id: "creator-publish-gate",
    name: "跨软件作品发布双闸口",
    tagline: "适用于视频号 / 小红书 / B站 / 公众号等桌面或网页发布端：自动填标题正文草稿，发布前强制二次确认",
    route: "browser_dom",
    windowHintPatterns: ["创作", "发布", "bilibili", "小红书", "视频号", "公众号", "chrome", "edge"],
    requiresDraftText: true,
    supportsAttachment: false,
    hasIrreversibleCommit: true,
  },
  {
    id: "desktop-draft-fill",
    name: "通用桌面窗口草稿预填",
    tagline: "绑定任意已授权 Windows 窗口，经 UIA 定位编辑区自动填入草稿内容，不触发外部提交",
    route: "uia_native",
    windowHintPatterns: ["记事本", "notepad", "word", "wps", "obsidian", "typora"],
    requiresDraftText: true,
    supportsAttachment: false,
    hasIrreversibleCommit: false,
  },
  {
    id: "gui-error-locator",
    name: "GUI 报错与日志只读定位",
    tagline: "仅执行窗口聚焦、控件文本读取与滚动定位，零写入、零点击，适合纯图形界面工具排查",
    route: "uia_native",
    windowHintPatterns: [],
    requiresDraftText: false,
    supportsAttachment: false,
    hasIrreversibleCommit: false,
  },
];

// --- Hybrid Route Classifier ---

const CLI_API_INTENT_RE =
  /(?:跑测试|运行测试|编译|打包|git\s|构建|拉取文件|取回文件|查代码|改代码|重构|npm\s|pytest|cargo\s)/i;
const BROWSER_PROCESS_RE = /^(?:chrome|msedge|firefox|brave|arc|opera|browser)(?:\.exe)?$/i;
const CANVAS_GAME_PROCESS_RE = /^(?:unity|unreal|photoshop|blender|figma|gameviewer)(?:\.exe)?$/i;
const SELF_DRAWN_L2_PROCESS_RE = /^(?:weixin|wechat|qq|telegram|dingtalk|feishu|lark|discord|unity|unreal|photoshop|blender|figma|gameviewer)(?:\.exe)?$/i;

export function shouldUseForegroundL2(
  targetWindow?: Pick<CuaWindowInfo, "processName" | "title">,
  writableControls?: number,
  controlCount?: number,
): boolean {
  const proc = targetWindow?.processName ?? "";
  if (SELF_DRAWN_L2_PROCESS_RE.test(proc)) return true;
  if (typeof writableControls === "number" && writableControls === 0) return true;
  if (typeof controlCount === "number" && controlCount <= 3) return true;
  return false;
}

export interface CuaRouteRecommendation {
  tier: CuaRouteTier;
  reason: string;
  preferNonGui: boolean;
}

/**
 * Hybrid Action Router:
 * Prefer deterministic API/CLI/Agent dispatch before touching GUI;
 * when GUI is required, prefer Windows UI Automation -> Browser DOM -> Vision Fallback.
 */
export function classifyCuaRoute(
  intent: string,
  targetWindow?: Pick<CuaWindowInfo, "processName" | "title">,
  controlCount?: number,
): CuaRouteRecommendation {
  const cleanIntent = String(intent ?? "").trim();
  if (!targetWindow && CLI_API_INTENT_RE.test(cleanIntent)) {
    return {
      tier: "api_cli_mcp",
      reason: "该任务可通过 Agent / CLI / 文件中心直接确定性完成，无需模拟桌面点击",
      preferNonGui: true,
    };
  }
  const proc = targetWindow?.processName ?? "";
  if (BROWSER_PROCESS_RE.test(proc)) {
    return {
      tier: "browser_dom",
      reason: "目标为浏览器窗口，优先走无障碍控件树与标准输入事件",
      preferNonGui: false,
    };
  }
  if (CANVAS_GAME_PROCESS_RE.test(proc) || (typeof controlCount === "number" && controlCount <= 2)) {
    return {
      tier: "vision_fallback",
      reason: "目标窗口暴露的 UIA 控件极少，需人工核对或视觉辅助，禁止盲点提交",
      preferNonGui: false,
    };
  }
  return {
    tier: "uia_native",
    reason: "优先通过 Windows UI Automation 控件名称与模式执行，零盲目坐标猜测",
    preferNonGui: false,
  };
}

// --- Action Risk & Irreversible Commit Gate Classifier ---

const OBSERVE_KINDS = new Set<CuaActionKind>(["focus", "show_background", "read_text", "scroll", "scroll_point"]);

const IRREVERSIBLE_LABEL_RE =
  /(?:发送|发布|投稿|提交|确认发布|确认发送|立即发布|发出|群发|支付|付款|下单|转账|打款|删除|清空|注销|卸载|格式化|授予|批准|同意授权|\bsend\b|\bpublish\b|\bsubmit\b|\bpost\b|\bpay\b|\bcheckout\b|\btransfer\b|\bdelete\b|\bremove\b|\bconfirm\b)/i;

const SUBMIT_KEY_RE = /^(?:enter|return|ctrl\+enter|alt\+s)$/i;

/**
 * Classifies every atomic CUA action into observe / reversible / irreversible_commit.
 * Any external send, publish, pay, or destructive action ALWAYS hits the hard commit gate.
 */
export function classifyCuaActionRisk(step: Pick<CuaActionStep, "kind" | "label" | "targetName" | "value" | "irreversible">): {
  risk: CuaRiskLevel;
  reason: string;
} {
  if (step.irreversible) {
    return { risk: "irreversible_commit", reason: "该步骤已标记为不可逆外部提交，执行前必须由你当面确认" };
  }
  if (OBSERVE_KINDS.has(step.kind)) {
    return { risk: "observe", reason: "只读观察与聚焦操作，不修改内容或对外提交" };
  }
  const combinedLabel = `${step.label ?? ""} ${step.targetName ?? ""}`;
  if (IRREVERSIBLE_LABEL_RE.test(combinedLabel)) {
    return {
      risk: "irreversible_commit",
      reason: `命中不可逆操作闸口（${step.targetName || step.label}），必须人工确认后才允许执行`,
    };
  }
  if (step.kind === "send_keys" && SUBMIT_KEY_RE.test(String(step.value ?? "").trim())) {
    return {
      risk: "irreversible_commit",
      reason: `快捷键 ${step.value} 可能触发直接发送或提交，需人工确认`,
    };
  }
  return { risk: "reversible", reason: "窗口内可逆草稿或导航交互，可随时急停撤权" };
}

// --- Window-Scoped Ephemeral Grant & Identity Invariant ---

export function createCuaWindowGrant(input: {
  grantId: string;
  nodeId: string;
  window: Pick<CuaWindowInfo, "hwnd" | "pid" | "processName" | "title">;
  allowedMaxRisk?: CuaRiskLevel;
  ttlSec?: number;
  maxSteps?: number;
  nowMs?: number;
}): CuaWindowGrant {
  const now = input.nowMs ?? Date.now();
  const ttlSec = Math.max(15, Math.min(600, Math.round(input.ttlSec ?? 180)));
  const maxSteps = Math.max(1, Math.min(25, Math.round(input.maxSteps ?? 12)));
  return {
    grantId: input.grantId,
    nodeId: input.nodeId,
    hwnd: input.window.hwnd,
    pid: input.window.pid,
    processName: input.window.processName,
    title: sanitizeCuaWindowText(input.window.title,140),
    allowedMaxRisk: input.allowedMaxRisk ?? "irreversible_commit",
    maxSteps,
    stepsUsed: 0,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttlSec * 1000).toISOString(),
    revoked: false,
  };
}

const RISK_ORDER: Record<CuaRiskLevel, number> = {
  observe: 0,
  reversible: 1,
  irreversible_commit: 2,
};

export function validateCuaGrant(
  grant: CuaWindowGrant,
  check: {
    hwnd: string;
    pid: number;
    processName?: string;
    stepRisk: CuaRiskLevel;
    desktopLocked?: boolean;
    nowMs?: number;
  },
): { ok: true } | { ok: false; code: string; reason: string } {
  const now = check.nowMs ?? Date.now();
  if (check.desktopLocked) {
    return { ok: false, code: "DESKTOP_LOCKED", reason: "目标电脑已锁屏或切换至安全桌面，已立即停止操控" };
  }
  if (grant.revoked) {
    return { ok: false, code: "GRANT_REVOKED", reason: "窗口授权已撤销或触发急停，拒绝继续执行" };
  }
  if (now >= Date.parse(grant.expiresAt)) {
    return { ok: false, code: "GRANT_EXPIRED", reason: "单次窗口授权已到期，请重新确认窗口授权" };
  }
  if (grant.stepsUsed >= grant.maxSteps) {
    return { ok: false, code: "STEP_LIMIT_EXCEEDED", reason: `已达到单次授权最大步数上限（${grant.maxSteps} 步）` };
  }
  if (check.hwnd !== grant.hwnd || check.pid !== grant.pid) {
    return { ok: false, code: "WINDOW_CHANGED", reason: "目标窗口句柄或进程身份已变化，严禁越窗操作" };
  }
  if (check.processName && check.processName.toLowerCase() !== grant.processName.toLowerCase()) {
    return { ok: false, code: "WINDOW_CHANGED", reason: "目标进程名不匹配，已拦截越窗操作" };
  }
  if (RISK_ORDER[check.stepRisk] > RISK_ORDER[grant.allowedMaxRisk]) {
    return { ok: false, code: "RISK_EXCEEDS_GRANT", reason: `当前窗口仅授权到 ${grant.allowedMaxRisk} 级别` };
  }
  return { ok: true };
}

/**
 * Untrusted UI text sanitizer: redacts credentials and strips prompt-injection tag attempts
 * so text read from desktop windows is strictly passive data and can never self-authorize actions.
 */
export function sanitizeCuaWindowText(raw: string, maxLen = 400): string {
  const cleaned = sanitizeMemory(String(raw ?? ""))
    .replace(/<\/?kivo_action>/gi, "")
    .replace(/[\r\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned.slice(0, maxLen);
}

/**
 * Build deterministic, inspectable action steps for built-in cross-app templates.
 */
export function buildCuaWorkflowPlan(input: {
  templateId: string;
  draftText?: string;
  draftTitle?: string;
  attachmentPath?: string;
  includeCommitStep?: boolean;
}): { title: string; steps: CuaActionStep[] } {
  const draft = String(input.draftText ?? "").trim();
  const titleText = String(input.draftTitle ?? "").trim();
  const attachment = String(input.attachmentPath ?? "").trim();
  const withCommit = input.includeCommitStep !== false;

  if (input.templateId === "wechat-file-transfer") {
    const steps: CuaActionStep[] = [
      { stepId: "s1", kind: "show_background", label: "后台检查微信授权窗口", settleMs: 250 },
      { stepId: "s2", kind: "click_control", label: "定位搜索框", targetName: "搜索", targetControlType: "Edit", settleMs: 200 },
      { stepId: "s3", kind: "set_value", label: "搜索「文件传输助手」", targetName: "搜索", targetControlType: "Edit", value: "文件传输助手", settleMs: 350 },
      { stepId: "s4", kind: "click_control", label: "切换至「文件传输助手」会话", targetName: "文件传输助手", targetControlType: "ListItem", settleMs: 300 },
    ];
    if (attachment) {
      steps.push({
        stepId: `s${steps.length + 1}`,
        kind: "attach_file",
        label: "附加本地交付文件到输入框草稿",
        targetName: "文件传输助手",
        value: attachment,
        settleMs: 350,
      });
    }
    if (draft) {
      steps.push({
        stepId: `s${steps.length + 1}`,
        kind: "set_value",
        label: "预填消息草稿",
        targetName: "文件传输助手",
        targetControlType: "Edit",
        value: draft,
        settleMs: 250,
      });
    }
    if (withCommit && (draft || attachment)) {
      steps.push({
        stepId: `s${steps.length + 1}`,
        kind: "click_control",
        label: "发送给文件传输助手",
        targetName: "发送(S)",
        targetControlType: "Button",
        irreversible: true,
        settleMs: 250,
      });
    }
    return { title: "微信文件传输助手投递", steps };
  }

  if (input.templateId === "creator-publish-gate") {
    const steps: CuaActionStep[] = [
      { stepId: "s1", kind: "show_background", label: "后台检查创作发布窗口", settleMs: 250 },
    ];
    if (titleText) {
      steps.push({
        stepId: `s${steps.length + 1}`,
        kind: "set_value",
        label: "预填作品标题",
        targetName: "标题",
        targetControlType: "Edit",
        value: titleText,
        settleMs: 200,
      });
    }
    if (draft) {
      steps.push({
        stepId: `s${steps.length + 1}`,
        kind: "set_value",
        label: "预填作品正文/简介草稿",
        targetName: "正文",
        targetControlType: "Edit",
        value: draft,
        settleMs: 250,
      });
    }
    if (attachment) {
      steps.push({
        stepId: `s${steps.length + 1}`,
        kind: "attach_file",
        label: "准备上传作品素材文件",
        targetName: "上传",
        value: attachment,
        settleMs: 350,
      });
    }
    if (withCommit && (draft || titleText || attachment)) {
      steps.push({
        stepId: `s${steps.length + 1}`,
        kind: "click_control",
        label: "最终确认发布作品",
        targetName: "发布",
        targetControlType: "Button",
        irreversible: true,
        settleMs: 300,
      });
    }
    return { title: "跨软件作品发布（双闸口）", steps };
  }

  if (input.templateId === "desktop-draft-fill") {
    const steps: CuaActionStep[] = [
      { stepId: "s1", kind: "show_background", label: "后台检查已授权目标窗口", settleMs: 200 },
      {
        stepId: "s2",
        kind: "set_value",
        label: "向编辑区填入草稿内容",
        targetControlType: "Edit",
        value: draft || "（空草稿）",
        settleMs: 200,
      },
      { stepId: "s3", kind: "read_text", label: "回读核验已填入内容", targetControlType: "Edit", expectedValue: draft || "（空草稿）", settleMs: 150 },
    ];
    return { title: "通用窗口草稿预填", steps };
  }

  // Default: gui-error-locator (observe-only)
  return {
    title: "GUI 窗口状态与报错定位",
    steps: [
      { stepId: "s1", kind: "show_background", label: "后台检查目标窗口", settleMs: 200 },
      { stepId: "s2", kind: "read_text", label: "读取窗口无障碍文本", settleMs: 150 },
      { stepId: "s3", kind: "scroll", label: "向下滚动检查日志尾部", value: "down", settleMs: 200 },
      { stepId: "s4", kind: "read_text", label: "复核滚动后状态文本", settleMs: 150 },
    ],
  };
}
