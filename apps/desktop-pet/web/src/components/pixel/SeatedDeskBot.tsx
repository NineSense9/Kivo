import { useId, useMemo } from "react";
import type { BotBody } from "../KivoBot";
import type { PixelActivity } from "./sprites";

interface Props {
  activity: PixelActivity;
  accent?: string;
  body?: BotBody;
  seatIndex?: number;
  width?: number;
  seed?: string;
}

interface Px {
  x: number;
  y: number;
  w: number;
  h: number;
  c: string;
  o?: number;
}

const SHELL: Record<BotBody, { hi: string; mid: string; shade: string; dark: string; visor: string }> = {
  pearl: { hi: "#f8fafc", mid: "#dbe4f0", shade: "#9fb0c7", dark: "#5c6c84", visor: "#0d1322" },
  obsidian: { hi: "#64748b", mid: "#3b4559", shade: "#252d3d", dark: "#141926", visor: "#070a12" },
  mint: { hi: "#e6fff7", mid: "#b8ebdc", shade: "#73bfa9", dark: "#3f7d6c", visor: "#0b1a17" },
  sakura: { hi: "#fff0f5", mid: "#f5c8d7", shade: "#cf8da4", dark: "#8c5167", visor: "#1e0f17" },
};

const W = 48;
const H = 42;

type DeskMode = "typing" | "terminal" | "operating" | "searching" | "thinking" | "done" | "error" | "idle";

function mapMode(a: PixelActivity): DeskMode {
  switch (a) {
    case "terminal":
      return "terminal";
    case "operating":
      return "operating";
    case "searching":
    case "reading":
      return "searching";
    case "thinking":
    case "waiting":
      return "thinking";
    case "done":
      return "done";
    case "error":
      return "error";
    case "idle":
    case "sleeping":
    case "paused":
    case "offline":
      return "idle";
    default:
      return "typing";
  }
}

function frameDurationMs(mode: DeskMode): number {
  switch (mode) {
    case "typing":
      return 190;
    case "terminal":
      return 210;
    case "operating":
      return 230;
    case "searching":
      return 260;
    case "thinking":
      return 340;
    case "done":
      return 280;
    case "error":
      return 240;
    case "idle":
      return 520;
  }
}

/** Build one 48x42 pixel-art frame of a subagent robot seated in an office chair playing/working at its computer. */
function buildFrame(mode: DeskMode, f: number, body: BotBody, accent: string, seatIndex: number): Px[] {
  const s = SHELL[body];
  const r: Px[] = [];
  const p = (x: number, y: number, w: number, h: number, c: string, o?: number) => {
    r.push(o !== undefined ? { x, y, w, h, c, o } : { x, y, w, h, c });
  };

  const active = mode !== "idle";
  const screenGlow =
    mode === "error"
      ? "#f87171"
      : mode === "done"
        ? "#34d399"
        : mode === "terminal"
          ? "#4ade80"
          : mode === "thinking"
            ? "#c4b5fd"
            : mode === "searching"
              ? "#38bdf8"
              : accent;

  // Floor contact shadow under chair + desk
  p(4, 39, 14, 2, "#000000", 0.32);
  p(19, 39, 27, 2, "#000000", 0.34);

  // ---- 1. Office swivel chair (behind robot) ----
  const leanBack = mode === "thinking" ? -1 : mode === "error" && f % 2 === 1 ? -1 : 0;
  const chairX = 5 + leanBack;
  // Backrest
  p(chairX, 17, 3, 12, "#242d40");
  p(chairX + 1, 18, 2, 10, "#33415c");
  // Seat cushion
  p(chairX + 1, 28, 11, 3, "#2a354b");
  p(chairX + 2, 28, 9, 1, "#3d4c6b");
  // Stem & wheel base
  p(chairX + 5, 31, 2, 6, "#475569");
  p(chairX + 2, 37, 8, 1, "#64748b");
  p(chairX + 2, 38, 2, 2, "#1e293b");
  p(chairX + 8, 38, 2, 2, "#1e293b");

  // ---- 2. Seated robot body & legs (tucked under desk!) ----
  const bob = mode === "done" && f % 2 === 1 ? -1 : mode === "typing" && f === 2 ? 1 : 0;
  const rx = 9 + leanBack;
  const ry = 10 + bob;

  // Seated legs (thighs forward + shins dangling under desk)
  p(rx + 3, 27, 8, 3, s.shade);
  p(rx + 8, 29, 3, 6, s.dark);
  p(rx + 8, 35, 4, 2, "#334155"); // tiny pixel foot

  // Torso (seated upright or leaning into monitor)
  p(rx + 1, ry + 11, 9, 7, s.mid);
  p(rx + 1, ry + 11, 2, 7, s.shade);
  p(rx + 9, ry + 11, 1, 7, s.hi);
  // Chest status light
  p(rx + 6, ry + 13, 2, 2, screenGlow, active ? 0.95 : 0.35);

  // Back arm (left side arm reaching to keyboard)
  if (mode === "done") {
    // Both arms raised cheering!
    const up = f % 2 === 0 ? 0 : -1;
    p(rx + 9, ry + 7 + up, 2, 5, s.hi);
    p(rx + 10, ry + 6 + up, 2, 2, s.mid);
  } else if (mode === "error") {
    p(rx + 9, ry + 6, 2, 5, s.mid);
  } else if (mode !== "thinking" && mode !== "idle") {
    const tapL = mode === "typing" && (f === 0 || f === 2) ? 1 : mode === "terminal" && f === 0 ? 1 : 0;
    p(rx + 9, ry + 12, 5, 2, s.shade);
    p(rx + 13, ry + 13 + tapL, 4, 2, s.mid);
  }

  // ---- 3. Robot head (3/4 view facing right toward monitor!) ----
  // Antenna
  const antX = rx + 4 + (active && f % 2 === 1 ? 1 : 0);
  p(rx + 5, ry - 2, 1, 2, s.dark);
  p(antX, ry - 4, 2, 2, active ? screenGlow : "#64748b");
  if (active && f % 2 === 0) p(antX, ry - 4, 1, 1, "#ffffff", 0.7);

  // Head shell (12x10 rounded pixel box)
  p(rx, ry, 12, 10, s.mid);
  p(rx + 1, ry - 1, 10, 1, s.hi);
  p(rx + 1, ry + 10, 10, 1, s.shade);
  p(rx, ry + 1, 2, 8, s.shade); // left back shadow
  p(rx + 2, ry, 8, 1, s.hi); // top highlight
  // Ear pod on viewer side
  p(rx - 1, ry + 3, 2, 4, s.dark);
  p(rx - 1, ry + 4, 1, 2, screenGlow, active ? 0.7 : 0.25);

  // Visor screen on right-front of head (facing monitor)
  p(rx + 3, ry + 2, 9, 6, s.visor);
  // Subtle monitor screen-light reflection on robot's visor!
  if (active) p(rx + 10, ry + 2, 2, 6, screenGlow, 0.14);

  // Eyes inside visor (looking right toward computer!)
  const eyeColor = mode === "error" ? "#f87171" : mode === "done" ? "#34d399" : screenGlow;
  const eyeShiftY = mode === "thinking" ? -1 : mode === "terminal" && f >= 2 ? 1 : 0;
  const eyeShiftX = mode === "searching" && f % 2 === 1 ? -1 : 0;
  if (mode === "done") {
    // Happy ^ ^ eyes
    p(rx + 5, ry + 4, 1, 1, eyeColor);
    p(rx + 6, ry + 3, 1, 1, eyeColor);
    p(rx + 7, ry + 4, 1, 1, eyeColor);
    p(rx + 9, ry + 4, 1, 1, eyeColor);
    p(rx + 10, ry + 3, 1, 1, eyeColor);
    p(rx + 11, ry + 4, 1, 1, eyeColor);
  } else if (mode === "error") {
    // X X panic eyes
    p(rx + 5, ry + 3, 1, 1, eyeColor);
    p(rx + 7, ry + 3, 1, 1, eyeColor);
    p(rx + 6, ry + 4, 1, 1, eyeColor);
    p(rx + 5, ry + 5, 1, 1, eyeColor);
    p(rx + 7, ry + 5, 1, 1, eyeColor);
    p(rx + 9, ry + 3, 1, 1, eyeColor);
    p(rx + 11, ry + 3, 1, 1, eyeColor);
    p(rx + 10, ry + 4, 1, 1, eyeColor);
    p(rx + 9, ry + 5, 1, 1, eyeColor);
    p(rx + 11, ry + 5, 1, 1, eyeColor);
    // Sweat drop
    p(rx + 1, ry + 2 + (f % 3), 1, 2, "#38bdf8");
  } else if (mode === "idle") {
    // Peaceful resting eyes
    p(rx + 5, ry + 5, 2, 1, "#94a3b8");
    p(rx + 9, ry + 5, 2, 1, "#94a3b8");
    // Tiny floating z Z
    if (f % 2 === 0) p(rx + 12, ry - 3, 2, 1, "#94a3b8", 0.7);
    if (f % 2 === 1) p(rx + 14, ry - 5, 2, 1, "#94a3b8", 0.5);
  } else {
    // Focused glowing eyes looking at monitor (blinks softly on rare frame)
    const blink = mode === "thinking" && f === 3;
    if (blink) {
      p(rx + 5, ry + 5, 2, 1, eyeColor);
      p(rx + 9, ry + 5, 2, 1, eyeColor);
    } else {
      p(rx + 5 + eyeShiftX, ry + 4 + eyeShiftY, 2, 2, eyeColor);
      p(rx + 9 + eyeShiftX, ry + 4 + eyeShiftY, 2, 2, eyeColor);
      p(rx + 6 + eyeShiftX, ry + 4 + eyeShiftY, 1, 1, "#ffffff", 0.75);
      p(rx + 10 + eyeShiftX, ry + 4 + eyeShiftY, 1, 1, "#ffffff", 0.75);
    }
  }

  // Floating mood particles above head
  if (mode === "thinking") {
    p(rx + 12, ry - 2, 1, 1, "#c4b5fd", f === 0 ? 1 : 0.35);
    p(rx + 14, ry - 4, 1, 1, "#c4b5fd", f === 1 ? 1 : 0.35);
    p(rx + 16, ry - 6, 2, 2, "#c4b5fd", f >= 2 ? 0.95 : 0.3);
  } else if (mode === "done") {
    const sp = f % 2 === 0 ? 0 : -1;
    p(rx + 1, ry - 5 + sp, 1, 3, "#fde047");
    p(rx, ry - 4 + sp, 3, 1, "#fde047");
    p(rx + 13, ry - 3 - sp, 1, 2, "#34d399");
  }

  // ---- 4. Pixel Computer Desk (in front of robot, x=18..46) ----
  // Under-desk pixel PC tower (x=37..43, y=30..39)
  p(37, 30, 6, 9, "#182032");
  p(37, 30, 1, 9, "#242f47");
  p(38, 31, 4, 1, "#0f1522");
  p(38, 33, 4, 1, "#0f1522");
  // Blinking power & HDD LEDs on PC tower
  p(39, 36, 1, 1, active ? "#34d399" : "#475569");
  p(41, 36, 1, 1, active && f % 2 === 0 ? screenGlow : "#1e293b");

  // Desk legs
  p(19, 29, 2, 10, "#1c2436");
  p(44, 29, 2, 10, "#1c2436");
  // Desk under-frame & tabletop
  p(18, 27, 29, 2, "#35435e");
  p(18, 27, 29, 1, "#47587a"); // bright top edge
  p(18, 29, 29, 2, "#1f283b");
  // Soft monitor screen glow cast onto tabletop
  if (active) p(22, 27, 17, 1, screenGlow, 0.32);

  // ---- 5. Glowing Pixel Monitor (angled toward robot, x=28..44, y=9..24) ----
  // Monitor stand & foot
  p(34, 23, 4, 3, "#2b3750");
  p(31, 26, 10, 1, "#475569");
  // Monitor outer shell
  p(27, 9, 17, 14, "#1e273a");
  p(28, 8, 15, 1, "#344361");
  p(27, 22, 17, 1, "#111725");
  p(44, 10, 1, 12, "#121826"); // side depth
  // Inner screen canvas (15x11: x=28..42, y=10..20)
  p(28, 10, 15, 11, "#090e1a");
  // Subtle ambient screen backlight
  if (active) p(28, 10, 15, 11, screenGlow, 0.08);

  // Live animated monitor content!
  if (mode === "typing") {
    const scroll = f % 2;
    p(29, 11, 5, 1, screenGlow);
    p(35, 11, 4, 1, "#64748b");
    p(30, 13 - scroll, 8, 1, "#93c5fd");
    p(30, 15 - scroll, 6, 1, "#c4b5fd");
    p(30, 17 - scroll, 9, 1, "#5eead4", 0.85);
    // Active typing line + blinking cursor
    const lineLen = 3 + ((f * 2) % 7);
    p(29, 19, lineLen, 1, "#e2e8f0");
    p(29 + lineLen, 19, 1, 1, f % 2 === 0 ? "#ffffff" : screenGlow);
  } else if (mode === "terminal") {
    p(29, 11, 2, 1, "#4ade80");
    p(32, 11, 7, 1, "#cbd5e1");
    p(29, 13, 10, 1, "#4ade80", f >= 1 ? 0.8 : 0.4);
    p(29, 15, 8, 1, "#94a3b8", f >= 2 ? 0.9 : 0.45);
    p(29, 17, 11, 1, "#4ade80", f === 3 ? 0.95 : 0.35);
    p(29, 19, 2, 1, "#4ade80");
    if (f % 2 === 0) p(32, 19, 2, 1, "#4ade80");
  } else if (mode === "operating") {
    // Mini browser / app window with animated moving cursor
    p(28, 10, 15, 2, "#1e293b");
    p(29, 10, 1, 1, "#f87171");
    p(31, 10, 1, 1, "#fbbf24");
    p(33, 10, 1, 1, "#34d399");
    p(29, 13, 6, 6, screenGlow, 0.45);
    p(36, 13, 6, 2, "#94a3b8", 0.7);
    p(36, 16, 5, 2, "#64748b", 0.7);
    const cx = 31 + (f % 3) * 3;
    const cy = 14 + (f % 2) * 3;
    p(cx, cy, 2, 2, "#ffffff");
  } else if (mode === "searching") {
    p(29, 11, 13, 2, "#1e293b");
    p(30, 11, 6, 1, "#38bdf8");
    const scanY = 14 + (f % 4) * 2;
    p(29, Math.min(19, scanY), 13, 1, "#38bdf8", 0.9);
    p(29, 15, 8, 1, "#475569");
    p(29, 17, 10, 1, "#475569");
  } else if (mode === "thinking") {
    p(31, 15, 2, 2, "#c4b5fd", f === 0 ? 1 : 0.3);
    p(35, 15, 2, 2, "#c4b5fd", f === 1 ? 1 : 0.3);
    p(39, 15, 2, 2, "#c4b5fd", f >= 2 ? 1 : 0.3);
  } else if (mode === "done") {
    // Crisp green checkmark
    p(32, 16, 2, 2, "#34d399");
    p(34, 17, 2, 2, "#34d399");
    p(36, 15, 2, 2, "#34d399");
    p(38, 13, 2, 2, "#34d399");
  } else if (mode === "error") {
    p(28, 10, 15, 11, "#f87171", f % 2 === 0 ? 0.22 : 0.1);
    p(35, 12, 2, 5, "#f87171");
    p(35, 18, 2, 2, "#f87171");
  } else {
    // Gentle dim screensaver dot
    p(30 + f * 3, 15, 2, 1, "#475569", 0.7);
  }
  // Monitor power LED
  p(42, 21, 1, 1, active ? screenGlow : "#475569");

  // ---- 6. Keyboard, Mouse & Foreground Arm (on top of desk!) ----
  // Pixel keyboard (x=19..26, y=25..27) + mouse (x=27..29, y=26)
  p(19, 26, 8, 1, "#475569");
  p(20, 25, 6, 1, "#64748b");
  // Active pressed key flicker!
  if (mode === "typing" || mode === "terminal") {
    p(20 + ((f * 2) % 5), 25, 2, 1, screenGlow, 0.9);
  }
  const mouseShift = mode === "operating" || mode === "searching" ? (f % 2 === 0 ? 0 : 1) : 0;
  p(27 + mouseShift, 26, 2, 1, "#94a3b8");

  // Foreground right arm (viewer side, drawn in front so robot clearly operates keyboard/mouse!)
  if (mode === "done") {
    const up = f % 2 === 0 ? -1 : 0;
    p(rx + 2, ry + 7 + up, 2, 5, s.hi);
    p(rx + 1, ry + 5 + up, 2, 2, s.mid);
  } else if (mode === "error") {
    p(rx + 2, ry + 5, 2, 6, s.hi);
  } else if (mode === "thinking") {
    // Hand on chin pose
    p(rx + 4, ry + 11, 2, 3, s.hi);
    p(rx + 6, ry + 9, 2, 3, s.hi);
  } else if (mode === "idle") {
    // Relaxed arm on lap
    p(rx + 4, ry + 13, 3, 4, s.hi);
  } else if (mode === "operating" || mode === "searching") {
    // Arm neatly bent onto mouse
    p(rx + 5, ry + 13, 6, 2, s.hi);
    p(rx + 10, ry + 14, 7 + mouseShift, 2, s.hi);
    p(rx + 16 + mouseShift, ry + 15, 2, 1, s.mid);
  } else {
    // Typing / terminal: animated alternating tapping arm onto keyboard!
    const tapR = f === 1 || f === 3 ? 1 : 0;
    p(rx + 5, ry + 13, 6, 2, s.hi);
    p(rx + 10, ry + 14 + tapR, 5, 2, s.hi);
    // Tiny typing action spark above keyboard
    if (f === 1 || f === 2) p(22 + (f % 3), 23, 1, 1, "#ffffff", 0.7);
  }

  // ---- 7. Desk personality accessory (x=42..46, y=21..27) ----
  const prop = seatIndex % 5;
  if (prop === 0) {
    // Steaming coffee mug
    p(42, 24, 3, 3, "#e2e8f0");
    p(45, 25, 1, 1, "#cbd5e1");
    if (active) p(43, 21 + (f % 2), 1, 2, "#94a3b8", 0.65);
  } else if (prop === 1) {
    // Cute potted succulent
    p(42, 25, 4, 2, "#c2410c");
    p(43, 23, 2, 2, "#34d399");
    p(42, 24, 1, 1, "#10b981");
    p(45, 24, 1, 1, "#10b981");
  } else if (prop === 2) {
    // Warm mini desk lamp
    p(43, 26, 3, 1, "#64748b");
    p(44, 22, 1, 4, "#64748b");
    p(42, 20, 3, 2, "#fbbf24");
    if (active) p(41, 22, 3, 2, "#fbbf24", 0.14);
  } else if (prop === 3) {
    // Tiny rubber ducky
    p(43, 25, 3, 2, "#fde047");
    p(42, 24, 2, 2, "#fde047");
    p(41, 25, 1, 1, "#f97316");
  } else {
    // Energy drink / soda can
    p(43, 23, 2, 4, "#38bdf8");
    p(43, 24, 2, 1, "#ffffff", 0.75);
  }

  return r;
}

export function SeatedDeskBot({
  activity,
  accent = "#60a5fa",
  body = "pearl",
  seatIndex = 0,
  width = 144,
  seed = "",
}: Props) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const mode = mapMode(activity);
  const frameMs = frameDurationMs(mode);
  const frameCount = 4;
  const totalMs = frameMs * frameCount;

  const frames = useMemo(
    () => Array.from({ length: frameCount }, (_, i) => buildFrame(mode, i, body, accent, seatIndex)),
    [mode, body, accent, seatIndex]
  );

  // Deterministic phase desync so seated robots in a row don't type in creepy robotic unison!
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  // Start every frame in its active timeline, including on the first paint.
  const delayMs = -totalMs - Math.abs(hash % totalMs);

  const height = Math.round((width * H) / W);

  return (
    <svg
      className="pxbot seated-desk-svg"
      width={width}
      height={height}
      viewBox={`0 0 ${W} ${H}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label={`Seated subagent ${mode}`}
    >
      <style>{`
        @keyframes sdb-${uid} {
          0%, 24.99% { visibility: visible; }
          25%, 100% { visibility: hidden; }
        }
      `}</style>
      {frames.map((rects, i) => (
        <g
          key={i}
          className="pxf"
          style={{
            animation: `sdb-${uid} ${totalMs}ms step-end ${delayMs + i * frameMs}ms infinite`,
          }}
        >
          {rects.map((rect, j) => (
            <rect
              key={j}
              x={rect.x}
              y={rect.y}
              width={rect.w}
              height={rect.h}
              fill={rect.c}
              fillOpacity={rect.o}
            />
          ))}
        </g>
      ))}
    </svg>
  );
}
