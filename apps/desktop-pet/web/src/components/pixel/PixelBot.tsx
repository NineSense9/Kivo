import { useEffect, useMemo, useRef, useState } from "react";
import {
  pixelFrames,
  pixelTransitionFrames,
  type PixelActivity,
  type PixelBody,
} from "./sprites";

/**
 * Site-wide default robot version. Approved by the user after the Round-3 comparison review (v0.8.4).
 * The legacy "v1" art is only kept for the #/sprites comparison sheet.
 */
export const LIVE_BOT_VARIANT: "v1" | "v2" = "v2";

const injected = new Set<string>();

/**
 * One shared keyframe per strip length: the whole frame strip slides left one cell per step, so each bot runs a
 * single transform animation instead of one visibility animation per frame (the old approach cost one running
 * animation + inherited-visibility style recalc per frame per bot).
 */
export function ensureStripKeyframes(n: number, cell: number) {
  const k = `strip-${n}-${cell}`;
  if (n < 2 || injected.has(k)) return;
  injected.add(k);
  if (typeof document === "undefined") return;
  const style = document.createElement("style");
  style.textContent = `@keyframes pxs${n}x${cell}{from{transform:translateX(0)}to{transform:translateX(-${n * cell}px)}}`;
  document.head.appendChild(style);
}

function ensureTransitionKeyframes() {
  const k = "trans-3";
  if (injected.has(k) || typeof document === "undefined") return;
  injected.add(k);
  const style = document.createElement("style");
  style.textContent = [
    `@keyframes pxtr0{0%,33.32%{visibility:visible}33.33%,100%{visibility:hidden}}`,
    `@keyframes pxtr1{0%,33.32%{visibility:hidden}33.33%,66.65%{visibility:visible}66.66%,100%{visibility:hidden}}`,
    `@keyframes pxtr2{0%,66.65%{visibility:hidden}66.66%,99.9%{visibility:visible}100%{visibility:hidden}}`,
    `@keyframes pxloopgate{0%,99.9%{opacity:0}100%{opacity:1}}`,
  ].join("\n");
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

export function isReducedMotionPreferred(): boolean {
  // The console applies the in-app "减少动态效果" setting as <div class="app" data-motion="reduce">.
  if (typeof document !== "undefined" && document.querySelector('.app[data-motion="reduce"]')) return true;
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return true;
  return false;
}

interface PixelBotProps {
  activity: PixelActivity;
  size?: number;
  accent?: string;
  body?: PixelBody;
  look?: { x: number; y: number };
  /** Desynchronizes bots with the same animation across devices & agents. */
  seed?: string;
  title?: string;
  className?: string;
  variant?: "v1" | "v2";
  light?: boolean;
  longIdle?: boolean;
  reduced?: boolean;
}

/** Snap to crisp pixel multiples while preserving 16px / 24px micro-scale renders. */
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
  variant = LIVE_BOT_VARIANT,
  light,
  longIdle = false,
  reduced,
}: PixelBotProps) {
  const px = snapPixelSize(size);
  const micro = variant === "v2" && px <= 24;
  const isLight =
    light ?? (typeof document !== "undefined" && document.documentElement.dataset.surface === "light");
  const isReduced = reduced ?? isReducedMotionPreferred();

  const lx = look ? (look.x > 0.35 ? 1 : look.x < -0.35 ? -1 : 0) : 0;
  const ly = look ? (look.y > 0.45 ? 1 : look.y < -0.45 ? -1 : 0) : 0;

  const set = useMemo(
    () => pixelFrames(activity, body, accent, [lx, ly], { variant, micro, light: isLight, longIdle }),
    [activity, body, accent, lx, ly, variant, micro, isLight, longIdle],
  );

  // Track activity transitions cleanly in pure CSS (zero per-frame JS timers!)
  const prevActRef = useRef<PixelActivity>(activity);
  const [transition, setTransition] = useState<{ from: PixelActivity; to: PixelActivity; seq: number } | null>(null);

  useEffect(() => {
    const prev = prevActRef.current;
    if (prev !== activity) {
      prevActRef.current = activity;
      if (variant === "v2" && !micro && !isReduced) {
        setTransition((old) => ({ from: prev, to: activity, seq: (old?.seq ?? 0) + 1 }));
      }
    }
  }, [activity, variant, micro, isReduced]);

  const transSet = useMemo(() => {
    if (!transition || transition.to !== activity || variant !== "v2" || micro || isReduced) return null;
    return pixelTransitionFrames(transition.from, transition.to, body, accent, { light: isLight });
  }, [transition, activity, variant, micro, isReduced, body, accent, isLight]);

  const n = isReduced ? 1 : set.frames.length;
  const dur = Math.round((n * 1000) / set.fps);
  if (!isReduced) {
    ensureStripKeyframes(n, 32);
    if (transSet) ensureTransitionKeyframes();
  }
  const offset = seed ? hash(seed) % Math.max(1, dur) : 0;
  const transDurMs = 210;
  const visibleFrames = isReduced ? set.frames.slice(0, 1) : set.frames;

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
      {transSet && transition && (
        <g key={`tr-${transition.seq}`}>
          {transSet.frames.slice(0, 3).map((frame, idx) => (
            <g
              key={idx}
              className="pxf-tr"
              style={{
                visibility: "hidden",
                animation: `pxtr${idx} ${transDurMs}ms step-end 1 forwards`,
              }}
            >
              {frame.map((part) => (
                <path key={part.c} d={part.d} fill={part.c} />
              ))}
            </g>
          ))}
        </g>
      )}
      <g
        key={transSet && transition ? `lp-${transition.seq}` : "lp"}
        style={
          transSet && transition
            ? { opacity: 0, animation: `pxloopgate ${transDurMs}ms step-end 1 forwards` }
            : undefined
        }
      >
        <svg x="0" y="0" width="32" height="32" viewBox="0 0 32 32" overflow="hidden">
          <g
            className="pxstrip"
            style={
              n > 1
                ? { animation: `pxs${n}x32 ${dur}ms steps(${n}) infinite`, animationDelay: `-${offset}ms` }
                : undefined
            }
          >
            {visibleFrames.map((frame, i) => (
              <g key={i} className="pxf" transform={i ? `translate(${i * 32} 0)` : undefined}>
                {frame.map((part) => (
                  <path key={part.c} d={part.d} fill={part.c} />
                ))}
              </g>
            ))}
          </g>
        </svg>
      </g>
    </svg>
  );
}
