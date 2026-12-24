import {useRef,useState} from "react";
import {createPortal} from "react-dom";
import {ShieldCheck,ShieldAlert,ChevronDown} from "lucide-react";
import {useKivo} from "../lib/store";
import {useToast} from "./ui";
const state={saved:"已确认",offline:"离线",auth:"未授权",failed:"未确认",demo:"演示"};
const levels={
 strict:["请求批准","所有派发逐项核对。只读状态查询直接返回。"],
 smart:["智能守护","仅放行白名单内可识别的常规任务。越界、删除、外发与高风险命令需审批。"],
 turbo:["完全访问","免逐次确认执行，可能写入或发送数据。保留禁令、审计和文件核验。"]
};
type Mode=keyof typeof levels;
export function PermissionMode({compact=false}:{compact?:boolean}){
 const {policy,controllerPolicy,savePolicy,isDemo,link,settings}=useKivo(), [feedback,toast]=useToast();
 const dialog=useRef<HTMLDialogElement>(null);
 const [risk,warn]=useState(false),[busy,setBusy]=useState(false);
 const mode=policy?.mode, turbo=mode==="turbo"||controllerPolicy?.mode==="turbo";
 const title=policy?.tier==="observer"?"只读观察":mode?levels[mode][0]:"现有策略";
 async function choose(m:Mode){
   if(!policy||busy)return;
   if(m==="turbo"&&!risk){warn(true);return}
   setBusy(true);
   try{
    const res=await savePolicy({...policy,mode:m},risk&&m==="turbo",true);
    const ok=res.local==="saved"&&res.cloud==="saved";
    toast(isDemo?"演示模式未更改权限":ok?"权限已同步":("本机 "+state[res.local]+" · 主控 "+state[res.cloud]+"，请核对两端策略"));
    dialog.current?.close();
   }finally{setBusy(false)}
 }
 return <>{feedback}<button type="button" className={"btn sm no-drag mode-button "+(turbo?"turbo":"")} title={"权限模式 · "+title} aria-label={"权限模式 · "+title}
 onClick={()=>{warn(false);dialog.current?.showModal()}}>{turbo?<ShieldAlert/>:<ShieldCheck/>}{(!compact||turbo)&&(turbo?"完全访问":title)}<ChevronDown/></button>
 {createPortal(<dialog data-surface={settings.surface} ref={dialog} className="guard-dialog" onCancel={()=>warn(false)}>
 <h3>{risk?"确认开启完全访问？":"执行权限"}</h3>
 {risk?<><div className="guard-risk-head"><ShieldAlert size={24}/><div><h3>确认开启完全访问</h3><p>仅在可信环境中使用。开启后会减少逐项审批提示。</p></div></div>
 <div className="guard-risk-grid"><div><span className="guard-risk-icon">▣</span><strong>文件与文件夹</strong><small>可能写入白名单目录</small></div><div><span className="guard-risk-icon">›_</span><strong>终端命令与 Agent 执行</strong><small>保留审计回执与急停</small></div><div><span className="guard-risk-icon">⇄</span><strong>跨设备与外部操作</strong><small>越界与高风险操作仍受保护</small></div></div>
 <p className="guard-footnote">审计回执、文件核验和一键急停始终有效，随时可以切回请求批准。</p>
 <button className="btn turbo" disabled={busy} onClick={()=>choose("turbo")}>我了解风险，确认开启</button></>:
 <>{(Object.keys(levels) as Mode[]).map(m=><button type="button" aria-pressed={m===mode} key={m} className={"guard-choice "+m}
 disabled={busy||!policy||policy.tier==="observer"||(!isDemo&&m==="turbo"&&(link.local!=="online"||link.cloud!=="online"||!settings.cloudToken||!/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/?$/i.test(settings.cloudUrl)))}
 onClick={()=>choose(m)}><strong>{levels[m][0]} {m==="smart"?"· 推荐":m==="turbo"?"· Turbo":""}</strong><small>{levels[m][1]}</small></button>)}
 <p>{policy?.tier==="observer"?"只读观察已锁定，请先核对策略。":"完全访问需在主控本机解锁。仅同步档位，两端保留各自规则。远端节点可独立要求审批，蜂巢和文件授权仍须确认。"}{controllerPolicy&&controllerPolicy.mode!==mode?" 两端模式不同。":""}</p></>}
 <button className="btn ghost" onClick={()=>dialog.current?.close()}>取消</button></dialog>,document.body)}</>
}
