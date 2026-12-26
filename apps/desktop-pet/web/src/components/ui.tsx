import { useEffect, useId, useState, type ReactNode } from "react";
import { Apple, Laptop, Monitor, Server } from "lucide-react";
import { KivoBot, type BotMood } from "./KivoBot";
import { KivoBlob } from "./KivoBlob";
import { PixelBot } from "./pixel/PixelBot";
import type { PixelActivity } from "./pixel/sprites";
import { activityFor } from "../lib/activity";
import { agentMeta, moodFor, STATE_META } from "../lib/agents";
import { fmtTps } from "../lib/format";
import type { AgentState } from "../lib/types";
import workbuddyIcon from "../assets/workbuddy.png";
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
    // Idle for 10–30 min: occasional stretch. Past 30 min activityFor() already switches to "sleeping".
    const longIdle =
      act === "idle" && lastActivityMs !== undefined && Date.now() - lastActivityMs > 10 * 60_000;
    return (
      <PixelBot
        activity={act}
        size={size}
        accent={meta.accent}
        body={settings.botBody}
        look={look}
        seed={seed ?? type}
        longIdle={longIdle}
        reduced={settings.reduced}
      />
    );
  }
  const mood: BotMood = moodFor(state, lastActivityMs);
  return (
    <KivoBot
      mood={mood}
      size={size}
      accent={meta.accent}
      body={settings.botBody}
      look={look}
      shadow={shadow ?? size > 48}
      reduced={settings.reduced}
    />
  );
}

/** The main Kivo character (pet, popover, call, chat): a soft bean with a cyan mark. */
export function KivoAvatar({
  mood,
  size = 64,
  look,
  amplitude,
  shadow,
}: {
  mood: BotMood;
  size?: number;
  look?: { x: number; y: number };
  amplitude?: number;
  shadow?: boolean;
  activity?: PixelActivity;
}) {
  const { settings } = useKivo();
  return <KivoBlob mood={mood} size={size} accent={settings.botAccent} body={settings.botBody} look={look} amplitude={amplitude} shadow={shadow ?? size > 48} />;
}

const ANTIGRAVITY_COLOR_SVG =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><mask height="23" id="m0" maskUnits="userSpaceOnUse" width="24" x="0" y="1"><path d="M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z" fill="#fff"/></mask><g mask="url(#m0)"><g filter="url(#f1)"><path d="M-1.018-3.992c-.408 3.591 2.686 6.89 6.91 7.37 4.225.48 7.98-2.043 8.387-5.633.408-3.59-2.686-6.89-6.91-7.37-4.225-.479-7.98 2.043-8.387 5.633z" fill="#FFE432"/></g><g filter="url(#f2)"><path d="M15.269 7.747c1.058 4.557 5.691 7.374 10.348 6.293 4.657-1.082 7.575-5.653 6.516-10.21-1.058-4.556-5.691-7.374-10.348-6.292-4.657 1.082-7.575 5.653-6.516 10.21z" fill="#FC413D"/></g><g filter="url(#f3)"><path d="M-12.443 10.804c1.338 4.703 7.36 7.11 13.453 5.378 6.092-1.733 9.947-6.95 8.61-11.652C8.282-.173 2.26-2.58-3.833-.848-9.925.884-13.78 6.1-12.443 10.804z" fill="#00B95C"/></g><g filter="url(#f5)"><path d="M-7.608 14.703c3.352 3.424 9.126 3.208 12.896-.483 3.77-3.69 4.108-9.459.756-12.883C2.69-2.087-3.083-1.871-6.853 1.82c-3.77 3.69-4.108 9.458-.755 12.883z" fill="#00B95C"/></g><g filter="url(#f6)"><path d="M9.932 27.617c1.04 4.482 5.384 7.303 9.7 6.3 4.316-1.002 6.971-5.448 5.93-9.93-1.04-4.483-5.384-7.304-9.7-6.301-4.316 1.002-6.971 5.448-5.93 9.93z" fill="#3186FF"/></g><g filter="url(#f7)"><path d="M2.572-8.185C.392-3.329 2.778 2.472 7.9 4.771c5.122 2.3 11.042.227 13.222-4.63 2.18-4.855-.205-10.656-5.327-12.955-5.122-2.3-11.042-.227-13.222 4.63z" fill="#FBBC04"/></g><g filter="url(#f8)"><path d="M-3.267 38.686c-5.277-2.072 3.742-19.117 5.984-24.83 2.243-5.712 8.34-8.664 13.616-6.592 5.278 2.071 11.533 13.482 9.29 19.195-2.242 5.713-23.613 14.298-28.89 12.227z" fill="#3186FF"/></g><g filter="url(#f9)"><path d="M28.71 17.471c-1.413 1.649-5.1.808-8.236-1.878-3.135-2.687-4.531-6.201-3.118-7.85 1.412-1.649 5.1-.808 8.235 1.878s4.532 6.2 3.119 7.85z" fill="#749BFF"/></g><g filter="url(#f10)"><path d="M18.163 9.077c5.81 3.93 12.502 4.19 14.946.577 2.443-3.612-.287-9.727-6.098-13.658-5.81-3.931-12.502-4.19-14.946-.577-2.443 3.612.287 9.727 6.098 13.658z" fill="#FC413D"/></g><g filter="url(#f11)"><path d="M-.915 2.684c-1.44 3.473-.97 6.967 1.05 7.804 2.02.837 4.824-1.3 6.264-4.772 1.44-3.473.97-6.967-1.05-7.804-2.02-.837-4.824 1.3-6.264 4.772z" fill="#FFEE48"/></g></g><defs><filter color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse" height="17.587" id="f1" width="19.838" x="-3.288" y="-11.917"><feGaussianBlur stdDeviation="1.117"/></filter><filter color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse" height="38.565" id="f2" width="38.9" x="4.251" y="-13.493"><feGaussianBlur stdDeviation="5.4"/></filter><filter color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse" height="36.517" id="f3" width="40.955" x="-21.889" y="-10.592"><feGaussianBlur stdDeviation="4.591"/></filter><filter color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse" height="36.595" id="f5" width="36.632" x="-19.099" y="-10.278"><feGaussianBlur stdDeviation="4.591"/></filter><filter color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse" height="34.087" id="f6" width="33.533" x=".981" y="8.758"><feGaussianBlur stdDeviation="4.363"/></filter><filter color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse" height="35.276" id="f7" width="35.978" x="-6.143" y="-21.659"><feGaussianBlur stdDeviation="3.954"/></filter><filter color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse" height="46.523" id="f8" width="45.114" x="-11.96" y="-.46"><feGaussianBlur stdDeviation="3.531"/></filter><filter color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse" height="24.054" id="f9" width="25.094" x="10.485" y=".58"><feGaussianBlur stdDeviation="3.159"/></filter><filter color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse" height="30.007" id="f10" width="33.508" x="5.833" y="-12.467"><feGaussianBlur stdDeviation="2.669"/></filter><filter color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse" height="26.151" id="f11" width="22.194" x="-8.355" y="-8.876"><feGaussianBlur stdDeviation="3.303"/></filter></defs></svg>`
  );

const BRAND_SVGS: Record<string, { path: string; viewBox?: string; scale: number; fill?: string }> = {
  // Official DeepSeek Harness (DSH) black whale mark (from @deepseek-ai/dsh-web-frontend favicon.svg)
  dsh: {
    viewBox: "0 0 50 50",
    scale: 0.74,
    fill: "#0a0c10",
    path: "M48.8354 10.0479C48.3232 9.79199 48.1025 10.2798 47.8032 10.5278C47.7007 10.6079 47.6143 10.7119 47.5273 10.8076C46.7793 11.624 45.9048 12.1597 44.7622 12.0957C43.0923 12 41.666 12.5356 40.4058 13.8398C40.1377 12.2319 39.2476 11.272 37.8926 10.6558C37.1836 10.3359 36.4668 10.0156 35.9702 9.31982C35.6235 8.82373 35.5293 8.27197 35.356 7.72754C35.2456 7.3999 35.1353 7.06396 34.7651 7.00781C34.3633 6.94385 34.2056 7.2876 34.0479 7.57568C33.418 8.75195 33.1733 10.0479 33.1973 11.3599C33.2524 14.312 34.4736 16.6641 36.8999 18.3359C37.1758 18.5278 37.2466 18.7197 37.1597 19C36.9946 19.5757 36.7974 20.1357 36.624 20.7119C36.5137 21.0801 36.3486 21.1597 35.9624 21C34.6309 20.4321 33.481 19.5918 32.4644 18.5757C30.7393 16.8721 29.1792 14.9917 27.2334 13.52C26.7764 13.1758 26.3193 12.856 25.8467 12.5518C23.8618 10.584 26.1069 8.96777 26.627 8.77588C27.1704 8.57568 26.8159 7.8877 25.0591 7.896C23.3022 7.90381 21.6953 8.50391 19.647 9.30371C19.3477 9.42383 19.0322 9.51172 18.7095 9.58398C16.8501 9.22363 14.9199 9.14355 12.9033 9.37598C9.10596 9.80762 6.07275 11.6396 3.84326 14.7681C1.16455 18.5278 0.53418 22.7998 1.30664 27.2559C2.11768 31.9521 4.46582 35.8398 8.07373 38.8799C11.8159 42.0322 16.1255 43.5762 21.041 43.2803C24.0269 43.104 27.3516 42.6963 31.1016 39.4561C32.0469 39.936 33.0396 40.1279 34.686 40.272C35.9546 40.3921 37.1758 40.208 38.1211 40.0078C39.6021 39.688 39.4995 38.2881 38.9639 38.0322C34.623 35.9678 35.5762 36.8081 34.71 36.1279C36.9155 33.4639 40.2402 30.6958 41.54 21.728C41.6426 21.0161 41.5557 20.5679 41.54 19.9917C41.5322 19.6396 41.6108 19.5039 42.0049 19.4639C43.0923 19.3359 44.1479 19.0317 45.1167 18.4878C47.9292 16.9199 49.064 14.3438 49.3315 11.2559C49.3711 10.7837 49.3237 10.2959 48.8354 10.0479ZM24.3262 37.8398C20.1196 34.4639 18.0791 33.3521 17.2358 33.3999C16.4482 33.4482 16.5898 34.3682 16.7632 34.9678C16.9443 35.5601 17.1812 35.9683 17.5117 36.4878C17.7402 36.832 17.8979 37.3442 17.2832 37.728C15.9282 38.584 13.5728 37.4399 13.4624 37.3838C10.7207 35.7358 8.42822 33.5601 6.81348 30.584C5.25342 27.7197 4.34766 24.6479 4.19775 21.3677C4.1582 20.5757 4.38672 20.2959 5.15869 20.1519C6.17529 19.96 7.22314 19.9199 8.23926 20.0718C12.5327 20.7119 16.1885 22.6719 19.2529 25.7759C21.002 27.5439 22.3252 29.6558 23.6885 31.7202C25.1377 33.9121 26.6978 36 28.6831 37.7119C29.3843 38.312 29.9434 38.7681 30.479 39.104C28.8643 39.2881 26.1699 39.3281 24.3262 37.8398ZM26.3433 24.6001C26.3433 24.248 26.6191 23.9678 26.9658 23.9678C27.0444 23.9678 27.1152 23.9839 27.1782 24.0078C27.2651 24.04 27.3438 24.0879 27.4067 24.1602C27.5171 24.272 27.5801 24.4321 27.5801 24.6001C27.5801 24.9521 27.3042 25.2319 26.9575 25.2319C26.6108 25.2319 26.3433 24.9521 26.3433 24.6001ZM32.6064 27.8799C32.2046 28.0479 31.8027 28.1919 31.4165 28.208C30.8179 28.2397 30.1641 27.9922 29.8096 27.688C29.2583 27.2158 28.8643 26.9521 28.6987 26.1279C28.6279 25.7759 28.6675 25.2319 28.7305 24.9199C28.8721 24.248 28.7144 23.8159 28.2495 23.4238C27.8716 23.104 27.3911 23.0161 26.8633 23.0161C26.666 23.0161 26.4849 22.9277 26.3511 22.856C26.1304 22.7441 25.9492 22.4639 26.1226 22.1201C26.1777 22.0078 26.4458 21.7358 26.5088 21.688C27.2256 21.272 28.0527 21.4077 28.8169 21.7197C29.5259 22.0161 30.0615 22.5601 30.834 23.3281C31.6216 24.2559 31.7632 24.5117 32.2124 25.208C32.5669 25.752 32.8901 26.312 33.1104 26.9521C33.2446 27.3521 33.0713 27.6802 32.6064 27.8799Z",
  },
  // Official OpenAI / Codex blossom mark
  codex: {
    scale: 0.64,
    fill: "#ffffff",
    path: "M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z",
  },
  // Claude starburst mark
  "claude-code": {
    scale: 0.66,
    fill: "#f5e6df",
    path: "M12 1.5l1.6 7.1 6.2-3.9-4.1 6 7.3 1.3-7.3 1.3 4.1 6-6.2-3.9L12 22.5l-1.6-7.1-6.2 3.9 4.1-6L1 12l7.3-1.3-4.1-6 6.2 3.9L12 1.5z",
  },
  // Cursor geometric isometric prism mark
  cursor: {
    scale: 0.66,
    fill: "#e0f2fe",
    path: "M12 2L3 7v10l9 5 9-5V7l-9-5zm0 2.3L18.7 8 12 11.7 5.3 8 12 4.3zM5 9.8l6 3.3v6.5l-6-3.3V9.8zm14 0v6.5l-6 3.3v-6.5l6-3.3z",
  },
};

/** Brand-accurate app icon for each agent client, with uniform optical sizing across all surfaces. */
export function AgentIcon({ type, size = 32 }: { type: string; size?: number }) {
  const { settings } = useKivo();
  const [failed, setFailed] = useState(false);
  const meta = agentMeta(type);
  const brand = BRAND_SVGS[type];
  useEffect(() => setFailed(false), [type, settings.localUrl]);

  const radius = Math.round(size * 0.28);

  if (type === "antigravity") {
    const imgPx = Math.round(size * 0.68);
    return (
      <span
        className="agent-icon agent-icon-antigravity"
        style={{ width: size, height: size, borderRadius: radius, ["--accent" as string]: meta.accent }}
        title={meta.name}
      >
        <img
          src={ANTIGRAVITY_COLOR_SVG}
          alt={meta.name}
          draggable={false}
          style={{ width: imgPx, height: imgPx, objectFit: "contain" }}
        />
      </span>
    );
  }

  if (type === "workbuddy") {
    return (
      <span
        className="agent-icon agent-icon-workbuddy fullbleed"
        style={{ width: size, height: size, borderRadius: radius, ["--accent" as string]: meta.accent }}
        title={meta.name}
      >
        <img src={workbuddyIcon} alt={meta.name} draggable={false} />
      </span>
    );
  }

  if (brand) {
    const svgPx = Math.round(size * brand.scale);
    return (
      <span
        className={`agent-icon agent-icon-${type}`}
        style={{ width: size, height: size, borderRadius: radius, ["--accent" as string]: meta.accent }}
        title={meta.name}
      >
        <svg width={svgPx} height={svgPx} viewBox={brand.viewBox ?? "0 0 24 24"} aria-hidden="true">
          <path d={brand.path} fill={brand.fill ?? "#ffffff"} fillRule="evenodd" />
        </svg>
      </span>
    );
  }

  return (
    <span
      className={`agent-icon agent-icon-${type}${!failed ? " fullbleed" : ""}`}
      style={{ width: size, height: size, borderRadius: radius, ["--accent" as string]: meta.accent }}
      title={meta.name}
    >
      {failed ? (
        <span className="agent-icon-mono" style={{ fontSize: Math.round(size * 0.36) }}>
          {meta.short.slice(0, 2)}
        </span>
      ) : (
        <img src={`${settings.localUrl}/api/icons/${type}?v=2`} alt={meta.name} draggable={false} onError={() => setFailed(true)} />
      )}
    </span>
  );
}

/** A small glowing dot with a progress ring around it. */
export function GlowDot({ state, progress, size = 26 }: { state: AgentState; progress?: { done: number; total: number }; size?: number }) {
  const tone = STATE_META[state].tone;
  const color =
    tone === "run" ? "#60a5fa" : tone === "think" ? "#b39dff" : tone === "warn" ? "#fbbf24" : tone === "err" ? "#f87171" : tone === "ok" ? "#34d399" : tone === "idle" ? "#94a3b8" : "#4b5567";
  const r = 10;
  const c = 2 * Math.PI * r;
  const frac = progress && progress.total > 0 ? progress.done / progress.total : undefined;
  const live = tone === "run" || tone === "think" || tone === "warn";
  return (
    <svg className={`glow-dot${live ? " live" : ""}`} width={size} height={size} viewBox="0 0 26 26" style={{ ["--dot" as string]: color }}>
      <circle cx="13" cy="13" r={r} fill="none" stroke="rgba(148,163,184,0.16)" strokeWidth="2" />
      {frac !== undefined && (
        <circle cx="13" cy="13" r={r} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeDasharray={`${c * frac} ${c}`} transform="rotate(-90 13 13)" />
      )}
      {frac === undefined && live && (
        <circle className="glow-dot-spin" cx="13" cy="13" r={r} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeDasharray={`${c * 0.28} ${c}`} />
      )}
      <circle className="glow-dot-halo" cx="13" cy="13" r="6.5" fill={color} opacity="0.25" />
      <circle cx="13" cy="13" r="3.6" fill={color} />
    </svg>
  );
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
