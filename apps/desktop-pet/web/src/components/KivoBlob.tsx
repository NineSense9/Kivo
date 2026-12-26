import { useEffect, useId, useMemo, useRef } from "react";
import type { BotBody, BotMood } from "./KivoBot";

interface KivoBlobProps {
  mood: BotMood;
  size?: number;
  accent?: string;
  body?: BotBody;
  look?: { x: number; y: number };
  amplitude?: number;
  shadow?: boolean;
  variant?: "v1" | "v2";
}

interface SkinPalette {
  hi: string;
  mid: string;
  low: string;
  deep: string;
  rim: string;
  edge: string;
  eyeTop: string;
  eyeMid: string;
  eyeBot: string;
  catchlight: string;
}

const SKIN: Record<BotBody, SkinPalette> = {
  pearl: {
    hi: "#ffffff",
    mid: "#f6f8fc",
    low: "#dde4f0",
    deep: "#c2cde0",
    rim: "#aebcd2",
    edge: "rgba(255, 255, 255, 0.55)",
    eyeTop: "#363e52",
    eyeMid: "#131722",
    eyeBot: "#06080d",
    catchlight: "#ffffff",
  },
  obsidian: {
    hi: "#677389",
    mid: "#434c60",
    low: "#2a3140",
    deep: "#1a1f2b",
    rim: "#10141d",
    edge: "rgba(180, 198, 224, 0.24)",
    eyeTop: "#ffffff",
    eyeMid: "#e2e8f4",
    eyeBot: "#b8c4d9",
    catchlight: "#ffffff",
  },
  mint: {
    hi: "#f7fffd",
    mid: "#e2f7f1",
    low: "#bce2d7",
    deep: "#94c6b8",
    rim: "#7eb5a6",
    edge: "rgba(255, 255, 255, 0.5)",
    eyeTop: "#2c403c",
    eyeMid: "#12211e",
    eyeBot: "#07100e",
    catchlight: "#ffffff",
  },
  sakura: {
    hi: "#fffafc",
    mid: "#fcebf1",
    low: "#edd0db",
    deep: "#d8b0bf",
    rim: "#c496a8",
    edge: "rgba(255, 255, 255, 0.5)",
    eyeTop: "#422b36",
    eyeMid: "#1f1219",
    eyeBot: "#0f070c",
    catchlight: "#ffffff",
  },
};

interface LobeSpec {
  angle: number;
  radius: number;
  valley: number;
  phase: number;
  weight: number;
}

const LOBE_COUNT = 12;

// 12 slightly irregular organic cloud-flower scallops (hand-sculpted feel, not mechanical gear).
const LOBES: LobeSpec[] = [
  { angle: -Math.PI / 2 - 0.02, radius: 44.6, valley: 38.4, phase: 0.0, weight: 1.04 },
  { angle: -Math.PI / 2 + 0.52, radius: 43.4, valley: 37.8, phase: 0.9, weight: 0.96 },
  { angle: -Math.PI / 2 + 1.05, radius: 45.0, valley: 38.5, phase: 1.7, weight: 1.05 },
  { angle: -Math.PI / 2 + 1.59, radius: 43.2, valley: 37.9, phase: 2.5, weight: 0.95 },
  { angle: -Math.PI / 2 + 2.11, radius: 44.5, valley: 38.4, phase: 3.3, weight: 1.02 },
  { angle: -Math.PI / 2 + 2.63, radius: 43.6, valley: 38.0, phase: 4.1, weight: 0.98 },
  { angle: -Math.PI / 2 + 3.16, radius: 44.8, valley: 38.5, phase: 4.9, weight: 1.03 },
  { angle: -Math.PI / 2 + 3.68, radius: 43.3, valley: 37.7, phase: 5.7, weight: 0.96 },
  { angle: -Math.PI / 2 + 4.21, radius: 44.7, valley: 38.3, phase: 0.5, weight: 1.04 },
  { angle: -Math.PI / 2 + 4.74, radius: 43.5, valley: 37.9, phase: 1.4, weight: 0.97 },
  { angle: -Math.PI / 2 + 5.26, radius: 44.4, valley: 38.2, phase: 2.2, weight: 1.01 },
  { angle: -Math.PI / 2 + 5.78, radius: 43.8, valley: 38.1, phase: 3.1, weight: 0.98 },
];

const CX = 60;
const CY = 60;

/**
 * Generates one watertight closed cubic-Bezier scalloped cloud-puff path.
 * Each perimeter lobe smoothly swells and sways out of phase without ever detaching from the body.
 */
export function buildPuffPath(t: number, amp: number, sway: number): string {
  const crests = LOBES.map((l, i) => {
    const wave =
      Math.sin(t + i * 1.15 + l.phase) * amp * l.weight +
      Math.cos(t * 0.68 - i * 0.85 + l.phase * 0.6) * (amp * 0.42);
    const aWave = Math.sin(t * 0.82 + i * 1.55 + l.phase) * sway;
    return {
      angle: l.angle + aWave,
      r: l.radius + wave,
      vBase: l.valley + wave * 0.34,
    };
  });

  // Compute soft pinched valleys midway between adjacent crests.
  const valleys = crests.map((curr, i) => {
    const next = crests[(i + 1) % LOBE_COUNT];
    let da = next.angle - curr.angle;
    if (da <= 0) da += Math.PI * 2;
    const angle = curr.angle + da * 0.5;
    const r = (curr.vBase + next.vBase) * 0.5;
    return {
      angle,
      r,
      x: CX + r * Math.cos(angle),
      y: CY + r * Math.sin(angle),
    };
  });

  const parts: string[] = [];
  const startV = valleys[LOBE_COUNT - 1];
  parts.push(`M ${startV.x.toFixed(2)} ${startV.y.toFixed(2)}`);

  for (let i = 0; i < LOBE_COUNT; i++) {
    const vPrev = valleys[(i + LOBE_COUNT - 1) % LOBE_COUNT];
    const vNext = valleys[i];
    const c = crests[i];

    const px = CX + c.r * Math.cos(c.angle);
    const py = CY + c.r * Math.sin(c.angle);

    let spanL = c.angle - vPrev.angle;
    if (spanL <= 0) spanL += Math.PI * 2;
    let spanR = vNext.angle - c.angle;
    if (spanR <= 0) spanR += Math.PI * 2;

    // Tangent at crest is perpendicular to radial, giving broad marshmallow-plump scallops.
    const tx = -Math.sin(c.angle);
    const ty = Math.cos(c.angle);
    const hL = c.r * spanL * 0.56;
    const hR = c.r * spanR * 0.56;

    // Control points near valleys pull outward to form crisp soft plush creases.
    const aOutL = vPrev.angle + spanL * 0.14;
    const rOutL = c.r * 0.98;
    const c1x = CX + rOutL * Math.cos(aOutL);
    const c1y = CY + rOutL * Math.sin(aOutL);
    const c2x = px - tx * hL;
    const c2y = py - ty * hL;

    const c3x = px + tx * hR;
    const c3y = py + ty * hR;
    const aOutR = vNext.angle - spanR * 0.14;
    const rOutR = c.r * 0.98;
    const c4x = CX + rOutR * Math.cos(aOutR);
    const c4y = CY + rOutR * Math.sin(aOutR);

    parts.push(
      `C ${c1x.toFixed(2)} ${c1y.toFixed(2)}, ${c2x.toFixed(2)} ${c2y.toFixed(2)}, ${px.toFixed(2)} ${py.toFixed(2)}`,
      `C ${c3x.toFixed(2)} ${c3y.toFixed(2)}, ${c4x.toFixed(2)} ${c4y.toFixed(2)}, ${vNext.x.toFixed(2)} ${vNext.y.toFixed(2)}`
    );
  }

  parts.push("Z");
  return parts.join(" ");
}

function moodMotion(mood: BotMood, amplitude: number): { speed: number; amp: number; sway: number } {
  switch (mood) {
    case "running":
      return { speed: 3.1, amp: 2.35, sway: 0.03 };
    case "speaking":
      return { speed: 3.6, amp: 2.0 + amplitude * 2.4, sway: 0.032 };
    case "listening":
      return { speed: 2.7, amp: 2.1, sway: 0.025 };
    case "thinking":
      return { speed: 2.4, amp: 2.05, sway: 0.028 };
    case "waiting_approval":
      return { speed: 2.9, amp: 2.2, sway: 0.026 };
    case "done":
      return { speed: 2.8, amp: 2.2, sway: 0.025 };
    case "error":
      return { speed: 2.2, amp: 1.6, sway: 0.018 };
    case "sleeping":
    case "paused":
      return { speed: 0.95, amp: 1.2, sway: 0.014 };
    case "offline":
      return { speed: 0.65, amp: 0.85, sway: 0.01 };
    default:
      return { speed: 1.85, amp: 1.85, sway: 0.024 };
  }
}

/** Kivo's main character: a plush white scalloped cloud-puff with glossy bead eyes and living rippling petals. */
export function KivoBlob({
  mood,
  size = 96,
  accent = "#67e8f9",
  body = "pearl",
  look,
  amplitude = 0,
  shadow = true,
  variant = "v1",
}: KivoBlobProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const shapeRef = useRef<SVGPathElement | null>(null);
  const phaseRef = useRef(0);
  const s = SKIN[body];
  const isV2 = variant === "v2";
  const micro = size <= 36;
  const amp = Math.max(0, Math.min(1, amplitude));
  const lx = Math.max(-1, Math.min(1, look?.x ?? 0)) * 4.2;
  const ly = Math.max(-1, Math.min(1, look?.y ?? 0)) * 2.8;
  const eyeShift = mood === "thinking" ? "translate(2.5px,-3px)" : `translate(${lx.toFixed(2)}px, ${ly.toFixed(2)}px)`;
  const pulse = mood === "speaking" ? 1 + amp * 0.035 : 1;

  const initialPath = useMemo(() => buildPuffPath(0.6, 1.5, 0.02), []);

  // Animate the seamless scalloped perimeter directly on the SVG path ref (zero React re-renders per frame).
  useEffect(() => {
    if (size < 36) return;
    if (typeof window === "undefined") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;

    let raf = 0;
    let last = performance.now();
    const { speed, amp: lobeAmp, sway } = moodMotion(mood, amp);

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      phaseRef.current += dt * speed;
      if (shapeRef.current) {
        shapeRef.current.setAttribute("d", buildPuffPath(phaseRef.current, lobeAmp, sway));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [mood, amp, size]);

  const haloColor =
    mood === "waiting_approval"
      ? "#fbbf24"
      : mood === "error"
        ? "#fb7185"
        : mood === "done"
          ? "#34d399"
          : accent;
  const showHalo = mood === "running" || mood === "listening" || mood === "speaking" || mood === "waiting_approval" || mood === "error";

  const shapeId = `kbshape${uid}`;
  const clipId = `kbclip${uid}`;
  const bodyGrad = `kbbody${uid}`;
  const specGrad = `kbspec${uid}`;
  const eyeGrad = `kbeye${uid}`;
  const haloGrad = `kbhalo${uid}`;
  const rimBlur = `kbblur${uid}`;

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
        <path id={shapeId} ref={shapeRef} d={initialPath} />
        <clipPath id={clipId}>
          <use href={`#${shapeId}`} />
        </clipPath>

        {/* Soft plush 3D dome lighting */}
        <radialGradient id={bodyGrad} cx="42%" cy="32%" r="74%" fx="38%" fy="28%">
          <stop offset="0%" stopColor={s.hi} />
          <stop offset="52%" stopColor={s.mid} />
          <stop offset="84%" stopColor={s.low} />
          <stop offset="100%" stopColor={s.deep} />
        </radialGradient>

        {/* Gentle warm-velvet upper dome sheen */}
        <radialGradient id={specGrad} cx="44%" cy="34%" r="48%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity={body === "obsidian" ? "0.18" : "0.55"} />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>

        {/* Glossy 3D bead eye shading */}
        <radialGradient id={eyeGrad} cx="35%" cy="30%" r="70%">
          <stop offset="0%" stopColor={s.eyeTop} />
          <stop offset="48%" stopColor={s.eyeMid} />
          <stop offset="100%" stopColor={s.eyeBot} />
        </radialGradient>

        {/* Subtle status aura */}
        <radialGradient id={haloGrad} cx="50%" cy="50%" r="50%">
          <stop offset="55%" stopColor={haloColor} stopOpacity="0.24" />
          <stop offset="100%" stopColor={haloColor} stopOpacity="0" />
        </radialGradient>

        {/* Soft pillow bevel inside every scalloped petal */}
        <filter id={rimBlur} x="-15%" y="-15%" width="130%" height="130%">
          <feGaussianBlur stdDeviation="3.4" />
        </filter>
      </defs>

      {shadow && <ellipse className="kblob-shadow" cx="60" cy="111" rx="30" ry="4.2" />}

      <g className="kblob-hop">
        <g className="kblob-squish" style={{ transform: `scale(${pulse})` }}>
          {showHalo && <circle className="kblob-aura" cx="60" cy="60" r="54" fill={`url(#${haloGrad})`} />}

          {/* Base 3D shaded scalloped puffball */}
          <use href={`#${shapeId}`} fill={`url(#${bodyGrad})`} />

          {/* Clipped inner 3D pillow rim shadow (follows every moving petal seamlessly) */}
          <g clipPath={`url(#${clipId})`} pointerEvents="none">
            <use
              href={`#${shapeId}`}
              fill="none"
              stroke={s.rim}
              strokeWidth={isV2 ? "8.5" : "7.5"}
              opacity={isV2 ? "0.7" : "0.62"}
              filter={`url(#${rimBlur})`}
              transform="translate(2.4, 3.6)"
            />
            <ellipse cx={isV2 ? "48" : "52"} cy={isV2 ? "40" : "44"} rx={isV2 ? "30" : "28"} ry={isV2 ? "21" : "20"} fill={`url(#${specGrad})`} />
            {isV2 && !micro && (
              <>
                {/* Crisp top-left porcelain key-light crescent & warm bounce light */}
                <path
                  d="M34 42 C38 28, 54 22, 68 25 C55 26, 42 33, 36 45 Z"
                  fill="#ffffff"
                  opacity={body === "obsidian" ? "0.24" : "0.72"}
                />
                <ellipse
                  cx="62"
                  cy="88"
                  rx="26"
                  ry="10"
                  fill={haloColor}
                  opacity={showHalo ? "0.18" : "0.08"}
                  filter={`url(#${rimBlur})`}
                />
              </>
            )}
          </g>

          {/* Delicate bright edge highlight (with subtle luminous rim in v2) */}
          <use
            href={`#${shapeId}`}
            fill="none"
            stroke={isV2 && showHalo ? haloColor : s.edge}
            strokeOpacity={isV2 && showHalo ? 0.55 : 1}
            strokeWidth={isV2 ? (micro ? "1.6" : "1.25") : "0.9"}
          />

          {/* Soft plush rosy cheeks in v2 */}
          {isV2 && !micro && mood !== "offline" && (
            <g opacity={mood === "done" || mood === "speaking" ? "0.42" : mood === "error" ? "0.5" : "0.24"}>
              <ellipse cx="39.5" cy="64.5" rx="5.2" ry="3.1" fill={mood === "error" ? "#fb7185" : "#f48fb1"} />
              <ellipse cx="80.5" cy="64.5" rx="5.2" ry="3.1" fill={mood === "error" ? "#fb7185" : "#f48fb1"} />
            </g>
          )}

          {/* Glossy bead eyes */}
          <g className="kblob-eyes" style={{ transform: eyeShift }}>
            <BlobEyes
              mood={mood}
              eyeGrad={`url(#${eyeGrad})`}
              strokeColor={s.eyeMid}
              catchlight={s.catchlight}
              isV2={isV2}
              micro={micro}
            />
          </g>

          {isV2 ? (
            <BlobMouthAndBadges mood={mood} strokeColor={s.eyeMid} haloColor={haloColor} amp={amp} micro={micro} />
          ) : (
            mood === "speaking" && (
              <path
                d="M56.5 72 Q60 74.8 63.5 72"
                stroke={s.eyeMid}
                strokeWidth={1.6 + amp * 0.9}
                fill="none"
                strokeLinecap="round"
                opacity="0.75"
              />
            )
          )}
        </g>
      </g>
    </svg>
  );
}

function BlobMouthAndBadges({
  mood,
  strokeColor,
  haloColor,
  amp,
  micro,
}: {
  mood: BotMood;
  strokeColor: string;
  haloColor: string;
  amp: number;
  micro: boolean;
}) {
  if (micro) return null;
  return (
    <g pointerEvents="none">
      {/* Expressive micro-mouths */}
      {mood === "speaking" && (
        <g>
          <ellipse cx="60" cy="70.5" rx={3.6 + amp * 1.6} ry={2.4 + amp * 2.6} fill={strokeColor} opacity="0.88" />
          <ellipse cx="60" cy={71.4 + amp * 0.8} rx={2.2 + amp * 0.8} ry={1.1 + amp * 0.9} fill="#fb7185" opacity="0.8" />
        </g>
      )}
      {(mood === "idle" || mood === "done") && (
        <path
          d={mood === "done" ? "M55.5 68.5 Q60 72.8 64.5 68.5" : "M57.2 68.8 Q60 70.8 62.8 68.8"}
          stroke={strokeColor}
          strokeWidth="2"
          strokeLinecap="round"
          fill="none"
          opacity="0.72"
        />
      )}
      {mood === "error" && (
        <path d="M56.2 71.5 Q60 68.2 63.8 71.5" stroke={strokeColor} strokeWidth="2.1" strokeLinecap="round" fill="none" opacity="0.78" />
      )}
      {mood === "waiting_approval" && <circle cx="60" cy="70" r="2" fill={strokeColor} opacity="0.7" />}

      {/* Ambient state badges */}
      {mood === "thinking" && (
        <g fill="#c4b5fd">
          <circle cx="84" cy="36" r="2.2" opacity="0.65" />
          <circle cx="90" cy="28" r="3.1" opacity="0.82" />
          <rect x="92" y="13" width="19" height="12" rx="6" fill="#1e1b4b" stroke="#a78bfa" strokeWidth="1.2" />
          <circle cx="97.5" cy="19" r="1.3" fill="#ddd6fe" />
          <circle cx="101.5" cy="19" r="1.3" fill="#ddd6fe" />
          <circle cx="105.5" cy="19" r="1.3" fill="#ddd6fe" />
        </g>
      )}
      {mood === "listening" && (
        <g stroke={haloColor} strokeWidth="2" strokeLinecap="round" fill="none" opacity="0.75">
          <path d="M18 51 Q13 60 18 69" />
          <path d="M12 46 Q5 60 12 74" opacity="0.48" />
          <path d="M102 51 Q107 60 102 69" />
          <path d="M108 46 Q115 60 108 74" opacity="0.48" />
        </g>
      )}
      {mood === "waiting_approval" && (
        <g transform="translate(88, 16)">
          <circle cx="8" cy="8" r="8.5" fill="#451a03" stroke="#fbbf24" strokeWidth="1.4" />
          <path d="M8 4.2 V9.2" stroke="#fde68a" strokeWidth="2.1" strokeLinecap="round" />
          <circle cx="8" cy="12.2" r="1.2" fill="#fde68a" />
        </g>
      )}
      {mood === "done" && (
        <path
          d="M93 17 L95.2 22.8 L101 25 L95.2 27.2 L93 33 L90.8 27.2 L85 25 L90.8 22.8 Z"
          fill="#34d399"
          stroke="#a7f3d0"
          strokeWidth="0.8"
        />
      )}
      {mood === "error" && (
        <path d="M92 22 C92 22 96 28 96 31 A4 4 0 1 1 88 31 C88 28 92 22 92 22 Z" fill="#38bdf8" opacity="0.85" />
      )}
      {mood === "sleeping" && (
        <g fill="#94a3b8" fontFamily="var(--font-mono)" fontWeight="800">
          <text x="84" y="34" fontSize="10" opacity="0.7">z</text>
          <text x="92" y="24" fontSize="13" opacity="0.9">Z</text>
        </g>
      )}
    </g>
  );
}

function BlobEyes({
  mood,
  eyeGrad,
  strokeColor,
  catchlight,
  isV2 = false,
  micro = false,
}: {
  mood: BotMood;
  eyeGrad: string;
  strokeColor: string;
  catchlight: string;
  isV2?: boolean;
  micro?: boolean;
}) {
  const L = 49.5;
  const R = 70.5;
  const Y = 57.5;

  switch (mood) {
    case "done":
      return (
        <g stroke={strokeColor} strokeWidth={isV2 ? "3.2" : "2.9"} strokeLinecap="round" fill="none">
          <path d={`M${L - 5.2} ${Y + 1.8} Q${L} ${Y - 4.8} ${L + 5.2} ${Y + 1.8}`} />
          <path d={`M${R - 5.2} ${Y + 1.8} Q${R} ${Y - 4.8} ${R + 5.2} ${Y + 1.8}`} />
        </g>
      );
    case "sleeping":
      return (
        <g stroke={strokeColor} strokeWidth="2.6" strokeLinecap="round" fill="none" opacity="0.82">
          <path d={`M${L - 4.8} ${Y} Q${L} ${Y + 3.8} ${L + 4.8} ${Y}`} />
          <path d={`M${R - 4.8} ${Y} Q${R} ${Y + 3.8} ${R + 4.8} ${Y}`} />
        </g>
      );
    case "error":
      return (
        <g stroke={strokeColor} strokeWidth={isV2 ? "3.1" : "2.8"} strokeLinecap="round" strokeLinejoin="round" fill="none">
          <path d={`M${L - 4.2} ${Y - 4.2} L${L + 3.0} ${Y} L${L - 4.2} ${Y + 4.2}`} />
          <path d={`M${R + 4.2} ${Y - 4.2} L${R - 3.0} ${Y} L${R + 4.2} ${Y + 4.2}`} />
        </g>
      );
    case "paused":
      return (
        <g fill={strokeColor} opacity="0.85">
          <rect x={L - 4.8} y={Y - 1.6} width="9.6" height="3.2" rx="1.6" />
          <rect x={R - 4.8} y={Y - 1.6} width="9.6" height="3.2" rx="1.6" />
        </g>
      );
    default: {
      if (isV2) {
        const rx = micro ? 5.0 : mood === "listening" ? 5.2 : 4.7;
        const ry = micro ? 5.5 : mood === "listening" ? 5.7 : mood === "running" ? 4.8 : 5.4;
        const rRightY = mood === "waiting_approval" && !micro ? ry * 1.12 : ry;
        const opacity = mood === "offline" ? 0.45 : 1;
        return (
          <g className="kblob-eye-open" opacity={opacity}>
            <ellipse cx={L} cy={Y} rx={rx} ry={ry} fill={eyeGrad} />
            <ellipse cx={R} cy={Y} rx={rx} ry={rRightY} fill={eyeGrad} />
            {/* Dual layered anime-plush catchlights */}
            <circle cx={L - 1.6} cy={Y - 1.9} r={rx * 0.35} fill={catchlight} opacity="0.96" />
            <circle cx={R - 1.6} cy={Y - 1.9} r={rx * 0.35} fill={catchlight} opacity="0.96" />
            {!micro && (
              <>
                <circle cx={L + 1.6} cy={Y + 1.9} r={rx * 0.16} fill={catchlight} opacity="0.45" />
                <circle cx={R + 1.6} cy={Y + 1.9} r={rx * 0.16} fill={catchlight} opacity="0.45" />
                {mood === "running" && (
                  <g stroke={strokeColor} strokeWidth="1.9" strokeLinecap="round" opacity="0.68">
                    <path d={`M${L - 4.8} ${Y - 7.0} L${L + 3.8} ${Y - 5.6}`} />
                    <path d={`M${R + 4.8} ${Y - 7.0} L${R - 3.8} ${Y - 5.6}`} />
                  </g>
                )}
                {mood === "waiting_approval" && (
                  <path
                    d={`M${R - 4.6} ${Y - 7.8} Q${R} ${Y - 10.2} ${R + 4.6} ${Y - 7.4}`}
                    stroke={strokeColor}
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    fill="none"
                    opacity="0.72"
                  />
                )}
              </>
            )}
          </g>
        );
      }
      const r = mood === "waiting_approval" ? 5.1 : 4.6;
      const opacity = mood === "offline" ? 0.48 : 1;
      return (
        <g className="kblob-eye-open" opacity={opacity}>
          <circle cx={L} cy={Y} r={r} fill={eyeGrad} />
          <circle cx={R} cy={Y} r={r} fill={eyeGrad} />
          <circle cx={L - 1.55} cy={Y - 1.65} r={r * 0.31} fill={catchlight} opacity="0.92" />
          <circle cx={R - 1.55} cy={Y - 1.65} r={r * 0.31} fill={catchlight} opacity="0.92" />
          <circle cx={L + 1.5} cy={Y + 1.6} r={r * 0.12} fill={catchlight} opacity="0.28" />
          <circle cx={R + 1.5} cy={Y + 1.6} r={r * 0.12} fill={catchlight} opacity="0.28" />
        </g>
      );
    }
  }
}
