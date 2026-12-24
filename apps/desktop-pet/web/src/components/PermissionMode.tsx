import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ChevronDown,
  Folder,
  Globe2,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { useKivo } from "../lib/store";
import { useToast } from "./ui";

const stateLabel = {
  saved: "已确认",
  offline: "离线",
  auth: "未授权",
  failed: "未确认",
  demo: "演示",
};

const levels = {
  strict: ["请求批准", "所有派发逐项核对，只读状态查询直接返回。"],
  smart: ["智能守护", "白名单目录内常规任务自动放行，越界、删除、外发与高风险命令进入审批。"],
  turbo: ["完全访问", "免逐次确认直通执行，保留硬性禁令、审计回执与独立文件核验。"],
} as const;

type Mode = keyof typeof levels;

export function PermissionMode({ compact = false }: { compact?: boolean }) {
  const { policy, controllerPolicy, savePolicy, isDemo, link, settings } = useKivo();
  const [feedback, toast] = useToast();
  const dialog = useRef<HTMLDialogElement>(null);
  const [risk, warn] = useState(false);
  const [busy, setBusy] = useState(false);

  const mode = policy?.mode;
  const turbo = mode === "turbo" || controllerPolicy?.mode === "turbo";
  const title = policy?.tier === "observer" ? "只读观察" : mode ? levels[mode][0] : "现有策略";

  async function choose(m: Mode) {
    if (!policy || busy) return;
    if (m === "turbo" && !risk) {
      warn(true);
      return;
    }
    setBusy(true);
    try {
      const res = await savePolicy({ ...policy, mode: m }, risk && m === "turbo", true);
      const ok = res.local === "saved" && res.cloud === "saved";
      toast(
        isDemo
          ? "演示模式未更改真实权限"
          : ok
            ? "权限模式已同步"
            : `本机 ${stateLabel[res.local]} · 主控 ${stateLabel[res.cloud]}，请核对两端策略`,
      );
      dialog.current?.close();
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {feedback}
      <button
        type="button"
        className={`btn sm no-drag mode-button${turbo ? " turbo" : ""}`}
        title={`权限模式 · ${title}`}
        aria-label={`权限模式 · ${title}`}
        onClick={() => {
          warn(false);
          dialog.current?.showModal();
        }}
      >
        {turbo ? <ShieldAlert /> : <ShieldCheck />}
        {(!compact || turbo) && (turbo ? "完全访问" : title)}
        <ChevronDown />
      </button>

      {createPortal(
        <dialog
          data-surface={settings.surface}
          ref={dialog}
          className={`guard-dialog${risk ? " is-risk" : ""}`}
          onCancel={() => warn(false)}
        >
          {risk ? (
            <div className="guard-risk-shell">
              <div className="guard-risk-header">
                <span className="guard-risk-title-row">
                  <AlertTriangle size={20} className="guard-risk-tri" />
                  <h2>要开启完全访问权限吗？</h2>
                </span>
                <p>
                  开启后，Kivo 将在未经逐项批准的情况下，允许已授权的 Agent 在目标设备上直接执行任务。这包括但不限于：
                </p>
              </div>

              <div className="guard-risk-panel" role="list">
                <div className="guard-risk-item" role="listitem">
                  <span className="guard-risk-ico blue">
                    <Folder size={18} />
                  </span>
                  <div>
                    <strong>文件和文件夹</strong>
                    <small>在已配置的目录范围内读取、创建、修改或同步任务产物文件</small>
                  </div>
                </div>
                <div className="guard-risk-item" role="listitem">
                  <span className="guard-risk-ico slate">
                    <Terminal size={18} />
                  </span>
                  <div>
                    <strong>终端命令与 Agent 执行</strong>
                    <small>跳过单步审批，直接驱动本机或远端目标 Agent 启动并运行命令</small>
                  </div>
                </div>
                <div className="guard-risk-item" role="listitem">
                  <span className="guard-risk-ico cyan">
                    <Globe2 size={18} />
                  </span>
                  <div>
                    <strong>跨设备与外部操作</strong>
                    <small>跨机同步执行指令并调用已启用的外部扩展能力</small>
                  </div>
                </div>
              </div>

              <p className="guard-risk-footnote">
                硬性禁令、完整审计回执、独立文件核验与一键急停始终保持有效，你可以随时切回「请求批准」或「智能守护」。
              </p>

              <div className="guard-risk-actions">
                <button type="button" className="guard-pill-cancel" onClick={() => dialog.current?.close()}>
                  取消
                </button>
                <button
                  type="button"
                  className="guard-pill-confirm"
                  disabled={busy}
                  onClick={() => void choose("turbo")}
                >
                  <AlertTriangle size={14} />
                  确认开启
                </button>
              </div>
            </div>
          ) : (
            <div className="guard-mode-shell">
              <h3 className="guard-mode-title">执行权限</h3>
              {(Object.keys(levels) as Mode[]).map((m) => (
                <button
                  type="button"
                  aria-pressed={m === mode}
                  key={m}
                  className={`guard-choice ${m}`}
                  disabled={
                    busy ||
                    !policy ||
                    policy.tier === "observer" ||
                    (!isDemo &&
                      m === "turbo" &&
                      (link.local !== "online" ||
                        link.cloud !== "online" ||
                        !settings.cloudToken ||
                        !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/?$/i.test(settings.cloudUrl)))
                  }
                  onClick={() => void choose(m)}
                >
                  <strong>
                    {levels[m][0]}
                    {m === "smart" ? " · 推荐" : m === "turbo" ? " · Turbo" : ""}
                  </strong>
                  <small>{levels[m][1]}</small>
                </button>
              ))}
              <p className="guard-mode-note">
                {policy?.tier === "observer"
                  ? "只读观察已锁定，请先核对策略。"
                  : "完全访问需在主控本机解锁。快捷切换仅同步权限档位，两端保留各自白名单与规则。远端节点可独立要求审批，蜂巢和文件授权仍须确认。"}
                {controllerPolicy && controllerPolicy.mode !== mode ? " 两端模式不同。" : ""}
              </p>
              <div className="guard-risk-actions">
                <button type="button" className="guard-pill-cancel" onClick={() => dialog.current?.close()}>
                  取消
                </button>
              </div>
            </div>
          )}
        </dialog>,
        document.body,
      )}
    </>
  );
}
