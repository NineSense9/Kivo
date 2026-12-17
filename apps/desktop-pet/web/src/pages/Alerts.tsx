import { useEffect, useState } from "react";
import { BellRing, Mail, Save, Send, Smartphone, Webhook } from "lucide-react";
import { useToast } from "../components/ui";
import { relTime } from "../lib/format";
import { useKivo } from "../lib/store";

export function Alerts() {
  const { getAlerts, saveAlerts, testAlerts, notifications, alertsConfigured, link } = useKivo();
  const [cfg, setCfg] = useState({ ntfyUrl: "", barkUrl: "", alertEmail: "", resendApiKey: "", webhookUrl: "" });
  const [toast, showToast] = useToast();

  useEffect(() => {
    void getAlerts().then((r) => {
      if (r) setCfg((c) => ({ ...c, ntfyUrl: String(r.ntfyUrl ?? ""), barkUrl: String(r.barkUrl ?? ""), alertEmail: String(r.alertEmail ?? ""), webhookUrl: String(r.webhookUrl ?? "") }));
    });
  }, [getAlerts]);

  const set = (k: keyof typeof cfg, v: string) => setCfg((c) => ({ ...c, [k]: v }));

  const channels = [
    { key: "ntfyUrl" as const, name: "ntfy", icon: BellRing, color: "#3fd6b5", on: alertsConfigured?.ntfy, desc: "开源自托管推送，手机装 ntfy App 订阅主题即可。", placeholder: "https://ntfy.sh/你的私密主题" },
    { key: "barkUrl" as const, name: "Bark", icon: Smartphone, color: "#f97316", on: alertsConfigured?.bark, desc: "iOS 轻量强提醒推送（为后续 iOS 端预留）。", placeholder: "https://api.day.app/你的Key" },
    { key: "webhookUrl" as const, name: "Webhook", icon: Webhook, color: "#a78bfa", on: alertsConfigured?.webhook, desc: "把事件 JSON POST 到任意地址，自行对接。", placeholder: "https://example.com/kivo-hook" },
  ];

  return (
    <div className="page-inner">
      <div className="page-head">
        <div>
          <div className="page-title">告警通道</div>
          <div className="page-desc">不绑定飞书、企业微信等任何大厂 IM。审批超时、任务失败、设备掉线时，用你自己的通道提醒你。</div>
        </div>
        <div className="page-actions">
          <button className="btn" disabled={link.cloud !== "online"} onClick={async () => showToast(`已触发 ${await testAlerts()} 条测试告警`)}>
            <Send />
            发送测试
          </button>
          <button className="btn primary" disabled={link.cloud !== "online"} onClick={async () => showToast((await saveAlerts(cfg)) ? "告警通道已保存" : "保存失败")}>
            <Save />
            保存
          </button>
        </div>
      </div>

      {link.cloud !== "online" && (
        <div className="banner">
          <BellRing />
          <span className="grow">告警由 Kivo 云端负责发送，请先启动云端服务（npm run dev:cloud 或 docker compose）。</span>
        </div>
      )}

      <div className="grid g-2" style={{ marginBottom: 16 }}>
        {channels.map((c) => {
          const Icon = c.icon;
          return (
            <div key={c.key} className="card card-pad stack">
              <div className="row-between">
                <div className="hstack" style={{ gap: 12 }}>
                  <span className="tier-icon" style={{ color: c.color, margin: 0 }}>
                    <Icon />
                  </span>
                  <div>
                    <div style={{ fontWeight: 800 }}>{c.name}</div>
                    <div className="card-sub">{c.desc}</div>
                  </div>
                </div>
                <span className={`pill sm ${c.on ? "ok" : "muted"}`}>{c.on ? "已启用" : "未配置"}</span>
              </div>
              <input className="input mono" placeholder={c.placeholder} value={cfg[c.key]} onChange={(e) => set(c.key, e.target.value)} />
            </div>
          );
        })}
        <div className="card card-pad stack">
          <div className="row-between">
            <div className="hstack" style={{ gap: 12 }}>
              <span className="tier-icon" style={{ color: "#60a5fa", margin: 0 }}>
                <Mail />
              </span>
              <div>
                <div style={{ fontWeight: 800 }}>邮件</div>
                <div className="card-sub">大事件摘要邮件，通过 Resend 发送。</div>
              </div>
            </div>
            <span className={`pill sm ${alertsConfigured?.email ? "ok" : "muted"}`}>{alertsConfigured?.email ? "已启用" : "未配置"}</span>
          </div>
          <div className="grid g-2" style={{ gap: 10 }}>
            <input className="input mono" placeholder="you@example.com" value={cfg.alertEmail} onChange={(e) => set("alertEmail", e.target.value)} />
            <input className="input mono" type="password" placeholder="Resend API Key" value={cfg.resendApiKey} onChange={(e) => set("resendApiKey", e.target.value)} />
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <div className="card-title">发送记录</div>
        </div>
        <div style={{ padding: "8px 0 10px" }}>
          {notifications.length === 0 && <div className="muted" style={{ padding: "8px 20px" }}>暂无告警记录</div>}
          {[...notifications].reverse().map((n) => (
            <div key={n.id} className="feed-item">
              <span className={`dot ${n.delivered ? "ok" : "warn"}`} style={{ justifySelf: "center" }} />
              <div style={{ minWidth: 0 }}>
                <div className="feed-title truncate">{n.subject}</div>
                <div className="feed-sub truncate">
                  {n.channel} · {n.note ?? (n.delivered ? "已送达" : "未送达")}
                </div>
              </div>
              <span className="dim" style={{ fontSize: 12 }}>{relTime(n.timestamp)}</span>
            </div>
          ))}
        </div>
      </div>
      {toast}
    </div>
  );
}
