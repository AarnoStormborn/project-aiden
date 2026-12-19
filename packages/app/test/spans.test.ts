import { describe, expect, test } from "vitest";
import { textReply, toolReply } from "@aiden/core";
import { buildTimeline, nextError, type Timeline } from "../src/shared/spans.ts";
import type { Rec } from "../src/shared/model.ts";
import { makeEnv, makeHub } from "../../server/test/helpers.ts";

async function run(steps: any[], files: Record<string, string> = {}): Promise<Rec[]> {
  const env = makeEnv(files); const h = makeHub(env, steps); const { sessionId } = await h.call("session.create", { cwd: env.cwd, mode: "full" });
  await h.call("turn.start", { sessionId, input: "go" }); await h.waitFor(() => h.notes.some((n) => n.params?.type === "turn.end"));
  const r = (await h.call("trace.events", { sessionId, expand: true })).events; await h.hub.close(); return r;
}
describe("trace timeline from real records", () => {
  test("one turn span encloses model calls and tools, each with a status and the right counts", async () => {
    const tl = buildTimeline(await run([toolReply([{ name: "read", arguments: { path: "a.txt" } }, { name: "read", arguments: { path: "nope.txt" } }]), textReply("done")], { "a.txt": "x" }));
    const kinds = tl.spans.map((s) => s.kind); expect(kinds.filter((k) => k === "turn")).toHaveLength(1); expect(kinds.filter((k) => k === "llm")).toHaveLength(2); expect(kinds.filter((k) => k === "tool")).toHaveLength(2);
    const tools = tl.spans.filter((s) => s.kind === "tool"); expect(tools.map((s) => s.status)).toEqual(["ok", "error"]); expect(tl.spans.find((s) => s.kind === "turn")).toMatchObject({ status: "ok", detail: "go" });
    expect(tl.spans.filter((s) => s.kind === "llm").every((s) => s.status === "ok" && (s.tokens ?? 0) >= 0)).toBe(true); expect(tl.errors).toHaveLength(1);
    expect(tl.byCall.size).toBe(2); expect([...tl.bySeq.keys()].length).toBe(tl.spans.length);
  });
  test("next error wraps around and returns -1 when there is none", async () => {
    const tl = buildTimeline(await run([toolReply([{ name: "read", arguments: { path: "nope.txt" } }]), textReply("x")])); const e = tl.errors[0]!;
    expect(nextError(tl, -1)).toBe(e); expect(nextError(tl, e)).toBe(e); expect(nextError({ ...tl, errors: [] } as Timeline, 0)).toBe(-1);
  });
  test("a file change is listed with the step that recorded it", async () => {
    const tl = buildTimeline(await run([toolReply([{ name: "write", arguments: { path: "n.txt", content: "1" } }]), textReply("ok")]));
    expect(tl.files).toEqual([{ seq: expect.any(Number), path: "n.txt", op: expect.any(String) }]); expect(tl.spans[tl.bySeq.get(tl.files[0]!.seq)!]).toMatchObject({ kind: "file", detail: "n.txt" });
  });
  test("an unfinished turn and call are drawn to the end of the trace and marked running, never dropped", () => {
    const mk = (seq: number, type: string, data: any): Rec => ({ seq, type, ts: `2026-12-19T10:00:0${seq}Z`, session_id: "s", data });
    const tl = buildTimeline([mk(0, "turn.start", { input: "x" }), mk(1, "tool.start", { callId: "c", name: "bash", args: { command: "sleep 9" } }), mk(5, "notice", { text: "later" })]);
    expect(tl.spans.filter((s) => s.status === "running").map((s) => s.kind)).toEqual(["turn", "tool"]); expect(tl.spans[1]!.durMs).toBe(tl.totalMs - tl.spans[1]!.startMs);
  });
  test("an empty trace gives an empty timeline", () => { expect(buildTimeline([])).toMatchObject({ spans: [], totalMs: 0, errors: [] }); });
  test("ten thousand records build quickly (spike S2 bar: open in under a second)", () => {
    const recs: Rec[] = []; let seq = 0; const t0 = Date.parse("2026-12-19T10:00:00Z");
    recs.push({ seq: seq++, type: "turn.start", ts: new Date(t0).toISOString(), session_id: "s", data: { input: "big" } });
    for (let i = 0; seq < 10_000; i++) { const ts = new Date(t0 + seq * 20).toISOString(); recs.push({ seq: seq++, type: "tool.start", ts, session_id: "s", data: { callId: `c${i}`, name: "bash", args: { command: `echo ${i}` } } }); recs.push({ seq: seq++, type: "tool.end", ts: new Date(t0 + seq * 20).toISOString(), session_id: "s", data: { callId: `c${i}`, durationMs: 15, ...(i % 500 === 0 ? { error: "boom" } : {}) } }); }
    const a = performance.now(); const tl = buildTimeline(recs); const ms = performance.now() - a;
    expect(tl.spans.length).toBeGreaterThan(5000); expect(tl.errors.length).toBe(10); expect(ms, `built in ${ms.toFixed(0)} ms`).toBeLessThan(500); console.log(`[bar] timeline for ${recs.length} records: ${ms.toFixed(0)} ms`);
  });
});
