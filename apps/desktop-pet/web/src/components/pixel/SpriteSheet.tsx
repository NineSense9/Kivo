import { pixelFrames, ACTIVITY_LABEL, type PixelActivity } from "./sprites";

const ALL: PixelActivity[] = ["idle", "typing", "terminal", "searching", "reading", "operating", "thinking", "chatting", "waiting", "done", "error", "talking", "listening", "sleeping", "paused", "offline"];

/** Dev view (#/sprites): every frame of every animation, laid out statically. */
export function SpriteSheet() {
  return (
    <div style={{ height: "100vh", overflow: "auto", padding: 20, background: "#10141c", color: "#c5ccd9", fontFamily: "var(--font-ui)" }}>
      {ALL.map((a) => {
        const set = pixelFrames(a, "pearl", a === "typing" ? "#b49cff" : a === "terminal" ? "#6b93ff" : "#67e8f9");
        return (
          <div key={a} style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
            <div style={{ width: 90, fontWeight: 700, fontSize: 12 }}>
              {ACTIVITY_LABEL[a]}
              <div style={{ color: "#5f697c", fontWeight: 500 }}>{set.fps}fps · {set.frames.length}f</div>
            </div>
            {set.frames.map((frame, i) => (
              <svg key={i} width={64} height={64} viewBox="0 0 32 32" shapeRendering="crispEdges" style={{ background: "#171d29", borderRadius: 6 }}>
                {frame.map((p) => (
                  <path key={p.c} d={p.d} fill={p.c} />
                ))}
              </svg>
            ))}
          </div>
        );
      })}
    </div>
  );
}
