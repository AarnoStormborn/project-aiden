import { describe, expect, test } from "vitest";
import { textReply, toolReply } from "@aiden/core";
import { applyRecord, cacheHit, durationMs, emptyChat, fromRecords, splitTurn, summarizeCall, toolCount, withPending, type Rec } from "../src/shared/model.ts";
import { splitStable } from "../src/shared/markdown.ts";
import { makeEnv, makeHub } from "../../server/test/helpers.ts";

/** Real records from a real (scripted) session, expanded exactly as the server sends them. */
async function session(steps: any[], o: { mode?: string; files?: Record<string, string> } = {}, decide?: "allow" | "deny") {
  const env = makeEnv(o.files ?? {}); const h = makeHub(env, steps);
  const { sessionId } = await h.call("session.create", { cwd: env.cwd, mode: o.mode ?? "full" });
  await h.call("turn.start", { sessionId, input: "do the thing" });
  if (decide) { await h.waitFor(() => h.notes.some((n) => n.method === "approval.request")); const callId = h.notes.find((n) => n.method === "approval.request")!.params.callId; await h.call("approval.respond", { sessionId, callId, decision: decide }); }
  await h.waitFor(() => h.notes.some((n) => n.params?.type === "turn.end"));
  const records = (await h.call("trace.events", { sessionId, expand: true })).events as Rec[];
  await h.hub.close(); return { records, h, env };
}

describe("chat view model from real records", () => {
  test("a tool-using turn becomes: user input, a work block with the tool, and the final answer", async () => {
    const { records } = await session([toolReply([{ name: "read", arguments: { path: "a.txt" } }]), textReply("It says hello.")], { files: { "a.txt": "hello\n" } });
    const chat = fromRecords(records); const t = chat.turns[0]!;
    expect(chat.turns).toHaveLength(1); expect(t).toMatchObject({ input: "do the thing", status: "done" }); expect(chat.cwd).toMatch(/proj$/);
    const tool = t.items.find((i) => i.kind === "tool")!; expect(tool).toMatchObject({ kind: "tool", name: "read", summary: "a.txt", status: "ok", readOnly: true }); expect((tool as any).output).toContain("hello");
    const { work, final } = splitTurn(t); expect(final?.text).toBe("It says hello."); expect(toolCount(work)).toBe(1);
    expect(t.usage.modelCalls).toBe(2); expect(durationMs(t)).toBeGreaterThanOrEqual(0); expect(chat.model).toBeDefined();
  });
  test("a failing tool is shown as an error with its message; a denied one as denied (not error)", async () => {
    const e = await session([toolReply([{ name: "read", arguments: { path: "missing.txt" } }]), textReply("not there")]);
    expect(e.records && fromRecords(e.records).turns[0]!.items.find((i) => i.kind === "tool")).toMatchObject({ status: "error", error: expect.stringMatching(/missing|no such|not found/i) });
    const d = await session([toolReply([{ name: "write", arguments: { path: "x.txt", content: "1" } }]), textReply("ok")], { mode: "ask" }, "deny");
    const tool = fromRecords(d.records).turns[0]!.items.find((i) => i.kind === "tool") as any; expect(tool.status).toBe("denied"); expect(tool.approval).toMatchObject({ decision: "deny", decidedBy: "user" });
  });
  test("an allowed approval keeps who decided and how long it waited", async () => {
    const a = await session([toolReply([{ name: "write", arguments: { path: "x.txt", content: "1" } }]), textReply("ok")], { mode: "ask" }, "allow");
    const tool = fromRecords(a.records).turns[0]!.items.find((i) => i.kind === "tool") as any; expect(tool).toMatchObject({ status: "ok", approval: { decision: "allow", decidedBy: "user" } }); expect(tool.approval.waitMs).toBeGreaterThanOrEqual(0);
    expect(fromRecords(a.records).turns[0]!.changedFiles).toEqual(["x.txt"]);
  });
  test("applying the same records again, or out of overlap, changes nothing (reconnect safety)", async () => {
    const { records } = await session([textReply("hi")]); const once = fromRecords(records);
    const twice = records.reduce(applyRecord, once); expect(twice).toEqual(once);
    const split = records.slice(0, 5).reduce(applyRecord, emptyChat()); expect(records.slice(3).reduce(applyRecord, split)).toEqual(once);
  });
  test("a turn that ended while a call was running shows it as interrupted, never as still running", () => {
    const mk = (seq: number, type: string, data: any): Rec => ({ seq, type, ts: "2026-12-19T10:00:0" + seq + "Z", session_id: "s", turn_id: "t", data });
    const chat = fromRecords([mk(0, "turn.start", { input: "x" }), mk(1, "tool.start", { callId: "c", name: "bash", args: { command: "sleep 60" } }), mk(2, "turn.end", { status: "interrupted", stopReason: "aborted" })]);
    expect(chat.turns[0]!.items[0]).toMatchObject({ status: "interrupted" }); expect(chat.turns[0]!.status).toBe("interrupted");
  });
  test("unknown record types and marks are tolerated; marks are collected", () => {
    const rec = (seq: number, type: string, data: any): Rec => ({ seq, type, ts: "2026-12-19T10:00:00Z", session_id: "s", data });
    const chat = fromRecords([rec(0, "future.thing", { a: 1 }), rec(1, "turn.start", { input: "x" }), rec(2, "mark", { kind: "thumbs-down", targetSeq: 1, note: "bad" }), rec(3, "snapshot", { tree: "abc" })]);
    expect(chat.turns).toHaveLength(1); expect(chat.marks).toEqual([{ seq: 2, kind: "thumbs-down", targetSeq: 1, note: "bad" }]);
  });
  test("pending approvals mark their call as awaiting", async () => {
    const { records } = await session([toolReply([{ name: "read", arguments: { path: "a.txt" } }]), textReply("x")], { files: { "a.txt": "a" } });
    const chat = fromRecords(records); const id = (chat.turns[0]!.items.find((i) => i.kind === "tool") as any).callId;
    expect(withPending(chat, new Set([id])).turns[0]!.items.find((i) => i.kind === "tool")).toMatchObject({ status: "awaiting" }); expect(withPending(chat, new Set())).toBe(chat);
  });
  test("cache hit is cached input over all input, and zero when nothing was sent", () => {
    expect(cacheHit({ input: 100, output: 5, cacheRead: 300, cacheWrite: 100, costUsd: 0, modelCalls: 1 })).toBeCloseTo(0.6); expect(cacheHit({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, modelCalls: 0 })).toBe(0);
  });
  test("tool summaries show what ran in one line", () => {
    expect(summarizeCall("bash", { command: "npm test\nmore" })).toBe("npm test"); expect(summarizeCall("grep", { pattern: "TODO", path: "src" })).toBe("TODO  in src");
    expect(summarizeCall("edit", { path: "a.ts" })).toBe("a.ts"); expect(summarizeCall("skill", { name: "release", file: "ref/x.md" })).toBe("release / ref/x.md"); expect(summarizeCall("mystery", { a: 1 })).toBe('{"a":1}');
  });
});

describe("streaming markdown commits at block boundaries", () => {
  const stream = (full: string) => Array.from({ length: full.length }, (_, i) => splitStable(full.slice(0, i + 1)));
  test("the stable part only ever grows by whole blocks, so committed text never reflows", () => {
    const full = "# Title\n\nFirst paragraph with `code`.\n\n- one\n- two\n\n```ts\nconst a = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nLast.";
    let prev = ""; for (const s of stream(full)) { expect(s.stable.startsWith(prev), `stable shrank or changed: ${JSON.stringify(prev)} -> ${JSON.stringify(s.stable)}`).toBe(true); expect(s.stable + s.pending).toBe(full.slice(0, (s.stable + s.pending).length)); prev = s.stable; }
  });
  test("an unfinished code fence and an unfinished table are held back whole", () => {
    expect(splitStable("Intro.\n\n```ts\nconst a = 1;\nconst b")).toEqual({ stable: "Intro.\n\n", pending: "```ts\nconst a = 1;\nconst b" });
    expect(splitStable("Intro.\n\n| a | b |\n|---|---|\n| 1 |")).toEqual({ stable: "Intro.\n\n", pending: "| a | b |\n|---|---|\n| 1 |" });
  });
  test("empty and whitespace-only text are all pending, never throw", () => { expect(splitStable("")).toEqual({ stable: "", pending: "" }); expect(splitStable("\n\n")).toEqual({ stable: "", pending: "\n\n" }); });
});
