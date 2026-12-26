import { ExistingFiles, LocalRoots } from "./ExistingFiles";
import { useMemo, useLayoutEffect, useRef, useState } from "react";
import { ArrowUpRight, Download, Eye, FileCheck2, FileText, FolderOpen, ShieldCheck, X } from "lucide-react";
import {desktop} from "../lib/desktop";
import {hashQuery} from "../lib/router";
import { Find, Filter } from "./Desk";
import { agentMeta } from "../lib/agents";
import { presentFile, savedEntry, readingBlocks, transferLimit, bundleName, canPreview, CollectionError, collectionState, downloadDelivery, maxBatch, saveBundle, isCollectedFile } from "../lib/collect";
import { basename, relTime } from "../lib/format";
import { useKivo } from "../lib/store";
import type { TaskRow } from "../lib/taskRows";
import type { Delivery } from "../lib/types";
import "../styles/file-center.css";

function remaining(expires:number, now=Date.now()){
  const seconds=Math.max(0,Math.ceil((expires-now)/1000));
  return Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0");
}

const filters = { all:"全部文件", saved:"已自动保存", ready:"可取回", blocked:"暂不可用", expired:"授权已过期" };
const formatSize = (n?: number) => n == null ? "大小未知" : n < 1024 ? n + " B" :
  n < 1024 * 1024 ? (n / 1024).toFixed(1) + " KiB" : (n / 1048576).toFixed(2) + " MiB";

const fileSize = (n?: number) => n != null && n > transferLimit ? "> 4 MiB" : formatSize(n);

type Operation = "preview" | "save";
type TransferState = {
  pending?: boolean;
  current?: number;
  verified?: number;
  received?: number;
  retry?: Operation;
  message?: string;
  text?: string;
};

function Preview({name,text,close}:{name:string;text:string;close:()=>void}) {
  const [raw,toggle]=useState(false);
  const blocks=useMemo(()=>readingBlocks(name,text),[name,text]);
  const formatted=blocks.some(x=>x.kind!=="text");
  return <section className="fc-preview" aria-label="文件预览">
    <header><span>{formatted && !raw ? "阅读预览" : "纯文本"} · UTF-8</span>
      {formatted && <button className="btn sm ghost" onClick={()=>toggle(!raw)}>{raw?"阅读视图":"查看原文"}</button>}
      <button className="tk-copy" aria-label="关闭预览" onClick={close}><X size={15}/></button>
    </header>
    {raw || !formatted ? <pre>{text}</pre> :
      <div className="fc-reader" tabIndex={0}>{blocks.map((b,i)=>b.kind==="table" ?
        <div className="fc-table" key={i}><table>
          <thead><tr>{b.rows[0].map((cell,j)=><th key={j} scope="col">{cell}</th>)}</tr></thead>
          <tbody>{b.rows.slice(1).map((row,n)=><tr key={n}>{row.map((cell,j)=><td key={j}>{cell}</td>)}</tr>)}</tbody>
        </table></div> : b.kind==="heading" ? <h3 key={i}>{b.text}</h3> : <p key={i}>{b.text}</p>
      )}</div>}
  </section>;
}

function TransferActions({ d, expires }: { d: Delivery; expires: number }) {
  const { settings: {cloudUrl, cloudToken} } = useKivo();
  const [state, set] = useState<TransferState>({});
  const active = useRef<AbortController | null>(null);
  const size = d.execution!.artifact!.bytes!;

  // Never carry a response, save request or preview across a change of controller session.
  useLayoutEffect(() => {
    set({});
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [cloudUrl, cloudToken]);

  async function start(action: Operation) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    set({pending:true});
    try {
      const result = await downloadDelivery(cloudUrl, cloudToken ?? "", d, {
        preview: action === "preview",
        signal: controller.signal,
        progress: received => {
          if (active.current === controller) set({pending:true, received});
        },
      });
      if (active.current === controller) set(result);
    } catch (e) {
      if (active.current === controller) set({
        retry: action,
        message: controller.signal.aborted ? "已取消本次取回" :
          e instanceof CollectionError ? e.message : "取回中断，请检查网络后重试。无需重新派发任务",
      });
    } finally {
      if (active.current === controller) active.current = null;
    }
  }

  return (
    <div className="tk-retrieve">
      {state.pending ? <>
        <div className="tk-progress">
          <progress aria-label="取回进度" value={state.received} max={size}/>
          {state.received === size ? "正在核对 SHA-256" :
            state.received ? formatSize(state.received) + " / " + formatSize(size) : "正在请求文件…"}
        </div>
        <button type="button" className="btn sm" onClick={() => active.current?.abort()}>取消取回</button>
      </> : <>
        <button type="button" className={d.autoSave==="saved"?"btn sm":"btn primary sm"} onClick={() => void start("save")}>
          <Download size={14}/>{d.autoSave==="saved"?(desktop?.savedFile?"重新取回":"另存一份"):"取回文件"}
        </button>
        {canPreview(d) && (
          <button type="button" className="btn sm" onClick={() => void start("preview")}>
            <Eye size={14}/>预览
          </button>
        )}
        {state.retry && <button type="button" className="btn sm" onClick={() => void start(state.retry!)}>重试</button>}
        <div className="fc-deadline" data-urgent={d.autoSave!=="saved" && expires-Date.now()<=300000}>
          <span>{d.collectionUntil?"已重新授权":"授权剩余"} <b>{remaining(expires)}</b></span>
          <span>{new Date(expires).toLocaleTimeString("zh-CN", {hour12:false})} 到期 · 后台重启后需重新授权</span>
          <progress aria-label="剩余取回时间" max={1800000} value={Math.max(0,expires-Date.now())}/>
        </div>
        {state.message && <span className="fc-result" role="status" data-error={!!state.retry}>{state.message}</span>}
        {state.text !== undefined && <Preview name={d.artifact!.output} text={state.text} close={()=>set({})}/>}
      </>}
    </div>
  );
}

function FileAccess({ d }: {d:Delivery}){
  const [busy,setBusy]=useState(false), [error,show]=useState(false);
  const context=useKivo();
  const {reason,expires,status}=collectionState(d,context);
  const online=context.nodes.some(n=>n.nodeId===d.targetNodeId && n.online);
  const eligible=status==="expired" && context.controllerCollect && !context.authLocked &&
    context.pairedDevices.some(p=>p.nodeId===d.targetNodeId && p.status==="allowed") &&
    (d.execution?.artifact?.bytes??Infinity)<=transferLimit;
  async function renew(){
    if(busy)return;
    setBusy(true);show(false);
    try{
      const key=d.renewalId || (await context.deliveryAction(d.taskId,"renew")).approvalId;
      if(!key)throw Error();
      window.location.hash="/approvals?"+new URLSearchParams({node:d.targetNodeId,approval:key,file:d.taskId});
    }catch{show(true)}
    finally{setBusy(false)}
  }
  if (reason) return (
    <div className="tk-retrieve">
      {eligible && d.collectionRenewable && online ?
        <button type="button" className="btn primary sm" disabled={busy} onClick={()=>void renew()}>
          <ShieldCheck size={14}/>{busy?"正在核对原件…":d.renewalId?"查看审批":"重新授权取回"}
        </button> : <button type="button" className="btn sm" disabled><Download size={14}/>取回文件</button>}
      <span>{d.renewalId?"等待批准 · 通过后可取回 30 分钟":reason}</span>
      {eligible && !d.renewalId && <span className="fc-help">{!online?"请等待原设备上线":!d.collectionRenewable?"请确认两端均已升级到 0.5.9":
        "仅取回这份文件，批准后有效 30 分钟。无需重新运行 Agent。"}</span>}
      {(error || d.renewalStatus==="denied") && <span className="fc-result" role="status" data-error="true">
        {error?"申请未成功，请检查原件是否被修改、设备是否在线及回执是否仍在。":"授权未通过，请核对原文件和设备权限。"}</span>}
    </div>
  );

  const paired = context.pairedDevices.find(p => p.nodeId === d.targetNodeId);
  const identity = JSON.stringify([d.taskId, d.requestId, d.targetNodeId, paired?.pairedAt,
    d.artifact, d.execution?.artifact, expires]);
  return <TransferActions key={identity} d={d} expires={expires}/>;
}

function SavedCopy({d,entry}:{d:Delivery;entry:NonNullable<ReturnType<typeof savedEntry>>}) {
  const [state,set]=useState<TransferState>({});
  const [problem,show]=useState("");
  const alive=useRef(true);
  useLayoutEffect(()=>{alive.current=true;return ()=>{alive.current=false}},[]);
  async function useCopy(action:"open"|"folder"|Operation){
    if(state.pending)return;
    set({pending:true});show("");
    try {
      if(action==="folder"){
        if(!await desktop?.openSavedFolder?.(entry.taskId)) throw Error();
      } else {
        const value=await desktop?.savedFile?.(action==="open"?"open":"read",entry);
        if(!alive.current)return;
        if(value instanceof Uint8Array && action!=="open"){
          set(presentFile(d,new Uint8Array(value),action==="preview"));return;
        }
        if(value!==true || action!=="open")throw Error();
      }
      if(alive.current)set({});
    }catch(err){
      if(!alive.current)return;
      set({});show(err instanceof CollectionError ? err.message :
        "无法使用本地副本。请确认文件仍在原位置且未修改，或重新从设备取回。");
    }
  }
  return <section className="fc-local" aria-label="已自动保存的文件">
    <div className="fc-location"><FileCheck2 size={17}/><div><b>已自动保存到本机</b>
      <small title={"下载 / Kivo / "+d.taskId}>下载 / Kivo / {d.taskId}</small></div></div>
    <div className="fc-local-actions">
      <button className="btn primary sm" disabled={state.pending} onClick={()=>void useCopy("open")}><ArrowUpRight size={14}/>打开文件</button>
      <button className="btn sm" disabled={state.pending} onClick={()=>void useCopy("folder")}><FolderOpen size={14}/>打开文件夹</button>
      {canPreview(d) && <button className="btn sm" disabled={state.pending} onClick={()=>void useCopy("preview")}><Eye size={14}/>预览</button>}
      <button className="btn sm" disabled={state.pending} onClick={()=>void useCopy("save")}><Download size={14}/>另存一份</button>
    </div>
    {(state.message || problem) && <div role="status" className="fc-result" data-error={!!problem}>{problem || state.message}</div>}
    {state.text!==undefined && <Preview name={entry.name} text={state.text} close={()=>set({})}/>}
    <details className="fc-remote">
      <summary>从原设备重新取回</summary>
      <FileAccess d={d}/>
    </details>
  </section>;
}

export function FileTransfer({d}:{d:Delivery}){
  const context=useKivo();
  const {controllerCollect,authLocked,settings}=context;
  const entry=savedEntry(d);
  const [missing,show]=useState(false);
  const local=controllerCollect && !authLocked;
  if (entry && local && desktop?.savedFile && desktop.openSavedFolder)
    return <SavedCopy key={JSON.stringify([entry,settings.cloudUrl,settings.cloudToken])} d={d} entry={entry}/>;
  return <>
    {d.autoCollect && <div className="fc-saved" role="status" data-ok={d.autoSave==="saved"}>
      <span>{d.autoSave==="saved"?"已自动保存到本机 · 下载 / Kivo":d.autoSaving?"正在自动取回并核验…":
        d.autoSave==="failed"?"自动保存失败，请手动取回":d.collectionReset||d.collectionUntil?"自动保存中断，请手动取回":"等待自动取回"}</span>
      {entry && local && desktop?.openSavedFolder &&
        <button className="btn sm" onClick={async()=>show(!await desktop?.openSavedFolder?.(d.taskId))}><FolderOpen size={14}/>打开文件夹</button>}
      {entry && (!local || !desktop?.openSavedFolder || missing) && <small>下载 / Kivo / {d.taskId}</small>}
    </div>}
    {!d.autoSaving && <FileAccess key={d.taskId} d={d}/>}
  </>;
}

type Props = {rows: TaskRow[]; openTask: (id: string) => void};
export function FileCenter(props:Props){
  const {settings}=useKivo();
  const [view,show]=useState(hashQuery().has("pull")||location.hash.startsWith("#/files")?1:0);
  return <>
    <div className="tk-filters pull-tabs">
      {["任务交付","取回已有文件","本机授权"].map((s,i)=><button key={s} aria-pressed={view===i} onClick={()=>show(i)}>{s}</button>)}
    </div>
    {view===0?<Delivered {...props}/>:view===1?<ExistingFiles key={settings.cloudUrl+settings.cloudToken}/>:<LocalRoots/>}
  </>;
}
function Delivered({ rows, openTask }: Props) {
  const context = useKivo();
  const [query, search] = useState("");
  const [node, pick] = useState("");
  const [status, filter] = useState("all");
  const [selection, select] = useState<string>();
  const [batch, chooseBatch]=useState<string[]|null>(null);
  const [transfer,setTransfer]=useState<TransferState>({});
  const active=useRef<AbortController|null>(null);
  const {cloudUrl,cloudToken}=context.settings;
  const now = Date.now();
  const files = rows.filter(isCollectedFile).map(row => ({
    row, d:row.delivery, name:basename(row.delivery.artifact!.output),
    device: context.nodes.find(n => n.nodeId === row.nodeId)?.displayName ||
      context.pairedDevices.find(n => n.nodeId === row.nodeId)?.displayName || row.nodeId,
    state:collectionState(row.delivery, context, now),
  }));
  const matched = files.filter(({row,d,device}) => (!node || row.nodeId === node) &&
    [d.artifact?.output, d.artifact?.source, row.path, d.taskId, d.requestId, device, row.nodeId]
      .join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const matches=(key:string,f:typeof files[number])=>key==="all" || (key==="saved" ? f.d.autoSave==="saved" : f.state.status===key);
  const shown = matched.filter(f=>matches(status,f));
  const current = shown.find(f => selection ? f.row.key === selection : f.d.taskId===hashQuery().get("file")) ?? shown[0];
  const d = current?.d;
  const proof = d?.execution?.artifact;
  const ready=shown.filter(f=>f.state.status==="ready" && !f.d.autoSaving);
  const identity=(item:typeof files[number])=>JSON.stringify([item.d.targetNodeId,item.d.taskId,
    item.d.requestId,item.d.artifact,item.d.execution?.artifact,item.state.expires,
    context.pairedDevices.find(p=>p.nodeId===item.d.targetNodeId)?.pairedAt]);
  const selected=ready.filter(f=>batch?.includes(identity(f))).sort((a,b)=>batch!.indexOf(identity(a))-batch!.indexOf(identity(b)));
  const total=selected.reduce((sum,f)=>sum+f.d.execution!.artifact!.bytes!,0);
  const selectedKey=JSON.stringify(selected.map(identity));
  // Never silently substitute a file. Abort on a changed receipt, lost pairing or controller switch.
  useLayoutEffect(()=>{
    chooseBatch(null);setTransfer({});
  },[cloudUrl,cloudToken,context.authLocked,node,status,query]);
  useLayoutEffect(()=>{
    if(batch&&selected.length!==batch.length){
      chooseBatch(selected.map(identity));setTransfer({message:"文件状态已变更，请重新核对选择。",retry:"save"});
    }
    return ()=>{active.current?.abort();active.current=null;};
  },[selectedKey,cloudUrl,cloudToken,context.authLocked,node,status,query]);
  function changeBatch(next:string[]|null){
    if(active.current)return;
    const last = next?.at(-1);
    const focused = last && ready.find(item => identity(item) === last);
    if (focused) select(focused.row.key);
    chooseBatch(next);setTransfer({});
  }
  async function retrieve(){
    if(active.current||!selected.length||batch?.length!==selected.length)return;
    const controller=new AbortController();
    active.current=controller;
    setTransfer({pending:true,received:0,verified:0});
    try{
      await saveBundle(cloudUrl,cloudToken??"",selected.map(f=>f.d),{
        signal:controller.signal,progress:received=>{
          if(active.current===controller)setTransfer(prev=>({...prev,received}));
        },
        onFile:(index,phase)=>{
          if(active.current===controller)setTransfer(prev=>({...prev,current:index,verified:index+Number(phase==="verified")}));
        },
      });
      if(active.current===controller)setTransfer({verified:selected.length,message:selected.length+" 个文件已校验，已发起 ZIP 保存。请在下载记录确认保存位置。"});
    }catch(e){
      if(active.current===controller)setTransfer(prev=>({...prev,pending:false,retry:"save",message:controller.signal.aborted?"已取消，未保存 ZIP":
        e instanceof CollectionError?e.message:"取回中断，未保存 ZIP。请检查连接后重试"}));
    }finally{if(active.current===controller)active.current=null;}
  }
  const reset = () => { search(""); pick(""); filter("all"); select(undefined); };

  if (!files.length) return (
    <div className="tk-blank fc-empty">
      <FolderOpen/>
      <b>还没有可查看的交付文件</b>
      <p>派发任务时，在「交付文件」中勾选「允许取回文件到本机」。通过核验的成果文件会显示在这里，也可在上方「取回已有文件」按授权目录直接跨机拉取。</p>
    </div>
  );
  return (
    <section aria-label="文件中心" className="fc-center">
      <div className="desk-tools tk-tools">
        <Find label="搜索文件名、设备或请求号" value={query} set={v => {search(v); select(undefined);}}/>
        <Filter label="筛选文件设备" value={node} set={v => {pick(v); select(undefined);}}
          all="全部设备" options={Array.from(new Map(files.map(f => [f.row.nodeId, f.device])))}/>
      </div>
      <div className="tk-filters">
        {Object.entries(filters).map(([key,label]) => (
          <button key={key} aria-pressed={status === key} onClick={() => { filter(key); select(undefined); }}>
            {label}<span>{matched.filter(f=>matches(key,f)).length}</span>
          </button>
        ))}
        <div className="spacer"/>
        <button type="button" disabled={transfer.pending||(!batch&&!ready.length)}
          onClick={()=>changeBatch(batch?null:[])}>{batch?"退出多选":"批量取回"}</button>
      </div>
      {batch&&<section className="fc-batch" aria-label="批量取回文件">
        <div>
          <b>已选 {selected.length} / {maxBatch} · {total?formatSize(total):"0 B"}</b>
          <small>{transfer.pending?"正在取回第 "+((transfer.current??0)+1)+" 项 · "+formatSize(transfer.received||0)+" / "+formatSize(total):
            selected.length ? "最早到期还剩 "+remaining(Math.min(...selected.map(f=>f.state.expires)),now)+" · 按勾选顺序打包" : "只打包已授权文件，全部核验后再保存"}</small>
        </div>
        <div className="spacer"/>
        {transfer.pending?<><progress aria-label="批量取回进度" max={total||1} value={transfer.received}/>
          <button className="btn sm" onClick={()=>active.current?.abort()}>取消取回</button></>:<>
          <button className="btn sm" disabled={!ready.length} onClick={()=>changeBatch(selected.length?[]:ready.slice(0,maxBatch).map(identity))}>
            {selected.length?"清空选择":ready.length>maxBatch?"选择前 8 个":"选择全部可取回"}</button>
          <button className="btn primary sm" disabled={!selected.length} onClick={()=>void retrieve()}>
            <Download size={14}/>{transfer.retry?"重试取回":"打包取回"}</button>
        </>}
        {selected.length>0&&<details className="fc-manifest" open={selected.length<=3||!!transfer.retry}>
          <summary>ZIP 文件清单 · 仅此处显示来源目录</summary>
          <ol>{selected.map((item,i)=><li key={item.row.key} data-verified={i<(transfer.verified??0)}>
            <bdi title={bundleName(item.d,i)}>{bundleName(item.d,i)}</bdi>
            <span title={item.row.path}>{item.device} / <bdi>{basename(item.row.path||"")||"默认目录"}</bdi></span>
            <small>{i<(transfer.verified??0)?"已核验":transfer.current===i&&transfer.pending?"取回中":
              transfer.current===i&&transfer.retry?"未完成":formatSize(item.d.execution?.artifact?.bytes)}</small>
          </li>)}</ol>
        </details>}
        {transfer.message&&<span role="status" className="fc-result" data-error={!!transfer.retry}>{transfer.message}</span>}
      </section>}
      {!d ? (
        <div className="tk-blank">
          <b>没有匹配的文件</b>
          <button className="btn sm" onClick={reset}>清空筛选</button>
        </div>
      ) : (
        <div className="tk-split">
          <section className="tk-list fc-list" aria-label="交付文件">
            {shown.map(f => (
              <div key={f.row.key} className="fc-entry">
              {batch&&<label>
                <input type="checkbox" checked={batch.includes(identity(f))}
                  aria-label={"选择 "+f.name+" · "+f.device+" · "+basename(f.row.path||"")}
                  disabled={transfer.pending||f.d.autoSaving||f.state.status!=="ready"||(batch.length>=maxBatch&&!batch.includes(identity(f)))}
                  onChange={e=>changeBatch(e.target.checked?[...batch,identity(f)]:batch.filter(k=>k!==identity(f)))}/>
              </label>}
              <button className="tk-row" aria-pressed={current.row.key === f.row.key}
                onClick={() => select(f.row.key)}>
                {canPreview(f.d) ? <FileText size={22}/> : <FileCheck2 size={22}/>}
                <div>
                  <b title={f.d.artifact?.output}>{f.name}</b>
                  <small title={f.row.path}><bdi>{basename(f.row.path||"")||"默认目录"}</bdi> <span>·</span> {f.device} <span>·</span> {fileSize(f.d.execution?.artifact?.bytes)}</small>
                </div>
                <div>
                  <span className={"tk-status fc-" + (f.d.autoSave==="saved"?"ready":f.state.status)} data-urgent={f.d.autoSave!=="saved" && f.state.status==="ready" && f.state.expires-now<=300000}>
                    <i/>{f.d.renewalId?"待审批":f.d.autoSaving?"取回中":f.d.autoSave==="saved"?"已自动保存":filters[f.state.status]}</span>
                  <small className="fc-time">{f.d.autoSave==="saved"?relTime(f.d.execution?.endedAt,now):f.d.autoSave==="failed"?"自动保存失败":f.state.status==="ready" ? "剩余 "+remaining(f.state.expires,now) : relTime(f.d.execution?.endedAt, now)}</small>
                </div>
              </button>
              </div>
            ))}
          </section>
          <aside key={current.row.key} className="tk-detail fc-detail" aria-label="文件详情">
            <div className="tk-kicker">
              <span className="fc-verified"><ShieldCheck size={15}/>文件已核验</span>
              <button className="btn ghost sm" onClick={() => openTask(d.taskId)}>查看关联任务<ArrowUpRight/></button>
            </div>
            <h2>{current.name}</h2>
            <div className="tk-owner" title={current.row.path}>
              <bdi>{basename(current.row.path||"")||"默认目录"}</bdi> · {current.device} · {agentMeta(current.row.agent).name} · {fileSize(proof?.bytes)}
            </div>
            {!batch?<FileTransfer d={d}/>:current.state.reason&&<p className="fc-help">{current.state.reason}</p>}
            <dl>
              <div className="tk-pair"><dt>输出文件</dt><dd>{d.artifact?.output}</dd></div>
              {d.artifact?.source && <div className="tk-pair"><dt>比对原文</dt><dd>{d.artifact.source}</dd></div>}
              {current.row.path && <div className="tk-pair"><dt>工作目录</dt><dd>{current.row.path}</dd></div>}
              <div className="tk-pair"><dt>完成时间</dt><dd>{new Date(d.execution!.endedAt).toLocaleString("zh-CN")}</dd></div>
              <div className="tk-pair"><dt>请求编号</dt><dd>{d.requestId}</dd></div>
              {proof?.sha256 && <div className="tk-pair"><dt>SHA-256</dt><dd><code>{proof.sha256}</code></dd></div>}
            </dl>
            <p className="fc-help">每次取回均会重新检查授权与文件摘要。仅支持预览 64 KiB 以内的 UTF-8 文本文件（TXT、MD、CSV、JSON）。</p>
          </aside>
        </div>
      )}
    </section>
  );
}
