import test from "node:test";
import assert from "node:assert/strict";
import { savePolicyTargets } from "../web/src/lib/policySave.ts";

const policy = {tier:"copilot",approvalTimeoutSec:180,escalateToEmail:true,escalateToIm:true,
  workspaceWhitelist:["E:\\Kivo-Test"],commandBlacklist:["blocked"],rules:[]};
const node = "http://127.0.0.1:4720", cloud = "http://127.0.0.1:4730";
function attempt({offline, reject, wrong, fail, demo=false}={}) {
  const calls=[];
  const send=async (url, init)=>{
    const isCloud=url===cloud+"/api/policy";
    assert.ok(isCloud||url===node+"/api/policy");
    assert.equal(init.method,"PUT");
    assert.equal(new Headers(init.headers).get("Authorization"),isCloud?"Bearer sample":null);
    assert.deepEqual(JSON.parse(init.body),policy);
    assert.equal(init.redirect,"error");
    const side=isCloud?"cloud":"local";
    calls.push(side);
    if(fail===side) throw Error("not reachable");
    if(reject===side) return Response.json(policy,{status:401});
    if(wrong===side) return Response.json({...policy,workspaceWhitelist:[]});
    return Response.json(Object.fromEntries(Object.entries(policy).reverse()));
  };
  return savePolicyTargets(policy,{localUrl:node,cloudUrl:cloud,cloudHeaders:{Authorization:"Bearer sample"},
    localOnline:offline!="local",cloudOnline:offline!="cloud",demo},send).then(result=>({calls,result}));
}
test("require both confirmations, compare settings regardless of object key order",async()=>{
  assert.deepEqual((await attempt()).result,{local:"saved",cloud:"saved"});
});
test("a successful local PUT cannot mask an unauthorized controller",async()=>{
  assert.deepEqual((await attempt({reject:"cloud"})).result,{local:"saved",cloud:"auth"});
});
test("unreachable local service and differing controller echo remain visible", async()=>{
  assert.deepEqual((await attempt({fail:"local",wrong:"cloud"})).result,{local:"failed",cloud:"failed"});
});
test("offline endpoints and demos do not receive requests",async()=>{
  assert.deepEqual(await attempt({offline:"cloud"}),{calls:["local"],result:{local:"saved",cloud:"offline"}});
  assert.deepEqual(await attempt({demo:true}),{calls:[],result:{local:"demo",cloud:"demo"}});
});
