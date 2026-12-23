import "../styles/pilotPlan.css";
import { pullIntent, windowsAdvice, agentBusy, planTask, draftIssue, type DeliverySuggestion } from "../lib/pilotPlan";
import { fields } from "../lib/intents";
import { Variables, type TextItem } from "../components/Template";
import { useState } from "react";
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
  const { nodes, settings, isDemo, controllerCollect, hives, pairedDevices, localNodeId, link } = useKivo();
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
  const intent=pullIntent(body,nodes);
  const [protect,setProtect]=useState(true);
  const advice=windowsAdvice(node?.osPlatform,agent,dir,proposal?.output||"",body);
  function generate() {
    if(intent){
      sessionStorage.setItem("kivo-pull-draft",JSON.stringify({...intent,origin}));
      navigate("/tasks?view=files&pull=1");
      return;
    }
    setProtect(true);
    const plan = planTask(body, {
      origin, projects: list, nodes, pairedDevices, controllerCollect, hiddenAgents: settings.hiddenAgents,
      localNodeId: isDemo || link.local === "online" ? localNodeId : undefined,
    });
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
    edit(next);
  }
  const active = list.find((p) => p.node === id && p.agent === agent && p.dir === dir);
  const select = (key: string) => {
    if (key === id) return;
    setAdjusted(true);
    setId(key);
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
          <textarea
            aria-label="调度任务"
            className="input"
            placeholder={String.raw`让另一台电脑在 D:\月报 根据 sales.csv 生成 report.md 并取回本机`}
            value={body}
            onChange={(e) => updateBody(e.target.value)}
          />
          <div className="pilot-plan-actions">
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
            <p>只列出候选文件，核对后再授权。不会启动 Agent。</p>
          </div>:<>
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
                {n.displayName}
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
          {proposal && (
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
          {advice && <label className="pull-utf"><span><input type="checkbox" checked={protect} onChange={e=>setProtect(e.target.checked)}/> Windows UTF-8 保护</span>
            <small>{protect?advice:"已关闭，不追加提示"}</small></label>}
          <div className="desk-actions">
            <small>{delivery ? "下一步核对权限和交付要求" : "下一步核对目标和任务内容"}</small>
            <button
              className="btn primary"
              disabled={!valid || !!invalidFile}
              onClick={() => transfer(navigate, "dispatch", { agent, node: id, dir, body, origin, delivery, utf8:protect })}
            >
              核对派发
              <ArrowRight />
            </button>
          </div></>}
        </section>
        <aside>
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
