import { useMemo } from "react";
import type { BotBody } from "../KivoBot";
import { LIVE_BOT_VARIANT, ensureStripKeyframes, isReducedMotionPreferred } from "./PixelBot";
import type { PixelActivity } from "./sprites";

interface Props {
  activity: PixelActivity;
  accent?: string;
  body?: BotBody;
  seatIndex?: number;
  width?: number;
  seed?: string;
  variant?: "v1" | "v2";
  light?: boolean;
  reduced?: boolean;
}

interface Px {
  x: number;
  y: number;
  w: number;
  h: number;
  c: string;
  o?: number;
}

const SHELL: Record<BotBody, { hi: string; mid: string; shade: string; dark: string; rim: string; visor: string }> = {
  pearl: { hi: "#ffffff", mid: "#e6edf7", shade: "#bac7dc", dark: "#7a8ca8", rim: "#2a3752", visor: "#0d1422" },
  obsidian: { hi: "#7889ad", mid: "#45516d", shade: "#2c3449", dark: "#191f2e", rim: "#080c14", visor: "#060911" },
  mint: { hi: "#ffffff", mid: "#dcf6ee", shade: "#a3dac9", dark: "#5f9e8c", rim: "#153b31", visor: "#0a1c17" },
  sakura: { hi: "#ffffff", mid: "#fbe5ed", shade: "#e6b2c2", dark: "#a86d80", rim: "#381a27", visor: "#1d0e15" },
};

const W = 48;
const H = 42;

export type DeskMode = "typing" | "terminal" | "operating" | "searching" | "thinking" | "done" | "error" | "idle";

export function mapSeatedMode(a: PixelActivity): DeskMode {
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

function frameDurationMs(mode: DeskMode, isV2: boolean): number {
  if (!isV2) {
    return { typing: 190, terminal: 210, operating: 230, searching: 260, thinking: 340, done: 280, error: 240, idle: 520 }[mode];
  }
  switch (mode) {
    case "typing":
      return 145;
    case "terminal":
      return 175;
    case "operating":
      return 185;
    case "searching":
      return 200;
    case "thinking":
      return 260;
    case "done":
      return 190;
    case "error":
      return 165;
    case "idle":
      return 360;
  }
}

/**
 * Build one 48x42 pixel-art frame of a unified subagent robot seated at its workstation.
 * v1: 4 frames per mode.
 * v2: 8 distinct frames per mode (S3: idle coffee-sip & chair swivel, done 360° chair spin cheer,
 *     error hands-on-head panic, unified 3-tier shading + diagonal visor reflection + worker ID badge).
 */
export function buildSeatedFrame(
  mode: DeskMode,
  f: number,
  body: BotBody,
  accent: string,
  seatIndex: number,
  variant: "v1" | "v2" = "v1",
  light = false,
): Px[] {
  const s = SHELL[body];
  const r: Px[] = [];
  const p = (x: number, y: number, w: number, h: number, c: string, o?: number) => {
    r.push(o !== undefined ? { x, y, w, h, c, o } : { x, y, w, h, c });
  };

  const isV2 = variant === "v2";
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

  const furn = light
    ? {
        shadowOp: 0.14,
        chairBack: "#64748b",
        chairHi: "#94a3b8",
        chairSeat: "#475569",
        stem: "#94a3b8",
        wheel: "#334155",
        tower: "#cbd5e1",
        towerEdge: "#e2e8f0",
        towerSlot: "#64748b",
        deskLeg: "#94a3b8",
        deskTop: "#e2e8f0",
        deskEdge: "#f8fafc",
        deskApron: "#cbd5e1",
        monShell: "#334155",
        monTop: "#64748b",
        monBase: "#475569",
        kbBase: "#64748b",
        kbKeys: "#94a3b8",
      }
    : {
        shadowOp: 0.33,
        chairBack: "#242d40",
        chairHi: "#3a4a6b",
        chairSeat: "#2a354b",
        stem: "#475569",
        wheel: "#1e293b",
        tower: "#182032",
        towerEdge: "#242f47",
        towerSlot: "#0f1522",
        deskLeg: "#1c2436",
        deskTop: "#35435e",
        deskEdge: "#52668c",
        deskApron: "#1f283b",
        monShell: "#1e273a",
        monTop: "#3a4c6e",
        monBase: "#475569",
        kbBase: "#475569",
        kbKeys: "#64748b",
      };

  // Floor contact shadow
  p(4, 39, 14, 2, "#000000", furn.shadowOp);
  p(19, 39, 27, 2, "#000000", furn.shadowOp);

  // Chair swivel & posture state for 8-frame v2 animations!
  // In v2 done: frames 2..5 perform a full joyful swivel in the chair (facing viewer at f=3,4)!
  // In v2 idle: frames 4..6 swivel slightly & take a sip of coffee!
  const chairSpinFront = isV2 && mode === "done" && (f === 3 || f === 4);
  const chairSpinSide = isV2 && ((mode === "done" && (f === 2 || f === 5)) || (mode === "idle" && (f === 2 || f === 3)));
  const sippingCoffee = isV2 && mode === "idle" && (f === 5 || f === 6);

  const leanBack =
    mode === "thinking"
      ? f >= 2 && f <= 5
        ? -1
        : 0
      : mode === "error"
        ? f === 0
          ? -1
          : f % 2 === 1
            ? -1
            : 0
        : sippingCoffee
          ? -1
          : 0;
  const chairX = 5 + leanBack;

  // ---- 1. Ergonomic Swivel Chair ----
  if (chairSpinFront) {
    // Chair backrest visible directly behind centered spinning robot!
    p(chairX + 1, 15, 10, 13, furn.chairBack);
    p(chairX + 2, 16, 8, 11, furn.chairHi);
  } else {
    const backW = chairSpinSide ? 4 : 3;
    p(chairX, isV2 ? 15 : 17, backW, isV2 ? 14 : 12, furn.chairBack);
    p(chairX + 1, isV2 ? 16 : 18, backW - 1, isV2 ? 12 : 10, furn.chairHi);
  }
  p(chairX + 1, 28, 11, 3, furn.chairSeat);
  p(chairX + 2, 28, 9, 1, furn.chairHi);
  p(chairX + 5, 31, 2, 6, furn.stem);
  p(chairX + 2, 37, 8, 1, furn.chairHi);
  const wheelShift = isV2 && (mode === "done" || chairSpinSide) ? f % 2 : 0;
  p(chairX + 2 + wheelShift, 38, 2, 2, furn.wheel);
  p(chairX + 8 - wheelShift, 38, 2, 2, furn.wheel);

  // ---- 2. Seated Robot Torso & Legs ----
  const bob =
    mode === "done"
      ? [0, 1, -1, -2, -2, -1, 0, 0][f % 8]
      : mode === "error" && isV2
        ? [-2, -1, 0, 0, 0, 0, 1, 0][f % 8]
        : mode === "typing"
          ? f === 2 || f === 6
            ? 1
            : 0
          : mode === "idle" && isV2
            ? f === 1 || f === 7
              ? 1
              : 0
            : 0;
  const rx = 9 + leanBack;
  const ry = 10 + bob;

  // Seated legs
  p(rx + 3, 27, 8, 3, s.shade);
  p(rx + 8, 29, 3, 6, s.dark);
  p(rx + 8, 35, 4, 2, "#334155");

  // Torso (3-tier shading + waist seam + worker ID badge in v2)
  p(rx + 1, ry + 11, 9, 7, s.mid);
  p(rx + 1, ry + 11, 2, 7, s.shade);
  p(rx + 8, ry + 11, 2, 7, s.hi);
  if (isV2) {
    p(rx + 1, ry + 10, 8, 1, s.rim);
    p(rx + 2, ry + 16, 7, 1, s.dark); // waist seam
    // Chest worker ID badge + theme-accent chest lamp
    p(rx + 7, ry + 12, 3, 4, "#ffffff");
    p(rx + 7, ry + 12, 3, 1, accent);
    p(rx + 4, ry + 13, 2, 1, active ? accent : s.dark);
  } else {
    p(rx + 6, ry + 13, 2, 2, screenGlow, active ? 0.95 : 0.35);
  }

  // Back arm
  if (mode === "done") {
    const up = f % 2 === 0 ? 0 : -1;
    p(rx + 9, ry + 6 + up, 2, 6, s.hi);
    p(rx + 10, ry + 5 + up, 2, 2, accent);
  } else if (mode === "error") {
    // Hands-on-head panic (抱头)!
    p(rx + 10, ry + 3, 2, 8, s.mid);
    p(rx + 9, ry + 1, 2, 3, s.hi);
  } else if (mode !== "thinking" && mode !== "idle") {
    const tapL = mode === "typing" && f % 2 === 0 ? 1 : mode === "terminal" && f % 3 === 0 ? 1 : 0;
    p(rx + 9, ry + 12, 5, 2, s.shade);
    p(rx + 13, ry + 13 + tapL, 4, 2, s.mid);
  }

  // ---- 3. Unified Sleek Head & Visor ----
  const headShakeX = isV2 && mode === "error" && f >= 2 ? (f % 2 === 0 ? -1 : 1) : isV2 && mode === "thinking" && f >= 3 && f <= 6 ? 1 : 0;
  const headNodY = isV2 && mode === "terminal" && (f === 5 || f === 7) ? 1 : 0;
  const hx = rx + headShakeX;
  const hy = ry + headNodY;

  // Ringed antenna + pulsing outer halo in v2
  const antX = hx + 4 + (active && f % 2 === 1 ? 1 : 0);
  if (isV2) {
    p(hx + 4, hy - 1, 3, 1, s.dark); // base ring collar
    p(hx + 5, hy - 3, 1, 2, s.dark);
    if (active) p(antX - 1, hy - 6, 4, 4, screenGlow, f % 2 === 0 ? 0.34 : 0.18);
    p(antX, hy - 5, 2, 2, active ? screenGlow : "#64748b");
    if (active) p(antX, hy - 5, 1, 1, "#ffffff", 0.9);
  } else {
    p(hx + 5, hy - 2, 1, 2, s.dark);
    p(antX, hy - 4, 2, 2, active ? screenGlow : "#64748b");
    if (active && f % 2 === 0) p(antX, hy - 4, 1, 1, "#ffffff", 0.7);
  }

  // Head shell (3-tier shading + selective outline)
  p(hx, hy, 12, 10, s.mid);
  p(hx + 1, hy - 1, 10, 1, isV2 ? s.hi : s.hi);
  p(hx + 1, hy + 10, 10, 1, s.shade);
  p(hx, hy + 1, 2, 8, s.shade);
  p(hx + 2, hy, 7, 1, s.hi);
  if (isV2) {
    p(hx + 2, hy + 1, 3, 2, s.hi);
    p(hx + 1, hy + 9, 10, 1, s.shade);
  }

  // Theme-accent ear pod
  if (!chairSpinFront) {
    p(hx - 1, hy + 3, 2, 4, isV2 ? accent : s.dark);
    p(hx - 1, hy + 3, 1, 1, "#ffffff", 0.65);
  } else {
    // Facing viewer during chair spin: symmetrical accent ears on both sides!
    p(hx - 1, hy + 3, 2, 4, accent);
    p(hx + 11, hy + 3, 2, 4, accent);
  }

  // Visor (centered when spinning toward viewer in done frames 3..4, 3/4 right-facing otherwise!)
  const vx = chairSpinFront ? hx + 2 : chairSpinSide ? hx + 2 : hx + 3;
  const vw = chairSpinFront ? 8 : 9;
  p(vx, hy + 2, vw, 6, s.visor);
  if (isV2) {
    // Diagonal visor reflection streak + dynamic monitor bounce-light on face!
    p(vx + 1, hy + 2, 2, 1, "#3b4f73");
    p(vx + 1, hy + 3, 1, 1, "#3b4f73");
    if (active && !chairSpinFront) {
      p(vx + vw - 2, hy + 2, 2, 6, screenGlow, f % 2 === 0 ? 0.24 : 0.14);
    }
  } else if (active) {
    p(hx + 10, hy + 2, 2, 6, screenGlow, 0.14);
  }

  // Eyes inside visor
  const eyeColor = mode === "error" ? "#f87171" : mode === "done" ? "#34d399" : accent;
  const eyeL = chairSpinFront ? hx + 3 : hx + 5;
  const eyeR = chairSpinFront ? hx + 7 : hx + 9;
  const eyeShiftY = mode === "thinking" ? -1 : mode === "terminal" && f % 4 >= 2 ? 1 : 0;
  const eyeShiftX = mode === "searching" ? [-1, 0, 1, 0, -1, 0, 1, 0][f % 8] : 0;

  if (mode === "done") {
    p(eyeL, hy + 4, 1, 1, eyeColor);
    p(eyeL + 1, hy + 3, 1, 1, eyeColor);
    p(eyeL + 2, hy + 4, 1, 1, eyeColor);
    p(eyeR, hy + 4, 1, 1, eyeColor);
    p(eyeR + 1, hy + 3, 1, 1, eyeColor);
    p(eyeR + 2, hy + 4, 1, 1, eyeColor);
  } else if (mode === "error") {
    p(eyeL, hy + 3, 1, 1, eyeColor);
    p(eyeL + 2, hy + 3, 1, 1, eyeColor);
    p(eyeL + 1, hy + 4, 1, 1, eyeColor);
    p(eyeL, hy + 5, 1, 1, eyeColor);
    p(eyeL + 2, hy + 5, 1, 1, eyeColor);
    p(eyeR, hy + 3, 1, 1, eyeColor);
    p(eyeR + 2, hy + 3, 1, 1, eyeColor);
    p(eyeR + 1, hy + 4, 1, 1, eyeColor);
    p(eyeR, hy + 5, 1, 1, eyeColor);
    p(eyeR + 2, hy + 5, 1, 1, eyeColor);
    p(hx + 1, hy + 2 + (f % 4), 1, 2, "#38bdf8");
  } else if (mode === "idle") {
    if (isV2 && f === 4) {
      // Gentle blink before coffee sip
      p(eyeL, hy + 5, 2, 1, accent);
      p(eyeR, hy + 5, 2, 1, accent);
    } else if (sippingCoffee) {
      // Happy contented ^ ^ eyes while sipping coffee!
      p(eyeL, hy + 5, 1, 1, accent);
      p(eyeL + 1, hy + 4, 1, 1, accent);
      p(eyeR, hy + 5, 1, 1, accent);
      p(eyeR + 1, hy + 4, 1, 1, accent);
    } else {
      p(eyeL, hy + 4, 2, 2, isV2 ? accent : "#94a3b8", isV2 ? 0.85 : 1);
      p(eyeR, hy + 4, 2, 2, isV2 ? accent : "#94a3b8", isV2 ? 0.85 : 1);
      if (f % 2 === 0) p(hx + 12, hy - 3 - (f % 3), 2, 1, "#94a3b8", 0.65);
    }
  } else {
    const blink = (mode === "thinking" && f === 6) || (mode === "typing" && f === 7);
    if (blink) {
      p(eyeL, hy + 5, 2, 1, eyeColor);
      p(eyeR, hy + 5, 2, 1, eyeColor);
    } else {
      p(eyeL + eyeShiftX, hy + 4 + eyeShiftY, 2, 2, eyeColor);
      p(eyeR + eyeShiftX, hy + 4 + eyeShiftY, 2, 2, eyeColor);
      p(eyeL + 1 + eyeShiftX, hy + 4 + eyeShiftY, 1, 1, "#ffffff", 0.82);
      p(eyeR + 1 + eyeShiftX, hy + 4 + eyeShiftY, 1, 1, "#ffffff", 0.82);
    }
  }

  // Sequential 3-dot thought bubble / celebratory sparks
  if (mode === "thinking") {
    p(hx + 12, hy - 2, 1, 1, "#c4b5fd", f >= 1 ? 0.95 : 0.3);
    p(hx + 14, hy - 4, 2, 2, "#c4b5fd", f >= 3 ? 0.95 : 0.3);
    p(hx + 17, hy - 7, 3, 3, "#c4b5fd", f >= 5 ? 0.95 : 0.25);
    if (f >= 5) p(hx + 18, hy - 6, 1, 1, "#ffffff");
  } else if (mode === "done") {
    const sp = f % 2 === 0 ? 0 : -1;
    p(hx + 1, hy - 5 + sp, 1, 3, "#fde047");
    p(hx, hy - 4 + sp, 3, 1, "#fde047");
    p(hx + 13, hy - 3 - sp, 1, 2, "#34d399");
    if (isV2) p(hx - 3, hy - 2 + (f % 3), 2, 1, "#60a5fa");
  }

  // ---- 4. Workstation Desk & Under-Desk PC Tower ----
  p(37, 30, 6, 9, furn.tower);
  p(37, 30, 1, 9, furn.towerEdge);
  p(38, 31, 4, 1, furn.towerSlot);
  p(38, 33, 4, 1, furn.towerSlot);
  p(39, 36, 1, 1, active ? "#34d399" : "#64748b");
  p(41, 36, 1, 1, active && f % 2 === 0 ? screenGlow : furn.towerSlot);

  p(19, 29, 2, 10, furn.deskLeg);
  p(44, 29, 2, 10, furn.deskLeg);
  p(18, 27, 29, 2, furn.deskTop);
  p(18, 27, 29, 1, furn.deskEdge);
  p(18, 29, 29, 2, furn.deskApron);
  if (active) p(20, 27, 20, 1, screenGlow, light ? 0.42 : 0.32);

  // ---- 5. Glowing Monitor ----
  if (isV2 && active) {
    p(22, 11, 5, 10, screenGlow, f % 2 === 0 ? 0.09 : 0.06);
  }
  p(34, 23, 4, 3, furn.monBase);
  p(31, 26, 10, 1, furn.monTop);
  p(27, 9, 17, 14, furn.monShell);
  p(28, 8, 15, 1, furn.monTop);
  p(27, 22, 17, 1, "#0f172a");
  p(44, 10, 1, 12, "#0f172a");
  p(28, 10, 15, 11, "#090e1a");
  if (active) p(28, 10, 15, 11, screenGlow, 0.09);

  if (mode === "typing") {
    const scroll = f % 2;
    p(29, 11, 5, 1, screenGlow);
    p(35, 11, 4, 1, "#64748b");
    p(30, 13 - scroll, 8, 1, "#93c5fd");
    p(30, 15 - scroll, 6, 1, "#c4b5fd");
    p(30, 17 - scroll, 9, 1, "#5eead4", 0.85);
    const lineLen = 2 + ((f * 2) % 9);
    p(29, 19, lineLen, 1, "#e2e8f0");
    p(29 + lineLen, 19, 1, 1, f % 2 === 0 ? "#ffffff" : screenGlow);
  } else if (mode === "terminal") {
    p(29, 11, 2, 1, "#4ade80");
    p(32, 11, 7, 1, "#cbd5e1");
    p(29, 13, 6 + (f % 5), 1, "#4ade80", 0.85);
    p(29, 15, 8, 1, "#94a3b8", f >= 2 ? 0.9 : 0.45);
    p(29, 17, 5 + ((f * 2) % 7), 1, "#4ade80", 0.9);
    p(29, 19, 2, 1, "#4ade80");
    if (f % 2 === 0) p(32, 19, 2, 1, "#4ade80");
  } else if (mode === "operating") {
    p(28, 10, 15, 2, "#1e293b");
    p(29, 10, 1, 1, "#f87171");
    p(31, 10, 1, 1, "#fbbf24");
    p(33, 10, 1, 1, "#34d399");
    p(29, 13, 6, 6, screenGlow, 0.45);
    p(36, 13, 6, 2, "#94a3b8", 0.7);
    p(36, 16, 5, 2, "#64748b", 0.7);
    const cx = 30 + (f % 4) * 3;
    const cy = 14 + (f % 2) * 3;
    p(cx, cy, 2, 2, "#ffffff");
  } else if (mode === "searching") {
    p(29, 11, 13, 2, "#1e293b");
    p(30, 11, 6, 1, "#38bdf8");
    const scanY = 13 + (f % 7);
    p(29, Math.min(19, scanY), 13, 1, "#38bdf8", 0.9);
    p(29, 15, 8, 1, "#475569");
    p(29, 17, 10, 1, "#475569");
  } else if (mode === "thinking") {
    p(31, 15, 2, 2, "#c4b5fd", f % 4 >= 1 ? 1 : 0.3);
    p(35, 15, 2, 2, "#c4b5fd", f % 4 >= 2 ? 1 : 0.3);
    p(39, 15, 2, 2, "#c4b5fd", f % 4 >= 3 ? 1 : 0.3);
  } else if (mode === "done") {
    p(32, 16, 2, 2, "#34d399");
    p(34, 17, 2, 2, "#34d399");
    p(36, 15, 2, 2, "#34d399");
    p(38, 13, 2, 2, "#34d399");
  } else if (mode === "error") {
    p(28, 10, 15, 11, "#f87171", f % 2 === 0 ? 0.24 : 0.1);
    p(35, 12, 2, 5, "#f87171");
    p(35, 18, 2, 2, "#f87171");
  } else {
    p(29 + ((f * 2) % 11), 15, 2, 1, "#475569", 0.75);
  }
  p(42, 21, 1, 1, active ? screenGlow : "#64748b");

  // ---- 6. Keyboard, Mouse & Foreground Arm ----
  p(19, 26, 8, 1, furn.kbBase);
  p(20, 25, 6, 1, furn.kbKeys);
  if (mode === "typing" || mode === "terminal") {
    p(20 + (f % 5), 25, 2, 1, screenGlow, 0.9);
  }
  const mouseShift = mode === "operating" || mode === "searching" ? f % 2 : 0;
  p(27 + mouseShift, 26, 2, 1, "#94a3b8");

  if (mode === "done") {
    const up = f % 2 === 0 ? -1 : 0;
    p(rx + 1, ry + 6 + up, 2, 6, s.hi);
    p(rx, ry + 4 + up, 2, 2, accent);
  } else if (mode === "error") {
    // Viewer-side arm gripping head in panic (抱头)!
    p(rx, ry + 3, 2, 9, s.hi);
    p(rx + 1, ry + 1, 2, 3, s.mid);
  } else if (mode === "thinking") {
    p(rx + 4, ry + 11, 2, 3, s.hi);
    p(rx + 6, ry + 9, 2, 3, s.hi);
  } else if (sippingCoffee) {
    // Holding steaming coffee mug right up to visor for a sip!
    p(rx + 5, ry + 10, 5, 2, s.hi);
    p(rx + 10, ry + 6, 3, 3, "#e2e8f0");
    p(rx + 13, ry + 7, 1, 1, "#cbd5e1");
    p(rx + 11, ry + 4 - (f % 2), 1, 2, "#94a3b8", 0.75);
  } else if (mode === "idle") {
    p(rx + 4, ry + 13, 3 + (f % 2), 4, s.hi);
  } else if (mode === "operating" || mode === "searching") {
    p(rx + 5, ry + 13, 6, 2, s.hi);
    p(rx + 10, ry + 14, 7 + mouseShift, 2, s.hi);
    p(rx + 16 + mouseShift, ry + 15, 2, 1, s.mid);
  } else {
    const tapR = f % 2 === 1 ? 1 : 0;
    p(rx + 5, ry + 13, 6, 2, s.hi);
    p(rx + 10, ry + 14 + tapR, 5, 2, s.hi);
    if (f % 3 === 1) p(22 + (f % 3), 23, 1, 1, "#ffffff", 0.75);
  }

  // ---- 7. Desk personality accessory (mug moves to hand when sippingCoffee!) ----
  const prop = seatIndex % 5;
  if (prop === 0) {
    if (!sippingCoffee) {
      p(42, 24, 3, 3, "#e2e8f0");
      p(45, 25, 1, 1, "#cbd5e1");
      p(43, 21 + (f % 2), 1, 2, "#94a3b8", 0.65);
    }
  } else if (prop === 1) {
    p(42, 25, 4, 2, "#c2410c");
    p(43, 23, 2, 2, "#34d399");
    p(42, 24, 1, 1, "#10b981");
    p(45, 24, 1, 1, "#10b981");
  } else if (prop === 2) {
    p(43, 26, 3, 1, "#64748b");
    p(44, 22, 1, 4, "#64748b");
    p(42, 20, 3, 2, "#fbbf24");
    if (active) p(41, 22, 3, 2, "#fbbf24", 0.14);
  } else if (prop === 3) {
    p(43, 25, 3, 2, "#fde047");
    p(42, 24, 2, 2, "#fde047");
    p(41, 25, 1, 1, "#f97316");
  } else {
    p(43, 23, 2, 4, "#38bdf8");
    p(43, 24, 2, 1, "#ffffff", 0.75);
  }

  return r;
}

/**
 * Collapse a frame's painter-ordered rect list (often 150+ <rect>s) into a handful of <path>s:
 * opaque rects are rasterised onto the 48x42 grid (last write wins, exactly like painting), then emitted as
 * one row-run path per colour; translucent glows stay as ordered overlays above the base. Every <g> toggled
 * by the frame animation inherits `visibility`, so fewer descendants means far less style recalculation.
 */
export function rasterizeSeatedFrame(rects: Px[]): Array<{ c: string; o?: number; d: string }> {
  const base: Array<string | undefined> = new Array(W * H);
  type Overlay = { key: string; c: string; o: number; cells: Set<number> };
  const overlays: Overlay[] = [];
  const overlayAt = new Map<number, Overlay[]>();
  for (const px of rects) {
    const x0 = Math.max(0, Math.floor(px.x));
    const y0 = Math.max(0, Math.floor(px.y));
    const x1 = Math.min(W, Math.ceil(px.x + px.w));
    const y1 = Math.min(H, Math.ceil(px.y + px.h));
    if (px.o === undefined || px.o >= 1) {
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          base[y * W + x] = px.c;
          overlayAt.delete(y * W + x); // an opaque paint covers earlier glows
        }
    } else {
      const key = `${px.c}|${px.o}`;
      let ov = overlays[overlays.length - 1];
      if (!ov || ov.key !== key) {
        ov = { key, c: px.c, o: px.o, cells: new Set() };
        overlays.push(ov);
      }
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const k = y * W + x;
          ov.cells.add(k);
          const list = overlayAt.get(k) ?? [];
          list.push(ov);
          overlayAt.set(k, list);
        }
    }
  }
  const out: Array<{ c: string; o?: number; d: string }> = [];
  const byColor = new Map<string, string[]>();
  for (let y = 0; y < H; y++) {
    let x = 0;
    while (x < W) {
      const c = base[y * W + x];
      if (!c) {
        x++;
        continue;
      }
      let run = 1;
      while (x + run < W && base[y * W + x + run] === c) run++;
      const list = byColor.get(c) ?? [];
      list.push(`M${x} ${y}h${run}v1h-${run}z`);
      byColor.set(c, list);
      x += run;
    }
  }
  for (const [c, parts] of byColor) out.push({ c, d: parts.join("") });
  for (const ov of overlays) {
    // keep only cells where this overlay survived later opaque paints
    const alive = [...ov.cells].filter((k) => overlayAt.get(k)?.includes(ov)).sort((a, b) => a - b);
    if (!alive.length) continue;
    const parts: string[] = [];
    for (let i = 0; i < alive.length; ) {
      const k = alive[i];
      let run = 1;
      while (i + run < alive.length && alive[i + run] === k + run && (k + run) % W !== 0) run++;
      parts.push(`M${k % W} ${Math.floor(k / W)}h${run}v1h-${run}z`);
      i += run;
    }
    out.push({ c: ov.c, o: ov.o, d: parts.join("") });
  }
  return out;
}

export function SeatedDeskBot({
  activity,
  accent = "#60a5fa",
  body = "pearl",
  seatIndex = 0,
  width = 144,
  seed = "",
  variant = LIVE_BOT_VARIANT,
  light = false,
  reduced,
}: Props) {
  const isV2 = variant === "v2";
  const isReduced = reduced ?? isReducedMotionPreferred();

  const mode = mapSeatedMode(activity);
  const frameMs = frameDurationMs(mode, isV2);
  const frameCount = isReduced ? 1 : isV2 ? 8 : 4;
  const totalMs = frameMs * frameCount;

  const frames = useMemo(
    () =>
      Array.from({ length: frameCount }, (_, i) =>
        rasterizeSeatedFrame(buildSeatedFrame(mode, i, body, accent, seatIndex, variant, light)),
      ),
    [mode, frameCount, body, accent, seatIndex, variant, light],
  );

  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  const delayMs = Math.abs(hash % Math.max(1, totalMs));
  const height = Math.round((width * H) / W);
  if (frameCount > 1) ensureStripKeyframes(frameCount, W);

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
      <svg x="0" y="0" width={W} height={H} viewBox={`0 0 ${W} ${H}`} overflow="hidden">
        <g
          className="pxstrip"
          style={
            frameCount > 1
              ? { animation: `pxs${frameCount}x${W} ${totalMs}ms steps(${frameCount}) infinite`, animationDelay: `-${delayMs}ms` }
              : undefined
          }
        >
          {frames.map((rects, i) => (
            <g key={i} className="pxf" transform={i ? `translate(${i * W} 0)` : undefined}>
              {rects.map((part, j) => (
                <path key={j} d={part.d} fill={part.c} fillOpacity={part.o} />
              ))}
            </g>
          ))}
        </g>
      </svg>
    </svg>
  );
}
