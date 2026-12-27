import { useEffect, useState, type ReactNode } from "react";
import { ArrowRight, Check, RefreshCw } from "lucide-react";
import { AgentManagerList } from "../components/AgentManager";
import { prefSections } from "../components/Sidebar";
import { KivoAvatar } from "../components/ui";
import { Head } from "../components/Desk";
import { useKivo } from "../lib/store";
import { DEFAULT_SETTINGS, type KivoSettings } from "../lib/settings";
import { desktop, type DesktopPrefsState } from "../lib/desktop";
import { PetSettings } from "./PetSettings";
import { stored, saveFile, type Note, type Project, type Addon } from "../lib/studio";
import { version } from "../../../package.json";

function Row({ name, hint, children }: { name: string; hint?: string; children: ReactNode }) {
  return (
    <div className="pref-row">
      <div>
        <b>{name}</b>
        {hint && <small>{hint}</small>}
      </div>
      {children}
    </div>
  );
}
function Toggle({ label, on, change }: { label: string; on: boolean; change: (v: boolean) => void }) {
  return (
    <button
      className={"switch" + (on ? " on" : "")}
      aria-label={label}
      aria-pressed={on}
      onClick={() => change(!on)}
    />
  );
}
function Choice<T extends string | number>({
  options,
  value,
  change,
}: {
  options: [T, string][];
  value: T;
  change: (v: T) => void;
}) {
  return (
    <div className="fleet-filter">
      {options.map(([id, label]) => (
        <button key={id} aria-pressed={id === value} onClick={() => change(id)}>
          {label}
        </button>
      ))}
    </div>
  );
}
function endpoint(v: string) {
  try {
    const u = new URL(v);
    return /^https?:$/.test(u.protocol) && !u.username && !u.password && !u.search && !u.hash
      ? u.href.replace(/\/+$/, "")
      : "";
  } catch {
    return "";
  }
}
function Connection() {
  const { settings, updateSettings, link } = useKivo();
  const [local, a] = useState(settings.localUrl),
    [cloud, b] = useState(settings.cloudUrl),
    [token, c] = useState(settings.cloudToken),
    [note, tell] = useState("");
  const reset = () => {
    a(settings.localUrl);
    b(settings.cloudUrl);
    c(settings.cloudToken);
    tell("");
  };

  const valid = !!endpoint(local) && !!endpoint(cloud);
  const state = (s: string) => (s === "online" ? "在线" : s === "connecting" ? "连接中" : "未连接");
  return (
    <>
      <h2>节点与控制面</h2>
      <div className="pref-list">
        <Row name="本机节点" hint={state(link.local)}>
          <input
            className="input"
            aria-label="本机地址"
            value={local}
            onChange={(e) => {
              a(e.target.value);
              tell("");
            }}
          />
        </Row>
        <Row name="云端控制面" hint={state(link.cloud)}>
          <input
            className="input"
            aria-label="云端地址"
            value={cloud}
            onChange={(e) => {
              b(e.target.value);
              tell("");
              if (endpoint(e.target.value) !== endpoint(settings.cloudUrl)) c("");
            }}
          />
        </Row>
        <Row name="控制台令牌" hint="保存在本机。变更云端地址后请重新填写。">
          <input
            className="input"
            type="password"
            autoComplete="off"
            aria-label="控制台令牌"
            value={token}
            onChange={(e) => {
              c(e.target.value);
              tell("");
            }}
          />
        </Row>
        <div className="desk-actions">
          <small>{!valid ? "请核对 HTTP(S) 地址和令牌" : note || "仅连接你信任的服务器"}</small>
          <button className="btn sm" onClick={reset}>
            放弃更改
          </button>
          <button
            className="btn primary sm"
            disabled={!valid}
            onClick={() => {
              updateSettings({
                localUrl: endpoint(local),
                cloudUrl: endpoint(cloud),
                cloudToken: token.trim(),
              });
              tell("已保存，连接状态见上方");
            }}
          >
            保存连接
          </button>
        </div>
      </div>
      <h2>演示</h2>
      <div className="pref-list">
        <Row name="显示模拟数据" hint="自动模式在服务不可用时启用。">
          <Choice
            value={settings.demoMode}
            options={[
              ["auto", "自动"],
              ["on", "总是"],
              ["off", "关闭"],
            ]}
            change={(demoMode) => updateSettings({ demoMode })}
          />
        </Row>
      </div>
    </>
  );
}
function Update() {
  const [updating, mark] = useState(false);
  const [prefs, set] = useState<{ enabled: boolean; last?: number; message: string }>(),
    [busy, wait] = useState(false),
    [error, tell] = useState("");
  async function run(v?: boolean | "check" | "release") {
    wait(true);
    try {
      tell("");
      const result=await desktop?.updates?.(v);
      mark(!!result?.state && !["idle","failed"].includes(result.state.phase));
      set(result?.state && result.state.phase!=="idle" ? {...result,message:""} : result);
    } catch {
      tell("当前环境无法检查更新");
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    if (desktop?.updates) void run();
    return desktop?.onUpdate?.(s=>{
      mark(!["idle","failed"].includes(s.phase));
      set(p=>p?{...p,message:s.phase==="idle"?s.message:""}:p);
    });
  }, []);
  return (
    <>
      <div className="pref-list">
        <div className="about-mark">
          <KivoAvatar size={62} shadow={false} mood="idle" />
          <div>
            <h2>Kivo</h2>
            <small>v{version} · Windows x64</small>
          </div>
          <div className="spacer" />
          {desktop?.updates && (
            <button className="btn sm" disabled={busy||updating} onClick={() => void run("check")}>
              <RefreshCw />
              {updating ? "更新中…" : busy ? "检查中…" : "检查更新"}
            </button>
          )}
        </div>
        {prefs && (
          <Row name="启动后检查更新" hint="发现正式版时询问。确认后后台下载，任务结束后自动安装并重启 Kivo。">
            <Toggle label="自动检查更新" on={prefs.enabled} change={(v) => void run(v)} />
          </Row>
        )}
        <Row
          name="版本来源"
          hint={
            error ||
            prefs?.message ||
            (prefs?.last
              ? "最近检查 " + new Date(prefs.last).toLocaleString()
              : desktop
                ? "GitHub Releases"
                : "请在桌面客户端中检查更新")
          }
        >
          <span>NineSense9 / Kivo</span>
          {desktop && /失败|不可用|限流|未找到/.test(error||prefs?.message||"") && <>
            <button className="btn sm" disabled={busy} onClick={()=>void run("check")}>重试</button>
            <button className="btn sm" disabled={busy} onClick={()=>void run("release")}>打开发布页</button>
          </>}
        </Row>
      </div>
      <h2>快捷操作</h2>
      <div className="pref-list">
        <Row name="快速跳转">
          <kbd>Ctrl K</kbd>
        </Row>
        <Row name="派发页提交任务">
          <kbd>Ctrl Enter</kbd>
        </Row>
        {desktop && (
          <Row name="唤出桌面助手">
            <kbd>Ctrl+Alt+K</kbd>
          </Row>
        )}
      </div>
    </>
  );
}
export function SettingsPage({ section, navigate }: { section: string; navigate: (p: string) => void }) {
  const { settings: s, updateSettings: change, shareHandoffCards, setShareHandoffCards } = useKivo();
  const [prefs, set] = useState<DesktopPrefsState>(),
    [notice, tell] = useState("");
  useEffect(() => {
    void desktop
      ?.getDesktopPrefs?.()
      .then(set)
      .catch(() => tell("无法获取本机偏好"));
    return desktop?.onPowerState?.((st) => {
      set((prev) => (prev ? { ...prev, onBattery: st.onBattery } : prev));
    });
  }, []);
  const opt = (k: keyof KivoSettings, label: string) => (
    <Toggle label={label} on={!!s[k]} change={(v) => change({ [k]: v })} />
  );
  const quota = (
    <>
      <Row name="额度显示" hint="总览和设备中心的百分比，金额始终显示余额。">
        <Choice
          value={s.quotaUsed ? 1 : 0}
          options={[
            [0, "剩余"],
            [1, "已用"],
          ]}
          change={(n) => change({ quotaUsed: !!n })}
        />
      </Row>
      <Row name="低额度提醒" hint="剩余比例低于阈值时高亮">
        <Choice
          value={s.lowQuota}
          options={[
            [5, "5%"],
            [15, "15%"],
            [25, "25%"],
          ]}
          change={(lowQuota) => change({ lowQuota })}
        />
      </Row>
      <Row name="额度自动刷新" hint="仅在总览和设备中心停留时刷新">
        <Choice
          value={s.pollSeconds}
          options={[
            [0, "关闭"],
            [60, "1 分钟"],
            [300, "5 分钟"],
          ]}
          change={(pollSeconds) => change({ pollSeconds })}
        />
      </Row>
    </>
  );
  const go = (label: string, to: string, hint: string) => (
    <Row name={label} hint={hint}>
      <button className="btn sm" onClick={() => navigate("/" + to)}>
        前往
        <ArrowRight />
      </button>
    </Row>
  );
  return (
    <div className={"page-inner workdesk preferences " + (section === "pet" ? "pet-page" : "")}>
      <Head title={prefSections.find((t) => t[0] === section)?.[1] || "通用"} />
      {section==="fonts"&&<section className="font-studio">
        <p>已内置正版开源离线字体（SIL OFL 1.1），选择后立即应用到当前设备。</p>
        <div className="font-choices">{([["modern","现代无衬线","清爽现代，日常高密度调度"],["book","书卷衬线","温润衬线，长文报告精读"],["clear","清润人文","柔和楷韵，舒展护眼阅读"],["mono","等宽极客","精准等宽，代码日志核对"]] as const).map(([id,name,desc])=>
        <button key={id} data-choice={id} data-font={id} aria-pressed={(s.fontStyle||"modern")===id} onClick={()=>change({fontStyle:id})}>
        <b>{name}</b><small>{desc}</small>
        <p>让设备各司其职。<br/>One studio, many agents.</p>
        <code>kivo.run("简报")</code><div><span>输出速率</span><strong>128.06 <small>tok/s</small></strong></div></button>)}</div>
        <button className="btn sm" onClick={()=>navigate("/settings/general")}>配色与密度</button>
      </section>}
      {section === "general" && (
        <>
          <h2>外观</h2>
          <div className="pref-list">
            <Row name="工作室配色">
              <Choice
                value={s.surface}
                options={[
                  ["graphite", "石墨"],
                  ["midnight", "深空"],
                  ["slate", "雾蓝"],
                  ["light", "浅色"],
                ]}
                change={(surface) => change({ surface })}
              />
            </Row>
            <Row name="强调色">
              <div className="desk-tools">
                {(["blue", "mint", "violet"] as const).map((accent, i) => (
                  <button
                    className="color-dot"
                    key={accent}
                    aria-label={["蓝色", "薄荷", "紫色"][i]}
                    aria-pressed={accent === s.accent}
                    style={{ background: ["#5788f8", "#26a891", "#9875ea"][i] }}
                    onClick={() => change({ accent })}
                  >
                    {accent === s.accent && <Check size={15} />}
                  </button>
                ))}
              </div>
            </Row>
            <Row name="界面密度">
              <Choice
                value={s.compact ? 1 : 0}
                options={[
                  [1, "紧凑"],
                  [0, "舒适"],
                ]}
                change={(n) => change({ compact: !!n })}
              />
            </Row>
            <Row name="减少动态效果">{opt("reduced", "减少动态效果")}</Row>
          </div>
          <h2>侧栏与页头</h2>
          <div className="pref-list">
            <Row name="仅显示导航图标">{opt("collapsed", "仅显示导航图标")}</Row>
            <Row name="隐藏实时速度" hint="隐藏侧栏和页头的速度数字">
              {opt("hideSpeed", "隐藏实时速度")}
            </Row>
            <Row name="Agent 状态样式">
              <Choice
                value={s.agentIndicator}
                options={[
                  ["dot", "进度环"],
                  ["bot", "机器人"],
                ]}
                change={(agentIndicator) => change({ agentIndicator })}
              />
            </Row>
          </div>
          <h2>额度</h2>
          <div className="pref-list">{quota}</div>
          {prefs && (
            <>
              <h2>桌面与窗口</h2>
              <div className="pref-list">
                <Row name="本机后台" hint="管理常驻服务、启动状态和异常恢复">
                  <button className="btn sm" onClick={()=>navigate("/deliveries")}>查看后台<ArrowRight/></button>
                </Row>
                {(["autoStart", "closeToTray"] as const).map((k) => {
                  const label = k === "autoStart" ? "开机自动启动" : "关闭时最小化至托盘";
                  return (
                    <Row name={label} key={k}>
                      <Toggle
                        label={label}
                        on={prefs[k]}
                        change={(v) =>
                          void desktop
                            ?.setDesktopPrefs?.({ [k]: v })
                            .then(set)
                            .catch(() => tell("无法保存"))
                        }
                      />
                    </Row>
                  );
                })}
                <Row
                  name="全局呼出快捷派发框"
                  hint={
                    prefs.quickHotkeyConflict
                      ? `当前快捷键 ${prefs.quickHotkey?.replace("CommandOrControl", "Ctrl")} 已被其他软件占用，请换用其他组合键`
                      : prefs.quickHotkey === "Alt+Space"
                        ? "注意：Alt+Space 是 Windows 窗口系统菜单快捷键，全局启用后会覆盖所有软件的窗口系统菜单"
                        : prefs.quickHotkey
                          ? "在任意界面按下即可在桌宠旁弹出快捷派发框（回车派活 / 一键切语音）"
                          : "已关闭全局呼出热键"
                  }
                >
                  <select
                    className="input"
                    style={{ width: 196 }}
                    aria-label="全局呼出热键"
                    value={prefs.quickHotkey ?? "CommandOrControl+Alt+K"}
                    onChange={(e) =>
                      void desktop
                        ?.setDesktopPrefs?.({ quickHotkey: e.target.value })
                        .then((next) => {
                          set(next);
                          tell(
                            next.quickHotkeyConflict
                              ? "该组合键已被系统或其他软件占用，请更换"
                              : next.quickHotkey
                                ? "全局热键已更新生效"
                                : "已关闭全局呼出热键",
                          );
                        })
                        .catch(() => tell("无法更新热键"))
                    }
                  >
                    <option value="CommandOrControl+Alt+K">Ctrl + Alt + K（推荐）</option>
                    <option value="CommandOrControl+Shift+Space">Ctrl + Shift + Space</option>
                    <option value="Alt+K">Alt + K</option>
                    <option value="Alt+Space">Alt + Space（覆盖系统菜单）</option>
                    <option value="">关闭热键</option>
                  </select>
                </Row>
                <Row
                  name="电源与唤醒守护"
                  hint="合盖休眠恢复后自动跳过退避等待 0 秒重连关联设备；使用电池且空闲时自动降低光标追踪与重连频率"
                >
                  <span className={`pill sm ${prefs.onBattery ? "warn" : "ok"}`}>
                    {prefs.onBattery ? "电池节能中（4Hz 光标）" : "交流电源满血"}
                  </span>
                </Row>
              </div>
            </>
          )}
        </>
      )}
      {section === "agents" && (
        <>
          <h2>在控制台显示的 Agent</h2>
          <div className="desk-pane">
            <AgentManagerList />
          </div>
          <h2>额度</h2>
          <div className="pref-list">{quota}</div>
        </>
      )}
      {section === "pet" && <PetSettings />}
      {section === "network" && <Connection />}
      {section === "services" && (
        <div className="pref-list">
          {go("模型接入与语音", "models", "Kivo 对话使用的模型与语音引擎")}
          {go("权限策略", "policy", "审批规则和目录范围")}
          {go("告警通道", "alerts", "通知方式与投递记录")}
          {go("设备访问", "devices", "配对、撤销访问与密码锁")}
          {go("桌面无障碍诊断", "cua", "内置桌面操作的窗口无障碍树、密码框脱敏与急停调试")}
        </div>
      )}
      {section === "data" && (
        <>
          <h2>本机资料</h2>
          <div className="pref-list">
            <Row name="历史索引" hint="本机 Codex、Claude Code、Antigravity、DSH 与 WorkBuddy 的可搜索对话正文（原文仅留本机）">
              <button className="btn sm" onClick={() => navigate("/sessions/local")}>
                管理本机历史
              </button>
            </Row>
            <Row
              name="允许关联设备缓存我的会话交接卡"
              hint="默认开启：仅将最近 48 小时活跃会话的脱敏交接摘要（≤6 KB，不含完整日志）同步给已关联设备，以便本机断电/离线时在另一台电脑续接；关闭后立即停发并通知对方删除已缓存记录"
            >
              <Toggle
                label="允许关联设备缓存我的会话交接卡"
                on={shareHandoffCards}
                change={(v) =>
                  void setShareHandoffCards(v).then((ok) =>
                    tell(ok ? (v ? "已开启交接卡跨机预缓存" : "已关闭并通知关联设备清理本机交接卡缓存") : "设置保存失败"),
                  )
                }
              />
            </Row>
            {go("用户备忘录", "memory", "查看、编辑和停用长期陪伴记忆")}
            <Row
              name={"提示词库 · " + stored<Note>("notes").length + " 条"}
              hint="导出包含提示词正文的明文文件，请妥善保管。"
            >
              <button
                className="btn sm"
                onClick={() => saveFile("kivo-prompts.json", JSON.stringify(stored("notes"), null, 2))}
              >
                导出 JSON
              </button>
            </Row>
            {go(
              "常用项目 · " + stored<Project>("projects").length + " 个",
              "pilot",
              "管理设备和项目目录快捷方式",
            )}
            {go(
              "扩展管理 · " + stored<Addon>("addons").length + " 项",
              "extensions",
              "检查或删除已导入的本机指令",
            )}
            <Row name="恢复界面默认值" hint="保留连接、账号、项目与提示词">
              <button
                className="btn sm"
                onClick={() => {
                  const {
                    surface,
                    accent,
                    compact,
                    collapsed,
                    reduced,
                    hideSpeed,
                    lowQuota,
                    pollSeconds,
                    quotaUsed,
                    agentIndicator,
                  } = DEFAULT_SETTINGS;
                  change({
                    surface,
                    accent,
                    compact,
                    collapsed,
                    reduced,
                    hideSpeed,
                    lowQuota,
                    pollSeconds,
                    quotaUsed,
                    agentIndicator,
                  });
                  tell("界面偏好已恢复");
                }}
              >
                重置外观
              </button>
            </Row>
          </div>
        </>
      )}
      {section === "about" && <Update />}
      {notice && <p role="status">{notice}</p>}
    </div>
  );
}
