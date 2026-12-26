import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  BellRing,
  Cpu,
  Hexagon,
  History,
  FolderDown,
  LayoutDashboard,
  MessageSquareText,
  MonitorSmartphone,
  Phone,
  RefreshCw,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  ShieldHalf,
  SlidersHorizontal,
} from "lucide-react";
import { AgentIcon, StateDot } from "./ui";
import type { AgentGroup } from "../lib/aggregate";
import { basename, relTime } from "../lib/format";
import { isSessionPinned, sessionDisplayTitle } from "../lib/settings";
import { useKivo } from "../lib/store";

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  sub?: string;
  keywords: string;
  icon: ReactNode;
  run: () => void;
}

interface CommandPaletteProps {
  groups: AgentGroup[];
  navigate: (path: string) => void;
  onCall: () => void;
  onRefresh: () => void;
  onOpenAgentManager: () => void;
  onClose: () => void;
}

export function CommandPalette({
  groups,
  navigate,
  onCall,
  onRefresh,
  onOpenAgentManager,
  onClose,
}: CommandPaletteProps) {
  const { settings } = useKivo();
  const [query, setQuery] = useState("");
  const [idx, setIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const items = useMemo<PaletteItem[]>(() => {
    const out: PaletteItem[] = [
      {
        id: "act-call",
        group: "快捷操作",
        label: "语音呼叫 Kivo",
        sub: "开始低延迟免提语音通话",
        keywords: "call voice phone 呼叫 语音 通话",
        icon: <Phone style={{ width: 16, height: 16, color: "#60a5fa" }} />,
        run: () => {
          onClose();
          onCall();
        },
      },
      {
        id: "act-hive",
        group: "快捷操作",
        label: "进入蜂巢模式（Hive Swarm）",
        sub: "自选顶级 Agent / API 当蜂后，跨机混编多工蜂并行干活",
        keywords: "hive swarm queen bee 蜂巢 蜂群 蜂后 并行 xqc",
        icon: <Hexagon style={{ width: 16, height: 16, color: "#fbbf24" }} />,
        run: () => {
          onClose();
          navigate("/hive");
        },
      },
      {
        id: "act-dispatch",
        group: "快捷操作",
        label: "派发新任务",
        sub: "跨设备向任意 Agent 下发指令",
        keywords: "dispatch send task 派发 任务",
        icon: <Send style={{ width: 16, height: 16, color: "#3fd6b5" }} />,
        run: () => {
          onClose();
          navigate("/dispatch");
        },
      },
      {
        id: "act-cua-diag",
        group: "快捷操作",
        label: "桌面无障碍诊断",
        sub: "查看内置桌面操作的窗口控件树、脱敏规则与急停调试",
        keywords: "cua uia window desktop 桌面 窗口 无障碍 诊断 急停",
        icon: <Cpu style={{ width: 16, height: 16, color: "#f59e0b" }} />,
        run: () => {
          onClose();
          navigate("/cua");
        },
      },
      {
        id: "act-mgr",
        group: "快捷操作",
        label: "管理显示的 Agent（开启 / 隐藏）",
        sub: "隐藏不用的 Cursor / WorkBuddy 等客户端",
        keywords: "agent hide show toggle cursor claude 管理 隐藏 显示 开关",
        icon: <SlidersHorizontal style={{ width: 16, height: 16, color: "#c4b5fd" }} />,
        run: () => {
          onClose();
          onOpenAgentManager();
        },
      },
      {
        id: "act-refresh",
        group: "快捷操作",
        label: "立即重新探测所有设备与 Agent",
        sub: "强制刷新本地与云端状态",
        keywords: "refresh reload scan 刷新 探测",
        icon: <RefreshCw style={{ width: 16, height: 16, color: "#93c5fd" }} />,
        run: () => {
          onClose();
          onRefresh();
        },
      },
    ];

    for (const g of groups) {
      out.push({
        id: `agent-${g.type}`,
        group: "Agent 工位",
        label: g.meta.name,
        sub: `${g.meta.vendor} · ${g.active.length > 0 ? `${g.active.length} 运行中` : g.installed ? `${g.sessions.length} 个会话` : "未安装"}`,
        keywords: `${g.type} ${g.meta.name} ${g.meta.short} ${g.meta.vendor}`,
        icon: <AgentIcon type={g.type} size={22} />,
        run: () => {
          onClose();
          navigate(`/agent/${g.type}`);
        },
      });
    }

    const recentSessions = groups
      .flatMap((g) => g.sessions.slice(0, 6).map((s) => ({ g, s })))
      .sort((a, b) => Date.parse(b.s.updatedAt) - Date.parse(a.s.updatedAt))
      .slice(0, 12);

    const sessionMeta = settings.sessionMeta ?? {};
    for (const { g, s } of recentSessions) {
      const displayTitle = sessionDisplayTitle(s, sessionMeta);
      const pinned = isSessionPinned(s, sessionMeta);
      out.push({
        id: `sess-${s.nodeId}-${s.adapterType}-${s.sessionId}`,
        group: "最近会话（直达）",
        label: pinned ? `★ ${displayTitle}` : displayTitle,
        sub: `${g.meta.name}${s.workspacePath ? ` · ${basename(s.workspacePath)}` : ""} · ${relTime(s.updatedAt)}`,
        keywords: `${displayTitle} ${s.title} ${s.currentStep ?? ""} ${s.workspacePath ?? ""} ${g.meta.name} ${s.adapterType}`,
        icon: (
          <span className="hstack" style={{ gap: 6 }}>
            <StateDot state={s.state} />
            <History style={{ width: 14, height: 14, color: "var(--text-2)" }} />
          </span>
        ),
        run: () => {
          onClose();
          navigate(`/agent/${s.adapterType}?session=${encodeURIComponent(`${s.nodeId}:${s.sessionId}`)}&node=${encodeURIComponent(s.nodeId)}`);
        },
      });
    }

    const pages: Array<{ path: string; label: string; kw: string; icon: ReactNode }> = [
      { path: "/", label: "工作室总览", kw: "overview home 总览 首页", icon: <LayoutDashboard style={{ width: 16, height: 16 }} /> },
      { path: "/tasks?view=files", label: "文件中心", kw: "取回 交付 预览 files", icon: <FolderDown size={16}/> },
      { path: "/tasks", label: "任务中心", kw: "tasks 执行能力 进度", icon: <LayoutDashboard size={16}/> },
      { path: "/pilot", label: "Kivo 调度", kw: "pilot", icon: <LayoutDashboard size={16}/> },
      { path: "/sessions/local", label: "本机历史", kw: "local history 历史 全文 索引", icon: <LayoutDashboard size={16}/> },
      { path: "/sessions", label: "会话库", kw: "sessions", icon: <LayoutDashboard size={16}/> },
      { path: "/prompts", label: "提示词库", kw: "prompts 提示词 全局规则 AGENTS.md", icon: <LayoutDashboard size={16}/> },
      { path: "/memory", label: "用户备忘录", kw: "memory 备忘录 长期记忆 习惯", icon: <LayoutDashboard size={16}/> },
      { path: "/extensions", label: "Skill Hub", kw: "extensions skill hub mcp 插件 技能", icon: <LayoutDashboard size={16}/> },
      { path: "/usage", label: "用量与额度", kw: "usage accounts quota 用量 额度 账号 费用 token 思考", icon: <LayoutDashboard size={16}/> },
      { path: "/usage?tab=probe", label: "账号测智与模型指纹", kw: "probe dubias fingerprint benchmark 测智 指纹 降智 检测", icon: <Cpu size={16}/> },
      { path: "/accounts", label: "账号额度明细", kw: "accounts quota 账号 额度 套餐", icon: <LayoutDashboard size={16}/> },
      { path: "/chat", label: "对话与呼叫", kw: "chat ai 对话 聊天", icon: <MessageSquareText style={{ width: 16, height: 16 }} /> },
      { path: "/approvals", label: "审批中心", kw: "approvals 审批 确认", icon: <ShieldCheck style={{ width: 16, height: 16 }} /> },
      { path: "/devices", label: "设备与多机部署", kw: "devices docker node 设备 多机", icon: <MonitorSmartphone style={{ width: 16, height: 16 }} /> },
      { path: "/models", label: "模型接入与语音引擎", kw: "models llm api key deepseek asr tts 模型 语音", icon: <Cpu style={{ width: 16, height: 16 }} /> },
      { path: "/policy", label: "权限策略", kw: "policy security 权限 白名单", icon: <ShieldHalf style={{ width: 16, height: 16 }} /> },
      { path: "/alerts", label: "告警通道", kw: "alerts ntfy bark email webhook 告警", icon: <BellRing style={{ width: 16, height: 16 }} /> },
      { path: "/settings", label: "偏好设置", kw: "settings theme autostart 设置 外观", icon: <Settings2 style={{ width: 16, height: 16 }} /> },
    ];
    for (const p of pages) {
      out.push({
        id: `page-${p.path}`,
        group: "页面导航",
        label: p.label,
        keywords: `${p.label} ${p.kw}`,
        icon: p.icon,
        run: () => {
          onClose();
          navigate(p.path);
        },
      });
    }

    return out;
  }, [groups, navigate, onCall, onRefresh, onOpenAgentManager, onClose, settings.sessionMeta]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items.slice(0, 14);
    const terms = q.split(/\s+/);
    return items
      .filter((it) => {
        const hay = `${it.label} ${it.sub ?? ""} ${it.keywords}`.toLowerCase();
        return terms.every((t) => hay.includes(t));
      })
      .slice(0, 16);
  }, [items, query]);

  useEffect(() => {
    setIdx(0);
  }, [query]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="cmdk-box" onClick={(e) => e.stopPropagation()}>
        <div className="cmdk-head">
          <Search style={{ width: 17, height: 17, color: "var(--text-2)", flexShrink: 0 }} />
          <input
            ref={inputRef}
            className="cmdk-input"
            placeholder="搜索 Agent、最近会话、工作目录或快捷命令…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setIdx((i) => (filtered.length ? (i + 1) % filtered.length : 0));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIdx((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
              } else if (e.key === "Enter" && filtered[idx]) {
                e.preventDefault();
                filtered[idx].run();
              }
            }}
          />
          <kbd className="kbd">ESC</kbd>
        </div>

        <div className="cmdk-list">
          {filtered.length === 0 ? (
            <div className="muted" style={{ padding: "26px 16px", textAlign: "center", fontSize: 13 }}>
              没有找到匹配项
            </div>
          ) : (
            filtered.map((it, i) => {
              const showGroup = i === 0 || filtered[i - 1].group !== it.group;
              return (
                <div key={it.id}>
                  {showGroup && <div className="cmdk-group">{it.group}</div>}
                  <button
                    type="button"
                    className={`cmdk-item${i === idx ? " on" : ""}`}
                    onMouseEnter={() => setIdx(i)}
                    onClick={it.run}
                  >
                    <span className="cmdk-icon">{it.icon}</span>
                    <span style={{ minWidth: 0, flex: 1 }}>
                      <span className="cmdk-label truncate" style={{ display: "block" }}>{it.label}</span>
                      {it.sub && <span className="cmdk-sub truncate" style={{ display: "block" }}>{it.sub}</span>}
                    </span>
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
