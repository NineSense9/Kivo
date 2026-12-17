import { useEffect, useId, useState, type ReactNode } from "react";
import { Apple, Laptop, Monitor, Server } from "lucide-react";
import { KivoBot, type BotMood } from "./KivoBot";
import { PixelBot } from "./pixel/PixelBot";
import type { PixelActivity } from "./pixel/sprites";
import { activityFor, activityForMood } from "../lib/activity";
import { agentMeta, moodFor, STATE_META } from "../lib/agents";
import { fmtTps } from "../lib/format";
import type { AgentState } from "../lib/types";
import { useKivo } from "../lib/store";

export function StatePill({ state, small }: { state: AgentState; small?: boolean }) {
  const meta = STATE_META[state];
  return (
    <span className={`pill ${meta.tone}${small ? " sm" : ""}`}>
      <span className={`dot ${meta.tone}`} />
      {meta.label}
    </span>
  );
}

export function StateDot({ state }: { state: AgentState }) {
  return <span className={`dot ${STATE_META[state].tone}`} />;
}

export function TpsChip({ value, live = true, compact = false }: { value?: number; live?: boolean; compact?: boolean }) {
  if (!value || value <= 0) return null;
  return (
    <span className={`tps-chip${compact ? " compact" : ""}`} title={`实时输出速度 ${fmtTps(value)} tok/s`}>
      {live && (
        <span className="tps-bars">
          <i />
          <i />
          <i />
        </span>
      )}
      {fmtTps(value)}
      {!compact && <span className="unit">tok/s</span>}
    </span>
  );
}

export function Sparkline({
  data,
  width = 120,
  height = 36,
  color = "#60a5fa",
  fill = true,
}: {
  data: number[];
  width?: number;
  height?: number;
  color?: string;
  fill?: boolean;
}) {
  const rawId = useId();
  if (data.length < 2) return <svg width={width} height={height} />;
  const max = Math.max(...data, 1);
  const min = Math.min(...data, 0);
  const span = Math.max(1, max - min);
  const step = width / (data.length - 1);
  const pts = data.map((v, i) => [i * step, height - 3 - ((v - min) / span) * (height - 6)] as const);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  const id = `sp${rawId.replace(/[^a-zA-Z0-9]/g, "")}`;
  const last = pts[pts.length - 1];
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ display: "block", overflow: "visible" }}>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.32" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {fill && <path d={`${line} L${width} ${height} L0 ${height} Z`} fill={`url(#${id})`} />}
      <path d={line} fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={last[0]} cy={last[1]} r="2.6" fill={color} />
    </svg>
  );
}

export function Switch({ on, onChange, disabled }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      className={`switch${on ? " on" : ""}`}
      onClick={() => !disabled && onChange(!on)}
      aria-pressed={on}
      style={disabled ? { opacity: 0.4, cursor: "not-allowed" } : undefined}
    />
  );
}

/** A robot styled for a specific agent — pixel (animated per job) or vector. */
export function AgentBot({
  type,
  state,
  size = 40,
  lastActivityMs,
  look,
  shadow,
  tool,
  step,
  activity,
  seed,
}: {
  type: string;
  state: AgentState;
  size?: number;
  lastActivityMs?: number;
  look?: { x: number; y: number };
  shadow?: boolean;
  tool?: string;
  step?: string;
  activity?: PixelActivity;
  seed?: string;
}) {
  const { settings } = useKivo();
  const meta = agentMeta(type);
  if (settings.botStyle === "pixel") {
    const act = activity ?? activityFor(state, { tool, step, lastActivityMs });
    return <PixelBot activity={act} size={size} accent={meta.accent} body={settings.botBody} look={look} seed={seed ?? type} />;
  }
  const mood: BotMood = moodFor(state, lastActivityMs);
  return <KivoBot mood={mood} size={size} accent={meta.accent} body={settings.botBody} look={look} shadow={shadow ?? size > 48} />;
}

/** The main Kivo character (pet, popover, call, chat). */
export function KivoAvatar({
  mood,
  size = 64,
  look,
  amplitude,
  shadow,
  activity,
}: {
  mood: BotMood;
  size?: number;
  look?: { x: number; y: number };
  amplitude?: number;
  shadow?: boolean;
  activity?: PixelActivity;
}) {
  const { settings } = useKivo();
  if (settings.botStyle === "pixel") {
    return <PixelBot activity={activity ?? activityForMood(mood)} size={size} accent={settings.botAccent} body={settings.botBody} look={look} seed="kivo" />;
  }
  return <KivoBot mood={mood} size={size} accent={settings.botAccent} body={settings.botBody} look={look} amplitude={amplitude} shadow={shadow} />;
}

export function OsIcon({ platform, tags }: { platform: string; tags?: string[] }) {
  if (tags?.includes("server") || platform === "linux") return <Server />;
  if (platform === "darwin") return <Apple />;
  if (tags?.includes("laptop")) return <Laptop />;
  return <Monitor />;
}

export function Empty({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      {icon}
      <div className="empty-title">{title}</div>
      {children && <div style={{ maxWidth: 460 }}>{children}</div>}
    </div>
  );
}

export function useToast(): [ReactNode, (msg: string) => void] {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 3200);
    return () => clearTimeout(t);
  }, [msg]);
  return [msg ? <div className="toast">{msg}</div> : null, setMsg];
}
