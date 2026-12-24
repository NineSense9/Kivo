const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const SKIP = new Set(['windows','program files','$recycle.bin','programdata','node_modules','.git','dist','build']);
const MAX = 64 * 1024 * 1024;
const rootDir = () => path.join(os.homedir(), '.kivo', 'skills-hub');
function unsafe(p) { return p.replace(/[\\/]+/g,'/').toLowerCase().split('/').some(x=>SKIP.has(x)); }
function check(signal) { if (signal?.aborted) throw new Error('scan cancelled'); }
function defaults() {
  const h=os.homedir();
  return [path.join(h,'.codex','skills'),path.join(h,'.claude','skills'),path.join(h,'.gemini','config','skills'),path.join(h,'.dsh','skills'),path.join(h,'.cursor','skills'),path.join(h,'.workbuddy','skills')];
}
function parse(raw,file) {
  const s=raw.replace(/^\uFEFF/,'').replace(/\r\n/g,'\n');
  const m=/^---\n([\s\S]*?)\n---\s*\n([\s\S]+)$/.exec(s);
  const get=k=>m?.[1].split('\n').find(x=>x.startsWith(k+':'))?.slice(k.length+1).trim().replace(/^['"]|['"]$/g,'');
  return {name:(get('name')||path.basename(path.dirname(file))).slice(0,120),description:(get('description')||'').slice(0,400)};
}
async function bundleSize(dir,signal) {
  let total=0;
  async function walk(cur) {
    check(signal);
    for (const e of await fs.readdir(cur,{withFileTypes:true})) {
      check(signal); if(e.name.startsWith('~$')||e.name==='node_modules'||e.name==='.git')continue;
      const f=path.join(cur,e.name); if(e.isSymbolicLink())continue;
      if(e.isDirectory()) await walk(f); else if(e.isFile()){ total+=(await fs.lstat(f)).size; if(total>MAX)throw new Error('skill bundle exceeds size limit'); }
    }
  }
  await walk(dir); return total;
}
async function scan(roots,{signal}={}) {
  const out=[],visited=new Set();
  async function walk(cur,source) {
    check(signal); if(unsafe(cur))return;
    let stat,real; try{stat=await fs.lstat(cur);if(!stat.isDirectory()||stat.isSymbolicLink())return;real=await fs.realpath(cur)}catch{return}
    if(visited.has(real))return;visited.add(real);
    for(const e of await fs.readdir(cur,{withFileTypes:true})) {
      check(signal); if(e.name.startsWith('~$')||e.name.endsWith('.tmp'))continue;
      const f=path.join(cur,e.name); if(e.isSymbolicLink())continue;
      if(e.isDirectory()){await walk(f,source);continue}
      if(!e.isFile()||e.name.toLowerCase()!=='skill.md')continue;
      const absolute=path.resolve(f), root=path.resolve(source), rel=path.relative(root,absolute);
      if(rel.startsWith('..'+path.sep)||path.resolve(root,rel)!==absolute)continue;
      const raw=await fs.readFile(absolute), meta=parse(raw.toString('utf8'),absolute), st=await fs.lstat(absolute);
      out.push({name:meta.name,description:meta.description,sha256:crypto.createHash('sha256').update(raw).digest('hex'),path:absolute,skillDir:path.dirname(absolute),source:root,updatedAt:st.mtime.toISOString(),bundleBytes:await bundleSize(path.dirname(absolute),signal)});
    }
  }
  for(const r of roots){check(signal);try{await walk(path.resolve(r),path.resolve(r))}catch(e){if(e?.code!=='ENOENT')throw e}}
  const groups=new Map();
  for(const x of out){const k=x.name+'\0'+x.sha256;const g=groups.get(k)||{name:x.name,description:x.description,sha256:x.sha256,sources:[],conflict:false};g.sources.push(x);groups.set(k,g)}
  const rows=[...groups.values()]; for(const g of rows)g.conflict=rows.some(x=>x!==g&&x.name===g.name&&x.sha256!==g.sha256);
  return rows.sort((a,b)=>a.name.localeCompare(b.name)||a.sha256.localeCompare(b.sha256));
}
async function copyTree(src,dst) {
  const st=await fs.lstat(src); if(!st.isDirectory()||st.isSymbolicLink())throw new Error('skill source must be a normal directory');
  await fs.mkdir(dst,{recursive:true});
  for(const e of await fs.readdir(src,{withFileTypes:true})){ if(e.name==='node_modules'||e.name==='.git'||e.name.startsWith('~$'))continue; const a=path.join(src,e.name),b=path.join(dst,e.name); if(e.isSymbolicLink())continue; if(e.isDirectory())await copyTree(a,b); else if(e.isFile())await fs.copyFile(a,b); }
}
async function catalog() { try{return JSON.parse(await fs.readFile(path.join(rootDir(),'catalog.json'),'utf8'))}catch{return []} }
async function saveCatalog(rows){await fs.mkdir(rootDir(),{recursive:true});await fs.writeFile(path.join(rootDir(),'catalog.json'),JSON.stringify(rows,null,2),'utf8')}
async function adopt(rows) {
  const cat=await catalog(); const result=[];
  for(const row of rows||[]) { const sourceDir=row?.skillDir||row?.sources?.[0]?.skillDir; if(!row?.name||!row?.sha256||!sourceDir)throw new Error('invalid skill selection'); const target=path.join(rootDir(),row.sha256.slice(0,16)); if(!path.resolve(target).startsWith(path.resolve(rootDir())+path.sep))throw new Error('invalid managed path'); await copyTree(sourceDir,target); result.push({...row,managedPath:target}); }
  const next=[...cat.filter(x=>!result.some(y=>y.sha256===x.sha256)),...result];await saveCatalog(next);return next;
}
async function plan({skills=[],targets=[]}={}) { const changes=[]; for(const s of skills){for(const t of targets){const agent=String(t?.agent||'unknown');const dir=t?.dir&&path.isAbsolute(t.dir)?t.dir:path.join(rootDir(),'agent-sync',agent);changes.push({skill:s.name,from:s.managedPath||s.skillDir||s.sources?.[0]?.skillDir,to:path.join(dir,s.name),agent,action:'add-or-update'})}} return {id:crypto.randomUUID(),createdAt:new Date().toISOString(),changes,expiresAt:new Date(Date.now()+3*60*1000).toISOString()}; }
async function sync(payload={}) { if(!payload.confirmed||!Array.isArray(payload.changes))throw new Error('请先确认变更预览');const backups=[];for(const c of payload.changes){if(!path.isAbsolute(c.to)||!path.isAbsolute(c.from))throw new Error('invalid sync path');const parent=path.dirname(c.to);await fs.mkdir(parent,{recursive:true});let backup;if(await fs.stat(c.to).then(x=>x.isDirectory()).catch(()=>false)){backup=c.to+'.kivo-backup-'+Date.now();await fs.rename(c.to,backup);backups.push(backup)}await copyTree(c.from,c.to)}return {ok:true,backups,changes:payload.changes}; }
module.exports={scan,defaults,catalog,adopt,plan,sync,rootDir};
