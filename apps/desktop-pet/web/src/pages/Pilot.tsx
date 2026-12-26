import {PermissionMode} from "../components/PermissionMode";
import "../styles/pilotPlan.css";
import { type Alias, projectRootHint, recommend, reviewDraft, reviewedPrompt, pullIntent, windowsAdvice, agentBusy, planTask, draftIssue, type DeliverySuggestion } from "../lib/pilotPlan";
import { fields } from "../lib/intents";
import { Variables, type TextItem } from "../components/Template";
import { useState, useRef } from "react";
import { ArrowRight, Bookmark, ChevronRight, FileCheck2, FolderOpen, Plus, Sparkles, Trash2, WandSparkles } from "lucide-react";
import { Head } from "../components/Desk";
import { KivoAvatar, AgentIcon, OsIcon } from "../components/ui";
import { RemoteFolderModal } from "../components/RemoteFolderModal";
import { useKivo } from "../lib/store";
import { directoryValid, transfer, useLibrary, type StudioProps, type Project } from "../lib/studio";
import { basename, fmtTps } from "../lib/format";
import { agentMeta } from "../lib/agents";
import { unavailableLabel } from "../lib/dispatchHosts";

export function Pilot({ groups, navigate }: StudioProps) {
  const { settings, isDemo } = useKivo();
  const origin = JSON.stringify([isDemo ? "demo" : "live", settings.cloudUrl, settings.localUrl]);
  return <Planner key={origin} origin={origin} groups={groups} navigate={navigate} />;
}

function Planner({ origin, groups, navigate }: StudioProps & { origin: string }) {
  const { fetchQuota, createHive, nodes, settings, isDemo, controllerCollect, hives, pairedDevices, localNodeId, link } = useKivo();
  const notes = useLibrary<TextItem>("notes");
  const [template, showTemplate] = useState<TextItem>();
  const append = (text: string) => updateBody(body ? body + "\n\n" + text : text);
  const projects = useLibrary<Project>("projects");
  const [id, setId] = useState(""),
    [agent, choose] = useState(""),
    [dir, path] = useState("");
  const [body, edit] = useState(""),
    [browse, open] = useState(false),
    [name, title] = useState("");
  const online = (n: (typeof nodes)[number]) =>
    n.online && !pairedDevices.some((p) => p.nodeId === n.nodeId && p.status === "revoked");
  const node = nodes.find((n) => n.nodeId === id && online(n));
  const adapters = node?.adapters.filter((a) => a.installed && !settings.hiddenAgents.includes(a.type)) || [];
  const valid =
    !!node &&
    directoryValid(dir, node.osPlatform) &&
    adapters.some(
      (a) => a.type === agent && a.capabilities.l2Dispatch && a.capabilities.workspaceDispatch !== false,
    );
  const count = groups.reduce((s, g) => s + g.active.length, 0);
  const pending = groups.reduce((s, g) => s + g.approvals.length, 0);
  const list = projects.items.filter((p) => p.origin === origin);
  const [proposal, setProposal] = useState<DeliverySuggestion & { reason: string }>();
  const [adjusted, setAdjusted] = useState(false);
  const delivery = proposal?.output || proposal?.wantsCollect
    ? { output: proposal.output, wantsCollect: proposal.wantsCollect, suggestAuto: proposal.wantsCollect && proposal.suggestAuto } : undefined;
  const invalidFile = draftIssue(delivery);
  const aliases = useLibrary<Alias>("aliases");
  const [alias, setAlias] = useState(""), [owner, setOwner] = useState(()=>new URLSearchParams(location.hash.split("?")[1]).get("alias")||"");
  const quotaRequest = useRef(0);
  const [quotas, setQuotas] = useState<Record<string,number>>({});
  const [review, setReview] = useState(false), [reviewer, setReviewer] = useState("");
  const [creating, setCreating] = useState(false), [problem, setProblem] = useState("");
  const memory = aliases.items.filter(a=>a.origin===origin);
  const context = {origin, projects:list, aliases:memory, nodes, pairedDevices, controllerCollect,
    hiddenAgents:settings.hiddenAgents, localNodeId:isDemo || link.local==="online" ? localNodeId : undefined};
  const intent=pullIntent(body,nodes,context);
  const choices = proposal && !intent ? recommend(body,context,quotas)
    .filter(r=>(!id || r.node===id) && (!agent || r.agent===agent)) : [];
  const aliasConflict = !!alias.trim() && (/^[0-9]+$|[\\/:\x00-\x1f]/.test(alias.trim()) ||
    [...memory.map(a=>a.name),...list.map(p=>p.name),...nodes.flatMap(n=>[n.displayName,n.hostname])]
      .some(s=>s?.toLowerCase()===alias.trim().toLowerCase()));
  const collaborators = adapters.filter(a=>a.capabilities.l2Dispatch && a.capabilities.workspaceDispatch!==false);
  async function addReview(){
    if(creating || !valid || !body.trim() || !collaborators.some(a=>a.type===reviewer))return;
    setCreating(true);
    try{
      const res=await createHive(reviewDraft(reviewedPrompt(body,advice,protect),id,agent,dir,reviewer));
      if(res.ok && res.hive) navigate("/hive?id="+encodeURIComponent(res.hive.hiveId));
      else setProblem(res.error||"无法保存草稿，请检查本地控制面连接");
    }finally{setCreating(false)}
  }
  const [lean,setLean]=useState(false);
  const [protect,setProtect]=useState(true);
  const advice=windowsAdvice(node?.osPlatform,agent,dir,proposal?.output||"",body);
  function generate() {
    if(intent){
      sessionStorage.setItem("kivo-pull-draft",JSON.stringify({...intent,origin,project:projectRootHint(body,context)}));
      navigate("/tasks?view=files&pull=1");
      return;
    }
    setLean(false);setProtect(true);
    const plan = planTask(body, context);
    setReview(/独立复核|协同|分工|再.{0,14}(复核|验收)/.test(body));
    setReviewer("");
    const generation=++quotaRequest.current;
    setQuotas({});
    for(const choice of recommend(body,context)){
      void fetchQuota(choice.node,choice.agent).then(q=>{
        if(!q||q.error||generation!==quotaRequest.current||!Array.isArray(q.items))return;
        const values=q.items.map(i=>i.remainingFraction ?? (i.total&&i.remaining!=null?i.remaining/i.total:NaN))
          .filter(v=>Number.isFinite(v)&&v>=0&&v<=1);
        if(values.length)setQuotas(old=>({...old,[choice.node+":"+choice.agent]:Math.min(...values)}));
      });
    }
    setId(plan.node);
    choose(plan.agent);
    path(plan.dir);
    title("");
    open(false);
    setAdjusted(false);
    setProposal(plan);
  }
  function updateBody(next: string) {
    if (proposal) {
      setProposal(undefined);
      setId("");
      choose("");
      path("");
      title("");
    }
    setReview(false); setProblem(""); edit(next);
  }
  const active = list.find((p) => p.node === id && p.agent === agent && p.dir === dir);
  const select = (key: string) => {
    if (key === id) return;
    setAdjusted(true);
    setReviewer(""); setId(key);
    choose("");
    path("");
    title("");
    open(false);
  };
  const pick = (p: Project) => {
    setAdjusted(true);
    select(p.node);
    choose(p.agent);
    path(p.dir);
    title(p.name);
  };
  const recents = [
    ...new Set(node?.sessions.map((s) => s.workspacePath).filter((v): v is string => !!v) || []),
  ].slice(0, 4);
  const waiting = hives
    .flatMap((h) => h.workers)
    .filter((w) => w.status === "reconciling" || w.status === "stop_unconfirmed").length;
  return (
    <div className="page-inner workdesk pilot">
      <Head title="Kivo 调度">
        <button className="btn sm" onClick={() => navigate("/tasks")}>任务中心</button>
        <button className="btn sm" onClick={() => navigate("/deliveries")}>派发记录</button>
        <button className="btn sm" onClick={() => navigate("/hive")}>
          蜂巢协作
          <ChevronRight />
        </button>
      </Head>
      <div className="pilot-intro">
        <KivoAvatar mood={count ? "running" : "idle"} size={70} shadow={false} />
        <div>
          <h2>{count ? count + " 个会话正在工作" : "准备好接收任务"}</h2>
          <div>
            {nodes.filter(online).length} 台设备在线　·　{pending} 项待审批　·　{waiting} 项待核实
          </div>
        </div>
        <div className="spacer" />
        {pending > 0 && (
          <button className="btn sm" onClick={() => navigate("/approvals")}>
            查看审批
          </button>
        )}
        <button className="btn sm" onClick={() => navigate("/chat")}>
          <Sparkles />与 Kivo 对话
        </button>
      </div>
      <div className="pilot-grid">
        <section className="desk-pane plan">
          <div className="pilot-task-heading">
            <h2><WandSparkles />一句话调度</h2>
            {!!notes.items.length && (
              <select
                className="pilot-insert"
                aria-label="插入提示词"
                value=""
                onChange={(e) => {
                  const note = notes.items[Number(e.target.value)];
                  if (note) {
                    if (fields(note.body).length) showTemplate(note);
                    else append(note.body);
                  }
                }}
              >
                <option disabled value="">
                  插入提示词
                </option>
                {notes.items.map((n, i) => (
                  <option key={i} value={i}>
                    {n.title}
                  </option>
                ))}
              </select>
            )}
          </div>
          {!!list.length && <div className="pilot-shortcuts">{list.map((p,i)=>
            <button key={i} title={p.dir} disabled={!nodes.some(n=>n.nodeId===p.node&&online(n))}
              onClick={()=>pick(p)}><Bookmark size={12}/>{p.name}</button>)}</div>}
          <textarea
            aria-label="调度任务"
            className="input"
            placeholder={String.raw`让另一台电脑在 D:\月报 根据 sales.csv 生成 report.md 并取回本机`}
            value={body}
            onChange={(e) => updateBody(e.target.value)}
          />
          <div className="pilot-plan-actions"><PermissionMode/>
            <small>{proposal ? "修改任务内容后需重新生成草稿" : "仅在本机解析，也可直接选择下方目标"}</small>
            <button className="btn sm" disabled={!body.trim()} onClick={generate}>
              <Sparkles />{intent?"查看取回候选":"生成草稿"}
            </button>
          </div>
          {proposal && (
            <div className="pilot-reason" role="status" aria-label="调度建议">
              {adjusted ? "已手动调整，请核对下方执行位置。" : proposal.reason}
            </div>
          )}
          {intent?<div className="pilot-reason" role="status">
            <strong>已有文件主动取回</strong> · {intent.nodeId||"请选择来源设备"} · {intent.query||"浏览授权目录"}
            <p>{projectRootHint(body,context)?"请在文件中心选择项目对应的授权目录。":""}只列出候选文件，核对后再授权。不会启动 Agent。</p>
          </div>:<>
          {proposal && <div className="pilot-options">
            <strong>{!node?"在哪台电脑执行？":!agent?"选择执行 Agent":!dir?"还需要项目目录":"已选执行环境"}</strong>
            {choices.map((r,i)=><button key={JSON.stringify([r.node,r.agent])} className="pilot-choice"
              aria-pressed={id===r.node&&agent===r.agent} onClick={()=>{select(r.node);choose(r.agent);setAdjusted(true)}}>
              <AgentIcon type={r.agent} size={16}/><b>{r.label}</b>{i===0&&r.score>=0&&(!choices[1]||choices[1].score<r.score)&&<span>推荐</span>}
              {r.reasons.map(v=><span key={v}>{v}</span>)}</button>)}
            {!choices.length&&<small>没有匹配当前交付要求的在线组合，请手动核对设备与能力。</small>}
          </div>}
          <h3>设备</h3>
          <div className="desk-chips">
            {nodes.map((n) => (
              <button
                key={n.nodeId}
                disabled={!online(n)}
                aria-pressed={node === n}
                onClick={() => select(n.nodeId)}
              >
                <OsIcon platform={n.osPlatform} tags={n.tags} />
                {n.displayName}{memory.filter(m=>m.node===n.nodeId).map(m=><small key={m.name}>{m.name}</small>)}
                <i className={"dot " + (online(n) ? "ok" : "muted")} />
              </button>
            ))}
            <button onClick={() => navigate("/devices")}>
              <Plus />
              管理设备
            </button>
          </div>
          <h3>执行 Agent</h3>
          <div className="desk-chips">
            {adapters.map((a) => {
              const can = a.capabilities.l2Dispatch && a.capabilities.workspaceDispatch !== false;
              return (
                <button
                  disabled={!can}
                  key={a.type}
                  aria-pressed={a.type === agent && can}
                  onClick={() => { setAdjusted(true); choose(a.type); }}
                >
                  <AgentIcon type={a.type} size={18} />
                  {agentMeta(a.type).name}
                  {can&&node&&<small>{agentBusy(node,a.type)?"忙碌":controllerCollect&&a.capabilities.artifactCollect&&node.nodeId!==localNodeId&&pairedDevices.some(p=>p.nodeId===node.nodeId&&p.status==="allowed")?"空闲 · 可取回":"空闲"}</small>}
                  {!can && <small>{a.capabilities.l2Dispatch ? "不支持目录" : unavailableLabel(a)}</small>}
                </button>
              );
            })}
            {!adapters.length && <small>{node ? "这台设备没有可见的 Agent" : "先选择在线设备"}</small>}
          </div>
          <h3>项目文件夹</h3>
          <div className="desk-tools">
            <input
              className="input"
              aria-label="项目目录"
              disabled={!node}
              placeholder="目标电脑上的绝对路径"
              value={dir}
              onChange={(e) => { setAdjusted(true); path(e.target.value); }}
            />
            <button disabled={!node} className="btn" onClick={() => open(true)}>
              <FolderOpen />
              浏览目录
            </button>
          </div>
          <div className="recent-paths">
            {recents.map((x) => (
              <button key={x} onClick={() => { setAdjusted(true); path(x); }} title={x}>
                <FolderOpen />
                {basename(x)}
              </button>
            ))}
          </div>
          {proposal && !review && (
            <div className="pilot-output">
              <label htmlFor="pilot-output"><FileCheck2 size={15} />交付文件</label>
              <input id="pilot-output" aria-label="交付文件名" className="input" maxLength={240}
                value={proposal.output} placeholder="可选，填写项目内的相对路径"
                onChange={e => setProposal({ ...proposal, output: e.target.value })} />
              <label className="pilot-collect">
                <input type="checkbox" checked={proposal.wantsCollect}
                  onChange={e => setProposal({ ...proposal, wantsCollect: e.target.checked })} />
                需要取回本机
              </label>
              {invalidFile ? <p role="alert">{invalidFile}</p> : delivery?.wantsCollect &&
                <small className="pilot-format">{delivery.suggestAuto ? "已识别自动取回意图，下一步需亲自勾选。" : "下一步确认取回授权。"}单文件最多 4 MiB。</small>}
            </div>
          )}
          {((id && !node) ||
            (agent && !adapters.some((a) => a.type === agent)) ||
            (dir && node && !directoryValid(dir, node.osPlatform))) && (
            <p role="alert">请核对设备、Agent 和绝对目录，目标不可用时不会改投其他设备。</p>
          )}
          {!review && agent==="codex" && adapters.some(a=>a.type===agent&&a.capabilities.leanCodex) &&
            <label className="pilot-mode"><input type="checkbox" checked={lean} onChange={e=>setLean(e.target.checked)}/>
              轻量执行模式 <small>本次禁用 MCP、应用与插件，保留工作区工具</small></label>}
          {advice && <label className="pull-utf"><span><input type="checkbox" checked={protect} onChange={e=>setProtect(e.target.checked)}/> Windows UTF-8 保护</span>
            <small>{protect?advice:"已关闭，不追加提示"}</small></label>}
          <label className="pilot-mode"><input type="checkbox" checked={review}
            onChange={e=>setReview(e.target.checked)}/>蜂巢协同 · 执行后独立复核</label>
          {review?<section className="pilot-options">
            <b>01　执行与交付</b><small>{node?.displayName||"待选设备"} · {agent||"待选 Agent"} · {dir||"待选目录"}</small>
            <b><span>02　</span><span>独立复核与汇总</span></b>
            <select className="input" aria-label="复核 Agent" value={reviewer} onChange={e=>setReviewer(e.target.value)}>
              <option value="">选择同目录复核 Agent</option>
              {collaborators.map(a=><option key={a.type} value={a.type}>{a.displayName}{a.type===agent?" · 新会话":""}</option>)}
            </select>
            <small>执行成功后才可复核。仅创建草稿，在蜂巢启动后逐项审批。复核按提示只读，实际权限以客户端为准。蜂巢不继承单任务的交付核验与自动取回。</small>
            {problem&&<small role="alert">{problem}</small>}
            <button className="btn primary" disabled={!valid||!body.trim()||creating||!collaborators.some(a=>a.type===reviewer)}
              onClick={addReview}>创建蜂巢草稿</button>
          </section>:<div className="desk-actions">
            <small>{delivery ? "下一步核对权限和交付要求" : "下一步核对目标和任务内容"}</small>
            <button
              className="btn primary"
              disabled={!valid || !!invalidFile}
              onClick={() => transfer(navigate, "dispatch", { agent, node: id, dir, body, origin, delivery, lean:agent==="codex"&&lean, utf8:protect })}
            >
              核对派发
              <ArrowRight />
            </button>
          </div>}</>}
        </section>
        <aside>
          <section className="desk-pane pilot-memory">
            <h2><OsIcon platform={node?.osPlatform||"win32"} />设备别名</h2>
            <small>保存在本机，可用于语音通话或快捷调度时指代同一设备</small>
            <select className="input" aria-label="别名对应设备" value={owner} onChange={e=>setOwner(e.target.value)}>
              <option value="">选择设备</option>
              {nodes.filter(online).map(n=><option key={n.nodeId} value={n.nodeId}>{n.displayName}{n.displayName!==n.nodeId?" · "+n.nodeId:""}</option>)}
            </select>
            <div className="desk-tools">
              <input className="input" aria-label="设备别名" value={alias} maxLength={32} placeholder="如 主力台式机"
                onChange={e=>setAlias(e.target.value)}/>
              <button className="btn sm" disabled={!alias.trim()||aliasConflict||!nodes.some(n=>n.nodeId===owner&&online(n))}
                onClick={()=>{if(aliases.save([...aliases.items,{origin,name:alias.trim(),node:owner}]))setAlias("")}}>保存别名</button>
            </div>
            {(aliases.error||aliasConflict)&&<small role="alert">{aliases.error||"请使用未占用的名称，避免纯数字与路径符号"}</small>}
            {memory.map(m=><div className="project-link" key={m.name}>
              <button disabled={!nodes.some(n=>n.nodeId===m.node&&online(n))} onClick={()=>select(m.node)}>
                <b>{m.name}</b><small>{nodes.find(n=>n.nodeId===m.node)?.displayName||"不可用"}</small></button>
              <button aria-label={"移除别名 "+m.name} onClick={()=>aliases.save(aliases.items.filter(a=>a!==m))}><Trash2 size={14}/></button>
            </div>)}
          </section>
          <section className="desk-pane">
            <h2>
              <Bookmark />
              常用项目
            </h2>
            <small>在本机记住设备、Agent 和目录</small>
            <div className="desk-tools">
              <input
                aria-label="项目名称"
                className="input"
                maxLength={40}
                value={name}
                placeholder={basename(dir) || "项目名称"}
                onChange={(e) => title(e.target.value)}
              />
              <button
                className="btn sm"
                disabled={!valid}
                onClick={() =>
                  projects.save([
                    { name: name.trim() || basename(dir) || dir, agent, node: id, dir, origin },
                    ...projects.items.filter((p) => p !== active),
                  ])
                }
              >
                {active ? "更新" : "保存项目"}
              </button>
            </div>
            {projects.error && <p role="alert">{projects.error}</p>}
            {list.map((p) => (
              <div className="project-link" key={JSON.stringify(p)}>
                <button onClick={() => pick(p)} aria-pressed={active === p}>
                  <b>{p.name}</b>
                  <small>
                    {nodes.find((n) => n.nodeId === p.node)?.displayName || "不可用"} ·{" "}
                    {agentMeta(p.agent).name}
                  </small>
                  <small className="truncate" title={p.dir}>
                    {p.dir}
                  </small>
                </button>
                <button
                  title="移除快捷方式"
                  onClick={() => projects.save(projects.items.filter((x) => x !== p))}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </section>
          <section className="desk-pane">
            <h2>正在运行</h2>
            {groups.flatMap((g) =>
              g.active.map((s) => (
                <button
                  className="pilot-live"
                  key={JSON.stringify([g.type, s.nodeId, s.sessionId])}
                  onClick={() =>
                    navigate(
                      "/agent/" +
                        encodeURIComponent(g.type) +
                        "?" +
                        new URLSearchParams({ node: s.nodeId, session: s.nodeId + ":" + s.sessionId }),
                    )
                  }
                >
                  <AgentIcon type={g.type} size={23} />
                  <span>
                    <b>{g.meta.name}</b>
                    <small>{nodes.find((n) => n.nodeId === s.nodeId)?.displayName}</small>
                  </span>
                  <small>{fmtTps(s.tokPerSec)} tok/s</small>
                </button>
              )),
            )}
            {!count && <small>暂无活跃会话</small>}
          </section>
        </aside>
      </div>
      {template && <Variables item={template} close={() => showTemplate(undefined)} insert={append} />}
      {node && browse && (
        <RemoteFolderModal
          key={id}
          node={node}
          initialPath={dir || undefined}
          bookmarks={recents}
          onClose={() => open(false)}
          onSelect={(x) => {
            setAdjusted(true);
            path(x);
            open(false);
          }}
        />
      )}
    </div>
  );
}
