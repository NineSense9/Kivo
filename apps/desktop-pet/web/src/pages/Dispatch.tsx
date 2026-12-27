import "../styles/pilotPlan.css";
import { deliveryBlock, validFilename, collectionHint, reviewedPrompt, windowsAdvice } from "../lib/pilotPlan";
import "../styles/execution.css";
import { dispatchSummary, targetStatus, unavailableLabel } from "../lib/dispatchHosts";
import { fields } from "../lib/intents";
import { Variables,type TextItem } from "../components/Template";
import { clearDraft, getDraft, stored, directoryValid, type Addon, type Note } from "../lib/studio";
import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock3,
  Cpu,
  ChevronRight,
  FolderOpen,
  FolderSearch,
  FileCheck2,
  History,
  Info,
  Laptop,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  XCircle,
} from "lucide-react";
import { AgentBot, AgentIcon, StateDot, useToast } from "../components/ui";
import { RemoteFolderModal } from "../components/RemoteFolderModal";
import type { AgentGroup } from "../lib/aggregate";
import { desktop } from "../lib/desktop";
import { basename, fmtClock, fmtWallTime, relTime } from "../lib/format";
import { hashQuery } from "../lib/router";
import { sessionDisplayTitle } from "../lib/settings";
import { useKivo } from "../lib/store";

const TIER_LABEL = { observer: "只读观察", copilot: "半托管", autopilot: "全托管" } as const;
const RECENT_WS_BY_NODE_KEY = "kivo:recent-workspaces-by-node";
const LEGACY_RECENT_WS_KEY = "kivo:recent-workspaces";
const DISPATCH_MODEL_KEY = "kivo:dispatch-model-by-agent";

function readSavedModelMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(DISPATCH_MODEL_KEY);
    const obj = raw ? (JSON.parse(raw) as unknown) : {};
    return obj && typeof obj === "object" && !Array.isArray(obj) ? (obj as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function saveModelForAgent(agentType: string, modelId: string): Record<string, string> {
  const prev = readSavedModelMap();
  const next = { ...prev };
  if (modelId.trim()) next[agentType] = modelId.trim();
  else delete next[agentType];
  try {
    localStorage.setItem(DISPATCH_MODEL_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  return next;
}

const STARTERS: Array<{ label: string; prompt: string }> = [
  { label: "跑单测并修复", prompt: "跑一遍当前项目的单元测试，定位并修复所有失败的用例，最后汇总改动点。" },
  { label: "审查最近改动", prompt: "审查当前仓库最近未提交的改动，指出潜在 bug、边界条件和可精简的逻辑。" },
  { label: "排查报错根因", prompt: "查看最近的运行日志与错误堆栈，定位根因并给出最小可行修复方案。" },
  { label: "梳理代码与待办", prompt: "快速梳理当前工作目录的核心模块结构，列出接下来最值得推进的 3 项待办。" },
];

function readSavedWorkspacesMap(): Record<string, string[]> {
  try {
    const raw = localStorage.getItem(RECENT_WS_BY_NODE_KEY);
    if (raw) {
      const obj = JSON.parse(raw) as Record<string, unknown>;
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        const clean: Record<string, string[]> = {};
        for (const [k, v] of Object.entries(obj)) {
          if (Array.isArray(v)) {
            clean[k] = v.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
          }
        }
        return clean;
      }
    }
    const legacy = localStorage.getItem(LEGACY_RECENT_WS_KEY);
    const arr = legacy ? (JSON.parse(legacy) as unknown) : [];
    if (Array.isArray(arr)) {
      return { __legacy__: arr.filter((x): x is string => typeof x === "string" && x.trim().length > 0) };
    }
    return {};
  } catch {
    return {};
  }
}

function rememberWorkspaceForNode(nodeKey: string, dir: string): Record<string, string[]> {
  const clean = dir.trim();
  const prev = readSavedWorkspacesMap();
  if (!clean) return prev;
  const list = prev[nodeKey] ?? [];
  const next = {
    ...prev,
    [nodeKey]: [clean, ...list.filter((x) => x.toLowerCase() !== clean.toLowerCase())].slice(0, 8),
  };
  try {
    localStorage.setItem(RECENT_WS_BY_NODE_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  return next;
}

export function Dispatch({ groups, navigate }: { groups: AgentGroup[]; navigate: (p: string) => void }) {
  const { dispatch, policy, localNodeId, settings, isDemo, pairedDevices, deliveryMode, controllerChecks, controllerCollect, autoCollectNodes, link } = useKivo();
  const [draft] = useState(getDraft);
  const [template,showTemplate]=useState<TextItem>();
  const append=(body:string)=>setPrompt(v=>v?v+"\n\n"+body:body);
  const [notes] = useState(() => stored<Note>("notes"));
  const [addons] = useState(() => stored<Addon>("addons"));
  const locked = !!draft?.origin;
  const [delivery, setDelivery] = useState(locked ? draft?.delivery : undefined);
  const [sent, markSent] = useState(false);
  const initial =
    draft?.agent ?? hashQuery().get("agent") ?? groups.find((g) => g.canDispatch)?.type ?? "antigravity";
  const [agent, setAgent] = useState(initial);
  const group = groups.find((g) => g.type === agent);
  const allHosts = group?.hosts ?? [];
  const hosts = allHosts.filter((h) => h.adapter.capabilities.l2Dispatch);
  const [nodeId, setNodeId] = useState<string | undefined>(
    () => draft?.node ?? hashQuery().get("node") ?? hosts[0]?.node.nodeId,
  );
  const [savedWorkspacesMap, setSavedWorkspacesMap] = useState<Record<string, string[]>>(() =>
    readSavedWorkspacesMap(),
  );
  const [savedModelMap, setSavedModelMap] = useState<Record<string, string>>(() => readSavedModelMap());
  const [workspace, setWorkspace] = useState("");
  const [access, setAccess] = useState<"default"|"read-only"|"workspace-write">("default");
  const [check, setCheck] = useState<"off"|"file"|"copy">("off");
  const [output,setOutput]=useState("");
  const [source,setSource]=useState("");
  const [collect,allowCollect]=useState(false);
  const [auto,setAuto]=useState(false);
  function setCollect(value:boolean){allowCollect(value);setAuto(false)}
  const canAuto=!!nodeId && autoCollectNodes.includes(nodeId);
  function clearCheck() { setCollect(false);setCheck("off");setOutput("");setSource(""); }
  const [prompt, setPrompt] = useState(draft?.body || "");
  const entries = [...notes, ...addons.filter((x) => x.agents.includes(agent)).flatMap((x) => x.actions)];
  const expired = hashQuery().has("draft") && !draft;
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [remoteBrowserOpen, setRemoteBrowserOpen] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string; records?:boolean; task?:string } | null>(null);
  const [toast, showToast] = useToast();

  const chosenHost = hosts.find((h) => h.node.nodeId === nodeId);
  const intended = allHosts.find(h => h.node.nodeId === nodeId);
  const chosenNode = chosenHost?.node;
  const chosenNodeKey = chosenNode?.nodeId ?? "__default__";
  const isTargetLocal = Boolean(link.local==="online" && chosenNode && localNodeId && chosenNode.nodeId === localNodeId);

  const supportsAccess=agent==="codex" && chosenHost?.adapter.capabilities.codexSandbox===true;
  const writing=access==="workspace-write";
  const canCheck = (isTargetLocal || controllerChecks) && chosenHost?.adapter.capabilities.artifactCheck===true && (agent!=="codex" || writing);
  const canCollect = !isTargetLocal && controllerCollect && chosenNode?.online &&
    chosenHost?.adapter.capabilities.artifactCollect && pairedDevices.some(p=>p.nodeId===nodeId && p.status==="allowed");
  const rule = check==="off" ? undefined : {collect:collect ? true as const : undefined,output:output.trim(),source:check==="copy"?source.trim():undefined};
  const ruleError = !rule ? "" : !canCheck ? "该执行端暂不支持核验" :
    !workspace.trim() ? "请先选择工作目录" :
    auto && !canAuto ? "自动保存需要两端都升级到 0.5.9" :
    collect && !canCollect ? "请确认本机控制面在线、目标设备在线并已关联" :
    collect && collectionHint(rule.output) ? collectionHint(rule.output) :
    !validFilename(rule.output) || (rule.source!==undefined && !validFilename(rule.source))
      ? "请填写工作区内的相对文件路径" :
    rule.source?.replaceAll("\\","/").toLowerCase()===rule.output.replaceAll("\\","/").toLowerCase()
      ? "原文件和输出文件不能相同" : "";
  const [lean,setLean]=useState(!!draft?.lean);
  const canLean=agent==="codex" && chosenHost?.adapter.capabilities.leanCodex===true;
  const [protect,setProtect]=useState(draft?.utf8??true);
  const advice = windowsAdvice(chosenNode?.osPlatform,agent,workspace,output||delivery?.output||"",prompt);
  const effectivePrompt=reviewedPrompt(prompt,advice,protect);
  const missingDir=writing && (!/^(?:[a-z]:[\\/]|\/)[^\\/]/i.test(workspace.trim()) ||
    workspace.split(/[\\/]/).some(x=>x==="."||x===".."));
  useEffect(()=>setAccess("default"),[nodeId,agent,settings.cloudUrl,settings.localUrl]);
  useEffect(() => {
    clearCheck();
    if (delivery && (agent !== "codex" || access === "workspace-write")) {
      setCheck("file");
      setOutput(delivery.output);
    }
  }, [nodeId, agent, settings.cloudUrl, settings.localUrl, access, delivery]);
  const review = deliveryBlock(delivery, {
    codex: agent === "codex", supportsAccess, writing, canCheck, check, canCollect: !!canCollect, collect,
  });
  const crossMachineMissingWorkspace = Boolean(
    draft?.handoff?.sourceNodeId &&
      draft?.dir &&
      chosenNodeKey !== draft.handoff.sourceNodeId &&
      !workspace.trim(),
  );
  const targetInvalid = (lean&&(!canLean||!workspace.trim())) ||
    crossMachineMissingWorkspace ||
    (access!=="default"&&!supportsAccess) || missingDir ||
    expired ||
    (!!workspace &&
      (!chosenNode ||
        !directoryValid(workspace, chosenNode.osPlatform) ||
        chosenHost?.adapter.capabilities.workspaceDispatch === false)) ||
    pairedDevices.some((p) => p.nodeId === nodeId && p.status === "revoked") ||
    (locked &&
      (!chosenNode?.online ||
        !directoryValid(workspace, chosenNode.osPlatform) ||
        draft?.origin !== JSON.stringify([isDemo ? "demo" : "live", settings.cloudUrl, settings.localUrl]) ||
        draft?.node !== nodeId ||
        draft?.agent !== agent ||
        draft?.dir !== workspace ||
        sent));
  const invalid = targetInvalid || !!ruleError || !!review;

  const availableModels = useMemo(() => {
    const out: Array<{ id: string; label: string }> = [];
    const push = (id?: string, label?: string) => {
      const v = id?.trim();
      if (!v || out.some((m) => m.id === v)) return;
      out.push({ id: v, label: label?.trim() || v });
    };
    for (const m of chosenHost?.adapter.availableModels ?? []) push(m.id, m.label);
    if (group?.type !== "dsh") {
      for (const s of group?.sessions ?? []) {
        if (s.nodeId === chosenNode?.nodeId && s.model) push(s.model, s.model);
      }
    }
    return out;
  }, [chosenHost, hosts, group]);

  const modelKey = JSON.stringify([chosenNodeKey, agent]);
  const selectedModelRaw = group ? (savedModelMap[modelKey] ?? "") : "";
  const selectedModel = availableModels.some((m) => m.id === selectedModelRaw) ? selectedModelRaw : "";
  const selectedModelLabel = availableModels.find((m) => m.id === selectedModel)?.label;

  useEffect(() => {
    if (hosts.length > 0 && !nodeId) {
      setNodeId(hosts[0].node.nodeId);
    }
  }, [hosts, nodeId]);

  // Scope quick workspace chips strictly to the selected target device so paths never mix across machines.
  const recentWorkspaces = useMemo(() => {
    const out: string[] = [];
    const isNoisyTemp = (p: string) =>
      /\\appdata\\local\\temp\\|~[0-9a-f]{4}~|\/tmp\/|__workbuddy_cli_host__/i.test(p);
    const push = (w?: string) => {
      const v = w?.trim();
      if (!v || isNoisyTemp(v) || out.some((x) => x.toLowerCase() === v.toLowerCase())) return;
      out.push(v);
    };
    for (const w of savedWorkspacesMap[chosenNodeKey] ?? []) push(w);
    if (isTargetLocal) {
      for (const w of savedWorkspacesMap.__legacy__ ?? []) push(w);
    }
    if (chosenNode) {
      for (const s of chosenNode.sessions.filter((x) => x.adapterType === group?.type)) push(s.workspacePath);
      for (const s of chosenNode.sessions) push(s.workspacePath);
    }
    if (isTargetLocal) {
      for (const w of policy?.workspaceWhitelist ?? []) push(w);
    }
    return out.slice(0, 6);
  }, [savedWorkspacesMap, chosenNodeKey, chosenNode, isTargetLocal, group, policy]);

  // Reset workspace suggestion whenever switching target device so Machine A's path isn't sent to Machine B.
  // For session handoff: keep exact dir on same machine, or auto-match same repo folder name if known on target machine!
  useEffect(() => {
    if (locked) {
      setWorkspace(draft?.dir ?? "");
    } else if (draft?.handoff) {
      if (draft.handoff.sourceNodeId && chosenNodeKey === draft.handoff.sourceNodeId && draft.dir) {
        setWorkspace(draft.dir);
      } else if (draft.handoff.repoBasename) {
        const targetMatch = recentWorkspaces.find(
          (w) => basename(w).toLowerCase() === draft.handoff!.repoBasename!.toLowerCase(),
        );
        setWorkspace(targetMatch ?? "");
      } else {
        setWorkspace("");
      }
    } else {
      setWorkspace("");
    }
    setRemoteBrowserOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosenNodeKey]);

  const browseFolder = async () => {
    if (!chosenNode) {
      showToast("请先选择一台可派发任务的目标设备");
      return;
    }
    if (isTargetLocal && desktop?.pickDirectory) {
      const picked = await desktop.pickDirectory(workspace || undefined);
      if (picked) {
        setWorkspace(picked);
        setSavedWorkspacesMap(rememberWorkspaceForNode(chosenNodeKey, picked));
      }
      return;
    }
    if (!chosenNode.online) {
      showToast(`设备「${chosenNode.displayName}」当前离线，无法远程浏览目录，可手动输入路径排队`);
      return;
    }
    setRemoteBrowserOpen(true);
  };

  const onDropFolder = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (!isTargetLocal) {
      showToast(`当前目标设备为远程机器「${chosenNode?.displayName ?? ""}」，请点击「浏览远程目录」选择`);
      return;
    }
    const file = e.dataTransfer.files?.[0] as (File & { path?: string }) | undefined;
    if (file?.path) {
      setWorkspace(file.path);
      setSavedWorkspacesMap(rememberWorkspaceForNode(chosenNodeKey, file.path));
      showToast(`已填入目录：${basename(file.path) || file.path}`);
    }
  };

  const busyRef=useRef(false);
  const fingerprint=JSON.stringify([isDemo,settings.cloudUrl,settings.localUrl,nodeId,agent,selectedModel,access,lean,workspace.trim(),effectivePrompt,rule,auto]);
  const retry=useRef<{key:string;id:string}|null>(null);
  const [submitted,setSubmitted]=useState("");
  const duplicate=!!submitted&&submitted===fingerprint;
  const unavailable=!isDemo&&!isTargetLocal&&(link.cloud!=="online"||deliveryMode==="error");
  const preview = useMemo(() => {
    if(unavailable)return {tone:"err" as const,outcome:"暂不可派发",text:"请在派发记录中检查本机控制面连接与存储状态。"};
    if(duplicate)return {tone:"info" as const,outcome:"已提交",text:"请先核对派发记录或审批状态。"};
    if (!chosenNode && intended?.node.online) return { tone:"warn" as const, outcome:unavailableLabel(intended.adapter), text:targetStatus(undefined, false, intended) };
    if (!chosenNode) return { tone: "warn" as const, outcome: "尚未选择设备", text: "请选择支持派发的目标设备。" };
    if (missingDir) return {tone:"warn" as const,outcome:"请选择工作目录",text:"写入任务需要目标设备上的具体文件夹。"};
    if (review) return {tone:"warn" as const,outcome:"待确认交付",text:review};
    if (ruleError) return {tone:"warn" as const,outcome:"检查核验条件",text:ruleError};
    if (!policy)
      return { tone: "info" as const, outcome: "节点默认策略", text: "未读取到权限配置，将使用节点默认策略。" };
    if (policy.tier === "observer")
      return {
        tone: "err" as const,
        outcome: "将被拦截",
        text: "当前为「只读观察」模式，所有远程派活都会被拒绝。",
      };
    if(policy.mode)return {tone:"info" as const,outcome:policy.mode==="strict"?"请求批准":policy.mode==="smart"?"智能守护":"完全访问",text:"按发起设备与目标设备中更严格的策略处理。"};
    const wl = policy.workspaceWhitelist;
    const inWl =
      wl.length === 0 ||
      (workspace &&
        wl.some(
          (w) =>
            workspace === w ||
            workspace.startsWith(w.replace(/[\\/]+$/, "") + (chosenNode.osPlatform === "win32" ? "\\" : "/")),
        ));
    if (!inWl)
      return {
        tone: "warn" as const,
        outcome: "需人工审批",
        text: "目录不在白名单内，任务会先进入审批中心等待你确认。",
      };
    if (chosenNode && !chosenNode.online)
      return {
        tone: "warn" as const,
        outcome: "离线排队",
        text: deliveryMode==="disk"?"排队期间，本机控制面会将任务正文以明文保存在本地，重连后复核设备和权限。":"仅在内存中排队，后台重启后会丢失。",
      };
    if (writing || check!=="off") return {tone:"warn" as const,outcome:"需逐次审批",text:"请在审批中心核对设备、目录和指令。"};
    if (!isTargetLocal && policy.tier === "copilot")
      return { tone: "warn" as const, outcome: "可能需审批", text: "跨设备派发默认需要人工审批。" };
    return { tone: "ok" as const, outcome: "等待下发", text: "实际执行与审批以发起端和目标设备的检查结果为准。" };
  }, [policy, workspace, chosenNode, intended, isTargetLocal, deliveryMode, unavailable, duplicate, missingDir, writing,ruleError,check,review]);

  const submit = async () => {
    if (busyRef.current || busy || invalid || duplicate || unavailable || !prompt.trim() || !group || !chosenNode) return;
    busyRef.current=true;
    setBusy(true);
    setResult(null);
    if (workspace.trim()) setSavedWorkspacesMap(rememberWorkspaceForNode(chosenNodeKey, workspace));
    try {
      if (locked) {
        markSent(true);
        clearDraft();
      }
      if(retry.current?.key!==fingerprint) retry.current={key:fingerprint,id:"ui-"+Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,"0")).join("")};
      const r = await dispatch({
        requestId:retry.current.id,
        nodeId: chosenNode?.nodeId,
        adapterType: group.type,
        lean:lean?true:undefined,
        codexSandbox: access==="default"?undefined:access,
        artifact: rule,
        autoCollect:rule?.collect && auto ? true : undefined,
        model: selectedModel || undefined,
        prompt: effectivePrompt,
        workspacePath: workspace.trim() || undefined,
        source: "pet",
      });
      if(r.queued||r.requiresApproval||r.uncertain)setSubmitted(fingerprint);
      if((writing || rule) && (r.queued||r.requiresApproval) && !r.uncertain){setPrompt("");setAccess("default");clearCheck();}
      if(!r.uncertain)retry.current=null;
      setResult({ ok: r.dispatched || Boolean(r.queued) || Boolean(r.requiresApproval), message: r.message,task:r.taskId,records:!!r.taskId&&!r.requiresApproval });
      if (r.dispatched) {
        clearCheck();
        showToast(`已派发给 ${group.meta.name} ✓`);
        setPrompt("");
        setAccess("default");
      }
    } catch (e) {
      setResult({ ok: false, records:!isTargetLocal, message: "派发未确认，请先核实执行状态。" + (e instanceof Error ? e.message : "") });
    } finally {
      busyRef.current=false;
      setBusy(false);
    }
  };

  const accent = group?.meta.accent ?? "#60a5fa";
  const recentSessions = (group?.sessions ?? []).filter((s) => s.nodeId === chosenNode?.nodeId).slice(0, 4);

  return (
    <div className="page-inner dispatch-page" style={{ ["--accent" as string]: accent }}>
      <div className="page-head">
        <div>
          <div className="page-title">派发任务</div>
          <div className="page-desc">{writing?"请核对目标设备和文件夹。批准后，Codex 才会在该工作区执行。":"提交前请核对设备、目录和任务内容。留空目录时使用客户端默认位置。"}</div>
        </div>
        <div className="page-actions">
          <button className="btn sm" onClick={() => navigate("/deliveries")}><History/>派发记录</button>
          <button className="btn sm" onClick={() => navigate("/policy")}>
            <ShieldCheck />
            策略 · {policy ? TIER_LABEL[policy.tier] : "默认"}
          </button>
        </div>
      </div>

      {expired && (
        <div className="banner">
          临时草稿已失效，请重新选择项目或提示词。
          <button className="btn" onClick={() => navigate("/pilot")}>
            返回调度
          </button>
        </div>
      )}
      {locked && (
        <div className="banner info">
          <ShieldCheck />
          <span className="grow">
            {sent ? "本次派发已提交，请先核实处理结果" : targetInvalid ? "目标不可用，禁止派发" : "已锁定执行位置"} ·{" "}
            {chosenNode?.displayName || nodeId} / {group?.meta.name} / {draft?.dir}
          </span>
          <button className="btn sm" onClick={() => navigate("/pilot")}>
            返回调度
          </button>
        </div>
      )}
      {!locked && workspace && invalid && (
        <div className="banner">请检查目标设备和目录。需要本地绝对路径及支持目录派发的客户端。</div>
      )}
      {!group && (
        <div className="banner">
          <AlertTriangle />
          目标 Agent 不可用，请重新选择。
        </div>
      )}
      {/* Top visual Agent roster deck */}
      <section className="dispatch-roster" aria-label="选择目标 Agent">
        {groups.map((g) => {
          const selected = group?.type === g.type;
          const busyNow = g.active.length > 0;
          return (
            <button
              key={g.type}
              type="button"
              className={`d-agent${selected ? " on" : ""}${!g.canDispatch ? " locked" : ""}`}
              style={{ ["--a-accent" as string]: g.meta.accent }}
              disabled={locked || !g.canDispatch}
              title={
                g.canDispatch
                  ? `派发给 ${g.meta.name}`
                  : dispatchSummary(g.hosts, g.active.length)
              }
              onClick={() => {
                setAgent(g.type);
                // Keep explicit device selection across agent changes. Do not silently redirect.
                if (!nodeId) setNodeId(g.hosts.find((h) => h.adapter.capabilities.l2Dispatch)?.node.nodeId);
              }}
            >
              <div className="d-agent-top">
                <AgentIcon type={g.type} size={34} />
                <div className="d-agent-bot">
                  <AgentBot
                    type={g.type}
                    state={selected ? (busyNow ? g.state : "running") : g.state}
                    activity={selected ? (busyNow ? undefined : "typing") : undefined}
                    size={40}
                    shadow={false}
                    tool={g.lead?.currentTool}
                    step={g.lead?.currentStep}
                    seed={`disp-${g.type}`}
                  />
                </div>
              </div>
              <div className="d-agent-name">{g.meta.name}</div>
              <div className="d-agent-sub">
                {g.canDispatch && <StateDot state={g.state} />}
                <span>{dispatchSummary(g.hosts, g.active.length)}</span>
              </div>
            </button>
          );
        })}
      </section>

      {draft?.handoff && (
        <section
          className="card"
          style={{
            padding: "11px 15px",
            marginBottom: 12,
            borderColor:
              (draft.handoff.sourceNodeId && chosenNodeKey !== draft.handoff.sourceNodeId && !workspace.trim()) ||
              (draft.handoff.git?.dirtyCount ?? 0) > 0
                ? "rgba(251, 191, 36, 0.48)"
                : "rgba(96, 165, 250, 0.42)",
            display: "grid",
            gap: 6,
          }}
        >
          <div className="hstack" style={{ flexWrap: "wrap", gap: 8 }}>
            <span className="pill sm run">
              续接自 {draft.handoff.sourceNodeName} · {draft.handoff.sourceAdapter}
            </span>
            {draft.handoff.cached && (
              <span className="pill sm warn">
                缓存于 {draft.handoff.cachedAt ? fmtWallTime(draft.handoff.cachedAt) : "近期"}
                {draft.handoff.sourceOffline ? " · 源设备离线" : ""}
              </span>
            )}
            {draft.handoff.git?.isGitRepo ? (
              <span className="pill sm muted">
                Git {draft.handoff.git.branch || "HEAD"}
                {draft.handoff.git.commit ? ` @ ${draft.handoff.git.commit}` : ""}
                {draft.handoff.git.dirtyCount > 0 ? ` · 原机 ${draft.handoff.git.dirtyCount} 个未提交文件` : " · 原机工作区干净"}
              </span>
            ) : (
              <span className="pill sm warn">原目录非 Git 仓库</span>
            )}
          </div>
          {draft.handoff.sourceNodeId && chosenNodeKey !== draft.handoff.sourceNodeId && !workspace.trim() && (
            <div style={{ fontSize: 12.5, color: "var(--warn)", lineHeight: 1.55 }}>
              <AlertTriangle size={13} style={{ verticalAlign: "-2px", marginRight: 5 }} />
              当前目标设备「{chosenNode?.displayName || "未选设备"}」尚未匹配到原项目目录
              {draft.handoff.repoBasename ? `（${draft.handoff.repoBasename}）` : ""}。请先确认目标电脑已同步代码（例如{" "}
              <code>git pull</code>），并在下方点击「浏览目录」选择对应项目文件夹，避免在空目录中开工。
            </div>
          )}
          {draft.handoff.sourceNodeId &&
            chosenNodeKey !== draft.handoff.sourceNodeId &&
            (draft.handoff.git?.dirtyCount ?? 0) > 0 && (
              <div style={{ fontSize: 12, color: "var(--text-2)" }}>
                注意：原设备生成交接卡时仍有 {draft.handoff.git!.dirtyCount} 个未提交改动文件（已在下方交接卡列出），跨机续接前请确认是否已同步。
              </div>
            )}
        </section>
      )}

      <div className="dispatch-grid">
        {/* Left: Unified Command Composer */}
        <section
          className={`card mission-box${dragOver ? " drag-over" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            if (locked) {
              e.preventDefault();
              setDragOver(false);
            } else onDropFolder(e);
          }}
        >
          <div className="composer-top">
            <div className="composer-ctx-group">
              <span className="composer-ctx-label">
                <Laptop />
                设备
              </span>
              <div className="composer-pills">
                {allHosts.length === 0 ? (
                  <span className="muted" style={{ fontSize: 12 }}>
                    暂无已安装设备
                  </span>
                ) : (
                  allHosts.map((h) => {
                    const canSend = h.adapter.capabilities.l2Dispatch;
                    const active = canSend && chosenNode?.nodeId === h.node.nodeId;
                    return (
                      <button
                        key={h.node.nodeId}
                        type="button"
                        disabled={locked || !canSend}
                        className={`c-pill${active ? " on" : ""}`}
                        style={!canSend ? { opacity: 0.68, cursor: "not-allowed" } : undefined}
                        title={
                          canSend
                            ? `派发到 ${h.node.displayName}`
                            : h.node.online ? targetStatus(undefined, false, h) : "设备离线，暂无可用的派发入口"
                        }
                        onClick={() => canSend && setNodeId(h.node.nodeId)}
                      >
                        <span className={`dot ${!canSend ? "muted" : h.node.online ? "ok" : "warn"}`} />
                        <span>{h.node.displayName}</span>
                        <span className="dim">{canSend ? (h.node.online ? "在线" : "离线排队")
                          : h.node.online ? unavailableLabel(h.adapter) : "离线"}</span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            <div className="composer-ctx-group composer-ws">
              <span className="composer-ctx-label">
                <FolderOpen />
                目录
              </span>
              <div className="composer-ws-box">
                <input
                  className="composer-ws-input mono"
                  readOnly={locked}
                  placeholder="可选，点右侧选择目录"
                  value={workspace}
                  onChange={(e) => setWorkspace(e.target.value)}
                />
                {workspace && !locked && (
                  <button
                    type="button"
                    className="composer-ws-clear"
                    onClick={() => setWorkspace("")}
                    title="不指定工作目录"
                  >
                    ×
                  </button>
                )}
                <button
                  type="button"
                  className="composer-browse"
                  disabled={locked}
                  onClick={() => void browseFolder()}
                  title={
                    isTargetLocal && desktop?.pickDirectory
                      ? "打开本机文件夹选择器"
                      : `浏览 ${chosenNode?.displayName ?? "目标设备"} 上的真实目录`
                  }
                >
                  <FolderSearch />
                  {isTargetLocal && desktop?.pickDirectory ? "选择文件夹" : "浏览远程目录"}
                </button>
              </div>
            </div>

            {group && (
              <div className="composer-ctx-group composer-model">
                <span className="composer-ctx-label">
                  <Cpu />
                  模型
                </span>
                {availableModels.length > 0 ? (
                  <select
                    className="composer-model-select"
                    value={selectedModel}
                    onChange={(e) => setSavedModelMap(saveModelForAgent(modelKey, e.target.value))}
                    title="选择派发此任务时使用的模型"
                  >
                    <option value="">默认模型（跟随客户端）</option>
                    {availableModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span
                    className="c-pill"
                    style={{ opacity: 0.7, cursor: "default" }}
                    title="该 Agent 的 CLI 将自动使用其配置文件中的默认模型"
                  >
                    跟随客户端配置
                  </span>
                )}
              </div>
            )}
          </div>

          {!locked && recentWorkspaces.length > 0 && (
            <div className="composer-ws-quick">
              <span className="dim">{chosenNode ? `${chosenNode.displayName} 常用目录` : "常用目录"}</span>
              {recentWorkspaces.map((w) => (
                <button
                  key={w}
                  type="button"
                  className={`ws-chip mono${workspace.toLowerCase() === w.toLowerCase() ? " on" : ""}`}
                  onClick={() => {
                    setWorkspace(w);
                    setSavedWorkspacesMap(rememberWorkspaceForNode(chosenNodeKey, w));
                  }}
                  title={w}
                >
                  <FolderOpen />
                  {basename(w) || w}
                </button>
              ))}
              {workspace && (
                <button type="button" className="ws-chip ghost" onClick={() => setWorkspace("")}>
                  不限目录
                </button>
              )}
            </div>
          )}

          {delivery && !sent && (
            <div className="pilot-review" role="status">
              <FileCheck2 size={16} />
              <div>
                <strong>交付草稿 · {check !== "off" ? output || "待填写" : delivery.output}{delivery.wantsCollect ? " · 需取回本机" : ""}</strong>
                <div>{review || ruleError || "已确认交付要求，请核对下方文件和任务内容。"}</div>
              </div>
              <button className="btn sm" type="button" disabled={busy} onClick={() => setDelivery(undefined)}
                title="保留任务正文，移除核验和取回要求">取消交付要求</button>
            </div>
          )}
          {(canLean||lean)&&<label className="pilot-mode composer-lean-mode"><input type="checkbox" disabled={busy} checked={lean} onChange={e=>setLean(e.target.checked)}/>
            <span>轻量执行模式</span> <small>{canLean?"本次禁用 MCP、应用与插件，保留工作区工具。需指定目录并审批。":"此节点不支持，请关闭或切换目标。"}</small></label>}
          {supportsAccess && (
            <div className="exec-access">
              <span><ShieldCheck size={14}/> 执行权限</span>
              <div role="group" aria-label="本次 Codex 执行权限">
                {([["default","沿用 CLI"],["read-only","只读"],["workspace-write","工作区写入"]] as const)
                  .map(([value,label])=><button key={value} type="button" disabled={busy}
                    aria-pressed={access===value} onClick={()=>setAccess(value)}>{label}</button>)}
              </div>
              <small className={writing?"caution":""} aria-live="polite">
                {missingDir?"请选择具体文件夹":writing?(policy?.mode?"按两端策略核对写入":"本次写入需审批"):access==="read-only"?"请求只读沙箱":"使用设备端默认配置"}
              </small>
            </div>
          )}
          {writing && workspace && !targetInvalid && <div className="exec-target" title={workspace}><FolderOpen size={13}/><span>{chosenNode?.displayName}</span><code>{workspace}</code></div>}
          {canCheck && (
            <details className="file-check" open={!!delivery || undefined} key={chosenNodeKey+agent+access}>
              <summary>
                <FileCheck2 size={15}/> 交付文件
                <span>{rule ? (collect ? "核验并取回" : "仅核验") + " · " + (rule.output || "待填写") : "可选 · 指定希望收到的成果"}</span>
                <ChevronRight size={14}/>
              </summary>
              <div className="exec-access">
              <div role="group" aria-label="产物核验方式">
                {([["off","关闭"],["file","新增或更新"],["copy","原文比对"]] as const).map(([value,label])=>
                  <button key={value} type="button" disabled={busy} aria-pressed={check===value}
                    onClick={()=>{setCheck(value);if(value==="off")setCollect(false)}}>{label}</button>)}
              </div>
              <small>{rule ? ((policy?.mode==="smart"||policy?.mode==="turbo")?"按双端策略 · 单文件 ≤ 16 MiB":"需审批 · 单文件 ≤ 16 MiB") : "可选"}</small>
              {rule && <div className="file-fields">
                {check==="copy" && <label>原文件<input className="input mono" placeholder="input.txt" value={source}
                  maxLength={240} disabled={busy} onChange={e=>setSource(e.target.value)} /></label>}
                <label>输出文件<input className="input mono" placeholder={check==="copy"?"output.txt":"reports/result.md"} value={output}
                  maxLength={240} disabled={busy} onChange={e=>{setOutput(e.target.value);setCollect(false)}} /></label>
                <p aria-live="polite" className={ruleError?"warn":""}>{ruleError || (check==="copy" ?
                  "输出需与执行前的原文一致，且原文件内容保持不变。" :
                  "任务结束后检查文件是否新建或内容已更新。")}</p>
                {rule.output && !ruleError && !prompt.includes(rule.output) &&
                  <button type="button" className="insert-file" disabled={busy} onClick={()=>append(check==="copy" ?
                    "将「"+rule.source+"」原样复制到「"+rule.output+"」，保留原文件不变。" :
                    "请将最终成果保存为工作目录中的「"+rule.output+"」。")}>将文件要求加入任务描述</button>}
                {canCollect && !collect && !ruleError && collectionHint(rule.output) && <p className="warn">{collectionHint(rule.output)}</p>}
                {(canCollect || collect) && <label className="collect-choice">
                  <input type="checkbox" checked={collect} disabled={busy || (!collect && !!collectionHint(rule.output))} onChange={e=>setCollect(e.target.checked)}/>
                  允许取回文件到本机
                  <span>完成后 30 分钟内 · ≤ 4 MiB</span>
                </label>}
                {delivery?.suggestAuto && collect && !auto && <p className="auto-intent" role="status">
                  {canAuto ? "指令中提到了自动取回。请勾选下方选项，或保留手动取回。" : "本次只能手动取回，请在完成后到文件中心保存。"}
                </p>}
                {collect && (canAuto||auto) && <label className="collect-choice fc-opt-in">
                  <input type="checkbox" checked={auto} disabled={busy} onChange={e=>setAuto(e.target.checked)}/>
                  核验后自动取回
                  <span>本机 · 下载 / Kivo · 按任务分开保存</span>
                </label>}
                {collect && <p>{auto ? "本机后台会在首次核验通过后自动保存一份。请保持两端后台运行，保存失败可在文件中心手动取回。" :
                  "在文件中心手动取回。授权到期或后台重启后，可重新申请 30 分钟。"}</p>}
                {!isTargetLocal && !canCollect && !collect && <p>取回文件需两端均已关联在线且支持加密取回通道。</p>}
              </div>}
              </div>
            </details>
          )}
          <div className="composer-body">
            <textarea
              className="composer-textarea"
              placeholder={`告诉 ${group?.meta.name ?? "Agent"} 你想做什么…\n例如：跑一遍单元测试，把失败的用例修好，并总结修改了哪些文件`}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void submit();
              }}
            />

            {advice && <label className="pull-utf">
              <span><input type="checkbox" checked={protect} disabled={busy} onChange={e=>setProtect(e.target.checked)}/> Windows UTF-8 保护</span>
              <small>{protect?"审批原文将追加以下提示。"+advice:"已关闭，按原文提交"}</small>
            </label>}
            {entries.length > 0 && (
              <div className="composer-starters">
                <span className="composer-starters-tag">我的指令</span>
                {entries.map((st, i) => (
                  <button
                    type="button"
                    key={i}
                    className="starter-chip"
                    aria-label={"插入 " + st.title}
                    title={st.body.slice(0, 240)}
                    onClick={() => fields(st.body).length ? showTemplate(st) : append(st.body)}
                  >
                    {st.title}
                  </button>
                ))}
              </div>
            )}
            <div className="composer-starters">
              <span className="composer-starters-tag">
                <Sparkles />
                快捷指令
              </span>
              {STARTERS.map((st) => (
                <button
                  key={st.label}
                  type="button"
                  className="starter-chip"
                  onClick={() => setPrompt((v) => (v ? v + "\n\n" + st.prompt : st.prompt))}
                >
                  {st.label}
                </button>
              ))}
            </div>
          </div>

          {result && (
            <div className="composer-result-wrap">
              <div className={`banner ${result.ok ? "info" : ""}`} style={{ marginBottom: 0 }}>
                {result.ok ? <CheckCircle2 /> : <Info />}
                <span className="grow">{result.message}</span>
                {(result.ok||result.records) && (
                  <button
                    className="btn sm"
                    onClick={() =>
                      navigate(
                        result.task?"/tasks?id="+encodeURIComponent(result.task):result.records?"/tasks":result.message.includes("审批") || result.message.includes("approval")
                          ? "/approvals"
                          : `/agent/${group?.type ?? agent}`,
                      )
                    }
                  >
                    查看进度
                    <ArrowUpRight />
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="composer-foot">
            <div className={`preflight-pill tone-${preview.tone}`} title={preview.text}>
              {preview.tone === "ok" ? <CheckCircle2 /> : preview.tone === "err" ? <XCircle /> : <AlertTriangle />}
              <span>{preview.outcome}</span>
              <span className="preflight-note truncate">{preview.text}</span>
            </div>

            <div className="hstack" style={{ gap: 10, flexShrink: 0 }}>
              <kbd className="kbd">Ctrl ↵</kbd>
              <button
                type="button"
                className="btn primary composer-send"
                disabled={invalid || busy || duplicate || unavailable || !prompt.trim() || !chosenNode}
                onClick={() => void submit()}
              >
                <Send />
                {busy ? "派发中…" : duplicate?"已提交": `派发给 ${group?.meta.short ?? "Agent"}`}
              </button>
            </div>
          </div>
        </section>

        {/* Right rail: Flight Check Pipeline + Recent Sessions */}
        <aside className="dispatch-rail">
          <div className="card flight-card">
            <div className="flight-head">
              <div className="hstack" style={{ gap: 10 }}>
                {group && <AgentIcon type={group.type} size={28} />}
                <div>
                  <div className="flight-title">派发确认</div>
                  <div className="dim" style={{ fontSize: 11.5 }}>
                  {group?.meta.name} @ {intended?.node.displayName ?? "未选设备"}
                    {selectedModelLabel ? ` · ${selectedModelLabel}` : ""}
                  </div>
                </div>
              </div>
              <span
                className={`pill sm ${preview.tone === "ok" ? "ok" : preview.tone === "err" ? "err" : "warn"}`}
              >
                {policy ? TIER_LABEL[policy.tier] : "默认"}
              </span>
            </div>

            <div className="flight-steps">
              <div className="flight-step">
                <span className={`flight-dot ${preview.tone === "err" ? "err" : "ok"}`}>
                  {preview.tone === "err" ? <ShieldAlert /> : <ShieldCheck />}
                </span>
                <div>
                  <div className="flight-step-name">权限策略</div>
                  <div className="flight-step-sub">
                    {policy?.tier === "observer" ? "只读模式将拦截所有写入与派活" : "校验权限档位与目录白名单"}
                  </div>
                </div>
              </div>

              <div className="flight-step">
                <span className={`flight-dot ${chosenNode?.online ? "ok" : "warn"}`}>
                  {chosenNode?.online ? <Terminal /> : <Clock3 />}
                </span>
                <div>
                  <div className="flight-step-name">执行设备</div>
                  <div className="flight-step-sub">
                    {targetStatus(chosenNode, deliveryMode === "disk", intended)}
                  </div>
                </div>
              </div>

              <div className="flight-step">
                <span
                  className={`flight-dot ${preview.tone === "ok" ? "run" : preview.tone === "err" ? "err" : "warn"}`}
                >
                  {preview.tone === "ok" ? <Send /> : preview.tone === "err" ? <XCircle /> : <AlertTriangle />}
                </span>
                <div>
                  <div className="flight-step-name">{preview.outcome}</div>
                  <div className="flight-step-sub">{rule ? (collect ? auto ? "核验通过后自动保存到本机的下载文件夹" : "核验通过后，在本机的文件中心取回文件" : "任务结束后自动核验指定文件") : writing?"工作区写入需经本次审批，拒绝策略优先":"是否触发审批取决于生效的权限规则"}</div>
                </div>
              </div>
            </div>

            <button
              className="btn sm"
              style={{ width: "100%", marginTop: 12 }}
              onClick={() => navigate("/policy")}
            >
              <ShieldCheck />
              管理白名单与权限档位
            </button>
          </div>

          {recentSessions.length > 0 && (
            <div className="card recent-card">
              <div className="card-head" style={{ paddingBottom: 8 }}>
                <div className="card-title">
                  <History />
                  {group?.meta.short} 最近任务
                </div>
                <button className="tl-link" onClick={() => group && navigate(`/agent/${group.type}`)}>
                  详情
                </button>
              </div>
              <div className="recent-list">
                {recentSessions.map((s) => {
                  const displayTitle = sessionDisplayTitle(s, settings.sessionMeta);
                  return (
                    <div key={`${s.nodeId}:${s.sessionId}`} className="recent-row">
                      <button
                        type="button"
                        className="recent-main"
                        onClick={() =>
                          navigate(
                            `/agent/${s.adapterType}?session=${encodeURIComponent(`${s.nodeId}:${s.sessionId}`)}`,
                          )
                        }
                        title={displayTitle}
                      >
                        <StateDot state={s.state} />
                        <span className="truncate">{displayTitle}</span>
                      </button>
                      <div className="recent-sub">
                        <span>{relTime(s.updatedAt)}</span>
                        {s.workspacePath && (
                          <button
                            type="button"
                            className="recent-ws mono"
                            disabled={locked}
                            onClick={() => {
                              if (hosts.some((h) => h.node.nodeId === s.nodeId)) setNodeId(s.nodeId);
                              if (locked) return;
                              setWorkspace(s.workspacePath ?? "");
                              if (s.workspacePath)
                                setSavedWorkspacesMap(rememberWorkspaceForNode(s.nodeId, s.workspacePath));
                            }}
                            title={`填入目录：${s.workspacePath}`}
                          >
                            用此目录 · {basename(s.workspacePath)}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </aside>
      </div>
      {remoteBrowserOpen && chosenNode && (
        <RemoteFolderModal
          node={chosenNode}
          initialPath={workspace}
          bookmarks={recentWorkspaces}
          onSelect={(dirPath) => {
            setWorkspace(dirPath);
            setSavedWorkspacesMap(rememberWorkspaceForNode(chosenNode.nodeId, dirPath));
            setRemoteBrowserOpen(false);
            showToast(`已选定 ${chosenNode.displayName} 目录：${basename(dirPath) || dirPath}`);
          }}
          onClose={() => setRemoteBrowserOpen(false)}
        />
      )}
      {template && <Variables item={template} close={()=>showTemplate(undefined)} insert={append}/>}
      {toast}
    </div>
  );
}
