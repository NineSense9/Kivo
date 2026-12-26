/**
 * Kivo pixel robot sprite engine.
 * Every frame is drawn procedurally on a 32x32 grid and converted into one SVG path per color.
 * Different jobs get different animations (typing, terminal, searching, reading, operating ...).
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

function drawBot(cv: Canvas, p: Palette, pose: BotPose) {
  const { dx = 0, dy = 0, eyes = "open", look = [0, 0], arms = "down", legs = "stand", lampOn = true, shadowW = 12 } = pose;
  const E = pose.eyeColor ?? p.E;

  // ground shadow (does not move with jumps)
  cv.dx = dx;
  cv.dy = 0;
  cv.rect(16 - shadowW / 2, 30, shadowW, 1, p.SH);
  cv.rect(16 - shadowW / 2 + 2, 31, Math.max(0, shadowW - 4), 1, "rgba(0,0,0,0.12)");

  cv.dy = dy;

  // legs
  const lUp = legs === "stepA" ? 1 : 0;
  const rUp = legs === "stepB" ? 1 : 0;
  cv.rect(12, 25 - lUp, 3, 3, p.O);
  cv.rect(13, 25 - lUp, 1, 2, p.S);
  cv.rect(11, 27 - lUp, 4, 1, p.O);
  cv.rect(17, 25 - rUp, 3, 3, p.O);
  cv.rect(18, 25 - rUp, 1, 2, p.S);
  cv.rect(17, 27 - rUp, 4, 1, p.O);

  // torso
  cv.round(11, 19, 10, 7, 1, p.O);
  cv.rect(12, 20, 8, 5, p.B);
  cv.rect(12, 24, 8, 1, p.S);
  cv.set(14, 21, p.A);
  cv.set(17, 21, pose.lampOn === false ? p.S : p.L);
  cv.rect(14, 22, 4, 1, p.S);

  // arms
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
      armL();
      break;
    case "waveA":
    case "waveB":
      armL();
      break;
    case "cheer":
    case "ears":
      break;
  }

  // antenna + lamp
  cv.rect(15, 3, 2, 2, p.M);
  cv.round(14, 0, 4, 4, 1, p.O);
  cv.rect(15, 1, 2, 2, lampOn ? p.L : p.S);
  if (lampOn) cv.set(15, 1, "#ffffff");

  // ears
  const earC = pose.earGlow ? "#ffffff" : p.A;
  cv.rect(6, 10, 1, 4, p.O);
  cv.rect(7, 10, 1, 4, earC);
  cv.rect(25, 10, 1, 4, p.O);
  cv.rect(24, 10, 1, 4, earC);

  // head
  cv.round(8, 5, 16, 14, 2, p.O);
  cv.round(9, 6, 14, 12, 1, p.B);
  cv.rect(9, 16, 14, 1, p.S);
  cv.rect(10, 17, 12, 1, p.S);
  cv.pts([[10, 7], [11, 7], [10, 8]], p.H);

  // visor
  cv.round(10, 8, 12, 7, 1, p.V);
  cv.pts([[11, 9], [12, 9]], p.V2);

  // eyes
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

  // raised arms are drawn in front of the head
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

// ---------- props ----------

function laptop(cv: Canvas, p: Palette, frame: number) {
  cv.round(9, 23, 14, 5, 1, p.O);
  cv.rect(10, 24, 12, 3, C.laptop);
  cv.rect(10, 26, 12, 1, C.laptopDark);
  cv.set(15, 25, p.A);
  cv.set(16, 25, p.A);
  cv.rect(8, 28, 16, 1, p.O);
  // code bits floating up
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
  // ring
  cv.pts([[cx - 1, cy - 3], [cx, cy - 3], [cx + 1, cy - 3], [cx - 2, cy - 2], [cx + 2, cy - 2], [cx - 3, cy - 1], [cx + 3, cy - 1], [cx - 3, cy], [cx + 3, cy], [cx - 3, cy + 1], [cx + 3, cy + 1], [cx - 2, cy + 2], [cx + 2, cy + 2], [cx - 1, cy + 3], [cx, cy + 3], [cx + 1, cy + 3]], "#334155");
  cv.rect(cx - 2, cy - 1, 5, 3, "rgba(147,197,253,0.55)");
  cv.rect(cx - 1, cy - 2, 3, 1, "rgba(147,197,253,0.55)");
  cv.rect(cx - 1, cy + 2, 3, 1, "rgba(147,197,253,0.55)");
  cv.set(cx - 1, cy - 1, "#ffffff");
  // handle down-right toward the hand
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
  // cursor path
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

function drawAgentAccessoryV2(cv: Canvas, p: Palette, agentType: string, pose: BotPose, activity: PixelActivity, frame: number) {
  const dx = pose.dx ?? 0;
  const dy = pose.dy ?? 0;
  cv.dx = dx;
  cv.dy = dy;

  // Multi-tone bevel rim & OLED visor depth pass (12-color selective outline upgrade)
  const rimTop = "#3e4f73";
  const midShade = "#d5dfef";
  const deepCrease = "#94a3b8";
  cv.rect(10, 5, 12, 1, rimTop);
  cv.pts([[9, 6], [22, 6]], rimTop);
  cv.rect(10, 15, 12, 1, midShade);
  cv.rect(12, 23, 8, 1, midShade);
  cv.pts([[11, 14], [20, 14]], "#1a2942"); // OLED visor inner glass bevel
  if (activity === "typing" || activity === "terminal" || activity === "operating") {
    // Screen bounce-light reflecting onto chin & lower visor
    const glow = activity === "terminal" ? "#4ade80" : p.A;
    cv.rect(12, 15, 8, 1, glow);
    cv.pts([[13, 20], [18, 20]], glow);
  }

  switch (agentType) {
    case "codex": {
      // Studio Pro Over-Ear Headphones + Emerald Ear-Rings
      cv.rect(10, 4, 12, 1, "#1e293b");
      cv.pts([[8, 5], [9, 4], [22, 4], [23, 5]], "#334155");
      cv.round(5, 9, 3, 6, 1, "#0f172a");
      cv.rect(6, 10, 1, 4, "#10b981");
      cv.set(6, 11, "#a7f3d0");
      cv.round(24, 9, 3, 6, 1, "#0f172a");
      cv.rect(25, 10, 1, 4, "#10b981");
      cv.set(25, 11, "#a7f3d0");
      break;
    }
    case "antigravity": {
      // Astronaut Visor Crest + Twin Micro-Thruster Shoulder Fins + Orbiting Star
      cv.rect(12, 4, 8, 2, "#1e3a8a");
      cv.rect(13, 4, 6, 1, "#60a5fa");
      cv.set(15, 4, "#ffffff");
      // Shoulder fins
      cv.pts([[9, 19], [10, 18], [10, 19]], "#3b82f6");
      cv.pts([[22, 19], [21, 18], [21, 19]], "#3b82f6");
      // Zero-G orbiting star pixel
      const starPos: Array<[number, number]> = [[4, 7], [5, 5], [26, 5], [27, 7]];
      const [sx, sy] = starPos[frame % starPos.length];
      cv.set(sx, sy, "#fde047");
      break;
    }
    case "claude-code": {
      // Cozy Warm Terracotta Knit Scarf + Fringe around collar
      cv.rect(10, 18, 12, 2, "#c2410c");
      cv.rect(11, 18, 10, 1, "#fb923c");
      cv.pts([[13, 18], [16, 18], [19, 18]], "#fed7aa");
      // Hanging scarf tail on left chest
      cv.rect(18, 20, 2, 3, "#ea580c");
      cv.set(18, 23, "#fdba74");
      cv.set(19, 23, "#9a3412");
      break;
    }
    case "dsh": {
      // Deep-Ocean Hydro-Fin Ear Wings + Diving Goggles Brow Band
      cv.rect(9, 7, 14, 1, "#0284c7");
      cv.pts([[11, 7], [12, 7], [19, 7], [20, 7]], "#7dd3fc");
      // Side hydro-fins
      cv.pts([[5, 10], [6, 9], [6, 11], [5, 12]], "#0ea5e9");
      cv.pts([[26, 10], [25, 9], [25, 11], [26, 12]], "#0ea5e9");
      cv.pts([[5, 10], [26, 10]], "#bae6fd");
      break;
    }
    case "workbuddy": {
      // Cheerful Mint 2-Leaf Sprout Antenna + Rosy Cheeks
      cv.rect(15, 2, 2, 3, "#15803d");
      cv.pts([[12, 1], [13, 1], [14, 2], [13, 2]], "#4ade80");
      cv.set(12, 1, "#bbf7d0");
      cv.pts([[18, 2], [19, 1], [20, 1], [19, 2]], "#22c55e");
      cv.set(20, 1, "#bbf7d0");
      cv.pts([[10, 14], [21, 14]], "#f472b6");
      break;
    }
    default: {
      // Geometric Cyan Prism Crest (Cursor / custom)
      cv.pts([[15, 4], [16, 4], [14, 5], [17, 5]], deepCrease);
      break;
    }
  }
  cv.dx = 0;
  cv.dy = 0;
}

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
    // background props drawn first for side screens, foreground props after the bot
    const side = activity === "terminal" || activity === "operating";
    if (side) extras.forEach((fn) => fn(cv, i));
    drawBot(cv, p, pose);
    if (variant === "v2") drawAgentAccessoryV2(cv, p, agentType, pose, activity, i);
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
