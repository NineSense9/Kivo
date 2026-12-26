import { useId, type CSSProperties } from "react";
import { LIVE_BOT_VARIANT } from "./pixel/PixelBot";

export type BotMood =
  | "idle"
  | "thinking"
  | "running"
  | "waiting_approval"
  | "paused"
  | "done"
  | "error"
  | "offline"
  | "sleeping"
  | "listening"
  | "speaking";

export type BotBody = "pearl" | "obsidian" | "mint" | "sakura";

interface KivoBotProps {
  mood: BotMood;
  size?: number;
  accent?: string;
  body?: BotBody;
  /** Eye direction, each axis in [-1, 1]. */
  look?: { x: number; y: number };
  /** 0..1 voice level used by listening / speaking moods. */
  amplitude?: number;
  shadow?: boolean;
  className?: string;
  title?: string;
  variant?: "v1" | "v2";
  light?: boolean;
  reduced?: boolean;
}

const BODY_V1: Record<BotBody, { top: string; bottom: string; rim: string; visorTop: string; visorBottom: string; antenna: string }> = {
  pearl: { top: "#ffffff", bottom: "#cdd5e3", rim: "rgba(15,23,42,0.10)", visorTop: "#141a26", visorBottom: "#0a0e16", antenna: "#aab4c6" },
  obsidian: { top: "#46506a", bottom: "#1c2131", rim: "rgba(255,255,255,0.10)", visorTop: "#07090e", visorBottom: "#020305", antenna: "#5b6683" },
  mint: { top: "#f3fffc", bottom: "#b4e6da", rim: "rgba(15,60,50,0.10)", visorTop: "#10201d", visorBottom: "#07110f", antenna: "#8fc9bb" },
  sakura: { top: "#fff7f9", bottom: "#f1c4d0", rim: "rgba(80,20,40,0.10)", visorTop: "#221419", visorBottom: "#12090c", antenna: "#d9a3b2" },
};

/** 3-tier shading + selective lit/shadow rim for unified sleek v2 Vector Robot (S2.1 & S2.3). */
const BODY_V2: Record<
  BotBody,
  { hi: string; mid: string; shade: string; crease: string; rimLit: string; rimDark: string; visorTop: string; visorBot: string; metal: string }
> = {
  pearl: {
    hi: "#ffffff",
    mid: "#e8eef7",
    shade: "#c2cfe3",
    crease: "#94a6c2",
    rimLit: "#475878",
    rimDark: "#1a2336",
    visorTop: "#151f33",
    visorBot: "#090e19",
    metal: "#7f8fa8",
  },
  obsidian: {
    hi: "#7788ae",
    mid: "#46526e",
    shade: "#293145",
    crease: "#181e2c",
    rimLit: "#5b6b8e",
    rimDark: "#070a12",
    visorTop: "#0b101c",
    visorBot: "#04060c",
    metal: "#5a6785",
  },
  mint: {
    hi: "#ffffff",
    mid: "#dff7ef",
    shade: "#a8dece",
    crease: "#74b8a5",
    rimLit: "#2f6b5d",
    rimDark: "#102e26",
    visorTop: "#0f241f",
    visorBot: "#071310",
    metal: "#6da999",
  },
  sakura: {
    hi: "#ffffff",
    mid: "#fce7ee",
    shade: "#e9b5c5",
    crease: "#c5879b",
    rimLit: "#6e3b50",
    rimDark: "#2d1520",
    visorTop: "#24131a",
    visorBot: "#11080c",
    metal: "#c48b9d",
  },
};

const MOOD_LAMP: Partial<Record<BotMood, string>> = {
  thinking: "#b39dff",
  running: "#60a5fa",
  waiting_approval: "#fbbf24",
  error: "#f87171",
  done: "#34d399",
  paused: "#94a3b8",
  offline: "#475569",
  sleeping: "#64748b",
  listening: "#2dd4bf",
};

const MOOD_EYE: Partial<Record<BotMood, string>> = {
  waiting_approval: "#fbbf24",
  error: "#f87171",
  done: "#4ade80",
  paused: "#94a3b8",
};

export function KivoBot({
  mood,
  size = 96,
  accent = "#67e8f9",
  body = "pearl",
  look,
  amplitude = 0,
  shadow = true,
  className,
  title,
  variant = LIVE_BOT_VARIANT,
  reduced = false,
}: KivoBotProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const lamp = MOOD_LAMP[mood] ?? accent;
  const eye = MOOD_EYE[mood] ?? accent;
  const lx = Math.max(-1, Math.min(1, look?.x ?? 0)) * 4.5;
  const ly = Math.max(-1, Math.min(1, look?.y ?? 0)) * 3.2;
  const amp = Math.max(0, Math.min(1, amplitude));
  const height = (size * 128) / 120;

  const eyeGroupStyle: CSSProperties = {
    transform: mood === "thinking" ? "translate(3px,-3.5px)" : `translate(${lx}px, ${ly}px)`,
  };
  const speakScale = mood === "speaking" ? 0.55 + amp * 0.75 : mood === "listening" ? 1 + amp * 0.25 : 1;

  if (variant === "v2") {
    const p = BODY_V2[body];
    const offline = mood === "offline";
    const effAccent = offline ? "#64748b" : accent;
    const effEye = offline ? "#64748b" : eye;
    const effLamp = offline ? "#475569" : lamp;
    const v2EyeOffset: CSSProperties = {
      transform:
        mood === "thinking"
          ? "translate3d(2.5%, -2.73%, 0)"
          : lx !== 0 || ly !== 0
            ? `translate3d(${((lx / 120) * 100).toFixed(2)}%, ${((ly / 128) * 100).toFixed(2)}%, 0)`
            : undefined,
    };
    const eyeAnimClass =
      mood === "running"
        ? " kb-v2-eye-scan"
        : mood === "idle" || mood === "thinking" || mood === "waiting_approval" || mood === "listening" || mood === "speaking"
          ? " kb-v2-eye-blink"
          : "";

    // GPU-composited layered stage: every animated transform/opacity sits on a root <svg> or <span> CSS box
    // rather than an internal SVG <g>, so Blink interpolates 100% on the compositor thread without per-tick
    // main-thread SVG layout or gradient re-rasterization while preserving identical vector visuals.
    return (
      <span
        className={`kbot kbot-v2 kbot--${mood}${reduced ? " kbot--reduced" : ""}${className ? ` ${className}` : ""}`}
        role="img"
        aria-label={title ?? `Kivo bot ${mood}`}
        style={{
          width: size,
          height,
          ["--kb-accent" as string]: effAccent,
          ["--kb-lamp" as string]: effLamp,
          ["--kb-eye" as string]: effEye,
        }}
      >
        {shadow && (
          <svg className="kb-v2-svg kb-v2-shadow" viewBox="0 0 120 128" aria-hidden="true">
            <ellipse cx="60" cy="122" rx="23" ry="3.8" fill="rgba(0, 0, 0, 0.35)" />
          </svg>
        )}

        <span className="kb-v2-box kb-v2-rig">
          {/* Static Torso + Legs + Arms layer (rasterized once onto GPU tile) */}
          <svg className="kb-v2-svg" viewBox="0 0 120 128" aria-hidden="true">
            <defs>
              <linearGradient id={`vbt${uid}`} x1="0.15" y1="0.05" x2="0.88" y2="0.96">
                <stop offset="0%" stopColor={offline ? "#d1d5db" : p.hi} />
                <stop offset="48%" stopColor={offline ? "#9ca3af" : p.mid} />
                <stop offset="100%" stopColor={offline ? "#6b7280" : p.shade} />
              </linearGradient>
              <linearGradient id={`vrt${uid}`} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor={p.rimLit} />
                <stop offset="100%" stopColor={p.rimDark} />
              </linearGradient>
            </defs>
            {/* Sleek articulated legs & rounded boots */}
            <rect x="44" y="106" width="11" height="12" rx="5.5" fill={`url(#vbt${uid})`} stroke={`url(#vrt${uid})`} strokeWidth="1.5" />
            <rect x="65" y="106" width="11" height="12" rx="5.5" fill={`url(#vbt${uid})`} stroke={`url(#vrt${uid})`} strokeWidth="1.5" />

            {/* Sleek 1.4:1 torso with chest panel, theme-accent LED, and waist seam */}
            <rect x="35" y="76" width="50" height="33" rx="12" fill={`url(#vbt${uid})`} stroke={`url(#vrt${uid})`} strokeWidth="1.6" />
            <line x1="39" y1="99" x2="81" y2="99" stroke={p.crease} strokeWidth="1.6" strokeLinecap="round" />
            <rect x="46" y="83" width="28" height="11" rx="4.5" fill={p.crease} opacity="0.55" />
            <rect x="50" y="86.5" width="9" height="4" rx="2" fill={effAccent} opacity={offline ? 0.35 : 0.95} />
            <circle cx="67.5" cy="88.5" r="2.3" fill={effLamp} opacity={offline ? 0.3 : 0.95} />

            {/* Rounded side arms */}
            <rect x="25.5" y="79" width="8" height="22" rx="4" fill={`url(#vbt${uid})`} stroke={`url(#vrt${uid})`} strokeWidth="1.4" />
            <rect x="86.5" y="79" width="8" height="22" rx="4" fill={`url(#vbt${uid})`} stroke={`url(#vrt${uid})`} strokeWidth="1.4" />
          </svg>

          {/* Head box (tilts on thinking, shakes on error on compositor thread) */}
          <span className="kb-v2-box kb-v2-head">
            {!offline && (
              <svg className="kb-v2-svg kb-v2-lamp-glow" viewBox="0 0 120 128" aria-hidden="true">
                <defs>
                  <radialGradient id={`vl${uid}`} cx="50%" cy="50%" r="50%">
                    <stop offset="0%" stopColor={effLamp} stopOpacity="0.72" />
                    <stop offset="60%" stopColor={effLamp} stopOpacity="0.28" />
                    <stop offset="100%" stopColor={effLamp} stopOpacity="0" />
                  </radialGradient>
                </defs>
                <circle cx="60" cy="8.5" r="9.5" fill={`url(#vl${uid})`} />
              </svg>
            )}

            {/* Static Head Shell + Antenna + Ears + Visor + Eye Halo (rasterized once onto GPU tile) */}
            <svg className="kb-v2-svg" viewBox="0 0 120 128" aria-hidden="true">
              <defs>
                <linearGradient id={`vbh${uid}`} x1="0.15" y1="0.05" x2="0.88" y2="0.96">
                  <stop offset="0%" stopColor={offline ? "#d1d5db" : p.hi} />
                  <stop offset="48%" stopColor={offline ? "#9ca3af" : p.mid} />
                  <stop offset="100%" stopColor={offline ? "#6b7280" : p.shade} />
                </linearGradient>
                <linearGradient id={`vrh${uid}`} x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stopColor={p.rimLit} />
                  <stop offset="100%" stopColor={p.rimDark} />
                </linearGradient>
                <linearGradient id={`vvis${uid}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={p.visorTop} />
                  <stop offset="100%" stopColor={p.visorBot} />
                </linearGradient>
                {!offline && (
                  <radialGradient id={`vh${uid}`} cx="50%" cy="50%" r="50%">
                    <stop offset="0%" stopColor={effEye} stopOpacity="0.42" />
                    <stop offset="100%" stopColor={effEye} stopOpacity="0" />
                  </radialGradient>
                )}
              </defs>

              <rect x="53.5" y="17.5" width="13" height="4.2" rx="2.1" fill={p.metal} stroke={p.rimDark} strokeWidth="1.1" />
              <line x1="60" y1="18" x2="60" y2="10.5" stroke={p.metal} strokeWidth="3.2" strokeLinecap="round" />
              <circle cx="60" cy="8.5" r="5.6" fill="none" stroke={effLamp} strokeOpacity={offline ? 0.2 : 0.45} strokeWidth="1.3" />
              <circle cx="60" cy="8.5" r="4.1" fill={effLamp} />
              {!offline && <circle cx="58.7" cy="7.3" r="1.3" fill="#ffffff" opacity="0.88" />}

              <rect x="15" y="40" width="8.5" height="20" rx="4.2" fill={effAccent} stroke={p.rimLit} strokeWidth="1.2" className="kb-ear" />
              <rect x="16.8" y="42.5" width="2.2" height="6" rx="1.1" fill="#ffffff" opacity="0.55" />
              <rect x="96.5" y="40" width="8.5" height="20" rx="4.2" fill={effAccent} stroke={p.rimDark} strokeWidth="1.2" className="kb-ear" />

              <rect x="22" y="20" width="76" height="55" rx="23" fill={`url(#vbh${uid})`} stroke={`url(#vrh${uid})`} strokeWidth="1.7" />
              <path d="M35 27 C43 23.5, 58 23, 69 25" stroke="#ffffff" strokeWidth="2.8" strokeLinecap="round" fill="none" opacity={body === "obsidian" ? 0.22 : 0.75} />

              <rect x="30" y="32" width="60" height="34" rx="15" fill={`url(#vvis${uid})`} />
              <rect x="30.7" y="32.7" width="58.6" height="32.6" rx="14.3" fill="none" stroke="rgba(255,255,255,0.10)" strokeWidth="1.2" />
              <path d="M37 37.5 Q51 34.8 66 36.2" stroke="rgba(255,255,255,0.15)" strokeWidth="2" fill="none" strokeLinecap="round" />
              <path d="M36 45 L44 37" stroke="rgba(255,255,255,0.18)" strokeWidth="2.6" strokeLinecap="round" />

              {!offline && (
                <>
                  <circle cx="48.5" cy="49.5" r="13" fill={`url(#vh${uid})`} />
                  <circle cx="71.5" cy="49.5" r="13" fill={`url(#vh${uid})`} />
                </>
              )}

              {mood === "running" && (
                <rect x="49" y="60" width="22" height="2.4" rx="1.2" fill="rgba(255,255,255,0.12)" />
              )}
            </svg>

            {/* Composited Eyes layer */}
            <span className="kb-v2-box kb-v2-eyes" style={v2EyeOffset}>
              <svg className={`kb-v2-svg${eyeAnimClass}`} viewBox="0 0 120 128" aria-hidden="true">
                <EyesV2 mood={mood} color={effEye} scaleY={speakScale} cy={49.5} leftX={48.5} rightX={71.5} />
              </svg>
            </span>

            {mood === "running" && (
              <svg className="kb-v2-svg kb-v2-work-bar" viewBox="0 0 120 128" aria-hidden="true">
                <rect x="49" y="60" width="9" height="2.4" rx="1.2" fill={effLamp} />
              </svg>
            )}
          </span>
        </span>

        <DecorV2 mood={mood} lamp={effLamp} />
      </span>
    );
  }

  // Legacy v1 Vector Bot (retained until default switches)
  const palette = BODY_V1[body];
  return (
    <svg
      className={`kbot kbot--${mood}${className ? ` ${className}` : ""}`}
      width={size}
      height={height}
      viewBox="0 0 120 128"
      role="img"
      aria-label={title ?? `Kivo bot ${mood}`}
      style={{ ["--kb-accent" as string]: accent, ["--kb-lamp" as string]: lamp, ["--kb-eye" as string]: eye }}
    >
      <defs>
        <linearGradient id={`b${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={palette.top} />
          <stop offset="100%" stopColor={palette.bottom} />
        </linearGradient>
        <linearGradient id={`v${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={palette.visorTop} />
          <stop offset="100%" stopColor={palette.visorBottom} />
        </linearGradient>
        <radialGradient id={`g${uid}`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={eye} stopOpacity="0.55" />
          <stop offset="100%" stopColor={eye} stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`l${uid}`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={lamp} stopOpacity="0.85" />
          <stop offset="100%" stopColor={lamp} stopOpacity="0" />
        </radialGradient>
        <filter id={`f${uid}`} x="-60%" y="-60%" width="220%" height="220%">
          <feGaussianBlur stdDeviation="1.6" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      {shadow && <ellipse className="kb-shadow" cx="60" cy="120" rx="27" ry="4.6" />}

      <g className="kb-float">
        <path d="M60 25 L60 14" stroke={palette.antenna} strokeWidth="3" strokeLinecap="round" />
        <circle className="kb-lamp-glow" cx="60" cy="10.5" r="9" fill={`url(#l${uid})`} />
        <circle className="kb-lamp" cx="60" cy="10.5" r="4.6" fill={lamp} />
        <circle cx="58.6" cy="9.2" r="1.4" fill="#fff" opacity="0.75" />

        <rect x="11.5" y="55" width="10" height="24" rx="5" fill={accent} className="kb-ear" />
        <rect x="98.5" y="55" width="10" height="24" rx="5" fill={accent} className="kb-ear" />

        <rect x="18" y="23" width="84" height="78" rx="33" fill={`url(#b${uid})`} stroke={palette.rim} strokeWidth="1.2" />
        <ellipse cx="42" cy="36" rx="17" ry="6.5" fill="#fff" opacity={body === "obsidian" ? 0.12 : 0.6} transform="rotate(-16 42 36)" />

        <rect x="27" y="41" width="66" height="44" rx="21" fill={`url(#v${uid})`} />
        <rect x="27.6" y="41.6" width="64.8" height="42.8" rx="20.4" fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth="1.2" />
        <path d="M37 47 Q52 43.5 70 45" stroke="rgba(255,255,255,0.10)" strokeWidth="2.2" fill="none" strokeLinecap="round" />

        <ellipse className="kb-eye-glow" cx="60" cy="63" rx="30" ry="15" fill={`url(#g${uid})`} />

        <g className="kb-eyes" style={eyeGroupStyle} filter={`url(#f${uid})`}>
          <Eyes mood={mood} color={eye} scaleY={speakScale} />
        </g>

        {mood === "running" && (
          <g className="kb-work">
            <rect x="48" y="76" width="24" height="2.6" rx="1.3" fill="rgba(255,255,255,0.10)" />
            <rect className="kb-work-bar" x="48" y="76" width="9" height="2.6" rx="1.3" fill={lamp} />
          </g>
        )}

        <circle className="kb-cheek" cx="33" cy="84" r="4.2" />
        <circle className="kb-cheek" cx="87" cy="84" r="4.2" />
      </g>

      <Decor mood={mood} lamp={lamp} />
    </svg>
  );
}

function Eyes({
  mood,
  color,
  scaleY,
  cy = 62,
  leftX = 47.5,
  rightX = 72.5,
}: {
  mood: BotMood;
  color: string;
  scaleY: number;
  cy?: number;
  leftX?: number;
  rightX?: number;
}) {
  if (mood === "done") {
    return (
      <g stroke={color} strokeWidth="3.5" strokeLinecap="round" fill="none">
        <path d={`M${leftX - 5.5} ${cy + 3.5} Q${leftX} ${cy - 4.5} ${leftX + 5.5} ${cy + 3.5}`} />
        <path d={`M${rightX - 5.5} ${cy + 3.5} Q${rightX} ${cy - 4.5} ${rightX + 5.5} ${cy + 3.5}`} />
      </g>
    );
  }
  if (mood === "sleeping" || mood === "offline") {
    return (
      <g stroke={color} strokeWidth="2.9" strokeLinecap="round" fill="none" opacity={mood === "offline" ? 0.45 : 0.75}>
        <path d={`M${leftX - 5.5} ${cy + 0.5} Q${leftX} ${cy + 4.8} ${leftX + 5.5} ${cy + 0.5}`} />
        <path d={`M${rightX - 5.5} ${cy + 0.5} Q${rightX} ${cy + 4.8} ${rightX + 5.5} ${cy + 0.5}`} />
      </g>
    );
  }
  if (mood === "error") {
    return (
      <g stroke={color} strokeWidth="3.3" strokeLinecap="round">
        <path d={`M${leftX - 4.2} ${cy - 4.2} L${leftX + 4.2} ${cy + 4.2} M${leftX + 4.2} ${cy - 4.2} L${leftX - 4.2} ${cy + 4.2}`} />
        <path d={`M${rightX - 4.2} ${cy - 4.2} L${rightX + 4.2} ${cy + 4.2} M${rightX + 4.2} ${cy - 4.2} L${rightX - 4.2} ${cy + 4.2}`} />
      </g>
    );
  }
  if (mood === "waiting_approval") {
    return (
      <g fill={color} className="kb-eye-open">
        <circle cx={leftX} cy={cy} r="5.9" />
        <circle cx={rightX} cy={cy} r="5.9" />
        <circle cx={leftX + 1.7} cy={cy - 1.8} r="1.7" fill="#fff" opacity="0.85" />
        <circle cx={rightX + 1.7} cy={cy - 1.8} r="1.7" fill="#fff" opacity="0.85" />
      </g>
    );
  }
  if (mood === "paused") {
    return (
      <g fill={color}>
        <rect x={leftX - 5.2} y={cy - 1.6} width="10.4" height="3.6" rx="1.8" />
        <rect x={rightX - 5.2} y={cy - 1.6} width="10.4" height="3.6" rx="1.8" />
      </g>
    );
  }
  const h = mood === "thinking" ? 11.5 : 14;
  return (
    <g className={mood === "running" ? "kb-eye-scan" : "kb-eye-open"}>
      <g style={{ transform: `scaleY(${scaleY})`, transformOrigin: "center", transition: "transform 90ms linear" }}>
        <rect x={leftX - 4.2} y={cy - h / 2} width="8.4" height={h} rx="4.2" fill={color} />
        <rect x={rightX - 4.2} y={cy - h / 2} width="8.4" height={h} rx="4.2" fill={color} />
        <rect x={leftX - 2.4} y={cy - h / 2 + 2.2} width="2.4" height="3.6" rx="1.2" fill="#fff" opacity="0.65" />
        <rect x={rightX - 2.4} y={cy - h / 2 + 2.2} width="2.4" height="3.6" rx="1.2" fill="#fff" opacity="0.65" />
      </g>
    </g>
  );
}

function EyesV2({
  mood,
  color,
  scaleY,
  cy = 49.5,
  leftX = 48.5,
  rightX = 71.5,
}: {
  mood: BotMood;
  color: string;
  scaleY: number;
  cy?: number;
  leftX?: number;
  rightX?: number;
}) {
  if (mood === "done") {
    return (
      <g stroke={color} strokeWidth="3.5" strokeLinecap="round" fill="none">
        <path d={`M${leftX - 5.5} ${cy + 3.5} Q${leftX} ${cy - 4.5} ${leftX + 5.5} ${cy + 3.5}`} />
        <path d={`M${rightX - 5.5} ${cy + 3.5} Q${rightX} ${cy - 4.5} ${rightX + 5.5} ${cy + 3.5}`} />
      </g>
    );
  }
  if (mood === "sleeping" || mood === "offline") {
    return (
      <g stroke={color} strokeWidth="2.9" strokeLinecap="round" fill="none" opacity={mood === "offline" ? 0.45 : 0.75}>
        <path d={`M${leftX - 5.5} ${cy + 0.5} Q${leftX} ${cy + 4.8} ${leftX + 5.5} ${cy + 0.5}`} />
        <path d={`M${rightX - 5.5} ${cy + 0.5} Q${rightX} ${cy + 4.8} ${rightX + 5.5} ${cy + 0.5}`} />
      </g>
    );
  }
  if (mood === "error") {
    return (
      <g stroke={color} strokeWidth="3.3" strokeLinecap="round">
        <path d={`M${leftX - 4.2} ${cy - 4.2} L${leftX + 4.2} ${cy + 4.2} M${leftX + 4.2} ${cy - 4.2} L${leftX - 4.2} ${cy + 4.2}`} />
        <path d={`M${rightX - 4.2} ${cy - 4.2} L${rightX + 4.2} ${cy + 4.2} M${rightX + 4.2} ${cy - 4.2} L${rightX - 4.2} ${cy + 4.2}`} />
      </g>
    );
  }
  if (mood === "waiting_approval") {
    return (
      <g fill={color}>
        <circle cx={leftX} cy={cy} r="5.9" />
        <circle cx={rightX} cy={cy} r="5.9" />
        <circle cx={leftX + 1.7} cy={cy - 1.8} r="1.7" fill="#fff" opacity="0.85" />
        <circle cx={rightX + 1.7} cy={cy - 1.8} r="1.7" fill="#fff" opacity="0.85" />
      </g>
    );
  }
  if (mood === "paused") {
    return (
      <g fill={color}>
        <rect x={leftX - 5.2} y={cy - 1.6} width="10.4" height="3.6" rx="1.8" />
        <rect x={rightX - 5.2} y={cy - 1.6} width="10.4" height="3.6" rx="1.8" />
      </g>
    );
  }
  const h = (mood === "thinking" ? 11.5 : 14) * scaleY;
  return (
    <g>
      <rect x={leftX - 4.2} y={cy - h / 2} width="8.4" height={h} rx="4.2" fill={color} />
      <rect x={rightX - 4.2} y={cy - h / 2} width="8.4" height={h} rx="4.2" fill={color} />
      <rect x={leftX - 2.4} y={cy - h / 2 + 2.2 * scaleY} width="2.4" height={3.6 * scaleY} rx="1.2" fill="#fff" opacity="0.65" />
      <rect x={rightX - 2.4} y={cy - h / 2 + 2.2 * scaleY} width="2.4" height={3.6 * scaleY} rx="1.2" fill="#fff" opacity="0.65" />
    </g>
  );
}

function DecorV2({ mood, lamp }: { mood: BotMood; lamp: string }) {
  if (mood === "thinking") {
    return (
      <>
        <svg className="kb-v2-svg kb-v2-think-1" viewBox="0 0 120 128" aria-hidden="true">
          <circle cx="94" cy="24" r="2.5" fill={lamp} />
        </svg>
        <svg className="kb-v2-svg kb-v2-think-2" viewBox="0 0 120 128" aria-hidden="true">
          <circle cx="102" cy="17" r="3.3" fill={lamp} />
        </svg>
        <svg className="kb-v2-svg kb-v2-think-3" viewBox="0 0 120 128" aria-hidden="true">
          <circle cx="111" cy="9" r="4.1" fill={lamp} />
        </svg>
      </>
    );
  }
  if (mood === "waiting_approval") {
    return (
      <svg className="kb-v2-svg kb-v2-alert" viewBox="0 0 120 128" aria-hidden="true">
        <circle cx="101" cy="18" r="9.5" fill={lamp} />
        <rect x="99.7" y="11.2" width="2.6" height="8.6" rx="1.3" fill="#1a1205" />
        <circle cx="101" cy="23.3" r="1.6" fill="#1a1205" />
      </svg>
    );
  }
  if (mood === "sleeping") {
    return (
      <>
        <svg className="kb-v2-svg kb-v2-zzz-1" viewBox="0 0 120 128" aria-hidden="true">
          <text x="93" y="29" fontSize="11" fill="#94a3b8" fontFamily="var(--font-ui)" fontWeight="800">z</text>
        </svg>
        <svg className="kb-v2-svg kb-v2-zzz-2" viewBox="0 0 120 128" aria-hidden="true">
          <text x="102" y="19" fontSize="14" fill="#94a3b8" fontFamily="var(--font-ui)" fontWeight="800">z</text>
        </svg>
      </>
    );
  }
  if (mood === "done") {
    return (
      <>
        <svg className="kb-v2-svg kb-v2-spark-1" viewBox="0 0 120 128" aria-hidden="true">
          <path d="M99 11 l2 5 5 2 -5 2 -2 5 -2 -5 -5 -2 5 -2z" fill={lamp} />
        </svg>
        <svg className="kb-v2-svg kb-v2-spark-2" viewBox="0 0 120 128" aria-hidden="true">
          <path d="M17 20 l1.4 3.4 3.4 1.4 -3.4 1.4 -1.4 3.4 -1.4 -3.4 -3.4 -1.4 3.4 -1.4z" fill={lamp} />
        </svg>
      </>
    );
  }
  if (mood === "error") {
    return (
      <svg className="kb-v2-svg kb-v2-sweat" viewBox="0 0 120 128" aria-hidden="true">
        <path d="M98 28 q4 6 0 9 q-4 -3 0 -9z" fill="#7dd3fc" />
      </svg>
    );
  }
  return null;
}

function Decor({ mood, lamp }: { mood: BotMood; lamp: string }) {
  if (mood === "thinking") {
    return (
      <g className="kb-think" fill={lamp}>
        <circle cx="94" cy="24" r="2.5" />
        <circle cx="102" cy="17" r="3.3" />
        <circle cx="111" cy="9" r="4.1" />
      </g>
    );
  }
  if (mood === "waiting_approval") {
    return (
      <g className="kb-alert">
        <circle cx="101" cy="18" r="9.5" fill={lamp} />
        <rect x="99.7" y="11.2" width="2.6" height="8.6" rx="1.3" fill="#1a1205" />
        <circle cx="101" cy="23.3" r="1.6" fill="#1a1205" />
      </g>
    );
  }
  if (mood === "sleeping") {
    return (
      <g className="kb-zzz" fill="#94a3b8" fontFamily="var(--font-ui)" fontWeight="800">
        <text x="93" y="29" fontSize="11">z</text>
        <text x="102" y="19" fontSize="14">z</text>
      </g>
    );
  }
  if (mood === "done") {
    return (
      <g className="kb-spark" fill={lamp}>
        <path d="M99 11 l2 5 5 2 -5 2 -2 5 -2 -5 -5 -2 5 -2z" />
        <path d="M17 20 l1.4 3.4 3.4 1.4 -3.4 1.4 -1.4 3.4 -1.4 -3.4 -3.4 -1.4 3.4 -1.4z" />
      </g>
    );
  }
  if (mood === "error") {
    return <path className="kb-sweat" d="M98 28 q4 6 0 9 q-4 -3 0 -9z" fill="#7dd3fc" />;
  }
  return null;
}
