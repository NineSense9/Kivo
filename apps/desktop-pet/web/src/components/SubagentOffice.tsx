import { Users } from "lucide-react";
import { PixelBot } from "./pixel/PixelBot";
import { ACTIVITY_LABEL, type PixelActivity } from "./pixel/sprites";
import { StateDot } from "./ui";
import { activityFor } from "../lib/activity";
import { agentMeta } from "../lib/agents";
import { relTime } from "../lib/format";
import { useKivo } from "../lib/store";
import type { SubagentSnapshot } from "../lib/types";

interface Props {
  adapterType: string;
  subagents: SubagentSnapshot[];
  subtitle?: string;
}

/** Crisp pixel-art monitor + keyboard + desk prop sitting in front of each subagent robot. */
function PixelDeskComputer({
  activity,
  accent,
  propIndex,
  active,
}: {
  activity: PixelActivity;
  accent: string;
  propIndex: number;
  active: boolean;
}) {
  const screenColor =
    activity === "error"
      ? "#f87171"
      : activity === "done"
        ? "#34d399"
        : activity === "terminal"
          ? "#4ade80"
          : activity === "thinking"
            ? "#c4b5fd"
            : activity === "searching"
              ? "#38bdf8"
              : accent;

  return (
    <svg
      className={`desk-pc${active ? " live" : ""}`}
      width="74"
      height="58"
      viewBox="0 0 37 29"
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      {/* Soft screen glow cast onto desk */}
      {active && <rect x="4" y="18" width="24" height="3" fill={screenColor} opacity="0.16" />}

      {/* Monitor outer bezel */}
      <rect x="7" y="2" width="22" height="15" fill="#1b2334" />
      <rect x="8" y="1" width="20" height="1" fill="#2d3952" />
      <rect x="7" y="16" width="22" height="1" fill="#0f1420" />
      <rect x="8" y="3" width="20" height="12" fill="#0a0f1a" />

      {/* Screen contents tailored to what the subagent is doing */}
      {activity === "terminal" ? (
        <g>
          <rect x="10" y="5" width="3" height="1" fill="#4ade80" />
          <rect x="14" y="5" width="8" height="1" fill="#94a3b8" />
          <rect x="10" y="7" width="12" height="1" fill="#475569" />
          <rect x="10" y="9" width="9" height="1" fill="#64748b" />
          <rect className="pc-blink" x="10" y="11" width="3" height="2" fill="#4ade80" />
        </g>
      ) : activity === "done" ? (
        <g>
          <rect x="15" y="9" width="2" height="2" fill="#34d399" />
          <rect x="17" y="10" width="2" height="2" fill="#34d399" />
          <rect x="19" y="8" width="2" height="2" fill="#34d399" />
          <rect x="21" y="6" width="2" height="2" fill="#34d399" />
        </g>
      ) : activity === "error" ? (
        <g>
          <rect x="17" y="5" width="2" height="5" fill="#f87171" />
          <rect className="pc-blink" x="17" y="11" width="2" height="2" fill="#f87171" />
        </g>
      ) : activity === "operating" ? (
        <g>
          <rect x="9" y="4" width="18" height="2" fill="#1e293b" />
          <rect x="10" y="4" width="1" height="1" fill="#f87171" />
          <rect x="12" y="4" width="1" height="1" fill="#fbbf24" />
          <rect x="14" y="4" width="1" height="1" fill="#34d399" />
          <rect x="10" y="7" width="7" height="6" fill={screenColor} opacity="0.55" />
          <rect x="19" y="7" width="7" height="2" fill="#94a3b8" opacity="0.65" />
          <rect x="19" y="10" width="5" height="2" fill="#64748b" opacity="0.65" />
          <rect className="pc-scan" x="14" y="9" width="2" height="2" fill="#ffffff" />
        </g>
      ) : activity === "searching" ? (
        <g>
          <rect x="10" y="5" width="14" height="2" fill="#1e293b" />
          <rect x="11" y="5" width="7" height="1" fill="#38bdf8" />
          <rect className="pc-scan" x="10" y="8" width="16" height="1" fill="#38bdf8" opacity="0.85" />
          <rect x="10" y="10" width="11" height="1" fill="#475569" />
          <rect x="10" y="12" width="14" height="1" fill="#475569" />
        </g>
      ) : activity === "thinking" ? (
        <g>
          <rect className="pc-dot1" x="13" y="8" width="2" height="2" fill="#c4b5fd" />
          <rect className="pc-dot2" x="17" y="8" width="2" height="2" fill="#c4b5fd" />
          <rect className="pc-dot3" x="21" y="8" width="2" height="2" fill="#c4b5fd" />
        </g>
      ) : (
        <g>
          <rect x="10" y="5" width="6" height="1" fill={screenColor} />
          <rect x="17" y="5" width="7" height="1" fill="#64748b" />
          <rect x="11" y="7" width="11" height="1" fill="#93c5fd" opacity="0.85" />
          <rect x="11" y="9" width="8" height="1" fill="#c4b5fd" opacity="0.8" />
          <rect className="pc-blink" x="20" y="9" width="2" height="1" fill="#ffffff" />
          <rect x="10" y="11" width="13" height="1" fill="#475569" />
        </g>
      )}

      {/* Power LED */}
      <rect x="27" y="15" width="1" height="1" fill={active ? screenColor : "#475569"} />

      {/* Monitor neck & base */}
      <rect x="16" y="17" width="4" height="2" fill="#29344a" />
      <rect x="13" y="19" width="10" height="1" fill="#374663" />

      {/* Desk surface */}
      <rect x="0" y="20" width="37" height="2" fill="#2c364d" />
      <rect x="0" y="22" width="37" height="2" fill="#1a2132" />
      <rect x="2" y="24" width="2" height="5" fill="#151b29" />
      <rect x="33" y="24" width="2" height="5" fill="#151b29" />

      {/* Pixel keyboard */}
      <rect x="3" y="19" width="9" height="1" fill="#475569" />
      <rect x="4" y="19" width="1" height="1" fill="#94a3b8" />
      <rect x="6" y="19" width="1" height="1" fill="#94a3b8" />
      <rect x="8" y="19" width="2" height="1" fill="#94a3b8" />

      {/* Seat personality desk prop (coffee / plant / lamp / sticky note) */}
      {propIndex % 4 === 0 && (
        <g>
          {/* Steaming coffee mug */}
          <rect x="30" y="17" width="3" height="3" fill="#e2e8f0" />
          <rect x="33" y="18" width="1" height="1" fill="#cbd5e1" />
          {active && <rect className="pc-blink" x="31" y="15" width="1" height="1" fill="#94a3b8" opacity="0.65" />}
        </g>
      )}
      {propIndex % 4 === 1 && (
        <g>
          {/* Mini pixel succulent */}
          <rect x="30" y="18" width="4" height="2" fill="#b45309" />
          <rect x="31" y="16" width="2" height="2" fill="#34d399" />
          <rect x="30" y="17" width="1" height="1" fill="#10b981" />
          <rect x="33" y="17" width="1" height="1" fill="#10b981" />
        </g>
      )}
      {propIndex % 4 === 2 && (
        <g>
          {/* Warm mini desk lamp */}
          <rect x="31" y="19" width="3" height="1" fill="#64748b" />
          <rect x="32" y="15" width="1" height="4" fill="#64748b" />
          <rect x="30" y="14" width="3" height="2" fill="#fbbf24" />
        </g>
      )}
      {propIndex % 4 === 3 && (
        <g>
          {/* Sticky note on monitor corner */}
          <rect x="26" y="3" width="3" height="3" fill="#fde047" />
          <rect x="27" y="4" width="1" height="1" fill="#ca8a04" />
        </g>
      )}
    </svg>
  );
}

/** A row of pixel robots seated in front of glowing pixel computers, one workstation per subagent. */
export function SubagentOffice({ adapterType, subagents, subtitle }: Props) {
  const { settings } = useKivo();
  const meta = agentMeta(adapterType);
  if (subagents.length === 0) return null;

  const activeCount = subagents.filter((s) => s.state === "running" || s.state === "thinking").length;

  return (
    <section className="card suboffice-card" style={{ ["--accent" as string]: meta.accent }}>
      <div className="card-head suboffice-head">
        <div className="card-title">
          <Users />
          子代理工位
          <span className="tl-count num">{subagents.length}</span>
          {activeCount > 0 && <span className="pill sm run">{activeCount} 个协同工作中</span>}
        </div>
        <span className="card-sub">{subtitle ?? "每个子代理拥有独立电脑工位与实时动作"}</span>
      </div>

      <div className="suboffice-floor">
        <div className="suboffice-row">
          {subagents.map((sub, idx) => {
            const active = sub.state === "running" || sub.state === "thinking";
            const act = activityFor(sub.state, { tool: sub.currentTool, step: sub.task });
            return (
              <div key={sub.id} className={`desk-unit${active ? " active" : ""}${sub.state === "done" ? " done" : ""}`}>
                <div className="desk-spotlight" aria-hidden="true" />
                <div className="desk-bubble truncate" title={sub.task ?? sub.role}>
                  {sub.task ?? (sub.state === "done" ? "任务已完成 ✓" : ACTIVITY_LABEL[act])}
                </div>

                <div className="workstation-scene">
                  <div className="workstation-bot">
                    <PixelBot activity={act} size={52} accent={meta.accent} body={settings.botBody} seed={`sub-${sub.id}`} />
                  </div>
                  <div className="workstation-pc">
                    <PixelDeskComputer activity={act} accent={meta.accent} propIndex={idx} active={active} />
                  </div>
                </div>

                <div className="desk-plate">
                  <div className="desk-plate-top">
                    <StateDot state={sub.state} />
                    <span className="desk-plate-role truncate" title={sub.role}>
                      {sub.role}
                    </span>
                  </div>
                  <div className="desk-plate-sub">
                    <span>{ACTIVITY_LABEL[act]}</span>
                    <span className="dim">· {relTime(sub.updatedAt ?? sub.startedAt)}</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
