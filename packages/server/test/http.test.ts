import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { request } from "node:http";
import { describe, expect, test } from "vitest";
import WebSocket from "ws";
import { textReply } from "@aiden/core";
import { serve } from "../src/index.ts";
import { makeEnv } from "./helpers.ts";

async function boot(files = true) {
  const env = makeEnv(); const ui = join(env.root, "ui"); mkdirSync(join(ui, "assets"), { recursive: true });
  writeFileSync(join(ui, "index.html"), "<html>app</html>"); writeFileSync(join(ui, "assets", "a.js"), "1"); writeFileSync(join(env.root, "outside.txt"), "SECRET");
  const { ScriptedTransport } = await import("@aiden/core"); const t = new ScriptedTransport([textReply("hi")]);
  const s = await serve({ dataDir: env.dataDir, staticDir: files ? ui : undefined as never, port: 0, transport: () => t, env: {} });
  return { env, s, t };
}
const get = (port: number, path: string, headers: Record<string, string> = {}) => new Promise<{ status: number; body: string; headers: any }>((res) => {
  const r = request({ host: "127.0.0.1", port, path, headers, method: "GET" }, (m) => { let b = ""; m.on("data", (d) => (b += d)); m.on("end", () => res({ status: m.statusCode!, body: b, headers: m.headers })); }); r.end();
});
const open = (url: string, origin?: string, headers: Record<string, string> = {}) => new Promise<{ ws?: WebSocket | undefined; status?: number | undefined }>((res) => {
  const ws = new WebSocket(url, { ...(origin ? { origin } : {}), headers });
  ws.on("open", () => res({ ws })); ws.on("unexpected-response", (_r, m) => res({ status: m.statusCode })); ws.on("error", () => res({}));
});
const rpc = (ws: WebSocket, method: string, params: unknown = {}, id = 1) => new Promise<any>((res) => { const h = (d: Buffer) => { const m = JSON.parse(d.toString()); if (m.id === id) { ws.off("message", h); res(m); } }; ws.on("message", h); ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params })); });

describe("loopback server security", () => {
  test("a good token and origin connect and can call methods; notifications arrive", async () => {
    const { s, env } = await boot(); const { ws } = await open(`ws://127.0.0.1:${s.port}/?token=${s.token}`, `http://127.0.0.1:${s.port}`);
    expect(ws).toBeDefined(); const notes: string[] = []; ws!.on("message", (d) => { const m = JSON.parse(d.toString()); if (m.method) notes.push(m.method); });
    expect((await rpc(ws!, "hello")).result).toMatchObject({ protocol: 1, hasKey: true });
    const { result } = await rpc(ws!, "session.create", { cwd: env.cwd }, 2); await rpc(ws!, "turn.start", { sessionId: result.sessionId, input: "hi" }, 3);
    await new Promise((r) => setTimeout(r, 300)); expect(notes).toEqual(expect.arrayContaining(["state", "event", "delta"])); ws!.close(); await s.close();
  });
  test("no token, a wrong token, a foreign origin, no origin and a rebinding host are all refused", async () => {
    const { s } = await boot(); const p = s.port;
    expect((await open(`ws://127.0.0.1:${p}/`, `http://127.0.0.1:${p}`)).status).toBe(403);
    expect((await open(`ws://127.0.0.1:${p}/?token=wrong`, `http://127.0.0.1:${p}`)).status).toBe(403);
    expect((await open(`ws://127.0.0.1:${p}/?token=${s.token}`, "https://evil.example")).status).toBe(403);
    expect((await open(`ws://127.0.0.1:${p}/?token=${s.token}`)).status).toBe(403); // a browser always sends Origin; a missing one is not a page of ours
    expect((await open(`ws://127.0.0.1:${p}/?token=${s.token}`, `http://127.0.0.1:${p}`, { Host: `evil.example:${p}` })).status).toBe(403);
    await s.close();
  });
  test("static files are served with a strict content security policy; traversal and unknown paths are 404; a bad host is refused", async () => {
    const { s } = await boot(); const p = s.port;
    const idx = await get(p, "/", { Host: `127.0.0.1:${p}` }); expect(idx).toMatchObject({ status: 200, body: "<html>app</html>" });
    expect(idx.headers["content-security-policy"]).toMatch(/default-src 'self'.*script-src 'self'.*frame-ancestors 'none'/); expect(idx.headers["x-content-type-options"]).toBe("nosniff");
    expect((await get(p, "/assets/a.js")).headers["content-type"]).toMatch(/javascript/);
    for (const bad of ["/../outside.txt", "/%2e%2e/outside.txt", "/assets/../../outside.txt", "/nope.html"]) expect((await get(p, bad)).status, bad).toBe(404);
    expect((await get(p, "/", { Host: `evil.example:${p}` })).status).toBe(421); await s.close();
  });
  test("malformed JSON, wrong versions and unknown methods return JSON-RPC errors, not a dropped connection", async () => {
    const { s } = await boot(); const { ws } = await open(`ws://127.0.0.1:${s.port}/?token=${s.token}`, `http://127.0.0.1:${s.port}`);
    const raw = (txt: string) => new Promise<any>((res) => { ws!.once("message", (d) => res(JSON.parse(d.toString()))); ws!.send(txt); });
    expect((await raw("{nope")).error.code).toBe(-32700); expect((await raw(JSON.stringify({ id: 1, method: "hello" }))).error.code).toBe(-32600);
    expect((await rpc(ws!, "no.such")).error.code).toBe(-32601); expect((await rpc(ws!, "turn.start", { sessionId: 1 })).error.code).toBe(-32602);
    expect((await rpc(ws!, "hello", {}, 9)).result.protocol).toBe(1); ws!.close(); await s.close();
  });
  test("the address carries the token in the fragment only, and the server binds to loopback", async () => {
    const { s } = await boot(); expect(s.address).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/#token=[\w-]{20,}$/); expect(s.url).not.toContain("token"); await s.close();
  });
});
