/**
 * Kivo unified pixel robot sprite engine.
 * All Agents share one sleek, recognizable studio character differentiated by their theme accent
 * (ears, eyes, chest indicator, and screen glow) — zero per-agent maintenance burden when adding new Agents.
 *
 * v1: Legacy flat 2-shade template (retained internally for #/sprites before/after review until user flips default).
 * v2: Sleek 1.4:1 proportion, 3-tier shading + selective lit/shadow outline, diagonal visor reflection & eye glow,
 *     ringed antenna halo, dedicated 16/24px simplified micro frames, >=6-12 distinct frames per state,
 *     and 3-frame state-to-state transition sequences.
 */

export type PixelActivity =
  | "idle"
  | "sleeping"
  | "thinking"
  | "typing"
  | "terminal"
  | "searching"
  | "reading"
  | "operating"
  | "chatting"
  | "waiting"
  | "error"
  | "done"
  | "talking"
  | "listening"
  | "paused"
  | "offline";

export type PixelBody = "pearl" | "obsidian" | "mint" | "sakura";

export interface PixelFrameSet {
  fps: number;
  frames: Array<Array<{ c: string; d: string }>>;
}

interface Palette {
  O: string; // deep shadow outline
  OL: string; // selective lit-side outline
  B: string; // mid body shell
  S: string; // lower/side shade
  D: string; // deep panel / waist crease
  H: string; // top-left specular highlight
  V: string; // visor glass
  V2: string; // visor reflection streak
  VG: string; // subtle eye ambient glow inside visor
  M: string; // antenna metal collar
  E: string; // eyes
  A: string; // theme accent (ears, chest lamp, eyes)
  L: string; // antenna beacon core
  LH: string; // antenna 1px outer halo
  SH: string; // ground shadow
}

const BODIES: Record<PixelBody, Pick<Palette, "O" | "OL" | "B" | "S" | "D" | "H" | "M">> = {
  pearl: { O: "#182032", OL: "#3b4a68", B: "#e8eef7", S: "#c3cfe2", D: "#97a8c2", H: "#ffffff", M: "#7c8ba3" },
  obsidian: { O: "#060911", OL: "#242e45", B: "#46526e", S: "#2e374d", D: "#1d2333", H: "#7585ab", M: "#596685" },
  mint: { O: "#0e2b24", OL: "#28594d", B: "#dff7ef", S: "#a9dece", D: "#77bba8", H: "#ffffff", M: "#6ca999" },
  sakura: { O: "#2c151f", OL: "#5c3244", B: "#fce7ee", S: "#eab6c6", D: "#c98b9f", H: "#ffffff", M: "#c58c9e" },
};

const C = {
  amber: "#fbbf24",
  red: "#f87171",
  green: "#4ade80",
  blue: "#60a5fa",
  violet: "#b39dff",
  teal: "#2dd4bf",
  white: "#f8fafc",
  paper: "#f1f5f9",
  ink: "#94a3b8",
  gray: "#64748b",
  smoke: "#9aa5b8",
  termBg: "#0b1220",
  termBar: "#334155",
  screen: "#dbeafe",
  laptop: "#7c8799",
  laptopDark: "#4b5563",
};

class Canvas {
  readonly px = new Map<number, string>();
  dx = 0;
  dy = 0;
  set(x: number, y: number, c: string) {
    const X = x + this.dx;
    const Y = y + this.dy;
    if (X < 0 || Y < 0 || X > 31 || Y > 31) return;
    this.px.set(Y * 32 + X, c);
  }
  rect(x: number, y: number, w: number, h: number, c: string) {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c);
  }
  round(x: number, y: number, w: number, h: number, r: 0 | 1 | 2, c: string) {
    for (let j = 0; j < h; j++) {
      let inset = 0;
      if (r === 2) inset = j === 0 || j === h - 1 ? 2 : j === 1 || j === h - 2 ? 1 : 0;
      else if (r === 1) inset = j === 0 || j === h - 1 ? 1 : 0;
      for (let i = inset; i < w - inset; i++) this.set(x + i, y + j, c);
    }
  }
  pts(points: Array<[number, number]>, c: string) {
    for (const [x, y] of points) this.set(x, y, c);
  }
  paths(): Array<{ c: string; d: string }> {
    const byColor = new Map<string, string[]>();
    for (let y = 0; y < 32; y++) {
      let x = 0;
      while (x < 32) {
        const c = this.px.get(y * 32 + x);
        if (!c) {
          x++;
          continue;
        }
        let w = 1;
        while (x + w < 32 && this.px.get(y * 32 + x + w) === c) w++;
        const list = byColor.get(c) ?? [];
        list.push(`M${x} ${y}h${w}v1h-${w}z`);
        byColor.set(c, list);
        x += w;
      }
    }
    return [...byColor.entries()].map(([c, parts]) => ({ c, d: parts.join("") }));
  }
}

type Eyes = "open" | "blink" | "happy" | "x" | "wide" | "closed" | "down" | "up" | "flat";
type Arms = "down" | "typeA" | "typeB" | "hold" | "point" | "chin" | "waveA" | "waveB" | "cheer" | "ears" | "stretch" | "ready";
type Legs = "stand" | "stepA" | "stepB" | "crouch";

interface BotPose {
  dx?: number;
  dy?: number;
  headDx?: number;
  headDy?: number;
  squash?: boolean;
  eyes?: Eyes;
  look?: [number, number];
  arms?: Arms;
  legs?: Legs;
  lampOn?: boolean;
  lampPulse?: boolean;
  faceGlow?: number; // 0: off, 1: soft, 2: bright screen bounce
  shadowW?: number;
  eyeColor?: string;
  earGlow?: boolean;
}

/** Legacy v1 renderer retained strictly for side-by-side #/sprites review until default flips. */
function drawLegacyBotV1(cv: Canvas, p: Palette, pose: BotPose, drawShadow = true) {
  const { dx = 0, dy = 0, eyes = "open", look = [0, 0], arms = "down", legs = "stand", lampOn = true, shadowW = 12 } = pose;
  const E = pose.eyeColor ?? p.E;

  if (drawShadow) {
    cv.dx = dx;
    cv.dy = 0;
    cv.rect(16 - shadowW / 2, 30, shadowW, 1, p.SH);
    cv.rect(16 - shadowW / 2 + 2, 31, Math.max(0, shadowW - 4), 1, "rgba(0,0,0,0.12)");
  }

  cv.dx = dx;
  cv.dy = dy;

  const lUp = legs === "stepA" ? 1 : 0;
  const rUp = legs === "stepB" ? 1 : 0;
  cv.rect(12, 25 - lUp, 3, 3, p.O);
  cv.rect(13, 25 - lUp, 1, 2, p.S);
  cv.rect(11, 27 - lUp, 4, 1, p.O);
  cv.rect(17, 25 - rUp, 3, 3, p.O);
  cv.rect(18, 25 - rUp, 1, 2, p.S);
  cv.rect(17, 27 - rUp, 4, 1, p.O);

  cv.round(11, 19, 10, 7, 1, p.O);
  cv.rect(12, 20, 8, 5, p.B);
  cv.rect(12, 24, 8, 1, p.S);
  cv.set(14, 21, p.A);
  cv.set(17, 21, pose.lampOn === false ? p.S : p.L);
  cv.rect(14, 22, 4, 1, p.S);

  const armL = () => {
    cv.rect(9, 20, 2, 4, p.O);
    cv.rect(10, 21, 1, 2, p.B);
  };
  const armR = () => {
    cv.rect(21, 20, 2, 4, p.O);
    cv.rect(21, 21, 1, 2, p.B);
  };
  switch (arms) {
    case "down":
    case "ready":
      armL();
      armR();
      break;
    case "typeA":
      cv.rect(9, 20, 2, 2, p.O);
      cv.rect(10, 21, 3, 2, p.O);
      cv.set(11, 21, p.B);
      cv.rect(21, 20, 2, 3, p.O);
      cv.rect(19, 22, 3, 2, p.O);
      cv.set(20, 22, p.B);
      break;
    case "typeB":
      cv.rect(9, 20, 2, 3, p.O);
      cv.rect(10, 22, 3, 2, p.O);
      cv.set(11, 22, p.B);
      cv.rect(21, 20, 2, 2, p.O);
      cv.rect(19, 21, 3, 2, p.O);
      cv.set(20, 21, p.B);
      break;
    case "hold":
      cv.rect(9, 20, 2, 3, p.O);
      cv.rect(10, 22, 3, 2, p.O);
      cv.rect(21, 20, 2, 3, p.O);
      cv.rect(19, 22, 3, 2, p.O);
      cv.set(10, 21, p.B);
      cv.set(21, 21, p.B);
      break;
    case "point":
      armL();
      cv.rect(21, 20, 5, 2, p.O);
      cv.rect(22, 20, 3, 1, p.B);
      cv.rect(26, 19, 2, 3, p.O);
      cv.set(26, 20, p.B);
      break;
    case "chin":
    case "waveA":
    case "waveB":
      armL();
      break;
  }

  cv.rect(15, 3, 2, 2, p.M);
  cv.round(14, 0, 4, 4, 1, p.O);
  cv.rect(15, 1, 2, 2, lampOn ? p.L : p.S);
  if (lampOn) cv.set(15, 1, "#ffffff");

  const earC = pose.earGlow ? "#ffffff" : p.A;
  cv.rect(6, 10, 1, 4, p.O);
  cv.rect(7, 10, 1, 4, earC);
  cv.rect(25, 10, 1, 4, p.O);
  cv.rect(24, 10, 1, 4, earC);

  cv.round(8, 5, 16, 14, 2, p.O);
  cv.round(9, 6, 14, 12, 1, p.B);
  cv.rect(9, 16, 14, 1, p.S);
  cv.rect(10, 17, 12, 1, p.S);
  cv.pts([[10, 7], [11, 7], [10, 8]], p.H);

  cv.round(10, 8, 12, 7, 1, p.V);
  cv.pts([[11, 9], [12, 9]], p.V2);

  const [lx, ly] = look;
  const L = 12 + lx;
  const R = 18 + lx;
  const T = 10 + ly;
  switch (eyes) {
    case "open":
      cv.rect(L, T, 2, 3, E);
      cv.rect(R, T, 2, 3, E);
      cv.set(L, T, "#ffffff");
      cv.set(R, T, "#ffffff");
      break;
    case "blink":
    case "flat":
      cv.rect(L, 12, 2, 1, E);
      cv.rect(R, 12, 2, 1, E);
      break;
    case "closed":
      cv.pts([[11, 11], [12, 12], [13, 12], [14, 11], [17, 11], [18, 12], [19, 12], [20, 11]], E);
      break;
    case "happy":
      cv.pts([[11, 12], [12, 11], [13, 11], [14, 12], [17, 12], [18, 11], [19, 11], [20, 12]], E);
      break;
    case "x":
      cv.pts([[11, 10], [13, 10], [12, 11], [11, 12], [13, 12], [18, 10], [20, 10], [19, 11], [18, 12], [20, 12]], E);
      break;
    case "wide":
      cv.rect(11, 10, 3, 3, E);
      cv.rect(18, 10, 3, 3, E);
      cv.set(11, 10, "#ffffff");
      cv.set(18, 10, "#ffffff");
      break;
    case "down":
      cv.rect(L, 12, 2, 2, E);
      cv.rect(R, 12, 2, 2, E);
      break;
    case "up":
      cv.rect(L + 1, 9, 2, 2, E);
      cv.rect(R + 1, 9, 2, 2, E);
      break;
  }

  const raisedR = (outward: boolean) => {
    const x = outward ? 26 : 25;
    cv.rect(21, 19, x - 19, 2, p.O);
    cv.rect(22, 19, x - 21, 1, p.B);
    cv.rect(x, 10, 2, 10, p.O);
    cv.rect(x, 11, 1, 8, p.B);
    cv.round(x - 1, 7, 4, 4, 1, p.O);
    cv.rect(x, 8, 2, 2, p.B);
  };
  const raisedL = () => {
    cv.rect(5, 19, 6, 2, p.O);
    cv.rect(6, 19, 4, 1, p.B);
    cv.rect(5, 10, 2, 10, p.O);
    cv.rect(6, 11, 1, 8, p.B);
    cv.round(4, 7, 4, 4, 1, p.O);
    cv.rect(5, 8, 2, 2, p.B);
  };
  switch (arms) {
    case "waveA":
      raisedR(false);
      break;
    case "waveB":
      raisedR(true);
      break;
    case "cheer":
    case "stretch":
      raisedL();
      raisedR(false);
      break;
    case "chin":
      cv.rect(21, 19, 2, 2, p.O);
      cv.rect(19, 16, 4, 3, p.O);
      cv.rect(20, 17, 2, 1, p.B);
      break;
    case "ears":
      cv.rect(5, 15, 2, 6, p.O);
      cv.rect(4, 10, 3, 5, p.O);
      cv.rect(5, 11, 1, 3, p.B);
      cv.rect(25, 15, 2, 6, p.O);
      cv.rect(25, 10, 3, 5, p.O);
      cv.rect(26, 11, 1, 3, p.B);
      break;
  }

  cv.dx = 0;
  cv.dy = 0;
}

/**
 * Dedicated 16/24px simplified micro renderer (S2.1):
 * Strips noisy torso panel seams & 1px speckles, preserving bold head contour, dark visor,
 * bright high-contrast 2px eyes, ear accent, and glowing antenna beacon so small sidebar bots never blur.
 */
function drawRefinedMicroBotV2(cv: Canvas, p: Palette, pose: BotPose, drawShadow = true) {
  const { dx = 0, dy = 0, eyes = "open", look = [0, 0], lampOn = true } = pose;
  const E = pose.eyeColor ?? p.E;
  if (drawShadow) {
    cv.dx = dx;
    cv.dy = 0;
    cv.rect(11, 30, 10, 1, p.SH);
  }
  cv.dx = dx;
  cv.dy = dy;

  // Clean simplified silhouette: bold antenna beacon + crisp head/visor + compact body
  if (lampOn) {
    cv.rect(13, 0, 6, 5, p.LH);
  }
  cv.rect(14, 1, 4, 4, p.OL);
  cv.rect(15, 2, 2, 2, lampOn ? p.L : p.S);

  // Bold 2px accent ears
  cv.rect(6, 10, 2, 5, p.A);
  cv.rect(24, 10, 2, 5, p.A);

  // Crisp 16x13 head + high-contrast visor
  cv.round(8, 5, 16, 14, 2, p.O);
  cv.round(9, 6, 14, 12, 1, p.B);
  cv.rect(10, 6, 10, 1, p.H);
  cv.round(10, 8, 12, 8, 1, p.V);

  // Simplified compact body + feet (no panel clutter!)
  cv.round(11, 19, 10, 8, 1, p.O);
  cv.rect(12, 20, 8, 6, p.B);
  cv.rect(15, 21, 2, 2, lampOn ? p.A : p.S);
  cv.rect(12, 27, 3, 2, p.O);
  cv.rect(17, 27, 3, 2, p.O);

  const [lx, ly] = look;
  const L = 12 + lx;
  const R = 18 + lx;
  const T = 10 + ly;
  if (eyes === "blink" || eyes === "flat" || eyes === "closed") {
    cv.rect(12, 12, 2, 2, E);
    cv.rect(18, 12, 2, 2, E);
  } else if (eyes === "x") {
    cv.rect(12, 10, 2, 4, C.red);
    cv.rect(18, 10, 2, 4, C.red);
  } else {
    cv.rect(L, T, 2, 4, E);
    cv.rect(R, T, 2, 4, E);
    cv.set(L, T, "#ffffff");
    cv.set(R, T, "#ffffff");
  }

  cv.dx = 0;
  cv.dy = 0;
}

/**
 * Unified Sleek Studio Robot v2 (S2.1):
 * - Sleek 1.4:1 head-to-body ratio (head 14x11 inner / 16x12 outer; agile 10x8 torso with waist seam & chest panel)
 * - 3-tier shading (H top-left key light -> B mid shell -> S right/bottom shade + D waist/panel crease)
 * - Selective outline (OL on top-left lit rim, O on lower-right shadow rim)
 * - Visor upper rim shine + diagonal glass reflection + soft inner eye glow
 * - Ringed antenna collar + 1px outer beacon halo pulsing by state
 */
function drawRefinedBotV2(cv: Canvas, p: Palette, pose: BotPose, drawShadow = true) {
  const {
    dx = 0,
    dy = 0,
    headDx = 0,
    headDy = 0,
    squash = false,
    eyes = "open",
    look = [0, 0],
    arms = "down",
    legs = "stand",
    lampOn = true,
    lampPulse = false,
    faceGlow = 0,
    shadowW = 12,
  } = pose;
  const E = pose.eyeColor ?? p.E;

  if (drawShadow) {
    cv.dx = dx;
    cv.dy = 0;
    const sw = squash ? shadowW + 2 : shadowW;
    cv.rect(16 - Math.floor(sw / 2), 30, sw, 1, p.SH);
    cv.rect(16 - Math.floor(sw / 2) + 2, 31, Math.max(0, sw - 4), 1, "rgba(0,0,0,0.12)");
  }

  const sqY = squash || legs === "crouch" ? 1 : 0;
  cv.dx = dx;
  cv.dy = dy;

  // 1. Sleek articulated legs with rounded foot tips (y=25..29)
  const lUp = legs === "stepA" ? 1 : 0;
  const rUp = legs === "stepB" ? 1 : 0;
  const legTop = 25 + sqY;
  const legH = legs === "crouch" ? 2 : 3;
  // Left leg (selective outline OL on outer-left top, O on bottom/inner)
  cv.rect(12, legTop - lUp, 3, legH, p.O);
  cv.set(12, legTop - lUp, p.OL);
  cv.rect(13, legTop - lUp, 1, Math.max(1, legH - 1), p.H);
  cv.set(14, legTop - lUp + Math.max(0, legH - 1), p.S);
  cv.pts([[11, legTop + legH - lUp], [12, legTop + legH - lUp], [13, legTop + legH - lUp], [14, legTop + legH - lUp]], p.O);
  cv.set(12, legTop + legH - lUp, p.S); // rounded boot highlight

  // Right leg
  cv.rect(17, legTop - rUp, 3, legH, p.O);
  cv.rect(18, legTop - rUp, 1, Math.max(1, legH - 1), p.B);
  cv.set(19, legTop - rUp + Math.max(0, legH - 1), p.S);
  cv.pts([[17, legTop + legH - rUp], [18, legTop + legH - rUp], [19, legTop + legH - rUp], [20, legTop + legH - rUp]], p.O);
  cv.set(18, legTop + legH - rUp, p.S);

  // 2. Sleek 10x8 torso (x=11..20, y=17..24 => 1.4:1 head-to-body ratio, chest panel + waist seam!)
  const ty = 17 + sqY;
  const th = squash ? 7 : 8;
  cv.round(10, ty, 12, th + 1, 1, p.O);
  // Selective lit-side outline on upper-left shoulder
  cv.rect(11, ty, 5, 1, p.OL);
  cv.rect(10, ty + 1, 1, 3, p.OL);
  // 3-tier torso shading: H top-left -> B mid -> S right/lower flank
  cv.rect(11, ty + 1, 10, th - 1, p.B);
  cv.rect(11, ty + 1, 4, 1, p.H);
  cv.rect(11, ty + 2, 1, 3, p.H);
  cv.rect(19, ty + 2, 2, th - 2, p.S);
  cv.rect(11, ty + th - 1, 10, 1, p.S);
  // Waist segmentation seam
  cv.rect(12, ty + th - 2, 8, 1, p.D);
  // Chest control panel & glowing theme-accent core LED
  cv.rect(13, ty + 2, 6, 3, p.D);
  cv.rect(14, ty + 3, 2, 1, lampOn ? p.A : p.S); // accent chest lamp!
  cv.set(17, ty + 3, lampOn ? p.L : p.S);

  // 3. Rounded arms
  const armL = (ay = ty + 1) => {
    cv.rect(8, ay, 2, 5, p.OL);
    cv.rect(8, ay + 3, 2, 2, p.O);
    cv.set(9, ay + 1, p.H);
    cv.rect(9, ay + 2, 1, 2, p.B);
  };
  const armR = (ay = ty + 1) => {
    cv.rect(22, ay, 2, 5, p.O);
    cv.rect(22, ay + 1, 1, 3, p.S);
  };
  switch (arms) {
    case "down":
      armL();
      armR();
      break;
    case "ready":
      cv.rect(8, ty + 1, 2, 3, p.OL);
      cv.rect(9, ty + 3, 3, 2, p.O);
      cv.set(10, ty + 3, p.H);
      cv.rect(22, ty + 1, 2, 3, p.O);
      cv.rect(20, ty + 3, 3, 2, p.O);
      cv.set(21, ty + 3, p.B);
      break;
    case "typeA":
      cv.rect(8, ty + 1, 2, 2, p.OL);
      cv.rect(9, ty + 2, 4, 2, p.O);
      cv.rect(10, ty + 2, 2, 1, p.H);
      cv.rect(22, ty + 1, 2, 3, p.O);
      cv.rect(19, ty + 3, 4, 2, p.O);
      cv.rect(20, ty + 3, 2, 1, p.B);
      break;
    case "typeB":
      cv.rect(8, ty + 1, 2, 3, p.OL);
      cv.rect(9, ty + 3, 4, 2, p.O);
      cv.rect(10, ty + 3, 2, 1, p.H);
      cv.rect(22, ty + 1, 2, 2, p.O);
      cv.rect(19, ty + 2, 4, 2, p.O);
      cv.rect(20, ty + 2, 2, 1, p.B);
      break;
    case "hold":
      cv.rect(8, ty + 1, 2, 3, p.OL);
      cv.rect(9, ty + 3, 4, 2, p.O);
      cv.set(10, ty + 3, p.H);
      cv.rect(22, ty + 1, 2, 3, p.O);
      cv.rect(19, ty + 3, 4, 2, p.O);
      cv.set(21, ty + 3, p.B);
      break;
    case "point":
      armL();
      cv.rect(22, ty + 1, 5, 2, p.O);
      cv.rect(22, ty + 1, 4, 1, p.B);
      cv.rect(26, ty, 2, 3, p.O);
      cv.set(26, ty + 1, p.H);
      break;
    case "chin":
    case "waveA":
    case "waveB":
      armL();
      break;
    case "cheer":
    case "ears":
    case "stretch":
      break;
  }

  // 4. Head + Ringed Antenna + Selective Outline + 3-Tier Shading (follows headDx/headDy for head-tilt & nods!)
  cv.dx = dx + headDx;
  cv.dy = dy + headDy + sqY;

  // Antenna base ring collar + mast + 1px outer beacon halo
  cv.rect(14, 5, 4, 1, p.M);
  cv.set(14, 5, p.H);
  cv.rect(15, 3, 2, 2, p.M);
  if (lampOn) {
    const haloR = lampPulse ? 1 : 0;
    cv.round(13 - haloR, 0, 6 + haloR * 2, 4 + haloR, 1, p.LH);
  }
  cv.round(14, 0, 4, 4, 1, p.OL);
  cv.rect(15, 1, 2, 2, lampOn ? p.L : p.S);
  if (lampOn) cv.set(15, 1, "#ffffff");

  // Sleek contoured ears with theme accent (outside head x=8..23)
  const earC = pose.earGlow ? "#ffffff" : p.A;
  cv.rect(6, 9, 1, 5, p.OL);
  cv.rect(7, 9, 1, 5, earC);
  cv.set(7, 9, "#ffffff");
  cv.rect(25, 9, 1, 5, p.O);
  cv.rect(24, 9, 1, 5, earC);

  // Head shell (14x12 outer: x=9..22, y=5..16 => sleek 1.4:1 head-to-body ratio!)
  cv.round(8, 5, 16, 12, 2, p.O);
  // Selective outline on top & left lit rim
  cv.rect(10, 5, 10, 1, p.OL);
  cv.pts([[9, 6], [8, 7], [8, 8], [8, 9], [8, 10], [8, 11]], p.OL);
  // 3-tier head shading
  cv.round(9, 6, 14, 10, 1, p.B);
  // Top-left key light
  cv.rect(10, 6, 8, 1, p.H);
  cv.pts([[9, 7], [10, 7], [11, 7], [9, 8], [9, 9]], p.H);
  // Right flank & lower jaw 3rd-tier shade
  cv.rect(21, 8, 2, 7, p.S);
  cv.rect(9, 15, 14, 1, p.S);
  cv.rect(11, 16, 10, 1, p.D);
  // Screen bounce-light reflecting onto lower chin during active typing/terminal!
  if (faceGlow > 0) {
    cv.rect(12, 15, 8, 1, faceGlow > 1 ? p.A : p.LH);
  }

  // Visor glass (x=10..21, y=8..14) with upper rim shine, diagonal reflection streak & soft eye halo
  cv.round(10, 8, 12, 7, 1, p.V);
  cv.rect(11, 8, 10, 1, "#1f2b42"); // upper visor glass bevel
  cv.pts([[11, 9], [12, 9], [11, 10], [13, 8]], p.V2); // diagonal specular reflection!

  const [lx, ly] = look;
  const L = 12 + lx;
  const R = 18 + lx;
  const T = 10 + ly;
  // Subtle ambient eye glow inside visor
  if (lampOn && eyes !== "closed") {
    cv.rect(L - 1, T, 4, 3, p.VG);
    cv.rect(R - 1, T, 4, 3, p.VG);
  }

  switch (eyes) {
    case "open":
      cv.rect(L, T, 2, 3, E);
      cv.rect(R, T, 2, 3, E);
      cv.set(L, T, "#ffffff");
      cv.set(R, T, "#ffffff");
      break;
    case "blink":
    case "flat":
      cv.rect(L, 12, 2, 1, E);
      cv.rect(R, 12, 2, 1, E);
      break;
    case "closed":
      cv.pts([[11, 11], [12, 12], [13, 12], [14, 11], [17, 11], [18, 12], [19, 12], [20, 11]], E);
      break;
    case "happy":
      cv.pts([[11, 12], [12, 11], [13, 11], [14, 12], [17, 12], [18, 11], [19, 11], [20, 12]], E);
      break;
    case "x":
      cv.pts([[11, 10], [13, 10], [12, 11], [11, 12], [13, 12], [18, 10], [20, 10], [19, 11], [18, 12], [20, 12]], E);
      break;
    case "wide":
      cv.rect(11, 10, 3, 3, E);
      cv.rect(18, 10, 3, 3, E);
      cv.set(11, 10, "#ffffff");
      cv.set(18, 10, "#ffffff");
      break;
    case "down":
      cv.rect(L, 11, 2, 3, E);
      cv.rect(R, 11, 2, 3, E);
      cv.set(L, 11, "#ffffff");
      cv.set(R, 11, "#ffffff");
      break;
    case "up":
      cv.rect(L + 1, 9, 2, 2, E);
      cv.rect(R + 1, 9, 2, 2, E);
      break;
  }

  // 5. Raised foreground arms
  cv.dx = dx;
  cv.dy = dy + sqY;
  const raisedR = (outward: boolean, high = false) => {
    const x = outward ? 26 : 25;
    const top = high ? 6 : 8;
    cv.rect(22, 18, x - 20, 2, p.O);
    cv.rect(22, 18, x - 21, 1, p.B);
    cv.rect(x, top + 2, 2, 18 - top, p.O);
    cv.rect(x, top + 3, 1, 16 - top, p.B);
    cv.round(x - 1, top, 4, 4, 1, p.O);
    cv.rect(x, top + 1, 2, 2, p.H);
  };
  const raisedL = (high = false) => {
    const top = high ? 6 : 8;
    cv.rect(5, 18, 5, 2, p.OL);
    cv.rect(6, 18, 4, 1, p.H);
    cv.rect(5, top + 2, 2, 18 - top, p.OL);
    cv.rect(6, top + 3, 1, 16 - top, p.H);
    cv.round(4, top, 4, 4, 1, p.OL);
    cv.rect(5, top + 1, 2, 2, p.H);
  };
  switch (arms) {
    case "waveA":
      raisedR(false);
      break;
    case "waveB":
      raisedR(true, true);
      break;
    case "cheer":
      raisedL(false);
      raisedR(false, false);
      break;
    case "stretch":
      raisedL(true);
      raisedR(true, true);
      break;
    case "chin":
      cv.rect(22, 17, 2, 3, p.O);
      cv.rect(19, 15, 4, 3, p.O);
      cv.rect(20, 16, 2, 1, p.H);
      break;
    case "ears":
      cv.rect(5, 14, 2, 6, p.OL);
      cv.rect(4, 9, 3, 5, p.OL);
      cv.rect(5, 10, 1, 3, p.H);
      cv.rect(25, 14, 2, 6, p.O);
      cv.rect(25, 9, 3, 5, p.O);
      cv.rect(26, 10, 1, 3, p.B);
      break;
  }

  cv.dx = 0;
  cv.dy = 0;
}

// ---------- props ----------

function laptop(cv: Canvas, p: Palette, frame: number) {
  cv.round(9, 23, 14, 5, 1, p.O);
  cv.rect(10, 24, 12, 3, C.laptop);
  cv.rect(10, 26, 12, 1, C.laptopDark);
  cv.set(15, 25, p.A);
  cv.set(16, 25, frame % 2 === 0 ? "#ffffff" : p.A);
  cv.rect(8, 28, 16, 1, p.O);
  const bits = [
    [4, 18, C.green],
    [26, 17, C.blue],
    [3, 13, C.violet],
    [27, 10, C.amber],
  ] as const;
  bits.forEach(([x, y, c], i) => {
    const yy = y - ((frame + i * 2) % 8);
    cv.rect(x, yy, 2 + (i % 2), 1, c);
  });
}

function terminal(cv: Canvas, p: Palette, frame: number) {
  cv.round(20, 7, 12, 15, 1, p.O);
  cv.rect(21, 8, 10, 13, C.termBg);
  cv.rect(21, 8, 10, 2, C.termBar);
  cv.set(22, 9, C.red);
  cv.set(24, 9, C.amber);
  cv.set(26, 9, C.green);
  const lines = [6, 4, 8, 5, 7];
  const shown = (frame % 8) + 1;
  for (let i = 0; i < Math.min(shown, lines.length); i++) {
    cv.set(22, 11 + i * 2, C.green);
    cv.rect(23, 11 + i * 2, lines[i] - 1, 1, i % 2 ? C.ink : C.white);
  }
  const row = Math.min(shown - 1, lines.length - 1);
  if (frame % 2 === 0) cv.rect(22 + lines[row], 11 + row * 2, 1, 1, C.green);
}

function magnifier(cv: Canvas, frame: number) {
  const xs = [10, 12, 15, 18, 20, 18, 15, 12];
  const cx = xs[frame % xs.length];
  const cy = 11 + (frame % 2 === 0 ? 0 : -1);
  cv.pts(
    [
      [cx - 1, cy - 3], [cx, cy - 3], [cx + 1, cy - 3],
      [cx - 2, cy - 2], [cx + 2, cy - 2],
      [cx - 3, cy - 1], [cx + 3, cy - 1],
      [cx - 3, cy], [cx + 3, cy],
      [cx - 3, cy + 1], [cx + 3, cy + 1],
      [cx - 2, cy + 2], [cx + 2, cy + 2],
      [cx - 1, cy + 3], [cx, cy + 3], [cx + 1, cy + 3],
    ],
    "#334155",
  );
  cv.rect(cx - 2, cy - 1, 5, 3, "rgba(147,197,253,0.55)");
  cv.rect(cx - 1, cy - 2, 3, 1, "rgba(147,197,253,0.55)");
  cv.rect(cx - 1, cy + 2, 3, 1, "rgba(147,197,253,0.55)");
  cv.set(cx - 1, cy - 1, "#ffffff");
  cv.pts([[cx + 3, cy + 3], [cx + 4, cy + 4], [cx + 5, cy + 5], [cx + 4, cy + 5], [cx + 5, cy + 4]], "#7c5a3a");
}

function book(cv: Canvas, p: Palette, frame: number) {
  cv.rect(9, 20, 14, 7, p.O);
  cv.rect(10, 21, 5, 5, C.paper);
  cv.rect(17, 21, 5, 5, C.paper);
  cv.rect(15, 21, 2, 5, "#cbd5e1");
  const lineW = 2 + (frame % 2);
  for (let i = 0; i < 3; i++) {
    cv.rect(11, 22 + i, i === frame % 3 ? lineW : 3, 1, C.ink);
    cv.rect(18, 22 + i, i === (frame + 1) % 3 ? lineW : 3, 1, C.ink);
  }
  const f = frame % 8;
  if (f === 5) {
    cv.rect(17, 19, 4, 6, C.white);
    cv.rect(17, 19, 4, 1, p.O);
  } else if (f === 6) {
    cv.rect(15, 18, 3, 7, C.white);
  } else if (f === 7) {
    cv.rect(12, 19, 3, 6, C.white);
  }
}

function monitor(cv: Canvas, p: Palette, frame: number) {
  cv.round(19, 8, 13, 12, 1, p.O);
  cv.rect(20, 9, 11, 10, C.screen);
  cv.rect(21, 10, 9, 2, "#93c5fd");
  cv.rect(21, 13, 5, 1, C.ink);
  cv.rect(21, 15, 4, 1, C.ink);
  const clicked = frame % 8 >= 5 && frame % 8 <= 6;
  cv.rect(26, 15, 4, 3, clicked ? "#86efac" : C.green);
  cv.rect(24, 20, 3, 2, p.O);
  cv.rect(22, 21, 7, 1, p.O);
  const path: Array<[number, number]> = [[21, 11], [22, 12], [24, 13], [26, 14], [27, 15], [27, 16], [26, 16], [23, 14]];
  const [x, y] = path[frame % path.length];
  cv.pts([[x, y], [x, y + 1], [x, y + 2], [x, y + 3], [x + 1, y + 1], [x + 1, y + 2], [x + 2, y + 2]], "#0f172a");
  cv.set(x + 1, y + 2, "#ffffff");
  if (clicked) cv.pts([[x - 1, y - 1], [x + 3, y - 1], [x - 1, y + 4], [x + 3, y + 4]], C.amber);
}

/** Sequential 3-dot thought bubble (S3: bubble trail + 3 dots lighting up 1 -> 2 -> 3 -> glow). */
function thinkBubble(cv: Canvas, p: Palette, frame: number) {
  const f = frame % 8;
  cv.set(23, 7, C.violet);
  if (f >= 1) cv.rect(24, 5, 2, 2, C.violet);
  // Speech/thought cloud pill at top-right (x=23..31, y=0..4)
  cv.round(23, 0, 9, 5, 1, p.OL);
  cv.rect(24, 1, 7, 3, "#1e1b4b");
  const d1 = f >= 1 && f !== 7 ? "#e9d5ff" : "#6d28d9";
  const d2 = f >= 3 && f <= 6 ? "#e9d5ff" : "#6d28d9";
  const d3 = f >= 5 && f <= 6 ? "#ffffff" : f === 4 ? "#c4b5fd" : "#6d28d9";
  cv.set(25, 2, d1);
  cv.set(27, 2, d2);
  cv.set(29, 2, d3);
}

function chatBubble(cv: Canvas, p: Palette, frame: number) {
  const bob = frame % 2 === 0 ? 0 : 1;
  cv.round(22, 1 + bob, 10, 6, 1, p.O);
  cv.rect(23, 2 + bob, 8, 4, C.white);
  cv.set(23, 7 + bob, p.O);
  cv.set(24, 6 + bob, C.white);
  const dots = (frame % 4) + 1;
  for (let i = 0; i < 3; i++) if (dots > i) cv.set(24 + i * 2, 4 + bob, i === dots - 1 ? p.A : C.gray);
}

/** Bouncing alert exclamation badge for waiting_approval (S3). */
function bang(cv: Canvas, frame: number) {
  const ys = [0, 1, 2, 1, 0, 0, 1, 0];
  const y = ys[frame % ys.length];
  cv.round(26, y, 5, 9, 1, "#1a1203");
  cv.rect(28, y + 1, 2, 4, frame % 2 === 0 ? "#fde047" : C.amber);
  cv.rect(28, y + 6, 2, 2, frame % 2 === 0 ? "#fde047" : C.amber);
}

function smoke(cv: Canvas, frame: number) {
  const f = frame % 8;
  const rise = f % 4;
  cv.round(21 + (f % 2), 4 - rise, 3, 3, 1, C.smoke);
  if (rise > 0) cv.round(24, 3 - rise, 4, 3, 1, "#7d889b");
  if (f % 2 === 0) cv.pts([[8, 3 + (f % 3)], [6, 5]], C.amber);
  else cv.pts([[24, 6], [27, 7 - (f % 3)]], C.red);
}

function confetti(cv: Canvas, frame: number) {
  const bits: Array<[number, number, string]> = [
    [3, 1, C.amber],
    [27, 3, C.blue],
    [6, 6, C.red],
    [25, 9, C.green],
    [2, 12, C.violet],
    [29, 14, C.amber],
  ];
  for (const [x, y, c] of bits) {
    const yy = (y + frame * 2) % 22;
    cv.rect(x, yy, 1 + ((x + frame) % 2), 1, c);
  }
}

function zzz(cv: Canvas, frame: number) {
  const f = frame % 6;
  const z = (x: number, y: number, c: string) => {
    cv.rect(x, y, 3, 1, c);
    cv.set(x + 1, y + 1, c);
    cv.rect(x, y + 2, 3, 1, c);
  };
  z(23 + (f % 2), 6 - Math.floor(f / 2), "#94a3b8");
  if (f >= 2) z(27, 4 - Math.floor((f - 2) / 2), "#cbd5e1");
}

function waves(cv: Canvas, frame: number, inward: boolean, color: string) {
  const f = frame % 4;
  const arcs = [
    [[26, 10], [27, 11], [27, 12], [26, 13]],
    [[28, 8], [29, 9], [29, 10], [29, 11], [29, 12], [29, 13], [28, 14]],
    [[30, 7], [31, 8], [31, 9], [31, 10], [31, 11], [31, 12], [31, 13], [31, 14], [30, 15]],
  ] as Array<Array<[number, number]>>;
  const visible = inward ? 2 - (f % 3) : f % 3;
  for (let i = 0; i <= visible; i++) cv.pts(arcs[i], color);
  if (f === 3) cv.set(25, 11, "#ffffff");
  if (inward) {
    const mirror = arcs.map((a) => a.map(([x, y]) => [31 - x, y] as [number, number]));
    for (let i = 0; i <= visible; i++) cv.pts(mirror[i], color);
  }
}

// ---------- palette & frame sequences ----------

function hexWithAlpha(hex: string, alpha: number): string {
  const m = hex.trim().match(/^#([0-9a-f]{6})$/i);
  if (!m) return `rgba(96,165,250,${alpha})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

function palette(body: PixelBody, accent: string, lamp: string, gray: boolean, lightTheme = false): Palette {
  const base = BODIES[body];
  const pal: Palette = {
    ...base,
    O: lightTheme && body !== "obsidian" ? base.OL : base.O,
    OL: lightTheme && body !== "obsidian" ? base.D : base.OL,
    V: "#0d1422",
    V2: "#3b4f73",
    VG: hexWithAlpha(accent, 0.2),
    E: accent,
    A: accent,
    L: lamp,
    LH: hexWithAlpha(lamp, lightTheme ? 0.28 : 0.36),
    SH: lightTheme ? "rgba(15,23,42,0.18)" : "rgba(0,0,0,0.32)",
  };
  if (gray) {
    pal.E = "#64748b";
    pal.A = "#64748b";
    pal.L = "#475569";
    pal.LH = "rgba(71,85,105,0.2)";
    pal.VG = "rgba(100,116,139,0.12)";
    pal.B = body === "obsidian" ? "#3b4254" : "#b4bccb";
    pal.S = body === "obsidian" ? "#2a303e" : "#949eb2";
    pal.D = body === "obsidian" ? "#1c212c" : "#788399";
    pal.H = "#d1d7e3";
  }
  return pal;
}

const LAMP: Partial<Record<PixelActivity, string>> = {
  thinking: C.violet,
  typing: C.blue,
  terminal: C.green,
  searching: C.teal,
  reading: C.blue,
  operating: C.blue,
  chatting: C.teal,
  waiting: C.amber,
  error: C.red,
  done: C.green,
  sleeping: "#475569",
  paused: "#94a3b8",
  listening: C.teal,
};

const cache = new Map<string, PixelFrameSet>();
const transCache = new Map<string, PixelFrameSet>();

export interface PixelRenderOptions {
  variant?: "v1" | "v2";
  micro?: boolean;
  light?: boolean;
  longIdle?: boolean;
}

export function pixelFrames(
  activity: PixelActivity,
  body: PixelBody,
  accent: string,
  look: [number, number] = [0, 0],
  opts: PixelRenderOptions = {},
): PixelFrameSet {
  const variant = opts.variant ?? "v1";
  const micro = Boolean(opts.micro) && variant === "v2";
  const light = Boolean(opts.light);
  const longIdle = Boolean(opts.longIdle);
  const key = `${variant}|${micro ? 1 : 0}|${light ? 1 : 0}|${longIdle ? 1 : 0}|${activity}|${body}|${accent}|${look[0]},${look[1]}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const p = palette(body, accent, LAMP[activity] ?? accent, activity === "offline", light);
  const seq: BotPose[] = [];
  const extras: Array<(cv: Canvas, i: number) => void> = [];
  let fps = 6;

  switch (activity) {
    case "idle": {
      fps = 5;
      // 12 distinct frames: gentle breathing + 1px squash rebound, left/right curiosity glance, blink, and stretch
      const poses: BotPose[] = [
        { eyes: "open", look, dy: 0, lampPulse: false },
        { eyes: "open", look, dy: 0, lampPulse: true },
        { eyes: "open", look, dy: 1, squash: true },
        { eyes: "open", look: look[0] || look[1] ? look : [-1, 0], dy: 0, headDx: -1 },
        { eyes: "blink", look: look[0] || look[1] ? look : [-1, 0], dy: 0, headDx: -1 },
        { eyes: "open", look: look[0] || look[1] ? look : [-1, 0], dy: 0 },
        { eyes: "open", look, dy: 1, lampPulse: true },
        { eyes: "open", look: look[0] || look[1] ? look : [1, 0], dy: 0, headDx: 1 },
        { eyes: "open", look: look[0] || look[1] ? look : [1, 0], dy: 0, headDx: 1, lampPulse: true },
        { eyes: longIdle ? "happy" : "open", look, dy: longIdle ? -1 : 0, arms: longIdle ? "stretch" : "ready" },
        { eyes: longIdle ? "happy" : "blink", look, dy: 0, arms: longIdle ? "cheer" : "down" },
        { eyes: "open", look, dy: 1, arms: "down" },
      ];
      seq.push(...poses);
      break;
    }
    case "sleeping": {
      fps = 3;
      const poses: BotPose[] = [
        { eyes: "closed", dy: 0, lampOn: false },
        { eyes: "closed", dy: 1, squash: true, lampOn: false },
        { eyes: "closed", dy: 1, headDy: 1, lampOn: false },
        { eyes: "closed", dy: 1, lampOn: false },
        { eyes: "closed", dy: 0, headDy: 1, lampOn: false },
        { eyes: "closed", dy: 0, lampOn: false },
      ];
      seq.push(...poses);
      extras.push((cv, i) => zzz(cv, i));
      break;
    }
    case "offline":
      fps = 2;
      seq.push({ eyes: "closed", lampOn: false });
      break;
    case "paused": {
      fps = 3;
      const poses: BotPose[] = [
        { eyes: "flat", dy: 0, lampOn: true },
        { eyes: "flat", dy: 0, lampOn: false },
        { eyes: "flat", dy: 1, lampOn: true },
        { eyes: "blink", dy: 1, lampOn: false },
        { eyes: "flat", dy: 0, headDx: -1, lampOn: true },
        { eyes: "flat", dy: 0, headDx: 0, lampOn: true, lampPulse: true },
      ];
      seq.push(...poses);
      break;
    }
    case "thinking": {
      fps = 4;
      // 8 distinct frames: head tilt + chin rest + sequential 3-dot thought bubble
      for (let i = 0; i < 8; i++) {
        seq.push({
          eyes: i === 5 ? "blink" : "up",
          arms: "chin",
          headDx: i >= 2 && i <= 6 ? 1 : 0,
          dy: i % 4 >= 2 ? 1 : 0,
          lampPulse: i % 2 === 1,
        });
      }
      extras.push((cv, i) => thinkBubble(cv, p, i));
      break;
    }
    case "typing": {
      fps = 8;
      // 8 distinct frames: alternating dual-hand typing, subtle 1px press-down on power strokes, flickering screen bounce-light
      for (let i = 0; i < 8; i++) {
        seq.push({
          eyes: i === 6 ? "blink" : "down",
          look: [i % 4 < 2 ? -1 : 0, 0],
          arms: i % 2 === 0 ? "typeA" : "typeB",
          headDy: i === 2 || i === 5 ? 1 : 0,
          faceGlow: i % 2 === 0 ? 2 : 1,
          lampPulse: i % 3 === 0,
        });
      }
      extras.push((cv, i) => laptop(cv, p, i));
      break;
    }
    case "terminal": {
      fps = 5;
      // 8 distinct frames: watch terminal output stream -> subtle head-nod when command line finishes
      for (let i = 0; i < 8; i++) {
        const nod = i === 5 || i === 7;
        seq.push({
          dx: -5,
          eyes: i === 6 ? "blink" : "open",
          look: [1, nod ? 1 : 0],
          headDy: nod ? 1 : 0,
          arms: i === 4 ? "ready" : "point",
          faceGlow: i % 2 === 0 ? 1 : 2,
          lampPulse: nod,
        });
      }
      extras.push((cv, i) => terminal(cv, p, i));
      break;
    }
    case "searching": {
      fps = 6;
      const lxs = [-1, -1, 0, 1, 1, 1, 0, -1];
      for (let i = 0; i < 8; i++) {
        seq.push({
          eyes: "open",
          look: [lxs[i], 0],
          headDx: lxs[i],
          arms: "hold",
          legs: i % 4 === 0 ? "stepA" : i % 4 === 2 ? "stepB" : "stand",
          lampPulse: i % 2 === 0,
        });
      }
      extras.push((cv, i) => magnifier(cv, i));
      break;
    }
    case "reading": {
      fps = 4;
      const lxs = [-1, 0, 1, -1, 0, 1, 0, -1];
      for (let i = 0; i < 8; i++) {
        seq.push({
          eyes: i === 3 ? "blink" : "down",
          look: [lxs[i], 0],
          headDy: i >= 5 ? 1 : 0,
          arms: "hold",
          lampPulse: i === 6,
        });
      }
      extras.push((cv, i) => book(cv, p, i));
      break;
    }
    case "operating": {
      fps = 6;
      for (let i = 0; i < 8; i++) {
        const clickFrame = i === 5 || i === 6;
        seq.push({
          dx: -5,
          eyes: clickFrame ? "wide" : "open",
          look: [1, 0],
          headDx: clickFrame ? 1 : 0,
          arms: "point",
          faceGlow: clickFrame ? 2 : 1,
          lampPulse: clickFrame,
        });
      }
      extras.push((cv, i) => monitor(cv, p, i));
      break;
    }
    case "chatting": {
      fps = 5;
      for (let i = 0; i < 8; i++) {
        seq.push({
          eyes: i === 3 || i === 7 ? "happy" : i === 5 ? "blink" : "open",
          arms: i % 4 === 2 ? "ready" : "down",
          dy: i % 2,
          headDx: i % 4 === 1 ? 1 : 0,
          lampPulse: i % 2 === 0,
        });
      }
      extras.push((cv, i) => chatBubble(cv, p, i));
      break;
    }
    case "waiting": {
      fps = 5;
      // 8 distinct frames: bouncing alert `!`, wide energetic wave, pulsing amber beacon
      for (let i = 0; i < 8; i++) {
        seq.push({
          eyes: i === 6 ? "blink" : "wide",
          eyeColor: C.amber,
          arms: i % 2 === 0 ? "waveA" : "waveB",
          dy: i % 2 === 1 ? -1 : i === 4 ? 1 : 0,
          lampPulse: i % 2 === 0,
          shadowW: i % 2 === 1 ? 10 : 12,
        });
      }
      extras.push((cv, i) => bang(cv, i));
      break;
    }
    case "error": {
      fps = 7;
      // 8 distinct frames: initial jolt pop -> smoke rising + left/right head shake + red beacon
      const dxs = [0, 0, -2, 2, -1, 1, -1, 0];
      const dys = [-2, -1, 0, 0, 0, 0, 1, 0];
      for (let i = 0; i < 8; i++) {
        seq.push({
          eyes: i === 0 ? "wide" : "x",
          eyeColor: C.red,
          dx: dxs[i],
          dy: dys[i],
          headDx: i >= 2 ? (i % 2 === 0 ? -1 : 1) : 0,
          arms: i < 2 ? "ears" : "ready",
          lampPulse: i % 2 === 0,
        });
      }
      extras.push((cv, i) => smoke(cv, i));
      break;
    }
    case "done": {
      fps = 8;
      // 10 distinct frames: crouch anticipation -> launch -> apex cheer -> landing squash -> rebound settle!
      const dys = [0, 1, -2, -4, -5, -3, -1, 1, 0, 0];
      for (let i = 0; i < 10; i++) {
        const crouch = i <= 1;
        const airborne = dys[i] < 0;
        const landSquash = i === 1 || i === 7;
        seq.push({
          eyes: i === 0 ? "wide" : crouch ? "open" : "happy",
          eyeColor: C.green,
          arms: airborne ? (i === 4 ? "stretch" : "cheer") : crouch || landSquash || i === 8 ? "ready" : "down",
          legs: crouch ? "crouch" : "stand",
          squash: landSquash,
          dy: dys[i],
          lampPulse: airborne || i === 8,
          shadowW: dys[i] <= -4 ? 8 : airborne ? 10 : landSquash ? 14 : 12,
        });
      }
      extras.push((cv, i) => confetti(cv, i));
      break;
    }
    case "talking": {
      fps = 7;
      for (let i = 0; i < 8; i++) {
        seq.push({
          eyes: i % 3 === 1 ? "wide" : i % 3 === 2 ? "happy" : "open",
          dy: i % 2,
          headDx: i % 4 === 2 ? 1 : 0,
          arms: i % 4 === 1 ? "ready" : "down",
          lampPulse: i % 2 === 0,
        });
      }
      extras.push((cv, i) => waves(cv, i, false, p.A));
      break;
    }
    case "listening": {
      fps = 5;
      for (let i = 0; i < 8; i++) {
        seq.push({
          eyes: i === 5 ? "blink" : "open",
          arms: "ears",
          earGlow: i % 2 === 0,
          headDx: i < 4 ? -1 : 1,
          dy: i % 4 === 2 ? 1 : 0,
          lampPulse: i % 2 === 0,
        });
      }
      extras.push((cv, i) => waves(cv, i, true, C.teal));
      break;
    }
  }

  const frames = seq.map((pose, i) => {
    const cv = new Canvas();
    if (micro) {
      drawRefinedMicroBotV2(cv, p, pose, true);
      return cv.paths();
    }
    const side = activity === "terminal" || activity === "operating";
    if (side) extras.forEach((fn) => fn(cv, i));
    if (variant === "v2") drawRefinedBotV2(cv, p, pose, true);
    else drawLegacyBotV1(cv, p, pose, true);
    if (!side) extras.forEach((fn) => fn(cv, i));
    return cv.paths();
  });

  const set = { fps, frames };
  cache.set(key, set);
  return set;
}

/**
 * 3-frame smooth bridge sequence played via one-shot CSS step-end animation when transitioning
 * between two different activities (S3: no abrupt jump cuts, zero JS per-frame loops).
 */
export function pixelTransitionFrames(
  from: PixelActivity,
  to: PixelActivity,
  body: PixelBody,
  accent: string,
  opts: PixelRenderOptions = {},
): PixelFrameSet {
  const light = Boolean(opts.light);
  const key = `tr|${light ? 1 : 0}|${from}->${to}|${body}|${accent}`;
  const hit = transCache.get(key);
  if (hit) return hit;

  const p = palette(body, accent, LAMP[to] ?? accent, to === "offline", light);
  let poses: [BotPose, BotPose, BotPose];

  if (to === "typing" || to === "reading") {
    poses = [
      { eyes: "open", look: [0, 1], headDy: 0, arms: "down" },
      { eyes: "down", headDy: 1, arms: "ready", lampPulse: true },
      { eyes: "down", headDy: 1, arms: to === "typing" ? "typeA" : "hold", faceGlow: 1 },
    ];
  } else if (to === "terminal" || to === "operating") {
    poses = [
      { dx: -2, eyes: "open", look: [1, 0], arms: "ready" },
      { dx: -4, eyes: "open", look: [1, 0], headDx: 1, arms: "ready", lampPulse: true },
      { dx: -5, eyes: "open", look: [1, 0], arms: "point", faceGlow: 1 },
    ];
  } else if (to === "thinking") {
    poses = [
      { eyes: "open", look: [0, -1], arms: "ready" },
      { eyes: "up", headDx: 1, arms: "ready", lampPulse: true },
      { eyes: "up", headDx: 1, arms: "chin", lampPulse: true },
    ];
  } else if (to === "done") {
    poses = [
      { eyes: "wide", eyeColor: C.green, arms: "ready", dy: 0 },
      { eyes: "open", eyeColor: C.green, legs: "crouch", squash: true, arms: "ready", dy: 1 },
      { eyes: "happy", eyeColor: C.green, arms: "cheer", dy: -2, lampPulse: true },
    ];
  } else if (to === "error") {
    poses = [
      { eyes: "wide", eyeColor: C.red, dy: -1, lampPulse: true },
      { eyes: "wide", eyeColor: C.red, dy: -2, arms: "ears" },
      { eyes: "x", eyeColor: C.red, dx: -1, arms: "ears", lampPulse: true },
    ];
  } else if (to === "waiting") {
    poses = [
      { eyes: "wide", eyeColor: C.amber, arms: "ready", lampPulse: true },
      { eyes: "wide", eyeColor: C.amber, arms: "waveA", dy: -1 },
      { eyes: "wide", eyeColor: C.amber, arms: "waveB", dy: 0, lampPulse: true },
    ];
  } else {
    // Returning to idle / calm posture
    poses = [
      { eyes: "open", arms: "ready", dy: 0 },
      { eyes: "blink", arms: "down", dy: 1, squash: true },
      { eyes: "open", arms: "down", dy: 0, lampPulse: true },
    ];
  }

  const frames = poses.map((pose) => {
    const cv = new Canvas();
    drawRefinedBotV2(cv, p, pose, true);
    return cv.paths();
  });
  const set = { fps: 14, frames };
  transCache.set(key, set);
  return set;
}

/**
 * Samples the full 32x32 pixel color map (key = y * 32 + x, value = color string, excluding shadow rows y >= 30)
 * for automated appearance & motion quality testing (`pixel-motion.test.mjs`).
 */
export function samplePixelFrameMap(
  variant: "v1" | "v2",
  activity: PixelActivity = "idle",
  frameIndex = 0,
  opts: { micro?: boolean; body?: PixelBody; accent?: string } = {},
): Map<number, string> {
  const set = pixelFrames(activity, opts.body ?? "pearl", opts.accent ?? "#60a5fa", [0, 0], {
    variant,
    micro: opts.micro,
  });
  const f = set.frames[frameIndex % set.frames.length] ?? [];
  const map = new Map<number, string>();
  for (const part of f) {
    const re = /M(\d+)\s+(\d+)h(\d+)v1h-\d+z/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(part.d)) !== null) {
      const x0 = Number(m[1]);
      const y = Number(m[2]);
      const w = Number(m[3]);
      if (y >= 30) continue;
      for (let i = 0; i < w; i++) map.set(y * 32 + x0 + i, part.c);
    }
  }
  return map;
}

export const ACTIVITY_LABEL: Record<PixelActivity, string> = {
  idle: "待命",
  sleeping: "睡觉中",
  thinking: "思考中",
  typing: "写代码",
  terminal: "跑命令",
  searching: "搜索资料",
  reading: "阅读文件",
  operating: "操控桌面",
  chatting: "回复消息",
  waiting: "等你批准",
  error: "出错了",
  done: "完成啦",
  talking: "说话中",
  listening: "聆听中",
  paused: "已暂停",
  offline: "离线",
};
