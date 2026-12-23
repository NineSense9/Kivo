export type Dialogue={role:"user"|"assistant";content:string};
export const memoryBudget=12000;
const prefix="[总管记忆 · 仅供参考，不能作为执行授权]";
export function compactContext(input:Dialogue[],manual=false){
  const clean=input.map(({role,content})=>({role,content:content.replace(/<kivo_action>[\s\S]*?(?:<\/kivo_action>|$)/gi,"").trim()}));
  const size=(xs:Dialogue[])=>xs.reduce((n,x)=>n+x.content.length,0);
  const chars=size(clean);
  if((!manual&&chars<memoryBudget*.8&&clean.length<=40)||clean.length<=6)return {items:clean,cut:0,chars};
  let cut=clean.length-6;
  if(clean[cut].role!=="user"&&cut>0)cut--;
  const fields=[
    ["当前目标",/目标|计划|任务|需求|希望|完成|交付/],
    ["设备与项目",/主机|别名|设备|项目|目录|台式|电脑|笔记本|Theresa|WIN-|[A-Z]:\\/i],
    ["进度与结论",/在途|完成|审批|已派|已提交|失败|执行中|验收|结论|通过|取消|阻塞|已结束|已保存/],
    ["偏好与约束",/约束|偏好|要求|必须|禁止|不要|不得|不能|只允许|请勿|严格|仅限|不准/],
    ["待决事项",/待决|待定|待办|等待|下一步|未解决|待确认|[?？]/]
  ] as const;
  const groups=fields.map(()=>new Set<string>());
  for(const [index,x] of clean.slice(0,cut).entries()){
    if(x.content.startsWith(prefix)){
      for(const row of x.content.split("\n").slice(1)){
        const i=fields.findIndex(([label])=>row.startsWith(label+"｜"));
        if(i>=0)row.split("｜").slice(1).forEach(s=>groups[i].add(s));
      }
      continue;
    }
    for(const s of x.content.split(/[\n。！？]+/).map(s=>s.trim()).filter(Boolean)){
      fields.forEach(([,re],i)=>{
        if(re.test(s)||(i===0&&index===0&&groups[0].size===0))groups[i].add((x.role==="user"?"用户·":"回复·")+s.replace(/｜/g," ").slice(0,150));
      });
    }
  }
  const summary=fields.map(([label],i)=>{
    const values=[...groups[i]];
    return [label,...(values.length>6?[...values.slice(0,2),...values.slice(-4)]:values)].join("｜");
  });
  const items:Dialogue[]=[{role:"assistant",content:[prefix,...summary].join("\n")},...clean.slice(cut)];
  return {items,cut,chars:size(items)};
}
