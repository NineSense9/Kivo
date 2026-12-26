import {PermissionMode} from "../components/PermissionMode";
import { useEffect, useState } from "react";
import { Ban, CheckCircle2, Eye, FolderLock, FolderSearch, Plus, Rocket, Save, ShieldHalf, Trash2, X } from "lucide-react";
import { Switch, useToast } from "../components/ui";
import { AGENT_ORDER, agentMeta } from "../lib/agents";
import { desktop } from "../lib/desktop";
import { policyKey, type PolicySaveResult } from "../lib/policySave";
import { useKivo } from "../lib/store";
import type { ActionClass, PermissionRule, PolicyConfig } from "../lib/types";

const TIERS = [
  { id: "observer", name: "只读观察", icon: Eye, color: "#94a3b8", desc: "只看不动：监控状态、汇报进度、发告警，拒绝一切远程写入与派活。" },
  { id: "copilot", name: "半托管", icon: ShieldHalf, color: "#60a5fa", desc: "允许调度，启用时先按请求批准逐项核对。" },
  { id: "autopilot", name: "全托管", icon: Rocket, color: "#34d399", desc: "兼容旧版策略。切换后需单独选择执行权限，不会自动开启完全访问。" },
] as const;

const ACTIONS: Array<{ id: ActionClass | "*"; label: string }> = [
  { id: "*", label: "任意动作" },
  { id: "dispatch_task", label: "派发任务" },
  { id: "modify_files", label: "修改文件" },
  { id: "run_command", label: "执行命令" },
  { id: "delete_files", label: "删除文件" },
  { id: "git_push", label: "推送代码" },
  { id: "desktop_cua", label: "操控桌面" },
  { id: "cross_machine", label: "跨设备执行" },
];

const DECISIONS = [
  { id: "allow", label: "放行" },
  { id: "require_approval", label: "需审批" },
  { id: "deny", label: "拒绝" },
] as const;

const FALLBACK: PolicyConfig = { tier: "copilot", approvalTimeoutSec: 180, escalateToIm: true, escalateToEmail: true, workspaceWhitelist: [], commandBlacklist: [], rules: [] };

export function Policy() {
  const { policy, controllerPolicy, link, savePolicy, nodes, isDemo } = useKivo();
  const [saving, setSaving] = useState(false);
  const [receipt, setReceipt] = useState<PolicySaveResult>();
  const [dirty, setDirty] = useState(false);
  const differs = !isDemo && link.local === "online" && !!controllerPolicy && !!policy &&
    policyKey(policy) !== policyKey(controllerPolicy);
  const prior = policyKey(policy);
  const status = { saved: "已确认", auth: "未授权，请重新登录", offline: "离线", failed: "未确认，请重试", demo: "演示" };
  const [draft, setDraft] = useState<PolicyConfig>(policy ?? FALLBACK);
  const [newPath, setNewPath] = useState("");
  const [newCmd, setNewCmd] = useState("");
  const [toast, showToast] = useToast();

  useEffect(() => {
    if (policy && !dirty && !saving) setDraft(policy);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prior, dirty, saving]);

  const set = (patch: Partial<PolicyConfig>) => {
    if (saving) return;
    setDirty(true);
    setReceipt(undefined);
    setDraft((d) => ({ ...d, ...patch }));
  };
  const setRule = (id: string, patch: Partial<PermissionRule>) => set({ rules: draft.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)) });

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setReceipt(undefined);
    try {
      const result = await savePolicy(draft);
      if (result.local === "demo") {
        showToast("演示模式未写入设备配置");
      } else if (result.local === "saved" && result.cloud === "saved") {
        setDirty(false);
        showToast("本机节点与控制面均已确认策略");
      } else {
        setReceipt(result);
        setDirty(true);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="page-inner">
      <div className="page-head">
        <div>
          <div className="page-title">权限策略</div>
          <div className="page-desc">决定 Kivo 能替你做到哪一步。权限档位在关联设备间自动同步，目录白名单与禁止规则按各电脑本机独立保存，两端独立校验并以更严格的结果为准。</div>
        </div>
        <div className="page-actions"><PermissionMode/>
          <button className="btn primary" disabled={saving || !policy} onClick={() => void save()}>
            <Save />
            {saving ? "等待确认…" : "保存策略"}
          </button>
        </div>
      </div>

      {receipt && (
        <div className="banner" role="alert" style={{ marginBottom: 12 }}>
          策略未完全同步。本机节点{status[receipt.local]}，本地控制面{status[receipt.cloud]}。已确认的一端会独立生效。
        </div>
      )}
      {differs && (
        <div className="banner" role="status" style={{ marginBottom: 12 }}>
          节点与控制面策略存在差异。当前按本机配置编辑，保存会同时对齐两端，请先核对。
        </div>
      )}
      {draft.mode&&<p>执行模式 · {draft.mode==="turbo"?"完全访问":draft.mode==="smart"?"智能守护":"请求批准"}。切换基础策略将重置为请求批准。</p>}
      <div className="grid g-3" style={{ marginBottom: 16 }}>
        {TIERS.map((t) => {
          const Icon = t.icon;
          const on = draft.tier === t.id;
          return (
            <button key={t.id} className={`tier-card${on ? " on" : ""}`} onClick={() => set({ tier: t.id,mode:"strict" })}>
              {on && <CheckCircle2 className="tier-check" />}
              <div className="tier-icon" style={{ color: t.color }}>
                <Icon />
              </div>
              <div className="tier-name">{t.name}</div>
              <div className="tier-desc">{t.desc}</div>
            </button>
          );
        })}
      </div>

      <div className="grid g-2" style={{ marginBottom: 16 }}>
        <div className="card card-pad stack">
          <div className="card-title">
            <FolderLock />
            工作目录白名单
          </div>
          <div className="card-sub">{draft.mode==="smart"?"只有明确列出的目录可以放行常规操作，留空时须审批。":draft.mode==="turbo"?"完全访问不受目录白名单限制，仍保留禁止规则。":draft.mode==="strict"?"请求批准模式下仍需逐次核对。":"留空表示不限制。白名单外的派活会进入审批。"}</div>
          <div className="chips">
            {draft.workspaceWhitelist.map((p) => (
              <span key={p} className="chip mono">
                {p}
                <button onClick={() => set({ workspaceWhitelist: draft.workspaceWhitelist.filter((x) => x !== p) })}>
                  <X />
                </button>
              </span>
            ))}
          </div>
          <div className="hstack">
            <input className="input mono" placeholder="点右侧选择文件夹，或输入路径" value={newPath} onChange={(e) => setNewPath(e.target.value)} onKeyDown={(e) => {
              if (e.key === "Enter" && newPath.trim()) {
                set({ workspaceWhitelist: [...draft.workspaceWhitelist, newPath.trim()] });
                setNewPath("");
              }
            }} />
            {desktop?.pickDirectory && (
              <button
                className="btn"
                type="button"
                onClick={async () => {
                  const picked = await desktop?.pickDirectory?.(newPath || undefined);
                  if (picked && !draft.workspaceWhitelist.includes(picked)) {
                    set({ workspaceWhitelist: [...draft.workspaceWhitelist, picked] });
                  }
                }}
              >
                <FolderSearch />
                浏览
              </button>
            )}
            <button className="btn" onClick={() => {
              if (!newPath.trim()) return;
              set({ workspaceWhitelist: [...draft.workspaceWhitelist, newPath.trim()] });
              setNewPath("");
            }}>
              <Plus />
              添加
            </button>
          </div>
        </div>

        <div className="card card-pad stack">
          <div className="card-title">
            <Ban />
            命令黑名单
          </div>
          <div className="card-sub">任何档位下，命中黑名单的命令都会被直接拒绝。</div>
          <div className="chips">
            {draft.commandBlacklist.map((c) => (
              <span key={c} className="chip mono" style={{ color: "#fca5a5" }}>
                {c}
                <button onClick={() => set({ commandBlacklist: draft.commandBlacklist.filter((x) => x !== c) })}>
                  <X />
                </button>
              </span>
            ))}
          </div>
          <div className="hstack">
            <input className="input mono" placeholder="git push --force" value={newCmd} onChange={(e) => setNewCmd(e.target.value)} onKeyDown={(e) => {
              if (e.key === "Enter" && newCmd.trim()) {
                set({ commandBlacklist: [...draft.commandBlacklist, newCmd.trim()] });
                setNewCmd("");
              }
            }} />
            <button className="btn" onClick={() => {
              if (!newCmd.trim()) return;
              set({ commandBlacklist: [...draft.commandBlacklist, newCmd.trim()] });
              setNewCmd("");
            }}>
              <Plus />
              添加
            </button>
          </div>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-head">
          <div className="card-title">自定义规则</div>
          <button
            className="btn sm"
            onClick={() => set({ rules: [...draft.rules, { id: `r${Date.now()}`, scopeNode: "*", scopeAgent: "*", actionClass: "*", decision: "require_approval", priority: draft.rules.length + 1 }] })}
          >
            <Plus />
            添加规则
          </button>
        </div>
        <div style={{ padding: "12px 20px 18px" }} className="stack">
          {draft.rules.length === 0 && <div className="muted">暂无自定义规则。规则按优先级匹配「设备 × Agent × 动作」，优先于档位默认行为。</div>}
          {draft.rules.map((r) => (
            <div key={r.id} className="grid" style={{ gridTemplateColumns: "1fr 1fr 1fr 1fr auto", gap: 10, alignItems: "center" }}>
              <select className="select" value={r.scopeNode} onChange={(e) => setRule(r.id, { scopeNode: e.target.value })}>
                <option value="*">所有设备</option>
                {nodes.map((n) => (
                  <option key={n.nodeId} value={n.nodeId}>
                    {n.displayName}
                  </option>
                ))}
              </select>
              <select className="select" value={r.scopeAgent} onChange={(e) => setRule(r.id, { scopeAgent: e.target.value })}>
                <option value="*">所有 Agent</option>
                {AGENT_ORDER.map((a) => (
                  <option key={a} value={a}>
                    {agentMeta(a).name}
                  </option>
                ))}
              </select>
              <select className="select" value={r.actionClass} onChange={(e) => setRule(r.id, { actionClass: e.target.value as PermissionRule["actionClass"] })}>
                {ACTIONS.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>
              <select className="select" value={r.decision} onChange={(e) => setRule(r.id, { decision: e.target.value as PermissionRule["decision"] })}>
                {DECISIONS.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </select>
              <button className="btn ghost icon" onClick={() => set({ rules: draft.rules.filter((x) => x.id !== r.id) })}>
                <Trash2 />
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="card">
        <div className="setting-row">
          <div>
            <div className="setting-name">审批超时</div>
            <div className="setting-desc">超过这个时间没处理，就按告警通道升级提醒你。</div>
          </div>
          <div className="hstack">
            <input className="input num" style={{ width: 90 }} type="number" min={30} value={draft.approvalTimeoutSec} onChange={(e) => set({ approvalTimeoutSec: Number(e.target.value) || 180 })} />
            <span className="muted">秒</span>
          </div>
        </div>
        <div className="setting-row">
          <div>
            <div className="setting-name">超时推送提醒</div>
            <div className="setting-desc">通过 ntfy / Bark 推送到手机。</div>
          </div>
          <Switch on={draft.escalateToIm} onChange={(v) => set({ escalateToIm: v })} />
        </div>
        <div className="setting-row">
          <div>
            <div className="setting-name">大事件邮件</div>
            <div className="setting-desc">任务失败、设备掉线、高危操作等重要事件发邮件。</div>
          </div>
          <Switch on={draft.escalateToEmail} onChange={(v) => set({ escalateToEmail: v })} />
        </div>
      </div>
      {toast}
    </div>
  );
}
