type Local = {stopped?:number};
type Remote = {perNode?:Record<string,number>;unconfirmed?:string[];ok?:boolean};
type Report = {
  ok:boolean; totalStopped:number; perNode:Record<string,number>; unconfirmed:string[]; message:string;
};
const valid = (x:unknown):x is number => typeof x==="number" && Number.isSafeInteger(x) && x>=0;

export async function stopDesktop(
  localId:string, local?:()=>Promise<Local>, cloud?:()=>Promise<Remote>, expected:string[]=[]
):Promise<Report> {
  const perNode:Record<string,number> = Object.create(null);
  const unknown = new Set(expected);
  const [a,b] = await Promise.allSettled([
    local && Promise.resolve().then(local), cloud && Promise.resolve().then(cloud)
  ]);
  if (local) {
    if (a.status==="fulfilled" && valid(a.value?.stopped)) perNode[localId]=a.value.stopped;
    else unknown.add(localId);
  }
  if (cloud) {
    const result = b.status==="fulfilled" && b.value;
    if (!result || !result.perNode || typeof result.perNode!=="object" || Array.isArray(result.perNode)) unknown.add("控制面");
    else {
      for(const [id,count] of Object.entries(result.perNode)) {
        if(valid(count)) perNode[id]=Math.max(perNode[id]??0,count);
        else unknown.add(id);
      }
      if(Array.isArray(result.unconfirmed)) for(const id of result.unconfirmed) unknown.add(id);
      if(result.ok===false && !result.unconfirmed?.length) unknown.add("控制面");
    }
  }
  for(const id of Object.keys(perNode)) unknown.delete(id);
  if(!Object.keys(perNode).length && !unknown.size) unknown.add("无设备回执");
  const totalStopped=Object.values(perNode).reduce((a,b)=>a+b,0);
  const unconfirmed=[...unknown];
  const message = (totalStopped ? "已停止 "+totalStopped+" 项" : unknown.size ? "尚未确认停止任务" : "已核实无在途桌面任务")+
    (unknown.size ? " · 未确认 "+unconfirmed.join("、")+"，请核对节点" : "");
  return { ok:!unknown.size, totalStopped, perNode, unconfirmed, message };
}
