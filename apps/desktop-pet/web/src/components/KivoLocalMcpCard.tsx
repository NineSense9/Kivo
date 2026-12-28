import { useEffect, useState } from "react";
import { Activity, Ban, Check, KeyRound, PlugZap, RefreshCw, RotateCcw, ShieldCheck } from "lucide-react";
import { agentMeta } from "../lib/agents";
import { desktop } from "../lib/desktop";
import { relTime } from "../lib/format";
import { useKivo } from "../lib/store";
import { AgentIcon } from "./ui";

type McpAgentId = "codex" | "claude-code" | "antigravity" | "cursor";
const TARGET_AGENTS: McpAgentId[] = ["codex", "claude-code", "antigravity", "cursor"];

interface McpAgentStatus {
  agent: McpAgentId;
  revoked: boolean;
  createdAt: string;
  lastUsedAt?: string;
  tokenPreview: string;
  token?: string;
  agentUrl?: string;
}

interface McpServerStatus {
  enabled: boolean;
  endpoint: string;
  maxConcurrent: number;
  maxDaily: number;
  activeSubtasks: number;
  dailySubtasksUsed: number;
  oneTimeLoopOverrides: number;
  agents: Record<McpAgentId, McpAgentStatus>;
}

export function KivoLocalMcpCard({ onAfterApply }: { onAfterApply?: () => void }) {
  const { settings, isDemo, policy } = useKivo();
  const [status, setStatus] = useState<McpServerStatus | null>(null);
  const [installedMap, setInstalledMap] = useState<Record<string, boolean>>({});
  const [transportMap, setTransportMap] = useState<Record<string, "http" | "stdio">>({});
  const [transport, setTransport] = useState<"http" | "stdio">("http");
  const [checkedMap, setCheckedMap] = useState<Record<string, boolean>>({
    codex: true,
    "claude-code": true,
    antigravity: true,
    cursor: false,
  });
  const [busy, setBusy] = useState(false);
  const [pingMs, setPingMs] = useState<number | null>(null);
  const [notice, setNotice] = useState("");
  const [errText, setErrText] = useState("");

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (settings.cloudToken?.trim()) headers.Authorization = `Bearer ${settings.cloudToken.trim()}`;
  const baseUrl = settings.cloudUrl.replace(/\/+$/, "");

  async function loadStatus() {
    if (isDemo) {
      setStatus({
        enabled: false,
        endpoint: "http://127.0.0.1:4730/mcp",
        maxConcurrent: 2,
        maxDaily: 30,
        activeSubtasks: 0,
        dailySubtasksUsed: 0,
        oneTimeLoopOverrides: 0,
        agents: {
          codex: { agent: "codex", revoked: false, createdAt: new Date().toISOString(), tokenPreview: "kivo_mcp_codex…a91f" },
          "claude-code": { agent: "claude-code", revoked: false, createdAt: new Date().toISOString(), tokenPreview: "kivo_mcp_claud…3c02" },
          antigravity: { agent: "antigravity", revoked: false, createdAt: new Date().toISOString(), tokenPreview: "kivo_mcp_antig…8d44" },
          cursor: { agent: "cursor", revoked: false, createdAt: new Date().toISOString(), tokenPreview: "kivo_mcp_curso…5e19" },
        },
      });
      return;
    }
    try {
      const [srvRes, fileStatus] = await Promise.all([
        fetch(`${baseUrl}/api/mcp/status`, { headers }).then((r) => (r.ok ? r.json() : null)),
        desktop?.skills ? desktop.skills("mcp-kivo-status", {}).catch(() => null) : Promise.resolve(null),
      ]);
      if (srvRes?.ok) {
        setStatus(srvRes as McpServerStatus);
      }
      if (fileStatus?.installedAgents) {
        setInstalledMap(fileStatus.installedAgents);
        const tMap = (fileStatus.agentTransports ?? {}) as Record<string, "http" | "stdio">;
        setTransportMap(tMap);
        const modes = Object.values(tMap);
        if (modes.length > 0 && modes.every((m) => m === "stdio")) {
          setTransport("stdio");
        }
        const anyInstalled = Object.values(fileStatus.installedAgents).some(Boolean);
        if (anyInstalled) {
          setCheckedMap((prev) => ({ ...prev, ...fileStatus.installedAgents }));
        }
      }
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    void loadStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseUrl, isDemo]);

  async function patchConfig(patch: Record<string, unknown>, msg?: string) {
    if (isDemo) {
      setStatus((prev) => (prev ? ({ ...prev, ...patch } as McpServerStatus) : prev));
      if (msg) setNotice(msg);
      return;
    }
    setBusy(true);
    setErrText("");
    try {
      const res = await fetch(`${baseUrl}/api/mcp/config`, {
        method: "PUT",
        headers,
        body: JSON.stringify(patch),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || !d?.ok) throw new Error(d?.error || `HTTP ${res.status}`);
      setStatus(d as McpServerStatus);
      if (msg) setNotice(msg);
    } catch (e) {
      setErrText(e instanceof Error ? e.message : "保存 MCP 设置失败");
    } finally {
      setBusy(false);
    }
  }

  async function measureRtt() {
    if (isDemo) {
      setPingMs(1.8);
      return;
    }
    setBusy(true);
    setErrText("");
    try {
      const res = await fetch(`${baseUrl}/api/mcp/ping`, { method: "POST", headers });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || !d?.ok) throw new Error(d?.error || `HTTP ${res.status}`);
      setPingMs(Number(d.localRttMs ?? 0));
      setNotice(`实测本机 MCP 回路延迟 ${d.localRttMs} ms`);
    } catch (e) {
      setErrText(e instanceof Error ? e.message : "测量延迟失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleTokenAction(agent: McpAgentId, action: "rotate" | "revoke" | "restore") {
    if (isDemo) return;
    setBusy(true);
    setErrText("");
    try {
      const res = await fetch(`${baseUrl}/api/mcp/tokens`, {
        method: "POST",
        headers,
        body: JSON.stringify({ agent, action }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || !d?.ok) throw new Error(d?.error || "操作令牌失败");
      const nextStatus = d as McpServerStatus;
      setStatus(nextStatus);
      // If rotating token for an already-configured agent on desktop, keep its config file in sync automatically!
      if (desktop?.skills && installedMap[agent]) {
        const nextUrl = action === "revoke" ? null : nextStatus.agents[agent]?.agentUrl || null;
        const agTransport = transportMap[agent] || transport;
        await desktop.skills("mcp-kivo-configure", { agentUrls: { [agent]: nextUrl }, transport: agTransport });
        await loadStatus();
        onAfterApply?.();
      }
      setNotice(
        action === "rotate"
          ? `已轮换 ${agentMeta(agent).name} 独立令牌${installedMap[agent] ? "并同步更新本地配置文件" : ""}`
          : action === "revoke"
            ? `已吊销 ${agentMeta(agent).name} 的 MCP 访问令牌`
            : `已恢复 ${agentMeta(agent).name} 的 MCP 访问令牌`,
      );
    } catch (e) {
      setErrText(e instanceof Error ? e.message : "更新令牌失败");
    } finally {
      setBusy(false);
    }
  }

  async function applyToSelectedAgents() {
    if (!desktop?.skills || !status) {
      setErrText("仅桌面端支持直接写入本机 Agent 配置文件");
      return;
    }
    setBusy(true);
    setErrText("");
    try {
      const anySelected = TARGET_AGENTS.some((a) => checkedMap[a]);
      let latest = status;
      if (anySelected && !status.enabled) {
        const r = await fetch(`${baseUrl}/api/mcp/config`, {
          method: "PUT",
          headers,
          body: JSON.stringify({ enabled: true }),
        });
        const d = await r.json().catch(() => ({}));
        if (r.ok && d?.ok) {
          latest = d as McpServerStatus;
          setStatus(latest);
        }
      }
      const agentUrls: Record<string, string | null> = {};
      for (const a of TARGET_AGENTS) {
        const agInfo = latest.agents[a];
        agentUrls[a] = checkedMap[a] && agInfo && !agInfo.revoked && agInfo.agentUrl ? agInfo.agentUrl : null;
      }
      const res = await desktop.skills("mcp-kivo-configure", { agentUrls, transport });
      await loadStatus();
      onAfterApply?.();
      setNotice(
        res?.changed
          ? `已按「${transport === "stdio" ? "stdio 内置桥接" : "直连 HTTP"}」更新 ${res.changed} 份客户端 MCP 配置（原文件已自动备份，可随时一键回滚）✓`
          : "所选客户端配置已是最新状态",
      );
    } catch (e) {
      setErrText(e instanceof Error ? e.message : "写入客户端 MCP 配置失败");
    } finally {
      setBusy(false);
    }
  }

  if (!status) return null;

  return (
    <section className="card" style={{ padding: "16px 18px", marginBottom: 14, display: "grid", gap: 12 }}>
      <div className="hstack" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
        <div className="hstack" style={{ gap: 10, flexWrap: "wrap" }}>
          <PlugZap size={17} style={{ color: status.enabled ? "var(--ok)" : "var(--text-2)" }} />
          <strong>Kivo 跨机协同本地 MCP 服务（<code>kivo-orchestrator</code> · 第一期）</strong>
          <span className={`pill sm ${status.enabled ? "ok" : "muted"}`}>
            {status.enabled ? "服务已开启（仅监听 127.0.0.1）" : "默认关闭"}
          </span>
          {pingMs !== null && <span className="pill sm run">实测本机往返 {pingMs} ms</span>}
        </div>
        <div className="hstack" style={{ gap: 8 }}>
          <button type="button" className="btn sm ghost" disabled={busy} onClick={() => void measureRtt()}>
            <Activity size={13} />
            实测往返延迟
          </button>
          <button
            type="button"
            className={`btn sm ${status.enabled ? "ghost" : "primary"}`}
            disabled={busy}
            onClick={() =>
              void patchConfig(
                { enabled: !status.enabled },
                !status.enabled ? "已开启本地 HTTP MCP 端点" : "已关闭本地 HTTP MCP 端点",
              )
            }
          >
            {status.enabled ? "关闭 MCP 端点" : "开启 MCP 端点"}
          </button>
        </div>
      </div>

      <div className="desk-meta" style={{ margin: 0 }}>
        让本机 Coding Agent 直连 <code>{status.endpoint}</code> 调用跨机查设备、搜授权目录、拉取/投递文件与后台派发子任务（零中转子进程）。
        <span style={{ marginLeft: 6 }}>
          <ShieldCheck size={13} style={{ verticalAlign: "-2px", marginRight: 3 }} />
          当前权限档位：
          <b>{policy?.mode === "turbo" ? "完全访问（自动执行）" : policy?.mode === "strict" ? "请求批准（需进审批中心确认）" : "智能守护（拉取/投递/派发需进审批中心确认）"}</b>
          ；内置控制面防死循环拦截（单跳隔离，≤25s 有界快等绝不触发客户端 60s 超时）。
        </span>
      </div>

      <div className="hstack" style={{ flexWrap: "wrap", gap: 14, fontSize: 12.5 }}>
        <label className="hstack" style={{ gap: 6 }}>
          <span className="dim">并发子任务上限</span>
          <input
            type="number"
            className="input"
            style={{ width: 68, height: 28, fontSize: 12 }}
            min={1}
            max={10}
            value={status.maxConcurrent}
            disabled={busy}
            onChange={(e) => void patchConfig({ maxConcurrent: Number(e.target.value) || 2 })}
          />
        </label>
        <label className="hstack" style={{ gap: 6 }}>
          <span className="dim">每日子任务上限</span>
          <input
            type="number"
            className="input"
            style={{ width: 76, height: 28, fontSize: 12 }}
            min={1}
            max={500}
            value={status.maxDaily}
            disabled={busy}
            onChange={(e) => void patchConfig({ maxDaily: Number(e.target.value) || 30 })}
          />
        </label>
        <span className="dim">
          运行中 <b className="num">{status.activeSubtasks}</b>/{status.maxConcurrent} · 今日已用{" "}
          <b className="num">{status.dailySubtasksUsed}</b>/{status.maxDaily}
        </span>
        <button
          type="button"
          className="btn sm ghost"
          disabled={busy}
          title="当本机正在运行由远端 MCP 派来的任务时，默认拒绝再次向外派发 MCP 子任务；点击可临时授予 1 次人工放行额度"
          onClick={() => void patchConfig({ grantOneTimeLoopOverride: true }, "已授予 1 次嵌套派发人工放行额度")}
        >
          单次放行嵌套派发{status.oneTimeLoopOverrides > 0 ? ` (${status.oneTimeLoopOverrides})` : ""}
        </button>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(270px, 1fr))", gap: 8 }}>
        {TARGET_AGENTS.map((ag) => {
          const info = status.agents[ag];
          const installed = Boolean(installedMap[ag]);
          const checked = Boolean(checkedMap[ag]);
          return (
            <div
              key={ag}
              style={{
                padding: "10px 12px",
                borderRadius: 10,
                border: `1px solid ${installed ? "rgba(52, 211, 153, 0.42)" : checked ? "var(--sel)" : "var(--line-2)"}`,
                background: "var(--bg-1)",
                display: "grid",
                gap: 6,
              }}
            >
              <div className="hstack" style={{ justifyContent: "space-between", gap: 8 }}>
                <label className="hstack" style={{ gap: 8, cursor: "pointer", minWidth: 0 }}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={busy || info?.revoked}
                    onChange={(e) => setCheckedMap((prev) => ({ ...prev, [ag]: e.target.checked }))}
                  />
                  <AgentIcon type={ag} size={20} />
                  <b style={{ fontSize: 12.8 }} className="truncate">
                    {agentMeta(ag).name}
                  </b>
                </label>
                <span className={`pill sm ${info?.revoked ? "err" : installed ? "ok" : "muted"}`}>
                  {info?.revoked
                    ? "令牌已吊销"
                    : installed
                      ? `已写入 (${transportMap[ag] === "stdio" ? "stdio" : "HTTP"})`
                      : "未写入"}
                </span>
              </div>
              <div className="hstack" style={{ justifyContent: "space-between", fontSize: 11.5, color: "var(--text-2)" }}>
                <code className="truncate" title="每客户端独立访问令牌">{info?.tokenPreview}</code>
                <span>{info?.lastUsedAt ? `调用 ${relTime(info.lastUsedAt)}` : "尚未使用"}</span>
              </div>
              <div className="hstack" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="btn sm ghost"
                  style={{ height: 24, fontSize: 11.2, padding: "0 8px" }}
                  disabled={busy}
                  onClick={() => void handleTokenAction(ag, "rotate")}
                >
                  <KeyRound size={11} />
                  轮换令牌
                </button>
                <button
                  type="button"
                  className="btn sm ghost"
                  style={{ height: 24, fontSize: 11.2, padding: "0 8px" }}
                  disabled={busy}
                  onClick={() => void handleTokenAction(ag, info?.revoked ? "restore" : "revoke")}
                >
                  {info?.revoked ? <RotateCcw size={11} /> : <Ban size={11} />}
                  {info?.revoked ? "恢复令牌" : "吊销"}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {desktop?.skills && (
        <div style={{ display: "grid", gap: 8 }}>
          <div className="hstack" style={{ flexWrap: "wrap", gap: 10, fontSize: 12 }}>
            <span className="dim">客户端写入模式：</span>
            <label className="hstack" style={{ gap: 5, cursor: "pointer" }}>
              <input
                type="radio"
                name="kivo-mcp-transport"
                checked={transport === "http"}
                disabled={busy}
                onChange={() => setTransport("http")}
              />
              <span>直连 HTTP（推荐 · 零中转子进程）</span>
            </label>
            <label className="hstack" style={{ gap: 5, cursor: "pointer" }}>
              <input
                type="radio"
                name="kivo-mcp-transport"
                checked={transport === "stdio"}
                disabled={busy}
                onChange={() => setTransport("stdio")}
              />
              <span>
                stdio 内置桥接（备用 · 复用 <code>Kivo.exe</code> + <code>kivo-mcp-bridge.cjs</code> 零外部依赖）
              </span>
            </label>
          </div>
          <div className="hstack" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
            <small className="dim">
              勾选要接入 <code>kivo-orchestrator</code> 的客户端后点击右侧应用（未勾选的客户端将自动移除该项配置，原文件自动留存备份）。
            </small>
            <button type="button" className="btn primary sm" disabled={busy} onClick={() => void applyToSelectedAgents()}>
              {busy ? <RefreshCw size={13} className="spin" /> : <Check size={13} />}
              一键应用到所选客户端（自动备份）
            </button>
          </div>
        </div>
      )}

      {notice && (
        <small style={{ color: "var(--ok)", fontSize: 12 }} role="status">
          {notice}
        </small>
      )}
      {errText && (
        <small style={{ color: "var(--err)", fontSize: 12 }} role="alert">
          {errText}
        </small>
      )}
    </section>
  );
}
