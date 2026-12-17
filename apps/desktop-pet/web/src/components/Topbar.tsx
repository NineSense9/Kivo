import { ChevronRight, Minus, Phone, RefreshCw, Square, X } from "lucide-react";
import { desktop } from "../lib/desktop";
import { fmtTps } from "../lib/format";

interface TopbarProps {
  crumbs: string[];
  workingCount: number;
  totalTps: number;
  onRefresh: () => void;
  onCall: () => void;
}

export function Topbar({ crumbs, workingCount, totalTps, onRefresh, onCall }: TopbarProps) {
  return (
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
      {desktop && (
        <div className="win-controls">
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
    </header>
  );
}
