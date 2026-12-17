import { useEffect, useState } from "react";
import { CheckCircle2, Cpu, Pencil, Plug, Plus, Trash2, X, Zap } from "lucide-react";
import { Empty, useToast } from "../components/ui";
import { PRESETS, PROTOCOLS, protocolLabel, useModelProfiles, type ModelProfile } from "../lib/models";
import { useKivo } from "../lib/store";

function inferProviderId(baseUrl: string, protocol: string): string {
  const u = baseUrl.toLowerCase();
  if (u.includes("deepseek")) return "deepseek";
  if (u.includes("dashscope") || u.includes("aliyuncs")) return "qwen";
  if (u.includes("moonshot")) return "kimi";
  if (u.includes("bigmodel")) return "glm";
  if (u.includes("volces")) return "doubao";
  if (u.includes("api.openai.com")) return "openai";
  if (u.includes("anthropic")) return "anthropic";
  if (u.includes("generativelanguage")) return "gemini";
  if (u.includes("openrouter")) return "openrouter";
  if (protocol === "ollama-native" || u.includes("11434")) return "ollama";
  return "custom";
}

function Logo({ name, color }: { name: string; color: string }) {
  const light = ["#e5e7eb", "#e9edf5"].includes(color);
  return (
    <span className="provider-logo" style={{ background: color, color: light ? "#111" : "#fff" }}>
      {name.slice(0, 1)}
    </span>
  );
}

export function Models() {
  const { profiles, activeId, upsert, remove, setActive } = useModelProfiles();
  const { applyModel, testModel, llmProfile, link } = useKivo();
  const [editing, setEditing] = useState<ModelProfile | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, string>>({});
  const [toast, showToast] = useToast();

  // Auto-sync a clean card from Cloud's persisted config when local browser storage doesn't have it yet
  useEffect(() => {
    if (!llmProfile || (!llmProfile.hasKey && llmProfile.protocol !== "ollama-native")) return;
    const match = profiles.find(
      (p) => p.protocol === llmProfile.protocol && p.baseUrl === llmProfile.baseUrl && p.model === llmProfile.model
    );
    if (match) {
      if (activeId !== match.id) setActive(match.id);
      return;
    }
    const provider = inferProviderId(llmProfile.baseUrl, llmProfile.protocol);
    const preset = PRESETS.find((x) => x.id === provider);
    const synced: ModelProfile = {
      id: `cloud-${provider}-${llmProfile.model}`,
      name: preset?.name ?? "云端模型",
      provider,
      protocol: llmProfile.protocol,
      baseUrl: llmProfile.baseUrl,
      model: llmProfile.model,
      apiKey: "",
    };
    upsert(synced);
    setActive(synced.id);
  }, [llmProfile, profiles, activeId, upsert, setActive]);

  const activate = async (p: ModelProfile) => {
    setActive(p.id);
    const ok = await applyModel(p);
    showToast(ok ? `已切换到 ${p.name || p.model} · ${p.model}` : "已设为默认（云端未连接，连接后自动生效）");
  };

  const runTest = async (p: ModelProfile) => {
    setTesting(p.id);
    const r = await testModel(p);
    setResults((x) => ({ ...x, [p.id]: r.ok ? `✓ 首字 ${r.firstTokenMs ?? "—"}ms · “${(r.sample ?? "").slice(0, 24)}”` : `✗ ${r.error ?? "失败"}` }));
    setTesting(null);
  };

  return (
    <div className="page-inner">
      <div className="page-head">
        <div>
          <div className="page-title">模型接入</div>
          <div className="page-desc">自带 API Key，任意模型、任意协议。用于对话、语音通话与云端总控大脑。建议给语音通话选一个首字快的非思考模型。</div>
        </div>
        <div className="page-actions">
          <button className="btn primary" onClick={() => setEditing({ id: `m${Date.now()}`, name: "", provider: PRESETS[0].id, protocol: PRESETS[0].protocol, baseUrl: PRESETS[0].baseUrl, model: PRESETS[0].model, apiKey: "" })}>
            <Plus />
            添加模型
          </button>
        </div>
      </div>

      {llmProfile && (
        <div className="banner info">
          <Plug />
          <span className="grow">
            云端当前使用：<b>{llmProfile.model}</b> · {protocolLabel(llmProfile.protocol)} · {llmProfile.baseUrl}
            {llmProfile.hasKey
              ? `（已持久化 Key${llmProfile.keyHint ? ` ${llmProfile.keyHint}` : ""}）`
              : llmProfile.protocol !== "ollama-native"
                ? "（缺少 API Key）"
                : "（本地免 Key）"}
          </span>
        </div>
      )}
      {link.cloud !== "online" && (
        <div className="banner">
          <Plug />
          <span className="grow">云端服务未连接：模型配置会先保存在本地，启动 npm run dev:cloud 后点「设为当前」即可生效。</span>
        </div>
      )}

      {profiles.length === 0 ? (
        <div className="card">
          <Empty icon={<Cpu style={{ width: 38, height: 38, color: "var(--text-2)" }} />} title="还没有添加模型">
            支持 OpenAI Chat 兼容、OpenAI Responses、Anthropic Messages、Gemini 原生、Ollama 本地五种协议。
          </Empty>
        </div>
      ) : (
        <div className="grid g-3">
          {profiles.map((p) => {
            const preset = PRESETS.find((x) => x.id === p.provider) ?? PRESETS[PRESETS.length - 1];
            const isActive = p.id === activeId;
            const isCloudMatched = Boolean(
              llmProfile &&
                llmProfile.hasKey &&
                llmProfile.protocol === p.protocol &&
                llmProfile.baseUrl === p.baseUrl &&
                llmProfile.model === p.model
            );
            const keyBadge = p.apiKey
              ? "Key 已填写"
              : isCloudMatched
                ? `云端已保存 Key${llmProfile?.keyHint ? ` (${llmProfile.keyHint})` : ""}`
                : p.protocol === "ollama-native"
                  ? "免 Key"
                  : "未填 Key";
            return (
              <div key={p.id} className={`card model-card${isActive ? " active" : ""}`}>
                <div className="hstack" style={{ gap: 12 }}>
                  <Logo name={preset.name} color={preset.color} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="hstack" style={{ gap: 8 }}>
                      <span style={{ fontWeight: 800 }} className="truncate">{p.name || preset.name}</span>
                      {isActive && (
                        <span className="pill sm ok">
                          <CheckCircle2 style={{ width: 12, height: 12 }} />
                          当前
                        </span>
                      )}
                    </div>
                    <div className="mono muted truncate" style={{ fontSize: 12 }}>{p.model}</div>
                  </div>
                </div>
                <div className="hstack" style={{ gap: 6, flexWrap: "wrap" }}>
                  <span className="tag">{protocolLabel(p.protocol)}</span>
                  <span className="tag">{keyBadge}</span>
                </div>
                <div className="mono dim truncate" style={{ fontSize: 11.5 }}>{p.baseUrl}</div>
                {results[p.id] && <div style={{ fontSize: 12, color: results[p.id].startsWith("✓") ? "var(--ok)" : "var(--err)" }}>{results[p.id]}</div>}
                <div className="hstack" style={{ gap: 6 }}>
                  {!isActive && (
                    <button className="btn sm primary" onClick={() => void activate(p)}>
                      设为当前
                    </button>
                  )}
                  <button className="btn sm" disabled={testing === p.id} onClick={() => void runTest(p)}>
                    <Zap />
                    {testing === p.id ? "测试中…" : "测试"}
                  </button>
                  <span style={{ flex: 1 }} />
                  <button className="btn sm ghost icon" onClick={() => setEditing(p)} title="编辑">
                    <Pencil />
                  </button>
                  <button className="btn sm ghost icon" onClick={() => remove(p.id)} title="删除">
                    <Trash2 />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {editing && (
        <ModelEditor
          initial={editing}
          onClose={() => setEditing(null)}
          onSave={async (p, makeActive) => {
            upsert(p);
            setEditing(null);
            if (makeActive) {
              setActive(p.id);
              const ok = await applyModel(p);
              showToast(ok ? `已保存并启用 ${p.name || p.model}（重启自动生效）` : "已保存到本地（云端未连接）");
            } else {
              showToast("已保存");
            }
          }}
        />
      )}
      {toast}
    </div>
  );
}

function ModelEditor({
  initial,
  onClose,
  onSave,
}: {
  initial: ModelProfile;
  onClose: () => void;
  onSave: (p: ModelProfile, makeActive: boolean) => void | Promise<void>;
}) {
  const [p, setP] = useState<ModelProfile>(initial);
  const set = (patch: Partial<ModelProfile>) => setP((x) => ({ ...x, ...patch }));
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="modal-title">{initial.name ? "编辑模型" : "添加模型"}</div>
          <button className="btn ghost icon sm" onClick={onClose}>
            <X />
          </button>
        </div>
        <div className="modal-body stack">
          <div className="field">
            <div className="field-label">选择服务商（自动填好协议与地址）</div>
            <div className="preset-grid">
              {PRESETS.map((pr) => (
                <button
                  key={pr.id}
                  className={`preset${p.provider === pr.id ? " on" : ""}`}
                  onClick={() => set({ provider: pr.id, protocol: pr.protocol, baseUrl: pr.baseUrl, model: pr.model, name: p.name || "" })}
                  title={pr.hint}
                >
                  <Logo name={pr.name} color={pr.color} />
                  {pr.name}
                </button>
              ))}
            </div>
          </div>
          <div className="grid g-2">
            <div className="field">
              <div className="field-label">显示名称</div>
              <input className="input" placeholder={PRESETS.find((x) => x.id === p.provider)?.name} value={p.name} onChange={(e) => set({ name: e.target.value })} />
            </div>
            <div className="field">
              <div className="field-label">接口协议</div>
              <select className="select" value={p.protocol} onChange={(e) => set({ protocol: e.target.value as ModelProfile["protocol"] })}>
                {PROTOCOLS.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="field">
            <div className="field-label">Base URL</div>
            <input className="input mono" value={p.baseUrl} onChange={(e) => set({ baseUrl: e.target.value })} />
            <div className="field-hint">{PROTOCOLS.find((x) => x.id === p.protocol)?.desc}</div>
          </div>
          <div className="grid g-2">
            <div className="field">
              <div className="field-label">模型名称</div>
              <input className="input mono" placeholder="deepseek-chat" value={p.model} onChange={(e) => set({ model: e.target.value })} />
            </div>
            <div className="field">
              <div className="field-label">API Key</div>
              <input className="input mono" type="password" placeholder={p.protocol === "ollama-native" ? "本地模型可留空" : "sk-…"} value={p.apiKey ?? ""} onChange={(e) => set({ apiKey: e.target.value })} />
            </div>
          </div>
          <div className="field-hint">API Key 会持久化保存在本机用户目录 ~/.kivo/cloud-config.json（不会写入代码仓库或发送给第三方）。编辑现有模型时留空 Key 将保留云端已存密钥。</div>
        </div>
        <div className="modal-foot">
          <button className="btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn" disabled={!p.baseUrl || !p.model} onClick={() => void onSave(p, false)}>
            仅保存
          </button>
          <button className="btn primary" disabled={!p.baseUrl || !p.model} onClick={() => void onSave(p, true)}>
            保存并启用
          </button>
        </div>
      </div>
    </div>
  );
}
