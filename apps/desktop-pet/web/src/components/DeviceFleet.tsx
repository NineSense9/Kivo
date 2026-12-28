import { useEffect, useState, type DragEvent as ReactDragEvent } from "react";
import { ArrowUpRight, Ban, Check, ChevronRight, CircleHelp, Clock3, Globe2, Monitor, Pencil, Plus, RefreshCw, Search, Send, ShieldCheck, SlidersHorizontal, Trash2, Upload, Wifi, X } from "lucide-react";
import { useKivo } from "../lib/store";
import { groupAgents, type AgentGroup } from "../lib/aggregate";
import { agentMeta, STATE_META } from "../lib/agents";
import { fmtClock, fmtTps, fmtWallTime, relTime } from "../lib/format";
import { desktop } from "../lib/desktop";
import { AgentIcon, OsIcon, useToast } from "./ui";
import { useFirstQuota } from "./QuotaStrip";
import { DevicePortrait } from "./DevicePortrait";
import { Dialog, MoreMenu } from "./Desk";
import { unavailableLabel } from "../lib/dispatchHosts";

import {stored} from "../lib/studio";
import type {Alias} from "../lib/pilotPlan";

type Navigate = (path: string) => void;
type Scope = "全部" | "在线" | "离线";
const platforms:Record<string,string> = {win32:"Windows",darwin:"macOS",linux:"Linux"};

function Instance({g,online,navigate}:{g:AgentGroup;online:boolean;navigate:Navigate}) {
  const {node,adapter}=g.hosts[0];
  const {item,pct,quota,value,low}=useFirstQuota(node.nodeId,g.type,online);
  const dispatchable=online&&adapter.capabilities.l2Dispatch;
  const name=node.displayName+" 的 "+g.meta.name;
  const state=online?g.state:"offline";
  const caption=STATE_META[state];
  const quotaLabel=!online?"设备离线":item?.label??(quota===undefined?"查询中…":quota?.error?"查询失败":"未上报");
  const step=g.approvals[0]?.title || g.lead?.currentStep || g.lead?.title;
  return <div className="instance-row instance-grid">
    <button className="instance-name" aria-label={"查看 "+name}
      onClick={()=>navigate("/agent/"+encodeURIComponent(g.type)+"?node="+encodeURIComponent(node.nodeId))}>
      <AgentIcon type={g.type} size={29}/>
      <span><b className="truncate">{g.meta.name}</b>
        <small className="truncate" title={adapter.version}>{adapter.version ? "v"+adapter.version.replace(/^v/,"") : g.meta.vendor}</small></span>
    </button>
    <div className="instance-status">
      <span className={"state-cell "+caption.tone}><i/>{caption.label}</span>
      <small className="truncate" title={online?step:undefined}>{!online?"暂停更新":g.active.length?g.active.length+" 个活跃会话":step || "暂无会话"}</small>
    </div>
    <div className="instance-quota" title={online?[quotaLabel, item?.resetAt ? "重置于 "+new Date(item.resetAt).toLocaleString() : quota?.note].filter(Boolean).join(" · "):undefined}>
      <span>{online?value:"—"}{online&&pct!==null&&<i className="quota-track"><i style={{width:pct+"%",background:low?"var(--warn)":g.meta.accent}}/></i>}</span>
      <small className="truncate">{quotaLabel}</small>
    </div>
    <span className="num instance-rate">{online&&g.active.length?fmtTps(g.tokPerSec):"—"}</span>
    <div className="fleet-action">
      <button className="btn sm" aria-label={"派发至 "+name} disabled={!dispatchable}
        title={dispatchable?"指定此设备和 Agent 派发":!online?"设备离线":adapter.notes || unavailableLabel(adapter)}
        onClick={()=>navigate("/dispatch?"+new URLSearchParams({agent:g.type,node:node.nodeId}))}>
        {dispatchable&&<Send/>}{!online?"离线":dispatchable?"派发":unavailableLabel(adapter)}
      </button>
      <button className="btn ghost icon sm" title="查看会话与额度" aria-label={"打开详情 "+name}
        onClick={()=>navigate("/agent/"+encodeURIComponent(g.type)+"?node="+encodeURIComponent(node.nodeId))}><ChevronRight/></button>
    </div>
  </div>;
}

export function DeviceFleet({navigate,manage,pair}:{navigate:Navigate;manage:()=>void;pair:()=>void}){
  const {nodes,localNodeId,settings,pairedDevices,peerLinks,hives,isDemo,setDeviceAccess,renameDevice,reconcilePeersNow,probePeerEndpoint,pushFileToPeer,link}=useKivo();
  const [query,setQuery]=useState("");
  const [scope,setScope]=useState<Scope>("全部");
  const [selected,setSelected]=useState<string>();
  const [busy,setBusy]=useState(false);
  const [reconciling,setReconciling]=useState(false);
  const [probeIpDraft,setProbeIpDraft]=useState("");
  const [probeBusy,setProbeBusy]=useState(false);
  const [renamingId,setRenamingId]=useState<string | null>(null);
  const [renameDraft,setRenameDraft]=useState("");
  const [renameBusy,setRenameBusy]=useState(false);
  const [confirmAccess,setConfirmAccess]=useState<{id:string;name:string;action:"revoke"|"allow"|"remove"}|null>(null);
  const [dropTargetId,setDropTargetId]=useState<string | null>(null);
  const [confirmDrop,setConfirmDrop]=useState<{targetId:string;targetName:string;filePath:string;fileName:string;bytes:number}|null>(null);
  const [toast,showToast]=useToast();

  const handleCardFileDrop = async (e: ReactDragEvent, targetId: string, targetName: string, online: boolean, isLocal: boolean) => {
    e.preventDefault();
    e.stopPropagation();
    setDropTargetId(null);
    if (isLocal) {
      showToast("不能向本机自身拖放投递，请拖到另一台在线关联设备上");
      return;
    }
    if (!online) {
      showToast(`「${targetName}」当前离线，上线后可拖放秒传`);
      return;
    }
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    const filePath = desktop?.getFilePath?.(file) || (file as File & { path?: string }).path || "";
    if (!filePath) {
      showToast("无法读取本地文件路径，请从资源管理器拖入普通文件");
      return;
    }
    const stat = desktop?.statLocalFile
      ? await desktop.statLocalFile(filePath)
      : { exists: true, isFile: true, bytes: file.size, name: file.name };
    if (!stat?.isFile) {
      showToast("仅支持拖放投递单个普通文件");
      return;
    }
    if (stat.bytes > 50 * 1024 * 1024) {
      setConfirmDrop({ targetId, targetName, filePath, fileName: stat.name, bytes: stat.bytes });
      return;
    }
    showToast(`正在向 ${targetName} 投递 ${stat.name}…`);
    const res = await pushFileToPeer(targetId, filePath);
    showToast(res.ok ? `已送达 ${targetName} 的 下载/Kivo（SHA-256 已校验）✓` : (res.error || "投递失败"));
  };
  const origin=JSON.stringify([isDemo?"demo":"live",settings.cloudUrl,settings.localUrl]);
  const aliases=stored<Alias>("aliases").filter(a=>a?.origin===origin&&typeof a.name==="string");
  const ids=new Set([...nodes.map(n=>n.nodeId),...pairedDevices.map(p=>p.nodeId)]);
  const devices=[...ids].map(id=>{
    const node=nodes.find(n=>n.nodeId===id);
    const record=pairedDevices.find(p=>p.nodeId===id);
    const peer=peerLinks.find(p=>p.nodeId===id);
    const revoked=record?.status==="revoked"||peer?.status==="revoked";
    const online=Boolean(node?.online)&&!revoked;
    const platform=node?.osPlatform??record?.osPlatform??peer?.osPlatform??"";
    const name=node?.displayName||record?.displayName||peer?.displayName||id;
    const agents=node&&!revoked?groupAgents([node]).filter(g=>g.installed&&!settings.hiddenAgents?.includes(g.type)):[];
    const pending=revoked?[]:hives.flatMap(h=>h.workers.filter(w=>w.nodeId===id&&
      (w.status==="stop_unconfirmed"||w.status==="reconciling")).map(w=>({h,w})));
    const running=online?agents.reduce((n,g)=>n+g.active.length,0):0;
    const approvals=online?agents.reduce((n,g)=>n+g.approvals.length,0):0;
    return {id,aliases:aliases.filter(a=>a.node===id).map(a=>a.name),node,record,peer,online,platform,name,agents,pending,running,approvals,revoked,local:id===localNodeId,
      last:node?.lastHeartbeatAt??record?.lastSeenAt??peer?.lastSeenAt,os:[platforms[platform]||platform||"系统未知",node?.arch].filter(Boolean).join(" · ")};
  }).sort((a,b)=>Number(b.local)-Number(a.local)||Number(b.online)-Number(a.online)||a.name.localeCompare(b.name));
  const q=query.trim().toLowerCase();
  const list=devices.filter(d=>(scope==="全部"||d.online===(scope==="在线"))&&
    [d.name,d.id,d.os,...d.aliases,...d.agents.flatMap(g=>[g.meta.name,g.type])].some(s=>s.toLowerCase().includes(q)));
  const active=list.find(d=>d.id===selected)??list[0];
  const onlineCount=devices.filter(d=>d.online).length;
  const clear=()=>{setScope("全部");setQuery("");setSelected(undefined)};
  useEffect(() => {
    if (renamingId && active?.id !== renamingId) {
      setRenamingId(null);
      setRenameDraft("");
    }
    setProbeIpDraft("");
  }, [active?.id, renamingId]);
  const handleReconcileNow = async () => {
    if (reconciling) return;
    setReconciling(true);
    try {
      const r = await reconcilePeersNow();
      if (!r.ok) {
        showToast(r.error || "重连寻址失败");
      } else if (r.onlineCount && r.onlineCount > 0) {
        showToast("已重新寻址并恢复关联设备连接 ✓");
      } else {
        showToast("已完成局域网与 Tailscale 自动寻址，暂未探测到对方在线");
      }
    } finally {
      setReconciling(false);
    }
  };
  const handleDirectProbe = async () => {
    if (!active || probeBusy || !probeIpDraft.trim()) return;
    setProbeBusy(true);
    try {
      const targetId = active.peer?.peerId || active.id;
      const r = await probePeerEndpoint(targetId, probeIpDraft.trim());
      if (r.ok) {
        setProbeIpDraft("");
        showToast(`已通过加密握手直连 ${active.name}（${r.endpoint}）✓`);
      } else {
        showToast(r.error || "未能连接该地址上的关联设备");
      }
    } finally {
      setProbeBusy(false);
    }
  };
  const startRename = () => {
    if (!active) return;
    setRenamingId(active.id);
    setRenameDraft(active.name);
  };
  const submitRename = async () => {
    if (!active || renameBusy) return;
    const clean = renameDraft.trim();
    if (!clean) {
      showToast("请输入设备名称");
      return;
    }
    if (clean === active.name) {
      setRenamingId(null);
      return;
    }
    setRenameBusy(true);
    try {
      const r = await renameDevice(active.id, clean);
      if (r.ok) {
        setRenamingId(null);
        showToast(`已将设备命名为「${clean}」，关联设备将自动同步 ✓`);
      } else {
        showToast(r.error ?? "设备重命名失败");
      }
    } finally {
      setRenameBusy(false);
    }
  };
  const requestAccess=(action:"revoke"|"allow"|"remove")=>{
    if(!active||busy||isDemo)return;
    setConfirmAccess({id:active.id,name:active.name,action});
  };
  const executeAccess=async()=>{
    if(!confirmAccess||busy||isDemo)return;
    const {id,action}=confirmAccess;
    const label={allow:"恢复关联",remove:"解除关联并移除",revoke:"暂停关联访问"}[action];
    setConfirmAccess(null);
    setBusy(true);
    try { showToast(await setDeviceAccess(id,action)?label+"成功":"操作失败，请刷新设备状态"); }
    finally { setBusy(false); }
  };
  return <div className="page-inner studio fleet">
    <header className="studio-heading">
      <h1>设备中心</h1><span className="fleet-count">{onlineCount} / {devices.length} 在线</span>
      <button className="btn primary" style={{marginLeft:"auto"}} onClick={pair}><Plus/>关联设备</button>
      <MoreMenu
        items={[
          { label: "管理 Agent 显示", icon: <SlidersHorizontal size={14} />, onClick: manage },
          { label: "派发记录与后台服务", icon: <Clock3 size={14} />, onClick: () => navigate("/deliveries") },
        ]}
      />
    </header>
    <div className="fleet-layout">
      <aside className="host-directory">
        <label className="studio-input"><Search size={15}/><input type="search" aria-label="搜索设备或 Agent" placeholder="搜索设备、别名或 Agent…"
          value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==="Escape")setQuery("")}}/>
          {query&&<button aria-label="清除设备搜索" onClick={()=>setQuery("")}><X size={14}/></button>}
        </label>
        <div className="fleet-filter">{(["全部","在线","离线"] as const).map(key=><button key={key} aria-pressed={scope===key} onClick={()=>setScope(key)}>{key}</button>)}</div>
        {list.map(d=><button
          className="host-row"
          key={d.id}
          onClick={()=>setSelected(d.id)}
          aria-pressed={active?.id===d.id}
          style={dropTargetId===d.id?{borderColor:"var(--sel)",background:"var(--brand-soft)"}:undefined}
          onDragOver={e=>{if(!d.local&&d.online&&e.dataTransfer?.types?.includes("Files")){e.preventDefault();setDropTargetId(d.id)}}}
          onDragLeave={()=>{if(dropTargetId===d.id)setDropTargetId(null)}}
          onDrop={e=>void handleCardFileDrop(e,d.id,d.name,d.online,d.local)}
        >
          <span className="host-glyph"><OsIcon platform={d.platform} tags={d.node?.tags}/><i className={"dot "+(d.online?"ok":"muted")}/></span>
          <span className="host-copy">
            <b className="truncate" title={d.name}>{d.name}</b>
            <small className="truncate">{platforms[d.platform]||d.platform||"未知"} · {d.revoked?"已暂停关联":!d.online?(d.last?`离线 · 最后在线 ${fmtWallTime(d.last)}`:"离线"):d.running?d.running+" 活跃":"空闲"}</small>
          </span>
          {d.pending.length+d.approvals>0?<span className="fleet-alert">{d.pending.length+d.approvals}</span>:<ChevronRight className="host-next"/>}
        </button>)}
        {!list.length&&<div className="fleet-no-host">没有匹配的设备</div>}
        <button className="fleet-settings" onClick={pair}><ShieldCheck size={15}/>关联设备与访问设置<ArrowUpRight size={14}/></button>
      </aside>
      {!active ? <section className="fleet-blank"><Monitor size={32}/><b>{devices.length?"未找到设备":"还没有关联设备"}</b>
        {devices.length?<button className="btn sm" onClick={clear}>重置筛选</button>:<button className="btn primary" onClick={pair}>关联第一台设备</button>}</section> :
      <section
        className="fleet-main"
        key={active.id}
        onDragOver={e=>{if(!active.local&&active.online&&e.dataTransfer?.types?.includes("Files")){e.preventDefault();setDropTargetId(active.id)}}}
        onDragLeave={()=>{if(dropTargetId===active.id)setDropTargetId(null)}}
        onDrop={e=>void handleCardFileDrop(e,active.id,active.name,active.online,active.local)}
      >
        <article className="host-overview" style={dropTargetId===active.id?{borderColor:"var(--sel)",boxShadow:"0 0 0 2px rgba(59,130,246,0.28)"}:undefined}>
          <div className="host-summary">
            <DevicePortrait platform={active.platform} laptop={Boolean(active.node?.tags.includes("laptop")||active.platform==="darwin")}/>
            <div className="host-title">
              <div className="fleet-eyebrow"><span className={"dot "+(active.online?"ok":"muted")}/>{active.revoked?"关联已暂停":active.online?"在线":"离线"}
                <span>·</span>{active.local?"本机":active.peer||active.record?"关联设备":"远程节点"}
                {!active.local&&active.peer&&<span className="host-peer-channel">
                  {active.peer.channelKind==="tailscale"?<><Globe2 size={11}/>Tailscale 直连</>:active.online?<><Wifi size={11}/>局域网直连</>:"自动寻址中"}
                </span>}
              </div>
              {renamingId===active.id ? (
                <form className="host-rename-row" onSubmit={e=>{e.preventDefault();void submitRename()}}>
                  <input
                    className="input host-rename-input"
                    aria-label="设备名称"
                    autoFocus
                    maxLength={48}
                    value={renameDraft}
                    onChange={e=>setRenameDraft(e.target.value)}
                    onKeyDown={e=>{if(e.key==="Escape"){setRenamingId(null);setRenameDraft("")}}}
                    placeholder="输入设备名称，如 主力台式机 / 轻薄本…"
                  />
                  <button type="submit" className="btn sm primary" disabled={renameBusy||!renameDraft.trim()}>
                    <Check size={13}/>{renameBusy?"保存中…":"保存"}
                  </button>
                  <button type="button" className="btn sm ghost" disabled={renameBusy} onClick={()=>{setRenamingId(null);setRenameDraft("")}}>
                    取消
                  </button>
                </form>
              ) : (
                <div className="host-heading-row">
                  <h2 className="truncate" title={active.name}>{active.name}</h2>
                  <button
                    type="button"
                    className="btn sm ghost host-rename-trigger"
                    aria-label={"重命名 "+active.name}
                    title="修改设备显示名称（自动同步至所有关联设备）"
                    onClick={startRename}
                  >
                    <Pencil size={13}/>重命名
                  </button>
                </div>
              )}
              <div className="truncate">{active.os}</div>
            </div>
            <div className="fleet-last" title={active.last?new Date(active.last).toLocaleString():"暂无记录"}>
              <Clock3 size={13}/>
              {active.online ? `最近心跳 · ${relTime(active.last)}` : `${active.name} 离线 · 最后在线 ${active.last ? fmtWallTime(active.last) : "暂无记录"}`}
              {!active.local && active.online && (
                <span className="pill sm muted" style={{ marginLeft: 8 }} title="直接从桌面拖入文件到此卡片即可跨机加密投递至对方 下载/Kivo">
                  <Upload size={11} style={{ marginRight: 3 }} />支持拖入文件投递
                </span>
              )}
            </div>
          </div>
          <div className="fleet-alias">
            <span title="显示名称用于界面展示并跨机同步；语音别名用于语音通话或自然语言调度时的额外口语称呼（如 主力机 / 笔记本）">语音称呼别名</span>
            {active.aliases.length ? active.aliases.map(a=><b key={a}>{a}</b>) : <small className="dim">可直接用「{active.name}」调度，或添加额外口语别名</small>}
            <button className="btn sm ghost" onClick={()=>navigate("/pilot?alias="+encodeURIComponent(active.id))}>
              {active.aliases.length?"管理别名":"添加语音别名"}<ArrowUpRight size={14}/></button>
          </div>
          <div className="host-stats">
            <div>运行会话<strong>{active.online?active.running:"—"}</strong></div>
            <div>可派发 Agent<strong>{active.online?active.agents.filter(g=>g.canDispatch).length:0}</strong></div>
            <button disabled={!active.approvals} onClick={()=>navigate("/approvals?node="+encodeURIComponent(active.id))}>待审批<strong className={active.approvals?"warm":""}>{active.online?active.approvals:"—"}</strong></button>
            <div>待核实<strong className={active.pending.length?"warm":""}>{active.pending.length}</strong></div>
          </div>
          {!active.local && !active.online && !active.revoked && active.peer && (
            <div
              className="peer-offline-assist"
              style={{
                marginTop: 12,
                padding: "11px 14px",
                borderRadius: 10,
                border: "1px solid var(--line-2)",
                background: "var(--bg-1)",
                display: "grid",
                gap: 8,
                fontSize: 12.5,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                <span style={{ color: "var(--text-1)", lineHeight: 1.55 }}>
                  <b>离线网络诊断：</b>
                  {active.peer.offlineHint ||
                    "上次记录地址暂不可达；若对方切换了 Wi-Fi 或刚开启 Tailscale，可一键重连寻址或填入对方当前 IP 免配对直连。"}
                </span>
                <button
                  type="button"
                  className="btn sm"
                  disabled={reconciling || probeBusy}
                  onClick={() => void handleReconcileNow()}
                >
                  <RefreshCw size={13} className={reconciling ? "spin" : undefined} />
                  {reconciling ? "正在寻址…" : "立即重连寻址"}
                </button>
              </div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                <small className="dim" style={{ fontSize: 11.8 }}>
                  上次尝试地址：
                  {active.peer.endpoints.length
                    ? active.peer.endpoints.map((ep) => ep.replace(/^https?:\/\//i, "")).join(" / ")
                    : "暂无记录"}
                </small>
                <form
                  style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleDirectProbe();
                  }}
                >
                  <input
                    className="input"
                    style={{ width: 276, height: 28, fontSize: 12 }}
                    aria-label="对方当前 IP 或地址"
                    placeholder="填入对方 IP 免重配对直连 (如 100.x.y.z)"
                    value={probeIpDraft}
                    onChange={(e) => setProbeIpDraft(e.target.value)}
                  />
                  <button
                    type="submit"
                    className="btn sm primary"
                    disabled={probeBusy || !probeIpDraft.trim()}
                  >
                    {probeBusy ? "握手中…" : "免配对直连"}
                  </button>
                </form>
              </div>
            </div>
          )}
        </article>
        {!!active.pending.length&&<div className="fleet-warnings">{active.pending.map(({h,w})=><button
          key={h.hiveId+"-"+w.workerId} onClick={()=>navigate("/tasks")}>
          <CircleHelp size={16}/><span className="truncate">{agentMeta(w.adapterType).name} · {w.title}</span>
          <b>{w.status==="reconciling"?"核对签收中":"停止待核实"}</b><ChevronRight size={14}/></button>)}</div>}
        <div className="fleet-section"><h3>Agent 实例</h3><span>{active.agents.length}</span>
          <small>{active.revoked?"访问权限已撤销":active.online?(settings.pollSeconds?"额度每 "+settings.pollSeconds+" 秒刷新":"进入页面时刷新"):"离线设备仅保留上次记录"}</small></div>
        <div className="instance-table">
          <div className="instance-grid instance-head"><span>Agent</span><span>状态</span><span>{settings.quotaUsed?"已用 / 余额":"剩余额度"}</span><span>tok/s</span><span>操作</span></div>
          {active.agents.map(g=><Instance key={g.type} g={g} online={active.online} navigate={navigate}/>)}
          {!active.agents.length&&<div className="fleet-no-host">{active.revoked?"设备访问已吊销": "暂无可见的 Agent 实例"}</div>}
        </div>
        <footer className="host-foot">
          <span className="truncate" title={active.id}>设备 ID · {active.id}</span>
          {!active.local&&!isDemo&&link.cloud==="online"&&<>
            <button disabled={busy} onClick={()=>requestAccess(active.revoked?"allow":"revoke")}>
              {active.revoked?<Check/>:<Ban/>}{active.revoked?"恢复关联":"暂停关联"}</button>
            {(!active.online||active.revoked)&&<button disabled={busy} onClick={()=>requestAccess("remove")}><Trash2/>解除关联</button>}
          </>}
        </footer>
      </section>}
    </div>
    {confirmAccess && (
      <Dialog
        title={({allow:"恢复设备关联",revoke:"暂停关联访问",remove:"解除关联并移除"} as const)[confirmAccess.action]}
        onClose={() => setConfirmAccess(null)}
        actions={
          <>
            <button type="button" className="btn ghost" onClick={() => setConfirmAccess(null)}>
              取消
            </button>
            <button
              type="button"
              className={confirmAccess.action === "allow" ? "btn primary" : "btn danger"}
              onClick={() => void executeAccess()}
            >
              {({allow:"确认恢复",revoke:"暂停关联",remove:"解除关联"} as const)[confirmAccess.action]}
            </button>
          </>
        }
      >
        <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.65, color: "var(--text-1)" }}>
          确认对设备 <b>{confirmAccess.name}</b> 执行「
          {({allow:"恢复关联",revoke:"暂停关联访问",remove:"解除关联并移除"} as const)[confirmAccess.action]}」吗？
          {confirmAccess.action === "remove"
            ? "解除后如需重新跨机协同，可在任意一端重新生成 6 位关联码连接。"
            : confirmAccess.action === "revoke"
              ? "暂停期间该设备不会再接收派发或同步指令，随时可一键恢复。"
              : ""}
        </p>
      </Dialog>
    )}
    {confirmDrop && (
      <Dialog
        title="确认投递大文件"
        onClose={() => setConfirmDrop(null)}
        actions={
          <>
            <button type="button" className="btn ghost" onClick={() => setConfirmDrop(null)}>
              取消
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                const c = confirmDrop;
                setConfirmDrop(null);
                showToast(`正在向 ${c.targetName} 投递 ${c.fileName}…`);
                void pushFileToPeer(c.targetId, c.filePath).then((res) =>
                  showToast(res.ok ? `已送达 ${c.targetName} 的 下载/Kivo（SHA-256 已校验）✓` : (res.error || "投递失败")),
                );
              }}
            >
              确认投递 ({(confirmDrop.bytes / (1024 * 1024)).toFixed(1)} MB)
            </button>
          </>
        }
      >
        <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.65, color: "var(--text-1)" }}>
          文件 <b>{confirmDrop.fileName}</b> 大小为 <b>{(confirmDrop.bytes / (1024 * 1024)).toFixed(1)} MB</b>（超过 50 MB 提醒阈值）。确认通过 Kivo 发件箱流式校验投递到{" "}
          <b>{confirmDrop.targetName}</b> 的 <code>Downloads\Kivo</code> 目录吗？
        </p>
      </Dialog>
    )}
    {toast}
  </div>;
}
