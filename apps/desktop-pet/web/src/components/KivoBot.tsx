import { useId, type CSSProperties } from "react";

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
}

const BODY: Record<BotBody, { top: string; bottom: string; rim: string; visorTop: string; visorBottom: string; antenna: string }> = {
  pearl: { top: "#ffffff", bottom: "#cdd5e3", rim: "rgba(15,23,42,0.10)", visorTop: "#141a26", visorBottom: "#0a0e16", antenna: "#aab4c6" },
  obsidian: { top: "#46506a", bottom: "#1c2131", rim: "rgba(255,255,255,0.10)", visorTop: "#07090e", visorBottom: "#020305", antenna: "#5b6683" },
  mint: { top: "#f3fffc", bottom: "#b4e6da", rim: "rgba(15,60,50,0.10)", visorTop: "#10201d", visorBottom: "#07110f", antenna: "#8fc9bb" },
  sakura: { top: "#fff7f9", bottom: "#f1c4d0", rim: "rgba(80,20,40,0.10)", visorTop: "#221419", visorBottom: "#12090c", antenna: "#d9a3b2" },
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
}: KivoBotProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const palette = BODY[body];
  const lamp = MOOD_LAMP[mood] ?? accent;
  const eye = MOOD_EYE[mood] ?? accent;
  const lx = Math.max(-1, Math.min(1, look?.x ?? 0)) * 4.5;
  const ly = Math.max(-1, Math.min(1, look?.y ?? 0)) * 3.2;
  const amp = Math.max(0, Math.min(1, amplitude));
  const height = (size * 128) / 120;

  const eyeGroupStyle: CSSProperties = {
    transform: mood === "thinking" ? "translate(3px,-4px)" : `translate(${lx}px, ${ly}px)`,
  };
  const speakScale = mood === "speaking" ? 0.55 + amp * 0.75 : mood === "listening" ? 1 + amp * 0.25 : 1;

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
        {/* antenna */}
        <path d="M60 25 L60 14" stroke={palette.antenna} strokeWidth="3" strokeLinecap="round" />
        <circle className="kb-lamp-glow" cx="60" cy="10.5" r="9" fill={`url(#l${uid})`} />
        <circle className="kb-lamp" cx="60" cy="10.5" r="4.6" fill={lamp} />
        <circle cx="58.6" cy="9.2" r="1.4" fill="#fff" opacity="0.75" />

        {/* ears */}
        <rect x="11.5" y="55" width="10" height="24" rx="5" fill={accent} className="kb-ear" />
        <rect x="98.5" y="55" width="10" height="24" rx="5" fill={accent} className="kb-ear" />

        {/* head */}
        <rect x="18" y="23" width="84" height="78" rx="33" fill={`url(#b${uid})`} stroke={palette.rim} strokeWidth="1.2" />
        <ellipse cx="42" cy="36" rx="17" ry="6.5" fill="#fff" opacity={body === "obsidian" ? 0.12 : 0.6} transform="rotate(-16 42 36)" />

        {/* visor */}
        <rect x="27" y="41" width="66" height="44" rx="21" fill={`url(#v${uid})`} />
        <rect x="27.6" y="41.6" width="64.8" height="42.8" rx="20.4" fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth="1.2" />
        <path d="M37 47 Q52 43.5 70 45" stroke="rgba(255,255,255,0.10)" strokeWidth="2.2" fill="none" strokeLinecap="round" />

        {/* eye glow */}
        <ellipse className="kb-eye-glow" cx="60" cy="63" rx="30" ry="15" fill={`url(#g${uid})`} />

        {/* eyes */}
        <g className="kb-eyes" style={eyeGroupStyle} filter={`url(#f${uid})`}>
          <Eyes mood={mood} color={eye} scaleY={speakScale} />
        </g>

        {/* working indicator inside visor */}
        {mood === "running" && (
          <g className="kb-work">
            <rect x="48" y="76" width="24" height="2.6" rx="1.3" fill="rgba(255,255,255,0.10)" />
            <rect className="kb-work-bar" x="48" y="76" width="9" height="2.6" rx="1.3" fill={lamp} />
          </g>
        )}

        {/* cheeks */}
        <circle className="kb-cheek" cx="33" cy="84" r="4.2" />
        <circle className="kb-cheek" cx="87" cy="84" r="4.2" />
      </g>

      <Decor mood={mood} lamp={lamp} />
    </svg>
  );
}

function Eyes({ mood, color, scaleY }: { mood: BotMood; color: string; scaleY: number }) {
  if (mood === "done") {
    return (
      <g stroke={color} strokeWidth="3.6" strokeLinecap="round" fill="none">
        <path d="M41.5 66 Q47.5 57.5 53.5 66" />
        <path d="M66.5 66 Q72.5 57.5 78.5 66" />
      </g>
    );
  }
  if (mood === "sleeping" || mood === "offline") {
    return (
      <g stroke={color} strokeWidth="3" strokeLinecap="round" fill="none" opacity={mood === "offline" ? 0.45 : 0.75}>
        <path d="M41.5 62.5 Q47.5 67 53.5 62.5" />
        <path d="M66.5 62.5 Q72.5 67 78.5 62.5" />
      </g>
    );
  }
  if (mood === "error") {
    return (
      <g stroke={color} strokeWidth="3.4" strokeLinecap="round">
        <path d="M43 57.5 L52 66.5 M52 57.5 L43 66.5" />
        <path d="M68 57.5 L77 66.5 M77 57.5 L68 66.5" />
      </g>
    );
  }
  if (mood === "waiting_approval") {
    return (
      <g fill={color} className="kb-eye-open">
        <circle cx="47.5" cy="62" r="6.4" />
        <circle cx="72.5" cy="62" r="6.4" />
        <circle cx="49.4" cy="60" r="1.8" fill="#fff" opacity="0.8" />
        <circle cx="74.4" cy="60" r="1.8" fill="#fff" opacity="0.8" />
      </g>
    );
  }
  if (mood === "paused") {
    return (
      <g fill={color}>
        <rect x="42" y="60.5" width="11" height="4" rx="2" />
        <rect x="67" y="60.5" width="11" height="4" rx="2" />
      </g>
    );
  }
  const h = mood === "thinking" ? 12 : 15;
  return (
    <g className={mood === "running" ? "kb-eye-scan" : "kb-eye-open"}>
      <g style={{ transform: `scaleY(${scaleY})`, transformOrigin: "center", transition: "transform 90ms linear" }}>
        <rect x="43" y={62 - h / 2} width="9" height={h} rx="4.5" fill={color} />
        <rect x="68" y={62 - h / 2} width="9" height={h} rx="4.5" fill={color} />
        <rect x="45" y={62 - h / 2 + 2.4} width="2.6" height="4" rx="1.3" fill="#fff" opacity="0.55" />
        <rect x="70" y={62 - h / 2 + 2.4} width="2.6" height="4" rx="1.3" fill="#fff" opacity="0.55" />
      </g>
    </g>
  );
}

function Decor({ mood, lamp }: { mood: BotMood; lamp: string }) {
  if (mood === "thinking") {
    return (
      <g className="kb-think" fill={lamp}>
        <circle cx="96" cy="24" r="2.6" />
        <circle cx="104" cy="17" r="3.4" />
        <circle cx="113" cy="9" r="4.2" />
      </g>
    );
  }
  if (mood === "waiting_approval") {
    return (
      <g className="kb-alert">
        <circle cx="102" cy="18" r="10" fill={lamp} />
        <rect x="100.6" y="11" width="2.8" height="9" rx="1.4" fill="#1a1205" />
        <circle cx="102" cy="23.6" r="1.7" fill="#1a1205" />
      </g>
    );
  }
  if (mood === "sleeping") {
    return (
      <g className="kb-zzz" fill="#94a3b8" fontFamily="var(--font-ui)" fontWeight="800">
        <text x="94" y="30" fontSize="11">z</text>
        <text x="103" y="20" fontSize="14">z</text>
      </g>
    );
  }
  if (mood === "done") {
    return (
      <g className="kb-spark" fill={lamp}>
        <path d="M100 12 l2 5 5 2 -5 2 -2 5 -2 -5 -5 -2 5 -2z" />
        <path d="M16 20 l1.4 3.4 3.4 1.4 -3.4 1.4 -1.4 3.4 -1.4 -3.4 -3.4 -1.4 3.4 -1.4z" />
      </g>
    );
  }
  if (mood === "error") {
    return <path className="kb-sweat" d="M99 30 q4 6 0 9 q-4 -3 0 -9z" fill="#7dd3fc" />;
  }
  return null;
}
