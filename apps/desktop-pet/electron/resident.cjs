"use strict";
// The detached owner and the desktop share only a per-profile local control socket.
// No remote command execution, PID files or process-name based cleanup.
const { spawn } = require("node:child_process");
const fs = require("node:fs"),
  path = require("node:path"),
  net = require("node:net"),
  http = require("node:http");
const { randomBytes, createHmac } = require("node:crypto");
const { setTimeout: wait } = require("node:timers/promises");
function channel(profile, create = false) {
  const file = path.join(profile, "resident-key");
  if (create) {
    fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
    try {
      fs.writeFileSync(file, randomBytes(32), { mode: 0o600, flag: "wx" });
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
  }
  const key = fs.readFileSync(file);
  if (key.length !== 32) throw Error("后台控制凭据不可用");
  const sign = (text) => createHmac("sha256", key).update(text).digest("hex");
  const name = "kivo-" + sign("pipe").slice(0, 36);
  return {
    sign,
    endpoint:
      process.platform === "win32"
        ? "\\\\.\\pipe\\" + name
        : path.join(require("node:os").tmpdir(), name + ".sock"),
  };
}
function line(sock, callback) {
  let buf = "";
  sock.setEncoding("utf8");
  sock.on("data", (chunk) => {
    if (buf === null) return;
    buf += chunk;
    if (buf.length > 8192) return sock.destroy();
    if (!buf.includes("\n")) return;
    try {
      const data = JSON.parse(buf);
      buf = null;
      callback(data);
    } catch {
      sock.destroy();
    }
  });
}
function send({ endpoint, sign }, action) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(endpoint);
    const finish = (err, value) => {
      sock.destroy();
      if (err) reject(err);
      else resolve(value);
    };
    sock.on("error", (e) => finish(e));
    sock.on("close", () => reject(Error("后台通信中断")));
    sock.setTimeout(action === "status" ? 1800 : 11000, () => finish(Error("后台无响应")));
    line(sock, (nonce) => {
      if (!/^[a-f0-9]{32}$/.test(nonce)) return sock.destroy();
      line(sock, (answer) => finish(null, answer));
      sock.write(JSON.stringify({ action, mac: sign(nonce + action) }) + "\n");
    });
  });
}
const idle = () => ({ active: false, cloud: { state: "stopped" }, node: { state: "stopped" } });
function createServices(options) {
  const { profile, root, version, script = __filename, execPath = process.execPath } = options;
  async function status() {
    try {
      return await send(channel(profile), "status");
    } catch (e) {
      if (["ENOENT", "ECONNREFUSED"].includes(e.code)) return idle();
      throw e;
    }
  }
  let launch;
  async function ensure() {
    let s = await status();
    if (!s.active) {
      channel(profile, true);
      const child = spawn(execPath, [script], {
        detached: true,
        cwd: root,
        windowsHide: true,
        stdio: "ignore",
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: "1",
          KIVO_OWNER: JSON.stringify({ ...options, execPath }),
        },
      });
      let failed = false;
      child.on("error", () => {
        failed = true;
      });
      child.unref();
      for (let i = 0; i < 70 && !failed; i++) {
        await wait(80);
        s = await status();
        if (s.active) break;
      }
      if (!s.active) throw Error("后台启动失败");
    }
    for (let i = 0; i < 100 && [s.cloud, s.node].some((t) => t.state === "starting"); i++) {
      await wait(100);
      s = await status();
    }
    return { ...s, versionMismatch: s.version !== version };
  }
  return {
    status,
    start() {
      return (launch ??= ensure().finally(() => {
        launch = null;
      }));
    },
    async confirmCuaPaint(id) {
      if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)) return false;
      const response = await send(channel(profile), "hud:" + id);
      return response?.queued === true;
    },
    async updateGuard(commit = false, opts = {}) {
      if (launch) return "后台正在启动";
      const state = await status();
      if (!state.active) return null;
      if (state.version !== version) throw Error("后台版本不同，请先重启后台");
      const suffix = opts?.allowOfflineCloud ? "-offline" : "";
      const reply = await send(channel(profile), (commit ? "update-stop" : "update-probe") + suffix);
      if (reply?.reason) return reply.reason;
      if (reply?.clear !== true) throw Error("未确认后台状态");
      if (commit) {
        for(let i=0;i<40;i++) {
          await wait(75);
          if (!(await status()).active) return null;
        }
        throw Error("后台未退出");
      }
      return null;
    },
    async stop() {
      if (launch) await launch.catch(() => {});
      if (!(await status()).active) return idle();
      await send(channel(profile), "stop");
      for (let i = 0; i < 40; i++) {
        await wait(75);
        const s = await status();
        if (!s.active) return s;
      }
      throw Error("后台尚未停止");
    },
  };
}
function probe(port, service) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", path: "/api/health", port, agent: false }, (res) => {
      let body = "";
      res.on("data", (b) => {
        body += b;
        if (body.length > 8192) req.destroy();
      });
      res.on("end", () => {
        try {
          const r = JSON.parse(body);
          if (res.statusCode === 200 && r.ok === true && r.service === service && r.protocol === 1)
            return resolve(r);
        } catch {}
        resolve(false);
      });
      res.on("error", () => resolve(false));
    });
    const timer = setTimeout(() => {
      resolve(false);
      req.destroy();
    }, 700);
    req.on("error", (e) => resolve(e.code === "ECONNREFUSED" ? null : false));
    req.on("close", () => clearTimeout(timer));
  });
}
async function supervise({ profile, root, version, execPath, cloud, node }) {
  const { endpoint, sign } = channel(profile);
  delete process.env.KIVO_OWNER;
  const make = (key, file, port) => ({
    key,
    file,
    port: Number(port),
    state: "starting",
    restarts: 0,
    exits: [],
  });
  const control = make(
    "cloud",
    cloud || "packages/cloud-server/dist/src/cli.js",
    process.env.KIVO_CLOUD_PORT || 4730,
  );
  const local = make(
    "node",
    node || "packages/local-daemon/dist/src/cli.js",
    process.env.KIVO_DAEMON_PORT || 4720,
  );
  const workers = [control, local];
  let stopping = false;
  const started = Date.now();
  const view = (w) => ({
    state: w.state,
    pid: w.child?.pid,
    port: w.port,
    restarts: w.restarts,
    connected: w.connected,
    localOnly: w.localOnly,
  });
  const snapshot = () => ({
    active: true,
    version,
    pid: process.pid,
    started,
    cloud: view(control),
    node: view(local),
  });
  const ready = (w) => ["running", "external"].includes(w.state);
  async function launch(w) {
    if (stopping || w.busy) return;
    w.busy = true;
    try {
      if (w === local && !ready(control)) {
        w.state = "blocked";
        return;
      }
      w.state = "starting";
      const initial = await probe(w.port, "kivo-" + w.key);
      if (stopping) return;
      if (initial !== null) {
        w.state = initial ? "external" : "conflict";
        w.localOnly = initial?.localOnly;
        w.connected = initial?.cloudConnected;
        return;
      }
      const proc = spawn(execPath, [path.resolve(root, w.file)], {
        cwd: root,
        windowsHide: true,
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: "1",
          KIVO_MANAGED: "1",
          ...(version ? { KIVO_APP_VERSION: String(version) } : {}),
          KIVO_DEFAULT_CLOUD_URL: "ws://127.0.0.1:" + control.port + "/ws/node",
        },
      });
      w.child = proc;
      const exited = () => {
        if (w.child !== proc) return;
        w.child = null;
        w.connected = undefined;
        if (stopping) return;
        const now = Date.now();
        w.exits = w.exits.filter((t) => now - t < 60000);
        w.exits.push(now);
        if (w.exits.length > 3) {
          w.state = "failed";
          return;
        }
        w.state = "retrying";
        w.timer = setTimeout(
          () => {
            w.restarts++;
            void launch(w);
          },
          500 * 2 ** (w.exits.length - 1),
        );
      };
      proc.once("error", exited);
      proc.once("exit", exited);
      for (let i = 0; i < 60; i++) {
        await wait(110);
        if (stopping || w.child !== proc) return;
        const live = await probe(w.port, "kivo-" + w.key);
        if (w.child !== proc || stopping) return;
        if (live && live.pid === proc.pid) {
          w.state = "running";
          w.localOnly = live.localOnly;
          w.connected = live.cloudConnected;
          return;
        }
      }
      if (w.child === proc) proc.kill();
    } finally {
      w.busy = false;
      if (w === control && local.state === "blocked" && ready(control)) void launch(local);
    }
  }
  function ask(child, mode) {
    return new Promise((resolve) => {
      const id = randomBytes(16).toString("hex");
      const unknown = "后台未响应，等待恢复";
      const timer = setTimeout(()=>finish(unknown),1500);
      function finish(reason) {
        clearTimeout(timer);
        child.off("message", receive);
        resolve(reason);
      }
      function receive(m) {
        if (m?.kind === "kivo:update" && m.id === id)
          finish(m.reason === null ? null : m.reason || unknown);
      }
      child.on("message", receive);
      child.send({kind:"kivo:update",id,mode},err=>{ if(err)finish(unknown); });
    });
  }
  let inspecting = false;
  async function inspect(commit, allowOfflineCloud, socket) {
    if(inspecting || stopping) return {reason:"后台正在切换状态"};
    inspecting=true;
    const children = workers.map(w=>w.child);
    const stable = () => workers.every((w,i)=>w.state==="running" && w.child===children[i] && w.child?.connected);
    const mode = (commit ? "hold" : "probe") + (allowOfflineCloud ? "-offline" : "");
    try {
      if(!stable()) return {reason:"本机服务未就绪或由外部管理"};
      const reasons=await Promise.all(children.map(c=>ask(c,mode)));
      if(reasons.some(Boolean))return {reason:reasons.find(Boolean)};
      if(!stable() || stopping || socket.destroyed) return {reason:"后台连接发生变化"};
      if(commit) await shutdown();
      return {clear:true};
    } finally {
      if(commit && !stopping) for(const child of children) {
        if(child?.connected)child.send({kind:"kivo:update",id:"release",mode:"release"},()=>{});
      }
      inspecting=false;
    }
  }
  async function shutdown() {
    if (stopping) return;
    stopping = true;
    clearInterval(heartbeat);
    for (const w of [local, control]) {
      clearTimeout(w.timer);
      const child = w.child;
      if (!child) continue;
      if (child.connected) child.send("kivo:stop", () => {});
      for (let i = 0; w.child && i < 35; i++) await wait(60);
      if (w.child) child.kill();
      for (let i = 0; w.child && i < 10; i++) await wait(60);
    }
  }
  const server = net.createServer((sock) => {
    sock.on("error", () => {});
    sock.setTimeout(2000, () => sock.destroy());
    const nonce = randomBytes(16).toString("hex");
    line(sock, ({ action, mac }) => {
      if (typeof action !== "string" || mac !== sign(nonce + action)) return sock.destroy();
      if (/^hud:[a-f0-9-]{36}$/.test(action)) {
        const child = local.child;
        if (stopping || !child?.connected) return sock.destroy();
        child.send(action, error => sock.end(JSON.stringify({ queued: !error }) + "\n"));
        return;
      }
      if (!["status", "stop", "update-probe", "update-stop", "update-probe-offline", "update-stop-offline"].includes(action)) return sock.destroy();
      if (action === "status") return sock.end(JSON.stringify(snapshot()) + "\n");
      if (stopping) return sock.destroy();
      sock.setTimeout(0);
      if(action.startsWith("update-")){
        const commit = action.startsWith("update-stop");
        const allowOfflineCloud = action.endsWith("-offline");
        inspect(commit, allowOfflineCloud, sock).then(result=>{
          sock.end(JSON.stringify(result)+"\n");
          if(result.clear && commit){
            server.close(()=>process.exit(0));
            setTimeout(()=>process.exit(0),1500).unref();
          }
        }).catch(()=>sock.destroy());
        return;
      }
      if(inspecting)return sock.destroy();
      shutdown().then(() => {
        server.close(() => process.exit(0));
        sock.end(JSON.stringify(idle()) + "\n");
        setTimeout(() => process.exit(0), 1500).unref();
      });
    });
    sock.write(JSON.stringify(nonce) + "\n");
  });
  // A second launch loses the socket race before it can spawn any workers.
  const heartbeat = setInterval(async () => {
    for (const w of workers) {
      if (stopping || !["running", "unhealthy", "external"].includes(w.state)) continue;
      const proc = w.child;
      const r = await probe(w.port, "kivo-" + w.key);
      if (proc !== w.child || stopping) continue;
      if (proc) w.state = r && r.pid === proc.pid ? "running" : "unhealthy";
      else if (!r) w.state = "conflict";
      w.connected = r?.cloudConnected;
    }
  }, 4000);
  server.once("error", () => process.exit(1));
  server.listen(endpoint, async () => {
    await launch(control);
    await launch(local);
  });
  for (const sig of ["SIGINT", "SIGTERM"])
    process.once(sig, () => void shutdown().finally(() => process.exit(0)));
}
module.exports = { createServices };
if (require.main === module) void supervise(JSON.parse(process.env.KIVO_OWNER));
