import { useEffect, useState } from "react";
import { CircleAlert, Clock3, Download, RotateCw } from "lucide-react";
import { desktop, type UpdateState } from "../lib/desktop";
import "../styles/update.css";

function mib(value = 0) {
  return (value / 1048576).toFixed(1);
}
export function UpdateStrip() {
  const [current, set] = useState<UpdateState>();
  const [pending, wait] = useState(false);
  const [error, warn] = useState("");
  useEffect(() => {
    let fresh = true;
    const cleanup = desktop?.onUpdate?.((s) => {
      fresh = false;
      warn("");
      set(s);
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
  }, []);
  if (!current || current.phase === "idle") return null;
  const {
    phase,
    version,
    message,
    bytes = 0,
    total = 0,
    speed = 0,
    seconds = 0,
  } = current;
  const offer = phase === "offer",
    downloading = phase === "downloading",
    countdown = phase === "countdown",
    waiting = phase === "waiting",
    failed = phase === "failed";
  const Icon = failed
    ? CircleAlert
    : waiting
      ? Clock3
      : countdown || phase === "installing"
        ? RotateCw
        : Download;
  async function action(value: "check" | "cancel" | "dismiss" | {offerId:string;decision:"update"|"later"|"skip"}) {
    wait(true);
    try {
      const r = await desktop?.updates?.(value);
      if (value === "check" && r?.state?.phase === "idle" && r.message)
        set({ phase: "failed", message: r.message });
    } catch {
      warn("操作未完成，请重试");
    } finally {
      wait(false);
    }
  }
  const ratio =
    downloading && total ? bytes / total : countdown ? (10 - seconds) / 10 : 0;
  const title = downloading
    ? message + " · " + Math.floor(ratio * 100) + "%"
    : waiting
      ? "更新已就绪"
      : countdown
        ? seconds + " 秒后安装并重启 Kivo"
        : failed
          ? "更新未完成"
          : message;
  if (offer) {
    const decide = (decision:"update"|"later"|"skip") => void action({offerId: current.offerId || "", decision});
    return <div className="update-modal-backdrop" role="presentation"><section className="update-modal" role="dialog" aria-modal="true" aria-labelledby="update-title">
      <div className="update-modal-brand"><Download size={18}/><span>Kivo 更新</span><span className="version-pill">{version}</span></div>
      <h2 id="update-title">发现新的 Kivo 版本</h2>
      <p className="update-modal-sub">保持控制台与执行节点的安全协议同步，更新包会在落盘前完成签名与 SHA-256 校验。</p>
      <div className="update-highlights"><div><strong>{version}</strong><span>目标版本</span></div><div><strong>{current.canDownload ? "可下载" : "需查看发布页"}</strong><span>更新状态</span></div><div><strong>签名校验</strong><span>安装前完成</span></div></div>
      <div className="update-notes">{current.notes || "暂无发布说明。"}</div>
      <div className="update-actions"><button className="btn ghost" onClick={()=>decide("skip")}>跳过此版</button><button className="btn ghost" onClick={()=>decide("later")}>稍后提醒</button><button className="btn primary" onClick={()=>decide("update")}>{current.canDownload ? "立即更新并重启" : "打开发布页"}</button></div>
    </section></div>;
  }
  return (
    <section className={"update-strip " + phase} aria-label="Kivo 软件更新">
      <Icon size={17} aria-hidden />
      <div className="update-info" role="status">
        <strong>
          {version && "Kivo " + version + " · "}
          {title}
        </strong>
        <span>
          {error ||
            (downloading
              ? mib(bytes) +
                " / " +
                mib(total) +
                " MB" +
                (speed > 0 ? " · " + mib(speed) + " MB/s" : "")
              : waiting
                ? message + "，空闲后自动更新"
                : failed
                  ? message
                  : countdown
                    ? "有新任务时将暂停倒计时"
                    : "")}
        </span>
      </div>
      {waiting && (
        <a className="btn sm" href="#/tasks">
          查看任务
        </a>
      )}
      {failed && (
        <button
          className="btn sm"
          disabled={pending}
          onClick={() => void action("check")}
        >
          重新检查
        </button>
      )}
      {phase !== "installing" && (
        <button
          className="btn sm"
          disabled={pending}
          onClick={() => void action(failed ? "dismiss" : "cancel")}
        >
          {failed ? "关闭" : "取消更新"}
        </button>
      )}
      {(downloading || countdown) && (
        <div
          className="update-meter"
          role="progressbar"
          aria-label="更新进度"
          aria-valuenow={Math.round(ratio * 100)}
        >
          <i style={{ transform: "scaleX(" + ratio + ")" }} />
        </div>
      )}
    </section>
  );
}
