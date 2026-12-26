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
  variant?: "v1" | "v2";
  agentType?: string;
  light?: boolean;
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

function drawSeatedEyes(
  p: (x: number, y: number, w: number, h: number, c: string, o?: number) => void,
  mode: DeskMode,
  f: number,
  rx: number,
  ry: number,
  eyeColor: string,
  leftOffset = 5,
  rightOffset = 9,
  topOffset = 4,
) {
  const eyeShiftY = mode === "thinking" ? -1 : mode === "terminal" && f >= 2 ? 1 : 0;
  const eyeShiftX = mode === "searching" && f % 2 === 1 ? -1 : 0;
  if (mode === "done") {
    p(rx + leftOffset, ry + topOffset, 1, 1, eyeColor);
    p(rx + leftOffset + 1, ry + topOffset - 1, 1, 1, eyeColor);
    p(rx + leftOffset + 2, ry + topOffset, 1, 1, eyeColor);
    p(rx + rightOffset, ry + topOffset, 1, 1, eyeColor);
    p(rx + rightOffset + 1, ry + topOffset - 1, 1, 1, eyeColor);
    p(rx + rightOffset + 2, ry + topOffset, 1, 1, eyeColor);
  } else if (mode === "error") {
    p(rx + leftOffset, ry + topOffset - 1, 1, 1, eyeColor);
    p(rx + leftOffset + 2, ry + topOffset - 1, 1, 1, eyeColor);
    p(rx + leftOffset + 1, ry + topOffset, 1, 1, eyeColor);
    p(rx + leftOffset, ry + topOffset + 1, 1, 1, eyeColor);
    p(rx + leftOffset + 2, ry + topOffset + 1, 1, 1, eyeColor);
    p(rx + rightOffset, ry + topOffset - 1, 1, 1, eyeColor);
    p(rx + rightOffset + 2, ry + topOffset - 1, 1, 1, eyeColor);
    p(rx + rightOffset + 1, ry + topOffset, 1, 1, eyeColor);
    p(rx + rightOffset, ry + topOffset + 1, 1, 1, eyeColor);
    p(rx + rightOffset + 2, ry + topOffset + 1, 1, 1, eyeColor);
    p(rx + 1, ry + 2 + (f % 3), 1, 2, "#38bdf8");
  } else if (mode === "idle") {
    p(rx + leftOffset, ry + topOffset + 1, 2, 1, "#94a3b8");
    p(rx + rightOffset, ry + topOffset + 1, 2, 1, "#94a3b8");
    if (f % 2 === 0) p(rx + 12, ry - 3, 2, 1, "#94a3b8", 0.7);
    if (f % 2 === 1) p(rx + 14, ry - 5, 2, 1, "#94a3b8", 0.5);
  } else {
    const blink = mode === "thinking" && f === 3;
    if (blink) {
      p(rx + leftOffset, ry + topOffset + 1, 2, 1, eyeColor);
      p(rx + rightOffset, ry + topOffset + 1, 2, 1, eyeColor);
    } else {
      p(rx + leftOffset + eyeShiftX, ry + topOffset + eyeShiftY, 2, 2, eyeColor);
      p(rx + rightOffset + eyeShiftX, ry + topOffset + eyeShiftY, 2, 2, eyeColor);
      p(rx + leftOffset + 1 + eyeShiftX, ry + topOffset + eyeShiftY, 1, 1, "#ffffff", 0.8);
      p(rx + rightOffset + 1 + eyeShiftX, ry + topOffset + eyeShiftY, 1, 1, "#ffffff", 0.8);
    }
  }
}

/** Build one 48x42 pixel-art frame of a subagent robot seated at its workstation. */
function buildFrame(
  mode: DeskMode,
  f: number,
  body: BotBody,
  accent: string,
  seatIndex: number,
  variant: "v1" | "v2" = "v1",
  agentType = "",
  light = false,
): Px[] {
  const s = SHELL[body];
  const r: Px[] = [];
  const p = (x: number, y: number, w: number, h: number, c: string, o?: number) => {
    r.push(o !== undefined ? { x, y, w, h, c, o } : { x, y, w, h, c });
  };

  const isV2 = variant === "v2" && ["codex", "antigravity", "claude-code", "dsh", "workbuddy"].includes(agentType);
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

  // Theme-adaptive furniture palette (crisp birch/slate studio in light mode, deep obsidian studio in dark mode)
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
  p(3, 39, 15, 2, "#000000", furn.shadowOp);
  p(19, 39, 27, 2, "#000000", furn.shadowOp);

  const leanBack = mode === "thinking" ? -1 : mode === "error" && f % 2 === 1 ? -1 : 0;
  const chairX = 5 + leanBack;
  const bob = mode === "done" && f % 2 === 1 ? -1 : mode === "typing" && f === 2 ? 1 : 0;
  const rx = 9 + leanBack;
  const ry = 10 + bob;

  // ---- 1. Seat / Hover Pad ----
  if (isV2 && agentType === "antigravity") {
    // Zero-G magnetic levitation pad instead of office chair!
    p(6, 37, 11, 2, furn.chairSeat);
    p(7, 36, 9, 1, "#38bdf8", active ? 0.9 : 0.45);
    p(8, 34 - (f % 2), 7, 1, "#7dd3fc", 0.45);
  } else {
    // High-back ergonomic studio chair
    p(chairX, isV2 ? 14 : 17, 3, isV2 ? 15 : 12, furn.chairBack);
    p(chairX + 1, isV2 ? 15 : 18, 2, isV2 ? 13 : 10, furn.chairHi);
    p(chairX + 1, 28, 11, 3, furn.chairSeat);
    p(chairX + 2, 28, 9, 1, furn.chairHi);
    p(chairX + 5, 31, 2, 6, furn.stem);
    p(chairX + 2, 37, 8, 1, furn.chairHi);
    p(chairX + 2, 38, 2, 2, furn.wheel);
    p(chairX + 8, 38, 2, 2, furn.wheel);
  }

  // ---- 2 & 3. Seated Robot (v1 Classic vs v2 Agent-Specific Silhouettes!) ----
  let armColorHi = s.hi;
  let armColorMid = s.mid;

  if (!isV2) {
    // Classic v1 seated robot
    p(rx + 3, 27, 8, 3, s.shade);
    p(rx + 8, 29, 3, 6, s.dark);
    p(rx + 8, 35, 4, 2, "#334155");

    p(rx + 1, ry + 11, 9, 7, s.mid);
    p(rx + 1, ry + 11, 2, 7, s.shade);
    p(rx + 9, ry + 11, 1, 7, s.hi);
    p(rx + 6, ry + 13, 2, 2, screenGlow, active ? 0.95 : 0.35);

    const antX = rx + 4 + (active && f % 2 === 1 ? 1 : 0);
    p(rx + 5, ry - 2, 1, 2, s.dark);
    p(antX, ry - 4, 2, 2, active ? screenGlow : "#64748b");
    if (active && f % 2 === 0) p(antX, ry - 4, 1, 1, "#ffffff", 0.7);

    p(rx, ry, 12, 10, s.mid);
    p(rx + 1, ry - 1, 10, 1, s.hi);
    p(rx + 1, ry + 10, 10, 1, s.shade);
    p(rx, ry + 1, 2, 8, s.shade);
    p(rx + 2, ry, 8, 1, s.hi);
    p(rx - 1, ry + 3, 2, 4, s.dark);
    p(rx - 1, ry + 4, 1, 2, screenGlow, active ? 0.7 : 0.25);

    p(rx + 3, ry + 2, 9, 6, s.visor);
    if (active) p(rx + 10, ry + 2, 2, 6, screenGlow, 0.14);

    const eyeColor = mode === "error" ? "#f87171" : mode === "done" ? "#34d399" : screenGlow;
    drawSeatedEyes(p, mode, f, rx, ry, eyeColor);
  } else if (agentType === "codex") {
    // Codex v2: Boxy Graphite CRT Monitor Head + Wide Studio Over-Ear Headphones + Scrolling CRT Face
    armColorHi = "#64748b";
    armColorMid = "#334155";
    p(rx + 3, 27, 8, 3, "#1f293a");
    p(rx + 8, 29, 3, 6, "#0f172a");
    p(rx + 8, 35, 5, 2, "#0f172a");

    // Workstation chassis torso + worker ID badge
    p(rx, ry + 11, 10, 7, "#323e52");
    p(rx, ry + 11, 2, 7, "#1e293b");
    p(rx + 7, ry + 12, 3, 4, "#f8fafc"); // Worker ID badge!
    p(rx + 7, ry + 12, 3, 1, "#10b981");

    // Studio headphone headband arch + massive side ear-cup facing viewer
    p(rx + 1, ry - 3, 11, 2, "#0f172a");
    p(rx + 3, ry - 3, 7, 1, "#64748b");
    // Square sharp-edged CRT monitor head (14x12)
    p(rx - 1, ry - 1, 14, 12, "#0f172a");
    p(rx, ry, 12, 10, "#334155");
    p(rx + 1, ry, 10, 1, "#64748b");
    // Viewer-side chunky 3px studio headphone cup with emerald ring
    p(rx - 3, ry + 2, 4, 7, "#0f172a");
    p(rx - 2, ry + 3, 2, 5, "#10b981");
    p(rx - 2, ry + 4, 1, 2, "#a7f3d0");

    // Full-face phosphor CRT screen
    p(rx + 3, ry + 1, 9, 8, "#04140f");
    if (active) p(rx + 10, ry + 1, 2, 8, "#10b981", 0.25); // strong monitor bounce-light!
    if (mode === "typing" || mode === "terminal") {
      p(rx + 4, ry + 2, 5, 1, "#6ee7b7");
      p(rx + 4, ry + 4, 4 + (f % 3), 1, "#10b981");
      p(rx + 4, ry + 6, 6 - (f % 2), 1, "#a7f3d0");
      if (f % 2 === 0) p(rx + 9, ry + 7, 2, 1, "#ffffff");
    } else {
      const eyeColor = mode === "error" ? "#f87171" : mode === "done" ? "#34d399" : "#6ee7b7";
      drawSeatedEyes(p, mode, f, rx, ry, eyeColor, 5, 9, 4);
    }
  } else if (agentType === "antigravity") {
    // Antigravity v2: Spherical Glass Fishbowl Space Helmet + Swept Shoulder Wing + Legless Plasma Hover!
    const floatY = ry - 2 + (f % 2 === 0 ? 0 : -1);
    armColorHi = "#f8fafc";
    armColorMid = "#bfdbfe";

    // Tapered legless hover-pod + plasma thruster jet above mag-lev pad!
    p(rx + 1, floatY + 11, 9, 5, "#f8fafc");
    p(rx + 2, floatY + 16, 7, 2, "#1e293b");
    p(rx + 4, floatY + 18, 3, 3 + (f % 2), "#38bdf8");
    p(rx + 5, floatY + 18, 1, 2, "#ffffff");
    // Swept aero wing on viewer side + chest worker ID badge
    p(rx - 3, floatY + 12, 5, 3, "#1e3a8a");
    p(rx - 2, floatY + 13, 4, 2, "#38bdf8");
    p(rx + 7, floatY + 12, 3, 3, "#eff6ff");
    p(rx + 7, floatY + 12, 3, 1, "#2563eb");

    // Spherical glass dome helmet (rounded 13x12 fishbowl + gold seal collar)
    p(rx + 2, floatY - 2, 9, 1, "#1e3a8a");
    p(rx, floatY - 1, 13, 2, "#bfdbfe");
    p(rx - 1, floatY + 1, 15, 8, "#93c5fd");
    p(rx, floatY + 9, 13, 1, "#60a5fa");
    p(rx + 1, floatY + 10, 11, 2, "#fbbf24"); // gold collar ring
    // Glass crescent highlight + inner space visor
    p(rx + 1, floatY, 4, 2, "#ffffff");
    p(rx, floatY + 2, 2, 3, "#ffffff");
    p(rx + 3, floatY + 1, 10, 7, "#071226");
    if (active) p(rx + 11, floatY + 1, 2, 7, screenGlow, 0.28);
    // Orbiting star mote
    p(rx - 2 + (f % 2), floatY - 3, 2, 2, "#fde047");

    const eyeColor = mode === "error" ? "#f87171" : mode === "done" ? "#34d399" : "#7dd3fc";
    drawSeatedEyes(p, mode, f, rx, floatY, eyeColor, 5, 9, 4);
  } else if (agentType === "claude-code") {
    // Claude Code v2: Low Wide Plump Cream Mochi Head + Swaying Terracotta Knit Scarf Tail Behind Chair!
    const mochiY = ry + 2;
    armColorHi = "#fff7ed";
    armColorMid = "#fed7aa";

    p(rx + 3, 28, 8, 3, "#fed7aa");
    p(rx + 8, 30, 3, 5, "#431407");
    p(rx + 8, 35, 4, 2, "#431407");

    // Cozy cream sweater + worker ID badge
    p(rx, mochiY + 10, 11, 6, "#fed7aa");
    p(rx + 2, mochiY + 11, 8, 4, "#fff7ed");
    p(rx + 8, mochiY + 12, 3, 3, "#ffffff");
    p(rx + 8, mochiY + 12, 3, 1, "#ea580c");

    // Flowing terracotta knit scarf tail streaming left over chair backrest!
    const wave = f % 2 === 0 ? 0 : -1;
    p(rx - 6, mochiY + 8 + wave, 6, 3, "#ea580c");
    p(rx - 7, mochiY + 9 + wave, 2, 3, "#fb923c");
    p(rx - 8, mochiY + 10 + wave, 1, 2, "#fed7aa"); // fringe

    // Thick wrap-around terracotta knit scarf collar
    p(rx - 1, mochiY + 8, 13, 3, "#9a3412");
    p(rx, mochiY + 8, 12, 2, "#ea580c");
    p(rx + 2, mochiY + 8, 1, 2, "#fed7aa");
    p(rx + 5, mochiY + 8, 1, 2, "#fed7aa");
    p(rx + 8, mochiY + 8, 1, 2, "#fed7aa");

    // Extra-wide plump soft cream mochi head (no antenna!)
    p(rx - 2, mochiY - 1, 15, 10, "#431407");
    p(rx - 3, mochiY + 2, 17, 5, "#431407");
    p(rx - 1, mochiY, 13, 8, "#fff7ed");
    p(rx - 2, mochiY + 3, 15, 3, "#fff7ed");
    p(rx + 2, mochiY, 6, 1, "#ffffff");
    p(rx + 3, mochiY + 2, 10, 5, "#23120b");
    p(rx + 1, mochiY + 5, 2, 2, "#fb923c", 0.6); // peach cheek
    if (active) p(rx + 11, mochiY + 2, 2, 5, "#fb923c", 0.25);

    const eyeColor = mode === "error" ? "#f87171" : mode === "done" ? "#34d399" : "#fb923c";
    drawSeatedEyes(p, mode, f, rx, mochiY, eyeColor, 5, 9, 3);
  } else if (agentType === "dsh") {
    // DeepSeek Harness v2: Dorsal-Finned Bathysphere Diving Helmet + Circular Brass-Riveted Porthole + Bubbles
    armColorHi = "#38bdf8";
    armColorMid = "#123b61";
    p(rx + 3, 27, 8, 3, "#0b2540");
    p(rx + 8, 29, 3, 6, "#061526");
    p(rx + 8, 35, 5, 2, "#fbbf24"); // brass diving boot toe

    p(rx, ry + 11, 10, 7, "#123b61");
    p(rx + 7, ry + 12, 3, 4, "#e0f2fe");
    p(rx + 7, ry + 12, 3, 1, "#0284c7");

    // Dorsal hydro-fin on top of helmet + side ballast tank
    p(rx + 3, ry - 4, 4, 3, "#061526");
    p(rx + 4, ry - 3, 3, 2, "#38bdf8");
    p(rx - 1, ry - 1, 13, 12, "#061526");
    p(rx, ry, 11, 10, "#123b61");
    p(rx - 3, ry + 3, 4, 6, "#061526");
    p(rx - 2, ry + 4, 2, 4, "#38bdf8");

    // Circular brass-riveted porthole facing monitor
    p(rx + 4, ry + 1, 8, 8, "#0284c7");
    p(rx + 5, ry + 2, 6, 6, "#03101f");
    p(rx + 4, ry + 1, 1, 1, "#fbbf24");
    p(rx + 11, ry + 1, 1, 1, "#fbbf24");
    p(rx + 4, ry + 8, 1, 1, "#fbbf24");
    p(rx + 11, ry + 8, 1, 1, "#fbbf24");
    if (active) p(rx + 10, ry + 2, 2, 6, "#38bdf8", 0.25);

    // Rising deep-sea bubbles
    p(rx - 2, ry - 2 - (f % 3), 1, 1, "#bae6fd");
    p(rx - 4, ry - 5 - (f % 2), 2, 2, "#38bdf8", 0.75);

    const eyeColor = mode === "error" ? "#f87171" : mode === "done" ? "#34d399" : "#7dd3fc";
    drawSeatedEyes(p, mode, f, rx, ry, eyeColor, 6, 9, 4);
  } else {
    // WorkBuddy v2: Tall Swaying Twin-Leaf Sprout Crown + Chibi Big Head on Booster Cushion!
    const chibiY = ry + 1;
    armColorHi = "#ecfdf5";
    armColorMid = "#86efac";

    // Booster cushion on chair seat + tiny dangling chibi feet!
    p(chairX + 2, 26, 8, 2, "#16a34a");
    p(rx + 5, 25, 4, 3, "#064e3b");

    // Compact chibi seed-pod torso + badge
    p(rx + 2, chibiY + 10, 7, 5, "#a7f3d0");
    p(rx + 6, chibiY + 11, 3, 3, "#ffffff");
    p(rx + 6, chibiY + 11, 3, 1, "#22c55e");

    // Tall swaying twin-leaf sprout crown above head!
    const sway = f % 2 === 0 ? 0 : 1;
    p(rx + 5, chibiY - 4, 2, 4, "#064e3b");
    p(rx - 1 + sway, chibiY - 7, 6, 3, "#22c55e");
    p(rx + sway, chibiY - 7, 3, 1, "#bbf7d0");
    p(rx + 7 + sway, chibiY - 6, 6, 3, "#16a34a");
    p(rx + 9 + sway, chibiY - 6, 3, 1, "#bbf7d0");

    // Oversized chibi mint head
    p(rx - 1, chibiY - 1, 14, 11, "#064e3b");
    p(rx, chibiY, 12, 9, "#ecfdf5");
    p(rx + 3, chibiY + 2, 9, 6, "#07261a");
    p(rx + 1, chibiY + 6, 2, 1, "#f472b6"); // rosy cheek
    if (active) p(rx + 10, chibiY + 2, 2, 6, "#4ade80", 0.25);

    const eyeColor = mode === "error" ? "#f87171" : mode === "done" ? "#34d399" : "#4ade80";
    drawSeatedEyes(p, mode, f, rx, chibiY, eyeColor, 5, 9, 4);
  }

  // Back arm
  if (mode === "done") {
    const up = f % 2 === 0 ? 0 : -1;
    p(rx + 9, ry + 7 + up, 2, 5, armColorHi);
    p(rx + 10, ry + 6 + up, 2, 2, armColorMid);
  } else if (mode === "error") {
    p(rx + 9, ry + 6, 2, 5, armColorMid);
  } else if (mode !== "thinking" && mode !== "idle") {
    const tapL = mode === "typing" && (f === 0 || f === 2) ? 1 : mode === "terminal" && f === 0 ? 1 : 0;
    p(rx + 9, ry + 12, 5, 2, armColorMid);
    p(rx + 13, ry + 13 + tapL, 4, 2, armColorHi);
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

  // ---- 4. Pixel Computer Desk ----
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
  if (active) p(20, 27, 20, 1, screenGlow, light ? 0.42 : 0.34);

  // ---- 5. Glowing Pixel Monitor + Directional Light Cone onto Robot Face ----
  if (isV2 && active) {
    // Soft ambient monitor light cone projecting toward the seated robot's face
    p(22, 11, 5, 10, screenGlow, light ? 0.1 : 0.07);
  }
  p(34, 23, 4, 3, furn.monBase);
  p(31, 26, 10, 1, furn.monTop);
  p(27, 9, 17, 14, furn.monShell);
  p(28, 8, 15, 1, furn.monTop);
  p(27, 22, 17, 1, "#0f172a");
  p(44, 10, 1, 12, "#0f172a");
  p(28, 10, 15, 11, "#090e1a");
  if (active) p(28, 10, 15, 11, screenGlow, 0.1);

  if (mode === "typing") {
    const scroll = f % 2;
    p(29, 11, 5, 1, screenGlow);
    p(35, 11, 4, 1, "#64748b");
    p(30, 13 - scroll, 8, 1, "#93c5fd");
    p(30, 15 - scroll, 6, 1, "#c4b5fd");
    p(30, 17 - scroll, 9, 1, "#5eead4", 0.85);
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
    p(32, 16, 2, 2, "#34d399");
    p(34, 17, 2, 2, "#34d399");
    p(36, 15, 2, 2, "#34d399");
    p(38, 13, 2, 2, "#34d399");
  } else if (mode === "error") {
    p(28, 10, 15, 11, "#f87171", f % 2 === 0 ? 0.22 : 0.1);
    p(35, 12, 2, 5, "#f87171");
    p(35, 18, 2, 2, "#f87171");
  } else {
    p(30 + f * 3, 15, 2, 1, "#475569", 0.7);
  }
  p(42, 21, 1, 1, active ? screenGlow : "#64748b");

  // ---- 6. Keyboard, Mouse & Foreground Arm ----
  p(19, 26, 8, 1, furn.kbBase);
  p(20, 25, 6, 1, furn.kbKeys);
  if (mode === "typing" || mode === "terminal") {
    p(20 + ((f * 2) % 5), 25, 2, 1, screenGlow, 0.9);
  }
  const mouseShift = mode === "operating" || mode === "searching" ? (f % 2 === 0 ? 0 : 1) : 0;
  p(27 + mouseShift, 26, 2, 1, "#94a3b8");

  if (mode === "done") {
    const up = f % 2 === 0 ? -1 : 0;
    p(rx + 2, ry + 7 + up, 2, 5, armColorHi);
    p(rx + 1, ry + 5 + up, 2, 2, armColorMid);
  } else if (mode === "error") {
    p(rx + 2, ry + 5, 2, 6, armColorHi);
  } else if (mode === "thinking") {
    p(rx + 4, ry + 11, 2, 3, armColorHi);
    p(rx + 6, ry + 9, 2, 3, armColorHi);
  } else if (mode === "idle") {
    p(rx + 4, ry + 13, 3, 4, armColorHi);
  } else if (mode === "operating" || mode === "searching") {
    p(rx + 5, ry + 13, 6, 2, armColorHi);
    p(rx + 10, ry + 14, 7 + mouseShift, 2, armColorHi);
    p(rx + 16 + mouseShift, ry + 15, 2, 1, armColorMid);
  } else {
    const tapR = f === 1 || f === 3 ? 1 : 0;
    p(rx + 5, ry + 13, 6, 2, armColorHi);
    p(rx + 10, ry + 14 + tapR, 5, 2, armColorHi);
    if (f === 1 || f === 2) p(22 + (f % 3), 23, 1, 1, "#ffffff", 0.7);
  }

  // ---- 7. Desk personality accessory ----
  const prop = seatIndex % 5;
  if (prop === 0) {
    p(42, 24, 3, 3, "#e2e8f0");
    p(45, 25, 1, 1, "#cbd5e1");
    if (active) p(43, 21 + (f % 2), 1, 2, "#94a3b8", 0.65);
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

/** Sample seated subagent character silhouette mask (x in [0..21], y in [0..38]) for automated distinctness tests. */
export function sampleSeatedSilhouette(variant: "v1" | "v2", agentType: string): Set<number> {
  const rects = buildFrame("typing", 0, "pearl", "#60a5fa", 0, variant, agentType, false);
  const mask = new Set<number>();
  for (const r of rects) {
    if (r.o !== undefined && r.o < 0.35) continue;
    for (let dy = 0; dy < r.h; dy++) {
      for (let dx = 0; dx < r.w; dx++) {
        const x = r.x + dx;
        const y = r.y + dy;
        if (x >= 0 && x <= 21 && y >= 0 && y < 39) mask.add(y * W + x);
      }
    }
  }
  return mask;
}

export function SeatedDeskBot({
  activity,
  accent = "#60a5fa",
  body = "pearl",
  seatIndex = 0,
  width = 144,
  seed = "",
  variant = "v1",
  agentType = "",
  light = false,
}: Props) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const mode = mapMode(activity);
  const frameMs = frameDurationMs(mode);
  const frameCount = 4;
  const totalMs = frameMs * frameCount;

  const frames = useMemo(
    () => Array.from({ length: frameCount }, (_, i) => buildFrame(mode, i, body, accent, seatIndex, variant, agentType, light)),
    [mode, body, accent, seatIndex, variant, agentType, light],
  );

  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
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
      aria-label={`Seated subagent ${agentType || mode}`}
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
          {rects.map((px, j) => (
            <rect key={j} x={px.x} y={px.y} width={px.w} height={px.h} fill={px.c} fillOpacity={px.o} />
          ))}
        </g>
      ))}
    </svg>
  );
}
