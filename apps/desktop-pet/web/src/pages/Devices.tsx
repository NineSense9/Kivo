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
  const codeMatch = withoutUrl.match(/(?:配对码[^\d]*)?(\d{3}[\s-]?\d{3})\b/);
  const code = codeFromUrl ?? (codeMatch ? codeMatch[1].replace(/\D/g, "") : undefined);
  return { ...(url ? { url } : {}), ...(code && code.length === 6 ? { code } : {}) };
}

export function Devices({navigate,manage}:{navigate:(path:string)=>void;manage:()=>void}) {
  const [pairingPage,setPairingPage] = useState(false);
  const {
    settings,
    serverInfo,
    authInfo,
    tick,
    getLocalUplink,
    pairLocalNode,
    pairWithCodeOnLocalNode,
    generatePairingCode,
    setRequirePairing,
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
    return [{ url: settings.cloudUrl, kind: "lan" as const, label: "当前主控地址" }];
  }, [serverInfo?.lanEndpoints, serverInfo?.lanUrls, settings.cloudUrl]);

  const activeEndpoint = endpoints.find((e) => e.url === pickedEndpointUrl) ?? endpoints[0];
  const primaryLanUrl = activeEndpoint?.url ?? settings.cloudUrl;
  const qrMatrix = useMemo(() => {
    if (!activeCode || !showQr) return null;
    return encodeQrMatrix(`${primaryLanUrl.replace(/\/+$/, "")}/#/?pair=${activeCode.code}`);
  }, [activeCode, primaryLanUrl, showQr]);
  const wsEndpoint = `${primaryLanUrl.replace(/^http/, "ws").replace(/\/+$/, "")}/ws/node`;
  const tokenLineWin = pairToken.trim() ? `\n$env:KIVO_CLOUD_TOKEN="${pairToken.trim()}"` : "";
  const tokenLineUnix = pairToken.trim() ? ` \\\n  KIVO_CLOUD_TOKEN="${pairToken.trim()}"` : "";

  const cmds: Record<"win" | "unix" | "docker", string> = {
    win: `$env:KIVO_CLOUD_URL="${wsEndpoint}"\n$env:KIVO_NODE_NAME="${nodeName || "Windows-PC"}"${tokenLineWin}\nnpm run dev:daemon`,
    unix: `KIVO_CLOUD_URL="${wsEndpoint}" \\\n  KIVO_NODE_NAME="${nodeName || "MacBook"}"${tokenLineUnix} \\\n  npm run dev:daemon`,
    docker: `git clone https://github.com/NineSense9/Kivo.git && cd Kivo\ncp deploy/.env.example deploy/.env\ndocker compose -f deploy/docker-compose.yml up -d --build`,
  };

  const hasLock = !!(authInfo?.passwordEnabled || serverInfo?.requiresConsoleToken);
  const hasPairing = !!(authInfo?.requirePairing || serverInfo?.requiresNodeToken);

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

  if (!pairingPage) return <DeviceFleet navigate={navigate} manage={manage} pair={()=>setPairingPage(true)}/>;
  return (
    <div className="page-inner pairing-page">
      <button className="btn ghost sm" onClick={()=>{setPairToken("");setPairCodeInput("");setPairingPage(false)}}><ArrowLeft/>返回设备</button>
      <div className="page-head">
        <div>
          <div className="page-title">添加设备与访问设置</div>
          <div className="page-desc">{serverInfo?.localOnly ? "当前仅允许本机访问。完成下方三步后，即可连接另一台电脑。" : "在主控生成一次性配对码，再到另一台电脑输入。"}</div>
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
            {authInfo?.passwordEnabled ? "密码锁已开启" : "设置主控密码"}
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

          {serverInfo?.localOnly && <section className="pair-checklist">
            <strong>开启局域网连接</strong>
            <span data-done={hasLock}>{hasLock?"✓":"1"}　保护主控访问</span>
            <span data-done={hasPairing}>{hasPairing?"✓":"2"}　限制未配对设备</span>
            <span>3　重启后台后，在这里复制地址</span>
            {!hasLock?<button className="btn sm" onClick={()=>setPwdModalOpen(true)}>设置密码</button>:
              hasPairing?<button className="btn sm primary" onClick={()=>navigate("/deliveries")}>前往后台管理</button>:
              <small>打开下方「仅允许已配对设备接入」开关。</small>}
          </section>}
          {!serverInfo?.localOnly && endpoints.length > 1 && (
            <div className="stack" style={{ gap: 6 }}>
              <div className="dim" style={{ fontSize: 11.5 }}>选择连接通道（同一 Wi-Fi 选局域网，跨网/寝室外选 Tailscale 或 ZeroTier）</div>
              <div className="hstack" style={{ gap: 6, flexWrap: "wrap" }}>
                {endpoints.map((ep) => (
                  <button
                    key={ep.url}
                    type="button"
                    className={`btn sm${ep.url === primaryLanUrl ? " primary" : ""}`}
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
          {!serverInfo?.localOnly && activeCode ? (
            <div className="pair-code-box" style={{ alignItems: "center", gap: 14 }}>
              {qrMatrix && (
                <div
                  style={{
                    padding: 8,
                    borderRadius: 10,
                    background: "#ffffff",
                    border: "1px solid rgba(148,163,184,0.28)",
                    flexShrink: 0,
                    lineHeight: 0,
                  }}
                  title="手机或副机扫码打开配对入口"
                >
                  <svg
                    width={92}
                    height={92}
                    viewBox={`-2 -2 ${qrMatrix.length + 4} ${qrMatrix.length + 4}`}
                    role="img"
                    aria-label="设备配对二维码"
                  >
                    <rect x={-2} y={-2} width={qrMatrix.length + 4} height={qrMatrix.length + 4} fill="#ffffff" />
                    <path d={encodeQrSvgPath(qrMatrix)} fill="#0f172a" />
                  </svg>
                </div>
              )}
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="dim" style={{ fontSize: 11, marginBottom: 2 }}>
                  6 位一次性配对码 · {fmtClock(activeCode.remainSec)} 后失效 · {activeEndpoint?.label ?? "直连"}
                </div>
                <div className="pair-code-digits mono">{formatCode(activeCode.code)}</div>
                <div className="dim mono truncate" style={{ fontSize: 11.5, marginTop: 4 }} title={primaryLanUrl}>
                  主控地址：{primaryLanUrl}
                </div>
              </div>
              <div className="stack" style={{ gap: 6 }}>
                <button
                  className="btn sm primary"
                  onClick={() => {
                    const txt = `主控地址：${primaryLanUrl}\n配对码：${activeCode.code}`;
                    void navigator.clipboard?.writeText(txt);
                    showToast("已复制地址与配对码（在副机任意输入框直接粘贴即可自动拆分）");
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
            <button className="btn primary" disabled={genBusy || serverInfo?.localOnly || link.cloud !== "online"} onClick={() => void onGenerateCode()}>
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
                  placeholder="主控地址（支持直接粘贴整段配对文本）"
                  value={targetCloud}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v.includes("\n") || v.includes("配对码") || v.includes("?pair=")) {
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
                      showToast("已自动拆分填入主控地址与 6 位配对码 ✓");
                    }
                  }}
                />
                <input
                  className="input mono"
                  inputMode="numeric" autoComplete="one-time-code"
                  placeholder="6 位配对码"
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
                      showToast("已自动拆分填入主控地址与 6 位配对码 ✓");
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void doPairByCode();
                  }}
                />
              </div>
              <div className="hstack" style={{ gap: 8 }}>
                <input className="input grow" placeholder="此设备的显示名称" value={nodeName} onChange={(e) => setNodeName(e.target.value)} />
                <button className="btn primary" disabled={!canPair} onClick={() => void doPairByCode()}>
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
            {enabled ? "修改或关闭主控密码锁" : "设置主控访问密码"}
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
