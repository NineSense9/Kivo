import { useEffect, useMemo, useState } from "react";
import {
  Ban,
  CheckCircle2,
  Cloud,
  Copy,
  KeyRound,
  Link2,
  Lock,
  LockOpen,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  ShieldOff,
  Trash2,
  Wifi,
  X,
} from "lucide-react";
import { AgentIcon, OsIcon, StateDot, Switch, useToast } from "../components/ui";
import { fmtClock, relTime } from "../lib/format";
import { useKivo } from "../lib/store";

const TIER_LABEL = { observer: "只读观察", copilot: "半托管", autopilot: "全托管" } as const;

function formatCode(code: string): string {
  const digits = code.replace(/\D/g, "");
  return digits.length === 6 ? `${digits.slice(0, 3)} ${digits.slice(3)}` : code;
}

export function Devices() {
  const {
    nodes,
    localNodeId,
    policy,
    settings,
    serverInfo,
    authInfo,
    pairedDevices,
    tick,
    getLocalUplink,
    pairLocalNode,
    pairWithCodeOnLocalNode,
    generatePairingCode,
    setRequirePairing,
    setDeviceAccess,
    setCloudPassword,
    link,
  } = useKivo();
  const [toast, showToast] = useToast();
  const [tab, setTab] = useState<"code" | "direct" | "win" | "unix" | "docker">("code");
  const [nodeName, setNodeName] = useState("");
  const [pairCodeInput, setPairCodeInput] = useState("");
  const [pairToken, setPairToken] = useState("");
  const [targetCloud, setTargetCloud] = useState("");
  const [currentUplink, setCurrentUplink] = useState<{ cloudUrl: string; displayName: string; cloudConnected: boolean } | null>(null);
  const [pairing, setPairing] = useState(false);
  const [genBusy, setGenBusy] = useState(false);
  const [localCode, setLocalCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [pwdModalOpen, setPwdModalOpen] = useState(false);

  void tick;

  useEffect(() => {
    void getLocalUplink().then((u) => {
      if (u) {
        setCurrentUplink(u);
        setNodeName((prev) => prev || u.displayName);
      }
    });
  }, [getLocalUplink, link.local, link.cloud]);

  const activeCode = useMemo(() => {
    const c = authInfo?.activePairingCode ?? localCode;
    if (!c) return null;
    const remainSec = Math.max(0, Math.floor((Date.parse(c.expiresAt) - Date.now()) / 1000));
    return remainSec > 0 ? { ...c, remainSec } : null;
  }, [authInfo?.activePairingCode, localCode, tick]);

  const primaryLanUrl = serverInfo?.lanUrls?.[0] ?? settings.cloudUrl;
  const wsEndpoint = `${primaryLanUrl.replace(/^http/, "ws").replace(/\/+$/, "")}/ws/node`;
  const tokenLineWin = pairToken.trim() ? `\n$env:KIVO_CLOUD_TOKEN="${pairToken.trim()}"` : "";
  const tokenLineUnix = pairToken.trim() ? ` \\\n  KIVO_CLOUD_TOKEN="${pairToken.trim()}"` : "";

  const cmds: Record<"win" | "unix" | "docker", string> = {
    win: `$env:KIVO_CLOUD_URL="${wsEndpoint}"\n$env:KIVO_NODE_NAME="${nodeName || "Windows-PC"}"${tokenLineWin}\nnpm run dev:daemon`,
    unix: `KIVO_CLOUD_URL="${wsEndpoint}" \\\n  KIVO_NODE_NAME="${nodeName || "MacBook"}"${tokenLineUnix} \\\n  npm run dev:daemon`,
    docker: `git clone https://github.com/NineSense9/Kivo.git && cd Kivo\ncp deploy/.env.example deploy/.env\ndocker compose -f deploy/docker-compose.yml up -d --build`,
  };

  // Merge live cluster nodes + persisted paired/revoked device records so every paired computer can be controlled
  const mergedDevices = useMemo(() => {
    const byId = new Map(nodes.map((n) => [n.nodeId, n]));
    const pairedById = new Map(pairedDevices.map((d) => [d.nodeId, d]));
    const ids = new Set<string>([...byId.keys(), ...pairedById.keys()]);
    return [...ids].map((id) => ({
      nodeId: id,
      node: byId.get(id),
      paired: pairedById.get(id),
    }));
  }, [nodes, pairedDevices]);

  const onGenerateCode = async () => {
    setGenBusy(true);
    const r = await generatePairingCode();
    setGenBusy(false);
    if (r.ok && r.code && r.expiresAt) {
      setLocalCode({ code: r.code, expiresAt: r.expiresAt });
      showToast(`已生成 6 位配对码：${formatCode(r.code)}（5 分钟内一次有效）`);
    } else {
      showToast(r.error ?? "生成失败，请确认云端服务在线");
    }
  };

  const doPairByCode = async () => {
    if (!targetCloud.trim() || !pairCodeInput.trim()) return;
    setPairing(true);
    const res = await pairWithCodeOnLocalNode({
      cloudUrl: targetCloud,
      code: pairCodeInput,
      displayName: nodeName,
    });
    setPairing(false);
    if (res.ok) {
      setPairCodeInput("");
      showToast("配对成功！已签发独立设备凭证并连入主控 ✓");
      setTimeout(() => void getLocalUplink().then((u) => u && setCurrentUplink(u)), 800);
    } else {
      showToast(res.error ?? "配对失败");
    }
  };

  const doDirectPair = async (urlToPair: string) => {
    if (!urlToPair.trim()) return;
    setPairing(true);
    const ok = await pairLocalNode({
      cloudUrl: urlToPair,
      cloudToken: pairToken,
      displayName: nodeName,
    });
    setPairing(false);
    showToast(ok ? `已切换到主控 ${urlToPair}` : "连接失败，请确认地址可访问");
    setTimeout(() => void getLocalUplink().then((u) => u && setCurrentUplink(u)), 800);
  };

  return (
    <div className="page-inner">
      <div className="page-head">
        <div>
          <div className="page-title">设备与多机安全配对</div>
          <div className="page-desc">无需注册官方账号：用 6 位一次性配对码签发独立设备凭证，可随时吊销某台电脑权限，也可为公网自托管加上访问密码锁。</div>
        </div>
        <div className="page-actions">
          {serverInfo?.lanUrls && serverInfo.lanUrls.length > 0 && (
            <button
              className="btn sm"
              onClick={() => {
                void navigator.clipboard?.writeText(primaryLanUrl);
                showToast(`已复制本机主控地址：${primaryLanUrl}`);
              }}
              title="复制到另一台电脑配对"
            >
              <Wifi />
              {primaryLanUrl.replace(/^http:\/\//, "")}
              <Copy style={{ width: 12, height: 12 }} />
            </button>
          )}
          <button
            className={`btn sm${authInfo?.passwordEnabled ? " primary" : ""}`}
            disabled={link.cloud !== "online"}
            onClick={() => setPwdModalOpen(true)}
          >
            {authInfo?.passwordEnabled ? <Lock /> : <LockOpen />}
            {authInfo?.passwordEnabled ? "密码锁已开启" : "设置公网密码锁"}
          </button>
        </div>
      </div>

      {/* Two-column pairing & security command deck */}
      <div className="grid g-2" style={{ marginBottom: 18 }}>
        <div className="card card-pad stack" style={{ gap: 14 }}>
          <div className="row-between">
            <div>
              <div style={{ fontWeight: 800, fontSize: 15 }}>让其他电脑连过来</div>
              <div className="muted" style={{ fontSize: 12 }}>生成 6 位一次性配对码，自动给新电脑签发专属设备凭证</div>
            </div>
            {serverInfo?.uiHosted && (
              <span className="pill sm ok">
                <Cloud style={{ width: 12, height: 12 }} />
                主控在线
              </span>
            )}
          </div>

          {activeCode ? (
            <div className="pair-code-box">
              <div>
                <div className="dim" style={{ fontSize: 11, marginBottom: 2 }}>6 位一次性配对码 · {fmtClock(activeCode.remainSec)} 后失效</div>
                <div className="pair-code-digits mono">{formatCode(activeCode.code)}</div>
                <div className="dim mono" style={{ fontSize: 11.5, marginTop: 4 }}>主控地址：{primaryLanUrl}</div>
              </div>
              <div className="stack" style={{ gap: 6 }}>
                <button
                  className="btn sm primary"
                  onClick={() => {
                    const txt = `主控地址：${primaryLanUrl}\n配对码：${activeCode.code}`;
                    void navigator.clipboard?.writeText(txt);
                    showToast("已复制地址与配对码");
                  }}
                >
                  <Copy />
                  复制
                </button>
                <button className="btn sm ghost" disabled={genBusy} onClick={() => void onGenerateCode()}>
                  <RefreshCw />
                  换一个
                </button>
              </div>
            </div>
          ) : (
            <button className="btn primary" disabled={genBusy || link.cloud !== "online"} onClick={() => void onGenerateCode()}>
              <KeyRound />
              {genBusy ? "生成中…" : "生成 6 位配对码"}
            </button>
          )}

          <div className="row-between" style={{ paddingTop: 4, borderTop: "1px solid var(--line-1)" }}>
            <div>
              <div style={{ fontWeight: 650, fontSize: 13 }}>仅允许已配对设备接入</div>
              <div className="muted" style={{ fontSize: 11.5 }}>开启后，局域网/公网上的陌生电脑必须验证配对码才能连接</div>
            </div>
            <Switch
              on={Boolean(authInfo?.requirePairing)}
              disabled={link.cloud !== "online"}
              onChange={async (on) => {
                const ok = await setRequirePairing(on);
                showToast(ok ? (on ? "已开启严格配对验证" : "已关闭严格配对验证") : "设置失败");
              }}
            />
          </div>
        </div>

        <div className="card card-pad stack" style={{ gap: 12 }}>
          <div className="row-between">
            <div>
              <div style={{ fontWeight: 800, fontSize: 15 }}>将此电脑接入另一台主控</div>
              <div className="muted" style={{ fontSize: 12 }}>在副机 / 笔记本上输入主电脑地址与 6 位配对码即可上线</div>
            </div>
            {currentUplink?.cloudUrl && !currentUplink.cloudUrl.includes("127.0.0.1") && (
              <button className="btn sm ghost" onClick={() => void doDirectPair("http://127.0.0.1:4730")} title="切回本机独立运行">
                <RotateCcw />
                切回本机
              </button>
            )}
          </div>

          <div className="tl-tabs" role="tablist">
            <button className={`tl-tab${tab === "code" ? " on" : ""}`} onClick={() => setTab("code")}>6 位配对码</button>
            <button className={`tl-tab${tab === "direct" ? " on" : ""}`} onClick={() => setTab("direct")}>地址直连</button>
            <button className={`tl-tab${tab === "win" ? " on" : ""}`} onClick={() => setTab("win")}>Win CLI</button>
            <button className={`tl-tab${tab === "unix" ? " on" : ""}`} onClick={() => setTab("unix")}>Mac/Linux</button>
            <button className={`tl-tab${tab === "docker" ? " on" : ""}`} onClick={() => setTab("docker")}>Docker</button>
          </div>

          {tab === "code" ? (
            <div className="stack" style={{ gap: 8 }}>
              <div className="grid g-2" style={{ gap: 8 }}>
                <input
                  className="input mono"
                  placeholder="主控地址（如 172.26.45.170:4730）"
                  value={targetCloud}
                  onChange={(e) => setTargetCloud(e.target.value)}
                />
                <input
                  className="input mono"
                  placeholder="6 位配对码（如 482915）"
                  maxLength={8}
                  value={pairCodeInput}
                  onChange={(e) => setPairCodeInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void doPairByCode();
                  }}
                />
              </div>
              <div className="hstack" style={{ gap: 8 }}>
                <input className="input grow" placeholder="给这台电脑起个名字（如 卧室笔记本）" value={nodeName} onChange={(e) => setNodeName(e.target.value)} />
                <button className="btn primary" disabled={pairing || !targetCloud.trim() || !pairCodeInput.trim()} onClick={() => void doPairByCode()}>
                  <Link2 />
                  {pairing ? "配对中…" : "验证并上线"}
                </button>
              </div>
              {currentUplink?.cloudUrl && (
                <div className="dim mono truncate" style={{ fontSize: 11 }}>
                  当前上行：{currentUplink.cloudUrl}
                </div>
              )}
            </div>
          ) : tab === "direct" ? (
            <div className="stack" style={{ gap: 8 }}>
              <input
                className="input mono"
                placeholder={`主控地址（例如 ${primaryLanUrl}）`}
                value={targetCloud}
                onChange={(e) => setTargetCloud(e.target.value)}
              />
              <div className="grid g-2" style={{ gap: 8 }}>
                <input className="input" placeholder="本机昵称" value={nodeName} onChange={(e) => setNodeName(e.target.value)} />
                <input className="input mono" type="password" placeholder="固定 Token（可选）" value={pairToken} onChange={(e) => setPairToken(e.target.value)} />
              </div>
              <button className="btn sm primary" disabled={pairing || !targetCloud.trim()} onClick={() => void doDirectPair(targetCloud)}>
                <Link2 />
                {pairing ? "连接中…" : "直连上线"}
              </button>
            </div>
          ) : (
            <>
              <div className="code">{cmds[tab]}</div>
              <button
                className="btn sm primary"
                onClick={() => {
                  void navigator.clipboard?.writeText(cmds[tab]);
                  showToast("命令已复制到剪贴板");
                }}
              >
                <Copy />
                复制命令
              </button>
            </>
          )}
        </div>
      </div>

      {/* Connected & Paired Devices Grid */}
      <div className="grid g-3">
        {mergedDevices.map(({ nodeId, node, paired }) => {
          const isLocal = nodeId === localNodeId;
          const isRevoked = paired?.status === "revoked";
          const online = Boolean(node?.online) && !isRevoked;
          const displayName = node?.displayName ?? paired?.displayName ?? nodeId;
          const platform = node?.osPlatform ?? paired?.osPlatform ?? "win32";
          const running = node?.sessions.filter((s) => s.state === "running" || s.state === "thinking").length ?? 0;
          const visibleAdapters = (node?.adapters ?? []).filter(
            (a) => a.installed && !(settings.hiddenAgents ?? []).includes(a.type)
          );

          return (
            <div key={nodeId} className="card card-pad stack" style={{ gap: 14, opacity: online ? 1 : 0.72 }}>
              <div className="hstack" style={{ gap: 14 }}>
                <span className="dev-icon" style={{ width: 46, height: 46 }}>
                  <OsIcon platform={platform} tags={node?.tags ?? []} />
                  <span className={`dot ${online ? "ok" : isRevoked ? "err" : "muted"}`} />
                </span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="hstack" style={{ gap: 8, flexWrap: "wrap" }}>
                    <span style={{ fontWeight: 800, fontSize: 15 }} className="truncate">{displayName}</span>
                    {isLocal && <span className="pill sm ok">此电脑</span>}
                    {paired && !isLocal && (
                      <span className={`pill sm ${isRevoked ? "err" : "ok"}`}>
                        {isRevoked ? "已吊销" : "已配对"}
                      </span>
                    )}
                  </div>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {isRevoked
                      ? "无访问权限（已吊销）"
                      : online
                        ? "在线"
                        : `离线 · ${relTime(node?.lastHeartbeatAt ?? paired?.lastSeenAt)}`}
                    {" · "}
                    {platform} {node?.arch ?? ""}
                  </div>
                </div>
              </div>

              <div className="hstack" style={{ gap: 6, minHeight: 38, flexWrap: "wrap" }}>
                {visibleAdapters.map((a) => {
                  const st = node?.sessions.find((s) => s.adapterType === a.type && (s.state === "running" || s.state === "thinking"))?.state;
                  return (
                    <span key={a.type} title={a.displayName} className="hstack" style={{ gap: 4, position: "relative" }}>
                      <AgentIcon type={a.type} size={30} />
                      <span style={{ position: "absolute", right: -2, bottom: -2 }}>
                        <StateDot state={online ? (st ?? "idle") : "offline"} />
                      </span>
                    </span>
                  );
                })}
                {visibleAdapters.length === 0 && <span className="dim">{isRevoked ? "已断开同步" : "暂无开启的 Agent"}</span>}
              </div>

              <div className="divider" />
              <div className="row-between" style={{ fontSize: 12.5, gap: 8 }}>
                <span className="hstack muted truncate" style={{ gap: 6 }}>
                  {!isRevoked && online ? (
                    <ShieldCheck style={{ width: 15, height: 15, color: "var(--ok)", flexShrink: 0 }} />
                  ) : (
                    <ShieldOff style={{ width: 15, height: 15, color: isRevoked ? "var(--err)" : undefined, flexShrink: 0 }} />
                  )}
                  <span className="truncate">
                    {isRevoked ? "已禁止接入" : online ? `已允许访问 · ${policy ? TIER_LABEL[policy.tier] : "默认"}` : `${running}/${node?.sessions.length ?? 0} 会话`}
                  </span>
                </span>
                <div className="hstack" style={{ gap: 4, flexShrink: 0 }}>
                  {!isLocal && !isRevoked && (
                    <button
                      className="btn sm ghost"
                      title="吊销该电脑访问权限并立即断开"
                      onClick={async () => {
                        const ok = await setDeviceAccess(nodeId, "revoke");
                        showToast(ok ? `已吊销 ${displayName} 的访问权限` : "操作失败");
                      }}
                    >
                      <Ban style={{ width: 13, height: 13 }} />
                      吊销
                    </button>
                  )}
                  {!isLocal && isRevoked && (
                    <button
                      className="btn sm primary"
                      onClick={async () => {
                        const ok = await setDeviceAccess(nodeId, "allow");
                        showToast(ok ? `已恢复 ${displayName} 访问权限` : "操作失败");
                      }}
                    >
                      <CheckCircle2 style={{ width: 13, height: 13 }} />
                      恢复
                    </button>
                  )}
                  {!isLocal && (!online || isRevoked) && (
                    <button
                      className="btn sm ghost icon"
                      title="移除设备记录"
                      onClick={async () => {
                        const ok = await setDeviceAccess(nodeId, "remove");
                        showToast(ok ? `已移除 ${displayName}` : "移除失败");
                      }}
                    >
                      <Trash2 style={{ width: 13, height: 13 }} />
                    </button>
                  )}
                  {isLocal && (
                    <span className="muted num" style={{ fontSize: 12 }}>
                      {running} 运行 / {node?.sessions.length ?? 0} 会话
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {pwdModalOpen && (
        <PasswordModal
          enabled={Boolean(authInfo?.passwordEnabled)}
          onClose={() => setPwdModalOpen(false)}
          onSubmit={async (newPwd, curPwd) => {
            const res = await setCloudPassword(newPwd, curPwd);
            if (res.ok) {
              setPwdModalOpen(false);
              showToast(res.passwordEnabled ? "云端访问密码锁已开启 ✓" : "已关闭密码锁");
            }
            return res;
          }}
        />
      )}
      {toast}
    </div>
  );
}

function PasswordModal({
  enabled,
  onClose,
  onSubmit,
}: {
  enabled: boolean;
  onClose: () => void;
  onSubmit: (newPassword: string, currentPassword?: string) => Promise<{ ok: boolean; error?: string }>;
}) {
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async (pwdValue: string) => {
    setBusy(true);
    setErr(null);
    const r = await onSubmit(pwdValue, cur || undefined);
    setBusy(false);
    if (!r.ok) setErr(r.error ?? "操作失败");
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" style={{ width: 440 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="modal-title hstack" style={{ gap: 8 }}>
            <Lock style={{ width: 16, height: 16, color: "#93c5fd" }} />
            {enabled ? "修改或关闭公网密码锁" : "开启自托管公网密码锁"}
          </div>
          <button className="btn ghost icon sm" onClick={onClose}>
            <X />
          </button>
        </div>
        <div className="modal-body stack" style={{ gap: 12 }}>
          <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.6 }}>
            密码通过 <code className="mono">scrypt</code> 哈希保存在本机 <code className="mono">~/.kivo/cloud-config.json</code>。开启后，通过浏览器或远程桌面端访问此主控时需先输入密码解锁。
          </div>
          {enabled && (
            <div className="field">
              <div className="field-label">当前密码</div>
              <input className="input" type="password" value={cur} onChange={(e) => setCur(e.target.value)} placeholder="验证当前密码" />
            </div>
          )}
          <div className="field">
            <div className="field-label">{enabled ? "新密码（至少 4 位）" : "设置访问密码（至少 4 位）"}</div>
            <input className="input" type="password" autoFocus={!enabled} value={next} onChange={(e) => setNext(e.target.value)} placeholder="输入新密码…" />
          </div>
          {err && <div style={{ color: "var(--err)", fontSize: 12.5 }}>{err}</div>}
        </div>
        <div className="modal-foot">
          {enabled && (
            <button className="btn danger ghost" disabled={busy || !cur.trim()} onClick={() => void save("")}>
              关闭密码锁
            </button>
          )}
          <span className="grow" />
          <button className="btn ghost" onClick={onClose}>取消</button>
          <button className="btn primary" disabled={busy || next.trim().length < 4 || (enabled && !cur.trim())} onClick={() => void save(next)}>
            {busy ? "保存中…" : "保存密码"}
          </button>
        </div>
      </div>
    </div>
  );
}
