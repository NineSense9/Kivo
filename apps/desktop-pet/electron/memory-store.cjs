const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const file = () => path.join(os.homedir(),'.kivo','memory.json');
const secret=[/(?:api[_ -]?key|token|password|secret)\s*[:=]\s*[^\s,;]+/gi,/\bsk-[a-z0-9_-]{12,}\b/gi,/\b(?:ghp|github_pat)_[a-z0-9_]{12,}\b/gi,/Bearer\s+[A-Za-z0-9._-]{12,}/gi];
function sanitize(v){let s=String(v??''),changed=false;for(const re of secret)s=s.replace(re,()=>{changed=true;return ''});s=s.replace(/\s{2,}/g,' ').trim();return changed?(s+(s?' ':'')+'（已省略敏感内容）'):s}
function clean(e){const text=sanitize(e?.text);if(!e?.id||!text||text==='（已省略敏感内容）')return null;return {id:String(e.id).slice(0,120),category:String(e.category||'其他').slice(0,40),text:text.slice(0,500),enabled:e.enabled!==false,version:Number.isSafeInteger(e.version)?e.version:1,updatedAt:Number.isFinite(e.updatedAt)?e.updatedAt:Date.now()}}
function merge(a,b){const m=new Map();for(const raw of [...(a||[]),...(b||[])]){const e=clean(raw);if(!e)continue;const o=m.get(e.id);if(!o||e.version>o.version||(e.version===o.version&&e.updatedAt>o.updatedAt))m.set(e.id,e);else if(o.version===e.version&&o.updatedAt===e.updatedAt)m.set(e.id,{...o,enabled:o.enabled&&e.enabled})}return [...m.values()].sort((x,y)=>x.category.localeCompare(y.category)||x.id.localeCompare(y.id))}
async function get(){try{return JSON.parse(await fs.readFile(file(),'utf8'))}catch{return {version:0,updatedAt:0,entries:[],anchor:''}}}
async function save(doc){const entries=merge(doc?.entries,[]);const out={version:Number.isSafeInteger(doc?.version)?doc.version+1:1,updatedAt:Date.now(),entries,anchor:sanitize(doc?.anchor||'').slice(0,2000)};await fs.mkdir(path.dirname(file()),{recursive:true});await fs.writeFile(file(),JSON.stringify(out,null,2),'utf8');return out}
async function sync(remote){const local=await get();const entries=merge(local.entries,remote?.entries);return save({version:Math.max(local.version,remote?.version||0),anchor:remote?.updatedAt>local.updatedAt?remote?.anchor:local.anchor,entries})}
module.exports={get,save,sync,sanitize,merge};
