import { useRef, useState } from "react";
import { Check, FolderSearch, RotateCcw, ShieldAlert, UploadCloud } from "lucide-react";
import { Head } from "../components/Desk";
import { AgentIcon } from "../components/ui";
import { ALL_KNOWN_AGENTS, agentMeta } from "../lib/agents";
import { desktop } from "../lib/desktop";
import type { StudioProps } from "../lib/studio";

type Source = { name:string; description:string; sha256:string; sources:Array<{path:string;source:string;bundleBytes:number}>; conflict:boolean; managedPath?:string };
export function Extensions({ groups }: StudioProps) {
  const [rows,setRows]=useState<Source[]>([]),[catalog,setCatalog]=useState<Source[]>([]),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
  const [selected,setSelected]=useState<Record<string,boolean>>({});
  const [plan,setPlan]=useState<any>(null);
  const [lastBackups,setLastBackups]=useState<string[]>([]);
  const [targets,setTargets]=useState<Record<string,boolean>>({});
  const input=useRef<HTMLInputElement>(null);
  const agents=[...new Set([...groups.map(g=>g.type),...ALL_KNOWN_AGENTS])];
  const [scanJob,setScanJob]=useState("");
  async function scan(custom?:string[]){setBusy(true);setMessage("");try{const started=await desktop?.skills?.("scan",{roots:custom});const job=started?.jobId||"";setScanJob(job);let out:any;while(job){out=await desktop?.skills?.("poll",{jobId:job}).catch((e:any)=>{throw e});if(out?.done)break;await new Promise(r=>setTimeout(r,120));}setRows(Array.isArray(out?.rows)?out.rows:[]);setMessage(`扫描完成 · ${Array.isArray(out?.rows)?out.rows.length:0} 组 Skill`)}catch(e){setMessage(e instanceof Error?e.message:"扫描失败")}finally{setScanJob("");setBusy(false)}}
  async function cancelScan(){if(scanJob){await desktop?.skills?.("cancel",{jobId:scanJob});setMessage("已请求停止扫描");}}
  async function customScan(){const dir=await desktop?.pickDirectory?.();if(dir) await scan([dir])}
  async function load(){try{const out=await desktop?.skills?.("catalog");setCatalog(Array.isArray(out)?out:[])}catch{setCatalog([])}}
  async function adopt(){const pick=rows.filter(x=>selected[x.name+"\0"+x.sha256]);if(!pick.length)return;setBusy(true);try{const out=await desktop?.skills?.("adopt",pick);setCatalog(Array.isArray(out)?out:catalog);setMessage(`已纳管 ${pick.length} 组，原目录未改动`);setSelected({})}catch(e){setMessage(e instanceof Error?e.message:"纳管失败")}finally{setBusy(false)}}
  async function preview(){const skills=catalog.filter(x=>selected[x.name+"\0"+x.sha256]);const chosen=agents.filter(a=>targets[a]);if(!skills.length||!chosen.length){setMessage("先选择已纳管 Skill 和目标 Agent");return}try{const out=await desktop?.skills?.("plan",{skills,targets:chosen.map(agent=>({agent,dir:`${agent} Skills`}))});setPlan(out);setMessage(`${out?.changes?.length??0} 项变更已生成预览，确认后再同步`)}catch(e){setMessage(e instanceof Error?e.message:"无法生成预览")}}
  async function sync(){if(!plan)return;setBusy(true);try{const out=await desktop?.skills?.("sync",{confirmed:true,changes:plan.changes});setLastBackups(out?.backups??[]);setPlan(null);setMessage(`已安全同步 ${out?.changes?.length??0} 项变更，可随时撤销`)}catch(e){setMessage(e instanceof Error?e.message:"同步失败")}finally{setBusy(false)}}
  async function rollback(){if(!lastBackups.length)return;await desktop?.skills?.("rollback",{backups:lastBackups});setLastBackups([]);setMessage("已撤销最近一次矩阵同步")}
  return <div className="page-inner workdesk">
    <Head title="Skill Hub"><button className="btn" onClick={()=>void scan()} disabled={busy}><FolderSearch/>扫描本机 Skills</button>{busy&&<button className="btn ghost" onClick={()=>void cancelScan()}>取消扫描</button>}<button className="btn" onClick={()=>void customScan()} disabled={busy}>扫描自定义目录</button><button className="btn primary" onClick={()=>void adopt()} disabled={busy}><UploadCloud/>纳管选中</button></Head>
    <div className="desk-meta">只读扫描 Agent Skill 目录和自定义文件夹。相同内容按 SHA-256 合并，同名异版明确标红。纳管只复制到 Kivo 独立仓，不修改原目录。</div>
    {message&&<p role="status" className="banner info">{message}</p>}
    <section className="card" style={{padding:18,marginBottom:16}}><div className="card-head"><div className="card-title"><ShieldAlert/>扫描与安全边界</div><span className="card-sub">{busy?"扫描中…":`${rows.length} 组候选 · ${catalog.length} 组已纳管`}</span></div><p className="dim">自动跳过系统目录、node_modules、.git、构建目录和符号链接。扫描可随时取消，内容和路径均在确认前展示。</p></section>
    <div className="desk-pane" style={{padding:0}}><div className="addon-grid" style={{gridTemplateColumns:"minmax(260px,1fr) 110px 180px repeat("+agents.length+",58px)"}}><strong>Skill · 内容摘要</strong><strong>状态</strong><strong>来源</strong>{agents.map(a=><span key={a} title={agentMeta(a).name}><AgentIcon type={a} size={18}/><small>{agentMeta(a).short}</small></span>)}
      {[...rows,...catalog.filter(x=>!rows.some(y=>y.name===x.name&&y.sha256===x.sha256))].map(x=>{const k=x.name+"\0"+x.sha256;return <div style={{display:"contents"}} key={k}><label className="skill-row"><input type="checkbox" checked={!!selected[k]} onChange={e=>setSelected(v=>({...v,[k]:e.target.checked}))}/><span><b>{x.name}</b><small>{x.description||"无描述"}</small><code>{x.sha256.slice(0,12)}…</code></span></label><span className={x.conflict?"pill err":"pill ok"}>{x.conflict?"同名异版":x.sources?.length>1?`相同内容 · ${x.sources.length} 份`:"可纳管"}</span><span className="dim truncate">{x.sources?.[0]?.path||x.managedPath||"Kivo 托管仓"}</span>{agents.map(a=><button key={a} className="addon-check" aria-label={`同步 ${x.name} 到 ${agentMeta(a).name}`} aria-pressed={!!targets[a]} onClick={()=>setTargets(v=>({...v,[a]:!v[a]}))}><i>{targets[a]&&<Check size={13}/>}</i></button>)}</div>})}</div>{!rows.length&&!catalog.length&&<div className="desk-empty"><FolderSearch/><h2>还没有扫描结果</h2><small>点右上角开始扫描，或在源码中选择自定义目录。</small></div>}</div>
    <div className="desk-actions" style={{marginTop:16}}><button className="btn" onClick={()=>void preview()}><RotateCcw/>生成变更预览</button>{plan&&<><span className="pill warn">待确认 {plan.changes?.length??0} 项</span><button className="btn primary" onClick={()=>void sync()}>确认同步</button></>}{lastBackups.length>0&&<button className="btn ghost" onClick={()=>void rollback()}>撤销最近同步</button>}<small>矩阵勾选不会立即写入 Agent 目录。确认预览后才会复制，并在覆盖托管外目录前保留本地快照。</small></div>
    <input ref={input} type="file" hidden />
  </div>
}
