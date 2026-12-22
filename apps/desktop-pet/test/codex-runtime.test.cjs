const { test } = require("node:test");
const assert = require("node:assert/strict");
const root = "../../../packages/";

test("standalone Codex sessions keep user settings but do not inherit a Windows desktop binding", async () => {
  const { codexProcessEnv } = await import(root + "adapters/codex/dist/env.js");
  const input = Object.freeze({
    CODEX_WINDOWS_REGISTERED_CORE: "1",
    codex_windows_sandbox_package_family: "desktop",
    CODEX_INTERNAL_ORIGINATOR_OVERRIDE: "Codex Desktop",
    CODEX_APP_RUNTIME_CLI_PATH: "runtime",
    CODEX_APP_TOOLS_PIPE_PATH: "pipe",
    CODEX_MCP_PARENT_PID: "2",
    CODEX_MCP_PARENT_BINDING: "parent",
    CODEX_THREAD_ID: "t",
    CODEX_SESSION_ID: "s",
    CODEX_TOOL_CALL_ID: "c",
    CODEX_HOME: "home",
    CODEX_PERMISSION_PROFILE: "project",
    PATH: "user-path",
    USERPROFILE: "profile",
    CODEX_CUSTOM: "preserve",
  });
  assert.deepEqual(codexProcessEnv(input, "win32"), {
    CODEX_HOME: "home", CODEX_PERMISSION_PROFILE: "project", PATH: "user-path",
    USERPROFILE: "profile", CODEX_CUSTOM: "preserve",
  });
  assert.deepEqual(codexProcessEnv(input, "linux"), input);
  assert.equal(input.CODEX_WINDOWS_REGISTERED_CORE, "1");
});

async function execute(items) {
  const { ManagedRuns, terminalSessions } = await import(root+"protocol/dist/src/index.js");
  const { codexEvent } = await import(root+"adapters/codex/dist/events.js");
  const lines = [
    ...items.map((item,i) => ({type:"item.completed",item:{id:"step"+i,...item}})),
    {type:"item.completed",item:{id:"reply",type:"agent_message",text:"test reply"}},
    {type:"turn.completed",usage:{input_tokens:25,output_tokens:4}},
  ];
  const env = {...process.env,KIVO_TEST_PROCESS:"child-only"};
  const runs = new ManagedRuns("codex");
  const run = await runs.launch({nodeId:"n",adapterType:"codex",requestId:"r",prompt:"test"},"s",process.execPath,
    ["-e","if(process.env.KIVO_TEST_PROCESS!=='child-only')process.exit(88);for(const e of "+JSON.stringify(lines)+")console.log(JSON.stringify(e))"],
    process.cwd(),{onLine:codexEvent,structured:true,env});
  if (run.child) await new Promise(resolve=>run.child.once("close",resolve));
  const session=runs.snapshots("n")[0];
  const proof=terminalSessions("n",[session]).get("r").execution;
  assert.equal(proof.exitCode,0);
  assert.equal(proof.state,session.state);
  assert.equal(runs.detail("n","s").steps.at(-1).detail,"test reply");
  return {proof,session};
}
const failure = {type:"command_execution",exit_code:-1,status:"failed"};
const success = {type:"command_execution",exit_code:0,status:"completed"};
test("R36: all attempted tools failed even though Codex itself exited 0", async () => {
  const {proof,session} = await execute([...Array(6).fill(failure), ...Array(2).fill({type:"mcp_tool_call",status:"failed"})]);
  assert.equal(proof.state,"error");
  assert.equal(proof.toolCalls,8);
  assert.match(session.summary,/工具调用全部失败/);
});
test("a recovered command and a text-only response keep normal process completion", async () => {
  for (const items of [[],[failure,success],[success,...Array(62).fill(failure)]])
    assert.equal((await execute(items)).proof.state,"done");
});
