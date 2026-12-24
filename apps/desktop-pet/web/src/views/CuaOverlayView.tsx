import { useCallback, useEffect, useRef, useState } from "react";
import { Check, OctagonX, X } from "lucide-react";
import { KivoAvatar } from "../components/ui";
import { desktop } from "../lib/desktop";
import { useKivo } from "../lib/store";
import type { CuaHudSnapshot } from "../../../../../packages/protocol/src/cua";

export function CuaOverlayView() {
  const { settings, nodes, localNodeId, cuaEmergencyStop, resolveApproval } = useKivo();
  const [hud, setHud] = useState<CuaHudSnapshot>({ active: false, nodeId: "" });
  const [busy, setBusy] = useState(false);
  const demoQuery = new URLSearchParams(window.location.hash.split("?")[1] || "");
  const previewState = demoQuery.get("preview"); // "running" | "confirm" for browser visual audit

  const localNode = nodes.find((n) => n.nodeId === localNodeId) ?? nodes[0];
  const cuaFlag = Boolean(localNode?.cuaActive);
  const prevVisibleRef = useRef<boolean | null>(null);

  useEffect(() => {
    document.body.classList.add("is-transparent");
    desktop?.setClickThrough(true);
    return () => {
      desktop?.setClickThrough(true);
    };
  }, []);

  const fetchHud = useCallback(async () => {
    if (previewState === "running") {
      setHud({
        active: true,
        nodeId: "preview",
        runId: "cua-preview",
        state: "running",
        windowTitle: "微信",
        processName: "Weixin.exe",
        goalOrTitle: "发送周报摘要",
        stepLabel: "正在后台预填消息草稿（不抢占鼠标焦点）…",
        stepNumber: 3,
      });
      return;
    }
    if (previewState === "confirm") {
      setHud({
        active: true,
        nodeId: "preview",
        runId: "cua-preview",
        state: "waiting_commit_approval",
        windowTitle: "微信",
        processName: "Weixin.exe",
        goalOrTitle: "发送周报摘要",
        stepLabel: "等待确认：发送给文件传输助手",
        stepNumber: 4,
        pendingCommit: {
          approvalId: "cua-preview",
          label: "发送给文件传输助手",
          targetName: "发送(S)",
          reason: "命中不可逆外部发送闸口，请目视核对草稿后放行",
        },
      });
      return;
    }

    const base = settings.localUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${base}/api/cua/hud`, { signal: AbortSignal.timeout(2500) });
      if (!res.ok) {
        setHud((prev) => (prev.active ? { active: false, nodeId: "" } : prev));
        return;
      }
      const next = (await res.json()) as CuaHudSnapshot;
      setHud(next);
    } catch {
      setHud((prev) => (prev.active ? { active: false, nodeId: "" } : prev));
    }
  }, [previewState, settings.localUrl]);

  useEffect(() => {
    void fetchHud();
    const intervalMs = cuaFlag || hud.active ? 350 : 1500;
    const iv = setInterval(() => void fetchHud(), intervalMs);
    return () => clearInterval(iv);
  }, [fetchHud, cuaFlag, hud.active]);

  useEffect(() => {
    const shouldShow = Boolean(hud.active);
    if (prevVisibleRef.current !== shouldShow) {
      prevVisibleRef.current = shouldShow;
      if (!shouldShow) desktop?.setClickThrough(true);
      desktop?.setCuaOverlayVisible?.(shouldShow);
    }
  }, [hud.active]);

  const handleStop = async () => {
    setBusy(true);
    try {
      const base = settings.localUrl.replace(/\/+$/, "");
      await fetch(`${base}/api/cua/revoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "屏幕顶部悬浮胶囊急停" }),
      }).catch(() => undefined);
      await cuaEmergencyStop("屏幕顶部悬浮胶囊急停").catch(() => undefined);
      await fetchHud();
    } finally {
      setBusy(false);
      desktop?.setClickThrough(true);
    }
  };

  const handleDecision = async (allow: boolean) => {
    if (!hud.pendingCommit) return;
    setBusy(true);
    try {
      const base = settings.localUrl.replace(/\/+$/, "");
      const aprId = encodeURIComponent(hud.pendingCommit.approvalId);
      const r = await fetch(`${base}/api/approvals/${aprId}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ allow, resolvedBy: "desktop-hud" }),
      }).catch(() => null);
      if (!r || !r.ok) {
        if (hud.nodeId) await resolveApproval(hud.nodeId, hud.pendingCommit.approvalId, allow);
      }
      await fetchHud();
    } finally {
      setBusy(false);
      desktop?.setClickThrough(true);
    }
  };

  if (!hud.active) {
    return <div className="cua-overlay-empty" />;
  }

  const isConfirm = hud.state === "waiting_commit_approval" && Boolean(hud.pendingCommit);

  return (
    <div className={`cua-screen-overlay ${isConfirm ? "is-confirm" : "is-running"}`}>
      <div className="cua-screen-glow" aria-hidden="true" />

      <div
        className="cua-floating-hud"
        role="region"
        aria-label="Kivo 正在使用你的电脑"
        onMouseEnter={() => desktop?.setClickThrough(false)}
        onMouseLeave={() => desktop?.setClickThrough(true)}
      >
        <div className="cua-hud-avatar">
          <KivoAvatar mood={isConfirm ? "waiting_approval" : "running"} size={30} shadow={false} />
        </div>

        <div className="cua-hud-body">
          <div className="cua-hud-title-row">
            <span className={`cua-hud-pulse ${isConfirm ? "warn" : "run"}`} />
            <span className="cua-hud-headline">
              {isConfirm ? "Kivo 等待你确认外部提交" : "Kivo 正在使用你的电脑"}
            </span>
            {hud.windowTitle && (
              <span className="cua-hud-win-pill">
                {hud.windowTitle.slice(0, 22)}
              </span>
            )}
          </div>
          <div className="cua-hud-sub">
            {isConfirm && hud.pendingCommit
              ? `草稿已填好，即将触发「${hud.pendingCommit.targetName || hud.pendingCommit.label}」`
              : hud.stepLabel || "正在执行受控窗口操作…"}
          </div>
        </div>

        <div className="cua-hud-actions">
          {isConfirm ? (
            <>
              <button
                type="button"
                className="cua-hud-btn ghost"
                disabled={busy}
                onClick={() => void handleDecision(false)}
              >
                <X style={{ width: 13, height: 13 }} />
                取消
              </button>
              <button
                type="button"
                className="cua-hud-btn confirm"
                disabled={busy}
                onClick={() => void handleDecision(true)}
              >
                <Check style={{ width: 13, height: 13 }} />
                确认执行
              </button>
            </>
          ) : (
            <button
              type="button"
              className="cua-hud-btn stop"
              disabled={busy}
              onClick={() => void handleStop()}
              title="立即停止桌面操作并撤销窗口授权 (Ctrl+Alt+S)"
            >
              <OctagonX style={{ width: 13, height: 13 }} />
              停止
              <kbd>Ctrl+Alt+S</kbd>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
