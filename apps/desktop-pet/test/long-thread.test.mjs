import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { CodexAdapter } from "@kivo/adapter-codex";
import { Library } from "../electron/library.cjs";
const line=x=>JSON.stringify(x)+"\n";
function setup(t){
 const home=fs.mkdtempSync(join(os.tmpdir(),"old-")),old=new Date(Date.now()-60*86400000),id=randomUUID();
 t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const dir=join(home,"sessions",...old.toISOString().slice(0,10).split("-"));
 fs.mkdirSync(dir,{recursive:true});
 const file=join(dir,"rollout-"+id+".jsonl");
 fs.writeFileSync(file,line({type:"session_meta",payload:{id,cwd:"E:/lab/Kivo"}})+line({type:"event_msg",timestamp:old,payload:{type:"user_message",message:"验收桌面版"}}));
 fs.writeFileSync(join(home,"session_index.jsonl"),line({id,updated_at:old})+Array.from({length:24},()=>line({id:randomUUID(),updated_at:new Date()})).join(""));
 const append=type=>{fs.appendFileSync(file,line({type:"event_msg",timestamp:new Date(),payload:{type}}));fs.utimesSync(file,old,old)};
 append("task_complete");return {home,file,dir,append,id};
}
for(const sqlite of [false,true])test("60-day frozen mtime, 24 newer threads, sqlite="+sqlite,async t=>{
 const {home,file,append,id}=setup(t);
 if(sqlite){const db=new DatabaseSync(join(home,"state_5.sqlite")); db.exec("CREATE TABLE threads(id TEXT,title TEXT,updated_at INTEGER)");db.prepare("INSERT INTO threads VALUES(?,?,?)").run(id,"主控开发",Math.floor(Date.now()/1000)+2);db.close()}
 const adapter=new CodexAdapter({codexHome:home}),list=()=>adapter.listSessions("local");
 const first=await list();if(sqlite)assert.equal(first[0].title,"主控开发");
 const before=fs.statSync(file);append("task_started");assert.equal(fs.statSync(file).mtimeMs,before.mtimeMs);
 const live=(await list())[0];assert.equal(live.sessionId,id);assert.equal(live.title,sqlite?"主控开发":"验收桌面版");assert.equal(live.state,"thinking");
 assert.equal((await list())[0].sessionId,id);append("task_complete");assert.equal((await list()).find(x=>x.sessionId===id)?.state,"idle");
});
test("library ranks across pages, unknowns last and costs require all rates",async t=>{
 const {home,dir}=setup(t);const db=new Library({db:":memory:",codex:home,claude:home});t.after(()=>db.close());
 for(let i=1;i<=41;i++)fs.writeFileSync(join(dir,"rollout-"+randomUUID()+".jsonl"),[
 {type:"turn_context",payload:{model:"alpha"}},{type:"event_msg",timestamp:new Date(1e5*i),payload:{type:"user_message",message:"项目"+i}},
 {type:"event_msg",payload:{type:"token_count",info:{total_token_usage:{input_tokens:i*10,cached_input_tokens:i,output_tokens:i}}}}
 ].map(line).join(""));
 await db.scan();
 for(const by of ["updated","tokens","cost"])for(const asc of [true,false]){
 const result=db.search({by,asc,prices:{'["codex","alpha"]':[1,2,3]}});assert.equal(result.total,42);
 if(by!=="updated"){assert.equal(result.rows[0].tokens,(asc?1:41)*11);assert.equal(result.rows[0].cost,(asc?1:41)*14/1e6)}
 else assert.equal(result.rows[0].title,asc?"项目1":"验收桌面版")
 }
 assert.equal(db.search({by:"cost"}).rows[0].cost,null);
});