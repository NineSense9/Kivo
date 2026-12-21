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
  const downloading = phase === "downloading",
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
  async function action(value: "check" | "cancel" | "dismiss") {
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
