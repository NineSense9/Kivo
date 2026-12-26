import { Users } from "lucide-react";
import { SeatedDeskBot } from "./pixel/SeatedDeskBot";
import { ACTIVITY_LABEL } from "./pixel/sprites";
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
  compact?: boolean;
}

/**
 * Connected pixel-art studio bench where each spawned subagent has its own seated robot
 * working at a glowing computer, lined up side-by-side in neat rows.
 */
export function SubagentOffice({ adapterType, subagents, subtitle, compact }: Props) {
  const { settings } = useKivo();
  const meta = agentMeta(adapterType);
  if (subagents.length === 0) return null;

  const activeCount = subagents.filter((s) => s.state === "running" || s.state === "thinking").length;

  return (
    <section className={`card suboffice-card${compact ? " compact" : ""}`} style={{ ["--accent" as string]: meta.accent }}>
      {!compact && (
        <div className="card-head suboffice-head">
          <div className="card-title">
            <Users />
            子代理办公区
            <span className="tl-count num">{subagents.length}</span>
            {activeCount > 0 && <span className="pill sm run">{activeCount} 个正在工位干活</span>}
          </div>
          <span className="card-sub">{subtitle ?? "开几个子代理，就有几个像素小机器人坐一排电脑前协同工作"}</span>
        </div>
      )}

      <div className="suboffice-floor">
        <div className="suboffice-ceiling" aria-hidden="true" />
        <div className="suboffice-bench">
          {subagents.map((sub, idx) => {
            const active = sub.state === "running" || sub.state === "thinking";
            const act = activityFor(sub.state, { tool: sub.currentTool, step: sub.task });
            return (
              <div key={sub.id} className={`seat-bay${active ? " active" : ""}${sub.state === "done" ? " done" : ""}`}>
                {/* Warm hanging studio pendant above each active workstation */}
                <div className="seat-lamp" aria-hidden="true">
                  <span className="seat-lamp-cord" />
                  <span className="seat-lamp-shade" />
                  <span className="seat-lamp-cone" />
                </div>

                {/* Floating task bubble */}
                <div className="seat-bubble truncate" title={sub.task ?? sub.role}>
                  {sub.task ?? (sub.state === "done" ? "任务已完成 ✓" : ACTIVITY_LABEL[act])}
                </div>

                {/* Seated pixel robot in chair working at its glowing pixel computer */}
                <div className="seat-stage">
                  <SeatedDeskBot
                    activity={act}
                    accent={meta.accent}
                    body={settings.botBody}
                    seatIndex={idx}
                    width={148}
                    seed={`seat-${sub.id}-${idx}`}
                    variant={settings.agentBotVariant === "signature" ? "v2" : "v1"}
                    agentType={adapterType}
                    light={settings.surface === "light"}
                  />
                </div>

                {/* Desk nameplate */}
                <div className="seat-plate">
                  <div className="seat-plate-top">
                    <StateDot state={sub.state} />
                    <span className="seat-plate-role truncate" title={sub.role}>
                      {sub.role}
                    </span>
                    <span className="seat-idx num">#{idx + 1}</span>
                  </div>
                  <div className="seat-plate-sub">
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
