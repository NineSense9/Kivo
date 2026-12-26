import { useEffect, useState } from "react";
import {
  CheckCircle2,
  CircleAlert,
  Clock3,
  Download,
  ExternalLink,
  Minimize2,
  RotateCw,
  ShieldCheck,
  X,
} from "lucide-react";
import { KivoAvatar } from "./ui";
import { desktop, type UpdateState } from "../lib/desktop";
import { hashQuery } from "../lib/router";
import { useKivo } from "../lib/store";
import { version as currentVersion } from "../../../package.json";
import "../styles/update.css";

function mib(value = 0) {
  return (value / 1048576).toFixed(1);
}

function previewStateFromHash(isDemo: boolean): UpdateState | undefined {
  if (!isDemo) return undefined;
  const mode = hashQuery().get("updatePreview");
  if (mode === "offer") {
    return {
      phase: "offer",
      version: "0.6.3",
      offerId: "demo-offer-063",
      message: "发现新版本",
      canDownload: true,
      notes:
        "• 全新 Kivo Skill Hub：支持多 Agent 目录与自选盘符扫描、SHA-256 去重、冲突比对与安全回滚\n• 长期用户备忘录：本地脱敏保存并跨设备按版本合并同步，切换底层大模型不失忆\n• 内置四套正版开源离线字体与高质感深浅双主题应用内弹窗",
    };
  }
  if (mode === "downloading") {
    return {
      phase: "downloading",
      version: "0.6.3",
      message: "正在下载并校验更新包",
      bytes: 78_643_200,
      total: 126_877_696,
      speed: 12_897_484,
    };
  }
  if (mode === "waiting") {
    return {
      phase: "countdown",
      version: "0.8.1",
      message: "已完成 SHA-256 与数字签名校验，正在等待活跃任务结束",
      seconds: 7,
    };
  }
  if (mode === "offline-wait") {
    return {
      phase: "waiting",
      version: "0.8.1",
      message: "关联控制面连接中断，等待恢复",
      canBypassOffline: true,
    };
  }
  return undefined;
}

export function UpdateStrip() {
  const { isDemo, settings } = useKivo();
  const [current, set] = useState<UpdateState | undefined>(() => previewStateFromHash(isDemo));
  const [minimized, setMinimized] = useState(false);
  const [pending, wait] = useState(false);
  const [error, warn] = useState("");

  useEffect(() => {
    const syncPreview = () => {
      const preview = previewStateFromHash(isDemo);
      if (preview) {
        set(preview);
        setMinimized(false);
        return true;
      }
      return false;
    };
    if (isDemo) {
      syncPreview();
      window.addEventListener("hashchange", syncPreview);
      return () => window.removeEventListener("hashchange", syncPreview);
    }
    let fresh = true;
    const cleanup = desktop?.onUpdate?.((s) => {
      fresh = false;
      warn("");
      wait(false);
      set(s);
      if (s.phase === "offer" || s.phase === "failed") setMinimized(false);
    });
    void desktop
      ?.updates?.()
      .then((r) => {
        if (fresh) set(r.state);
      })
      .catch(() => {});
    return () => {
      fresh = false;
      cleanup?.();
    };
  }, [isDemo]);

  const phase = current?.phase;
  const offer = phase === "offer";
  const downloading = phase === "downloading";
  const countdown = phase === "countdown";
  const waiting = phase === "waiting";
  const installing = phase === "installing";
  const failed = phase === "failed";
  const showModal = Boolean(
    current &&
      phase !== "idle" &&
      (offer || (!minimized && (downloading || waiting || countdown || installing || failed))),
  );

  function closeOrMinimizeModal() {
    if (!current || installing) return;
    if (current.phase === "offer") {
      void action({ offerId: current.offerId || "", decision: "later" });
    } else if (current.phase === "failed") {
      void action("dismiss");
    } else {
      setMinimized(true);
    }
  }

  useEffect(() => {
    if (!showModal || installing) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeOrMinimizeModal();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showModal, installing, current?.phase, current?.offerId]);

  if (!current || current.phase === "idle") return null;

  const {
    version,
    message,
    bytes = 0,
    total = 0,
    speed = 0,
    seconds = 0,
  } = current;

  const offlineWait =
    waiting &&
    (Boolean(current.canBypassOffline) ||
      message.includes("关联控制面连接中断") ||
      message.includes("等待执行设备重新连接") ||
      message.includes("执行设备已离线"));

  async function action(
    value: "check" | "cancel" | "dismiss" | "release" | "install-offline" | { offerId: string; decision: "update" | "later" | "skip" },
  ) {
    if (isDemo) {
      if (value === "cancel" || value === "dismiss" || (typeof value === "object" && value.decision !== "update")) {
        set(undefined);
      } else if (typeof value === "object" && value.decision === "update") {
        set({
          phase: "downloading",
          version: version || "0.6.3",
          message: "正在下载并校验更新包",
          bytes: 52_428_800,
          total: 126_877_696,
          speed: 11_500_000,
        });
      }
      return;
    }
    wait(true);
    try {
      const r = await desktop?.updates?.(value as any);
      if (value === "check" && r?.state?.phase === "idle" && r.message) {
        if (r.message.includes("已是最新")) set(undefined);
        else set({ phase: "failed", message: r.message });
      }
    } catch {
      warn("操作未完成，请重试");
    } finally {
      wait(false);
    }
  }

  const ratio =
    downloading && total ? Math.min(1, Math.max(0, bytes / total)) : countdown ? Math.min(1, Math.max(0, (10 - seconds) / 10)) : 0;
  const pct = Math.round(ratio * 100);

  if (showModal) {
    const decide = (decision: "update" | "later" | "skip") =>
      void action({ offerId: current.offerId || "", decision });

    return (
      <div
        className="update-modal-backdrop"
        data-surface={settings.surface}
        role="presentation"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget && !installing) closeOrMinimizeModal();
        }}
      >
        <section className="update-modal" role="dialog" aria-modal="true" aria-labelledby="update-title">
          <div className="update-modal-brand">
            <KivoAvatar size={36} shadow={false} mood={failed ? "error" : downloading || installing ? "thinking" : "idle"} />
            <div className="update-brand-text">
              <strong>Kivo 软件更新</strong>
              <small>v{currentVersion} → v{version || currentVersion}</small>
            </div>
            <span className={`version-pill${failed ? " err" : ""}`}>
              {failed ? "更新中断" : `v${version || currentVersion}`}
            </span>
            {!installing && (
              <button
                type="button"
                className="update-modal-close"
                onClick={closeOrMinimizeModal}
                aria-label={offer ? "稍后提醒并关闭" : failed ? "关闭提示" : "收起至右下角后台运行"}
                title={offer ? "稍后提醒 (Esc)" : failed ? "关闭 (Esc)" : "后台继续运行 (Esc)"}
              >
                <X size={15} />
              </button>
            )}
          </div>

          {offer && (
            <>
              <h2 id="update-title">发现 Kivo 新版本</h2>
              <p className="update-modal-sub">
                保持本机与各关联设备的安全协议同步。更新包会在后台下载并完成数字签名与 SHA-256 核验，运行中任务不受打断。
              </p>
              <div className="update-highlights">
                <div>
                  <span className="uh-k">目标版本</span>
                  <strong className="num">v{version}</strong>
                </div>
                <div>
                  <span className="uh-k">安装方式</span>
                  <strong>{current.canDownload ? "应用内静默核验" : "前往发布页"}</strong>
                </div>
                <div>
                  <span className="uh-k">安全保障</span>
                  <strong>
                    <ShieldCheck size={13} style={{ verticalAlign: "-2px", marginRight: 4 }} />
                    签名 + SHA-256
                  </strong>
                </div>
              </div>
              <div className="update-notes" aria-label="更新说明">
                {current.notes || "包含稳定性与体验优化，详见 GitHub Release 说明。"}
              </div>
              <div className="update-actions">
                <button type="button" className="btn ghost" disabled={pending} onClick={() => decide("skip")}>
                  跳过此版
                </button>
                <button type="button" className="btn ghost" disabled={pending} onClick={() => decide("later")}>
                  稍后提醒
                </button>
                <button type="button" className="btn primary" disabled={pending} onClick={() => decide("update")}>
                  {current.canDownload ? (
                    <>
                      <Download size={14} />
                      立即更新并重启
                    </>
                  ) : (
                    <>
                      <ExternalLink size={14} />
                      打开发布页
                    </>
                  )}
                </button>
              </div>
            </>
          )}

          {downloading && (
            <>
              <h2 id="update-title">正在下载并核验更新包</h2>
              <p className="update-modal-sub">
                {message || "正在从发布源获取更新包，落盘前会自动核对 SHA-256 摘要与发行者签名。"}
              </p>
              <div className="update-progress-box">
                <div className="update-progress-meta">
                  <strong className="num">{pct}%</strong>
                  <span className="num">
                    {mib(bytes)} / {mib(total)} MB{speed > 0 ? ` · ${mib(speed)} MB/s` : ""}
                  </span>
                </div>
                <div
                  className="update-progress-bar"
                  role="progressbar"
                  aria-label="更新下载进度"
                  aria-valuenow={pct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <i style={{ width: `${Math.max(4, pct)}%` }} />
                </div>
                <div className="update-progress-foot">
                  <span>
                    <ShieldCheck size={13} />
                    {current.cached ? "已命中本机已校验安装包缓存，无需重新下载" : "待下载完成后执行 SHA-256 与签名校验"}
                  </span>
                </div>
              </div>
              <div className="update-actions">
                <button type="button" className="btn ghost" disabled={pending} onClick={() => void action("cancel")}>
                  取消更新
                </button>
                <button type="button" className="btn" onClick={() => setMinimized(true)}>
                  <Minimize2 size={14} />
                  后台继续下载
                </button>
              </div>
            </>
          )}

          {(waiting || countdown || installing) && (
            <>
              <h2 id="update-title">
                {installing
                  ? "正在交接安装并重启 Kivo…"
                  : countdown
                    ? `${seconds} 秒后自动安装并重启`
                    : offlineWait
                      ? "更新已就绪 · 关联设备暂未连接"
                      : "更新已就绪 · 等待活跃任务完成"}
              </h2>
              <p className="update-modal-sub">
                {installing
                  ? "后台服务已安全收尾，新版本马上启动。"
                  : countdown
                    ? "更新包已通过 SHA-256 与签名校验；若有新任务进入审批或运行，倒计时会自动暂停。"
                    : offlineWait
                      ? "更新包已通过校验并缓存在本机，当前仅因对等控制面离线而暂停。若确认本机空闲，可直接立即安装。"
                      : message || "检测到当前仍有运行中的任务或待审批项，将在任务安全结束后自动开始安装。"}
              </p>
              <div className="update-progress-box">
                <div className="update-progress-meta">
                  <strong>
                    {installing ? (
                      <RotateCw size={14} className="spin" />
                    ) : countdown ? (
                      <CheckCircle2 size={14} style={{ color: "var(--ok)" }} />
                    ) : (
                      <Clock3 size={14} style={{ color: "var(--warn)" }} />
                    )}
                    <span style={{ marginLeft: 6 }}>
                      {installing
                        ? "正在启动更新器"
                        : countdown
                          ? "校验通过 · 准备重启"
                          : offlineWait
                            ? "本机空闲 · 可立即安装"
                            : "任务守护中 · 不中断执行"}
                    </span>
                  </strong>
                  {countdown && <span className="num">{seconds}s</span>}
                </div>
                {countdown && (
                  <div className="update-progress-bar" role="progressbar" aria-valuenow={pct}>
                    <i style={{ width: `${Math.max(8, pct)}%` }} />
                  </div>
                )}
              </div>
              <div className="update-actions">
                {waiting && !offlineWait && (
                  <a className="btn ghost" href="#/tasks" onClick={() => setMinimized(true)}>
                    查看在途任务
                  </a>
                )}
                {!installing && (
                  <button type="button" className="btn ghost" disabled={pending} onClick={() => void action("cancel")}>
                    取消更新
                  </button>
                )}
                {offlineWait ? (
                  <>
                    <button type="button" className="btn" onClick={() => setMinimized(true)}>
                      后台等待
                    </button>
                    <button type="button" className="btn primary" disabled={pending} onClick={() => void action("install-offline")}>
                      跳过等待，立即安装
                    </button>
                  </>
                ) : (
                  !installing && (
                    <button type="button" className="btn primary" onClick={() => setMinimized(true)}>
                      任务完成后再装（后台等待）
                    </button>
                  )
                )}
              </div>
            </>
          )}

          {failed && (
            <>
              <h2 id="update-title">本次更新未能完成</h2>
              <p className="update-modal-sub">{error || message || "网络连接中断或校验失败，当前正在使用的版本未受任何影响。"}</p>
              <div className="update-actions">
                <button type="button" className="btn ghost" disabled={pending} onClick={() => void action("dismiss")}>
                  关闭
                </button>
                <button type="button" className="btn" disabled={pending} onClick={() => void action("release")}>
                  <ExternalLink size={14} />
                  打开发布页
                </button>
                <button type="button" className="btn primary" disabled={pending} onClick={() => void action("check")}>
                  <RotateCw size={14} />
                  重新检查
                </button>
              </div>
            </>
          )}
        </section>
      </div>
    );
  }

  // Minimized bottom progress strip (when user chose "后台继续下载 / 后台等待")
  const Icon = failed ? CircleAlert : waiting ? Clock3 : countdown || installing ? RotateCw : Download;
  const title = downloading
    ? `${message || "正在下载"} · ${pct}%`
    : offlineWait
      ? "更新已就绪 · 本机空闲可立即安装"
      : waiting
        ? "更新已就绪 · 等待任务完成"
        : countdown
          ? `${seconds} 秒后安装并重启 Kivo`
          : message;

  return (
    <section className={`update-strip ${phase}`} aria-label="Kivo 软件更新">
      <Icon size={17} aria-hidden />
      <div className="update-info" role="status">
        <strong>
          {version && `Kivo v${version} · `}
          {title}
        </strong>
        <span>
          {error ||
            (downloading
              ? `${mib(bytes)} / ${mib(total)} MB${speed > 0 ? ` · ${mib(speed)} MB/s` : ""}`
              : waiting
                ? `${message}，空闲后自动更新`
                : countdown
                  ? "有新任务时将暂停倒计时"
                  : "")}
        </span>
      </div>
      <button className="btn sm" onClick={() => setMinimized(false)}>
        展开详情
      </button>
      {phase !== "installing" && (
        <button className="btn sm ghost" disabled={pending} onClick={() => void action(failed ? "dismiss" : "cancel")}>
          {failed ? "关闭" : "取消"}
        </button>
      )}
      {(downloading || countdown) && (
        <div className="update-meter" role="progressbar" aria-label="更新进度" aria-valuenow={pct}>
          <i style={{ transform: `scaleX(${ratio})` }} />
        </div>
      )}
    </section>
  );
}
