import { turnTiming } from "../lib/taskRows";
import { useEffect, useRef, useState, type DragEvent as ReactDragEvent, type PointerEvent as ReactPointerEvent } from "react";
import { type BotMood } from "../components/KivoBot";
import { KivoAvatar } from "../components/ui";
import { activityFor } from "../lib/activity";
import { clusterMood, filterVisibleGroups, groupAgents } from "../lib/aggregate";
import { desktop } from "../lib/desktop";
import { fmtTps } from "../lib/format";
import { useKivo } from "../lib/store";

const LARGE_DROP_CONFIRM_BYTES = 50 * 1024 * 1024; // 50 MB

export function PetView() {
  const { nodes, localNodeId, settings, source, latestInboxFile, dismissLatestInboxFile, pushFileToPeer } = useKivo();
  const groups = filterVisibleGroups(groupAgents(nodes), settings.hiddenAgents);
  const connected = source !== "offline";
  const mood = clusterMood(groups, connected) as BotMood;
  const approvals = groups.reduce((n, g) => n + g.approvals.length, 0);
  const working = groups.filter((g) => g.active.length > 0);
  const totalTps = groups.reduce((n, g) => n + g.tokPerSec, 0);
  const lead = groups.find((g) => g.state === "waiting_approval") ?? working[0];
  const petActivity = lead ? activityFor(lead.state, { tool: lead.lead?.currentTool, step: lead.lead?.currentStep }) : undefined;

  const onlinePeers = nodes.filter((n) => n.online && n.nodeId !== localNodeId);

  const [look, setLook] = useState({ x: 0, y: 0 });
  const [hover, setHover] = useState(false);
  const [flash, setFlash] = useState(false);
  const [fileDragOver, setFileDragOver] = useState(false);
  const [dropStatus, setDropStatus] = useState<{ text: string; sub?: string } | null>(null);
  const [pendingDrop, setPendingDrop] = useState<{
    filePath: string;
    fileName: string;
    bytes: number;
    needSizeConfirm: boolean;
  } | null>(null);
  const drag = useRef<{ x: number; y: number; moved: boolean; id: number } | null>(null);
  const lastCursorAt = useRef(Date.now());
  const prevMood = useRef(mood);

  useEffect(() => {
    document.body.classList.add("is-transparent");
    desktop?.setClickThrough(true);
  }, []);

  // Keep pet interactive whenever an actionable bubble (received file or drop confirmation/picker) is visible
  useEffect(() => {
    const actionable = Boolean(latestInboxFile || pendingDrop || fileDragOver || hover);
    desktop?.setClickThrough(!actionable);
  }, [latestInboxFile, pendingDrop, fileDragOver, hover]);

  useEffect(() => {
    if (!settings.eyeTracking) {
      setLook({ x: 0, y: 0 });
      return;
    }
    if (desktop)
      return desktop.onCursor((v) => {
        lastCursorAt.current = Date.now();
        setLook(v);
      });
    const on = (e: MouseEvent) => {
      const cx = window.innerWidth / 2;
      const cy = window.innerHeight - settings.petSize * 0.6;
      lastCursorAt.current = Date.now();
      setLook({ x: Math.max(-1, Math.min(1, (e.clientX - cx) / 300)), y: Math.max(-1, Math.min(1, (e.clientY - cy) / 300)) });
    };
    window.addEventListener("mousemove", on);
    return () => window.removeEventListener("mousemove", on);
  }, [settings.eyeTracking, settings.petSize]);

  useEffect(() => {
    if (hover || !["idle", "sleeping", "offline"].includes(mood)) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    const directions = [
      { x: 0, y: 0 },
      { x: -0.55, y: 0.02 },
      { x: 0.5, y: -0.05 },
      { x: 0.02, y: -0.45 },
      { x: -0.02, y: 0.38 },
      { x: 0, y: 0 },
    ];
    const schedule = () => {
      timer = setTimeout(() => {
        if (cancelled) return;
        if (Date.now() - lastCursorAt.current > 3500) {
          setLook(directions[Math.floor(Math.random() * directions.length)]);
        }
        schedule();
      }, 1700 + Math.random() * 2600);
    };
    schedule();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [mood, hover]);

  useEffect(() => {
    if (prevMood.current !== mood && (mood === "waiting_approval" || mood === "error" || mood === "done")) {
      setFlash(true);
      const t = setTimeout(() => setFlash(false), 5000);
      prevMood.current = mood;
      return () => clearTimeout(t);
    }
    prevMood.current = mood;
  }, [mood]);

  const showTempDropNotice = (text: string, sub?: string, ms = 4800) => {
    setDropStatus({ text, sub });
    setTimeout(() => setDropStatus((cur) => (cur?.text === text ? null : cur)), ms);
  };

  const executePush = async (targetNodeId: string, targetName: string, filePath: string, fileName: string) => {
    setPendingDrop(null);
    setDropStatus({ text: `正在向 ${targetName} 投递…`, sub: fileName });
    const res = await pushFileToPeer(targetNodeId, filePath);
    if (res.ok) {
      showTempDropNotice(`已送达 ${targetName} ✓`, `${fileName}（SHA-256 已校验）`);
    } else {
      showTempDropNotice("投递未完成", res.error || "请检查关联设备在线状态");
    }
  };

  const handleFileDrop = async (e: ReactDragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setFileDragOver(false);
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    const filePath = desktop?.getFilePath?.(file) || (file as File & { path?: string }).path || "";
    if (!filePath) {
      showTempDropNotice("无法读取文件路径", "请从桌面或资源管理器拖入普通文件");
      return;
    }
    if (onlinePeers.length === 0) {
      showTempDropNotice("暂无在线关联设备", "关联电脑上线后即可拖放秒传");
      return;
    }
    const stat = desktop?.statLocalFile ? await desktop.statLocalFile(filePath) : { exists: true, isFile: true, bytes: file.size, name: file.name };
    if (!stat || !stat.isFile) {
      showTempDropNotice("仅支持投递单个文件", "暂不支持直接拖入文件夹");
      return;
    }
    const needSizeConfirm = stat.bytes > LARGE_DROP_CONFIRM_BYTES;
    if (onlinePeers.length === 1 && !needSizeConfirm) {
      await executePush(onlinePeers[0].nodeId, onlinePeers[0].displayName, filePath, stat.name);
      return;
    }
    setPendingDrop({
      filePath,
      fileName: stat.name,
      bytes: stat.bytes,
      needSizeConfirm,
    });
  };

  const finishing = working.length === 1 && turnTiming(working[0].lead)?.live;
  const headline = fileDragOver
    ? {
        title: onlinePeers.length === 1 ? `松手投递至 ${onlinePeers[0].displayName}` : "松手选择目标设备投递",
        sub: "SHA-256 校验 · 存入对方 下载/Kivo",
      }
    : dropStatus
      ? { title: dropStatus.text, sub: dropStatus.sub || "" }
      : !connected
        ? { title: "还没连上 Kivo 节点", sub: "右键可以打开控制中心" }
        : approvals > 0
          ? { title: `${approvals} 项操作等你确认`, sub: "点我查看" }
          : working.length > 0
            ? {
                title: working.map((g) => g.meta.name).join("、") + (finishing ? " 正在收尾" : " 正在干活"),
                sub: working[0].lead?.currentStep ?? (totalTps ? `${fmtTps(totalTps)} tok/s` : ""),
              }
            : mood === "sleeping"
              ? { title: "Zzz…", sub: "有活叫我" }
              : { title: "随时待命", sub: onlinePeers.length ? "单击打开 · 拖入文件可秒传" : "单击打开，右键更多" };

  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    (e.target as Element).setPointerCapture(e.pointerId);
    drag.current = { x: e.screenX, y: e.screenY, moved: false, id: e.pointerId };
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.screenX - d.x;
    const dy = e.screenY - d.y;
    if (!d.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
    d.moved = true;
    d.x = e.screenX;
    d.y = e.screenY;
    desktop?.petDrag(dx, dy);
  };
  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (d && !d.moved) {
      if (desktop) desktop.petClick();
      else window.location.hash = "/popover";
    }
  };

  return (
    <div
      className="pet"
      onDragEnter={(e) => {
        if (e.dataTransfer?.types?.includes("Files")) {
          e.preventDefault();
          setFileDragOver(true);
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes("Files")) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          if (!fileDragOver) setFileDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setFileDragOver(false);
        }
      }}
      onDrop={(e) => void handleFileDrop(e)}
    >
      {latestInboxFile ? (
        <div className="pet-bubble" style={{ pointerEvents: "auto", maxWidth: 210 }}>
          <div className="truncate" style={{ fontWeight: 700 }}>
            收到来自 {latestInboxFile.senderName} 的文件
          </div>
          <small className="truncate" style={{ display: "block", marginTop: 2 }}>
            {latestInboxFile.fileName}
          </small>
          <div style={{ display: "flex", gap: 5, marginTop: 6, justifyContent: "center" }}>
            <button
              type="button"
              className="btn sm primary"
              style={{ height: 22, padding: "0 7px", fontSize: 11 }}
              onClick={() => {
                void desktop?.openPath?.(latestInboxFile.savedPath);
                dismissLatestInboxFile();
              }}
            >
              打开
            </button>
            <button
              type="button"
              className="btn sm"
              style={{ height: 22, padding: "0 7px", fontSize: 11 }}
              onClick={() => {
                void desktop?.openPath?.(latestInboxFile.savedDir);
                dismissLatestInboxFile();
              }}
            >
              目录
            </button>
            <button
              type="button"
              className="btn sm ghost"
              style={{ height: 22, padding: "0 5px", fontSize: 11 }}
              onClick={dismissLatestInboxFile}
            >
              ×
            </button>
          </div>
        </div>
      ) : pendingDrop ? (
        <div className="pet-bubble" style={{ pointerEvents: "auto", maxWidth: 212 }}>
          <div className="truncate" style={{ fontWeight: 700 }}>
            {pendingDrop.needSizeConfirm
              ? `确认投递 ${(pendingDrop.bytes / (1024 * 1024)).toFixed(1)} MB？`
              : "选择接收设备"}
          </div>
          <small className="truncate" style={{ display: "block" }}>
            {pendingDrop.fileName}
          </small>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 6, justifyContent: "center" }}>
            {onlinePeers.slice(0, 3).map((p) => (
              <button
                key={p.nodeId}
                type="button"
                className="btn sm primary"
                style={{ height: 22, padding: "0 7px", fontSize: 11 }}
                onClick={() => void executePush(p.nodeId, p.displayName, pendingDrop.filePath, pendingDrop.fileName)}
              >
                {p.displayName}
              </button>
            ))}
            <button
              type="button"
              className="btn sm ghost"
              style={{ height: 22, padding: "0 6px", fontSize: 11 }}
              onClick={() => setPendingDrop(null)}
            >
              取消
            </button>
          </div>
        </div>
      ) : (
        (hover || flash || fileDragOver || Boolean(dropStatus)) && (
          <div className="pet-bubble">
            {headline.title}
            {headline.sub && <small>{headline.sub}</small>}
          </div>
        )
      )}
      <div
        className="pet-hit"
        style={
          fileDragOver
            ? {
                outline: "2px dashed rgba(96, 165, 250, 0.85)",
                outlineOffset: -4,
                borderRadius: 22,
                background: "rgba(59, 130, 246, 0.14)",
              }
            : undefined
        }
        onMouseEnter={() => {
          setHover(true);
          desktop?.setClickThrough(false);
        }}
        onMouseLeave={() => {
          setHover(false);
          if (!drag.current && !latestInboxFile && !pendingDrop && !fileDragOver) {
            desktop?.setClickThrough(true);
          }
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onContextMenu={(e) => {
          e.preventDefault();
          desktop?.petMenu();
        }}
      >
        <KivoAvatar mood={mood} size={settings.petSize} look={look} activity={petActivity} />
        {approvals > 0 && <span className="pet-badge">{approvals}</span>}
      </div>
    </div>
  );
}
