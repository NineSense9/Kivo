import type { Delivery } from "./types";

// A task ID is the only input to the controller. Never visit an agent-provided URL.
export async function downloadDelivery(url:string,token:string,d:Delivery) {
  const file=d.execution?.artifact;
  const name=d.artifact?.output.split(/[\\/]/).at(-1);
  if (!d.artifact?.collect || !name || !file?.bytes || file.status!=="verified" ||
      file.bytes>4*1024*1024 || !file.sha256 || !/^[^.\x00-\x1f<>:"|?*\u202a-\u202e\u2066-\u2069][^\x00-\x1f<>:"|?*\u202a-\u202e\u2066-\u2069]*\.(txt|md|csv|json|pdf|png|jpe?g|webp|docx|xlsx|pptx)$/i.test(name)) throw Error("文件信息无效");
  const response=await fetch(url.replace(/\/+$/,"")+"/api/deliveries/"+encodeURIComponent(d.taskId)+"/file",{
    method:"POST",headers:{Authorization:"Bearer "+token.trim()},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(25000)
  });
  if (!response.ok) return response.status===403 || response.status===401 ?
    "请在主控电脑解锁 Kivo 后重试" : "未取回。请检查文件是否已修改、设备是否在线或授权是否已失效";
  if (Number(response.headers.get("Content-Length"))!==file.bytes) return "文件大小不符，已取消保存";
  const bytes=await response.arrayBuffer();
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),b=>b.toString(16).padStart(2,"0")).join("");
  if (bytes.byteLength!==file.bytes || hash!==file.sha256) return "文件内容与回执不一致，已取消保存";
  const a=document.createElement("a");
  const src=URL.createObjectURL(new Blob([bytes],{type:"application/octet-stream"}));
  a.href=src;
  a.download=name;
  document.body.appendChild(a);
  try { a.click(); } finally { a.remove(); setTimeout(()=>URL.revokeObjectURL(src),60000); }
  return "文件校验通过，已发起保存";
}
