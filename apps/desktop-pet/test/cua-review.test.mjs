import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {LocalCuaController} from "../../../packages/local-daemon/dist/src/cua.js";
import * as protocol from "@kivo/protocol";
const read = f=>fs.readFileSync(new URL("../"+f,import.meta.url),"utf8");
const edit={stepId:"a",label:"write",kind:"set_value",value:"草稿"};
const verify={stepId:"b",label:"check",kind:"read_text",expectedValue:"草稿"};
const send={stepId:"b",kind:"invoke",label:"commit",irreversible:true};
function setup(processName="notepad.exe",title="文档.txt - 记事本",options={}){
 const w={hwnd:"0x1",pid:12,processName,title,bounds:{x:-1800,y:50,width:600,height:400}};
 const calls=[];
 const c=new LocalCuaController({nodeId:"demo",executor:{
   listWindows:async()=>({desktopLocked:false,windows:[{...w}]}),
   performAction:async(_h,_p,step,check)=>{calls.push(check);if(step.kind==="set_value") w.title=options.after||"*"+w.title;return {ok:true,changed:true,verified:true,windowIdentityValid:true}},
   captureWindow:async()=>({...w,controls:[],snapshotId:"frame"}),
 },...options});
 return {w,c,calls};
}
for(const [app,mark] of [["Notepad.exe","*"],["Code.exe","● "],["wps.exe","* "]])test("R117B dirty editor marker "+app,async()=>{
 const title="文档.txt - Editor";
 const {w,c,calls}=setup(app,title,{after:mark+title});
 const r=await c.startRun({...w,steps:[edit,verify]});
 assert.equal(r.state,"completed");assert.equal(calls.length,2);
 assert.equal(calls[1].expectedTitle,mark+title);
});
test("R117B editor markers on a new frame after typing",async()=>{
 const {w,c}=setup();const run=await c.beginAutonomousRun({...w,goal:"draft"});
 try{
   await c.executeAutonomousStep(run.runId,edit);
   const frame=await c.captureWindow(w.hwnd,w.pid,{runId:run.runId});
   assert.equal(frame.snapshotId,"frame");
 }finally{c.dispose()}
});
for(const [app,after] of [["notepad.exe","*另一份.txt - 记事本"],["chrome.exe","*文档.txt - 记事本"],["Weixin.exe","● 文档.txt - 记事本"]])
 test("R117B do not cross titles "+app,async()=>{
 const {w,c,calls}=setup(app,undefined,{after});
 const r=await c.startRun({...w,steps:[edit,verify]});
 assert.equal(r.state,"failed");assert.equal(calls.length,1);
});
test("R117B commit remains strict even for editor marker",async()=>{
 const {w,c,calls}=setup();
 const r=await c.startRun({...w,steps:[edit,send],autoCommit:true});
 assert.equal(r.state,"failed");assert.equal(calls.length,1);
});
test("R117B reject different document past display truncation",async()=>{
 const title="A".repeat(145);
 const {w,c,calls}=setup("Code.exe",title+"a",{after:title+"b"});
 const r=await c.startRun({...w,steps:[edit,verify]});
 assert.equal(r.state,"failed");assert.equal(calls.length,1);
});
test("R117B HUD notifies after registering the receipt and includes the target monitor bounds",async()=>{
 let seen,notices=0;
 const {w,c,calls}=setup("editor.exe","new",{hudTimeoutMs:160,onChange:()=>{
   const h=c.getActiveHudSnapshot();if(h.paintId){notices++;seen=h;c.confirmPaint(h.paintId)}
 }});
 const r=await c.startRun({...w,steps:[verify]});
 assert.equal(notices,1);assert.deepEqual(seen.windowBounds,w.bounds);
 assert.equal(r.state,"completed");assert.equal(calls.length,1);
});
test("R117B call view uses shared provider defaults",()=>{
 assert.ok(!read("web/src/components/CallView.tsx").includes('"qwen-omni-turbo-realtime"'));
 assert.equal(protocol.realtimeModelName("qwen-omni-realtime"),"qwen3.8-omni-flash-realtime");
 assert.equal(protocol.realtimeModelName("openai-realtime"),"gpt-4o-realtime-preview");
 assert.equal(protocol.realtimeModelName("qwen-omni-realtime","legacy"),"legacy");
});
test("R117B secondary display uses Windows physical to DIP target coordinates",()=>{
 const {targetDisplay}=requireOverlay();
 const second={bounds:{x:-1280,y:0,width:1280,height:720}},primary={bounds:{x:0,y:0,width:1080,height:800}};
 const fake={getPrimaryDisplay:()=>primary,screenToDipPoint:p=>({x:p.x/1.5,y:p.y/1.5}),getDisplayNearestPoint:p=>{assert.equal(p.x,-1000);return second}};
 assert.deepEqual(targetDisplay(fake,{x:-1800,y:50,width:600,height:400}),second.bounds);
 assert.deepEqual(targetDisplay(fake,null),primary.bounds);
});
function requireOverlay(){
 return process.getBuiltinModule("module").createRequire(import.meta.url)("../electron/cua-overlay.cjs");
}
