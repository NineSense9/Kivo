import { useMemo } from "react";
import { pixelFrames, type PixelActivity, type PixelBody } from "./sprites";

const injected = new Set<number>();

function ensureKeyframes(n: number) {
  if (n < 2 || injected.has(n)) return;
  injected.add(n);
  const style = document.createElement("style");
  style.textContent = `@keyframes pxf${n}{0%{visibility:visible}${(100 / n).toFixed(4)}%{visibility:hidden}100%{visibility:hidden}}`;
  document.head.appendChild(style);
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

interface PixelBotProps {
  activity: PixelActivity;
  size?: number;
  accent?: string;
  body?: PixelBody;
  look?: { x: number; y: number };
  /** Desynchronizes bots with the same animation. */
  seed?: string;
  title?: string;
  className?: string;
  variant?: "v1" | "v2";
  agentType?: string;
}

/** Snap to crisp pixel multiples while preserving 16px / 24px micro-scale previews. */
export function snapPixelSize(size: number): number {
  if (size < 32) return Math.max(16, Math.round(size / 8) * 8);
  return Math.max(32, Math.round(size / 16) * 16);
}

export function PixelBot({
  activity,
  size = 64,
  accent = "#67e8f9",
  body = "pearl",
  look,
  seed = "",
  title,
  className,
  variant = "v1",
  agentType = "",
}: PixelBotProps) {
  const lx = look ? (look.x > 0.35 ? 1 : look.x < -0.35 ? -1 : 0) : 0;
  const ly = look ? (look.y > 0.45 ? 1 : look.y < -0.45 ? -1 : 0) : 0;
  const set = useMemo(
    () => pixelFrames(activity, body, accent, [lx, ly], variant, agentType),
    [activity, body, accent, lx, ly, variant, agentType],
  );
  const n = set.frames.length;
  const dur = Math.round((n * 1000) / set.fps);
  ensureKeyframes(n);
  const offset = seed ? hash(seed) % dur : 0;
  const px = snapPixelSize(size);

  return (
    <svg
      className={`pxbot${className ? ` ${className}` : ""}`}
      width={px}
      height={px}
      viewBox="0 0 32 32"
      shapeRendering="crispEdges"
      role="img"
      aria-label={title ?? activity}
    >
      {set.frames.map((frame, i) => (
        <g
          key={i}
          className="pxf"
          style={
            n > 1
              ? { animation: `pxf${n} ${dur}ms step-end infinite`, animationDelay: `-${((n - i) % n) * (dur / n) + offset}ms` }
              : { visibility: "visible" }
          }
        >
          {frame.map((part) => (
            <path key={part.c} d={part.d} fill={part.c} />
          ))}
        </g>
      ))}
    </svg>
  );
}
