import { useEffect, useState } from "react";
import { KivoBlob } from "../KivoBlob";
import { KivoBot, type BotMood } from "../KivoBot";
import { PixelBot } from "./PixelBot";
import { SeatedDeskBot } from "./SeatedDeskBot";
import { ACTIVITY_LABEL, type PixelActivity } from "./sprites";

const AGENT_COMPARE: Array<{ type: string; name: string; trait: string; accent: string }> = [
  { type: "codex", name: "Codex", trait: "方形 CRT 终端屏头 · 宽边监听耳机 · 滚动代码脸", accent: "#10b981" },
  { type: "antigravity", name: "Antigravity", trait: "圆形玻璃鱼缸宇航盔 · 无腿等离子喷焰悬浮", accent: "#60a5fa" },
  { type: "claude-code", name: "Claude Code", trait: "低重心宽圆奶油糯米团 · 摆动陶土橙针织围巾", accent: "#fb923c" },
  { type: "dsh", name: "DeepSeek Harness", trait: "背鳍深海潜水钟 · 铆钉圆形舷窗 + 上浮气泡", accent: "#38bdf8" },
  { type: "workbuddy", name: "WorkBuddy", trait: "3:1 大头小身 Q 版 · 头顶双叶摇摆嫩芽", accent: "#4ade80" },
];

const PIXEL_STATES: PixelActivity[] = ["idle", "typing", "terminal", "thinking", "done", "error"];
const VECTOR_STATES: Array<{ mood: BotMood; label: string }> = [
  { mood: "idle", label: "待命" },
  { mood: "running", label: "执行中" },
  { mood: "thinking", label: "思考中" },
  { mood: "done", label: "完成" },
];

/** Visual Before/After Comparison Studio (#/sprites): 3 Agent Suites (Pixel, Vector, Subagent Office) v1 vs v2. */
export function SpriteSheet() {
  const [light, setLight] = useState(() => new URLSearchParams(window.location.hash.split("?")[1] || "").get("theme") === "light");

  useEffect(() => {
    const syncTheme = () => {
      setLight(new URLSearchParams(window.location.hash.split("?")[1] || "").get("theme") === "light");
    };
    window.addEventListener("hashchange", syncTheme);
    return () => window.removeEventListener("hashchange", syncTheme);
  }, []);

  const bg = light ? "#f4f6fa" : "#0b0f18";
  const cardBg = light ? "#ffffff" : "#131926";
  const subBg = light ? "#eef2f8" : "#0e1320";
  const v2Bg = light ? "#eaf2ff" : "rgba(59, 130, 246, 0.11)";
  const border = light ? "#d8e1ee" : "rgba(148, 163, 184, 0.16)";
  const v2Border = light ? "#93c5fd" : "rgba(96, 165, 250, 0.44)";
  const text0 = light ? "#0f172a" : "#f1f5f9";
  const text2 = light ? "#475569" : "#94a3b8";

  return (
    <div
      style={{
        minHeight: "100vh",
        overflow: "auto",
        padding: "20px 26px 36px",
        background: bg,
        color: text0,
        fontFamily: "var(--font-ui)",
      }}
    >
      <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16, gap: 16 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              padding: "6px 12px 6px 8px",
              borderRadius: 12,
              background: cardBg,
              border: `1px solid ${border}`,
            }}
          >
            <KivoBlob mood="running" size={40} shadow={false} />
            <div>
              <div style={{ fontSize: 11.5, fontWeight: 800 }}>主形象 Kivo · 锁定 v1</div>
              <div style={{ fontSize: 10.5, color: text2 }}>保持原版纯净白团子</div>
            </div>
          </div>
          <div>
            <h1 style={{ margin: 0, fontSize: 20, fontWeight: 800 }}>
              5 大 Agent 三套形象轮廓重绘新旧对照（像素版 · 矢量版 · 子代理办公工位）
            </h1>
            <div style={{ fontSize: 12, color: text2, marginTop: 3 }}>
              按头型与剪影轮廓彻底区分（任意两造型剪影像素差异 &gt; 35%，16px 缩略图仍可一眼认出；零商标图形）。确认满意后再切换全站默认。
            </div>
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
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

      {/* Suite 1: Pixel Bots + 16 / 24 / 32px Micro-Scale Recognition Strip */}
      <section style={{ background: cardBg, border: `1px solid ${border}`, borderRadius: 14, padding: "14px 18px", marginBottom: 16 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
          <div style={{ fontWeight: 800, fontSize: 14.5 }}>
            一、像素版 Agent 小机器人（左 v1 通用模板 · 右 v2 独立轮廓重绘，含 16 / 24 / 32px 微缩辨识度实测）
          </div>
          <span style={{ fontSize: 11.5, color: text2 }}>用于默认侧栏、工作室总览工位与任务审批卡片</span>
        </div>
        <div style={{ display: "grid", gap: 9 }}>
          {AGENT_COMPARE.map((ag) => (
            <div
              key={ag.type}
              style={{
                display: "grid",
                gridTemplateColumns: "242px repeat(6, 1fr)",
                gap: 8,
                alignItems: "center",
                background: subBg,
                border: `1px solid ${border}`,
                borderRadius: 11,
                padding: "8px 12px",
              }}
            >
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                  <span style={{ width: 9, height: 9, borderRadius: "50%", background: ag.accent, display: "inline-block" }} />
                  <strong style={{ fontSize: 13.5 }}>{ag.name}</strong>
                </div>
                <div style={{ fontSize: 11, color: text2, marginTop: 2, lineHeight: 1.35 }}>{ag.trait}</div>
                <div style={{ display: "flex", alignItems: "center", gap: 7, marginTop: 6 }}>
                  <span style={{ fontSize: 10.5, color: text2 }}>v1 32:</span>
                  <PixelBot activity="idle" size={32} accent={ag.accent} variant="v1" />
                  <span style={{ fontSize: 10.5, color: text2 }}>→ v2 16/24/32:</span>
                  <PixelBot activity="idle" size={16} accent={ag.accent} variant="v2" agentType={ag.type} />
                  <PixelBot activity="idle" size={24} accent={ag.accent} variant="v2" agentType={ag.type} />
                  <PixelBot activity="idle" size={32} accent={ag.accent} variant="v2" agentType={ag.type} />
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
                    padding: "4px 5px",
                    borderRadius: 9,
                    border: `1px solid ${border}`,
                    background: cardBg,
                  }}
                >
                  <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
                    <PixelBot activity={act} size={64} accent={ag.accent} variant="v1" />
                    <span style={{ fontSize: 10, color: text2 }}>{ACTIVITY_LABEL[act]}·v1</span>
                  </div>
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      background: v2Bg,
                      border: `1px solid ${v2Border}`,
                      borderRadius: 7,
                      padding: "2px 0",
                    }}
                  >
                    <PixelBot activity={act} size={64} accent={ag.accent} variant="v2" agentType={ag.type} />
                    <span style={{ fontSize: 10, fontWeight: 700, color: light ? "#1d4ed8" : "#93c5fd" }}>v2</span>
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      </section>

      {/* Suite 2 & Suite 3 side-by-side or stacked cleanly */}
      <div style={{ display: "grid", gridTemplateColumns: "1.12fr 1fr", gap: 16 }}>
        {/* Suite 2: Vector Agent Bots (KivoBot v1 vs v2) */}
        <section style={{ background: cardBg, border: `1px solid ${border}`, borderRadius: 14, padding: "14px 18px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
            <div style={{ fontWeight: 800, fontSize: 14.5 }}>
              二、矢量版 Agent 机器人（设置切为「矢量」时显示 · v1 vs v2）
            </div>
            <span style={{ fontSize: 11, color: text2 }}>KivoBot.tsx · 5 套独立 SVG 几何结构</span>
          </div>
          <div style={{ display: "grid", gap: 8 }}>
            {AGENT_COMPARE.map((ag) => (
              <div
                key={ag.type}
                style={{
                  display: "grid",
                  gridTemplateColumns: "126px 82px repeat(4, 1fr)",
                  gap: 6,
                  alignItems: "center",
                  background: subBg,
                  border: `1px solid ${border}`,
                  borderRadius: 10,
                  padding: "6px 10px",
                }}
              >
                <div>
                  <strong style={{ fontSize: 12.5 }}>{ag.name}</strong>
                  <div style={{ fontSize: 10.5, color: text2, marginTop: 2 }}>矢量轮廓对齐像素版</div>
                </div>
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    padding: "4px 2px",
                    borderRadius: 8,
                    background: cardBg,
                    border: `1px solid ${border}`,
                  }}
                >
                  <KivoBot mood="running" size={50} accent={ag.accent} variant="v1" shadow={false} />
                  <span style={{ fontSize: 10, color: text2 }}>v1 现行</span>
                </div>
                {VECTOR_STATES.map((st) => (
                  <div
                    key={st.mood}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      padding: "4px 2px",
                      borderRadius: 8,
                      background: v2Bg,
                      border: `1px solid ${v2Border}`,
                    }}
                  >
                    <KivoBot mood={st.mood} size={50} accent={ag.accent} variant="v2" agentType={ag.type} shadow={false} />
                    <span style={{ fontSize: 10, fontWeight: 700, color: light ? "#1d4ed8" : "#93c5fd" }}>
                      v2·{st.label}
                    </span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </section>

        {/* Suite 3: Subagent Office Seated Workstations (SeatedDeskBot v1 vs v2) */}
        <section style={{ background: cardBg, border: `1px solid ${border}`, borderRadius: 14, padding: "14px 18px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
            <div style={{ fontWeight: 800, fontSize: 14.5 }}>
              三、子代理办公区坐姿工位（v1 通用工位 vs v2 专属坐姿与深浅家具）
            </div>
            <span style={{ fontSize: 11, color: text2 }}>SeatedDeskBot.tsx · 胸牌 + 屏幕映脸</span>
          </div>
          <div style={{ display: "grid", gap: 8 }}>
            {AGENT_COMPARE.map((ag, idx) => (
              <div
                key={ag.type}
                style={{
                  display: "grid",
                  gridTemplateColumns: "118px 1fr 1fr 1fr",
                  gap: 8,
                  alignItems: "center",
                  background: subBg,
                  border: `1px solid ${border}`,
                  borderRadius: 10,
                  padding: "6px 10px",
                }}
              >
                <div>
                  <strong style={{ fontSize: 12.5 }}>{ag.name}</strong>
                  <div style={{ fontSize: 10.5, color: text2, marginTop: 2 }}>
                    {ag.type === "antigravity"
                      ? "磁悬浮座垫 + 鱼缸盔"
                      : ag.type === "codex"
                        ? "CRT 屏头 + 监听耳机"
                        : ag.type === "claude-code"
                          ? "糯米团 + 椅背垂巾"
                          : ag.type === "dsh"
                            ? "潜水舷窗 + 冒气泡"
                            : "双叶嫩芽 + 增高坐垫"}
                  </div>
                </div>
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    background: cardBg,
                    border: `1px solid ${border}`,
                    borderRadius: 8,
                    padding: "3px 4px",
                  }}
                >
                  <SeatedDeskBot activity="typing" accent={ag.accent} seatIndex={idx} width={116} variant="v1" light={light} />
                  <span style={{ fontSize: 10, color: text2 }}>v1 写代码</span>
                </div>
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    background: v2Bg,
                    border: `1px solid ${v2Border}`,
                    borderRadius: 8,
                    padding: "3px 4px",
                  }}
                >
                  <SeatedDeskBot
                    activity="typing"
                    accent={ag.accent}
                    seatIndex={idx}
                    width={116}
                    variant="v2"
                    agentType={ag.type}
                    light={light}
                  />
                  <span style={{ fontSize: 10, fontWeight: 700, color: light ? "#1d4ed8" : "#93c5fd" }}>v2 写代码</span>
                </div>
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    background: v2Bg,
                    border: `1px solid ${v2Border}`,
                    borderRadius: 8,
                    padding: "3px 4px",
                  }}
                >
                  <SeatedDeskBot
                    activity="thinking"
                    accent={ag.accent}
                    seatIndex={idx}
                    width={116}
                    variant="v2"
                    agentType={ag.type}
                    light={light}
                  />
                  <span style={{ fontSize: 10, fontWeight: 700, color: light ? "#1d4ed8" : "#93c5fd" }}>v2 思考中</span>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
