import type { UsageEvent, Delivery } from "./types";
export type Sample = UsageEvent & {agent:string; model:string};
export type Prices = Record<string,[number,number,number]>;
export const priceKey = (r:Pick<Sample,"agent"|"model">)=>JSON.stringify([r.agent,r.model]);
export type PriceRate = [number,number,number];
export type OfficialReferencePriceInfo = {
  rates: PriceRate;
  sourceUrl: string;
  note: string;
  checkedOn: string;
};
type OfficialReferencePriceRow = {model:RegExp; info:OfficialReferencePriceInfo};
const SOURCES = {
  google: "https://ai.google.dev/gemini-api/docs/pricing",
  openai: "https://developers.openai.com/api/docs/pricing",
  deepseek: "https://api-docs.deepseek.com/quick_start/pricing",
  anthropic: "https://www.anthropic.com/pricing",
  qwen: "https://www.alibabacloud.com/help/en/model-studio/model-pricing",
} as const;
const ref = (rates:PriceRate, sourceUrl:string, note:string):OfficialReferencePriceInfo => ({rates,sourceUrl,note,checkedOn:"2026-12-25"});
const officialReferencePrices: OfficialReferencePriceRow[] = [
  // These entries are intentionally conservative estimates. The UI exposes the
  // source and caveat so a user can replace or clear them before saving.
  {model:/^gemini-4-neon(?:-(?:xlow|low|medium|high|xhigh))?$/i,info:ref([2,0.2,12],SOURCES.google,"参考上下文档位（按 Gemini Pro 档位估算）；该预览/内部型号的实际价格以服务端账单为准。")},
  {model:/^gemini-4-carbon(?:-(?:xlow|low|medium|high|xhigh))?$/i,info:ref([3,0.3,15],SOURCES.google,"参考上下文档位；该预览/内部型号的实际价格以服务端账单为准。")},
  {model:/^gemini-4-(?:hydrogen|helium)(?:-tiered)?(?:-(?:xlow|low|medium|high|xhigh))?$/i,info:ref([0.5,0.05,3],SOURCES.google,"参考上下文档位；该预览/内部型号的实际价格以服务端账单为准。")},
  {model:/^(?:model-)?m535$/i,info:ref([2,0.2,12],SOURCES.google,"参考上下文档位；内部代号型号的实际价格以服务端账单为准。")},
  {model:/^gemini-2\.5-pro(?:-preview[\w-]*)?$/i,info:ref([1.25,0.125,10],SOURCES.google,"≤200K tokens 标准参考价；长上下文与地区规则可能不同。")},
  {model:/^gemini-2\.5-flash(?:-preview(?:-[\d-]+)?)?$/i,info:ref([0.3,0.03,2.5],SOURCES.google,"文本/图像/视频标准参考价；上下文与地区规则可能不同。")},
  {model:/^gemini-2\.5-flash-lite(?:-preview)?$/i,info:ref([0.1,0.01,0.4],SOURCES.google,"参考价为美元/百万 tokens；按文本/图像/视频标准档位，不含音频、批处理、缓存存储及 grounding 费用。")},
  {model:/^gemini-3\.1-pro-preview(?:-customtools)?$/i,info:ref([2,0.2,12],SOURCES.google,"参考上下文档位；长上下文、缓存和地区规则可能不同。")},
  {model:/^gemini-3\.1-flash-lite(?:-preview)?$/i,info:ref([0.25,0.025,1.5],SOURCES.google,"参考上下文档位；长上下文、缓存和地区规则可能不同。")},
  {model:/^gpt-4\.1$/i,info:ref([2,0.5,8],SOURCES.openai,"标准输入/缓存读取/输出参考价；长上下文及批处理价格可能不同。")},
  {model:/^gpt-4\.1-mini$/i,info:ref([0.4,0.1,1.6],SOURCES.openai,"标准输入/缓存读取/输出参考价；长上下文及批处理价格可能不同。")},
  {model:/^gpt-6\.3-astra(?:-(?:low|medium|high|xhigh|xlow))?$/i,info:ref([8,0.4,40],SOURCES.openai,"参考上下文档位；该内部/未来型号的实际价格以服务端账单为准。")},
  {model:/^gpt-6\.2-sol(?:-(?:low|medium|high|xhigh|xlow))?$/i,info:ref([2,0.1,10],SOURCES.openai,"参考上下文档位；该内部/未来型号的实际价格以服务端账单为准。")},
  {model:/^gpt-6\.1-sol(?:-(?:low|medium|high|xhigh|xlow))?$/i,info:ref([1.5,0.075,7.5],SOURCES.openai,"参考上下文档位；该内部/未来型号的实际价格以服务端账单为准。")},
  {model:/^gpt-6\.1-terra(?:-(?:low|medium|high|xhigh|xlow))?$/i,info:ref([1,0.05,5],SOURCES.openai,"参考上下文档位；该内部/未来型号的实际价格以服务端账单为准。")},
  {model:/^gpt-6-luna(?:-(?:low|medium|high|xhigh|xlow))?$/i,info:ref([0.1,0.01,0.5],SOURCES.openai,"参考上下文档位；该内部/未来型号的实际价格以服务端账单为准。")},
  {model:/^gpt-5(?:\.\d+)?(?:-codex)?(?:-(?:low|medium|high|xhigh))?$/i,info:ref([1.25,0.125,10],SOURCES.openai,"标准输入/缓存读取/输出参考价；长上下文及批处理价格可能不同。")},
  {model:/^gpt-5-mini$/i,info:ref([0.25,0.025,2],SOURCES.openai,"标准输入/缓存读取/输出参考价；长上下文及批处理价格可能不同。")},
  {model:/^o3(?:-20\d{2}-\d{2}-\d{2})?$/i,info:ref([2,0.5,8],SOURCES.openai,"标准推理输入/缓存读取/输出参考价；长上下文规则可能不同。")},
  {model:/^o4-mini(?:-20\d{2}-\d{2}-\d{2})?$/i,info:ref([1.1,0.275,4.4],SOURCES.openai,"标准推理输入/缓存读取/输出参考价；长上下文规则可能不同。")},
  {model:/^(?:deepseek-flash|deepseek-chat|deepseek-v3(?:\.\d+)?|deepseek-v4|deepseek-v4-flash|deepseek-v4\.1-flash|deepseek-v4-flash-vision-exp)$/i,info:ref([0.3,0.006,1.2],SOURCES.deepseek,"参考价为美元/百万 tokens；按峰时价，官方列出的非高峰价为一半，旧版模型名可能已映射到 Flash，地区与上下文规则仍以官方页面为准。")},
  {model:/^(?:deepseek-v4-pro|deepseek-reasoner|deepseek-r1)$/i,info:ref([1.32,0.044,3.96],SOURCES.deepseek,"美元/百万 tokens；按峰时价，官方列出的非高峰价为一半。")},
  {model:/^claude-sonnet-4-5(?:-20\d{6})?$/i,info:ref([3,0.3,15],SOURCES.anthropic,"≤100K tokens 参考价；超过上下文阈值、缓存和地区规则可能不同。")},
  {model:/^claude-opus-4(?:[.-]\d+)?(?:-20\d{6})?(?:-(?:low|medium|high))?$/i,info:ref([5,0.5,25],SOURCES.anthropic,"参考上下文档位；长上下文、缓存和地区规则可能不同。")},
  {model:/^claude-haiku-4(?:[.-]\d+)?(?:-20\d{6})?(?:-(?:low|medium|high))?$/i,info:ref([1,0.1,5],SOURCES.anthropic,"参考上下文档位；长上下文、缓存和地区规则可能不同。")},
  {model:/^claude-sonnet-5(?:\.5|-5)?(?:-(?:low|medium|high))?$/i,info:ref([2,0.1,10],SOURCES.anthropic,"参考上下文档位；长上下文、缓存和地区规则可能不同。")},
  {model:/^claude-opus-5(?:\.5|-5)(?:-(?:low|medium|high))?$/i,info:ref([4,0.2,20],SOURCES.anthropic,"参考上下文档位；长上下文、缓存和地区规则可能不同。")},
  {model:/^claude-opus-5(?:-(?:low|medium|high))?$/i,info:ref([5,0.5,25],SOURCES.anthropic,"标准 Opus 5 参考价；缓存和地区规则可能不同。")},
  {model:/^claude-haiku-5\.5(?:-(?:low|medium|high))?$/i,info:ref([0.1,0.01,0.5],SOURCES.anthropic,"≤100K tokens 参考价；超过上下文阈值输入/输出价格会变化。")},
  {model:/^claude-sonnet-4\.6(?:-20\d{6})?(?:-(?:low|medium|high))?$/i,info:ref([3,0.3,15],SOURCES.anthropic,"参考上下文档位；长上下文、缓存和地区规则可能不同。")},
  {model:/^qwen-plus(?:-latest|-2025-12-01)?$/i,info:ref([0.4,0,1.2],SOURCES.qwen,"国际区 256K 以内普通模式参考价；缓存未计入此档，thinking 输出为 $4/百万 tokens，256K 以上另有阶梯价。")},
  {model:/^qwen3\.8-27b(?:-vision)?$/i,info:ref([0.424,0.085,1.696],SOURCES.qwen,"中国/北京页面参考价；若为本地 LM Studio / Ollama 推理可按需改为 0。")},
  {model:/^qwen3\.8:(?:fast|best)$/i,info:ref([0,0,0],SOURCES.qwen,"本地 Ollama 推理默认按 $0 估算；若走云端网关请手动修改单价。")},
  {model:/^qwen4-35b[\w.-]*$/i,info:ref([0,0,0],SOURCES.qwen,"本地量化/自托管模型默认按 $0 估算；若走云端网关请手动修改单价。")},
  {model:/^qwen3\.8-flash$/i,info:ref([0.113,0.113,0.382],SOURCES.qwen,"中国/北京页面参考价；地区、上下文和缓存规则可能不同。")},
  {model:/^qwen3\.8-omni-flash(?:-realtime)?$/i,info:ref([0.113,0.014,0.382],SOURCES.qwen,"中国/北京页面参考价；地区、上下文和音频计费规则可能不同。")},
  {model:/^qwen3\.8-max$/i,info:ref([1.65,1.65,4.951],SOURCES.qwen,"中国/北京页面参考价；不是全球统一价，地区、上下文和 thinking 规则可能不同。")},
  {model:/^qwen-max$/i,info:ref([0.345,0.345,1.377],SOURCES.qwen,"中国/北京页面参考价；地区、上下文和缓存规则可能不同。")},
  {model:/^(?:hy4-free|hy4-flash-free|hy4-preview-f)$/i,info:ref([0,0,0],"https://cloud.tencent.com/document/product/1729","腾讯混元/WorkBuddy 免费体验档默认按 $0 估算。")},
  {model:/^kimi-k\d(?:\.\d+)?(?:-flash)?$/i,info:ref([0.15,0.03,0.6],"https://platform.moonshot.cn/docs/pricing/chat","Kimi 聊天/Flash 档位参考估算；套餐或客户端赠送额度以实际账单为准。")},
  {model:/^glm-5(?:\.\d+)?-flash$/i,info:ref([0.05,0.01,0.2],"https://open.bigmodel.cn/pricing","智谱 GLM Flash 档位参考估算；免费额度或套餐包以平台账单为准。")},
  {model:/^minimax-m4$/i,info:ref([0.3,0.03,1.2],"https://platform.minimaxi.com","MiniMax M 系列参考估算；套餐包或客户端赠送额度以实际账单为准。")},
];
export function officialReferencePriceInfo(model:string):OfficialReferencePriceInfo|undefined {
  const normalized=model.trim();
  const match=officialReferencePrices.find(row=>row.model.test(normalized));
  return match ? {rates:[...match.info.rates] as PriceRate,sourceUrl:match.info.sourceUrl,note:match.info.note,checkedOn:match.info.checkedOn} : undefined;
}
export function officialReferencePrice(model:string):PriceRate|undefined {
  return officialReferencePriceInfo(model)?.rates;
}
export function fillOfficialReferencePrices(
  models:Array<Pick<Sample,"agent"|"model">>,
  current:Prices,
  overwriteExisting=false,
):{next:Prices; added:number; skippedExisting:number; unmatched:string[]} {
  const next:Prices={...current};
  const seen=new Set<string>();
  const unmatched:string[]=[];
  let added=0, skippedExisting=0;
  for(const item of models){
    if(!item.model||item.model==="未上报")continue;
    const key=priceKey(item);
    if(seen.has(key))continue;
    seen.add(key);
    const info=officialReferencePriceInfo(item.model);
    if(!info){unmatched.push(item.model);continue;}
    if(!overwriteExisting&&Array.isArray(next[key])&&next[key].length===3){skippedExisting++;continue;}
    next[key]=[...info.rates] as PriceRate;
    added++;
  }
  return {next,added,skippedExisting,unmatched};
}
export function resolveEffectivePrices(
  models:Array<Pick<Sample,"agent"|"model">>,
  saved:Prices,
  autoReference=true,
):{effective:Prices; autoModels:number; customModels:number} {
  if(!autoReference){
    return {effective:saved,autoModels:0,customModels:Object.keys(saved).length};
  }
  const filled=fillOfficialReferencePrices(models,saved,false);
  return {
    effective:filled.next,
    autoModels:filled.added,
    customModels:Object.keys(saved).length,
  };
}
const count=(n?:number):n is number=>Number.isSafeInteger(n) && n!>=0;
export function aggregateUsage(rows:Sample[],prices:Prices) {
  let complete=0,input=0,cache=0,output=0,thinking=0,thinkingRows=0,cost=0,priced=0,speed=0,measured=0;
  for(const r of rows) {
    if(Number.isFinite(r.speed) && r.speed!>0){speed+=r.speed!;measured++;}
    if(count(r.thinking)){thinking+=r.thinking;thinkingRows++;}
    if(!count(r.input)||!count(r.cache)||!count(r.output))continue;
    complete++;input+=r.input;cache+=r.cache;output+=r.output;
    const rates=prices[priceKey(r)];
    if(Array.isArray(rates) && rates.length===3 && rates.every(n=>Number.isFinite(n)&&n>=0&&n<=1e6)){
      priced++;
      cost+=(r.input*rates[0]+r.cache*rates[1]+r.output*rates[2])/1e6;
    }
  }
  return {complete,input,cache,output,thinking:thinkingRows?thinking:undefined,thinkingRows,
    thinkingShare:thinkingRows&&output>0?thinking/output:undefined,
    priced,count:rows.length,
    tokens:complete?input+cache+output:undefined,
    speed:measured?speed/measured:undefined,
    cost:priced?cost:undefined,cacheRate:input+cache ? cache/(input+cache) : undefined};
}
export function bucketUsage<T extends {at:number}>(events:T[],days:number,now:number) {
  const date=new Date(now);
  const day=(d:Date)=>Date.UTC(d.getFullYear(),d.getMonth(),d.getDate())/86400000;
  const result=Array.from({length:days===1?date.getHours()+1:days},()=>[] as T[]);
  for(const row of events) {
    if(!Number.isFinite(row.at)||row.at>now)continue;
    const d=new Date(row.at),index=days-1+day(d)-day(date);
    if(index>=0 && index<days)result[days===1?d.getHours():index].push(row);
  }
  return result;
}

export type Reading=UsageEvent & {nodeId:string;agent:string;sessionId:string;linked?:boolean|number;reconciliation?:"merged"|"review"};
export type Turn=Pick<Reading,"nodeId"|"agent"|"sessionId">&{start:number;stop:number;keepStop?:number};
export function byUsageTime(a:Reading,b:Reading){
  const diff=b.at-a.at;
  if(diff)return diff;
  const key=(r:Reading)=>JSON.stringify([r.nodeId,r.agent,r.model,r.input,r.cache,r.output,r.sessionId]);
  const x=key(a),y=key(b);
  return x===y?0:x<y?-1:1;
}
export const readingKey=(r:Pick<Reading,"nodeId"|"agent"|"sessionId">)=>JSON.stringify([r.nodeId,r.agent,r.sessionId]);
export function mergeUsage(history:Reading[],live:Reading[],turns:Turn[]=[]){
  const intervals=new Map<string,Turn[]>();
  for(const t of turns){
    const key=readingKey(t), list=intervals.get(key)??[];
    list.push(t);intervals.set(key,list);
  }
  const result=new Map<string,Reading&Sample>();
  for(const source of [history,live])for(const e of source){
    if(!e||!Number.isSafeInteger(e.at)||![e.nodeId,e.agent,e.sessionId].every(s=>typeof s==="string"&&s)||
       ![e.input,e.cache,e.output].every(n=>n==null||count(n))||(!count(e.input)&&!count(e.output)))continue;
    if(intervals.get(readingKey(e))?.some(t=>e.at>=t.start&&(e.at<t.stop||(!t.keepStop&&e.at===t.stop))))continue;
    const key=JSON.stringify([e.nodeId,e.agent,e.sessionId,e.at,e.input,e.cache,e.output]);
    const prev=result.get(key);
    const nextThinking=count(e.thinking)?e.thinking:prev?.thinking;
    result.set(key,{at:e.at,nodeId:e.nodeId,agent:e.agent,sessionId:e.sessionId,
      input:e.input??undefined,cache:e.cache??undefined,output:e.output??undefined,
      ...(nextThinking!==undefined?{thinking:nextThinking}:{}),
      ...(e.linked||prev?.linked?{linked:true}:{}),
      speed:e.speed??prev?.speed,model:typeof e.model==="string"&&e.model?e.model.slice(0,96):prev?.model??"未上报"});
  }
  return [...result.values()];
}

export function usageCsv(selected:(Reading&Sample)[],prices:Prices){
  const devices=new Map<string,number>();
  const safe=(s:string)=>/^[\w][\w. /:()+-]{0,95}$/.test(s)?s:"other";
  const lines=selected.map(e=>{
    if(!devices.has(e.nodeId))devices.set(e.nodeId,devices.size+1);
    return [new Date(e.at).toISOString(),"node-"+devices.get(e.nodeId),safe(e.agent),
      e.model==="未上报"?"unreported":safe(e.model),e.input,e.cache,e.output,aggregateUsage([e],prices).cost,e.thinking??""].join(",");
  });
  return ["time_utc,node,agent,model,new_input,cached,output,estimate_usd,thinking",...lines].join("\r\n");
}

// Old Codex summaries have no usageThread. Reconcile a complete snapshot only,
// before filtering or pricing. Late history may invalidate a previous match.
type MeterRow = Reading & Sample;
const nativeId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const managedId = /^kivo-codex-[a-f0-9]{8}$/;
const complete = (r: MeterRow) => count(r.input) && count(r.cache) && count(r.output);
export function reconcileUsage<T extends MeterRow>(all: T[], deliveries: Delivery[], truncated = false, from = 0) {
  const windows = deliveries.flatMap(d => {
    const proof = d.execution;
    if (d.status !== "accepted" || d.adapterType !== "codex" || !proof?.startedAt || !d.sessionId) return [];
    const start = Date.parse(proof.startedAt), end = Date.parse(proof.endedAt);
    return start < end ? [{ node:d.targetNodeId, id:d.sessionId, start, end, proof }] : [];
  });
  const candidates = all.filter(r => r.agent === "codex" && !r.linked && managedId.test(r.sessionId) &&
    r.model === "未上报" && complete(r) && r.output! > 0);
  if (!candidates.length) return { rows:all, merged:0, review:0 };
  const hidden = new Set<MeterRow>(), marked = new Map<MeterRow,"review"|"merged">();
  const models = new Map<MeterRow,string>();
  const byDevice = new Map<string, MeterRow[]>();
  for (const r of all) {
    if (r.agent !== "codex") continue;
    const rows = byDevice.get(r.nodeId);
    if (rows) rows.push(r);
    else byDevice.set(r.nodeId, [r]);
  }
  // A large history can contain hundreds of turns. Scan only the device's receipt interval.
  for (const rows of byDevice.values()) rows.sort((a,b) => a.at-b.at);
  for (const summary of candidates) {
    if (!windows.length) break;
    const receipt = windows.find(w => w.node === summary.nodeId && w.id === summary.sessionId && w.end === summary.at);
    if (!receipt) continue;
    const { start, end, proof } = receipt;
    marked.set(summary, "review");
    if (truncated || start < from || proof.state !== "done" || proof.exitCode !== 0 || proof.outputTokens !== summary.output ||
        end-start > 86400000 || windows.some(w => w !== receipt && w.node === receipt.node && w.start <= end && w.end >= start))
      continue;
    const threads = new Map<string,MeterRow[]>();
    let conflict = false;
    const timeline = byDevice.get(receipt.node)!;
    let lo = 0, hi = timeline.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (timeline[mid].at < start) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < timeline.length && timeline[i].at <= end; i++) {
      const r = timeline[i];
      if (r === summary) continue;
      if (managedId.test(r.sessionId) || r.linked) { conflict = true; break; }
      if (!nativeId.test(r.sessionId)) continue;
      const rows = threads.get(r.sessionId) ?? [];
      rows.push(r);
      threads.set(r.sessionId,rows);
    }
    if (conflict) continue;
    const matches = [...threads.values()].filter(rows => {
      const totals = aggregateUsage(rows, {});
      return totals.complete === rows.length && totals.input === summary.input &&
        totals.cache === summary.cache && totals.output === summary.output;
    });
    const [events] = matches;
    if (matches.length !== 1 || events.length < 2 || events[0].model === "未上报" ||
        events.some(e => e.model !== events[0].model) || new Set(events.map(e=>e.at)).size < 2) continue;
    for (const e of events) hidden.add(e);
    marked.set(summary,"merged");
    models.set(summary,events[0].model);
  }
  if (!marked.size) return { rows:all, merged:0, review:0 };
  const rows = all.filter(r => !hidden.has(r)).map(r => marked.has(r) ?
    {...r,model:models.get(r) ?? r.model,reconciliation:marked.get(r)} : r);
  return { rows, merged:models.size, review:marked.size-models.size };
}
