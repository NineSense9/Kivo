/**
 * Kivo pixel robot sprite engine.
 * Every frame is drawn procedurally on a 32x32 grid and converted into one SVG path per color.
 * v1: Classic rounded robot shared across agents.
 * v2: Silhouette-distinct Agent character models (Codex CRT, Antigravity Zero-G Dome,
 *     Claude Code Cream Mochi + Scarf, DeepSeek Harness Diving Porthole, WorkBuddy Chibi Sprout).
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
  O: string; // outline
  B: string; // body
  S: string; // shade
  H: string; // highlight
  V: string; // visor
  V2: string; // visor shine
  M: string; // antenna metal
  E: string; // eyes
  A: string; // accent (ears, belly)
  L: string; // lamp
  SH: string; // ground shadow
}

const BODIES: Record<PixelBody, Pick<Palette, "O" | "B" | "S" | "H" | "M">> = {
  pearl: { O: "#1a2030", B: "#eef1f7", S: "#c2cada", H: "#ffffff", M: "#8b96ab" },
  obsidian: { O: "#07090f", B: "#4d5774", S: "#333b52", H: "#6e7aa0", M: "#5d6886" },
  mint: { O: "#12302a", B: "#e2f8f1", S: "#a8dccc", H: "#ffffff", M: "#7fb9aa" },
  sakura: { O: "#2e1820", B: "#fde9ee", S: "#e9b8c5", H: "#ffffff", M: "#cf9aaa" },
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
  /** Rounded rectangle: r=1 removes corner pixels, r=2 removes a 2-step corner. */
  round(x: number, y: number, w: number, h: number, r: 0 | 1 | 2, c: string) {
    for (let j = 0; j < h; j++) {
      let inset = 0;
      if (r === 2) inset = j === 0 || j === h - 1 ? 2 : j === 1 || j === h - 2 ? 1 : 0;
      else if (r === 1) inset = j === 0 || j === h - 1 ? 1 : 0;
      for (let i = inset; i < w - inset; i++) this.set(x + i, y + j, c);
    }
  }
  /** Filled pixel disk centered at (cx, cy) with radius r. */
  disc(cx: number, cy: number, r: number, c: string) {
    const r2 = r * r;
    const minX = Math.floor(cx - r);
    const maxX = Math.ceil(cx + r);
    const minY = Math.floor(cy - r);
    const maxY = Math.ceil(cy + r);
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy <= r2) this.set(x, y, c);
      }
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
type Arms = "down" | "typeA" | "typeB" | "hold" | "point" | "chin" | "waveA" | "waveB" | "cheer" | "ears";
type Legs = "stand" | "stepA" | "stepB";

interface BotPose {
  dx?: number;
  dy?: number;
  eyes?: Eyes;
  look?: [number, number];
  arms?: Arms;
  legs?: Legs;
  lampOn?: boolean;
  shadowW?: number;
  eyeColor?: string;
  earGlow?: boolean;
}

function drawEyesOnVisor(
  cv: Canvas,
  eyes: Eyes,
  look: [number, number],
  color: string,
  leftX = 12,
  rightX = 18,
  topY = 10,
  highlight = true,
) {
  const [lx, ly] = look;
  const L = leftX + lx;
  const R = rightX + lx;
  const T = topY + ly;
  const flatY = topY + 2;
  switch (eyes) {
    case "open":
      cv.rect(L, T, 2, 3, color);
      cv.rect(R, T, 2, 3, color);
      if (highlight) {
        cv.set(L, T, "#ffffff");
        cv.set(R, T, "#ffffff");
      }
      break;
    case "blink":
    case "flat":
      cv.rect(L, flatY, 2, 1, color);
      cv.rect(R, flatY, 2, 1, color);
      break;
    case "closed":
      cv.pts(
        [
          [leftX - 1, topY + 1],
          [leftX, topY + 2],
          [leftX + 1, topY + 2],
          [leftX + 2, topY + 1],
          [rightX - 1, topY + 1],
          [rightX, topY + 2],
          [rightX + 1, topY + 2],
          [rightX + 2, topY + 1],
        ],
        color,
      );
      break;
    case "happy":
      cv.pts(
        [
          [leftX - 1, topY + 2],
          [leftX, topY + 1],
          [leftX + 1, topY + 1],
          [leftX + 2, topY + 2],
          [rightX - 1, topY + 2],
          [rightX, topY + 1],
          [rightX + 1, topY + 1],
          [rightX + 2, topY + 2],
        ],
        color,
      );
      break;
    case "x":
      cv.pts(
        [
          [leftX - 1, topY],
          [leftX + 1, topY],
          [leftX, topY + 1],
          [leftX - 1, topY + 2],
          [leftX + 1, topY + 2],
          [rightX, topY],
          [rightX + 2, topY],
          [rightX + 1, topY + 1],
          [rightX, topY + 2],
          [rightX + 2, topY + 2],
        ],
        color,
      );
      break;
    case "wide":
      cv.rect(leftX - 1, topY, 3, 3, color);
      cv.rect(rightX, topY, 3, 3, color);
      if (highlight) {
        cv.set(leftX - 1, topY, "#ffffff");
        cv.set(rightX, topY, "#ffffff");
      }
      break;
    case "down":
      cv.rect(L, topY + 2, 2, 2, color);
      cv.rect(R, topY + 2, 2, 2, color);
      break;
    case "up":
      cv.rect(L + 1, topY - 1, 2, 2, color);
      cv.rect(R + 1, topY - 1, 2, 2, color);
      break;
  }
}

function drawStandardArms(
  cv: Canvas,
  arms: Arms,
  outline: string,
  fill: string,
  leftX = 9,
  rightX = 21,
  topY = 20,
) {
  const armL = () => {
    cv.rect(leftX, topY, 2, 4, outline);
    cv.rect(leftX + 1, topY + 1, 1, 2, fill);
  };
  const armR = () => {
    cv.rect(rightX, topY, 2, 4, outline);
    cv.rect(rightX, topY + 1, 1, 2, fill);
  };
  switch (arms) {
    case "down":
      armL();
      armR();
      break;
    case "typeA":
      cv.rect(leftX, topY, 2, 2, outline);
      cv.rect(leftX + 1, topY + 1, 3, 2, outline);
      cv.set(leftX + 2, topY + 1, fill);
      cv.rect(rightX, topY, 2, 3, outline);
      cv.rect(rightX - 2, topY + 2, 3, 2, outline);
      cv.set(rightX - 1, topY + 2, fill);
      break;
    case "typeB":
      cv.rect(leftX, topY, 2, 3, outline);
      cv.rect(leftX + 1, topY + 2, 3, 2, outline);
      cv.set(leftX + 2, topY + 2, fill);
      cv.rect(rightX, topY, 2, 2, outline);
      cv.rect(rightX - 2, topY + 1, 3, 2, outline);
      cv.set(rightX - 1, topY + 1, fill);
      break;
    case "hold":
      cv.rect(leftX, topY, 2, 3, outline);
      cv.rect(leftX + 1, topY + 2, 3, 2, outline);
      cv.rect(rightX, topY, 2, 3, outline);
      cv.rect(rightX - 2, topY + 2, 3, 2, outline);
      cv.set(leftX + 1, topY + 1, fill);
      cv.set(rightX, topY + 1, fill);
      break;
    case "point":
      armL();
      cv.rect(rightX, topY, 5, 2, outline);
      cv.rect(rightX + 1, topY, 3, 1, fill);
      cv.rect(rightX + 5, topY - 1, 2, 3, outline);
      cv.set(rightX + 5, topY, fill);
      break;
    case "chin":
    case "waveA":
    case "waveB":
      armL();
      break;
    case "cheer":
    case "ears":
      break;
  }
}

function drawRaisedForegroundArms(
  cv: Canvas,
  arms: Arms,
  outline: string,
  fill: string,
  chinY = 16,
) {
  const raisedR = (outward: boolean) => {
    const x = outward ? 26 : 25;
    cv.rect(21, 19, x - 19, 2, outline);
    cv.rect(22, 19, x - 21, 1, fill);
    cv.rect(x, 10, 2, 10, outline);
    cv.rect(x, 11, 1, 8, fill);
    cv.round(x - 1, 7, 4, 4, 1, outline);
    cv.rect(x, 8, 2, 2, fill);
  };
  const raisedL = () => {
    cv.rect(5, 19, 6, 2, outline);
    cv.rect(6, 19, 4, 1, fill);
    cv.rect(5, 10, 2, 10, outline);
    cv.rect(6, 11, 1, 8, fill);
    cv.round(4, 7, 4, 4, 1, outline);
    cv.rect(5, 8, 2, 2, fill);
  };
  switch (arms) {
    case "waveA":
      raisedR(false);
      break;
    case "waveB":
      raisedR(true);
      break;
    case "cheer":
      raisedL();
      raisedR(false);
      break;
    case "chin":
      cv.rect(21, chinY + 3, 2, 2, outline);
      cv.rect(19, chinY, 4, 3, outline);
      cv.rect(20, chinY + 1, 2, 1, fill);
      break;
    case "ears":
      cv.rect(5, 15, 2, 6, outline);
      cv.rect(4, 10, 3, 5, outline);
      cv.rect(5, 11, 1, 3, fill);
      cv.rect(25, 15, 2, 6, outline);
      cv.rect(25, 10, 3, 5, outline);
      cv.rect(26, 11, 1, 3, fill);
      break;
  }
}

function drawClassicBotV1(cv: Canvas, p: Palette, pose: BotPose, drawShadow = true) {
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

  drawStandardArms(cv, arms, p.O, p.B, 9, 21, 20);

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

  drawEyesOnVisor(cv, eyes, look, E, 12, 18, 10, true);
  drawRaisedForegroundArms(cv, arms, p.O, p.B, 16);

  cv.dx = 0;
  cv.dy = 0;
}

// ============================================================================
// V2: Five Silhouette-Distinct Agent Character Archetypes
// ============================================================================

/** 1. Codex: Square CRT Terminal Monitor Head + Wide Studio Over-Ear Headphones (Graphite + Emerald) */
function drawCodexBotV2(
  cv: Canvas,
  pose: BotPose,
  activity: PixelActivity,
  frame: number,
  gray: boolean,
  drawShadow: boolean,
) {
  const { dx = 0, dy = 0, eyes = "open", look = [0, 0], arms = "down", legs = "stand", lampOn = true, shadowW = 14 } = pose;
  const O = "#0b101b";
  const B = gray ? "#4b5563" : "#323e52";
  const S = gray ? "#374151" : "#1f293a";
  const H = gray ? "#9ca3af" : "#64748b";
  const em = gray ? "#94a3b8" : "#10b981";
  const emHi = gray ? "#cbd5e1" : "#6ee7b7";
  const E = pose.eyeColor ?? emHi;

  if (drawShadow) {
    cv.dx = dx;
    cv.dy = 0;
    cv.rect(16 - shadowW / 2, 30, shadowW, 1, "rgba(0,0,0,0.34)");
  }
  cv.dx = dx;
  cv.dy = dy;

  // Wide-stance workstation boots
  const lUp = legs === "stepA" ? 1 : 0;
  const rUp = legs === "stepB" ? 1 : 0;
  cv.rect(9, 26 - lUp, 4, 3, O);
  cv.rect(10, 26 - lUp, 2, 2, B);
  cv.rect(8, 28 - lUp, 5, 1, O);
  cv.rect(19, 26 - rUp, 4, 3, O);
  cv.rect(20, 26 - rUp, 2, 2, B);
  cv.rect(19, 28 - rUp, 5, 1, O);

  // Desktop workstation chassis torso
  cv.round(10, 19, 12, 7, 1, O);
  cv.rect(11, 20, 10, 5, B);
  cv.rect(11, 24, 10, 1, S);
  cv.rect(12, 21, 5, 1, O); // disk drive slot
  cv.set(19, 21, lampOn ? em : S);
  cv.rect(12, 23, 3, 1, H);

  drawStandardArms(cv, arms, O, B, 8, 22, 20);

  // Over-ear studio headphone headband arch (y=1..3, x=5..26) with bright metallic rim for dark-theme contrast
  cv.rect(8, 1, 16, 1, "#475569");
  cv.rect(6, 2, 20, 1, "#1e293b");
  cv.rect(10, 1, 12, 1, "#94a3b8");
  cv.rect(5, 3, 2, 4, "#334155");
  cv.rect(25, 3, 2, 4, "#334155");

  // Chunky 3px-wide studio ear-cans (x=2..5 & x=26..29, y=7..15 — silhouette-defining!)
  cv.round(2, 7, 4, 9, 1, O);
  cv.rect(2, 8, 1, 7, "#334155");
  cv.rect(3, 8, 1, 7, em);
  cv.set(3, 10, emHi);
  cv.rect(4, 8, 2, 7, "#1e293b");

  cv.round(26, 7, 4, 9, 1, O);
  cv.rect(29, 8, 1, 7, "#334155");
  cv.rect(28, 8, 1, 7, em);
  cv.set(28, 10, emHi);
  cv.rect(26, 8, 2, 7, "#1e293b");

  // Square CRT Terminal Monitor Head (x=6..25, y=3..18 — sharp r=1 boxy monitor)
  cv.round(6, 3, 20, 16, 1, O);
  cv.rect(7, 4, 18, 14, B);
  cv.rect(8, 4, 16, 1, H); // top metallic chamfer
  cv.rect(7, 16, 18, 2, S); // CRT lower chin bezel
  cv.pts([[9, 17], [11, 17], [13, 17]], O); // chin vents
  cv.set(22, 17, lampOn ? em : "#475569"); // CRT power LED

  // Phosphor CRT glass screen (face IS the screen: x=8..23, y=5..15)
  cv.rect(8, 5, 16, 11, "#04140f");
  cv.rect(8, 5, 16, 1, "#0a2e22");

  if (activity === "typing" || activity === "terminal") {
    // Signature motion: scrolling code lines streaming across Codex's CRT face!
    const widths = [9, 6, 11, 7, 10];
    for (let row = 0; row < 4; row++) {
      const len = widths[(row + frame) % widths.length];
      const y = 6 + row * 2;
      cv.set(9, y, emHi);
      cv.rect(11, y, Math.min(11, len), 1, row % 2 === 0 ? em : "#a7f3d0");
    }
    if (frame % 2 === 0) cv.rect(19, 14, 3, 1, "#ffffff");
  } else {
    // Mini `>_` prompt in top-left of CRT face + expressive phosphor eyes
    cv.pts([[9, 6], [10, 7], [9, 8]], em);
    if (frame % 2 === 0) cv.rect(11, 8, 2, 1, emHi);
    drawEyesOnVisor(cv, eyes, look, E, 12, 18, 10, true);
  }

  drawRaisedForegroundArms(cv, arms, O, B, 16);
  cv.dx = 0;
  cv.dy = 0;
}

/** 2. Antigravity: Spherical Glass Dome Space Helmet + Swept Wings + Legless Plasma Thruster */
function drawAntigravityBotV2(
  cv: Canvas,
  pose: BotPose,
  activity: PixelActivity,
  frame: number,
  gray: boolean,
  drawShadow: boolean,
) {
  const { dx = 0, dy = 0, eyes = "open", look = [0, 0], arms = "down", lampOn = true } = pose;
  // Always hovering! Extra zero-G float bob
  const floatBob = activity === "offline" ? 0 : frame % 4 === 1 ? -1 : frame % 4 === 3 ? 1 : 0;
  const hoverDy = dy + floatBob;

  const O = "#162642";
  const pearl = gray ? "#cbd5e1" : "#f8fafc";
  const shade = gray ? "#94a3b8" : "#cbd5e1";
  const sky = gray ? "#64748b" : "#38bdf8";
  const royal = gray ? "#475569" : "#2563eb";
  const E = pose.eyeColor ?? (gray ? "#94a3b8" : "#7dd3fc");

  if (drawShadow) {
    cv.dx = dx;
    cv.dy = 0;
    // Glowing blue plasma ground ring instead of flat shadow
    cv.rect(12, 30, 8, 1, gray ? "rgba(0,0,0,0.22)" : "rgba(56,189,248,0.38)");
  }
  cv.dx = dx;
  cv.dy = hoverDy;

  // Swept-outward aero-thruster shoulder wings (x=3..10 & x=21..28, y=19..24)
  cv.pts(
    [
      [9, 19], [8, 19], [7, 20], [6, 20], [5, 21], [4, 21], [3, 22], [3, 23],
      [4, 23], [5, 23], [6, 22], [7, 22], [8, 21], [9, 21],
    ],
    O,
  );
  cv.pts([[8, 20], [7, 21], [6, 21], [5, 22], [4, 22]], sky);
  cv.pts(
    [
      [22, 19], [23, 19], [24, 20], [25, 20], [26, 21], [27, 21], [28, 22], [28, 23],
      [27, 23], [26, 23], [25, 22], [24, 22], [23, 21], [22, 21],
    ],
    O,
  );
  cv.pts([[23, 20], [24, 21], [25, 21], [26, 22], [27, 22]], sky);

  // Legless tapered hover-pod torso + bottom thruster nozzle (NO LEGS!)
  cv.round(10, 18, 12, 6, 1, O);
  cv.rect(11, 19, 10, 4, pearl);
  cv.rect(14, 20, 4, 2, lampOn ? sky : shade);
  cv.rect(12, 23, 8, 2, O);
  cv.rect(13, 23, 6, 1, shade);
  cv.rect(13, 25, 6, 1, O);

  // Flickering 2-4px plasma thruster flame underneath (y=26..29)
  if (lampOn && activity !== "offline") {
    cv.rect(14, 26, 4, 2, royal);
    cv.rect(15, 26, 2, 2, "#e0f2fe");
    if (frame % 2 === 0) {
      cv.rect(15, 28, 2, 2, sky);
      cv.set(15, 28, "#ffffff");
    } else {
      cv.pts([[14, 28], [17, 28], [15, 29], [16, 29]], sky);
    }
  }

  if (arms !== "down") {
    drawStandardArms(cv, arms, O, pearl, 8, 22, 19);
  }

  // True spherical glass fishbowl helmet dome (centered at 15.5, 9.5, radius 8.2 => y=1..17)
  cv.disc(15.5, 9.5, 8.3, O);
  cv.disc(15.5, 9.5, 7.3, gray ? "#94a3b8" : "#bfdbfe");
  // Inner deep-space spherical visor
  cv.disc(15.5, 10.2, 5.9, "#071226");
  // Curved glass dome specular crescent highlight
  cv.pts([[10, 4], [11, 3], [12, 3], [13, 3], [9, 5], [10, 5], [9, 6], [9, 7]], "#ffffff");
  cv.pts([[21, 13], [20, 14]], sky);

  // Gold/navy pressurized helmet seal collar
  cv.rect(9, 17, 14, 2, O);
  cv.rect(10, 17, 12, 1, "#fbbf24");

  drawEyesOnVisor(cv, eyes, look, E, 12, 18, 9, true);

  // Zero-G orbiting star particle
  if (!gray) {
    const orbit: Array<[number, number]> = [
      [4, 6], [5, 3], [26, 3], [27, 6], [27, 13], [4, 13],
    ];
    const [sx, sy] = orbit[frame % orbit.length];
    cv.set(sx, sy, "#fde047");
  }

  drawRaisedForegroundArms(cv, arms, O, pearl, 15);
  cv.dx = 0;
  cv.dy = 0;
}

/** 3. Claude Code: Low-Slung Wide Soft Cream Mochi Head + Swaying Terracotta Knit Scarf */
function drawClaudeBotV2(
  cv: Canvas,
  pose: BotPose,
  activity: PixelActivity,
  frame: number,
  gray: boolean,
  drawShadow: boolean,
) {
  const { dx = 0, dy = 0, eyes = "open", look = [0, 0], arms = "down", legs = "stand" } = pose;
  const O = "#361c10";
  const cream = gray ? "#d1d5db" : "#fff7ed";
  const biscuit = gray ? "#9ca3af" : "#fed7aa";
  const scarfDark = gray ? "#4b5563" : "#9a3412";
  const scarfMid = gray ? "#6b7280" : "#ea580c";
  const scarfHi = gray ? "#9ca3af" : "#fb923c";
  const E = pose.eyeColor ?? (gray ? "#94a3b8" : "#fb923c");

  if (drawShadow) {
    cv.dx = dx;
    cv.dy = 0;
    cv.rect(7, 30, 18, 1, "rgba(0,0,0,0.30)");
  }
  cv.dx = dx;
  cv.dy = dy;

  // Stubby wide tucked feet (y=28..29)
  const lUp = legs === "stepA" ? 1 : 0;
  const rUp = legs === "stepB" ? 1 : 0;
  cv.rect(8, 28 - lUp, 5, 2, O);
  cv.rect(9, 28 - lUp, 3, 1, biscuit);
  cv.rect(19, 28 - rUp, 5, 2, O);
  cv.rect(20, 28 - rUp, 3, 1, biscuit);

  // Cozy wide sweater torso (x=7..24, y=22..28)
  cv.round(7, 22, 18, 6, 1, O);
  cv.rect(8, 23, 16, 4, biscuit);
  cv.rect(9, 23, 14, 2, cream);

  // Signature flowing terracotta scarf tail extending right (x=24..31, y=20..26, swaying!)
  const wave = frame % 2 === 0 ? 0 : -1;
  cv.round(24, 20 + wave, 6, 4, 1, O);
  cv.rect(25, 21 + wave, 4, 2, scarfMid);
  cv.pts([[29, 20 + wave], [30, 21 + wave], [30, 23 + wave], [28, 24 + wave]], scarfHi);
  cv.pts([[31, 21 + wave], [31, 23 + wave]], biscuit); // fringe tassels

  // Thick wrap-around terracotta knit scarf collar (x=5..26, y=19..22)
  cv.round(5, 19, 22, 4, 1, O);
  cv.rect(6, 20, 20, 2, scarfMid);
  cv.rect(6, 21, 20, 1, scarfDark);
  cv.pts([[8, 20], [11, 20], [14, 20], [17, 20], [20, 20], [23, 20]], biscuit);

  const effectiveArms: Arms = activity === "thinking" ? "chin" : arms;
  drawStandardArms(cv, effectiveArms, O, cream, 5, 25, 22);

  // Low-set extra-wide plump mochi/dumpling head (NO antenna! y=7..19, x=3..28 — 26px wide!)
  cv.round(4, 7, 24, 13, 2, O);
  cv.rect(3, 12, 26, 5, O); // plump mochi cheek bulge
  cv.round(5, 8, 22, 11, 2, cream);
  cv.rect(4, 13, 24, 3, cream);
  cv.rect(6, 17, 20, 2, biscuit);
  cv.rect(9, 8, 9, 1, "#ffffff");

  // Warm cocoa visor + amber eyes + rosy peach cheeks
  cv.round(8, 11, 16, 6, 1, "#23120b");
  if (!gray) {
    cv.rect(5, 15, 2, 2, "#fdba74");
    cv.rect(25, 15, 2, 2, "#fdba74");
  }
  drawEyesOnVisor(cv, eyes, look, E, 11, 19, 12, true);

  drawRaisedForegroundArms(cv, effectiveArms, O, cream, 17);
  cv.dx = 0;
  cv.dy = 0;
}

/** 4. DeepSeek Harness: Bathysphere Diving Helmet + Circular Riveted Porthole + Dorsal/Side Hydro-Fins */
function drawDshBotV2(
  cv: Canvas,
  pose: BotPose,
  activity: PixelActivity,
  frame: number,
  gray: boolean,
  drawShadow: boolean,
) {
  const { dx = 0, dy = 0, eyes = "open", look = [0, 0], arms = "down", legs = "stand", lampOn = true } = pose;
  const O = "#061526";
  const navy = gray ? "#374151" : "#123b61";
  const deep = gray ? "#1f2937" : "#0b2540";
  const cyan = gray ? "#94a3b8" : "#38bdf8";
  const brass = gray ? "#9ca3af" : "#fbbf24";
  const E = pose.eyeColor ?? (gray ? "#94a3b8" : "#7dd3fc");

  if (drawShadow) {
    cv.dx = dx;
    cv.dy = 0;
    cv.rect(8, 30, 16, 1, "rgba(0,0,0,0.36)");
  }
  cv.dx = dx;
  cv.dy = dy;

  // Heavy weighted diving boots (x=7..12 & x=19..24, y=27..29)
  const lUp = legs === "stepA" ? 1 : 0;
  const rUp = legs === "stepB" ? 1 : 0;
  cv.rect(7, 27 - lUp, 6, 3, O);
  cv.rect(8, 28 - lUp, 4, 1, brass);
  cv.rect(19, 27 - rUp, 6, 3, O);
  cv.rect(20, 28 - rUp, 4, 1, brass);

  // Broad deep-sea armored suit torso (x=8..23, y=20..27)
  cv.round(8, 20, 16, 7, 1, O);
  cv.rect(9, 21, 14, 5, navy);
  cv.rect(9, 25, 14, 1, deep);
  // Chest pressure gauge
  cv.rect(14, 22, 4, 3, O);
  cv.rect(15, 22, 2, 2, lampOn ? cyan : "#475569");
  cv.set(15, 22, brass);

  drawStandardArms(cv, arms, O, navy, 6, 24, 21);

  // Swept dorsal hydro-fin crest on top of diving bell (x=13..19, y=0..4)
  cv.pts(
    [
      [15, 0], [16, 0], [14, 1], [17, 1], [13, 2], [18, 2], [13, 3], [19, 3],
    ],
    O,
  );
  cv.pts([[15, 1], [16, 1], [14, 2], [15, 2], [16, 2], [17, 2], [14, 3], [15, 3], [16, 3], [17, 3]], cyan);

  // Flared low side hydro-ballast tanks (x=2..6 & x=25..29, y=12..18)
  cv.round(2, 12, 5, 7, 1, O);
  cv.rect(3, 13, 3, 5, deep);
  cv.rect(3, 14, 2, 2, cyan);

  cv.round(25, 12, 5, 7, 1, O);
  cv.rect(26, 13, 3, 5, deep);
  cv.rect(27, 14, 2, 2, cyan);

  // Octagonal bathysphere diving bell helmet (x=7..24, y=4..19)
  cv.round(7, 4, 18, 16, 2, O);
  cv.round(8, 5, 16, 14, 2, navy);
  cv.rect(9, 5, 14, 1, "#3b82f6");

  // Circular riveted porthole visor (centered at 15.5, 11.5)
  cv.disc(15.5, 11.5, 6.1, O);
  cv.disc(15.5, 11.5, 5.2, "#0284c7");
  cv.disc(15.5, 11.5, 4.1, "#03101f");
  // 4 perimeter brass rivets on the diving porthole
  cv.pts([[10, 7], [21, 7], [10, 16], [21, 16]], brass);

  drawEyesOnVisor(cv, eyes, look, E, 13, 17, 10, true);

  // Signature rising deep-sea bubbles when thinking or idle
  if (!gray && (activity === "thinking" || activity === "idle")) {
    const by = 7 - (frame % 6);
    cv.set(4, Math.max(1, by), "#bae6fd");
    if (frame % 2 === 0) cv.rect(2, Math.max(0, by - 2), 2, 2, cyan);
  }

  drawRaisedForegroundArms(cv, arms, O, navy, 16);
  cv.dx = 0;
  cv.dy = 0;
}

/** 5. WorkBuddy: Tall Swaying Twin-Leaf Sprout + Oversized Chibi Head & Tiny Seed-Pod Body (y=0..25) */
function drawWorkBuddyBotV2(
  cv: Canvas,
  pose: BotPose,
  activity: PixelActivity,
  frame: number,
  gray: boolean,
  drawShadow: boolean,
) {
  const { dx = 0, dy = 0, eyes = "open", look = [0, 0], arms = "down", legs = "stand" } = pose;
  // Extra bouncy hop on done!
  const hopDy = activity === "done" && dy < 0 ? dy - 1 : dy;
  const O = "#07301e";
  const mint = gray ? "#d1d5db" : "#ecfdf5";
  const mintShade = gray ? "#9ca3af" : "#a7f3d0";
  const leaf = gray ? "#6b7280" : "#22c55e";
  const leafHi = gray ? "#9ca3af" : "#86efac";
  const E = pose.eyeColor ?? (gray ? "#94a3b8" : "#4ade80");

  if (drawShadow) {
    cv.dx = dx;
    cv.dy = 0;
    // Compact chibi shadow right below y=25 chibi feet
    cv.rect(12, 26, 8, 1, "rgba(0,0,0,0.28)");
  }
  cv.dx = dx;
  cv.dy = hopDy;

  // Tiny chibi feet (y=24..25 — leaving y=26..29 empty for unmistakable 3:1 chibi silhouette!)
  const lUp = legs === "stepA" ? 1 : 0;
  const rUp = legs === "stepB" ? 1 : 0;
  cv.rect(12, 24 - lUp, 3, 2, O);
  cv.rect(17, 24 - rUp, 3, 2, O);

  // Tiny compact seed-pod torso (x=12..19, y=19..23 — only 8x5!)
  cv.round(12, 19, 8, 5, 1, O);
  cv.rect(13, 20, 6, 3, mintShade);
  cv.rect(15, 21, 2, 1, leaf);

  // Tiny chibi nubby arms
  if (arms === "cheer") {
    cv.rect(8, 14, 2, 5, O);
    cv.rect(22, 14, 2, 5, O);
  } else {
    cv.rect(10, 20, 2, 3, O);
    cv.rect(20, 20, 2, 3, O);
  }

  // Prominent swaying Twin-Leaf Botanical Sprout Crown (x=6..25, y=0..6)
  const sway = activity === "offline" ? 0 : frame % 4 === 1 ? 1 : frame % 4 === 3 ? -1 : 0;
  cv.rect(15, 3, 2, 4, O); // stem
  // Lush Left Leaf (x=6..14, y=0..4)
  cv.round(6 + sway, 0, 8, 4, 1, O);
  cv.rect(7 + sway, 1, 6, 2, leaf);
  cv.rect(8 + sway, 1, 3, 1, leafHi);
  cv.set(14 + sway, 3, O);
  // Perky Right Leaf (x=18..25, y=1..5)
  cv.round(18 + sway, 1, 8, 4, 1, O);
  cv.rect(19 + sway, 2, 6, 2, leaf);
  cv.rect(21 + sway, 2, 3, 1, leafHi);
  cv.set(17 + sway, 3, O);

  // Oversized Chibi Head (x=7..24, y=7..19 — 18x13 big round head!)
  cv.round(7, 7, 18, 13, 2, O);
  cv.round(8, 8, 16, 11, 1, mint);
  cv.rect(9, 17, 14, 1, mintShade);
  cv.pts([[10, 9], [11, 9], [10, 10]], "#ffffff");

  // Big friendly curved visor + rosy pink cheeks
  cv.round(9, 10, 14, 7, 1, "#07261a");
  if (!gray) {
    cv.rect(8, 16, 2, 1, "#f472b6");
    cv.rect(22, 16, 2, 1, "#f472b6");
  }
  drawEyesOnVisor(cv, eyes, look, E, 11, 19, 12, true);

  cv.dx = 0;
  cv.dy = 0;
}

function drawBotCharacter(
  cv: Canvas,
  p: Palette,
  pose: BotPose,
  variant: "v1" | "v2",
  agentType: string,
  activity: PixelActivity,
  frame: number,
  drawShadow = true,
) {
  if (variant === "v2") {
    const gray = activity === "offline";
    switch (agentType) {
      case "codex":
        drawCodexBotV2(cv, pose, activity, frame, gray, drawShadow);
        return;
      case "antigravity":
        drawAntigravityBotV2(cv, pose, activity, frame, gray, drawShadow);
        return;
      case "claude-code":
        drawClaudeBotV2(cv, pose, activity, frame, gray, drawShadow);
        return;
      case "dsh":
        drawDshBotV2(cv, pose, activity, frame, gray, drawShadow);
        return;
      case "workbuddy":
        drawWorkBuddyBotV2(cv, pose, activity, frame, gray, drawShadow);
        return;
    }
  }
  drawClassicBotV1(cv, p, pose, drawShadow);
}

/**
 * Returns the exact set of occupied body pixel coordinates (y * 32 + x, excluding ground shadow y >= 30)
 * for automated silhouette distinctness verification.
 */
export function sampleBotSilhouette(
  variant: "v1" | "v2",
  agentType: string,
  activity: PixelActivity = "idle",
  frame = 0,
): Set<number> {
  const cv = new Canvas();
  const p = palette("pearl", "#60a5fa", LAMP[activity] ?? "#60a5fa", activity === "offline");
  drawBotCharacter(cv, p, { eyes: "open", look: [0, 0], arms: "down", legs: "stand" }, variant, agentType, activity, frame, false);
  const mask = new Set<number>();
  for (const idx of cv.px.keys()) {
    if (Math.floor(idx / 32) < 30) mask.add(idx);
  }
  return mask;
}

// ---------- props ----------

function laptop(cv: Canvas, p: Palette, frame: number) {
  cv.round(9, 23, 14, 5, 1, p.O);
  cv.rect(10, 24, 12, 3, C.laptop);
  cv.rect(10, 26, 12, 1, C.laptopDark);
  cv.set(15, 25, p.A);
  cv.set(16, 25, p.A);
  cv.rect(8, 28, 16, 1, p.O);
  const bits = [
    [4, 18, C.green],
    [26, 16, C.blue],
    [3, 12, C.violet],
    [27, 9, C.amber],
  ] as const;
  bits.forEach(([x, y, c], i) => {
    const yy = y - ((frame + i * 2) % 6);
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
  const shown = frame % 7;
  for (let i = 0; i < Math.min(shown, lines.length); i++) {
    cv.set(22, 11 + i * 2, C.green);
    cv.rect(23, 11 + i * 2, lines[i] - 1, 1, i % 2 ? C.ink : C.white);
  }
  const row = Math.min(shown, lines.length - 1);
  if (frame % 2 === 0) cv.rect(22 + (shown > row ? lines[row] : 1), 11 + row * 2, 1, 1, C.green);
}

function magnifier(cv: Canvas, frame: number) {
  const xs = [11, 13, 15, 17, 19, 17, 15, 13];
  const cx = xs[frame % xs.length];
  const cy = 11;
  cv.pts([[cx - 1, cy - 3], [cx, cy - 3], [cx + 1, cy - 3], [cx - 2, cy - 2], [cx + 2, cy - 2], [cx - 3, cy - 1], [cx + 3, cy - 1], [cx - 3, cy], [cx + 3, cy], [cx - 3, cy + 1], [cx + 3, cy + 1], [cx - 2, cy + 2], [cx + 2, cy + 2], [cx - 1, cy + 3], [cx, cy + 3], [cx + 1, cy + 3]], "#334155");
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
  for (let i = 0; i < 3; i++) {
    cv.rect(11, 22 + i, 3, 1, C.ink);
    cv.rect(18, 22 + i, 3, 1, C.ink);
  }
  const f = frame % 6;
  if (f === 4) {
    cv.rect(17, 19, 4, 6, C.white);
    cv.rect(17, 19, 4, 1, p.O);
  } else if (f === 5) {
    cv.rect(13, 19, 3, 6, C.white);
  }
}

function monitor(cv: Canvas, p: Palette, frame: number) {
  cv.round(19, 8, 13, 12, 1, p.O);
  cv.rect(20, 9, 11, 10, C.screen);
  cv.rect(21, 10, 9, 2, "#93c5fd");
  cv.rect(21, 13, 5, 1, C.ink);
  cv.rect(21, 15, 4, 1, C.ink);
  const clicked = frame % 6 === 4 || frame % 6 === 5;
  cv.rect(26, 15, 4, 3, clicked ? "#86efac" : C.green);
  cv.rect(24, 20, 3, 2, p.O);
  cv.rect(22, 21, 7, 1, p.O);
  const path: Array<[number, number]> = [[21, 12], [23, 13], [25, 14], [27, 15], [27, 16], [27, 16]];
  const [x, y] = path[frame % path.length];
  cv.pts([[x, y], [x, y + 1], [x, y + 2], [x, y + 3], [x + 1, y + 1], [x + 1, y + 2], [x + 2, y + 2]], "#0f172a");
  cv.set(x + 1, y + 2, "#ffffff");
  if (clicked) cv.pts([[x - 1, y - 1], [x + 3, y - 1], [x - 1, y + 4], [x + 3, y + 4]], C.amber);
}

function thinkBubble(cv: Canvas, frame: number) {
  const n = frame % 4;
  if (n >= 1) cv.rect(24, 6, 2, 2, C.violet);
  if (n >= 2) cv.rect(26, 3, 2, 2, C.violet);
  if (n >= 3) {
    cv.round(27, 0, 4, 3, 1, C.violet);
    cv.set(28, 1, "#ffffff");
  }
}

function chatBubble(cv: Canvas, p: Palette, frame: number) {
  cv.round(22, 1, 10, 6, 1, p.O);
  cv.rect(23, 2, 8, 4, C.white);
  cv.set(23, 7, p.O);
  cv.set(24, 6, C.white);
  for (let i = 0; i < 3; i++) if (frame % 4 > i) cv.set(24 + i * 2, 4, C.gray);
}

function bang(cv: Canvas, on: boolean) {
  if (!on) return;
  cv.rect(26, 0, 4, 9, "#1a1203");
  cv.rect(27, 1, 2, 4, C.amber);
  cv.rect(27, 6, 2, 2, C.amber);
}

function smoke(cv: Canvas, frame: number) {
  const f = frame % 4;
  cv.round(21, 4 - f, 3, 3, 1, C.smoke);
  if (f > 0) cv.round(24, 2 - f + 1, 4, 3, 1, "#7d889b");
  if (f % 2 === 0) cv.pts([[9, 3], [7, 5]], C.amber);
  else cv.pts([[23, 6], [26, 7]], C.red);
}

function confetti(cv: Canvas, frame: number) {
  const bits: Array<[number, number, string]> = [
    [3, 2, C.amber],
    [27, 4, C.blue],
    [6, 7, C.red],
    [25, 10, C.green],
    [2, 13, C.violet],
    [29, 15, C.amber],
  ];
  for (const [x, y, c] of bits) {
    const yy = (y + frame * 2) % 20;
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
  z(24, 6 - Math.floor(f / 2), "#94a3b8");
  if (f >= 3) z(27, 2 - Math.floor((f - 3) / 2), "#cbd5e1");
}

function waves(cv: Canvas, frame: number, inward: boolean, color: string) {
  const f = frame % 3;
  const arcs = [
    [[26, 10], [27, 11], [27, 12], [26, 13]],
    [[28, 8], [29, 9], [29, 10], [29, 11], [29, 12], [29, 13], [28, 14]],
    [[30, 7], [31, 8], [31, 9], [31, 10], [31, 11], [31, 12], [31, 13], [31, 14], [30, 15]],
  ] as Array<Array<[number, number]>>;
  const visible = inward ? 2 - f : f;
  for (let i = 0; i <= visible; i++) cv.pts(arcs[i], color);
  if (inward) {
    const mirror = arcs.map((a) => a.map(([x, y]) => [31 - x, y] as [number, number]));
    for (let i = 0; i <= visible; i++) cv.pts(mirror[i], color);
  }
}

// ---------- frame sequences ----------

function palette(body: PixelBody, accent: string, lamp: string, gray: boolean): Palette {
  const base = BODIES[body];
  const pal: Palette = { ...base, V: "#111826", V2: "#2a3448", E: accent, A: accent, L: lamp, SH: "rgba(0,0,0,0.32)" };
  if (gray) {
    pal.E = "#64748b";
    pal.A = "#64748b";
    pal.L = "#475569";
    pal.B = body === "obsidian" ? "#3b4254" : "#a8b0bf";
    pal.S = body === "obsidian" ? "#2a303e" : "#8a93a5";
    pal.H = "#c3c9d4";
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

export function pixelFrames(
  activity: PixelActivity,
  body: PixelBody,
  accent: string,
  look: [number, number] = [0, 0],
  variant: "v1" | "v2" = "v1",
  agentType = "",
): PixelFrameSet {
  const key = `${variant}|${agentType}|${activity}|${body}|${accent}|${look[0]},${look[1]}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const p = palette(body, accent, LAMP[activity] ?? accent, activity === "offline");
  const seq: BotPose[] = [];
  const extras: Array<(cv: Canvas, i: number) => void> = [];
  let fps = 6;

  switch (activity) {
    case "idle": {
      fps = 5;
      const eyes: Eyes[] = ["open", "open", "open", "open", "blink", "open", "open", "open", "open", "open"];
      const looks: Array<[number, number]> = [look, look, look, [-1, 0], [-1, 0], look, look, [1, 0], [1, 0], look];
      for (let i = 0; i < 10; i++) seq.push({ eyes: eyes[i], look: look[0] || look[1] ? look : looks[i], dy: i % 5 >= 3 ? 1 : 0 });
      break;
    }
    case "sleeping":
      fps = 3;
      for (let i = 0; i < 6; i++) seq.push({ eyes: "closed", dy: i % 3 === 0 ? 1 : 0, lampOn: false });
      extras.push((cv, i) => zzz(cv, i));
      break;
    case "offline":
      fps = 1;
      seq.push({ eyes: "closed", lampOn: false });
      break;
    case "paused":
      fps = 2;
      for (let i = 0; i < 4; i++) seq.push({ eyes: i === 3 ? "blink" : "flat" });
      break;
    case "thinking":
      fps = 4;
      for (let i = 0; i < 8; i++) seq.push({ eyes: i === 5 ? "blink" : "up", arms: "chin", dy: i % 4 >= 2 ? 1 : 0 });
      extras.push((cv, i) => thinkBubble(cv, i));
      break;
    case "typing":
      fps = 8;
      for (let i = 0; i < 6; i++) seq.push({ eyes: i === 5 ? "blink" : "down", arms: i % 2 ? "typeA" : "typeB" });
      extras.push((cv, i) => laptop(cv, p, i));
      break;
    case "terminal":
      fps = 5;
      for (let i = 0; i < 7; i++) seq.push({ dx: -5, eyes: "open", look: [1, 0], arms: "point", legs: "stand" });
      extras.push((cv, i) => terminal(cv, p, i));
      break;
    case "searching":
      fps = 6;
      for (let i = 0; i < 8; i++) {
        const lx = [-1, -1, 0, 1, 1, 1, 0, -1][i];
        seq.push({ eyes: "open", look: [lx, 0], arms: "hold", legs: i % 4 === 0 ? "stepA" : i % 4 === 2 ? "stepB" : "stand" });
      }
      extras.push((cv, i) => magnifier(cv, i));
      break;
    case "reading":
      fps = 4;
      for (let i = 0; i < 6; i++) seq.push({ eyes: i === 2 ? "blink" : "down", arms: "hold" });
      extras.push((cv, i) => book(cv, p, i));
      break;
    case "operating":
      fps = 5;
      for (let i = 0; i < 6; i++) seq.push({ dx: -5, eyes: "open", look: [1, 0], arms: "point" });
      extras.push((cv, i) => monitor(cv, p, i));
      break;
    case "chatting":
      fps = 5;
      for (let i = 0; i < 4; i++) seq.push({ eyes: i === 3 ? "happy" : "open", arms: "down", dy: i % 2 });
      extras.push((cv, i) => chatBubble(cv, p, i));
      break;
    case "waiting":
      fps = 4;
      for (let i = 0; i < 4; i++) seq.push({ eyes: "wide", eyeColor: C.amber, arms: i % 2 ? "waveA" : "waveB", dy: i % 2 ? -1 : 0 });
      extras.push((cv, i) => bang(cv, i % 2 === 0));
      break;
    case "error":
      fps = 6;
      for (let i = 0; i < 6; i++) seq.push({ eyes: "x", eyeColor: C.red, dx: i % 3 === 1 ? -1 : i % 3 === 2 ? 1 : 0 });
      extras.push((cv, i) => smoke(cv, i));
      break;
    case "done": {
      fps = 7;
      const dys = [0, -2, -4, -4, -2, 0, 0, 0];
      for (let i = 0; i < 8; i++) seq.push({ eyes: "happy", eyeColor: C.green, arms: dys[i] < 0 ? "cheer" : "down", dy: dys[i], shadowW: dys[i] < -2 ? 8 : dys[i] < 0 ? 10 : 12 });
      extras.push((cv, i) => confetti(cv, i));
      break;
    }
    case "talking":
      fps = 7;
      for (let i = 0; i < 6; i++) seq.push({ eyes: i % 3 === 1 ? "wide" : i % 3 === 2 ? "happy" : "open", dy: i % 2 });
      extras.push((cv, i) => waves(cv, i, false, p.A));
      break;
    case "listening":
      fps = 4;
      for (let i = 0; i < 6; i++) seq.push({ eyes: i === 4 ? "blink" : "open", arms: "ears", earGlow: i % 2 === 0 });
      extras.push((cv, i) => waves(cv, i, true, C.teal));
      break;
  }

  const frames = seq.map((pose, i) => {
    const cv = new Canvas();
    const side = activity === "terminal" || activity === "operating";
    if (side) extras.forEach((fn) => fn(cv, i));
    drawBotCharacter(cv, p, pose, variant, agentType, activity, i, true);
    if (!side) extras.forEach((fn) => fn(cv, i));
    return cv.paths();
  });

  const set = { fps, frames };
  cache.set(key, set);
  return set;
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
