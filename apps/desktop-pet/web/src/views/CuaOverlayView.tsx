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
  const requestId = useRef(0);
  const [hotkey,setHotkey]=useState(false);

  useEffect(() => {
    void desktop?.cuaShortcut?.().then(setHotkey).catch(()=>setHotkey(false));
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
    if (previewState === "confirm" || previewState === "start") {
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
          phase: previewState === "start" ? "start" : "commit",
          approvalId: "cua-preview",
          label: "发送给文件传输助手",
          targetName: "发送(S)",
          reason: "命中不可逆外部发送闸口，请目视核对草稿后放行",
        },
      });
      return;
    }

    const request=++requestId.current;
    const base = settings.localUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${base}/api/cua/hud`, { signal: AbortSignal.timeout(2500) });
      if(request!==requestId.current)return;
      if (!res.ok) {
        setHud((prev) => (prev.active ? { active: false, nodeId: "" } : prev));
        return;
      }
      const next = (await res.json()) as CuaHudSnapshot;
      if(request===requestId.current)setHud(next);
    } catch {
      if(request!==requestId.current)return;
      setHud((prev) => (prev.active ? { active: false, nodeId: "" } : prev));
    }
  }, [previewState, settings.localUrl]);

  useEffect(() => {
    let off=false, timer=0;
    const poll=async()=>{
      await fetchHud();
      if(!off)timer=window.setTimeout(poll,cuaFlag||hud.active?300:1000);
    };
    void poll();
    return ()=>{off=true;requestId.current++;window.clearTimeout(timer);};
  }, [fetchHud, cuaFlag, hud.active]);

  const {x,y,width,height}=hud.windowBounds??{};
  useEffect(()=>{
    if(previewState||!desktop?.setCuaOverlayVisible)return;
    const id=hud.paintId;
    if(!hud.active){
      desktop.setClickThrough(true);
      void desktop.setCuaOverlayVisible(false).catch(()=>false);
      return;
    }
    const bounds=x!==undefined&&y!==undefined&&width!==undefined&&height!==undefined?
      {x,y,width,height}:undefined;
    let stopped=false, received=false, busy=false, timer=0, frame=0;
    const end=performance.now()+4100;
    const schedule=()=>{
      busy=false;
      if(!stopped&&!received&&performance.now()<end){
        window.clearTimeout(timer);
        timer=window.setTimeout(attempt,100);
      }
    };
    const attempt=async()=>{
      if(stopped||received||busy||performance.now()>=end)return;
      busy=true;
      try{
        const shown=await desktop?.setCuaOverlayVisible?.(true,bounds);
        if(stopped)return;
        if(!shown||document.visibilityState!=="visible"){schedule();return;}
        if(!id||!desktop?.confirmCuaPaint){received=true;return;}
        frame=requestAnimationFrame(()=>{
          if(stopped)return;
          frame=requestAnimationFrame(async()=>{
            if(stopped||performance.now()>=end)return;
            const box=document.querySelector(".cua-floating-hud")?.getBoundingClientRect();
            if(document.visibilityState==="visible"&&box&&box.width&&box.height&&
                box.top>=0&&box.bottom<=innerHeight&&box.left>=0&&box.right<=innerWidth){
              try{received=await desktop?.confirmCuaPaint?.(id)===true;}catch{/* retry only this receipt */}
            }
            schedule();
          });
        });
      }catch{schedule();}
    };
    document.addEventListener("visibilitychange",attempt);
    void attempt();
    return ()=>{
      stopped=true;
      document.removeEventListener("visibilitychange",attempt);
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  },[hud.active,hud.paintId,previewState,x,y,width,height]);

  const handleStop = async () => {
    setBusy(true);
    try {
      const result = await cuaEmergencyStop("屏幕顶部悬浮胶囊急停");
      if (!result.ok) desktop?.reportCuaStop?.(result.message);
      await fetchHud();
    } finally {
      setBusy(false);
      desktop?.setClickThrough(true);
    }
  };

  useEffect(()=>desktop?.onCuaHotkey?.((id)=>{
    void cuaEmergencyStop("全局热键 Ctrl+Alt+S", id).then(r=>desktop?.reportCuaStop?.(r.message));
  }),[cuaEmergencyStop]);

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

  const initial = hud.pendingCommit?.phase === "start";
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
              {initial ? "Kivo 等待窗口授权" : isConfirm ? "Kivo 等待你确认外部提交" : "Kivo 正在使用你的电脑"}
            </span>
            {hud.windowTitle && (
              <span className="cua-hud-win-pill">
                {hud.windowTitle.slice(0, 22)}
              </span>
            )}
          </div>
          <div className="cua-hud-sub">
            {isConfirm && hud.pendingCommit
              ? initial ? "请先在审批中心核对范围与具体操作" : `即将触发「${hud.pendingCommit.targetName || hud.pendingCommit.label}」`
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
                onClick={() => desktop ? desktop.openConsole("/approvals") : location.hash="/approvals"}
              >
                <Check style={{ width: 13, height: 13 }} />
                核对审批
              </button>
            </>
          ) : (
            <button
              type="button"
              className="cua-hud-btn stop"
              disabled={busy}
              onClick={() => void handleStop()}
              title="立即停止桌面操作并撤销窗口授权"
            >
              <OctagonX style={{ width: 13, height: 13 }} />
              停止 {(hotkey||previewState)&&<kbd>Ctrl+Alt+S</kbd>}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
