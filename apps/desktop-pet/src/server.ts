import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, "..", "public");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

const port = Number(process.env.KIVO_UI_PORT ?? 4725);
const host = process.env.KIVO_UI_HOST ?? "127.0.0.1";

const server = http.createServer((req, res) => {
  const reqUrl = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
  const rel = reqUrl.pathname === "/" ? "index.html" : reqUrl.pathname.replace(/^\/+/, "");
  const safePath = path.resolve(publicDir, rel);
  if (!safePath.startsWith(publicDir) || !fs.existsSync(safePath)) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }
  const ext = path.extname(safePath).toLowerCase();
  res.writeHead(200, { "Content-Type": MIME[ext] ?? "application/octet-stream" });
  fs.createReadStream(safePath).pipe(res);
});

server.listen(port, host, () => {
  console.log(`[Kivo UI] Minimalist Orb & Control Plane running at http://${host}:${port}`);
  console.log(`[Kivo UI] Connects to Local Daemon (:4720) or Cloud Server (:4730)`);
});
