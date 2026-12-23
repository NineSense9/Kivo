import {test} from "node:test";
import assert from "node:assert/strict";
import {CodexAdapter} from "@kivo/adapter-codex";
test("only managed CLI tasks suppress analytics, including resume, no global override",async()=>{
 const adapter=new CodexAdapter({codexBin:process.execPath,codexHome:process.env.TEMP});
 const argv=[];
 adapter.managedRuns.launch=async(req,id,bin,args)=>{argv.push(args)};
 for(const sessionId of [undefined,"c737c79b-cdef-abcd-abcd-12345678abcd"]){
   await adapter.dispatchTask({adapterType:"codex",workspacePath:process.cwd(),prompt:"synthetic",sessionId});
 }
 for(const a of argv){assert.equal(a[a.indexOf("-c")+1],"analytics.enabled=false");assert.equal(a.at(-1),"-")}
});
