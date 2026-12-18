import { useEffect, useState } from "react";
import { ExternalLink, Laptop, Link2, Palette, SlidersHorizontal, Sparkles, Users } from "lucide-react";
import { type BotBody, type BotMood } from "../components/KivoBot";
import { AgentManagerList } from "../components/AgentManager";
import { KivoBlob } from "../components/KivoBlob";
import { PixelBot } from "../components/pixel/PixelBot";
import { ACTIVITY_LABEL, type PixelActivity } from "../components/pixel/sprites";
import { SubagentOffice } from "../components/SubagentOffice";
import { Switch } from "../components/ui";
import { AGENT_ORDER, agentMeta } from "../lib/agents";
import { desktop } from "../lib/desktop";
import { useKivo } from "../lib/store";
import type { SubagentSnapshot } from "../lib/types";

const PREVIEW_SUBS: SubagentSnapshot[] = [
  { id: "p-1", role: "前端重构", type: "self", state: "running", task: "编辑 AgentDetail.tsx", currentTool: "edit_file", startedAt: new Date(Date.now() - 95_000).toISOString() },
  { id: "p-2", role: "单测验证", type: "self", state: "running", task: "npm test -- --run", currentTool: "run_command", startedAt: new Date(Date.now() - 62_000).toISOString() },
  { id: "p-3", role: "界面巡检", type: "browser", state: "running", task: "浏览页面检查排版", currentTool: "browser", startedAt: new Date(Date.now() - 48_000).toISOString() },
  { id: "p-4", role: "资料检索", type: "research", state: "running", task: "搜索最新 API 文档", currentTool: "search_web", startedAt: new Date(Date.now() - 120_000).toISOString() },
  { id: "p-5", role: "架构推演", type: "self", state: "thinking", task: "评估多机同步边界", currentTool: "reasoning", startedAt: new Date(Date.now() - 35_000).toISOString() },
  { id: "p-6", role: "代码复核", type: "research", state: "done", task: "全部用例通过 ✓", currentTool: "read_file", startedAt: new Date(Date.now() - 240_000).toISOString() },
];

const ACTIVITIES: PixelActivity[] = ["idle", "typing", "terminal", "searching", "reading", "operating", "thinking", "chatting", "waiting", "done", "error", "talking", "listening", "sleeping"];

const BODIES: Array<{ id: BotBody; name: string; swatch: string }> = [
  { id: "pearl", name: "珍珠白", swatch: "linear-gradient(180deg,#fbfdff,#d8e1ec)" },
  { id: "obsidian", name: "曜石黑", swatch: "linear-gradient(180deg,#46506a,#1c2131)" },
  { id: "mint", name: "薄荷", swatch: "linear-gradient(180deg,#f3fffc,#b4e6da)" },
  { id: "sakura", name: "樱粉", swatch: "linear-gradient(180deg,#fff7f9,#f1c4d0)" },
];

const ACCENTS = ["#67e8f9", "#5eead4", "#a5b4fc", "#c4b5fd", "#f9a8d4", "#fcd34d", "#86efac", "#fdba74"];

const MOODS: Array<{ id: BotMood; label: string }> = [
  { id: "idle", label: "待命" },
  { id: "thinking", label: "思考" },
  { id: "running", label: "工作" },
  { id: "waiting_approval", label: "等审批" },
  { id: "done", label: "完成" },
  { id: "error", label: "出错" },
  { id: "listening", label: "聆听" },
  { id: "speaking", label: "说话" },
  { id: "sleeping", label: "睡觉" },
];

export function SettingsPage() {
  const { settings, updateSettings } = useKivo();
  const [preview, setPreview] = useState<BotMood>("idle");
  const [pxPreview, setPxPreview] = useState<PixelActivity>("typing");
  const [seatCount, setSeatCount] = useState<number>(4);
  const [amp, setAmp] = useState(0.5);
  const [deskPrefs, setDeskPrefs] = useState({ autoStart: false, closeToTray: true });
  const pixel = settings.botStyle === "pixel";

  useEffect(() => {
    void desktop?.getDesktopPrefs?.().then((p) => p && setDeskPrefs(p));
  }, []);

  const updateDeskPrefs = async (patch: Partial<{ autoStart: boolean; closeToTray: boolean }>) => {
    const next = await desktop?.setDesktopPrefs?.(patch);
    if (next) setDeskPrefs(next);
  };

  return (
    <div className="page-inner">
      <div className="page-head">
        <div>
          <div className="page-title">偏好设置</div>
          <div className="page-desc">定制 Kivo 的形象与连接方式。外观设置会同步到桌面悬浮形象。</div>
        </div>
      </div>

      <div className="grid" style={{ gridTemplateColumns: "340px minmax(0, 1fr)", alignItems: "start", marginBottom: 16 }}>
        <div className="card card-pad stack" style={{ alignItems: "center" }}>
          <div
            style={{
              width: "100%",
              height: 240,
              borderRadius: 16,
              display: "grid",
              placeItems: "center",
              background: `radial-gradient(circle at 50% 60%, color-mix(in srgb, ${settings.botAccent} 22%, transparent), transparent 65%), rgba(5,7,11,0.5)`,
              border: "1px solid var(--line-1)",
            }}
            onMouseMove={(e) => {
              if (preview !== "speaking") return;
              const r = e.currentTarget.getBoundingClientRect();
              setAmp(Math.min(1, Math.abs(e.clientY - r.top - r.height / 2) / (r.height / 2)));
            }}
          >
            <KivoBlob mood={preview} size={170} accent={settings.botAccent} body={settings.botBody} amplitude={amp} />
          </div>
          <div className="chips" style={{ justifyContent: "center" }}>
            {MOODS.map((m) => (
              <button key={m.id} className={`chip${preview === m.id ? " on" : ""}`} onClick={() => setPreview(m.id)}>
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <div className="card">
          <div className="card-head">
            <div className="card-title">
              <Palette />
              外观
            </div>
          </div>
          <div style={{ padding: "6px 0" }}>
            <div className="setting-row">
              <div>
                <div className="setting-name">Agent 小机器人风格</div>
                <div className="setting-desc">像素风会根据 Agent 正在做的事播放不同的逐帧动画。</div>
              </div>
              <div className="seg">
                <button className={pixel ? "on" : ""} onClick={() => updateSettings({ botStyle: "pixel" })}>
                  像素
                </button>
                <button className={!pixel ? "on" : ""} onClick={() => updateSettings({ botStyle: "vector" })}>
                  矢量
                </button>
              </div>
            </div>
            <div className="setting-row">
              <div>
                <div className="setting-name">侧栏进度指示</div>
                <div className="setting-desc">左侧 Agent 列表右边显示小机器人，或一个带进度环的小光点。</div>
              </div>
              <div className="seg">
                <button className={settings.agentIndicator === "bot" ? "on" : ""} onClick={() => updateSettings({ agentIndicator: "bot" })}>
                  机器人
                </button>
                <button className={settings.agentIndicator === "dot" ? "on" : ""} onClick={() => updateSettings({ agentIndicator: "dot" })}>
                  光点
                </button>
              </div>
            </div>
            <div className="setting-row">
              <div>
                <div className="setting-name">机身配色</div>
                <div className="setting-desc">Kivo 本体和各 Agent 小机器人共用的配色。</div>
              </div>
              <div className="hstack">
                {BODIES.map((b) => (
                  <button key={b.id} title={b.name} onClick={() => updateSettings({ botBody: b.id })} style={{ width: 30, height: 30, borderRadius: 10, background: b.swatch, outline: settings.botBody === b.id ? "2px solid #60a5fa" : "1px solid var(--line-2)", outlineOffset: 2 }} />
                ))}
              </div>
            </div>
            <div className="setting-row">
              <div>
                <div className="setting-name">光晕颜色</div>
                <div className="setting-desc">Kivo 本体的光晕与点缀色（各 Agent 保持品牌色）。</div>
              </div>
              <div className="hstack" style={{ gap: 8 }}>
                {ACCENTS.map((c) => (
                  <button key={c} onClick={() => updateSettings({ botAccent: c })} style={{ width: 22, height: 22, borderRadius: "50%", background: c, outline: settings.botAccent === c ? "2px solid #fff" : "none", outlineOffset: 2 }} />
                ))}
              </div>
            </div>
            <div className="setting-row">
              <div>
                <div className="setting-name">桌宠大小</div>
                <div className="setting-desc">桌面悬浮形象的尺寸。</div>
              </div>
              <div className="hstack">
                <input type="range" min={64} max={140} value={settings.petSize} onChange={(e) => updateSettings({ petSize: Number(e.target.value) })} />
                <span className="num muted" style={{ width: 40 }}>{settings.petSize}</span>
              </div>
            </div>
            <div className="setting-row">
              <div>
                <div className="setting-name">眼睛跟随鼠标</div>
                <div className="setting-desc">桌面团子的眼睛会看向你的鼠标指针。</div>
              </div>
              <Switch on={settings.eyeTracking} onChange={(v) => updateSettings({ eyeTracking: v })} />
            </div>
            <div className="setting-row">
              <div>
                <div className="setting-name">你的称呼</div>
                <div className="setting-desc">首页问候与语音通话中使用。</div>
              </div>
              <input className="input" style={{ width: 200 }} placeholder="留空则使用设备名" value={settings.userName} onChange={(e) => updateSettings({ userName: e.target.value })} />
            </div>
          </div>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-head" style={{ paddingBottom: 10 }}>
          <div className="card-title">
            <SlidersHorizontal />
            Agent 显示管理
          </div>
          <span className="card-sub">按需开关你正在使用的 Agent，不用的客户端一键隐藏</span>
        </div>
        <div className="card-pad" style={{ paddingTop: 6 }}>
          <AgentManagerList />
        </div>
      </div>

      {pixel && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="card-head">
            <div className="card-title">
              <Sparkles />
              干不同的活，有不同的动画
            </div>
            <span className="card-sub">根据工具调用自动切换：写文件→敲代码，跑命令→终端，搜索→放大镜…</span>
          </div>
          <div className="px-gallery">
            {ACTIVITIES.map((a, i) => {
              const type = AGENT_ORDER[i % AGENT_ORDER.length];
              return (
                <button key={a} className={`px-cell${pxPreview === a ? " on" : ""}`} onClick={() => setPxPreview(a)}>
                  <PixelBot activity={a} size={64} accent={agentMeta(type).accent} body={settings.botBody} seed={a} />
                  <span>{ACTIVITY_LABEL[a]}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="card" style={{ marginBottom: 16, overflow: "hidden" }}>
        <div className="card-head" style={{ paddingBottom: 12 }}>
          <div className="card-title">
            <Users />
            子代理坐排办公动画预览
          </div>
          <div className="tl-tabs" role="tablist" aria-label="子代理工位数量">
            {[2, 3, 4, 6].map((n) => (
              <button key={n} className={`tl-tab${seatCount === n ? " on" : ""}`} onClick={() => setSeatCount(n)}>
                {n} 个工位
              </button>
            ))}
          </div>
        </div>
        <SubagentOffice adapterType="antigravity" subagents={PREVIEW_SUBS.slice(0, seatCount)} compact />
      </div>

      <div className="grid g-2">
        <div className="card">
          <div className="card-head">
            <div className="card-title">
              <Link2 />
              连接
            </div>
          </div>
          <div style={{ padding: "6px 0" }}>
            <div className="setting-row">
              <div>
                <div className="setting-name">本机节点</div>
                <div className="setting-desc">@kivo/daemon 地址</div>
              </div>
              <input className="input mono" style={{ width: 260 }} value={settings.localUrl} onChange={(e) => updateSettings({ localUrl: e.target.value })} />
            </div>
            <div className="setting-row">
              <div>
                <div className="setting-name">云端控制面</div>
                <div className="setting-desc">@kivo/cloud 地址（自托管服务器）</div>
              </div>
              <input className="input mono" style={{ width: 260 }} value={settings.cloudUrl} onChange={(e) => updateSettings({ cloudUrl: e.target.value })} />
            </div>
            <div className="setting-row">
              <div>
                <div className="setting-name">云端访问令牌（可选）</div>
                <div className="setting-desc">对应服务端 KIVO_CONSOLE_TOKEN</div>
              </div>
              <input className="input mono" type="password" placeholder="本地免填" style={{ width: 260 }} value={settings.cloudToken} onChange={(e) => updateSettings({ cloudToken: e.target.value })} />
            </div>
            <div className="setting-row">
              <div>
                <div className="setting-name">演示数据</div>
                <div className="setting-desc">未连接任何服务时展示示例数据。</div>
              </div>
              <div className="seg">
                {(["auto", "on", "off"] as const).map((m) => (
                  <button key={m} className={settings.demoMode === m ? "on" : ""} onClick={() => updateSettings({ demoMode: m })}>
                    {m === "auto" ? "自动" : m === "on" ? "总是" : "关闭"}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
        <div className="stack">
          {desktop && (
            <div className="card">
              <div className="card-head">
                <div className="card-title">
                  <Laptop />
                  桌面常驻与快捷键
                </div>
              </div>
              <div style={{ padding: "6px 0" }}>
                <div className="setting-row">
                  <div>
                    <div className="setting-name">开机自动启动 Kivo</div>
                    <div className="setting-desc">登录 Windows 后自动拉起桌宠、本机节点与云端控制面。</div>
                  </div>
                  <Switch on={deskPrefs.autoStart} onChange={(v) => void updateDeskPrefs({ autoStart: v })} />
                </div>
                <div className="setting-row">
                  <div>
                    <div className="setting-name">关闭窗口时最小化到托盘</div>
                    <div className="setting-desc">点击右上角 × 时隐藏主窗口保持后台监控，右键托盘可彻底退出。</div>
                  </div>
                  <Switch on={deskPrefs.closeToTray} onChange={(v) => void updateDeskPrefs({ closeToTray: v })} />
                </div>
                <div className="setting-row">
                  <div>
                    <div className="setting-name">全局快捷唤出</div>
                    <div className="setting-desc">在任意软件中随时唤出 Kivo 快捷卡片与通话入口。</div>
                  </div>
                  <span className="tag mono">Alt + K</span>
                </div>
              </div>
            </div>
          )}
          <div className="card card-pad stack">
            <div className="card-title">
              <Sparkles />
              关于 Kivo
            </div>
            <div className="muted" style={{ lineHeight: 1.7 }}>
              Kivo 是一个开源、厂商中立的多机多 Agent 控制面。它把 Antigravity、DeepSeek Harness、Codex、WorkBuddy、Claude Code、Cursor 等 Agent 汇聚到一个工作室里，让你随时知道谁在干活、做到了哪一步。
            </div>
            <div className="hstack">
              <span className="tag num">v0.4.0</span>
              <span className="tag">MIT License</span>
            </div>
            <a className="btn sm" style={{ alignSelf: "flex-start", textDecoration: "none" }} href="https://github.com/NineSense9/Kivo" target="_blank" rel="noreferrer">
              <ExternalLink />
              NineSense9/Kivo
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
