import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Fingerprint,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Upload,
} from "lucide-react";
import { AgentIcon } from "./ui";
import { agentMeta } from "../lib/agents";
import { relTime } from "../lib/format";
import { useKivo } from "../lib/store";
import type { AgentGroup } from "../lib/aggregate";

type ProbeMode = "full" | "capability" | "fingerprint";

interface ProbeRecord {
  probeId: string;
  createdAt: string;
  nodeId: string;
  nodeName: string;
  adapterType: "codex" | "claude-code" | "antigravity";
  requestedModel?: string;
  reportedModel?: string;
  mode: ProbeMode;
  capability?: {
    passed: number;
    total: number;
    scorePct: number;
    cases: Array<{
      id: string;
      title: string;
      passed: boolean;
      detail: string;
      firstTokenMs: number;
      totalMs: number;
      outputTokens?: number;
      thinkingTokens?: number;
    }>;
  };
  fingerprint?: {
    rounds: number;
    sampleCount: number;
    end37Ratio: number;
    end05Ratio: number;
    primeRatio: number;
    median: number;
    duplicateRate: number;
    topMatch: { id: string; family: string; vendor: string; similarity: number; isSyntheticUniform?: boolean };
    rankings: Array<{ id: string; family: string; vendor: string; similarity: number }>;
    cheatingSuspected: boolean;
    attribution: string;
  };
  telemetry: {
    avgFirstTokenMs: number;
    totalElapsedMs: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    totalThinkingTokens: number;
    thinkingRatio: number;
  };
  baselineComparison: {
    priorRuns: number;
    baselineScorePct?: number;
    baselineThinkingRatio?: number;
    thinkingDeltaPct?: number;
    verdict: "healthy" | "degraded" | "mismatch";
    summary: string;
  };
}

const DEMO_RECORDS: ProbeRecord[] = [
  {
    probeId: "demo-probe-1",
    createdAt: new Date(Date.now() - 18 * 60_000).toISOString(),
    nodeId: "demo-ninesense",
    nodeName: "NineSense",
    adapterType: "codex",
    reportedModel: "gpt-5.2-codex-high",
    mode: "full",
    capability: {
      passed: 3,
      total: 3,
      scorePct: 100,
      cases: [
        { id: "logic_fsm", title: "多约束状态机与单调纪元回滚推理", passed: true, detail: "状态机纪元与回滚不变量完全精确 (epoch=5, N2, sum=47)", firstTokenMs: 680, totalMs: 3120, outputTokens: 540, thinkingTokens: 412 },
        { id: "bug_audit", title: "隐蔽并发缓存毒化与 UTF-8 字节截断双缺陷定位", passed: true, detail: "精准命中并发拒绝缓存毒化与 UTF-8 多字节截断 (Buffer.from)", firstTokenMs: 640, totalMs: 2890, outputTokens: 480, thinkingTokens: 356 },
        { id: "strict_format", title: "五重正交约束精确指令遵循", passed: true, detail: "五重正交约束一次全过 (59:flux, 53:myth, 47:grid, 43:sync)", firstTokenMs: 610, totalMs: 2450, outputTokens: 390, thinkingTokens: 274 },
      ],
    },
    fingerprint: {
      rounds: 3,
      sampleCount: 300,
      end37Ratio: 0.343,
      end05Ratio: 0.087,
      primeRatio: 0.293,
      median: 181,
      duplicateRate: 0.41,
      topMatch: { id: "openai-gpt5-codex-flagship", family: "GPT-5 / Codex 旗舰推理家族", vendor: "openai", similarity: 0.942 },
      rankings: [
        { id: "openai-gpt5-codex-flagship", family: "GPT-5 / Codex 旗舰推理家族", vendor: "openai", similarity: 0.942 },
        { id: "anthropic-claude-opus-sonnet", family: "Claude Opus / Sonnet 旗舰家族", vendor: "anthropic", similarity: 0.781 },
      ],
      cheatingSuspected: false,
      attribution: "Dubias 随机整数直觉分布指纹算法 (Ikaleio/dubias, MIT License)",
    },
    telemetry: {
      avgFirstTokenMs: 643,
      totalElapsedMs: 14210,
      totalInputTokens: 1620,
      totalOutputTokens: 2180,
      totalThinkingTokens: 1490,
      thinkingRatio: 0.683,
    },
    baselineComparison: {
      priorRuns: 4,
      baselineScorePct: 100,
      baselineThinkingRatio: 0.665,
      thinkingDeltaPct: 3,
      verdict: "healthy",
      summary: "能力探针 3/3 通过，思考 Token 占比 68.3%（较基线 +3%），指纹与 Codex 旗舰推理家族高度吻合",
    },
  },
];

const PROBEABLE_TYPES = new Set(["codex", "claude-code", "antigravity"]);

export function AgentProbePanel({ groups, deviceFilter }: { groups: AgentGroup[]; deviceFilter?: string }) {
  const { nodes, settings, source, isDemo } = useKivo();
  const [mode, setMode] = useState<ProbeMode>("full");
  const [modelOverride, setModelOverride] = useState("");
  const [rounds, setRounds] = useState(3);
  const [selectedTargets, setSelectedTargets] = useState<Record<string, boolean>>({});
  const [running, setRunning] = useState(false);
  const [statusText, setStatusText] = useState("");
  const [errorText, setErrorText] = useState("");
  const [records, setRecords] = useState<ProbeRecord[]>(() => (isDemo ? DEMO_RECORDS : []));
  const [refCount, setRefCount] = useState(7);

  const candidates = useMemo(() => {
    const out: Array<{ key: string; nodeId: string; nodeName: string; adapterType: "codex" | "claude-code" | "antigravity"; online: boolean; version?: string; cliReady: boolean }> = [];
    for (const n of nodes) {
      if (deviceFilter && n.nodeId !== deviceFilter) continue;
      for (const ad of n.adapters) {
        if (!PROBEABLE_TYPES.has(ad.type) || !ad.installed) continue;
        const key = `${n.nodeId}::${ad.type}`;
        out.push({
          key,
          nodeId: n.nodeId,
          nodeName: n.displayName,
          adapterType: ad.type as "codex" | "claude-code" | "antigravity",
          online: n.online,
          version: ad.version,
          cliReady: ad.capabilities.l2Dispatch,
        });
      }
    }
    return out;
  }, [nodes, deviceFilter, groups]);

  useEffect(() => {
    if (Object.keys(selectedTargets).length === 0 && candidates.length > 0) {
      const firstReady = candidates.find((c) => c.online && c.cliReady) ?? candidates[0];
      if (firstReady) setSelectedTargets({ [firstReady.key]: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidates.length]);

  const authHeaders = useMemo(() => {
    const h: Record<string, string> = { "Content-Type": "application/json" };
    if (source === "cloud" && settings.cloudToken.trim()) {
      h.Authorization = `Bearer ${settings.cloudToken.trim()}`;
    }
    return h;
  }, [source, settings.cloudToken]);

  async function loadAllHistory() {
    if (isDemo) {
      setRecords(DEMO_RECORDS);
      return;
    }
    try {
      const merged: ProbeRecord[] = [];
      let maxRefs = 7;
      if (source === "local") {
        const res = await fetch(`${settings.localUrl.replace(/\/+$/, "")}/api/probe/history`);
        if (res.ok) {
          const data = await res.json();
          if (typeof data?.referenceCount === "number") maxRefs = Math.max(maxRefs, data.referenceCount);
          if (Array.isArray(data?.records)) merged.push(...data.records);
        }
      } else if (source === "cloud") {
        const onlineNodes = nodes.filter((n) => n.online);
        await Promise.all(
          onlineNodes.map(async (n) => {
            try {
              const res = await fetch(
                `${settings.cloudUrl.replace(/\/+$/, "")}/api/nodes/${encodeURIComponent(n.nodeId)}/probe/history`,
                { headers: authHeaders },
              );
              if (res.ok) {
                const data = await res.json();
                if (typeof data?.referenceCount === "number") maxRefs = Math.max(maxRefs, data.referenceCount);
                if (Array.isArray(data?.records)) merged.push(...data.records);
              }
            } catch {
              /* ignore offline node */
            }
          }),
        );
      }
      merged.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      setRecords(merged);
      setRefCount(maxRefs);
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    void loadAllHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, nodes.length, isDemo]);

  const pickedList = candidates.filter((c) => selectedTargets[c.key] && c.online);

  function toggleAllCandidates() {
    const onlineOnes = candidates.filter((c) => c.online);
    const allOn = onlineOnes.length > 0 && onlineOnes.every((c) => selectedTargets[c.key]);
    if (allOn) {
      setSelectedTargets({});
    } else {
      const next: Record<string, boolean> = {};
      for (const c of onlineOnes) next[c.key] = true;
      setSelectedTargets(next);
    }
  }

  async function runSelectedProbes() {
    if (!pickedList.length || running) return;
    setErrorText("");
    if (isDemo) {
      setRunning(true);
      setStatusText("正在向演示节点派发只读沙箱测智探针…");
      await new Promise((r) => setTimeout(r, 450));
      setRecords(DEMO_RECORDS);
      setStatusText("演示测智完成");
      setRunning(false);
      return;
    }
    setRunning(true);
    const fresh: ProbeRecord[] = [];
    try {
      for (let i = 0; i < pickedList.length; i++) {
        const target = pickedList[i];
        setStatusText(
          `正在实测 (${i + 1}/${pickedList.length})：${target.nodeName} · ${agentMeta(target.adapterType).name}（只读空目录隔离执行，请稍候）…`,
        );
        const body = JSON.stringify({
          adapterType: target.adapterType,
          mode,
          model: modelOverride.trim() || undefined,
          rounds,
        });
        const url =
          source === "local"
            ? `${settings.localUrl.replace(/\/+$/, "")}/api/probe/run`
            : `${settings.cloudUrl.replace(/\/+$/, "")}/api/nodes/${encodeURIComponent(target.nodeId)}/probe`;
        const res = await fetch(url, { method: "POST", headers: authHeaders, body });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(`${target.nodeName} · ${agentMeta(target.adapterType).name}：${data?.error || `HTTP ${res.status}`}`);
        }
        fresh.push(data as ProbeRecord);
      }
      await loadAllHistory();
      setStatusText(`已完成 ${fresh.length} 个 Agent 实例的实测并更新基线记录`);
    } catch (e) {
      setErrorText(e instanceof Error ? e.message : "探针运行失败");
      setStatusText("");
    } finally {
      setRunning(false);
    }
  }

  async function importCustomDubiasJson() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        const profiles = Array.isArray(parsed) ? parsed : parsed?.profiles;
        const url =
          source === "local"
            ? `${settings.localUrl.replace(/\/+$/, "")}/api/probe/reference-bank`
            : nodes.find((n) => n.online)
              ? `${settings.cloudUrl.replace(/\/+$/, "")}/api/nodes/${encodeURIComponent(nodes.find((n) => n.online)!.nodeId)}/probe/reference-bank`
              : "";
        if (!url) throw new Error("当前没有在线设备可写入参考库");
        const res = await fetch(url, { method: "POST", headers: authHeaders, body: JSON.stringify({ profiles }) });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || "导入失败");
        setRefCount(data.total ?? refCount);
        setStatusText(`已导入 ${data.imported} 条自定义 Dubias 模型指纹参考项（当前共 ${data.total} 个参考家族）`);
      } catch (e) {
        setErrorText(e instanceof Error ? e.message : "读取参考库 JSON 失败");
      }
    };
    input.click();
  }

  return (
    <div className="probe-panel" style={{ display: "grid", gap: 14 }}>
      <section className="desk-pane" style={{ display: "grid", gap: 12 }}>
        <div className="desk-tools" style={{ flexWrap: "wrap", gap: 10 }}>
          <div className="fleet-filter" role="group" aria-label="测智模式">
            <button type="button" aria-pressed={mode === "full"} onClick={() => setMode("full")}>
              <Sparkles size={13} style={{ marginRight: 5, verticalAlign: "-2px" }} />
              综合检测（测智 + 指纹）
            </button>
            <button type="button" aria-pressed={mode === "capability"} onClick={() => setMode("capability")}>
              <Cpu size={13} style={{ marginRight: 5, verticalAlign: "-2px" }} />
              防降智能力微基准（3 题）
            </button>
            <button type="button" aria-pressed={mode === "fingerprint"} onClick={() => setMode("fingerprint")}>
              <Fingerprint size={13} style={{ marginRight: 5, verticalAlign: "-2px" }} />
              模型指纹（Dubias 分布）
            </button>
          </div>
          <div className="spacer" />
          <span className="pill sm muted" title="基于 Ikaleio/dubias (MIT License) 随机数字直觉分布特征识别底层模型家族">
            参考指纹库 · {refCount} 组模型家族 (MIT)
          </span>
          <button type="button" className="btn sm ghost" onClick={() => void importCustomDubiasJson()}>
            <Upload size={13} />
            导入参考库 JSON
          </button>
        </div>

        <div className="desk-meta" style={{ margin: 0 }}>
          直接对所选设备上的真实 <b>Codex / Claude Code / Antigravity</b> 发起隔离只读探针（不测 Kivo 自身轻量调度模型）。
          <span style={{ marginLeft: 6 }}>
            <ShieldCheck size={13} style={{ verticalAlign: "-2px", marginRight: 3 }} />
            在空临时目录只读执行，不触碰任何业务代码；每次实测预计消耗对应 Agent 约 1K–3K Tokens 额度。
          </span>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
          <label className="studio-input" style={{ minWidth: 296 }}>
            <input
              type="text"
              placeholder="可选：指定测试模型（留空跟随客户端默认）"
              value={modelOverride}
              onChange={(e) => setModelOverride(e.target.value)}
            />
          </label>
          {mode !== "capability" && (
            <label className="hstack" style={{ gap: 6, fontSize: 12, color: "var(--text-2)" }}>
              指纹采样轮数
              <select
                className="input"
                style={{ width: 118, height: 32, padding: "0 8px" }}
                value={rounds}
                onChange={(e) => setRounds(Number(e.target.value))}
              >
                <option value={3}>3 轮 (300数)</option>
                <option value={2}>2 轮 (200数)</option>
                <option value={1}>1 轮 (快速)</option>
              </select>
            </label>
          )}
          <button type="button" className="btn sm" onClick={toggleAllCandidates} disabled={!candidates.length || running}>
            全选在线实例 ({candidates.filter((c) => c.online).length})
          </button>
          <div className="spacer" />
          <button
            type="button"
            className="btn primary sm"
            disabled={!pickedList.length || running}
            onClick={() => void runSelectedProbes()}
          >
            {running ? <RefreshCw size={14} className="spin" /> : <Play size={14} />}
            {running ? "正在实测…" : `开始实测 (${pickedList.length})`}
          </button>
        </div>

        {/* Target Device x Agent Selection Grid */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: 8 }}>
          {candidates.map((c) => {
            const meta = agentMeta(c.adapterType);
            const checked = Boolean(selectedTargets[c.key]);
            return (
              <label
                key={c.key}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 9,
                  padding: "9px 12px",
                  borderRadius: 10,
                  border: `1px solid ${checked ? "var(--sel)" : "var(--line-2)"}`,
                  background: checked ? "var(--brand-soft)" : "var(--bg-1)",
                  cursor: c.online ? "pointer" : "not-allowed",
                  opacity: c.online ? 1 : 0.55,
                }}
              >
                <input
                  type="checkbox"
                  disabled={!c.online || running}
                  checked={checked}
                  onChange={(e) => setSelectedTargets((prev) => ({ ...prev, [c.key]: e.target.checked }))}
                />
                <AgentIcon type={c.adapterType} size={24} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontWeight: 700, fontSize: 12.5 }} className="truncate">
                    {meta.name} · {c.nodeName}
                  </div>
                  <small style={{ fontSize: 11, color: "var(--text-2)" }}>
                    {!c.online ? "设备离线" : c.cliReady ? "CLI 就绪 · 只读沙箱" : "按 CLI 探测执行"}
                  </small>
                </div>
              </label>
            );
          })}
          {!candidates.length && (
            <div className="desk-empty" style={{ gridColumn: "1 / -1" }}>
              当前筛选下未检测到已安装的 Codex / Claude Code / Antigravity 实例
            </div>
          )}
        </div>

        {statusText && (
          <div className="banner info" role="status" style={{ margin: 0 }}>
            <Activity size={15} />
            <span>{statusText}</span>
          </div>
        )}
        {errorText && (
          <div className="banner" role="alert" style={{ margin: 0 }}>
            <AlertTriangle size={15} />
            <span>{errorText}</span>
          </div>
        )}
      </section>

      {/* Historical & Side-by-Side Results */}
      <section className="desk-pane" style={{ display: "grid", gap: 10 }}>
        <div className="desk-tools">
          <h2 style={{ margin: 0, fontSize: 15 }}>实测与基线对比记录（{records.length}）</h2>
          <div className="spacer" />
          <button type="button" className="btn sm ghost" onClick={() => void loadAllHistory()} disabled={running}>
            <RefreshCw size={13} />
            刷新记录
          </button>
        </div>

        {!records.length ? (
          <div className="desk-empty">尚未发起过 Agent 测智。勾选上方设备与 Coding Agent 后点击「开始实测」即可建立防降智基线。</div>
        ) : (
          <div style={{ display: "grid", gap: 10 }}>
            {records.slice(0, 16).map((rec) => {
              const meta = agentMeta(rec.adapterType);
              const healthy = rec.baselineComparison.verdict === "healthy";
              return (
                <article
                  key={rec.probeId}
                  style={{
                    border: "1px solid var(--line-2)",
                    borderRadius: 11,
                    padding: "12px 14px",
                    background: "var(--bg-1)",
                    display: "grid",
                    gap: 8,
                  }}
                >
                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                    <AgentIcon type={rec.adapterType} size={22} />
                    <strong>
                      {meta.name} @ {rec.nodeName}
                    </strong>
                    {(rec.reportedModel || rec.requestedModel) && (
                      <code style={{ fontSize: 11.5 }}>{rec.reportedModel || rec.requestedModel}</code>
                    )}
                    <span className={`pill sm ${healthy ? "ok" : "warn"}`}>
                      {healthy ? <CheckCircle2 size={12} /> : <AlertTriangle size={12} />}
                      {healthy
                        ? "智力与思考正常"
                        : rec.baselineComparison.verdict === "degraded"
                          ? "疑似思考缩水 / 降智"
                          : "指纹偏离预期家族"}
                    </span>
                    {rec.capability && (
                      <span className={`pill sm ${rec.capability.passed === rec.capability.total ? "ok" : "warn"}`}>
                        能力微基准 {rec.capability.passed}/{rec.capability.total} ({rec.capability.scorePct}%)
                      </span>
                    )}
                    {rec.fingerprint && (
                      <span className="pill sm run">
                        指纹：{rec.fingerprint.topMatch.family} · {(rec.fingerprint.topMatch.similarity * 100).toFixed(1)}%
                      </span>
                    )}
                    <small style={{ marginLeft: "auto", color: "var(--text-2)" }}>{relTime(rec.createdAt)}</small>
                  </div>

                  <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 18px", fontSize: 12, color: "var(--text-2)" }}>
                    <span>首字延迟 <b>{rec.telemetry.avgFirstTokenMs} ms</b></span>
                    <span>总耗时 <b>{(rec.telemetry.totalElapsedMs / 1000).toFixed(1)} s</b></span>
                    <span>
                      思考占比{" "}
                      <b>
                        {rec.telemetry.totalOutputTokens > 0
                          ? `${(rec.telemetry.thinkingRatio * 100).toFixed(1)}% (${rec.telemetry.totalThinkingTokens}/${rec.telemetry.totalOutputTokens} tok)`
                          : "未单独上报"}
                      </b>
                      {rec.baselineComparison.thinkingDeltaPct !== undefined && (
                        <em style={{ marginLeft: 4, fontStyle: "normal", color: rec.baselineComparison.thinkingDeltaPct <= -45 ? "var(--warn)" : "var(--text-3)" }}>
                          ({rec.baselineComparison.thinkingDeltaPct >= 0 ? "+" : ""}
                          {rec.baselineComparison.thinkingDeltaPct}% vs 基线)
                        </em>
                      )}
                    </span>
                    {rec.fingerprint && (
                      <span>
                        1..355 采样 {rec.fingerprint.sampleCount} 数 · 尾数 3/7 占 {(rec.fingerprint.end37Ratio * 100).toFixed(1)}% · 质数占 {(rec.fingerprint.primeRatio * 100).toFixed(1)}%
                      </span>
                    )}
                  </div>

                  <div style={{ fontSize: 12.2, color: "var(--text-1)" }}>{rec.baselineComparison.summary}</div>

                  {rec.capability && (
                    <details style={{ fontSize: 12 }}>
                      <summary style={{ cursor: "pointer", color: "var(--sel)" }}>查看 3 道确定性探针逐题断言明细</summary>
                      <div style={{ display: "grid", gap: 4, marginTop: 6 }}>
                        {rec.capability.cases.map((c) => (
                          <div key={c.id} style={{ display: "flex", gap: 8, alignItems: "baseline" }}>
                            <span className={`pill sm ${c.passed ? "ok" : "err"}`}>{c.passed ? "PASS" : "FAIL"}</span>
                            <b>{c.title}</b>
                            <span style={{ color: "var(--text-2)" }}>{c.detail}</span>
                            <small style={{ marginLeft: "auto", color: "var(--text-3)" }}>
                              TTFT {c.firstTokenMs}ms · {(c.totalMs / 1000).toFixed(1)}s
                            </small>
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
