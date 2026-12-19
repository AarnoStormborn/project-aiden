import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { Session, ScriptedTransport, textReply, toolReply, errorReply, withUsage, readRecords, rebuild, BUILTIN_TOOLS, type ToolDef, type SessionEvent, newId } from "../src/index.ts";
import { assertValidTrace, makeEnv, makeSession, sessionRecords, types } from "./helpers.ts";
import type { AssistantMessage } from "@earendil-works/pi-ai";

const toolResults = (s: Session) => s.messages.filter((m) => m.role === "toolResult") as Extract<Session["messages"][number], { role: "toolResult" }>[];
const resultText = (r: { content: { type: string; text?: string }[] }) => r.content.map((c) => c.text ?? "").join("");
const dataOf = (s: Session, type: string) => sessionRecords(s).filter((r) => r.type === type).map((r) => r.data as Record<string, any>);

describe("a plain turn", () => {
  test("records the turn in the expected order and the trace passes the frozen schema", async () => {
    const env = makeEnv(); const { s } = makeSession(env, [textReply("hello")]);
    const r = await s.send("hi");
    expect(r).toMatchObject({ status: "done", text: "hello", modelCalls: 1, toolCalls: 0 });
    expect(types(s)).toEqual(["session.start", "context.set", "turn.start", "llm.start", "llm.end", "turn.end"].flatMap((t) => (t === "turn.start" ? ["turn.start", "snapshot"] : t === "turn.end" ? ["snapshot", "turn.end"] : [t])));
    assertValidTrace(s.writer.file);
  });
  test("streams deltas to the client as they arrive", async () => {
    const env = makeEnv(); const events: SessionEvent[] = [];
    const { s } = makeSession(env, [toolReply([{ name: "glob", arguments: { pattern: "*" } }], "thinking aloud"), textReply("done")], { onEvent: (e) => events.push(e) });
    await s.send("go");
    expect(events.filter((e) => e.kind === "delta").map((e) => (e as { delta: string }).delta)).toContain("thinking aloud");
    expect(events.filter((e) => e.kind === "record").length).toBe(sessionRecords(s).length);
  });
  test("the model sees the system prompt, tool schemas and the user message", async () => {
    const env = makeEnv(); const { s, transport } = makeSession(env, [textReply("ok")]);
    await s.send("question");
    const req = transport.requests[0]!;
    expect(req.system).toContain("You are Aiden"); expect(req.tools.map((t) => t.name).sort()).toEqual(["bash", "edit", "glob", "grep", "read", "web_fetch", "write"]);
    expect(req.messages[0]).toMatchObject({ role: "user", content: "question" });
  });
  test("tool parameter schemas are valid JSON Schema objects", async () => {
    const env = makeEnv(); const { s, transport } = makeSession(env, [textReply("ok")]); await s.send("x");
    for (const t of transport.requests[0]!.tools) expect((t.parameters as { type: string }).type).toBe("object");
  });
});

describe("tools in the loop", () => {
  test("a tool call runs, its result goes back to the model, and file changes carry before/after blobs", async () => {
    const env = makeEnv();
    const { s, transport } = makeSession(env, [toolReply([{ id: "c1", name: "write", arguments: { path: "a.txt", content: "hi\n" } }]), textReply("created")]);
    const r = await s.send("make a file");
    expect(r.status).toBe("done"); expect(readFileSync(join(env.cwd, "a.txt"), "utf8")).toBe("hi\n");
    const second = transport.requests[1]!.messages; expect(second.map((m) => m.role)).toEqual(["user", "assistant", "toolResult"]);
    const fc = dataOf(s, "file.change")[0]!; expect(fc).toMatchObject({ path: "a.txt", op: "create" }); expect(s.writer.blobs.getText(fc.afterRef)).toBe("hi\n");
    assertValidTrace(s.writer.file);
  });
  test("every tool.start has one tool.end, and every tool call in the conversation has a result", async () => {
    const env = makeEnv({ "a.txt": "x" });
    const { s } = makeSession(env, [toolReply([{ id: "1", name: "read", arguments: { path: "a.txt" } }, { id: "2", name: "glob", arguments: { pattern: "*" } }, { id: "3", name: "nope", arguments: {} }]), textReply("ok")]);
    await s.send("go");
    const starts = dataOf(s, "tool.start").map((d) => d.callId).sort(), ends = dataOf(s, "tool.end").map((d) => d.callId).sort();
    expect(ends).toEqual(["1", "2", "3"]); expect(starts).toEqual(["1", "2", "3"]); // a refused or unknown call still gets a start, so a client can show it (found while building the chat view)
    expect(toolResults(s).map((m) => m.toolCallId)).toEqual(["1", "2", "3"]);
  });
  test("an unknown tool and bad arguments come back as error results the model can read", async () => {
    const env = makeEnv();
    const { s } = makeSession(env, [toolReply([{ id: "1", name: "teleport", arguments: {} }, { id: "2", name: "read", arguments: { path: 5 } }]), textReply("ok")]);
    expect((await s.send("go")).status).toBe("done");
    const [a, b] = toolResults(s); expect(resultText(a!)).toMatch(/Unknown tool "teleport".*Available tools: read/); expect(resultText(b!)).toMatch(/Invalid arguments for read: path/);
  });
  test("arguments that were not valid JSON are reported with the model's own text", async () => {
    const env = makeEnv(); const bad = toolReply([{ id: "1", name: "read", arguments: {} }]); (bad.content[0] as { argumentsError?: string }).argumentsError = "Unexpected end of JSON: {\"path\":";
    const { s } = makeSession(env, [bad, textReply("ok")]); await s.send("go");
    expect(resultText(toolResults(s)[0]!)).toMatch(/not valid JSON.*Unexpected end/);
  });
  test("a tool that throws is turned into an error result instead of crashing the turn", async () => {
    const boom: ToolDef<{}> = { name: "boom", description: "", schema: z.object({}), effect: "read", readOnly: true, access: () => ({ reads: [], writes: [] }), summary: () => "boom", run: async () => { throw new Error("kaput"); } };
    const env = makeEnv(); const { s } = makeSession(env, [toolReply([{ name: "boom", arguments: {} }]), textReply("ok")], { tools: [boom] });
    expect((await s.send("go")).status).toBe("done"); expect(resultText(toolResults(s)[0]!)).toMatch(/Tool failed: kaput/);
  });
  test("read-only calls run in parallel but their results are recorded in call order", async () => {
    const log: string[] = [];
    const slow = (name: string, ms: number): ToolDef<{}> => ({ name, description: "", schema: z.object({}), effect: "read", readOnly: true, access: () => ({ reads: [], writes: [] }), summary: () => name,
      run: async () => { log.push(`${name}:start`); await new Promise((r) => setTimeout(r, ms)); log.push(`${name}:end`); return { content: [{ type: "text", text: name }], isError: false }; } });
    const env = makeEnv(); const { s } = makeSession(env, [toolReply([{ id: "a", name: "slow", arguments: {} }, { id: "b", name: "fast", arguments: {} }]), textReply("ok")], { tools: [slow("slow", 120), slow("fast", 10)] });
    await s.send("go");
    expect(log).toEqual(["slow:start", "fast:start", "fast:end", "slow:end"]); // concurrent
    expect(dataOf(s, "tool.end").map((d) => d.callId)).toEqual(["a", "b"]); // recorded in call order
    expect(toolResults(s).map((m) => m.toolCallId)).toEqual(["a", "b"]);
  });
  test("a write call between two reads is never run in parallel with them", async () => {
    const log: string[] = [];
    const mk = (name: string, ro: boolean): ToolDef<{}> => ({ name, description: "", schema: z.object({}), effect: ro ? "read" : "write", readOnly: ro, access: () => ({ reads: [], writes: [] }), summary: () => name,
      run: async () => { log.push(name + ":start"); await new Promise((r) => setTimeout(r, 20)); log.push(name + ":end"); return { content: [{ type: "text", text: name }], isError: false }; } });
    const env = makeEnv(); const { s } = makeSession(env, [toolReply([{ name: "r1", arguments: {} }, { name: "w", arguments: {} }, { name: "r2", arguments: {} }]), textReply("ok")], { tools: [mk("r1", true), mk("w", false), mk("r2", true)] });
    await s.send("go"); expect(log).toEqual(["r1:start", "r1:end", "w:start", "w:end", "r2:start", "r2:end"]);
  });
  test("a workspace snapshot is taken before a file-changing batch and at turn end", async () => {
    const env = makeEnv({ "a.txt": "1" });
    const { s } = makeSession(env, [toolReply([{ name: "bash", arguments: { command: "echo 2 > a.txt" } }]), textReply("ok")]);
    await s.send("go");
    const snaps = dataOf(s, "snapshot").map((d) => d.tree); expect(snaps.length).toBe(3); expect(snaps[0]).toBe(snaps[1]); expect(snaps[2]).not.toBe(snaps[0]);
  });
});

describe("permissions in the loop", () => {
  const write = (path: string) => toolReply([{ id: "w", name: "write", arguments: { path, content: "x" } }]);
  test("a run with nobody to ask is denied, and the denial is logged", async () => {
    const env = makeEnv(); const { s } = makeSession(env, [write("a.txt"), textReply("ok")], { mode: "ask" });
    await s.send("go"); expect(existsSync(join(env.cwd, "a.txt"))).toBe(false);
    expect(resultText(toolResults(s)[0]!)).toMatch(/no one is available to ask/); expect(dataOf(s, "approval")[0]).toMatchObject({ decision: "deny", decidedBy: "no-one-to-ask" });
  });
  test("when the user approves, the call runs and the approval records who decided and how long they waited", async () => {
    const env = makeEnv(); const asked: string[] = [];
    const { s } = makeSession(env, [write("a.txt"), textReply("ok")], { mode: "ask", approver: async (r) => { asked.push(r.summary); await new Promise((x) => setTimeout(x, 20)); return { decision: "allow" }; } });
    await s.send("go"); expect(existsSync(join(env.cwd, "a.txt"))).toBe(true); expect(asked).toEqual(["write a.txt"]);
    const a = dataOf(s, "approval")[0]!; expect(a).toMatchObject({ decision: "allow", decidedBy: "user" }); expect(a.waitMs).toBeGreaterThanOrEqual(15);
  });
  test("when the user declines, the model is told not to retry and nothing is written", async () => {
    const env = makeEnv(); const { s } = makeSession(env, [write("a.txt"), textReply("ok")], { mode: "ask", approver: async () => ({ decision: "deny" }) });
    await s.send("go"); expect(existsSync(join(env.cwd, "a.txt"))).toBe(false); expect(resultText(toolResults(s)[0]!)).toMatch(/user declined.*Do not retry/);
  });
  test("remembering for the session asks once for the same exact command", async () => {
    const env = makeEnv(); let asks = 0;
    const call = () => toolReply([{ name: "bash", arguments: { command: "git commit --allow-empty -m x" } }]);
    const { s } = makeSession(env, [call(), call(), textReply("ok")], { approver: async () => { asks++; return { decision: "allow", remember: "session" }; } });
    await s.send("go"); expect(asks).toBe(1); expect(dataOf(s, "approval").map((d) => d.decision)).toEqual(["allow", "allow"]);
  });
  test("deny rules hold even in full mode and with an approver that would say yes", async () => {
    const env = makeEnv();
    const { s } = makeSession(env, [write(".git/config"), textReply("ok")], { mode: "full", approver: async () => ({ decision: "allow" }) });
    await s.send("go"); expect(resultText(toolResults(s)[0]!)).toMatch(/Denied \(git-dir-write\)/);
  });
  test("reading a credential folder is denied in workspace mode", async () => {
    const env = makeEnv(); mkdirSync(join(env.home, ".ssh")); writeFileSync(join(env.home, ".ssh", "id"), "private");
    const { s } = makeSession(env, [toolReply([{ name: "read", arguments: { path: join(env.home, ".ssh", "id") } }]), textReply("ok")]);
    await s.send("go"); expect(resultText(toolResults(s)[0]!)).toMatch(/Denied \(protected-read\)/);
  });
  test("the approval wait does not count against the time limit", async () => {
    const env = makeEnv();
    const { s } = makeSession(env, [write("a.txt"), textReply("ok")], { mode: "ask", limits: { maxTurnMs: 700 }, approver: async () => { await new Promise((r) => setTimeout(r, 1000)); return { decision: "allow" }; } });
    expect((await s.send("go")).status).toBe("done");
  });
});

describe("model errors and retries", () => {
  test("an overloaded response is retried, each attempt is its own llm.start, and the error is recorded", async () => {
    const env = makeEnv(); const sleeps: number[] = [];
    const { s } = makeSession(env, [errorReply('529 {"error":"overloaded"}'), textReply("ok")], { sleep: async (ms) => { sleeps.push(ms); } });
    expect((await s.send("go")).status).toBe("done");
    expect(types(s).filter((t) => t.startsWith("llm"))).toEqual(["llm.start", "llm.error", "llm.start", "llm.end"]);
    expect(dataOf(s, "llm.start").map((d) => d.attempt)).toEqual([1, 2]); expect(dataOf(s, "llm.error")[0]).toMatchObject({ class: "overloaded", status: 529, willRetry: true, retryDelayMs: 500 }); expect(sleeps).toEqual([500]);
  });
  test("backoff doubles and is capped", async () => {
    const env = makeEnv(); const sleeps: number[] = [];
    const { s } = makeSession(env, [errorReply("503 x"), errorReply("503 x"), errorReply("503 x"), textReply("ok")], { sleep: async (ms) => { sleeps.push(ms); }, limits: { maxAttempts: 6 } });
    await s.send("go"); expect(sleeps).toEqual([500, 1000, 2000]);
  });
  test("a rejected request (400) is not retried and the turn ends with the error", async () => {
    const env = makeEnv(); const { s, transport } = makeSession(env, [errorReply('400 {"error":"bad"}'), textReply("never")]);
    const r = await s.send("go"); expect(r.status).toBe("error"); expect(r.message).toMatch(/bad_request 400/); expect(transport.remaining).toBe(1);
  });
  test("an auth failure is not retried", async () => {
    const env = makeEnv(); const { s } = makeSession(env, [errorReply("401 invalid x-api-key")]); expect((await s.send("go")).message).toMatch(/auth 401/);
  });
  test("retries stop after maxAttempts and the last error is reported", async () => {
    const env = makeEnv(); const { s, transport } = makeSession(env, [errorReply("529 a"), errorReply("529 b"), errorReply("529 c"), errorReply("529 d"), textReply("never")]);
    const r = await s.send("go"); expect(r.status).toBe("error"); expect(transport.remaining).toBe(1); expect(dataOf(s, "llm.error").map((d) => d.willRetry)).toEqual([true, true, true, false]);
  });
  test("a stream cut mid tool call is retried and the partial output is kept in the trace but never run", async () => {
    const env = makeEnv(); const partial: AssistantMessage["content"] = [{ type: "toolCall", id: "p", name: "write", arguments: {} }];
    const { s } = makeSession(env, [errorReply("terminated: other side closed", partial), textReply("ok")]);
    await s.send("go"); const e = dataOf(s, "llm.error")[0]!; expect(e).toMatchObject({ class: "network", willRetry: true }); expect(s.writer.blobs.getJson<any>(e.partialRef).content[0].name).toBe("write");
    expect(dataOf(s, "tool.start")).toHaveLength(0);
  });
  test("a transport that throws is handled like an error reply", async () => {
    const env = makeEnv(); const { s } = makeSession(env, [() => { throw new Error("fetch failed"); }, textReply("ok")]);
    expect((await s.send("go")).status).toBe("done");
  });
  test("output hitting the token limit with tool calls drops the calls, tells the model, and continues", async () => {
    const env = makeEnv(); const cut = toolReply([{ id: "c", name: "write", arguments: { path: "big.txt", content: "partial" } }]); cut.stopReason = "length";
    const { s, transport } = makeSession(env, [cut, textReply("ok")]);
    await s.send("go"); expect(existsSync(join(env.cwd, "big.txt"))).toBe(false);
    expect(resultText(toolResults(s)[0]!)).toMatch(/cut off at the output token limit/); expect(dataOf(s, "notice")[0]!.text).toMatch(/1 tool call\(s\) were dropped/); expect(transport.requests).toHaveLength(2);
  });
});

describe("limits and failure loops", () => {
  test("the same failing call warns at 3 and ends the turn at 5", async () => {
    const env = makeEnv(); const bad = () => toolReply([{ name: "read", arguments: { path: "missing.txt" } }]);
    const { s } = makeSession(env, [bad(), bad(), bad(), bad(), bad(), textReply("never")]);
    const r = await s.send("go"); expect(r.status).toBe("error"); expect(r.message).toMatch(/failed 5 times in a row/);
    const rs = toolResults(s); expect(resultText(rs[2]!)).toMatch(/failed 3 times in a row/); expect(resultText(rs[1]!)).not.toMatch(/times in a row/); expect(rs).toHaveLength(5);
    expect(dataOf(s, "notice").map((d) => d.why)).toEqual(["repeated-failure-warning", "repeated-failure"]);
  });
  test("a different call or a success in between resets the count", async () => {
    const env = makeEnv({ "a.txt": "x" }); const bad = () => toolReply([{ name: "read", arguments: { path: "missing.txt" } }]); const good = () => toolReply([{ name: "read", arguments: { path: "a.txt" } }]);
    const { s } = makeSession(env, [bad(), bad(), good(), bad(), bad(), textReply("ok")]); expect((await s.send("go")).status).toBe("done");
  });
  test("the cost limit ends the turn with an explicit message and a notice", async () => {
    const env = makeEnv(); const step = () => withUsage(toolReply([{ name: "glob", arguments: { pattern: "*" } }]), { cost: 3 });
    const { s } = makeSession(env, [step(), step(), step(), textReply("never")], { limits: { maxCostUsd: 5 } });
    const r = await s.send("go"); expect(r.status).toBe("limit"); expect(r.message).toMatch(/cost limit \(\$5\.00; spent \$6\.0000\)/); expect(r.modelCalls).toBe(2); expect(dataOf(s, "notice")[0]!.why).toBe("limit");
  });
  test("the time limit ends the turn with an explicit message", async () => {
    const env = makeEnv(); const slow = async () => { await new Promise((r) => setTimeout(r, 120)); return toolReply([{ name: "glob", arguments: { pattern: "*" } }]); };
    const { s } = makeSession(env, [slow, slow, textReply("never")], { limits: { maxTurnMs: 100 } });
    const r = await s.send("go"); expect(r.status).toBe("limit"); expect(r.message).toMatch(/time limit/);
  });
  test("a context over 90% full stops the turn and says compaction is not implemented", async () => {
    const env = makeEnv(); const { s } = makeSession(env, [withUsage(toolReply([{ name: "glob", arguments: { pattern: "*" } }]), { input: 950, output: 10 }), textReply("never")], { contextWindow: 1000 });
    const r = await s.send("go"); expect(r.status).toBe("limit"); expect(r.message).toMatch(/context is 96% full.*Compaction is not implemented/);
  });
  test("usage and cost are recorded with the price version", async () => {
    const env = makeEnv(); const { s } = makeSession(env, [withUsage(textReply("ok"), { input: 10, output: 5, cost: 0.001 })]); await s.send("go");
    const e = dataOf(s, "llm.end")[0]!; expect(e.usage).toMatchObject({ input: 10, output: 5 }); expect(e.cost).toMatchObject({ total: 0.001, priceVersion: "pi-ai-1.10.0-catalog", fromProvider: false }); expect(s.costUsd).toBeCloseTo(0.001);
  });
});

describe("interrupt, steer and queue", () => {
  test("interrupting during a model call ends the turn as interrupted with a valid trace and conversation", async () => {
    const env = makeEnv();
    const hang = (req: { signal?: AbortSignal }) => new Promise<AssistantMessage>((res) => req.signal!.addEventListener("abort", () => res({ ...textReply(""), stopReason: "aborted" } as AssistantMessage)));
    const { s } = makeSession(env, [hang as never]); const p = s.send("go"); setTimeout(() => s.interrupt(), 50);
    const r = await p; expect(r.status).toBe("interrupted"); expect(types(s).at(-1)).toBe("turn.end"); assertValidTrace(s.writer.file); expect(s.isBusy).toBe(false);
  });
  test("interrupting a running command kills it and every call in the conversation still gets a result", async () => {
    const env = makeEnv(); const marker = join(env.root, "marker");
    const { s } = makeSession(env, [toolReply([{ id: "1", name: "bash", arguments: { command: `sleep 30; touch ${marker}` } }, { id: "2", name: "glob", arguments: { pattern: "*" } }]), textReply("never")], { mode: "full" });
    const p = s.send("go"); setTimeout(() => s.interrupt(), 400); const r = await p;
    expect(r.status).toBe("interrupted"); expect(toolResults(s).map((m) => m.toolCallId)).toEqual(["1", "2"]); expect(resultText(toolResults(s)[0]!)).toMatch(/interrupted/); expect(existsSync(marker)).toBe(false);
  });
  test("input typed while busy is queued and runs after the turn, in order", async () => {
    const env = makeEnv(); const { s } = makeSession(env, [async () => { await new Promise((r) => setTimeout(r, 50)); return textReply("first"); }, textReply("second")]);
    const p = s.send("one"); await new Promise((r) => setTimeout(r, 10)); const queued = await s.send("two");
    expect(queued.message).toBe("queued"); const r = await p; expect(r.text).toBe("second");
    expect(dataOf(s, "turn.start").map((d) => d.input)).toEqual(["one", "two"]);
  });
  test("steering injects a user message before the next model call of the running turn", async () => {
    const env = makeEnv(); let steered = false;
    const { s, transport } = makeSession(env, [async () => { if (!steered) { steered = true; s.steer("actually use tabs"); } return toolReply([{ name: "glob", arguments: { pattern: "*" } }]); }, textReply("ok")]);
    await s.send("go"); const last = transport.requests[1]!.messages; expect(last.at(-1)).toMatchObject({ role: "user", content: "actually use tabs" });
    expect(dataOf(s, "command")[0]!.detail.steer).toBe("actually use tabs");
  });
  test("an interrupt clears queued input", async () => {
    const env = makeEnv(); const hang = (req: { signal?: AbortSignal }) => new Promise<AssistantMessage>((res) => req.signal!.addEventListener("abort", () => res({ ...textReply(""), stopReason: "aborted" } as AssistantMessage)));
    const { s, transport } = makeSession(env, [hang as never, textReply("never")]); const p = s.send("go"); await new Promise((r) => setTimeout(r, 20)); await s.send("later"); s.interrupt(); await p;
    expect(s.pendingQueue).toHaveLength(0); expect(transport.remaining).toBe(1);
  });
});

describe("context: AGENTS.md and secrets", () => {
  test("AGENTS.md files are loaded outermost first, nearer ones later, and recorded with hashes", async () => {
    const env = makeEnv({ "AGENTS.md": "ROOT RULES", "pkg/AGENTS.md": "PKG RULES" }); writeFileSync(join(env.dataDir, "AGENTS.md"), "GLOBAL RULES");
    const { s, transport } = makeSession({ ...env, cwd: join(env.cwd, "pkg") }, [textReply("ok")]); await s.send("go");
    const sys = transport.requests[0]!.system; expect(sys.indexOf("GLOBAL RULES")).toBeLessThan(sys.indexOf("ROOT RULES")); expect(sys.indexOf("ROOT RULES")).toBeLessThan(sys.indexOf("PKG RULES"));
    const cs = dataOf(s, "context.set")[0]!; expect(cs.sections.map((x: any) => x.id)).toEqual(expect.arrayContaining([expect.stringContaining("AGENTS.md")])); expect(s.writer.blobs.getText(cs.systemRef)).toContain("PKG RULES");
  });
  test("an oversized AGENTS.md is cut and the prompt says so", async () => {
    const env = makeEnv({ "AGENTS.md": "x".repeat(40_000) }); const { s, transport } = makeSession(env, [textReply("ok")]); await s.send("go");
    expect(transport.requests[0]!.system).toMatch(/cut to the first 32768 characters of 40000/); expect(dataOf(s, "context.set")[0]!.sections.some((x: any) => x.truncated)).toBe(true);
  });
  test("context.set is written again only when the prompt or tools change", async () => {
    const env = makeEnv({ "AGENTS.md": "v1" }); const { s } = makeSession(env, [textReply("a"), textReply("b"), textReply("c")]);
    await s.send("1"); await s.send("2"); expect(dataOf(s, "context.set")).toHaveLength(1);
    writeFileSync(join(env.cwd, "AGENTS.md"), "v2"); await s.send("3"); expect(dataOf(s, "context.set")).toHaveLength(2);
  });
  test("a secret the model or a tool echoes is redacted in the trace but the live conversation keeps it", async () => {
    const key = "sk-ant-api03-LIVEKEYLIVEKEYLIVEKEY01"; const env = makeEnv({ "notes.txt": `key=${key}\n` });
    const { s } = makeSession(env, [toolReply([{ name: "read", arguments: { path: "notes.txt" } }]), textReply(`I saw ${key}`)]); await s.send("go");
    const onDisk = readFileSync(s.writer.file, "utf8") + JSON.stringify([...Object.values(s.messages)].length);
    expect(onDisk).not.toContain(key); expect(JSON.stringify(s.messages)).toContain(key);
    for (const d of dataOf(s, "tool.end")) expect(s.writer.blobs.getText(d.renderedRef)).not.toContain(key);
  });
});

describe("resume and replay", () => {
  const script = () => [
    toolReply([{ id: "w1", name: "write", arguments: { path: "src/sum.mjs", content: "export const sum = (a, b) => a + b;\n" } }]),
    toolReply([{ id: "w2", name: "write", arguments: { path: "test.mjs", content: "import { sum } from './src/sum.mjs';\nif (sum(2, 3) !== 5) { console.log('FAIL'); process.exit(1); }\nconsole.log('PASS');\n" } }]),
    toolReply([{ id: "b1", name: "bash", arguments: { command: "node test.mjs" } }]), textReply("built and tested"),
    toolReply([{ id: "r1", name: "read", arguments: { path: "src/sum.mjs" } }]),
    toolReply([{ id: "e1", name: "edit", arguments: { path: "src/sum.mjs", old_text: "a + b", new_text: "b + a" } }]),
    toolReply([{ id: "b2", name: "bash", arguments: { command: "node test.mjs" } }]), textReply("refactored"),
  ];
  const tree = (cwd: string) => ["src/sum.mjs", "test.mjs"].map((f) => readFileSync(join(cwd, f), "utf8"));

  test("a scripted multi-turn build replays exactly: the rebuilt conversation equals the live one and the recorded run reproduces the files", async () => {
    const env = makeEnv(); const { s } = makeSession(env, script(), { mode: "full" });
    await s.send("build a sum module with a test"); await s.send("now refactor and re-test");
    expect(toolResults(s).filter((r) => r.isError)).toHaveLength(0);
    const records = readRecords(s.writer.file);
    expect(rebuild(records, s.writer.blobs).messages).toEqual(JSON.parse(JSON.stringify(s.messages)));
    // Re-run: a fresh project, driven only by what the trace recorded the model said.
    const env2 = makeEnv(); const replayT = new ScriptedTransport(rebuild(records, s.writer.blobs).llmOutputs);
    const s2 = makeSession(env2, replayT, { mode: "full" }).s;
    for (const input of records.filter((r) => r.type === "turn.start").map((r) => (r.data as { input: string }).input)) await s2.send(input);
    expect(tree(env2.cwd)).toEqual(tree(env.cwd)); expect(replayT.remaining).toBe(0);
    expect(toolResults(s2).map((r) => resultText(r))).toEqual(toolResults(s).map((r) => resultText(r)));
  }, 60_000);

  test("a finished session resumes with its full history, and the next turn builds on it", async () => {
    const env = makeEnv(); const a = makeSession(env, [textReply("A1")]); await a.s.send("first");
    const t = new ScriptedTransport([textReply("A2")]);
    const s2 = Session.resume({ dataDir: env.dataDir, cwd: env.cwd, home: env.home, transport: t, sleep: async () => {} }, a.s.id);
    expect(s2.messages.map((m) => m.role)).toEqual(["user", "assistant"]); await s2.send("second");
    expect(t.requests[0]!.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]); assertValidTrace(s2.writer.file);
  });
  test("resuming a session that does not exist is a clear error", () => {
    const env = makeEnv(); expect(() => Session.resume({ dataDir: env.dataDir, cwd: env.cwd, transport: new ScriptedTransport([]) }, "nope")).toThrow(/no session nope/);
  });
  test("a trace cut right after a tool.start resumes with that call marked interrupted and never re-run", async () => {
    const env = makeEnv(); const counter = join(env.root, "count");
    const a = makeSession(env, [toolReply([{ id: "c1", name: "bash", arguments: { command: `echo x >> ${counter}` } }]), textReply("ok")], { mode: "full" }); await a.s.send("go");
    const lines = readFileSync(a.s.writer.file, "utf8").split("\n").filter(Boolean); const cut = lines.findIndex((l) => JSON.parse(l).type === "tool.end");
    writeFileSync(a.s.writer.file, lines.slice(0, cut).join("\n") + "\n" + lines[cut]!.slice(0, 20)); // killed mid-write after tool.start
    const t = new ScriptedTransport([textReply("continuing")]);
    const s2 = Session.resume({ dataDir: env.dataDir, cwd: env.cwd, home: env.home, transport: t, mode: "full" }, a.s.id);
    const fixed = readRecords(s2.writer.file); const end = fixed.find((r) => r.type === "tool.end")!; expect(end.data).toMatchObject({ callId: "c1", error: "interrupted, outcome unknown" });
    expect(fixed.at(-1)!.type).toBe("turn.end"); expect((fixed.at(-1)!.data as any).status).toBe("interrupted");
    expect(readFileSync(counter, "utf8")).toBe("x\n"); // not re-run
    expect(resultText(toolResults(s2)[0]!)).toMatch(/outcome is unknown.*not re-run/);
    await s2.send("carry on"); expect(t.requests[0]!.messages.map((m) => m.role)).toEqual(["user", "assistant", "toolResult", "user"]); assertValidTrace(s2.writer.file);
    expect(readFileSync(counter, "utf8")).toBe("x\n");
  });
  test("an llm.start with no end (killed mid-stream) is closed with an error record on resume", async () => {
    const env = makeEnv(); const a = makeSession(env, [textReply("hello")]); await a.s.send("go");
    const lines = readFileSync(a.s.writer.file, "utf8").split("\n").filter(Boolean); const i = lines.findIndex((l) => JSON.parse(l).type === "llm.end");
    writeFileSync(a.s.writer.file, lines.slice(0, i).join("\n") + "\n");
    const s2 = Session.resume({ dataDir: env.dataDir, cwd: env.cwd, home: env.home, transport: new ScriptedTransport([]) }, a.s.id);
    const recs = readRecords(s2.writer.file); expect(recs.map((r) => r.type).slice(-2)).toEqual(["llm.error", "turn.end"]); expect(s2.messages.map((m) => m.role)).toEqual(["user"]);
  });
  test("two sessions in one data directory never share a trace file", async () => {
    const env = makeEnv(); const a = makeSession(env, [textReply("a")]), b = makeSession(env, [textReply("b")]); await a.s.send("x"); await b.s.send("y");
    expect(a.s.writer.file).not.toBe(b.s.writer.file); expect(newId()).not.toBe(newId());
  });
});
void BUILTIN_TOOLS;
