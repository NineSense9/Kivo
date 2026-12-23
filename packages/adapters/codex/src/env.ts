// A separately spawned CLI has no parent desktop IPC session. Keep user
// configuration, credentials, HOME, permissions and the chosen sandbox intact.
const desktopBinding = /^CODEX_(?:APP_RUNTIME_CLI_PATH|APP_TOOLS_PIPE_PATH|INTERNAL_ORIGINATOR_OVERRIDE|MCP_PARENT_BINDING|MCP_PARENT_PID|SESSION_ID|THREAD_ID|TOOL_CALL_ID|WINDOWS_REGISTERED_CORE|WINDOWS_SANDBOX_PACKAGE_FAMILY)$/i;

export function codexProcessEnv(env: NodeJS.ProcessEnv = process.env, platform = process.platform) {
  if (platform !== "win32") return env;
  return Object.fromEntries(Object.entries(env).filter(([key]) => !desktopBinding.test(key)));
}

// Use the CLI's effective configuration for this cwd. Never log the raw list,
// which may also contain credentials, environment variables and command lines.
export async function leanArgs(list:(flags:string[])=>Promise<string>){
  const flags=["--disable","plugins","--disable","apps","--disable","multi_agent","-c","web_search=\"disabled\""];
  const refuse=()=>{throw Error("无法确认 MCP 已禁用。请检查 Codex CLI 兼容性后重试。")};
  async function active():Promise<string[]>{
    try{
      const servers:unknown=JSON.parse(await list([...flags]));
      if(!Array.isArray(servers)||servers.length>96)return refuse();
      return servers.flatMap(row=>{
        if(typeof row?.enabled!=="boolean"||typeof row.name!=="string"||!/^[A-Za-z0-9_-]{1,80}$/.test(row.name))return refuse();
        return row.enabled?[row.name]:[];
      });
    }catch{return refuse()}
  }
  for(const name of await active())flags.push("-c","mcp_servers."+name+".enabled=false");
  if((await active()).length)refuse();
  return flags;
}
