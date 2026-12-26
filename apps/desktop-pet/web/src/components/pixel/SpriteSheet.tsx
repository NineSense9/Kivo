import { useEffect, useState } from "react";
import { KivoBlob } from "../KivoBlob";
import type { BotMood } from "../KivoBot";
import { PixelBot } from "./PixelBot";
import { ACTIVITY_LABEL, type PixelActivity } from "./sprites";

const KIVO_COMPARE_STATES: Array<{ mood: BotMood; label: string; amp?: number }> = [
  { mood: "idle", label: "日常待命" },
  { mood: "running", label: "专注执行" },
  { mood: "thinking", label: "深度思考" },
  { mood: "listening", label: "倾听语音" },
  { mood: "speaking", label: "语音播报", amp: 0.72 },
  { mood: "waiting_approval", label: "等待拍板" },
  { mood: "done", label: "圆满完成" },
  { mood: "error", label: "异常提醒" },
  { mood: "sleeping", label: "静息休眠" },
  { mood: "paused", label: "任务挂起" },
];

const AGENT_COMPARE: Array<{ type: string; name: string; trait: string; accent: string }> = [
  { type: "codex", name: "Codex", trait: "极客监听耳机 · 翡翠终端核", accent: "#10b981" },
  { type: "antigravity", name: "Antigravity", trait: "宇航护目冠 · 双肩微推进鳍 + 环绕星光", accent: "#60a5fa" },
  { type: "claude-code", name: "Claude Code", trait: "暖橙针织围巾 · 流苏垂摆", accent: "#fb923c" },
  { type: "dsh", name: "DeepSeek Harness", trait: "深海潜航耳翼 · 护目镜横梁", accent: "#38bdf8" },
  { type: "workbuddy", name: "WorkBuddy", trait: "双叶萌芽天线 · 元气腮红", accent: "#4ade80" },
];

const PIXEL_STATES: PixelActivity[] = ["idle", "typing", "terminal", "thinking", "done", "error"];

/** Visual Before/After Comparison Studio (#/sprites): side-by-side v1 (Current) vs v2 (Refined). */
export function SpriteSheet() {
  const [light, setLight] = useState(() => new URLSearchParams(window.location.hash.split("?")[1] || "").get("theme") === "light");

  useEffect(() => {
    const syncTheme = () => {
      setLight(new URLSearchParams(window.location.hash.split("?")[1] || "").get("theme") === "light");
    };
    window.addEventListener("hashchange", syncTheme);
    return () => window.removeEventListener("hashchange", syncTheme);
  }, []);

  const bg = light ? "#f4f6fa" : "#0d111a";
  const cardBg = light ? "#ffffff" : "#151b28";
  const subBg = light ? "#eef2f8" : "#0f1420";
  const v2Bg = light ? "#eaf2ff" : "rgba(59, 130, 246, 0.1)";
  const border = light ? "#d8e1ee" : "rgba(148, 163, 184, 0.16)";
  const v2Border = light ? "#93c5fd" : "rgba(96, 165, 250, 0.42)";
  const text0 = light ? "#0f172a" : "#f1f5f9";
  const text2 = light ? "#475569" : "#94a3b8";

  return (
    <div
      style={{
        minHeight: "100vh",
        overflow: "auto",
        padding: "22px 28px 36px",
        background: bg,
        color: text0,
        fontFamily: "var(--font-ui)",
      }}
    >
      <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 18 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 21, fontWeight: 800 }}>
            Kivo v0.8.4 · 矢量主形象与 Agent 像素小机器人新旧对照预览
          </h1>
          <div style={{ fontSize: 12.5, color: text2, marginTop: 4 }}>
            左为现行版（v1），右为精修候选版（v2：立体柔光轮廓 + 12 态独立微表情 + 5 大 Agent 专属配件与屏幕荧光映脸）。确认风格后再切换全站默认。
          </div>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button
            type="button"
            onClick={() => setLight(false)}
            style={{
              padding: "6px 13px",
              borderRadius: 8,
              border: `1px solid ${!light ? "#60a5fa" : border}`,
              background: !light ? "rgba(59,130,246,0.2)" : cardBg,
              color: text0,
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            深色底板对照
          </button>
          <button
            type="button"
            onClick={() => setLight(true)}
            style={{
              padding: "6px 13px",
              borderRadius: 8,
              border: `1px solid ${light ? "#2563eb" : border}`,
              background: light ? "#dbeafe" : cardBg,
              color: text0,
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            浅色底板对照
          </button>
        </div>
      </header>

      {/* Section 1: Vector Kivo v1 vs v2 */}
      <section
        style={{
          background: cardBg,
          border: `1px solid ${border}`,
          borderRadius: 14,
          padding: "16px 18px",
          marginBottom: 18,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
          <strong style={{ fontSize: 14.5 }}>一、矢量主形象 Kivo · 10 态微表情与体积光对照（左 v1 现行 · 右 v2 精修）</strong>
          <div style={{ display: "flex", alignItems: "center", gap: 14, fontSize: 12, color: text2 }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              34px 侧栏微缩态：
              <KivoBlob mood="running" size={34} variant="v1" shadow={false} />
              <span>→</span>
              <KivoBlob mood="running" size={34} variant="v2" shadow={false} />
            </span>
          </div>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(5, minmax(0, 1fr))", gap: 10 }}>
          {KIVO_COMPARE_STATES.map((item) => (
            <div
              key={item.mood}
              style={{
                border: `1px solid ${border}`,
                borderRadius: 11,
                padding: "10px 10px 8px",
                background: subBg,
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6, display: "flex", justifyContent: "space-between" }}>
                <span>{item.label}</span>
                <code style={{ fontSize: 10.5, color: text2 }}>{item.mood}</code>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, alignItems: "center" }}>
                <div style={{ textAlign: "center", padding: "4px 0", borderRadius: 8 }}>
                  <KivoBlob mood={item.mood} size={74} amplitude={item.amp} variant="v1" shadow={false} />
                  <div style={{ fontSize: 10.5, color: text2 }}>v1 现行</div>
                </div>
                <div
                  style={{
                    textAlign: "center",
                    padding: "4px 0",
                    borderRadius: 8,
                    background: v2Bg,
                    border: `1px solid ${v2Border}`,
                  }}
                >
                  <KivoBlob mood={item.mood} size={74} amplitude={item.amp} variant="v2" shadow={false} />
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: light ? "#1d4ed8" : "#93c5fd" }}>v2 精修</div>
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Section 2: 5 Agent Pixel Robots v1 vs v2 */}
      <section
        style={{
          background: cardBg,
          border: `1px solid ${border}`,
          borderRadius: 14,
          padding: "16px 18px",
        }}
      >
        <div style={{ fontSize: 14.5, fontWeight: 700, marginBottom: 12 }}>
          二、5 大 Coding Agent 像素小机器人 · 12 色调色板与专属配件对照（每格左 v1 通用 · 右 v2 专属精绘）
        </div>
        <div style={{ display: "grid", gap: 10 }}>
          {AGENT_COMPARE.map((ag) => (
            <div
              key={ag.type}
              style={{
                display: "grid",
                gridTemplateColumns: "195px repeat(6, minmax(0, 1fr))",
                gap: 8,
                alignItems: "center",
                padding: "8px 10px",
                borderRadius: 11,
                border: `1px solid ${border}`,
                background: subBg,
              }}
            >
              <div>
                <div style={{ fontWeight: 800, fontSize: 13.5, display: "flex", alignItems: "center", gap: 6 }}>
                  <span style={{ width: 9, height: 9, borderRadius: 99, background: ag.accent, display: "inline-block" }} />
                  {ag.name}
                </div>
                <div style={{ fontSize: 11.2, color: text2, marginTop: 3, lineHeight: 1.4 }}>{ag.trait}</div>
                <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 6, fontSize: 10.5, color: text2 }}>
                  <span>侧栏 32px:</span>
                  <PixelBot activity="typing" size={32} accent={ag.accent} variant="v1" />
                  <span>→</span>
                  <PixelBot activity="typing" size={32} accent={ag.accent} variant="v2" agentType={ag.type} />
                </div>
              </div>
              {PIXEL_STATES.map((act) => (
                <div
                  key={act}
                  style={{
                    display: "grid",
                    gridTemplateColumns: "1fr 1fr",
                    gap: 4,
                    alignItems: "center",
                    padding: "5px 6px",
                    borderRadius: 9,
                    background: cardBg,
                    border: `1px solid ${border}`,
                  }}
                >
                  <div style={{ textAlign: "center" }}>
                    <PixelBot activity={act} size={64} accent={ag.accent} variant="v1" />
                    <div style={{ fontSize: 10, color: text2 }}>{ACTIVITY_LABEL[act]}·v1</div>
                  </div>
                  <div
                    style={{
                      textAlign: "center",
                      borderRadius: 7,
                      background: v2Bg,
                      border: `1px solid ${v2Border}`,
                      paddingBottom: 1,
                    }}
                  >
                    <PixelBot activity={act} size={64} accent={ag.accent} variant="v2" agentType={ag.type} />
                    <div style={{ fontSize: 10, fontWeight: 700, color: light ? "#1d4ed8" : "#93c5fd" }}>v2</div>
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
