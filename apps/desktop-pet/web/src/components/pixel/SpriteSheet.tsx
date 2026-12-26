import { useEffect, useState } from "react";
import { KivoBlob } from "../KivoBlob";
import { KivoBot, type BotBody, type BotMood } from "../KivoBot";
import { PixelBot } from "./PixelBot";
import { SeatedDeskBot } from "./SeatedDeskBot";
import { ACTIVITY_LABEL, type PixelActivity } from "./sprites";

const PIXEL_STATES: Array<{ act: PixelActivity; note: string; longIdle?: boolean }> = [
  { act: "idle", note: "12 帧 · 呼吸挤压 + 错峰张望" },
  { act: "typing", note: "8 帧 · 按键下压 + 屏幕映脸" },
  { act: "terminal", note: "8 帧 · 盯终端 + 输出完点头" },
  { act: "thinking", note: "8 帧 · 歪头托腮 + 三点渐亮" },
  { act: "waiting", note: "8 帧 · 弹跳感叹号 + 琥珀闪灯" },
  { act: "done", note: "10 帧 · 下蹲蓄力→起跳→落地挤压" },
  { act: "error", note: "8 帧 · 被弹震→冒烟左右摇头" },
  { act: "searching", note: "8 帧 · 身体随放大镜转向" },
  { act: "reading", note: "8 帧 · 翻页低头跟随" },
  { act: "sleeping", note: "6 帧 · 慢呼吸 + 逐字飘 Z" },
];

const AGENT_THEME_SWATCHES = [
  { name: "Codex", accent: "#10b981" },
  { name: "Antigravity", accent: "#60a5fa" },
  { name: "Claude Code", accent: "#fb923c" },
  { name: "DeepSeek Harness", accent: "#38bdf8" },
  { name: "WorkBuddy", accent: "#4ade80" },
  { name: "未来新 Agent", accent: "#c084fc" },
];

const BODY_SKINS: Array<{ id: BotBody; name: string }> = [
  { id: "pearl", name: "珍珠白" },
  { id: "obsidian", name: "曜石黑" },
  { id: "mint", name: "薄荷青" },
  { id: "sakura", name: "樱花粉" },
];

const VECTOR_STATES: Array<{ mood: BotMood; label: string }> = [
  { mood: "idle", label: "待命" },
  { mood: "running", label: "执行中" },
  { mood: "thinking", label: "思考歪头" },
  { mood: "waiting_approval", label: "等审批" },
  { mood: "done", label: "完成起跳" },
  { mood: "error", label: "出错抖动" },
];

const SEATED_STATES: Array<{ act: PixelActivity; label: string; note: string }> = [
  { act: "idle", label: "待命", note: "8 帧 · 喝咖啡 + 转椅" },
  { act: "typing", label: "写代码", note: "8 帧 · 屏幕光映脸" },
  { act: "terminal", label: "跑命令", note: "8 帧 · 输出完点头" },
  { act: "thinking", label: "思考中", note: "8 帧 · 后仰歪头三点" },
  { act: "done", label: "完成啦", note: "8 帧 · 转椅一圈欢呼" },
  { act: "error", label: "出错了", note: "8 帧 · 双手抱头摇晃" },
];

/** Round-3 Unified Robot Appearance & Motion Before/After Studio (#/sprites). */
export function SpriteSheet() {
  const [light, setLight] = useState(
    () => new URLSearchParams(window.location.hash.split("?")[1] || "").get("theme") === "light",
  );
  const [demoAct, setDemoAct] = useState<PixelActivity>("idle");

  useEffect(() => {
    const syncTheme = () => {
      setLight(new URLSearchParams(window.location.hash.split("?")[1] || "").get("theme") === "light");
    };
    window.addEventListener("hashchange", syncTheme);
    return () => window.removeEventListener("hashchange", syncTheme);
  }, []);

  const bg = light ? "#f4f6fa" : "#0b0f18";
  const benchParams = new URLSearchParams(window.location.hash.split("?")[1] || "");
  const bench = benchParams.get("bench");
  if (bench === "v1" || bench === "v2") {
    // Perf harness for the S3 "20 bots on screen" CPU check: #/sprites?bench=v2&n=20&style=pixel|vector|seated
    const n = Math.min(60, Math.max(1, Number(benchParams.get("n") || 20)));
    const style = benchParams.get("style") || "pixel";
    const acts: PixelActivity[] = ["idle", "typing", "terminal", "thinking", "waiting", "done", "error", "searching", "reading", "sleeping"];
    const moods: BotMood[] = ["idle", "running", "thinking", "waiting_approval", "done", "error"];
    if (style === "stage") {
      // Large single-subject stage for recording the motion GIF: same activity across all three robot suites.
      const stageActs: PixelActivity[] = ["idle", "typing", "thinking", "waiting", "done", "error"];
      const moodOf: Record<string, BotMood> = { idle: "idle", typing: "running", thinking: "thinking", waiting: "waiting_approval", done: "done", error: "error" };
      return (
        <div data-bench={`${bench}-stage`} style={{ padding: 18, background: bg, color: light ? "#0f172a" : "#f1f5f9", fontFamily: "var(--font-ui)" }}>
          <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
            {stageActs.map((a) => (
              <button key={a} type="button" className="btn sm" aria-pressed={demoAct === a} onClick={() => setDemoAct(a)}>
                {ACTIVITY_LABEL[a]}
              </button>
            ))}
            <span style={{ marginLeft: 12, fontSize: 13, color: light ? "#475569" : "#94a3b8", alignSelf: "center" }}>当前：{ACTIVITY_LABEL[demoAct]}</span>
          </div>
          <div data-stage-row style={{ display: "flex", alignItems: "flex-end", gap: 36 }}>
            <PixelBot activity={demoAct} size={192} accent="#60a5fa" variant={bench} seed="stage" />
            <KivoBot mood={moodOf[demoAct] ?? "idle"} size={150} accent="#60a5fa" variant={bench} />
            <SeatedDeskBot activity={demoAct} seatIndex={0} width={264} variant={bench} seed="stage" />
          </div>
        </div>
      );
    }
    return (
      <div data-bench={`${bench}-${style}-${n}`} style={{ display: "flex", flexWrap: "wrap", gap: 8, padding: 12, background: bg }}>
        {Array.from({ length: n }, (_, i) =>
          style === "vector" ? (
            <KivoBot key={i} mood={moods[i % moods.length]} size={64} accent="#60a5fa" variant={bench} shadow={false} />
          ) : style === "seated" ? (
            <SeatedDeskBot key={i} activity={acts[i % acts.length]} seatIndex={i} width={120} variant={bench} seed={`b${i}`} />
          ) : (
            <PixelBot key={i} activity={acts[i % acts.length]} size={64} accent="#60a5fa" variant={bench} seed={`b${i}`} />
          ),
        )}
      </div>
    );
  }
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
        padding: "20px 26px 34px",
        background: bg,
        color: text0,
        fontFamily: "var(--font-ui)",
      }}
    >
      <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14, gap: 16 }}>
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
            <KivoBlob mood="running" size={38} shadow={false} />
            <div>
              <div style={{ fontSize: 11.5, fontWeight: 800 }}>主形象 Kivo · 锁定 v1</div>
              <div style={{ fontSize: 10.5, color: text2 }}>原版纯净团子不变</div>
            </div>
          </div>
          <div>
            <h1 style={{ margin: 0, fontSize: 19.5, fontWeight: 800 }}>
              Kivo v0.8.4 · 共用机器人统一外观与逐帧过渡动作新旧对照（旧版 v1 vs 新版 v2）
            </h1>
            <div style={{ fontSize: 12, color: text2, marginTop: 3 }}>
              所有 Agent 共用同一套匀称修长机器人（1.4:1 头身比 + 三阶明暗 + 选择性描边 + 面罩斜向反光 + 天线光晕），仅通过主题色（耳朵/眼睛/胸灯）自动适配任意新 Agent。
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

      {/* Suite 1: Pixel Robot States (v1 vs v2) */}
      <section style={{ background: cardBg, border: `1px solid ${border}`, borderRadius: 14, padding: "13px 16px", marginBottom: 14 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
          <div style={{ fontWeight: 800, fontSize: 14 }}>
            一、像素版共用机器人 · 10 态外观与动作对照（左 旧版 v1 · 右 新版 v2）
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11.5, color: text2 }}>
            <span>3 帧平滑状态过渡实测：</span>
            {(["idle", "typing", "thinking", "done", "error"] as PixelActivity[]).map((a) => (
              <button
                key={a}
                type="button"
                data-demo-act={a}
                onClick={() => setDemoAct(a)}
                style={{
                  padding: "2px 8px",
                  borderRadius: 6,
                  border: `1px solid ${demoAct === a ? "#60a5fa" : border}`,
                  background: demoAct === a ? v2Bg : subBg,
                  color: text0,
                  fontSize: 11,
                  cursor: "pointer",
                }}
              >
                {ACTIVITY_LABEL[a]}
              </button>
            ))}
            <PixelBot activity={demoAct} size={32} accent="#60a5fa" variant="v2" light={light} />
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 9 }}>
          {PIXEL_STATES.map((item) => (
            <div
              key={item.act}
              style={{
                background: subBg,
                border: `1px solid ${border}`,
                borderRadius: 10,
                padding: "8px 10px",
                display: "grid",
                gap: 6,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                <strong style={{ fontSize: 12.5 }}>{ACTIVITY_LABEL[item.act]}</strong>
                <span style={{ fontSize: 10.2, color: text2 }}>{item.note}</span>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    background: cardBg,
                    border: `1px solid ${border}`,
                    borderRadius: 8,
                    padding: "4px 0",
                  }}
                >
                  <PixelBot activity={item.act} size={64} accent="#60a5fa" variant="v1" light={light} />
                  <span style={{ fontSize: 10, color: text2 }}>旧版 v1</span>
                </div>
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    background: v2Bg,
                    border: `1px solid ${v2Border}`,
                    borderRadius: 8,
                    padding: "4px 0",
                  }}
                >
                  <PixelBot activity={item.act} size={64} accent="#60a5fa" variant="v2" light={light} />
                  <span style={{ fontSize: 10, fontWeight: 700, color: light ? "#1d4ed8" : "#93c5fd" }}>新版 v2</span>
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* Micro-scale 16/24/32px + 4 Body Skins + Auto-Accent Adaptation Strip */}
        <div
          style={{
            marginTop: 10,
            paddingTop: 10,
            borderTop: `1px solid ${border}`,
            display: "grid",
            gridTemplateColumns: "1fr 1.15fr 1.35fr",
            gap: 12,
            alignItems: "center",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10, background: subBg, padding: "7px 12px", borderRadius: 10, border: `1px solid ${border}` }}>
            <div>
              <div style={{ fontSize: 12, fontWeight: 700 }}>16 / 24 / 32px 侧栏微缩帧</div>
              <div style={{ fontSize: 10.5, color: text2 }}>小尺寸自动去面板杂线防糊</div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginLeft: "auto" }}>
              <span style={{ fontSize: 10.5, color: text2 }}>v1:</span>
              <PixelBot activity="typing" size={32} accent="#10b981" variant="v1" light={light} />
              <span style={{ fontSize: 10.5, color: text2 }}>→ v2:</span>
              <PixelBot activity="typing" size={16} accent="#10b981" variant="v2" light={light} />
              <PixelBot activity="typing" size={24} accent="#10b981" variant="v2" light={light} />
              <PixelBot activity="typing" size={32} accent="#10b981" variant="v2" light={light} />
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 10, background: subBg, padding: "7px 12px", borderRadius: 10, border: `1px solid ${border}` }}>
            <div>
              <div style={{ fontSize: 12, fontWeight: 700 }}>4 种三阶明暗机身配色</div>
              <div style={{ fontSize: 10.5, color: text2 }}>深浅主题均已校准对比度</div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginLeft: "auto" }}>
              {BODY_SKINS.map((b) => (
                <div key={b.id} style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
                  <PixelBot activity="idle" size={32} body={b.id} accent="#60a5fa" variant="v2" light={light} />
                  <span style={{ fontSize: 9.5, color: text2 }}>{b.name}</span>
                </div>
              ))}
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8, background: subBg, padding: "7px 12px", borderRadius: 10, border: `1px solid ${border}` }}>
            <div>
              <div style={{ fontSize: 12, fontWeight: 700 }}>主题色零成本适配各 Agent</div>
              <div style={{ fontSize: 10.5, color: text2 }}>耳朵 + 眼睛 + 胸灯三处联动</div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 7, marginLeft: "auto" }}>
              {AGENT_THEME_SWATCHES.map((ag) => (
                <div key={ag.name} style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
                  <PixelBot activity="idle" size={32} accent={ag.accent} variant="v2" light={light} seed={ag.name} />
                  <span style={{ fontSize: 9.2, color: text2 }}>{ag.name.split(" ")[0]}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Suite 2 & Suite 3 */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1.15fr", gap: 14 }}>
        {/* Suite 2: Vector Robot (KivoBot v1 vs v2) */}
        <section style={{ background: cardBg, border: `1px solid ${border}`, borderRadius: 14, padding: "13px 16px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
            <div style={{ fontWeight: 800, fontSize: 14 }}>
              二、矢量版共用机器人（旧版 v1 无机身 vs 新版 v2 统一 1.4:1 修长机身）
            </div>
            <span style={{ fontSize: 11, color: text2 }}>无高斯模糊滤镜 · 纯 CSS 关键帧</span>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 9 }}>
            {VECTOR_STATES.map((st) => (
              <div
                key={st.mood}
                style={{
                  background: subBg,
                  border: `1px solid ${border}`,
                  borderRadius: 10,
                  padding: "8px",
                  display: "grid",
                  gap: 6,
                }}
              >
                <strong style={{ fontSize: 12 }}>{st.label}</strong>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                  <div style={{ display: "flex", flexDirection: "column", alignItems: "center", background: cardBg, border: `1px solid ${border}`, borderRadius: 8, padding: "4px 0" }}>
                    <KivoBot mood={st.mood} size={56} accent="#60a5fa" variant="v1" shadow={false} />
                    <span style={{ fontSize: 10, color: text2 }}>旧版 v1</span>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", alignItems: "center", background: v2Bg, border: `1px solid ${v2Border}`, borderRadius: 8, padding: "4px 0" }}>
                    <KivoBot mood={st.mood} size={56} accent="#60a5fa" variant="v2" shadow={false} />
                    <span style={{ fontSize: 10, fontWeight: 700, color: light ? "#1d4ed8" : "#93c5fd" }}>新版 v2</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Suite 3: Subagent Office Seated Workstation (SeatedDeskBot v1 vs v2) */}
        <section style={{ background: cardBg, border: `1px solid ${border}`, borderRadius: 14, padding: "13px 16px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
            <div style={{ fontWeight: 800, fontSize: 14 }}>
              三、子代理办公区坐姿工位（旧版 v1 4 帧 vs 新版 v2 8 帧丰富小动作）
            </div>
            <span style={{ fontSize: 11, color: text2 }}>统一头部面罩 + 胸前工号牌 + 屏幕映脸</span>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 9 }}>
            {SEATED_STATES.map((st, idx) => (
              <div
                key={st.act}
                style={{
                  background: subBg,
                  border: `1px solid ${border}`,
                  borderRadius: 10,
                  padding: "8px",
                  display: "grid",
                  gap: 6,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                  <strong style={{ fontSize: 12 }}>{st.label}</strong>
                  <span style={{ fontSize: 9.8, color: text2 }}>{st.note}</span>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                  <div style={{ display: "flex", flexDirection: "column", alignItems: "center", background: cardBg, border: `1px solid ${border}`, borderRadius: 8, padding: "4px 2px" }}>
                    <SeatedDeskBot activity={st.act} accent="#60a5fa" seatIndex={idx} width={104} variant="v1" light={light} />
                    <span style={{ fontSize: 10, color: text2 }}>v1 (4帧)</span>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", alignItems: "center", background: v2Bg, border: `1px solid ${v2Border}`, borderRadius: 8, padding: "4px 2px" }}>
                    <SeatedDeskBot activity={st.act} accent="#60a5fa" seatIndex={0} width={104} variant="v2" light={light} />
                    <span style={{ fontSize: 10, fontWeight: 700, color: light ? "#1d4ed8" : "#93c5fd" }}>v2 (8帧)</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
