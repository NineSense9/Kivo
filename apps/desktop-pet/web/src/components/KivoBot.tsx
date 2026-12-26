import { useId, type CSSProperties } from "react";

export type BotMood =
  | "idle"
  | "thinking"
  | "running"
  | "waiting_approval"
  | "paused"
  | "done"
  | "error"
  | "offline"
  | "sleeping"
  | "listening"
  | "speaking";

export type BotBody = "pearl" | "obsidian" | "mint" | "sakura";

interface KivoBotProps {
  mood: BotMood;
  size?: number;
  accent?: string;
  body?: BotBody;
  /** Eye direction, each axis in [-1, 1]. */
  look?: { x: number; y: number };
  /** 0..1 voice level used by listening / speaking moods. */
  amplitude?: number;
  shadow?: boolean;
  className?: string;
  title?: string;
  variant?: "v1" | "v2";
  agentType?: string;
}

const BODY: Record<BotBody, { top: string; bottom: string; rim: string; visorTop: string; visorBottom: string; antenna: string }> = {
  pearl: { top: "#ffffff", bottom: "#cdd5e3", rim: "rgba(15,23,42,0.10)", visorTop: "#141a26", visorBottom: "#0a0e16", antenna: "#aab4c6" },
  obsidian: { top: "#46506a", bottom: "#1c2131", rim: "rgba(255,255,255,0.10)", visorTop: "#07090e", visorBottom: "#020305", antenna: "#5b6683" },
  mint: { top: "#f3fffc", bottom: "#b4e6da", rim: "rgba(15,60,50,0.10)", visorTop: "#10201d", visorBottom: "#07110f", antenna: "#8fc9bb" },
  sakura: { top: "#fff7f9", bottom: "#f1c4d0", rim: "rgba(80,20,40,0.10)", visorTop: "#221419", visorBottom: "#12090c", antenna: "#d9a3b2" },
};

const MOOD_LAMP: Partial<Record<BotMood, string>> = {
  thinking: "#b39dff",
  running: "#60a5fa",
  waiting_approval: "#fbbf24",
  error: "#f87171",
  done: "#34d399",
  paused: "#94a3b8",
  offline: "#475569",
  sleeping: "#64748b",
  listening: "#2dd4bf",
};

const MOOD_EYE: Partial<Record<BotMood, string>> = {
  waiting_approval: "#fbbf24",
  error: "#f87171",
  done: "#4ade80",
  paused: "#94a3b8",
};

export function KivoBot({
  mood,
  size = 96,
  accent = "#67e8f9",
  body = "pearl",
  look,
  amplitude = 0,
  shadow = true,
  className,
  title,
  variant = "v1",
  agentType = "",
}: KivoBotProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const palette = BODY[body];
  const lamp = MOOD_LAMP[mood] ?? accent;
  const eye = MOOD_EYE[mood] ?? accent;
  const lx = Math.max(-1, Math.min(1, look?.x ?? 0)) * 4.5;
  const ly = Math.max(-1, Math.min(1, look?.y ?? 0)) * 3.2;
  const amp = Math.max(0, Math.min(1, amplitude));
  const height = (size * 128) / 120;

  const eyeGroupStyle: CSSProperties = {
    transform: mood === "thinking" ? "translate(3px,-4px)" : `translate(${lx}px, ${ly}px)`,
  };
  const speakScale = mood === "speaking" ? 0.55 + amp * 0.75 : mood === "listening" ? 1 + amp * 0.25 : 1;

  if (variant === "v2" && ["codex", "antigravity", "claude-code", "dsh", "workbuddy"].includes(agentType)) {
    return (
      <SignatureVectorAgentBot
        uid={uid}
        agentType={agentType}
        mood={mood}
        size={size}
        height={height}
        lamp={lamp}
        eyeOverride={MOOD_EYE[mood]}
        eyeGroupStyle={eyeGroupStyle}
        speakScale={speakScale}
        shadow={shadow}
        className={className}
        title={title}
      />
    );
  }

  return (
    <svg
      className={`kbot kbot--${mood}${className ? ` ${className}` : ""}`}
      width={size}
      height={height}
      viewBox="0 0 120 128"
      role="img"
      aria-label={title ?? `Kivo bot ${mood}`}
      style={{ ["--kb-accent" as string]: accent, ["--kb-lamp" as string]: lamp, ["--kb-eye" as string]: eye }}
    >
      <defs>
        <linearGradient id={`b${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={palette.top} />
          <stop offset="100%" stopColor={palette.bottom} />
        </linearGradient>
        <linearGradient id={`v${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={palette.visorTop} />
          <stop offset="100%" stopColor={palette.visorBottom} />
        </linearGradient>
        <radialGradient id={`g${uid}`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={eye} stopOpacity="0.55" />
          <stop offset="100%" stopColor={eye} stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`l${uid}`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={lamp} stopOpacity="0.85" />
          <stop offset="100%" stopColor={lamp} stopOpacity="0" />
        </radialGradient>
        <filter id={`f${uid}`} x="-60%" y="-60%" width="220%" height="220%">
          <feGaussianBlur stdDeviation="1.6" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      {shadow && <ellipse className="kb-shadow" cx="60" cy="120" rx="27" ry="4.6" />}

      <g className="kb-float">
        {/* antenna */}
        <path d="M60 25 L60 14" stroke={palette.antenna} strokeWidth="3" strokeLinecap="round" />
        <circle className="kb-lamp-glow" cx="60" cy="10.5" r="9" fill={`url(#l${uid})`} />
        <circle className="kb-lamp" cx="60" cy="10.5" r="4.6" fill={lamp} />
        <circle cx="58.6" cy="9.2" r="1.4" fill="#fff" opacity="0.75" />

        {/* ears */}
        <rect x="11.5" y="55" width="10" height="24" rx="5" fill={accent} className="kb-ear" />
        <rect x="98.5" y="55" width="10" height="24" rx="5" fill={accent} className="kb-ear" />

        {/* head */}
        <rect x="18" y="23" width="84" height="78" rx="33" fill={`url(#b${uid})`} stroke={palette.rim} strokeWidth="1.2" />
        <ellipse cx="42" cy="36" rx="17" ry="6.5" fill="#fff" opacity={body === "obsidian" ? 0.12 : 0.6} transform="rotate(-16 42 36)" />

        {/* visor */}
        <rect x="27" y="41" width="66" height="44" rx="21" fill={`url(#v${uid})`} />
        <rect x="27.6" y="41.6" width="64.8" height="42.8" rx="20.4" fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth="1.2" />
        <path d="M37 47 Q52 43.5 70 45" stroke="rgba(255,255,255,0.10)" strokeWidth="2.2" fill="none" strokeLinecap="round" />

        {/* eye glow */}
        <ellipse className="kb-eye-glow" cx="60" cy="63" rx="30" ry="15" fill={`url(#g${uid})`} />

        {/* eyes */}
        <g className="kb-eyes" style={eyeGroupStyle} filter={`url(#f${uid})`}>
          <Eyes mood={mood} color={eye} scaleY={speakScale} />
        </g>

        {/* working indicator inside visor */}
        {mood === "running" && (
          <g className="kb-work">
            <rect x="48" y="76" width="24" height="2.6" rx="1.3" fill="rgba(255,255,255,0.10)" />
            <rect className="kb-work-bar" x="48" y="76" width="9" height="2.6" rx="1.3" fill={lamp} />
          </g>
        )}

        {/* cheeks */}
        <circle className="kb-cheek" cx="33" cy="84" r="4.2" />
        <circle className="kb-cheek" cx="87" cy="84" r="4.2" />
      </g>

      <Decor mood={mood} lamp={lamp} />
    </svg>
  );
}

function SignatureVectorAgentBot({
  uid,
  agentType,
  mood,
  size,
  height,
  lamp,
  eyeOverride,
  eyeGroupStyle,
  speakScale,
  shadow,
  className,
  title,
}: {
  uid: string;
  agentType: string;
  mood: BotMood;
  size: number;
  height: number;
  lamp: string;
  eyeOverride?: string;
  eyeGroupStyle: CSSProperties;
  speakScale: number;
  shadow: boolean;
  className?: string;
  title?: string;
}) {
  const offline = mood === "offline";
  const glowFilter = `vf${uid}`;

  if (agentType === "codex") {
    const em = offline ? "#64748b" : "#10b981";
    const eye = eyeOverride ?? (offline ? "#94a3b8" : "#6ee7b7");
    return (
      <svg
        className={`kbot kbot--${mood} kbot--v2-codex${className ? ` ${className}` : ""}`}
        width={size}
        height={height}
        viewBox="0 0 120 128"
        role="img"
        aria-label={title ?? `Codex vector bot ${mood}`}
      >
        <defs>
          <linearGradient id={`cb${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={offline ? "#6b7280" : "#4b5970"} />
            <stop offset="100%" stopColor={offline ? "#374151" : "#1e2736"} />
          </linearGradient>
          <filter id={glowFilter} x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="1.5" result="b" />
            <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
          </filter>
        </defs>
        {shadow && <ellipse className="kb-shadow" cx="60" cy="121" rx="30" ry="4.5" />}
        <g className="kb-float">
          {/* Studio headphone headband arch */}
          <path d="M18 42 C18 6, 102 6, 102 42" fill="none" stroke="#1e293b" strokeWidth="7" strokeLinecap="round" />
          <path d="M26 24 C40 10, 80 10, 94 24" fill="none" stroke="#64748b" strokeWidth="2.4" strokeLinecap="round" />
          {/* Wide over-ear headphone cans */}
          <rect x="6" y="34" width="14" height="36" rx="6" fill="#0f172a" stroke="#334155" strokeWidth="1.4" />
          <rect x="9.5" y="40" width="3.5" height="24" rx="1.7" fill={em} />
          <rect x="100" y="34" width="14" height="36" rx="6" fill="#0f172a" stroke="#334155" strokeWidth="1.4" />
          <rect x="107" y="40" width="3.5" height="24" rx="1.7" fill={em} />

          {/* Workstation chassis base & wide boots */}
          <rect x="33" y="109" width="18" height="10" rx="4" fill="#0f172a" />
          <rect x="69" y="109" width="18" height="10" rx="4" fill="#0f172a" />
          <rect x="34" y="88" width="52" height="23" rx="7" fill={`url(#cb${uid})`} stroke="#0f172a" strokeWidth="1.6" />
          <rect x="41" y="95" width="22" height="4" rx="2" fill="#0f172a" />
          <circle cx="75" cy="97" r="3" fill={em} />

          {/* Square CRT Terminal Monitor Head */}
          <rect x="20" y="18" width="80" height="70" rx="11" fill={`url(#cb${uid})`} stroke="#0f172a" strokeWidth="1.8" />
          <rect x="26" y="21" width="68" height="2.4" rx="1.2" fill="#94a3b8" opacity="0.45" />
          {/* CRT lower chin vents + power LED */}
          <g fill="#0f172a" opacity="0.75">
            <rect x="30" y="81" width="6" height="2.6" rx="1.2" />
            <rect x="39" y="81" width="6" height="2.6" rx="1.2" />
            <rect x="48" y="81" width="6" height="2.6" rx="1.2" />
          </g>
          <circle cx="88" cy="82.2" r="2.3" fill={em} />

          {/* Full-face CRT phosphor screen */}
          <rect x="27" y="26" width="66" height="50" rx="6" fill="#041510" stroke="#0d3b2b" strokeWidth="1.5" />
          {/* Terminal >_ prompt header */}
          <path d="M33 33 L37 36 L33 39" fill="none" stroke={em} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          <rect x="40" y="37.5" width="6" height="2.2" rx="1" fill={eye} />

          {mood === "running" ? (
            <g filter={`url(#${glowFilter})`}>
              <rect x="33" y="45" width="38" height="3.2" rx="1.6" fill={em} />
              <rect x="33" y="52" width="26" height="3.2" rx="1.6" fill="#a7f3d0" opacity="0.85" />
              <rect x="33" y="59" width="46" height="3.2" rx="1.6" fill={em} />
              <rect x="33" y="66" width="31" height="3.2" rx="1.6" fill="#6ee7b7" />
              <rect x="68" y="66" width="7" height="3.2" rx="1" fill="#ffffff" />
            </g>
          ) : (
            <g style={eyeGroupStyle} filter={`url(#${glowFilter})`} transform="translate(0, -4)">
              <Eyes mood={mood} color={eye} scaleY={speakScale} cy={55} />
            </g>
          )}
        </g>
        <Decor mood={mood} lamp={lamp} />
      </svg>
    );
  }

  if (agentType === "antigravity") {
    const sky = offline ? "#64748b" : "#38bdf8";
    const eye = eyeOverride ?? (offline ? "#94a3b8" : "#7dd3fc");
    return (
      <svg
        className={`kbot kbot--${mood} kbot--v2-antigravity${className ? ` ${className}` : ""}`}
        width={size}
        height={height}
        viewBox="0 0 120 128"
        role="img"
        aria-label={title ?? `Antigravity vector bot ${mood}`}
      >
        <defs>
          <radialGradient id={`agDome${uid}`} cx="38%" cy="30%" r="70%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.92" />
            <stop offset="55%" stopColor={offline ? "#cbd5e1" : "#dbeafe"} stopOpacity="0.86" />
            <stop offset="100%" stopColor={offline ? "#64748b" : "#60a5fa"} stopOpacity="0.95" />
          </radialGradient>
          <linearGradient id={`agJet${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#ffffff" />
            <stop offset="45%" stopColor={sky} />
            <stop offset="100%" stopColor="#2563eb" stopOpacity="0" />
          </linearGradient>
        </defs>
        {shadow && <ellipse cx="60" cy="122" rx="18" ry="3.4" fill={sky} opacity={offline ? 0.15 : 0.35} />}
        <g className="kb-float">
          {/* Swept aero-thruster shoulder wings */}
          <path d="M40 82 L11 97 L16 104 L43 93 Z" fill={sky} stroke="#1e3a8a" strokeWidth="1.6" strokeLinejoin="round" />
          <path d="M80 82 L109 97 L104 104 L77 93 Z" fill={sky} stroke="#1e3a8a" strokeWidth="1.6" strokeLinejoin="round" />

          {/* Legless tapered hover-pod torso & thruster nozzle */}
          <path d="M39 80 H81 L74 100 H46 Z" fill="#f8fafc" stroke="#1e3a8a" strokeWidth="1.6" strokeLinejoin="round" />
          <rect x="52" y="86" width="16" height="7" rx="3.5" fill={sky} />
          <path d="M49 100 H71 L67 107 H53 Z" fill="#1e293b" />
          {/* Plasma thruster flame (NO LEGS!) */}
          {!offline && (
            <g>
              <path d="M53 107 Q60 126 67 107 Z" fill={`url(#agJet${uid})`} />
              <path d="M56.5 107 Q60 119 63.5 107 Z" fill="#ffffff" opacity="0.9" />
            </g>
          )}

          {/* Spherical glass fishbowl space helmet */}
          <circle cx="60" cy="46" r="35" fill={`url(#agDome${uid})`} stroke="#1e3a8a" strokeWidth="1.8" />
          <circle cx="60" cy="49" r="25.5" fill="#071226" />
          {/* Glass crescent reflection */}
          <path d="M35 33 A27 27 0 0 1 63 19" fill="none" stroke="#ffffff" strokeWidth="4.2" strokeLinecap="round" opacity="0.88" />
          <circle cx="32" cy="41" r="2.2" fill="#ffffff" opacity="0.85" />
          {/* Gold pressurized neck seal collar */}
          <rect x="37" y="76" width="46" height="6.5" rx="3.2" fill="#1e293b" stroke="#0f172a" strokeWidth="1.2" />
          <rect x="41" y="77.8" width="38" height="2.6" rx="1.3" fill="#fbbf24" />

          {/* Eyes inside spherical space visor */}
          <g style={eyeGroupStyle}>
            <Eyes mood={mood} color={eye} scaleY={speakScale} cy={50} />
          </g>

          {/* Orbiting zero-G star mote */}
          {!offline && (
            <path d="M101 23 l2 4.5 4.5 2 -4.5 2 -2 4.5 -2 -4.5 -4.5 -2 4.5 -2z" fill="#fde047" />
          )}
        </g>
        <Decor mood={mood} lamp={lamp} />
      </svg>
    );
  }

  if (agentType === "claude-code") {
    const eye = eyeOverride ?? (offline ? "#94a3b8" : "#fb923c");
    const scarf = offline ? "#6b7280" : "#ea580c";
    return (
      <svg
        className={`kbot kbot--${mood} kbot--v2-claude${className ? ` ${className}` : ""}`}
        width={size}
        height={height}
        viewBox="0 0 120 128"
        role="img"
        aria-label={title ?? `Claude Code vector bot ${mood}`}
      >
        <defs>
          <linearGradient id={`ccm${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={offline ? "#e5e7eb" : "#fffaf3"} />
            <stop offset="100%" stopColor={offline ? "#9ca3af" : "#fed7aa"} />
          </linearGradient>
        </defs>
        {shadow && <ellipse className="kb-shadow" cx="58" cy="121" rx="33" ry="4.5" />}
        <g className="kb-float">
          {/* Stubby tucked warm feet */}
          <rect x="32" y="110" width="18" height="9" rx="4.5" fill="#431407" />
          <rect x="68" y="110" width="18" height="9" rx="4.5" fill="#431407" />

          {/* Cozy wide cream sweater torso */}
          <rect x="24" y="89" width="70" height="24" rx="11" fill={`url(#ccm${uid})`} stroke="#431407" strokeWidth="1.7" />

          {/* Flowing terracotta scarf tail extending right */}
          <path
            d="M89 83 C107 82, 115 92, 112 108 L99 106 C100 96, 96 92, 87 91 Z"
            fill={scarf}
            stroke="#431407"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
          <path d="M101 107 L100 113 M106 108 L106 114 M111 108 L112 114" stroke="#fed7aa" strokeWidth="2.2" strokeLinecap="round" />

          {/* Low-set extra-wide plump mochi/dumpling head (no antenna!) */}
          <rect x="10" y="30" width="98" height="58" rx="29" fill={`url(#ccm${uid})`} stroke="#431407" strokeWidth="1.8" />
          <ellipse cx="42" cy="40" rx="18" ry="5.5" fill="#ffffff" opacity="0.75" />

          {/* Warm cocoa visor + peach cheeks */}
          <rect x="25" y="46" width="68" height="30" rx="15" fill="#23120b" />
          {!offline && (
            <>
              <ellipse cx="19.5" cy="66" rx="5" ry="3.2" fill="#fb923c" opacity="0.45" />
              <ellipse cx="98.5" cy="66" rx="5" ry="3.2" fill="#fb923c" opacity="0.45" />
            </>
          )}
          <g style={eyeGroupStyle}>
            <Eyes mood={mood} color={eye} scaleY={speakScale} cy={61} />
          </g>

          {/* Wrap-around terracotta knit scarf collar */}
          <rect x="18" y="80" width="82" height="15" rx="7.5" fill={scarf} stroke="#431407" strokeWidth="1.7" />
          <g stroke="#fed7aa" strokeWidth="2" strokeLinecap="round" opacity="0.75">
            <line x1="30" y1="83" x2="30" y2="92" />
            <line x1="44" y1="83" x2="44" y2="92" />
            <line x1="58" y1="83" x2="58" y2="92" />
            <line x1="72" y1="83" x2="72" y2="92" />
            <line x1="86" y1="83" x2="86" y2="92" />
          </g>
        </g>
        <Decor mood={mood} lamp={lamp} />
      </svg>
    );
  }

  if (agentType === "dsh") {
    const cyan = offline ? "#94a3b8" : "#38bdf8";
    const brass = offline ? "#9ca3af" : "#fbbf24";
    const eye = eyeOverride ?? (offline ? "#94a3b8" : "#7dd3fc");
    const rivets = [0, 45, 90, 135, 180, 225, 270, 315];
    return (
      <svg
        className={`kbot kbot--${mood} kbot--v2-dsh${className ? ` ${className}` : ""}`}
        width={size}
        height={height}
        viewBox="0 0 120 128"
        role="img"
        aria-label={title ?? `DeepSeek Harness vector bot ${mood}`}
      >
        <defs>
          <linearGradient id={`dsh${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={offline ? "#4b5563" : "#174e7c"} />
            <stop offset="100%" stopColor={offline ? "#1f2937" : "#09223b"} />
          </linearGradient>
        </defs>
        {shadow && <ellipse className="kb-shadow" cx="60" cy="121" rx="31" ry="4.5" />}
        <g className="kb-float">
          {/* Weighted brass-toed diving boots & armored deep-sea torso */}
          <rect x="27" y="109" width="22" height="10" rx="4" fill="#061526" />
          <rect x="31" y="113" width="14" height="3" rx="1.5" fill={brass} />
          <rect x="71" y="109" width="22" height="10" rx="4" fill="#061526" />
          <rect x="75" y="113" width="14" height="3" rx="1.5" fill={brass} />
          <rect x="28" y="85" width="64" height="26" rx="9" fill={`url(#dsh${uid})`} stroke="#061526" strokeWidth="1.8" />
          <circle cx="60" cy="98" r="6" fill="#0284c7" stroke="#061526" strokeWidth="1.5" />
          <circle cx="60" cy="98" r="2.2" fill={brass} />

          {/* Swept dorsal hydro-fin on top */}
          <path d="M51 20 L60 4 L71 20 Z" fill={cyan} stroke="#061526" strokeWidth="1.8" strokeLinejoin="round" />

          {/* Flared low side hydro-ballast tanks */}
          <rect x="6" y="48" width="16" height="28" rx="6" fill="#0b2540" stroke="#061526" strokeWidth="1.7" />
          <rect x="10" y="55" width="5" height="14" rx="2.5" fill={cyan} />
          <rect x="98" y="48" width="16" height="28" rx="6" fill="#0b2540" stroke="#061526" strokeWidth="1.7" />
          <rect x="105" y="55" width="5" height="14" rx="2.5" fill={cyan} />

          {/* Bathysphere diving bell helmet */}
          <rect x="20" y="18" width="80" height="69" rx="26" fill={`url(#dsh${uid})`} stroke="#061526" strokeWidth="1.9" />

          {/* Circular riveted porthole visor */}
          <circle cx="60" cy="52" r="25" fill="#0284c7" stroke="#061526" strokeWidth="1.8" />
          <circle cx="60" cy="52" r="19" fill="#03101f" />
          {rivets.map((deg) => {
            const rad = (deg * Math.PI) / 180;
            return <circle key={deg} cx={60 + Math.cos(rad) * 22} cy={52 + Math.sin(rad) * 22} r="1.8" fill={brass} />;
          })}

          <g style={eyeGroupStyle}>
            <Eyes mood={mood} color={eye} scaleY={speakScale} cy={52} leftX={51} rightX={69} />
          </g>

          {/* Rising water bubbles */}
          {!offline && (
            <g fill="none" stroke="#bae6fd" strokeWidth="1.6" opacity="0.8">
              <circle cx="15" cy="34" r="3.2" />
              <circle cx="10" cy="22" r="4.8" />
            </g>
          )}
        </g>
        <Decor mood={mood} lamp={lamp} />
      </svg>
    );
  }

  // 5. WorkBuddy: Tall Twin-Leaf Sprout Crown + Chibi Big Head & Compact Seed-Pod Body
  const leaf = offline ? "#6b7280" : "#22c55e";
  const eye = eyeOverride ?? (offline ? "#94a3b8" : "#4ade80");
  return (
    <svg
      className={`kbot kbot--${mood} kbot--v2-workbuddy${className ? ` ${className}` : ""}`}
      width={size}
      height={height}
      viewBox="0 0 120 128"
      role="img"
      aria-label={title ?? `WorkBuddy vector bot ${mood}`}
    >
      <defs>
        <linearGradient id={`wb${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={offline ? "#f3f4f6" : "#f0fdf4"} />
          <stop offset="100%" stopColor={offline ? "#9ca3af" : "#a7f3d0"} />
        </linearGradient>
      </defs>
      {shadow && <ellipse className="kb-shadow" cx="60" cy="113" rx="19" ry="3.6" />}
      <g className="kb-float">
        {/* Compact 3:1 Chibi seed-pod lower body & tiny feet */}
        <rect x="46" y="100" width="10" height="8" rx="4" fill="#064e3b" />
        <rect x="64" y="100" width="10" height="8" rx="4" fill="#064e3b" />
        <rect x="43" y="81" width="34" height="21" rx="10" fill={`url(#wb${uid})`} stroke="#064e3b" strokeWidth="1.7" />
        <circle cx="60" cy="91" r="3.5" fill={leaf} />

        {/* Prominent Twin-Leaf Botanical Sprout Crown */}
        <path d="M60 30 L60 15" stroke="#064e3b" strokeWidth="3.8" strokeLinecap="round" />
        <path
          d="M60 19 C47 5, 27 5, 25 17 C27 26, 46 27, 60 19 Z"
          fill={leaf}
          stroke="#064e3b"
          strokeWidth="1.7"
          strokeLinejoin="round"
        />
        <path d="M56 18 C46 13, 35 13, 30 16" fill="none" stroke="#bbf7d0" strokeWidth="1.8" strokeLinecap="round" />
        <path
          d="M60 20 C73 7, 93 8, 95 19 C92 28, 74 28, 60 20 Z"
          fill={leaf}
          stroke="#064e3b"
          strokeWidth="1.7"
          strokeLinejoin="round"
        />
        <path d="M64 19 C74 15, 84 15, 90 18" fill="none" stroke="#bbf7d0" strokeWidth="1.8" strokeLinecap="round" />

        {/* Oversized Chibi Head */}
        <rect x="21" y="28" width="78" height="56" rx="26" fill={`url(#wb${uid})`} stroke="#064e3b" strokeWidth="1.8" />
        <ellipse cx="43" cy="37" rx="15" ry="5" fill="#ffffff" opacity="0.8" />
        <rect x="31" y="42" width="58" height="31" rx="15" fill="#07261a" />
        {!offline && (
          <>
            <ellipse cx="27" cy="64" rx="4.5" ry="2.8" fill="#f472b6" opacity="0.65" />
            <ellipse cx="93" cy="64" rx="4.5" ry="2.8" fill="#f472b6" opacity="0.65" />
          </>
        )}
        <g style={eyeGroupStyle}>
          <Eyes mood={mood} color={eye} scaleY={speakScale} cy={57.5} />
        </g>
      </g>
      <Decor mood={mood} lamp={lamp} />
    </svg>
  );
}

function Eyes({
  mood,
  color,
  scaleY,
  cy = 62,
  leftX = 47.5,
  rightX = 72.5,
}: {
  mood: BotMood;
  color: string;
  scaleY: number;
  cy?: number;
  leftX?: number;
  rightX?: number;
}) {
  if (mood === "done") {
    return (
      <g stroke={color} strokeWidth="3.6" strokeLinecap="round" fill="none">
        <path d={`M${leftX - 6} ${cy + 4} Q${leftX} ${cy - 4.5} ${leftX + 6} ${cy + 4}`} />
        <path d={`M${rightX - 6} ${cy + 4} Q${rightX} ${cy - 4.5} ${rightX + 6} ${cy + 4}`} />
      </g>
    );
  }
  if (mood === "sleeping" || mood === "offline") {
    return (
      <g stroke={color} strokeWidth="3" strokeLinecap="round" fill="none" opacity={mood === "offline" ? 0.45 : 0.75}>
        <path d={`M${leftX - 6} ${cy + 0.5} Q${leftX} ${cy + 5} ${leftX + 6} ${cy + 0.5}`} />
        <path d={`M${rightX - 6} ${cy + 0.5} Q${rightX} ${cy + 5} ${rightX + 6} ${cy + 0.5}`} />
      </g>
    );
  }
  if (mood === "error") {
    return (
      <g stroke={color} strokeWidth="3.4" strokeLinecap="round">
        <path d={`M${leftX - 4.5} ${cy - 4.5} L${leftX + 4.5} ${cy + 4.5} M${leftX + 4.5} ${cy - 4.5} L${leftX - 4.5} ${cy + 4.5}`} />
        <path d={`M${rightX - 4.5} ${cy - 4.5} L${rightX + 4.5} ${cy + 4.5} M${rightX + 4.5} ${cy - 4.5} L${rightX - 4.5} ${cy + 4.5}`} />
      </g>
    );
  }
  if (mood === "waiting_approval") {
    return (
      <g fill={color} className="kb-eye-open">
        <circle cx={leftX} cy={cy} r="6.2" />
        <circle cx={rightX} cy={cy} r="6.2" />
        <circle cx={leftX + 1.8} cy={cy - 2} r="1.8" fill="#fff" opacity="0.8" />
        <circle cx={rightX + 1.8} cy={cy - 2} r="1.8" fill="#fff" opacity="0.8" />
      </g>
    );
  }
  if (mood === "paused") {
    return (
      <g fill={color}>
        <rect x={leftX - 5.5} y={cy - 1.5} width="11" height="4" rx="2" />
        <rect x={rightX - 5.5} y={cy - 1.5} width="11" height="4" rx="2" />
      </g>
    );
  }
  const h = mood === "thinking" ? 12 : 15;
  return (
    <g className={mood === "running" ? "kb-eye-scan" : "kb-eye-open"}>
      <g style={{ transform: `scaleY(${scaleY})`, transformOrigin: "center", transition: "transform 90ms linear" }}>
        <rect x={leftX - 4.5} y={cy - h / 2} width="9" height={h} rx="4.5" fill={color} />
        <rect x={rightX - 4.5} y={cy - h / 2} width="9" height={h} rx="4.5" fill={color} />
        <rect x={leftX - 2.5} y={cy - h / 2 + 2.4} width="2.6" height="4" rx="1.3" fill="#fff" opacity="0.55" />
        <rect x={rightX - 2.5} y={cy - h / 2 + 2.4} width="2.6" height="4" rx="1.3" fill="#fff" opacity="0.55" />
      </g>
    </g>
  );
}

function Decor({ mood, lamp }: { mood: BotMood; lamp: string }) {
  if (mood === "thinking") {
    return (
      <g className="kb-think" fill={lamp}>
        <circle cx="96" cy="24" r="2.6" />
        <circle cx="104" cy="17" r="3.4" />
        <circle cx="113" cy="9" r="4.2" />
      </g>
    );
  }
  if (mood === "waiting_approval") {
    return (
      <g className="kb-alert">
        <circle cx="102" cy="18" r="10" fill={lamp} />
        <rect x="100.6" y="11" width="2.8" height="9" rx="1.4" fill="#1a1205" />
        <circle cx="102" cy="23.6" r="1.7" fill="#1a1205" />
      </g>
    );
  }
  if (mood === "sleeping") {
    return (
      <g className="kb-zzz" fill="#94a3b8" fontFamily="var(--font-ui)" fontWeight="800">
        <text x="94" y="30" fontSize="11">z</text>
        <text x="103" y="20" fontSize="14">z</text>
      </g>
    );
  }
  if (mood === "done") {
    return (
      <g className="kb-spark" fill={lamp}>
        <path d="M100 12 l2 5 5 2 -5 2 -2 5 -2 -5 -5 -2 5 -2z" />
        <path d="M16 20 l1.4 3.4 3.4 1.4 -3.4 1.4 -1.4 3.4 -1.4 -3.4 -3.4 -1.4 3.4 -1.4z" />
      </g>
    );
  }
  if (mood === "error") {
    return <path className="kb-sweat" d="M99 30 q4 6 0 9 q-4 -3 0 -9z" fill="#7dd3fc" />;
  }
  return null;
}
