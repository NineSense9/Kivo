import {useState,useEffect} from "react";
import {useToast} from "./ui";
import {PermissionMode} from "../components/PermissionMode";
import { ChevronRight, Minus, OctagonX, Phone, RefreshCw, Search, Square, X } from "lucide-react";
import { desktop } from "../lib/desktop";
import { fmtTps } from "../lib/format";
import { useKivo } from "../lib/store";

interface TopbarProps {
  crumbs: string[];
  workingCount: number;
  totalTps: number;
  onRefresh: () => void;
  onCall: () => void;
  onOpenSearch: () => void;
}

export function Topbar({ crumbs, workingCount, totalTps, onRefresh, onCall, onOpenSearch }: TopbarProps) {
  const { nodes, cuaEmergencyStop } = useKivo();
  const [toast,showStop]=useToast();
  const [hotkey,setHotkey]=useState(false);
  useEffect(()=>{void desktop?.cuaShortcut?.().then(setHotkey).catch(()=>setHotkey(false))},[]);
  const cuaActive = nodes.some((n) => n.cuaActive);
  return (
    <>
      <header className="topbar">
        <div className="crumbs">
          {crumbs.map((c, i) => (
            <span key={i} className="hstack" style={{ gap: 8 }}>
              {i > 0 && <ChevronRight />}
              {i === crumbs.length - 1 ? <b>{c}</b> : <span>{c}</span>}
            </span>
          ))}
        </div>
        <div className="spacer" />
        {toast}
        {cuaActive && (
          <button
            type="button"
            className="btn sm cua-stop-btn no-drag"
            onClick={() => void cuaEmergencyStop("顶栏急停").then(r=>showStop(r.message))}
            title={hotkey ? "停止所有节点桌面操作 · Ctrl+Alt+S" : "全局热键未启用 · 点击停止桌面操作"}
          >
            <OctagonX />
            急停桌面
          </button>
        )}
        <PermissionMode compact/><button type="button" className="topbar-search no-drag" onClick={onOpenSearch} title="快速搜索 Agent、会话与命令 (Ctrl+K)">
          <Search style={{ width: 13, height: 13 }} />
          <span>快速跳转…</span>
          <kbd className="kbd">Ctrl K</kbd>
        </button>
        <div className="topbar-ticker no-drag">
          <span className={`dot ${workingCount > 0 ? "run" : "muted"}`} />
          {workingCount > 0 ? (
            <>
              {workingCount} 个 Agent 正在工作
              {totalTps > 0 && (
                <span className="num" style={{ color: "#a5c8ff" }}>
                  · {fmtTps(totalTps)} tok/s
                </span>
              )}
            </>
          ) : (
            "所有 Agent 空闲"
          )}
        </div>
        <button className="btn sm ghost icon" title="重新探测" onClick={onRefresh}>
          <RefreshCw />
        </button>
        <button className="btn sm primary" onClick={onCall}>
          <Phone />
          呼叫 Kivo
        </button>
        {desktop && <div className="win-controls-slot" aria-hidden="true" />}
      </header>
      {desktop && (
        <div className="win-controls win-controls-floating">
          <button className="win-btn" onClick={() => desktop?.windowControl("minimize")} title="最小化">
            <Minus />
          </button>
          <button className="win-btn" onClick={() => desktop?.windowControl("maximize")} title="最大化">
            <Square style={{ width: 12, height: 12 }} />
          </button>
          <button className="win-btn close" onClick={() => desktop?.windowControl("close")} title="关闭">
            <X />
          </button>
        </div>
      )}
    </>
  );
}
