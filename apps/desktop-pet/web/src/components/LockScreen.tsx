import { useState } from "react";
import { KeyRound, Lock, RotateCcw } from "lucide-react";
import { KivoAvatar } from "./ui";
import { useKivo } from "../lib/store";

export function LockScreen() {
  const { loginCloud, settings, updateSettings } = useKivo();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async () => {
    if (!password.trim() || busy) return;
    setBusy(true);
    setErr(null);
    const res = await loginCloud(password);
    setBusy(false);
    if (!res.ok) {
      setErr(res.error ?? "密码错误");
    } else {
      setPassword("");
    }
  };

  return (
    <div className="lock-overlay">
      <div className="card lock-card">
        <KivoAvatar mood="idle" size={88} />
        <div style={{ textAlign: "center" }}>
          <div style={{ fontWeight: 800, fontSize: 18 }}>Kivo 云端已加锁</div>
          <div className="muted" style={{ fontSize: 12.5, marginTop: 4 }}>
            请输入你在 <span className="mono">{settings.cloudUrl}</span> 设置的访问密码
          </div>
        </div>
        <div className="stack" style={{ width: "100%", gap: 10 }}>
          <input
            className="input"
            type="password"
            autoFocus
            placeholder="输入访问密码…"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void submit();
            }}
          />
          {err && <div style={{ color: "var(--err)", fontSize: 12.5, textAlign: "center" }}>{err}</div>}
          <button className="btn primary" style={{ width: "100%" }} disabled={busy || !password.trim()} onClick={() => void submit()}>
            <KeyRound />
            {busy ? "验证中…" : "解锁控制台"}
          </button>
          {!settings.cloudUrl.includes("127.0.0.1") && (
            <button
              className="btn ghost sm"
              style={{ width: "100%" }}
              onClick={() => updateSettings({ cloudUrl: "http://127.0.0.1:4730", cloudToken: "" })}
            >
              <RotateCcw />
              切回本机控制面
            </button>
          )}
        </div>
        <div className="dim hstack" style={{ gap: 6, fontSize: 11.5 }}>
          <Lock style={{ width: 12, height: 12 }} />
          自托管本地密码认证 · 零第三方账号服务器
        </div>
      </div>
    </div>
  );
}
