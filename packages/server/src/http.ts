// Loopback HTTP + WebSocket front for the hub. Local does not mean safe: any web page in the user's browser can try to
// reach 127.0.0.1, so a connection needs the random token, and Host and Origin must be this server (blocks DNS rebinding
// and cross-site WebSocket hijacking). The token rides in the URL fragment, which browsers never send over the network.
import { createServer, type IncomingMessage, type Server } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import { timingSafeEqual } from "node:crypto";
import { WebSocketServer, type WebSocket } from "ws";
import type { Hub } from "./hub.ts";
import { dispatch } from "./rpc.ts";

const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json", ".png": "image/png", ".ico": "image/x-icon", ".map": "application/json" };

export interface ServerOptions { hub: Hub; token: string; staticDir?: string; host?: string; port?: number }
export interface RunningServer { url: string; port: number; close(): Promise<void> }

const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

export async function startServer(o: ServerOptions): Promise<RunningServer> {
  const host = o.host ?? "127.0.0.1";
  const http: Server = createServer((req, res) => {
    if (!hostOk(req, port())) { res.writeHead(421).end("bad host"); return; }
    const url = new URL(req.url ?? "/", "http://x");
    let rel = decodeURIComponent(url.pathname); if (rel === "/") rel = "/index.html";
    const root = o.staticDir; if (!root) { res.writeHead(404).end("no UI is bundled with this server"); return; }
    const file = normalize(join(root, rel));
    if (!file.startsWith(normalize(root) + sep) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end("not found"); return; }
    res.writeHead(200, {
      "Content-Type": MIME[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws://${host}:${port()} ws://localhost:${port()}; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`,
    }).end(readFileSync(file));
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });
  const port = () => (http.address() as { port: number } | null)?.port ?? 0;
  const hostOk = (req: IncomingMessage, p: number) => { const h = req.headers.host ?? ""; return h === `${host}:${p}` || h === `localhost:${p}`; };
  const originOk = (req: IncomingMessage, p: number) => { const og = req.headers.origin; return og === undefined ? false : og === `http://${host}:${p}` || og === `http://localhost:${p}`; };

  http.on("upgrade", (req, socket, head) => {
    const p = port(); const t = new URL(req.url ?? "/", "http://x").searchParams.get("token") ?? "";
    if (!hostOk(req, p) || !originOk(req, p) || !same(t, o.token)) { socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
  });

  const handlers = o.hub.handlers();
  wss.on("connection", (ws: WebSocket) => {
    const unsub = o.hub.subscribe((method, params) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ jsonrpc: "2.0", method, params })); });
    ws.on("message", async (raw) => { const reply = await dispatch(handlers, raw.toString("utf8")); if (reply && ws.readyState === ws.OPEN) ws.send(JSON.stringify(reply)); });
    ws.on("close", unsub); ws.on("error", unsub);
  });

  await new Promise<void>((res, rej) => { http.once("error", rej); http.listen(o.port ?? 0, host, res); });
  return {
    port: port(), url: `http://${host}:${port()}/`,
    close: () => new Promise<void>((res) => { for (const c of wss.clients) c.terminate(); wss.close(); http.close(() => res()); http.closeAllConnections?.(); }),
  };
}
