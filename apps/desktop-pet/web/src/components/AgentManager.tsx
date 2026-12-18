import { CheckCircle2, Eye, EyeOff, SlidersHorizontal, X } from "lucide-react";
import { AgentIcon, StateDot, Switch } from "./ui";
import { groupAgents } from "../lib/aggregate";
import { STATE_META } from "../lib/agents";
import { useKivo } from "../lib/store";

export function AgentManagerList({ compact = false }: { compact?: boolean }) {
  const { nodes, settings, setAgentVisible, setHiddenAgents } = useKivo();
  const all = groupAgents(nodes, { includeAllKnown: true });
  const hiddenSet = new Set(settings.hiddenAgents ?? []);
  const enabledCount = all.filter((g) => !hiddenSet.has(g.type)).length;

  const showInstalledOnly = () => {
    const toHide = all.filter((g) => !g.installed).map((g) => g.type);
    void setHiddenAgents(toHide);
  };

  const showAll = () => {
    void setHiddenAgents([]);
  };

  return (
    <div className="agent-mgr">
      <div className="agent-mgr-bar">
        <span className="muted" style={{ fontSize: 12 }}>
          已开启 <b style={{ color: "var(--text-0)" }}>{enabledCount}</b> / {all.length} 个 Agent（隐藏后将从侧栏、工位、派发、桌宠与 AI 汇报中同步隐藏）
        </span>
        <div className="hstack" style={{ gap: 6, flexShrink: 0 }}>
          <button type="button" className="btn sm ghost" onClick={showInstalledOnly}>
            <EyeOff />
            仅显示已安装
          </button>
          {hiddenSet.size > 0 && (
            <button type="button" className="btn sm ghost" onClick={showAll}>
              <Eye />
              全部开启
            </button>
          )}
        </div>
      </div>

      <div className={`agent-mgr-list${compact ? " compact" : ""}`}>
        {all.map((g) => {
          const visible = !hiddenSet.has(g.type);
          return (
            <div key={g.type} className={`agent-mgr-row${visible ? "" : " is-hidden"}`}>
              <AgentIcon type={g.type} size={34} />
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="hstack" style={{ gap: 8, flexWrap: "wrap" }}>
                  <span style={{ fontWeight: 700, fontSize: 13.5 }}>{g.meta.name}</span>
                  <span className="dim" style={{ fontSize: 11.5 }}>{g.meta.vendor}</span>
                  {g.installed ? (
                    <span className="pill sm ok">
                      <CheckCircle2 style={{ width: 11, height: 11 }} />
                      已安装
                    </span>
                  ) : (
                    <span className="tag">未安装</span>
                  )}
                  {g.canDispatch && <span className="tag">可派活</span>}
                  {g.active.length > 0 && (
                    <span className="pill sm run">
                      <StateDot state={g.state} />
                      {STATE_META[g.state].label}
                    </span>
                  )}
                </div>
                <div className="muted truncate" style={{ fontSize: 12, marginTop: 2 }}>
                  {g.meta.blurb}
                </div>
              </div>
              <Switch on={visible} onChange={(on) => void setAgentVisible(g.type, on)} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function AgentManagerModal({ onClose }: { onClose: () => void }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" style={{ width: 580 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="modal-title hstack" style={{ gap: 8 }}>
            <SlidersHorizontal style={{ width: 17, height: 17, color: "#93c5fd" }} />
            管理显示的 Agent
          </div>
          <button className="btn ghost icon sm" onClick={onClose}>
            <X />
          </button>
        </div>
        <div className="modal-body">
          <AgentManagerList compact />
        </div>
        <div className="modal-foot">
          <button className="btn primary" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </div>
  );
}
