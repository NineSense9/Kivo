// A separately spawned CLI has no parent desktop IPC session. Keep user
// configuration, credentials, HOME, permissions and the chosen sandbox intact.
const desktopBinding = /^CODEX_(?:APP_RUNTIME_CLI_PATH|APP_TOOLS_PIPE_PATH|INTERNAL_ORIGINATOR_OVERRIDE|MCP_PARENT_BINDING|MCP_PARENT_PID|SESSION_ID|THREAD_ID|TOOL_CALL_ID|WINDOWS_REGISTERED_CORE|WINDOWS_SANDBOX_PACKAGE_FAMILY)$/i;

export function codexProcessEnv(env: NodeJS.ProcessEnv = process.env, platform = process.platform) {
  if (platform !== "win32") return env;
  return Object.fromEntries(Object.entries(env).filter(([key]) => !desktopBinding.test(key)));
}
