import { zipSync } from "fflate";
import type { Delivery } from "./types";
import type { TaskRow } from "./taskRows";
import type { KivoContextValue } from "./store";

export const transferLimit = 4 * 1024 * 1024;
const windowMs = 30 * 60 * 1000;
type Access = Pick<KivoContextValue, "controllerCollect" | "authLocked" | "nodes" | "pairedDevices">;
type Collection = {
  status: "ready" | "expired" | "blocked";
  reason: string;
  expires: number;
};

function verified(d: Delivery) {
  return d.status === "accepted" && d.artifact?.collect === true &&
    d.execution?.state === "done" && d.execution.artifact?.status === "verified";
}

export function isCollectedFile(t: TaskRow): t is TaskRow & {delivery: Delivery} {
  return t.phase === "verified" && !!t.delivery && verified(t.delivery);
}

function fileIssue(d: Delivery) {
  if(d.collectionReset)return "后台已重启或连接已变更，原授权已失效";
  return proofIssue(d);
}

function proofIssue(d: Delivery) {
  const file = d.execution?.artifact;
  const path = d.artifact?.output;
  if (!verified(d) || !d.taskId || !path || !file?.bytes || !Number.isSafeInteger(file.bytes) ||
      file.bytes < 1 || !file.sha256 || !/^[a-f0-9]{64}$/.test(file.sha256) ||
      !Number.isFinite(Date.parse(d.execution!.endedAt))) return "文件回执不完整";
  if (file.bytes > transferLimit) return "文件超过 4 MiB，请在原设备查看";
  if (path.length > 240 || !/\.(txt|md|csv|json|pdf|png|jpe?g|webp|docx|xlsx|pptx)$/i.test(path) ||
      path.split(/[\\/]/).some(p => !p || p !== p.trim() || /^\./.test(p) || /\.$/.test(p) ||
        /[\x00-\x1f<>:"|?*\u202a-\u202e\u2066-\u2069]/.test(p) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))) return "文件路径或类型不支持取回";
  return "";
}

function expiry(d: Delivery) {
  return d.collectionUntil===undefined ? Date.parse(d.execution?.endedAt ?? "") + windowMs :
    Date.parse(d.collectionUntil) || 0;
}

export function deadlineAlert(d:Delivery,now=Date.now()){
  const until=expiry(d);
  if(d.autoSave!=="saved" && until>now && until-now<=300000 && !fileIssue(d))
    return d.taskId+"@"+until;
}

export function collectionState(d: Delivery, access: Access, now = Date.now()): Collection {
  const expires = expiry(d);
  if(d.collectionReset)return {status:"expired",expires,reason:fileIssue(d)};
  if (now >= expires) return {status:"expired", expires, reason:"取回授权已过期，文件仍在原设备"};
  const issue = fileIssue(d);
  const paired = access.pairedDevices.find(p => p.nodeId === d.targetNodeId);
  const reason = issue || (!access.controllerCollect || access.authLocked ? "请在主控电脑解锁并启用配对保护" :
    paired?.status !== "allowed" ? "设备授权不可用" :
    !access.nodes.some(n => n.nodeId === d.targetNodeId && n.online) ? "等待设备上线" : "");
  return {status: reason ? "blocked" : "ready", expires, reason};
}

export function savedEntry(d: Delivery) {
  if (!d.autoCollect || d.autoSave !== "saved" || proofIssue(d)) return;
  const file = d.execution!.artifact!;
  return { taskId:d.taskId, name:d.artifact!.output.split(/[\\/]/).at(-1)!, bytes:file.bytes!, sha256:file.sha256! };
}

export function canPreview(d: Delivery) {
  return !!d.artifact && /\.(txt|md|csv|json)$/i.test(d.artifact.output) &&
    (d.execution?.artifact?.bytes ?? Infinity) <= 64 * 1024;
}

export class CollectionError extends Error {}

type Options = {
  signal?: AbortSignal;
  preview?: boolean;
  progress?: (received: number) => void;
  onFile?: (index:number,phase:"reading"|"verified")=>void;
};

// Only the task ID goes to the local controller. Never visit an agent-provided URL.
async function readVerified(url: string, token: string, d: Delivery, options: Options) {
  const issue = fileIssue(d);
  if (issue) throw new CollectionError(issue);
  if (!token.trim() || !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/*$/i.test(url))
    throw new CollectionError("请在主控电脑解锁 Kivo 后重试");
  if (options.preview && !canPreview(d)) throw new CollectionError("仅支持预览 64 KiB 以内的 UTF-8 文本");

  const timeout = AbortSignal.timeout(25000);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  const check = () => {
    signal.throwIfAborted();
    if (Date.now() >= expiry(d)) throw new CollectionError("取回授权已过期，文件仍在原设备");
  };
  check();
  const response = await fetch(url.replace(/\/+$/, "") + "/api/deliveries/" + encodeURIComponent(d.taskId) + "/file", {
    method: "POST", headers: {Authorization: "Bearer " + token.trim()}, redirect: "error", cache: "no-store", signal,
  });
  check();
  if (!response.ok) throw new CollectionError(response.status === 403 || response.status === 401 ?
    "请在主控电脑解锁 Kivo 后重试" : "未取回。请检查设备是否在线、文件是否已修改或授权是否已失效");
  const file = d.execution!.artifact!;
  const size = file.bytes!;
  const sizeError = new CollectionError("文件大小与回执不符，已停止取回");
  if (!response.body || Number(response.headers.get("Content-Length")) !== size) {
    await response.body?.cancel();
    throw sizeError;
  }
  const bytes = new Uint8Array(size);
  const reader = response.body.getReader();
  let received = 0;
  try {
    while (true) {
      const {value, done} = await reader.read();
      check();
      if (done) break;
      if (received + value.length > size) throw sizeError;
      bytes.set(value, received);
      received += value.length;
      options.progress?.(received);
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (received !== size) throw sizeError;
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    b => b.toString(16).padStart(2, "0")).join("");
  check();
  if (hash !== file.sha256) throw new CollectionError("文件内容与回执不一致，已停止取回");
  return bytes;
}

function saveBlob(blob:Blob,name:string){
  const a=document.createElement("a"),src=URL.createObjectURL(blob);
  a.href=src;
  a.download=name;
  document.body.appendChild(a);
  try { a.click(); } finally { a.remove(); setTimeout(() => URL.revokeObjectURL(src),60000); }
}

export async function downloadDelivery(url: string, token: string, d: Delivery, options: Options = {}) {
  const bytes=await readVerified(url,token,d,options);
  options.signal?.throwIfAborted();
  return presentFile(d, bytes, options.preview);
}

export function presentFile(d:Delivery, bytes:Uint8Array<ArrayBuffer>, preview = false) {
  if (preview) {
    if (!canPreview(d)) throw new CollectionError("仅支持预览 64 KiB 以内的 UTF-8 文本");
    const invalid = new CollectionError("文件不是有效的 UTF-8 纯文本，无法预览");
    let text: string;
    try { text = new TextDecoder("utf-8", {fatal:true}).decode(bytes); }
    catch { throw invalid; }
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) throw invalid;
    return {text, message:"已核对 SHA-256 · 仅预览"};
  }
  saveBlob(new Blob([bytes],{type:"application/octet-stream"}),d.artifact!.output.split(/[\\/]/).at(-1)!);
  return {message: "文件校验通过，已发起保存。请在下载记录或目标目录确认结果"};
}

export const maxBatch=8;
// Keep ZIP entries flat and independent of workspace names. The local manifest
// uses these exact names so the selection order can be verified before saving.
export function bundleName(d:Delivery,index:number){
  return String(index+1).padStart(2,"0")+"-"+d.artifact!.output.split(/[\\/]/).at(-1)!;
}
export async function collectBundle(url:string,token:string,items:Delivery[],options:Options={}){
  if(!items.length||items.length>maxBatch||new Set(items.map(d=>d.taskId)).size!==items.length)
    throw new CollectionError("请选择 1 至 8 个不同的交付文件");
  const check=()=>{
    options.signal?.throwIfAborted();
    for(const d of items){
      const issue=fileIssue(d);
      if(issue||Date.now()>=expiry(d))throw new CollectionError(issue||"部分文件授权已过期，请重新选择");
    }
  };
  check();
  let completed=0;
  const entries:Record<string,Uint8Array>={};
  for(const [i,d] of items.entries()){
    check();
    const name=bundleName(d,i);
    options.onFile?.(i,"reading");
    try {
      const bytes=await readVerified(url,token,d,{signal:options.signal,progress:n=>options.progress?.(completed+n)});
      entries[name]=bytes;
      completed+=bytes.length;
      options.onFile?.(i,"verified");
    } catch (error) {
      options.signal?.throwIfAborted();
      const reason=error instanceof CollectionError?error.message:"连接中断，请检查设备后重试";
      throw new CollectionError(name+" · "+reason+"。未保存 ZIP");
    }
  }
  check();
  // Store only. No directory paths, manifests or unverified partial downloads.
  return new Blob([zipSync(entries,{level:0}).buffer as ArrayBuffer],{type:"application/zip"});
}
export async function saveBundle(url:string,token:string,items:Delivery[],options:Options){
  const blob=await collectBundle(url,token,items,options);
  options.signal?.throwIfAborted();
  saveBlob(blob,"Kivo-"+new Date().toISOString().slice(0,10)+".zip");
}

type ReadingBlock = {kind:"heading"|"text"; text:string} | {kind:"table"; rows:string[][]};

// Keep previews inert. Unknown syntax and oversized tables fall back to the original text.
function csvTable(text:string):string[][] | undefined {
  const rows:string[][] = [];
  let row:string[] = [], field="", quoted=false, closed=false;
  for(let i=0;i<=text.length;i++){
    const ch=text[i];
    if(quoted) {
      if(ch===undefined)return;
      if(ch!=='"')field+=ch;
      else if(text[i+1]==='"'){field+='"';i++}
      else { quoted=false; closed=true; }
    } else if(ch===',' || ch==='\n' || ch==='\r' || ch===undefined) {
      if(ch===undefined && !field && !row.length && !closed)break;
      row.push(field);
      if(row.length>24)return;
      field=""; closed=false;
      if(ch!==','){
        if(rows.length>=200 || (rows.length && row.length!==rows[0].length))return;
        rows.push(row); row=[];
        if(ch==='\r' && text[i+1]==='\n')i++;
      }
    } else if(closed)return;
    else if(ch==='"' && !field)quoted=true;
    else if(ch==='"')return;
    else field+=ch;
  }
  return rows.length>1 ? rows : undefined;
}

export function readingBlocks(name:string,text:string): ReadingBlock[] {
  const plain:ReadingBlock[]=[{kind:"text",text}];
  if(text.length>65536)return plain;
  if(/\.csv$/i.test(name)){
    const rows=csvTable(text);
    return rows?[{kind:"table",rows}]:plain;
  }
  if(!/\.md$/i.test(name) || /^\s*(?:```|~~~)/m.test(text))return plain;
  const lines=text.split(/\r?\n/);
  const out:ReadingBlock[]=[];
  const cells=(line:string)=>line.trim().slice(1,-1).split("|").map(x=>x.trim());
  const tableRow=(line?:string)=>line && /^\s*\|.*\|\s*$/.test(line) && !line.includes("\\|");
  for(let i=0;i<lines.length;i++){
    if(out.length>=160)return plain;
    const line=lines[i];
    if(!line.trim())continue;
    const heading=/^#{1,6}\s+(.+)$/.exec(line);
    if(heading){out.push({kind:"heading",text:heading[1]});continue}
    if(tableRow(line) && tableRow(lines[i+1])){
      const header=cells(line), divider=cells(lines[i+1]);
      if(header.length<=24 && divider.length===header.length && divider.every(x=>/^:?-{3,}:?$/.test(x))){
        const rows=[header];i++;
        while(tableRow(lines[i+1])){
          const row=cells(lines[++i]);
          if(row.length!==header.length || rows.length>=200)return plain;
          rows.push(row);
        }
        out.push({kind:"table",rows});continue;
      }
    }
    out.push({kind:"text",text:line});
  }
  return out.some(b=>b.kind!=="text")?out:plain;
}
