import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Cloud,
  Copy,
  KeyRound,
  Link2,
  Lock,
  LockOpen,
  Globe2,
  QrCode,
  RefreshCw,
  RotateCcw,
  Wifi,
  X,
} from "lucide-react";
import { DeviceFleet } from "../components/DeviceFleet";
import { Dialog } from "../components/Desk";
import { Switch, useToast } from "../components/ui";
import { fmtClock } from "../lib/format";
import { hashQuery } from "../lib/router";
import { encodeQrMatrix, encodeQrSvgPath } from "../lib/qrcode";
import { useKivo } from "../lib/store";

function formatCode(code: string): string {
  const digits = code.replace(/\D/g, "");
  return digits.length === 6 ? `${digits.slice(0, 3)} ${digits.slice(3)}` : code;
}

export function parseCombinedPairingText(text: string): { url?: string; code?: string } {
  const raw = String(text ?? "").trim();
  if (!raw) return {};
  const urlMatch = raw.match(/https?:\/\/[^\s"'<>]+/i);
  let url = urlMatch ? urlMatch[0].replace(/\/+$/, "") : undefined;
  let codeFromUrl: string | undefined;
  if (url) {
    const qMatch = url.match(/[?&]pair=(\d{6})\b/);
    if (qMatch) codeFromUrl = qMatch[1];
    url = url.replace(/\/?#\/\?pair=\d{6}.*$/i, "").replace(/\?pair=\d{6}.*$/i, "").replace(/\/+$/, "");
  }
  const withoutUrl = urlMatch ? raw.replace(urlMatch[0], " ") : raw;
  const codeMatch = withoutUrl.match(/(?:(?:配对|关联)码[^\d]*)?(\d{3}[\s-]?\d{3})\b/);
  const code = codeFromUrl ?? (codeMatch ? codeMatch[1].replace(/\D/g, "") : undefined);
  return { ...(url ? { url } : {}), ...(code && code.length === 6 ? { code } : {}) };
}

export function Devices({navigate,manage}:{navigate:(path:string)=>void;manage:()=>void}) {
  const [pairingPage,setPairingPage] = useState(false);
  const {
    settings,
    serverInfo,
    authInfo,
    peerLinks,
    tick,
    getLocalUplink,
    pairLocalNode,
    pairWithCodeOnLocalNode,
    generatePairingCode,
    setRequirePairing,
    setCloudPassword,
    unpairPeer,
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
  const [confirmUnpair, setConfirmUnpair] = useState<{ peerId: string; displayName: string } | null>(null);
  const [pickedEndpointUrl, setPickedEndpointUrl] = useState("");
  const [showQr, setShowQr] = useState(true);

  void tick;

  useEffect(() => {
    const qrPair = hashQuery().get("pair");
    if (qrPair && /^\d{6}$/.test(qrPair)) {
      setPairingPage(true);
      setTab("code");
      setPairCodeInput(qrPair);
      if (/^https?:\/\//i.test(window.location.origin)) {
        setTargetCloud((prev) => prev || window.location.origin);
      }
    }
  }, []);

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

  const endpoints = useMemo(() => {
    if (serverInfo?.lanEndpoints?.length) return serverInfo.lanEndpoints;
    if (serverInfo?.lanUrls?.length) {
      return serverInfo.lanUrls.map((url) => ({
        url,
        kind: /:\/\/100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(url) ? ("tailscale" as const) : ("lan" as const),
        label: /:\/\/100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(url) ? "Tailscale 异网直连" : "局域网直连",
      }));
    }
    return [{ url: settings.cloudUrl, kind: "lan" as const, label: "当前本机地址" }];
  }, [serverInfo?.lanEndpoints, serverInfo?.lanUrls, settings.cloudUrl]);

  const activeEndpoint = endpoints.find((e) => e.url === pickedEndpointUrl) ?? endpoints[0];
  const primaryLanUrl = activeEndpoint?.url ?? settings.cloudUrl;
  const wsEndpoint = `${primaryLanUrl.replace(/^http/, "ws").replace(/\/+$/, "")}/ws/node`;
  const tokenLineWin = pairToken.trim() ? `\n$env:KIVO_CLOUD_TOKEN="${pairToken.trim()}"` : "";
  const tokenLineUnix = pairToken.trim() ? ` \\\n  KIVO_CLOUD_TOKEN="${pairToken.trim()}"` : "";

  const cmds: Record<"win" | "unix" | "docker", string> = {
    win: `$env:KIVO_CLOUD_URL="${wsEndpoint}"\n$env:KIVO_NODE_NAME="${nodeName || "Windows-PC"}"${tokenLineWin}\nnpm run dev:daemon`,
    unix: `KIVO_CLOUD_URL="${wsEndpoint}" \\\n  KIVO_NODE_NAME="${nodeName || "MacBook"}"${tokenLineUnix} \\\n  npm run dev:daemon`,
    docker: `git clone https://github.com/NineSense9/Kivo.git && cd Kivo\ncp deploy/.env.example deploy/.env\ndocker compose -f deploy/docker-compose.yml up -d --build`,
  };

  const [genEndpoints, setGenEndpoints] = useState<Array<{ url: string; kind: "lan" | "tailscale" | "zerotier"; label: string }>>([]);
  const mergedEndpoints = genEndpoints.length > 0 && !(serverInfo?.lanEndpoints?.length) ? genEndpoints : endpoints;
  const resolvedEndpoint = mergedEndpoints.find((e) => e.url === pickedEndpointUrl) ?? mergedEndpoints[0] ?? activeEndpoint;
  const resolvedLanUrl = resolvedEndpoint?.url ?? primaryLanUrl;
  const resolvedQrMatrix = useMemo(() => {
    if (!activeCode || !showQr) return null;
    return encodeQrMatrix(`${resolvedLanUrl.replace(/\/+$/, "")}/#/?pair=${activeCode.code}`);
  }, [activeCode, resolvedLanUrl, showQr]);

  const onGenerateCode = async () => {
    setGenBusy(true);
    const r = await generatePairingCode();
    setGenBusy(false);
    if (r.ok && r.code && r.expiresAt) {
      setLocalCode({ code: r.code, expiresAt: r.expiresAt });
      const returnedEps = (r as { lanEndpoints?: Array<{ url: string; kind: "lan" | "tailscale" | "zerotier"; label: string }> }).lanEndpoints;
      if (Array.isArray(returnedEps) && returnedEps.length > 0) {
        setGenEndpoints(returnedEps);
      }
      showToast(`已生成 6 位关联码：${formatCode(r.code)}（5 分钟内一次有效）`);
    } else {
      showToast(r.error ?? "生成失败，请确认本机后台服务在线");
    }
  };

  const codeDigits = pairCodeInput.replace(/[ -]/g, "");
  const canPair = !pairing && !!targetCloud.trim() && /^\d{6}$/.test(codeDigits);
  const doPairByCode = async () => {
    if (!canPair) return;
    setPairing(true);
    const res = await pairWithCodeOnLocalNode({
      cloudUrl: targetCloud,
      code: codeDigits,
      displayName: nodeName,
    });
    setPairing(false);
    if (res.ok) {
      setPairCodeInput("");
      showToast("关联成功！已建立对等双向连接并自动同步配置 ✓");
      setTimeout(() => void getLocalUplink().then((u) => u && setCurrentUplink(u)), 800);
    } else {
      showToast(res.error ?? "关联失败");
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
    showToast(ok ? `已连接到控制面 ${urlToPair}` : "连接失败，请确认地址可访问");
    setTimeout(() => void getLocalUplink().then((u) => u && setCurrentUplink(u)), 800);
  };

  if (!pairingPage) return <DeviceFleet navigate={navigate} manage={manage} pair={()=>setPairingPage(true)}/>;
  return (
    <div className="page-inner pairing-page">
      <button className="btn ghost sm" onClick={()=>{setPairToken("");setPairCodeInput("");setPairingPage(false)}}><ArrowLeft/>返回设备中心</button>
      <div className="page-head">
        <div>
          <div className="page-title">关联设备与访问设置</div>
          <div className="page-desc">
            对等关联架构 · 无主副机之分。任意一台电脑生成 6 位关联码、另一台输入后，两端自动双向同步权限、备忘录、提示词库、托管 Skill、设备名与模型配置；原始会话日志始终只留在本机，仅近 48 小时活跃会话的脱敏交接卡会发给已关联设备（可在偏好设置关闭）。断电换 IP 后自动寻址重连。
          </div>
        </div>
        <div className="page-actions">
          {resolvedLanUrl && !resolvedLanUrl.includes("127.0.0.1") && (
            <button
              className="btn sm"
              onClick={() => {
                void navigator.clipboard?.writeText(resolvedLanUrl);
                showToast(`已复制本机局域网地址：${resolvedLanUrl}`);
              }}
              title="复制本机地址"
            >
              <Wifi />
              {resolvedLanUrl.replace(/^http:\/\//, "")}
              <Copy style={{ width: 12, height: 12 }} />
            </button>
          )}
          <button
            className={`btn sm${authInfo?.passwordEnabled ? " primary" : ""}`}
            disabled={link.cloud !== "online"}
            onClick={() => setPwdModalOpen(true)}
          >
            {authInfo?.passwordEnabled ? <Lock /> : <LockOpen />}
            {authInfo?.passwordEnabled ? "远程网页锁已开启" : "远程网页密码（可选）"}
          </button>
        </div>
      </div>

      {/* Two-column symmetric peer association command deck */}
      <div className="grid g-2" style={{ marginBottom: 18 }}>
        <div className="card card-pad stack" style={{ gap: 14 }}>
          <div className="row-between">
            <div>
              <div style={{ fontWeight: 800, fontSize: 15 }}>生成本机关联码</div>
              <div className="muted" style={{ fontSize: 12 }}>一键生成 6 位一次性关联码或扫码，与另一台电脑建立对等双向信任</div>
            </div>
            {link.cloud === "online" && (
              <span className="pill sm ok">
                <Cloud style={{ width: 12, height: 12 }} />
                本机对等就绪
              </span>
            )}
          </div>

          {mergedEndpoints.length > 1 && (
            <div className="stack" style={{ gap: 6 }}>
              <div className="dim" style={{ fontSize: 11.5 }}>选择关联通道（同一 Wi-Fi 选局域网，跨网/寝室外选 Tailscale 或 ZeroTier）</div>
              <div className="hstack" style={{ gap: 6, flexWrap: "wrap" }}>
                {mergedEndpoints.map((ep) => (
                  <button
                    key={ep.url}
                    type="button"
                    className={`btn sm${ep.url === resolvedLanUrl ? " primary" : ""}`}
                    onClick={() => setPickedEndpointUrl(ep.url)}
                    title={ep.label}
                  >
                    {ep.kind === "lan" ? <Wifi style={{ width: 13, height: 13 }} /> : <Globe2 style={{ width: 13, height: 13 }} />}
                    <span>{ep.kind === "tailscale" ? "Tailscale" : ep.kind === "zerotier" ? "ZeroTier" : "局域网"}</span>
                    <span className="mono" style={{ opacity: 0.85, fontSize: 11.5 }}>{ep.url.replace(/^https?:\/\//, "")}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {activeCode ? (
            <div className="pair-code-box" style={{ alignItems: "center", gap: 14 }}>
              {resolvedQrMatrix && (
                <div
                  style={{
                    padding: 8,
                    borderRadius: 10,
                    background: "#ffffff",
                    border: "1px solid rgba(148,163,184,0.28)",
                    flexShrink: 0,
                    lineHeight: 0,
                  }}
                  title="另一台设备或手机扫码打开关联入口"
                >
                  <svg
                    width={92}
                    height={92}
                    viewBox={`-2 -2 ${resolvedQrMatrix.length + 4} ${resolvedQrMatrix.length + 4}`}
                    role="img"
                    aria-label="设备关联二维码"
                  >
                    <rect x={-2} y={-2} width={resolvedQrMatrix.length + 4} height={resolvedQrMatrix.length + 4} fill="#ffffff" />
                    <path d={encodeQrSvgPath(resolvedQrMatrix)} fill="#0f172a" />
                  </svg>
                </div>
              )}
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="dim" style={{ fontSize: 11, marginBottom: 2 }}>
                  6 位一次性关联码 · {fmtClock(activeCode.remainSec)} 后失效 · {resolvedEndpoint?.label ?? "直连"}
                </div>
                <div className="pair-code-digits mono">{formatCode(activeCode.code)}</div>
                <div className="dim mono truncate" style={{ fontSize: 11.5, marginTop: 4 }} title={resolvedLanUrl}>
                  设备地址：{resolvedLanUrl}
                </div>
              </div>
              <div className="stack" style={{ gap: 6 }}>
                <button
                  className="btn sm primary"
                  onClick={() => {
                    const txt = `设备地址：${resolvedLanUrl}\n关联码：${activeCode.code}`;
                    void navigator.clipboard?.writeText(txt);
                    showToast("已复制地址与关联码（在另一台电脑任意输入框直接粘贴即可自动拆分）");
                  }}
                >
                  <Copy />
                  复制
                </button>
                <div className="hstack" style={{ gap: 4 }}>
                  <button
                    type="button"
                    className="btn sm ghost"
                    title={showQr ? "收起二维码" : "显示扫码二维码"}
                    onClick={() => setShowQr((v) => !v)}
                  >
                    <QrCode />
                  </button>
                  <button className="btn sm ghost" disabled={genBusy} onClick={() => void onGenerateCode()}>
                    <RefreshCw />
                    换码
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <button className="btn primary" disabled={genBusy || link.cloud !== "online"} onClick={() => void onGenerateCode()}>
              <KeyRound />
              {genBusy ? "生成中…" : "生成 6 位关联码"}
            </button>
          )}

          <div className="row-between" style={{ paddingTop: 4, borderTop: "1px solid var(--line-1)" }}>
            <div>
              <div style={{ fontWeight: 650, fontSize: 13 }}>仅允许已关联设备接入</div>
              <div className="muted" style={{ fontSize: 11.5 }}>开启后，局域网/异网上的陌生设备必须验证 6 位关联码才能建立连接</div>
            </div>
            <Switch
              on={Boolean(authInfo?.requirePairing)}
              disabled={link.cloud !== "online"}
              onChange={async (on) => {
                const ok = await setRequirePairing(on);
                showToast(ok ? (on ? "已开启严格关联验证" : "已关闭严格关联验证") : "设置失败");
              }}
            />
          </div>
        </div>

        <div className="card card-pad stack" style={{ gap: 12 }}>
          <div className="row-between">
            <div>
              <div style={{ fontWeight: 800, fontSize: 15 }}>关联另一台设备</div>
              <div className="muted" style={{ fontSize: 12 }}>输入对方电脑的地址与 6 位关联码，两端各自保持独立运行并实时互连</div>
            </div>
            {(!/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/*$/i.test(settings.cloudUrl) ||
              (currentUplink?.cloudUrl && !currentUplink.cloudUrl.includes("127.0.0.1"))) && (
              <button className="btn sm ghost" onClick={() => void doDirectPair("http://127.0.0.1:4730")} title="恢复本机对等控制面">
                <RotateCcw />
                恢复本机独立控制
              </button>
            )}
          </div>

          <div className="tl-tabs" role="tablist">
            <button className={`tl-tab${tab === "code" ? " on" : ""}`} onClick={() => setTab("code")}>6 位关联码</button>
            <button className={`tl-tab${tab === "direct" ? " on" : ""}`} onClick={() => setTab("direct")}>高级直连</button>
            <button className={`tl-tab${tab === "win" ? " on" : ""}`} onClick={() => setTab("win")}>Win CLI</button>
            <button className={`tl-tab${tab === "unix" ? " on" : ""}`} onClick={() => setTab("unix")}>Mac/Linux</button>
            <button className={`tl-tab${tab === "docker" ? " on" : ""}`} onClick={() => setTab("docker")}>Docker</button>
          </div>

          {tab === "code" ? (
            <div className="stack" style={{ gap: 8 }}>
              <div className="grid g-2" style={{ gap: 8 }}>
                <input
                  className="input mono"
                  placeholder="对方设备地址（支持直接粘贴整段文本）"
                  value={targetCloud}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v.includes("\n") || v.includes("配对码") || v.includes("关联码") || v.includes("?pair=")) {
                      const parsed = parseCombinedPairingText(v);
                      if (parsed.url) setTargetCloud(parsed.url);
                      else setTargetCloud(v);
                      if (parsed.code) setPairCodeInput(parsed.code);
                      return;
                    }
                    setTargetCloud(v);
                  }}
                  onPaste={(e) => {
                    const text = e.clipboardData?.getData("text") ?? "";
                    const parsed = parseCombinedPairingText(text);
                    if (parsed.url && parsed.code) {
                      e.preventDefault();
                      setTargetCloud(parsed.url);
                      setPairCodeInput(parsed.code);
                      showToast("已自动拆分填入设备地址与 6 位关联码 ✓");
                    }
                  }}
                />
                <input
                  className="input mono"
                  inputMode="numeric" autoComplete="one-time-code"
                  placeholder="6 位关联码"
                  maxLength={8}
                  value={pairCodeInput}
                  onChange={(e) => setPairCodeInput(e.target.value)}
                  onPaste={(e) => {
                    const text = e.clipboardData?.getData("text") ?? "";
                    const parsed = parseCombinedPairingText(text);
                    if (parsed.url && parsed.code) {
                      e.preventDefault();
                      setTargetCloud(parsed.url);
                      setPairCodeInput(parsed.code);
                      showToast("已自动拆分填入设备地址与 6 位关联码 ✓");
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void doPairByCode();
                  }}
                />
              </div>
              <div className="hstack" style={{ gap: 8 }}>
                <input className="input grow" placeholder="本机显示名称（可选，如 主力台式机）" value={nodeName} onChange={(e) => setNodeName(e.target.value)} />
                <button className="btn primary" disabled={!canPair} onClick={() => void doPairByCode()}>
                  <Link2 />
                  {pairing ? "关联中…" : "验证并双向关联"}
                </button>
              </div>
              <div className="dim" style={{ fontSize: 11.5 }}>
                关联后任意一台电脑关机或休眠都不影响另一台独立运行；路由器断电重分 IP 后会通过 HMAC 广播自动重连。
              </div>
            </div>
          ) : tab === "direct" ? (
            <div className="stack" style={{ gap: 8 }}>
              <input
                className="input mono"
                placeholder={`远程服务器地址（例如 ${resolvedLanUrl}）`}
                value={targetCloud}
                onChange={(e) => setTargetCloud(e.target.value)}
              />
              <div className="grid g-2" style={{ gap: 8 }}>
                <input className="input" placeholder="本机名称" value={nodeName} onChange={(e) => setNodeName(e.target.value)} />
                <input className="input mono" type="password" placeholder="固定 Token（可选）" value={pairToken} onChange={(e) => setPairToken(e.target.value)} />
              </div>
              <button className="btn sm primary" disabled={pairing || !targetCloud.trim()} onClick={() => void doDirectPair(targetCloud)}>
                <Link2 />
                {pairing ? "连接中…" : "连接自建服务器"}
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

      {peerLinks.length > 0 && (
        <div className="card card-pad stack" style={{ gap: 10, marginBottom: 18 }}>
          <div className="row-between">
            <div>
              <div style={{ fontWeight: 750, fontSize: 14 }}>已建立对等关联的设备 ({peerLinks.length})</div>
              <div className="muted" style={{ fontSize: 12 }}>端到端 HMAC 鉴权 + AES-256-GCM 配置加密同步 · 支持断电换 IP 免泄密自动寻址</div>
            </div>
          </div>
          <div className="stack" style={{ gap: 8 }}>
            {peerLinks.map((p) => (
              <div
                key={p.peerId}
                className="row-between"
                style={{
                  padding: "10px 12px",
                  borderRadius: 9,
                  border: "1px solid var(--line-1)",
                  background: "var(--bg-1)",
                  gap: 12,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div className="hstack" style={{ gap: 8 }}>
                    <span className={"dot " + (p.online ? "ok" : "muted")} />
                    <strong style={{ fontSize: 13.5 }}>{p.displayName}</strong>
                    <span className="pill sm">
                      {p.channelKind === "tailscale"
                        ? "Tailscale 异网直连"
                        : p.online
                          ? "局域网对等直连"
                          : "离线 · 自动寻址中"}
                    </span>
                  </div>
                  <div className="dim mono truncate" style={{ fontSize: 11.5, marginTop: 3 }}>
                    {p.activeEndpoint ?? p.endpoints[0] ?? "等待发现"} · 节点 ID {p.nodeId}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn sm ghost"
                  onClick={() => setConfirmUnpair({ peerId: p.peerId, displayName: p.displayName })}
                >
                  解除关联
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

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
      {confirmUnpair && (
        <Dialog
          title="解除对等设备关联"
          onClose={() => setConfirmUnpair(null)}
          actions={
            <>
              <button type="button" className="btn ghost" onClick={() => setConfirmUnpair(null)}>
                取消
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={async () => {
                  const target = confirmUnpair;
                  setConfirmUnpair(null);
                  const ok = await unpairPeer(target.peerId);
                  showToast(ok ? `已解除与 ${target.displayName} 的关联` : "解除关联失败");
                }}
              >
                解除关联
              </button>
            </>
          }
        >
          <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.65, color: "var(--text-1)" }}>
            确认解除与设备 <b>{confirmUnpair.displayName}</b> 的对等关联吗？解除后两端将停止跨机状态、提示词与备忘录同步。
          </p>
        </Dialog>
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
            {enabled ? "修改或关闭远程网页密码锁" : "设置远程浏览器访问密码（可选）"}
          </div>
          <button className="btn ghost icon sm" onClick={onClose}>
            <X />
          </button>
        </div>
        <div className="modal-body stack" style={{ gap: 12 }}>
          <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.6 }}>
            两台安装 Kivo 桌面端的电脑通过 6 位关联码即可直接建立对等加密连接，无需密码。此密码仅在你希望用手机/平板浏览器打开本机 Web 界面时使用（以 <code className="mono">scrypt</code> 哈希保存在本机 <code className="mono">~/.kivo/cloud-config.json</code>）。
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
