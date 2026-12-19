// The store against the real server over a real WebSocket (node's WebSocket), with a scripted model: reconnect safety, live deltas, approvals.
import { afterEach, describe, expect, test } from "vitest";
import { ScriptedTransport, textReply, toolReply } from "@aiden/core";
import { serve, type Served } from "@aiden/server";
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WS from "ws";
import { RpcClient, serverUrl } from "../src/renderer/rpc.ts";
import { Store } from "../src/renderer/store.ts";

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const c of closers.splice(0)) await c(); });
const until = async (f: () => boolean, ms = 4000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 15)); } };

async function boot(steps: any[]) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aiden-app-"))); const cwd = join(dir, "proj"); mkdirSync(cwd); writeFileSync(join(cwd, "a.txt"), "hello\n");
  const srv: Served = await serve({ dataDir: join(dir, "data"), port: 0, env: {}, transport: (() => { const tr = new ScriptedTransport(steps); return () => tr; })() }); closers.push(() => srv.close());
  const url = new URL(srv.address); const rpc = new RpcClient(serverUrl({ protocol: "http:", host: url.host, hash: url.hash }), (u) => new WS(u, { origin: `http://${url.host}` }) as unknown as WebSocket); const store = new Store(rpc);
  rpc.connect(); closers.push(() => rpc.close()); await until(() => store.state.connected && store.state.hasKey !== undefined && store.state.projects !== undefined);
  return { store, rpc, cwd, srv };
}

describe("app store over the real server", () => {
  test("a turn arrives live as records and ends with the answer and a refreshed session list", async () => {
    const { store, rpc, cwd } = await boot([toolReply([{ name: "read", arguments: { path: "a.txt" } }]), textReply("It says hello.")]);
    const { sessionId } = await rpc.call("session.create", { cwd }); await store.open(sessionId);
    await rpc.call("turn.start", { sessionId, input: "read it" }); await until(() => store.chatOf(sessionId).turns[0]?.status === "done");
    const t = store.chatOf(sessionId).turns[0]!; expect(t.items.some((i) => i.kind === "tool" && i.status === "ok" && i.output?.includes("hello"))).toBe(true); expect(t.items.at(-1)).toMatchObject({ kind: "text", text: "It says hello." });
    await until(() => store.state.sessions.some((s) => s.id === sessionId && s.status === "done")); expect(store.state.sessions[0]).toMatchObject({ title: "read it", turns: 1 });
  });
  test("a dropped connection loses nothing: after reconnect the store catches up from its last seq without duplicating", async () => {
    const { store, rpc, cwd } = await boot([textReply("one"), textReply("two")]);
    const { sessionId } = await rpc.call("session.create", { cwd }); await store.open(sessionId);
    await rpc.call("turn.start", { sessionId, input: "first" }); await until(() => store.chatOf(sessionId).turns[0]?.status === "done");
    (rpc as any).ws.close(); await until(() => !store.state.connected);
    await until(() => store.state.connected, 6000);
    await rpc.call("turn.start", { sessionId, input: "second" }); await until(() => store.chatOf(sessionId).turns[1]?.status === "done");
    expect(store.chatOf(sessionId).turns.map((t) => t.input)).toEqual(["first", "second"]);
    const fresh = await rpc.call("trace.events", { sessionId, expand: true }); expect(store.chatOf(sessionId).lastSeq).toBe(fresh.events.at(-1).seq);
  });
  test("an approval request appears, can be answered, and disappears; the call shows who decided", async () => {
    const { store, rpc, cwd } = await boot([toolReply([{ name: "write", arguments: { path: "n.txt", content: "x" } }]), textReply("done")]);
    const { sessionId } = await rpc.call("session.create", { cwd, mode: "ask" }); await store.open(sessionId);
    await rpc.call("turn.start", { sessionId, input: "write" }); await until(() => store.state.approvals.length === 1);
    expect(store.state.approvals[0]).toMatchObject({ sessionId, tool: "write", summary: expect.stringContaining("n.txt") });
    await rpc.call("approval.respond", { sessionId, callId: store.state.approvals[0]!.callId, decision: "allow", remember: "once" });
    await until(() => store.chatOf(sessionId).turns[0]?.status === "done"); expect(store.state.approvals).toEqual([]);
    expect(store.chatOf(sessionId).turns[0]!.items.find((i) => i.kind === "tool")).toMatchObject({ status: "ok", approval: { decision: "allow", decidedBy: "user" } });
  });
  test("the server refuses a wrong token", async () => {
    const { srv } = await boot([textReply("x")]); const u = new URL(srv.address);
    const bad = new WS(`ws://${u.host}/?token=wrong`, { origin: `http://${u.host}` }) as unknown as WebSocket; const code = await new Promise<string>((res) => { bad.onopen = () => res("open"); bad.onerror = () => res("refused"); bad.onclose = () => res("refused"); });
    expect(code).toBe("refused");
  });
});
