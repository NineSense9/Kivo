import {useEffect,useState,useRef} from "react";
import {ArrowDownToLine, FolderOpen, FileText, ShieldCheck, Search, Monitor, ArrowRight, Copy, X, ChevronDown, FileSpreadsheet, FileImage, Archive, File, RotateCw, Check, Pause, Play, Eye} from "lucide-react";
import {desktop} from "../lib/desktop";
import {useKivo} from "../lib/store";
import "../styles/pull.css";

type Root={rootId:string;label:string;canDownload:boolean};
type Item={name:string;relativeDir:string;fileRef:string;bytes:number;modifiedAt:string;sha256?:string};
type SearchPage={items:Item[];searchId:string;nextCursor?:string;expiresAt:number};
type Plan={ttlMs:number;nodeId:string;rootId:string;files:Item[];planId:string;expiresAt:number};
type Job=Plan & {sessionTtlMs?:number;idleTtlMs?:number;transferId:string;requestId:string;state:string;bytesConfirmed:number;bytesTotal:number;code?:string;updatedAt:number};
const active=["transferring","paused","cancelling","verifying"];
const labels:Record<string,string>={paused:"已暂停",cancelling:"正在清理",cancelled:"已取消",transferring:"取回中",verifying:"正在核验",received:"已核验落盘",failed:"取回失败",unverified:"待核实"};
const messages:Record<string,string>={
  OFFLINE:"设备离线或尚未配对，请确认来源设备。",NEED_LINK:"首次使用请从来源电脑复制文件连接密钥。",CHANNEL:"来源目录授权已变更或暂不可用，请先核对来源电脑的「本机授权」。",SESSION_EXPIRED:"续传时间已到，临时文件已清理。请重新核对文件。",BAD_OFFSET:"已写入位置不一致，请重新核对文件。",
  FILE_CHANGED:"文件已更改或移出目录，请重新搜索。",HASH_MISMATCH:"文件校验失败，已拒绝保存。",ROOT_REVOKED:"来源目录授权已撤销，请先核对来源电脑的「本机授权」。",
  BAD_FILTER:"关键词不能包含路径，后缀请用逗号分隔。",LOCAL_ONLY:"请在本机桌面端解锁后使用。",NAME_CONFLICT:"存在同名文件，请分开取回。",
  PLAN_EXPIRED:"计划已过期，请重新核对文件。",SEARCH_EXPIRED:"候选已过期，请重新搜索。",CURSOR_EXPIRED:"候选已过期，请重新搜索。",
  SEARCH_LIMIT:"目录过大，请授权更小的子目录。",BUSY:"请等待当前取回结束。",TOO_LARGE:"单批最多 1 GiB。",NO_REPLY:"设备未响应，请检查连接。",
  INTERRUPTED:"后台已重启，未确认落盘。",RECEIPT_MISSING:"缺少落盘回执，请核对下载目录，勿重复取回。",CLEANUP_FAILED:"清理未完成，请检查下载目录。"
};
function hint(code:string){return messages[code]||"操作未完成，请核对设备、权限和磁盘空间。"}
function size(n:number){return n>=1048576?(n/1048576).toFixed(2)+" MiB":n>=1024?(n/1024).toFixed(1)+" KiB":n+" 字节"}

export function LocalRoots(){
  const [items,set]=useState<{rootId:string;dir:string}[]>([]),[note,tell]=useState("");
  const [busy,lock]=useState(false);
  const [until,setUntil]=useState(0),[time,setTime]=useState(Date.now);
  useEffect(()=>{
    if(!until)return;
    const timer=setInterval(()=>{setTime(Date.now());if(Date.now()>=until)clearInterval(timer)},500);
    return ()=>clearInterval(timer);
  },[until]);
  async function change(action:"add"|"list"|"copy"|"remove",id?:string){
    lock(true);tell("");
    try{
      set(await desktop!.roots!(action,id));
      if(action==="copy"){setTime(Date.now());setUntil(Date.now()+90000);tell("已复制。粘贴到关联设备的「连接目录」即可搜索取回。")}
    }catch{tell("请确认本机已关联设备，并选择未授权的本地普通文件夹。")}
    finally{lock(false)}
  }
  useEffect(()=>{if(desktop?.roots)void change("list")},[]);
  return <section className="pull-pane">
    <h3><FolderOpen size={17}/>本机授权目录</h3>
    <p>在存放文件的电脑上添加文件夹。已关联设备可只读搜索并取回其中的普通文件（落盘至发起取回的电脑）。撤销后，正在进行的读取也会立即停止。</p>
    {!desktop?.roots?<p>请使用 Windows 桌面客户端管理本机目录。</p>:<>
      {items.map(i=><div className="pull-line" key={i.rootId}><span>{i.dir}</span>
        <button className="btn sm" disabled={busy} onClick={()=>void change("remove",i.rootId)}>撤销授权</button></div>)}
      <div className="pull-actions"><button className="btn primary" disabled={busy} onClick={()=>void change("add")}>添加授权目录</button>
        {!!items.length&&<button className="btn" disabled={busy} onClick={()=>void change("copy")}>复制文件连接密钥</button>}</div>
      <small role="status">{note}{until>time?" 剪贴板内容若未改变，将在 "+Math.ceil((until-time)/1000)+" 秒后清除。":until?" 已到清理时间，请勿重复粘贴。":""}</small>
    </>}
  </section>
}

const authError=(code?:string)=>code==="CHANNEL"||code==="ROOT_REVOKED";
function clock(ms:number){
  const secs=Math.ceil(Math.max(0,ms)/1000);
  return String(Math.floor(secs/60)).padStart(2,"0")+":"+String(secs%60).padStart(2,"0");
}
function Kind({name}:{name:string}){
  const ext=name.split(".").pop()?.toLowerCase()||"";
  const [Icon,tone]=/^(csv|xlsx?)$/.test(ext)?[FileSpreadsheet,"data"]:/^(png|jpe?g|webp)$/.test(ext)?[FileImage,"image"]:
    /^(zip|rar|7z)$/.test(ext)?[Archive,"archive"]:/^(docx?|md|txt|pdf|json)$/.test(ext)?[FileText,"doc"]:[File,"other"];
  return <i className="pull-kind" data-tone={tone}><Icon size={17}/></i>;
}
function Proof({f}:{f:Item}){
  const [copied,set]=useState("");
  return <div className="pull-proof">
    <div className="pull-line"><strong>{f.relativeDir==="."?f.name:f.relativeDir+"/"+f.name}</strong><small>{size(f.bytes)}</small></div>
    <div className="pull-line"><small>SHA-256</small><button className="tk-copy" aria-label={"复制摘要 "+f.name} onClick={async()=>{
      try{await navigator.clipboard.writeText(f.sha256!);set("已复制")}catch{set("请手动复制")}
    }}>{copied||<Copy size={13}/>}</button></div>
    <code>{f.sha256}</code>
  </div>;
}
function LocalPreview({job}:{job:Job}){
  const [view,set]=useState<{name:string;text:string}>();
  if(!desktop?.savedFile)return null;
  const items=job.files.filter(f=>f.sha256&&f.bytes>0&&f.bytes<=512*1024&&/\.(txt|md|csv|json)$/i.test(f.name));
  if(!items.length)return null;
  async function preview(f:Item){
    try{
      const data=await desktop!.savedFile!("read",{taskId:job.transferId,name:f.name,bytes:f.bytes,sha256:f.sha256!});
      if(!(data instanceof Uint8Array)||data.length!==f.bytes)throw Error();
      const text=new TextDecoder("utf-8",{fatal:true}).decode(data);
      if(text.includes("\0"))throw Error();
      set({name:f.name,text});
    }catch{set({name:f.name,text:"无法核验本地 UTF-8 文本，请检查文件是否已移动或修改。"})}
  }
  return <div className="pull-local">{items.map(f=><button className="btn sm" key={f.fileRef} onClick={()=>void preview(f)}>
    <Eye size={14}/>预览{job.files.length>1?" "+f.name:""}</button>)}
    {view&&<section className="fc-preview"><header><strong>{view.name}</strong><button className="tk-copy" aria-label="关闭预览" onClick={()=>set(undefined)}><X size={14}/></button></header><pre>{view.text}</pre></section>}
  </div>;
}

export function ExistingFiles(){
  const {nodes,isDemo,settings:{cloudUrl,cloudToken,localUrl}}=useKivo();
  const [draft]=useState(()=>{
    try{
      const v=JSON.parse(sessionStorage.getItem("kivo-pull-draft")||"null");
      return v?.origin===JSON.stringify([isDemo?"demo":"live",cloudUrl,localUrl])?v:null;
    }catch{return null}
  });
  const [node,pick]=useState<string>(draft?.nodeId||""),[roots,setRoots]=useState<Root[]>([]),[root,setRoot]=useState("");
  const [query,edit]=useState<string>(draft?.query||""),[ext,suffix]=useState(""),[key,enter]=useState("");
  const [page,show]=useState<SearchPage>(),[refs,choose]=useState<string[]>([]),[plan,review]=useState<Plan>();
  const [jobs,track]=useState<Job[]>([]),[busy,lock]=useState(false),[note,tell]=useState(""),[link,connect]=useState(false);
  const [clipboardStatus,setClipboardStatus]=useState("");
  const [uncertain,unknown]=useState(false);
  const [auth,setAuth]=useState(false),[now,tick]=useState(Date.now);
  const generation=useRef(0),pending=useRef(false),epoch=useRef(0),seen=useRef(new Set<string>());
  const selected=useRef(node);selected.current=node;
  const previous=useRef<SearchPage[]>([]);
  const retry=useRef<Job|undefined>(undefined);
  const remaining=plan?Math.max(0,plan.expiresAt-now):0;
  useEffect(()=>{if(plan){const id=setInterval(()=>tick(Date.now()),400);return ()=>clearInterval(id)}},[plan]);
  function invalidate(code:string){
    epoch.current++;reset();setRoot("");setRoots([]);connect(false);setAuth(true);enter("");tell(hint(code));
  }
  const allowed=!isDemo&&cloudToken?.trim()&&/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/*$/i.test(cloudUrl);
  const host=(id:string)=>nodes.find(n=>n.nodeId===id)?.displayName||id;
  const source="nodes/"+encodeURIComponent(node)+"/";
  async function api<T>(route:string,data?:object):Promise<T>{
    if(!allowed)throw Error("LOCAL_ONLY");
    const current=epoch.current;
    const r=await fetch(cloudUrl.replace(/\/+$/,"")+"/api/v1/"+route,{method:data?"POST":"GET",signal:AbortSignal.timeout(65000),
      cache:"no-store",redirect:"error",headers:{"Authorization":"Bearer "+cloudToken!.trim(),"Content-Type":"application/json"},
      body:data?JSON.stringify(data):undefined});
    const j=await r.json();if(route!=="transfers"&&current!==epoch.current)throw Error("STALE");if(!r.ok)throw Error(j.code||"LOCAL_ONLY");return j;
  }
  async function run(fn:()=>Promise<void>){
    if(pending.current)return;pending.current=true;lock(true);tell("");
    try{await fn()}catch(e){
      const code=(e as Error).message;
      if(code==="STALE")return;
      if(authError(code)){invalidate(code);return}
      if(code==="NEED_LINK"){reset();setAuth(false);connect(true)}
      if(["SEARCH_EXPIRED","PLAN_EXPIRED","FILE_CHANGED"].includes(code))reset();
      tell(hint(code));
    }finally{pending.current=false;lock(false)}
  }
  function reset(){previous.current=[];show(undefined);review(undefined);choose([]);tell("")}
  async function find(id=root,more=false,text=query,filter=ext){
    resetSelection();
    const next=await api<SearchPage>("file-searches",{nodeId:node,rootId:id,limit:16,query:text,extensions:filter.split(/[，, ]+/).filter(Boolean),cursor:more?page?.nextCursor:undefined});
    if(more&&page)previous.current.push(page);else previous.current=[];
    show(next);choose([]);
    function resetSelection(){review(undefined);if(!more){choose([]);show(undefined)}}
  }
  async function load(secret?:string,job?:Job){
    reset();setRoot("");setRoots([]);
    const r=await api<{roots:Root[]}>(source+(secret?"file-link":"file-roots"),secret?{secret}:undefined);
    enter("");connect(false);setAuth(false);setRoots(r.roots);
    if(secret){
      const removed=await desktop?.consumedKey?.(secret).catch(()=>false);
      setClipboardStatus(removed?"已连接，剪贴板中的本次密钥已清除。":"已连接。如密钥仍在剪贴板中，请及时清除。");
    }
    if(job&&!authError(job.code)){
      if(!r.roots.some(x=>x.rootId===job.rootId)){invalidate("ROOT_REVOKED");return}
      setRoot(job.rootId);
      const text=job.files.length===1?job.files[0].name:"";edit(text);suffix("");
      await find(job.rootId,false,text,"");
      tell("请重新选择并核对文件。旧批次不会重复执行。");
      return;
    }
    if(draft?.project && !job && r.roots.length){setRoot("");tell("请选择项目「"+draft.project+"」对应的授权目录，再搜索文件。");return}
    if(r.roots.length===1){setRoot(r.roots[0].rootId);if(!job&&draft?.query)await find(r.roots[0].rootId)}
    if(!r.roots.length)tell("请先在来源电脑添加授权目录。");
  }
  useEffect(()=>{sessionStorage.removeItem("kivo-pull-draft");reset();setRoot("");setRoots([]);connect(false);enter("");
    epoch.current++;setAuth(false);setClipboardStatus("");
    const job=retry.current;retry.current=undefined;
    if(node)void run(()=>load(undefined,job));
  },[node]);
  function recover(j:Job){
    if(j.nodeId!==node){retry.current=j;pick(j.nodeId)}
    else void run(()=>load(undefined,j));
  }
  async function refresh(){
    const version=++generation.current;
    const r=await api<{items:Job[]}>("transfers");
    if(generation.current===version){
      for(const item of r.items)if(authError(item.code)&&!seen.current.has(item.transferId)){
        seen.current.add(item.transferId);
        if(selected.current===item.nodeId)invalidate(item.code!);
      }
      track(r.items);unknown(false);
    }
  }
  const moving=jobs.some(j=>active.includes(j.state));
  useEffect(()=>{
    if(!allowed)return;
    const sync=()=>void refresh().catch(()=>unknown(true));
    sync();const timer=setInterval(sync,moving?450:4000);
    return ()=>{clearInterval(timer);generation.current++};
  },[moving,allowed,node]);
  async function approve(p:Plan){
    const {approvalId}=await api<{approvalId:string}>("transfer-plans/"+p.planId+"/approve",{confirm:true});
    review(undefined);choose([]);
    try{
      const job=await api<Job>("transfers",{planId:p.planId,approvalId,requestId:crypto.randomUUID()});
      generation.current++;track(old=>[job,...old.filter(x=>x.transferId!==job.transferId)]);
    }catch(e){unknown(true);throw e}
  }
  async function control(j:Job,action:string){
    await api("transfers/"+j.transferId+"/"+action,{requestId:j.requestId,offset:action==="resume"?j.bytesConfirmed:undefined});await refresh();
  }
  if(!allowed)return <p className="tk-note">请在本机桌面客户端解锁后取回文件。来源电脑可在「本机授权」添加目录。</p>;
  return <div className="pull-grid">
    <section className="pull-pane">
      <h3><Search size={16}/>查找已有文件 <small>只读 · 无需 Agent</small></h3>
      <div className="pull-fields"><div className="pull-select">
        <select className="input" disabled={busy} aria-label="来源设备" value={node} onChange={e=>pick(e.target.value)}>
          <option value="">选择来源设备</option>
          {nodes.map(n=><option key={n.nodeId} value={n.nodeId} disabled={!n.online}>{n.displayName}{n.displayName!==n.nodeId?" · "+n.nodeId:""}{!n.online?" · 离线":""}</option>)}
        </select><ChevronDown size={14}/></div>
        <div className="pull-select"><select className="input" aria-label="授权目录" disabled={busy||!roots.length} value={root} onChange={e=>{reset();setRoot(e.target.value)}}>
          <option value="">选择授权目录</option>
          {roots.map(r=><option key={r.rootId} value={r.rootId}>{r.label} · {r.rootId.slice(0,6)}</option>)}
        </select><ChevronDown size={14}/></div>
      </div>
      {auth&&<div className="pull-actions"><button className="btn primary sm" disabled={busy} onClick={()=>void run(()=>load())}><RotateCw size={13}/>重新检查授权</button>
        <button className="btn sm ghost" onClick={()=>connect(!link)}>更新连接密钥</button></div>}
      {link&&<form className="pull-line" onSubmit={e=>{e.preventDefault();void run(()=>load(key.trim()))}}>
        <input type="password" autoComplete="off" className="input" aria-label="文件连接密钥" value={key} onChange={e=>enter(e.target.value)} placeholder="在来源电脑「本机授权」复制密钥"/>
        <button className="btn" disabled={busy||!key.trim()}>连接目录</button></form>}
      <form className="pull-line" onSubmit={e=>{e.preventDefault();void run(()=>find())}}>
        <div className="pull-query"><input className="input" aria-label="文件关键词" placeholder="搜索文件名" disabled={busy} value={query} onChange={e=>{reset();edit(e.target.value)}}/>
        {query&&<button type="button" className="tk-copy" aria-label="清空关键词" disabled={busy} onClick={()=>{reset();edit("")}}><X size={14}/></button>}</div>
        <input className="input pull-ext" aria-label="后缀筛选" disabled={busy} placeholder="pdf, docx" value={ext} onChange={e=>{reset();suffix(e.target.value)}}/>
        <button className="btn" disabled={busy||!root}>搜索</button>
      </form>
      {clipboardStatus&&<small role="status">{clipboardStatus}</small>}
      {note&&<p role="alert" className="pull-warn">{note}</p>}
      {busy&&<p role="status">正在核对来源设备与文件…</p>}
      {!page&&!busy&&<p>在来源电脑的「本机授权」中选择文件夹。只搜索已授权的目录，按最近修改时间排序。</p>}
      {page&&<>
        <div className="pull-line pull-meta"><span>最近修改优先 · 已选 {refs.length} / {page.items.length}</span><div>
          <button disabled={busy||!!plan||!page.items.length} onClick={()=>choose(page.items.map(f=>f.fileRef))}>全选本页</button>
          <button disabled={busy||!!plan||!refs.length} onClick={()=>choose([])}>清空</button></div></div>
        <div className="pull-list">
          {page.items.map(f=><label className="pull-row" key={f.fileRef}>
            <input type="checkbox" checked={refs.includes(f.fileRef)} disabled={busy||!!plan||(!refs.includes(f.fileRef)&&refs.length>=16)}
              onChange={e=>choose(e.target.checked?[...refs,f.fileRef]:refs.filter(x=>x!==f.fileRef))}/>
            <Kind name={f.name}/><span><strong>{f.name}</strong><small>{f.relativeDir==="."?"根目录":f.relativeDir}</small></span>
            <span>{size(f.bytes)}<small>{new Date(f.modifiedAt).toLocaleString("zh-CN",{hour12:false})}</small></span>
          </label>)}
          {!page.items.length&&<p>没有匹配文件。请调整关键词或后缀。</p>}
        </div>
        <div className="pull-actions">
          {!!previous.current.length&&<button className="btn sm" disabled={busy||!!plan} onClick={()=>{show(previous.current.pop());choose([])}}>上一页</button>}
          {page.nextCursor&&<button className="btn sm" disabled={busy||!!plan} onClick={()=>void run(()=>find(root,true))}>下一页</button>}
          <button className="btn primary" disabled={busy||moving||!refs.length||!!plan||uncertain} onClick={()=>void run(async()=>{
            const next=await api<Plan>("transfer-plans",{searchId:page.searchId,fileRefs:refs,channel:"kivo",recipientDeviceId:"desktop"});
            tick(Date.now());review({...next,expiresAt:Date.now()+Math.min(180000,Math.max(0,next.ttlMs||0))})
          })}>核对文件</button>
        </div>
      </>}
    </section>
    <aside>
      {plan&&<section className="pull-pane pull-review" aria-label="取回审批">
        <h3><ShieldCheck size={17}/>取回审批</h3>
        <p>{host(plan.nodeId)}{host(plan.nodeId)!==plan.nodeId?" · "+plan.nodeId:""} / {roots.find(r=>r.rootId===plan.rootId)?.label} <ArrowRight size={12}/> 本机 · 下载 / Kivo</p>
        {plan.files.map(f=><Proof key={f.fileRef} f={f}/>)}
        <div className="pull-timer"><span>确认剩余</span><time>{clock(remaining)}</time></div>
        <p>批准后最多传输 30 分钟。暂停或空闲满 10 分钟后需重新核对。撤销授权将立即阻止读取。</p>
        <div className="pull-actions"><button className="btn sm" disabled={busy} onClick={()=>review(undefined)}>返回选择</button>
          {remaining>0?<button className="btn primary" disabled={busy||moving||uncertain} onClick={()=>void run(()=>approve(plan))}><Check size={15}/>批准并取回</button>:
            <button className="btn primary" disabled={busy} onClick={()=>void run(()=>find())}>重新核对文件</button>}</div>
      </section>}
      <section className="pull-pane">
        <h3><ArrowDownToLine size={17}/>取回记录 <small>最近 50 批</small></h3>
        {uncertain&&<p className="pull-warn">状态待核实，正在重新查询。请勿重复操作。</p>}
        {!jobs.length&&<p><Monitor size={14}/> 核验成功后，文件将按批次直接保存到当前操作电脑的「下载 / Kivo」文件夹。</p>}
        {jobs.map(j=><article key={j.transferId} className="pull-job" data-state={j.state}>
          <div className="pull-line"><strong>{j.files[0].name}{j.files.length>1?" 等 "+j.files.length+" 份":""}</strong>
            <b role="status">{labels[j.state]}</b></div>
          <small>{host(j.nodeId)} · {size(j.bytesConfirmed)} / {size(j.bytesTotal)} · {new Date(j.updatedAt).toLocaleTimeString()}</small>
          {j.state==="paused"&&<div className="pull-timer"><span>续传剩余</span>
            <time>{j.idleTtlMs===undefined?"正在确认":clock(Math.min(j.sessionTtlMs??Infinity,j.idleTtlMs))}</time></div>}
          {active.includes(j.state)&&<progress value={j.bytesConfirmed} max={j.bytesTotal||1}/>}
          {j.code&&j.state!=="cancelled"&&<p className="pull-warn">{hint(j.code)} ({j.code})</p>}
          <div className="pull-actions">
            {j.state==="failed"&&<button className="btn sm" disabled={busy} onClick={()=>recover(j)}><RotateCw size={13}/>{authError(j.code)?"重新检查授权":"重新核对文件"}</button>}
            {j.state==="received"&&desktop?.openSavedFolder&&<button className="btn sm" onClick={()=>void desktop!.openSavedFolder!(j.transferId).then(ok=>{if(!ok)tell("未找到保存目录，请检查下载文件夹。")})}>打开文件夹</button>}
            {["paused","transferring","verifying"].includes(j.state)&&<>
              {j.state!=="verifying"&&<button className="btn sm" disabled={busy} onClick={()=>void run(()=>control(j,j.state==="paused"?"resume":"pause"))}>{j.state==="paused"?<><Play size={13}/>继续</>:<><Pause size={13}/>暂停</>}</button>}
              <button className="btn sm" disabled={busy} onClick={()=>void run(()=>control(j,"cancel"))}>取消并清理</button></>}
          </div>
          {j.state==="received"&&<LocalPreview job={j}/>}
          <details><summary>批次详情</summary><small>{j.transferId}</small>
            {j.files.map(f=><Proof key={f.fileRef} f={f}/>)}
          </details>
        </article>)}
      </section>
    </aside>
  </div>
}
