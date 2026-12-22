import { useLayoutEffect, useRef, useState } from "react";
import { ArrowUpRight, Download, Eye, FileCheck2, FileText, FolderOpen, ShieldCheck, X } from "lucide-react";
import { Find, Filter } from "./Desk";
import { agentMeta } from "../lib/agents";
import { transferLimit, bundleName, canPreview, CollectionError, collectionState, downloadDelivery, maxBatch, saveBundle, isCollectedFile } from "../lib/collect";
import { basename, relTime } from "../lib/format";
import { useKivo } from "../lib/store";
import type { TaskRow } from "../lib/taskRows";
import type { Delivery } from "../lib/types";
import "../styles/file-center.css";

const filters = { all:"全部文件", ready:"可取回", blocked:"暂不可用", expired:"已过期" };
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
        <button type="button" className="btn primary sm" onClick={() => void start("save")}>
          <Download size={14}/>取回文件
        </button>
        {canPreview(d) && (
          <button type="button" className="btn sm" onClick={() => void start("preview")}>
            <Eye size={14}/>预览文本
          </button>
        )}
        {state.retry && <button type="button" className="btn sm" onClick={() => void start(state.retry!)}>重试</button>}
        <span className="fc-help">{new Date(expires).toLocaleTimeString("zh-CN", {hour12:false})} 前可取回 · 后台重启后授权失效</span>
        {state.message && <span className="fc-result" role="status" data-error={!!state.retry}>{state.message}</span>}
        {state.text !== undefined && (
          <section className="fc-preview" aria-label="纯文本预览">
            <header>纯文本预览 · UTF-8
              <button type="button" className="tk-copy" aria-label="关闭预览" onClick={() => set({})}><X size={15}/></button>
            </header>
            <pre>{state.text}</pre>
          </section>
        )}
      </>}
    </div>
  );
}

export function FileTransfer({ d }: { d: Delivery }) {
  const context = useKivo();
  const { reason, expires } = collectionState(d, context);
  if (reason) return (
    <div className="tk-retrieve">
      <button type="button" className="btn primary sm" disabled><Download size={14}/>取回文件</button>
      <span>{reason}</span>
    </div>
  );
  const paired = context.pairedDevices.find(p => p.nodeId === d.targetNodeId);
  const identity = JSON.stringify([d.taskId, d.requestId, d.targetNodeId, paired?.pairedAt,
    d.artifact, d.execution?.artifact, expires]);
  return <TransferActions key={identity} d={d} expires={expires}/>;
}

type Props = {rows: TaskRow[]; openTask: (id: string) => void};
export function FileCenter({ rows, openTask }: Props) {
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
  const shown = matched.filter(f => status === "all" || f.state.status === status);
  const current = shown.find(f => f.row.key === selection) ?? shown[0];
  const d = current?.d;
  const proof = d?.execution?.artifact;
  const ready=shown.filter(f=>f.state.status==="ready");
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
      <p>新建任务时，在「交付文件」中勾选「允许主控取回文件」。通过核验的文件会显示在这里。</p>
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
            {label}<span>{key === "all" ? matched.length : matched.filter(f => f.state.status === key).length}</span>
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
            "只打包已授权文件，全部核验后再保存"}</small>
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
                  disabled={transfer.pending||f.state.status!=="ready"||(batch.length>=maxBatch&&!batch.includes(identity(f)))}
                  onChange={e=>changeBatch(e.target.checked?[...batch,identity(f)]:batch.filter(k=>k!==identity(f)))}/>
              </label>}
              <button className="tk-row" aria-pressed={current.row.key === f.row.key}
                onClick={() => select(f.row.key)}>
                {canPreview(f.d) ? <FileText size={22}/> : <FileCheck2 size={22}/>}
                <div>
                  <b title={f.d.artifact?.output}>{f.name}</b>
                  <small title={f.row.path}>{f.device} <span>·</span> <bdi>{basename(f.row.path||"")||"默认目录"}</bdi> <span>·</span> {fileSize(f.d.execution?.artifact?.bytes)}</small>
                </div>
                <div>
                  <span className={"tk-status fc-" + f.state.status}><i/>{filters[f.state.status]}</span>
                  <small>{relTime(f.d.execution?.endedAt, now)}</small>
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
            <div className="tk-owner" title={proof?.bytes ? proof.bytes.toLocaleString()+" 字节" : undefined}>{current.device} · {agentMeta(current.row.agent).name} · {fileSize(proof?.bytes)}</div>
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
