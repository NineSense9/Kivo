import { useId } from "react";
import type { BotBody, BotMood } from "./KivoBot";

interface KivoBlobProps {
  mood: BotMood;
  size?: number;
  accent?: string;
  body?: BotBody;
  look?: { x: number; y: number };
  amplitude?: number;
  shadow?: boolean;
}

const SKIN: Record<BotBody, { hi: string; mid: string; low: string; eye: string; cheek: string }> = {
  pearl: { hi: "#ffffff", mid: "#eef0f8", low: "#c3c9dc", eye: "#1b1e27", cheek: "#ff9db4" },
  obsidian: { hi: "#7a8399", mid: "#4a5164", low: "#262b3a", eye: "#eef2fa", cheek: "#ff8fab" },
  mint: { hi: "#ffffff", mid: "#e4f8f2", low: "#a4d9c9", eye: "#17302a", cheek: "#ff9db4" },
  sakura: { hi: "#ffffff", mid: "#fdecf1", low: "#eebccb", eye: "#2c1a21", cheek: "#ff8fab" },
};

/** Kivo's main character: a soft round mochi with two tiny eyes. */
export function KivoBlob({ mood, size = 96, accent = "#67e8f9", body = "pearl", look, amplitude = 0, shadow = true }: KivoBlobProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const s = SKIN[body];
  const lx = Math.max(-1, Math.min(1, look?.x ?? 0)) * 5;
  const ly = Math.max(-1, Math.min(1, look?.y ?? 0)) * 3;
  const amp = Math.max(0, Math.min(1, amplitude));
  const eyeShift = mood === "thinking" ? "translate(3px,-5px)" : `translate(${lx}px, ${ly}px)`;
  const pulse = mood === "speaking" ? 1 + amp * 0.06 : 1;

  return (
    <svg
      className={`kblob kblob--${mood}`}
      width={size}
      height={size}
      viewBox="0 0 120 120"
      role="img"
      aria-label={`Kivo ${mood}`}
      style={{ ["--kb-accent" as string]: accent }}
    >
      <defs>
        <radialGradient id={`body${uid}`} cx="38%" cy="30%" r="78%">
          <stop offset="0%" stopColor={s.hi} />
          <stop offset="55%" stopColor={s.mid} />
          <stop offset="100%" stopColor={s.low} />
        </radialGradient>
        <radialGradient id={`rim${uid}`} cx="50%" cy="100%" r="70%">
          <stop offset="0%" stopColor={accent} stopOpacity="0.45" />
          <stop offset="100%" stopColor={accent} stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`aura${uid}`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={accent} stopOpacity="0.32" />
          <stop offset="100%" stopColor={accent} stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`bulb${uid}`} cx="50%" cy="45%" r="55%">
          <stop offset="0%" stopColor="#fff7c2" />
          <stop offset="70%" stopColor="#fcd34d" />
          <stop offset="100%" stopColor="#f59e0b" />
        </radialGradient>
      </defs>

      {shadow && <ellipse className="kblob-shadow" cx="60" cy="110" rx="30" ry="4.5" />}

      {(mood === "listening" || mood === "running") && (
        <g className="kblob-rings">
          <circle cx="60" cy="64" r="46" fill="none" stroke={accent} strokeOpacity="0.35" strokeWidth="1.5" />
          <circle cx="60" cy="64" r="46" fill="none" stroke={accent} strokeOpacity="0.35" strokeWidth="1.5" />
        </g>
      )}

      <g className="kblob-hop">
        <g className="kblob-squish" style={{ transform: `scale(${pulse})` }}>
          <circle cx="60" cy="64" r="48" fill={`url(#aura${uid})`} className="kblob-aura" />
          {/* body */}
          <path
            d="M60 22 C87 22 103 42 103 66 C103 91 85 104 60 104 C35 104 17 91 17 66 C17 42 33 22 60 22 Z"
            fill={`url(#body${uid})`}
          />
          <path
            d="M60 22 C87 22 103 42 103 66 C103 91 85 104 60 104 C35 104 17 91 17 66 C17 42 33 22 60 22 Z"
            fill={`url(#rim${uid})`}
          />
          <ellipse cx="42" cy="38" rx="12" ry="7" fill="#fff" opacity={body === "obsidian" ? 0.18 : 0.75} transform="rotate(-24 42 38)" />
          <circle cx="56" cy="31" r="2.2" fill="#fff" opacity={body === "obsidian" ? 0.2 : 0.8} />

          {/* cheeks */}
          <ellipse className="kblob-cheek" cx="37" cy="74" rx="6.5" ry="3.6" fill={s.cheek} />
          <ellipse className="kblob-cheek" cx="83" cy="74" rx="6.5" ry="3.6" fill={s.cheek} />

          {/* eyes */}
          <g className="kblob-eyes" style={{ transform: eyeShift }}>
            <BlobEyes mood={mood} color={s.eye} />
          </g>

          {/* mouth only while speaking */}
          {mood === "speaking" && <ellipse cx="60" cy="76" rx={3 + amp * 2.5} ry={1.4 + amp * 4} fill={s.eye} opacity="0.85" />}
        </g>
      </g>

      <BlobDecor mood={mood} accent={accent} uid={uid} />
    </svg>
  );
}

function BlobEyes({ mood, color }: { mood: BotMood; color: string }) {
  const L = 49;
  const R = 71;
  const Y = 62;
  switch (mood) {
    case "done":
      return (
        <g stroke={color} strokeWidth="3.2" strokeLinecap="round" fill="none">
          <path d={`M${L - 5} ${Y + 2} Q${L} ${Y - 5} ${L + 5} ${Y + 2}`} />
          <path d={`M${R - 5} ${Y + 2} Q${R} ${Y - 5} ${R + 5} ${Y + 2}`} />
        </g>
      );
    case "sleeping":
    case "offline":
      return (
        <g stroke={color} strokeWidth="3" strokeLinecap="round" fill="none" opacity={mood === "offline" ? 0.5 : 0.85}>
          <path d={`M${L - 5} ${Y} Q${L} ${Y + 4.5} ${L + 5} ${Y}`} />
          <path d={`M${R - 5} ${Y} Q${R} ${Y + 4.5} ${R + 5} ${Y}`} />
        </g>
      );
    case "error":
      return (
        <g stroke={color} strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" fill="none">
          <path d={`M${L - 4} ${Y - 5} L${L + 3} ${Y} L${L - 4} ${Y + 5}`} />
          <path d={`M${R + 4} ${Y - 5} L${R - 3} ${Y} L${R + 4} ${Y + 5}`} />
        </g>
      );
    case "paused":
      return (
        <g fill={color}>
          <rect x={L - 5} y={Y - 1.5} width="10" height="3.2" rx="1.6" />
          <rect x={R - 5} y={Y - 1.5} width="10" height="3.2" rx="1.6" />
        </g>
      );
    case "waiting_approval":
      return (
        <g className="kblob-eye-open" fill={color}>
          <ellipse cx={L} cy={Y} rx="5.4" ry="7" />
          <ellipse cx={R} cy={Y} rx="5.4" ry="7" />
          <circle cx={L + 1.8} cy={Y - 2.6} r="1.9" fill="#fff" />
          <circle cx={R + 1.8} cy={Y - 2.6} r="1.9" fill="#fff" />
        </g>
      );
    default: {
      const ry = mood === "running" ? 4.6 : 6.2;
      return (
        <g className="kblob-eye-open" fill={color}>
          <ellipse cx={L} cy={Y} rx="4.4" ry={ry} />
          <ellipse cx={R} cy={Y} rx="4.4" ry={ry} />
          <circle cx={L + 1.5} cy={Y - ry * 0.4} r="1.5" fill="#fff" />
          <circle cx={R + 1.5} cy={Y - ry * 0.4} r="1.5" fill="#fff" />
        </g>
      );
    }
  }
}

function BlobDecor({ mood, accent, uid }: { mood: BotMood; accent: string; uid: string }) {
  if (mood === "thinking") {
    return (
      <g className="kblob-bulb">
        <circle cx="98" cy="20" r="14" fill="#fde68a" opacity="0.25" />
        <path d="M98 9 C105 9 109 14 109 19.5 C109 24 106 26 104.5 28.5 L104.5 31 L91.5 31 L91.5 28.5 C90 26 87 24 87 19.5 C87 14 91 9 98 9 Z" fill={`url(#bulb${uid})`} />
        <rect x="92" y="31.5" width="12" height="3.2" rx="1.2" fill="#a8a29e" />
        <rect x="93.5" y="35" width="9" height="2.6" rx="1.2" fill="#78716c" />
        <path d="M95 22 Q98 17 101 22" stroke="#fff" strokeWidth="1.6" fill="none" strokeLinecap="round" opacity="0.9" />
      </g>
    );
  }
  if (mood === "waiting_approval") {
    return (
      <g className="kblob-alert">
        <circle cx="99" cy="22" r="11" fill="#fbbf24" />
        <rect x="97.4" y="14.5" width="3.2" height="9.5" rx="1.6" fill="#1a1203" />
        <circle cx="99" cy="28" r="1.9" fill="#1a1203" />
      </g>
    );
  }
  if (mood === "sleeping") {
    return (
      <g className="kblob-zzz" fill="#94a3b8" fontWeight="800" fontFamily="var(--font-ui)">
        <text x="92" y="30" fontSize="12">z</text>
        <text x="102" y="18" fontSize="16">z</text>
      </g>
    );
  }
  if (mood === "done") {
    return (
      <g className="kblob-spark" fill={accent}>
        <path d="M100 12 l2.2 5.4 5.4 2.2 -5.4 2.2 -2.2 5.4 -2.2 -5.4 -5.4 -2.2 5.4 -2.2z" />
        <path d="M18 24 l1.6 3.8 3.8 1.6 -3.8 1.6 -1.6 3.8 -1.6 -3.8 -3.8 -1.6 3.8 -1.6z" />
      </g>
    );
  }
  if (mood === "error") {
    return <path className="kblob-sweat" d="M95 34 q5 7 0 11 q-5 -4 0 -11z" fill="#7dd3fc" />;
  }
  if (mood === "running") {
    return (
      <g className="kblob-orbit">
        <circle cx="60" cy="14" r="3.2" fill={accent} />
        <circle cx="60" cy="14" r="2.4" fill={accent} opacity="0.7" />
        <circle cx="60" cy="14" r="1.8" fill={accent} opacity="0.45" />
      </g>
    );
  }
  return null;
}
