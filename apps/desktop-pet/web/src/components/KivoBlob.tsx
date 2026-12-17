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

const SKIN: Record<BotBody, { top: string; bottom: string; edge: string; eye: string }> = {
  pearl: { top: "#c7d4e6", bottom: "#9eafc5", edge: "#8294ad", eye: "#18202b" },
  obsidian: { top: "#5e6a7e", bottom: "#384252", edge: "#7c8a9e", eye: "#eef2f8" },
  mint: { top: "#c3ddd8", bottom: "#9dbeb8", edge: "#759b94", eye: "#182b29" },
  sakura: { top: "#ddd4d9", bottom: "#c0b3bc", edge: "#9e8d99", eye: "#29242a" },
};

/** Kivo's main character: a quiet soft bean with a cyan sweat mark. */
export function KivoBlob({ mood, size = 96, accent = "#67e8f9", body = "pearl", look, amplitude = 0, shadow = true }: KivoBlobProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const s = SKIN[body];
  const lx = Math.max(-1, Math.min(1, look?.x ?? 0)) * 5;
  const ly = Math.max(-1, Math.min(1, look?.y ?? 0)) * 3;
  const amp = Math.max(0, Math.min(1, amplitude));
  const eyeShift = mood === "thinking" ? "translate(2px,-2px)" : `translate(${lx}px, ${ly}px)`;
  const pulse = mood === "speaking" ? 1 + amp * 0.025 : 1;
  const signal = mood === "waiting_approval" ? "#fbbf24" : mood === "error" ? "#fb7185" : mood === "done" ? "#86efac" : mood === "offline" ? "#64748b" : accent;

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
        <linearGradient id={`body${uid}`} x1="28%" y1="12%" x2="78%" y2="100%">
          <stop offset="0%" stopColor={s.top} />
          <stop offset="100%" stopColor={s.bottom} />
        </linearGradient>
      </defs>

      {shadow && <ellipse className="kblob-shadow" cx="60" cy="110" rx="30" ry="4.5" />}

      <g className="kblob-hop">
        <g className="kblob-squish" style={{ transform: `scale(${pulse})` }}>
          <path
            d="M17 86 C14 70 19 53 32 43 C41 36 48 39 56 31 C65 22 79 22 89 28 C100 35 105 51 103 68 C101 88 89 101 70 105 C49 109 27 105 20 96 C18 93 17 90 17 86 Z"
            fill={`url(#body${uid})`}
            stroke={s.edge}
            strokeWidth="1.2"
            strokeLinejoin="round"
          />

          <g className="kblob-eyes" style={{ transform: eyeShift }}>
            <BlobEyes mood={mood} color={s.eye} />
          </g>

          {mood === "speaking" && <path d="M57 78 Q60 80 63 78" stroke={s.eye} strokeWidth={1.5 + amp} fill="none" strokeLinecap="round" opacity="0.82" />}

          {/* The cyan side mark is the character's one bright signature. */}
          <path className="kblob-signal" d="M96 63 C99 66 99 73 96 79 C94 76 94 69 96 63 Z" fill={signal} />
          <path d="M96.3 66 C96.8 67.5 96.7 69 96.3 70" stroke="#fff" strokeWidth="0.7" strokeLinecap="round" opacity="0.35" />
        </g>
      </g>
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
        <g stroke={color} strokeWidth="2.8" strokeLinecap="round" fill="none">
          <path d={`M${L - 5} ${Y + 1} Q${L} ${Y - 3} ${L + 5} ${Y + 1}`} />
          <path d={`M${R - 5} ${Y + 1} Q${R} ${Y - 3} ${R + 5} ${Y + 1}`} />
        </g>
      );
    case "sleeping":
    case "offline":
      return (
        <g stroke={color} strokeWidth="2.8" strokeLinecap="round" fill="none" opacity={mood === "offline" ? 0.5 : 0.85}>
          <path d={`M${L - 5} ${Y} Q${L} ${Y + 3.5} ${L + 5} ${Y}`} />
          <path d={`M${R - 5} ${Y} Q${R} ${Y + 3.5} ${R + 5} ${Y}`} />
        </g>
      );
    case "error":
      return (
        <g stroke={color} strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" fill="none">
          <path d={`M${L - 4} ${Y - 5} L${L + 3} ${Y} L${L - 4} ${Y + 5}`} />
          <path d={`M${R + 4} ${Y - 5} L${R - 3} ${Y} L${R + 4} ${Y + 5}`} />
        </g>
      );
    case "paused":
      return (
        <g fill={color}>
          <rect x={L - 5} y={Y - 1.8} width="10" height="3.6" rx="1.8" />
          <rect x={R - 5} y={Y - 1.8} width="10" height="3.6" rx="1.8" />
        </g>
      );
    case "waiting_approval":
      return (
        <g className="kblob-eye-open" fill={color}>
          <rect x={L - 5.5} y={Y - 4.2} width="11" height="8.4" rx="4.2" />
          <rect x={R - 5.5} y={Y - 4.2} width="11" height="8.4" rx="4.2" />
        </g>
      );
    default: {
      const width = mood === "running" || mood === "speaking" ? 9 : 10;
      return (
        <g className="kblob-eye-open" fill={color}>
          <rect x={L - width / 2} y={Y - 2.1} width={width} height="4.2" rx="2.1" />
          <rect x={R - width / 2} y={Y - 2.1} width={width} height="4.2" rx="2.1" />
        </g>
      );
    }
  }
}
