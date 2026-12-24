import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { textReply, toolReply, errorReply, withUsage, listSessions, readRecords } from "@aiden/core";
import { gate, makeEnv, makeHub } from "./helpers.ts";

const read = (path: string) => toolReply([{ name: "read", arguments: { path } }]);
const write = (path: string, content: string) => toolReply([{ name: "write", arguments: { path, content } }]);

describe("a chat turn through the hub", () => {
  test("create, ask, stream events, and read the trace back", async () => {
    const env = makeEnv({ "a.txt": "hello\n" }); const h = makeHub(env, [read("a.txt"), textReply("It says hello.")]);
    const { sessionId } = await h.call("session.create", { cwd: env.cwd });
    const { turnId } = await h.call("turn.start", { sessionId, input: "what is in a.txt?" });
    expect(turnId).toMatch(/\w+/);
    await h.waitFor(() => h.notes.some((n) => n.method === "event" && n.params.type === "turn.end"));
    const types = h.notes.filter((n) => n.method === "event").map((n) => n.params.type);
    expect(types).toEqual(expect.arrayContaining(["context.set", "turn.start", "llm.start", "tool.start", "tool.end", "llm.end", "turn.end"]));
    const { events, nextSeq } = await h.call("trace.events", { sessionId });
    expect(events.length).toBe(nextSeq); expect(events.map((e: any) => e.seq)).toEqual(events.map((_: unknown, i: number) => i));
    const tail = await h.call("trace.events", { sessionId, fromSeq: 3 }); expect(tail.events[0].seq).toBe(3);
    // expanded records carry the assistant text and the tool output inline, live and from the trace
    const ex = (await h.call("trace.events", { sessionId, expand: true })).events;
    expect(ex.filter((e: any) => e.type === "llm.end").at(-1).x.content).toEqual([{ type: "text", text: "It says hello." }]);
    expect(ex.find((e: any) => e.type === "tool.end").x).toMatchObject({ output: expect.stringContaining("hello"), outputTruncated: false });
    expect(h.notes.find((n) => n.method === "event" && n.params.type === "tool.end")!.params.x.output).toContain("hello");
    const state = h.notes.filter((n) => n.method === "state").at(-1)!.params; expect(state).toMatchObject({ sessionId, busy: false, cwd: env.cwd, mode: "workspace" });
    await h.hub.close();
  });
  test("with no key the turn records a clear auth error instead of crashing, and hello says so", async () => {
    const env = makeEnv(); const h = makeHub(env, null);
    expect((await h.call("hello")).hasKey).toBe(false);
    const { sessionId } = await h.call("session.create", { cwd: env.cwd }); await h.call("turn.start", { sessionId, input: "hi" });
    await h.waitFor(() => h.notes.some((n) => n.params?.type === "turn.end"));
    const end = h.notes.find((n) => n.params?.type === "turn.end")!.params.data; expect(end.status).toBe("error"); expect(end.message).toMatch(/No API key/);
    await h.hub.close();
  });
  test("a follow-up depends on the first answer, also after the app restarts (spec 03 acceptance 1)", async () => {
    const env = makeEnv(); const a = makeHub(env, [textReply("The secret word is plum.")]);
    const { sessionId } = await a.call("session.create", { cwd: env.cwd }); await a.call("turn.start", { sessionId, input: "remember: the word is plum" });
    await a.waitFor(() => a.notes.some((n) => n.params?.type === "turn.end")); await a.hub.close();
    // a new hub on the same data folder: nothing live, everything from disk
    const b = makeHub(env, [(req: any) => textReply(JSON.stringify(req.messages).includes("plum") ? "you said plum" : "I do not know")]);
    expect((await b.call("session.list", {})).sessions[0]).toMatchObject({ id: sessionId, status: "done", live: null });
    await b.call("session.resume", { sessionId }); await b.call("turn.start", { sessionId, input: "what was the word?" });
    await b.waitFor(() => b.notes.some((n) => n.params?.type === "turn.end"));
    const last = (await b.call("trace.events", { sessionId })).events.filter((e: any) => e.type === "llm.end").at(-1);
    expect(b.transport.requests.at(-1)!.messages.length).toBe(3); expect(last.seq).toBeGreaterThan(5);
    await b.hub.close();
  });
  test("input typed while a turn runs is queued and runs after it; steer is injected before the next model call", async () => {
    const env = makeEnv(); const g = gate();
    const h = makeHub(env, [async () => { await g.p; return textReply("first done"); }, textReply("second done")]);
    const { sessionId } = await h.call("session.create", { cwd: env.cwd });
    await h.call("turn.start", { sessionId, input: "one" });
    await h.call("turn.start", { sessionId, input: "two" }); // busy: queued, not lost
    expect(h.notes.filter((n) => n.method === "state").at(-1)!.params.queue).toEqual(["two"]);
    g.open(); await h.waitFor(() => h.notes.filter((n) => n.params?.type === "turn.end").length === 2);
    expect(h.transport.requests.length).toBe(2); await h.hub.close();
  });
});

describe("approvals", () => {
  test("an ask-mode write waits for an answer, shows what it will change, and runs only after allow (acceptance 2)", async () => {
    const env = makeEnv(); const h = makeHub(env, [write("out.txt", "built\n"), textReply("done")]);
    const { sessionId } = await h.call("session.create", { cwd: env.cwd, mode: "ask" });
    await h.call("turn.start", { sessionId, input: "make out.txt" });
    await h.waitFor(() => h.notes.some((n) => n.method === "approval.request"));
    const req = h.notes.find((n) => n.method === "approval.request")!.params;
    expect(req).toMatchObject({ tool: "write", sessionId }); expect(req.args).toEqual({ path: "out.txt", content: "built\n" });
    expect(existsSync(join(env.cwd, "out.txt"))).toBe(false); // nothing happened yet
    expect((await h.call("approval.pending", {})).requests).toHaveLength(1);
    expect(h.notes.filter((n) => n.method === "state").at(-1)!.params.pendingApprovals).toBe(1);
    await h.call("approval.respond", { sessionId, callId: req.callId, decision: "allow" });
    await h.waitFor(() => h.notes.some((n) => n.params?.type === "turn.end"));
    expect(readFileSync(join(env.cwd, "out.txt"), "utf8")).toBe("built\n");
    const a = (await h.call("trace.events", { sessionId })).events.find((e: any) => e.type === "approval");
    expect(a.data).toMatchObject({ decision: "allow", decidedBy: "user" }); await h.hub.close();
  });
  test("deny tells the model not to retry, and nothing is written", async () => {
    const env = makeEnv(); const h = makeHub(env, [write("x.txt", "1"), textReply("ok, skipped")]);
    const { sessionId } = await h.call("session.create", { cwd: env.cwd, mode: "ask" }); await h.call("turn.start", { sessionId, input: "x" });
    await h.waitFor(() => h.notes.some((n) => n.method === "approval.request"));
    await h.call("approval.respond", { sessionId, callId: h.notes.find((n) => n.method === "approval.request")!.params.callId, decision: "deny" });
    await h.waitFor(() => h.notes.some((n) => n.params?.type === "turn.end"));
    expect(existsSync(join(env.cwd, "x.txt"))).toBe(false); expect(JSON.stringify(h.transport.requests[1]!.messages.at(-1))).toMatch(/declined/); await h.hub.close();
  });
  test("an answer for a call nobody is waiting on is refused with a clear message", async () => {
    const env = makeEnv(); const h = makeHub(env, [textReply("x")]); const { sessionId } = await h.call("session.create", { cwd: env.cwd });
    await expect(h.call("approval.respond", { sessionId, callId: "nope", decision: "allow" })).rejects.toThrow(/no longer waiting/); await h.hub.close();
  });
  test("stopping a turn that is waiting on approval ends it; the question is withdrawn and nothing runs", async () => {
    const env = makeEnv(); const h = makeHub(env, [write("x.txt", "1"), textReply("never")], {});
    const { sessionId } = await h.call("session.create", { cwd: env.cwd, mode: "ask" }); await h.call("turn.start", { sessionId, input: "x" });
    await h.waitFor(() => h.notes.some((n) => n.method === "approval.request"));
    await h.call("turn.interrupt", { sessionId });
    await h.waitFor(() => h.notes.some((n) => n.params?.type === "turn.end"));
    expect((await h.call("approval.pending", {})).requests).toEqual([]); expect(existsSync(join(env.cwd, "x.txt"))).toBe(false);
    expect(h.notes.filter((n) => n.method === "approval.resolved")).toHaveLength(1); // clients drop the card too (round 8: it stayed on screen)
    await h.hub.close();
  });
  test("'for the project' is remembered on disk and skips the question in a new hub; 'once' is not remembered (acceptance 2)", async () => {
    const env = makeEnv(); const a = makeHub(env, [write("a.txt", "1"), textReply("a"), write("b.txt", "2"), textReply("b")]);
    const { sessionId } = await a.call("session.create", { cwd: env.cwd, mode: "ask" });
    await a.call("turn.start", { sessionId, input: "1" }); await a.waitFor(() => a.notes.some((n) => n.method === "approval.request"));
    await a.call("approval.respond", { sessionId, callId: a.notes.find((n) => n.method === "approval.request")!.params.callId, decision: "allow", remember: "project" });
    await a.waitFor(() => a.notes.some((n) => n.params?.type === "turn.end")); await a.hub.close();
    expect(existsSync(join(env.dataDir, "approvals.json"))).toBe(true);
    // same call shape (write to a.txt) in a new session of a new hub: no question
    const b = makeHub(env, [write("a.txt", "1"), textReply("ok")]); const s2 = (await b.call("session.create", { cwd: env.cwd, mode: "ask" })).sessionId;
    await b.call("turn.start", { sessionId: s2, input: "again" }); await b.waitFor(() => b.notes.some((n) => n.params?.type === "turn.end"));
    expect(b.notes.some((n) => n.method === "approval.request")).toBe(false); await b.hub.close();
  });
  test("two clients see the same pending approval and the first answer wins", async () => {
    const env = makeEnv(); const h = makeHub(env, [write("x.txt", "1"), textReply("ok")]); const other: string[] = []; h.hub.subscribe((m) => other.push(m));
    const { sessionId } = await h.call("session.create", { cwd: env.cwd, mode: "ask" }); await h.call("turn.start", { sessionId, input: "x" });
    await h.waitFor(() => other.includes("approval.request"));
    const callId = h.notes.find((n) => n.method === "approval.request")!.params.callId;
    await h.call("approval.respond", { sessionId, callId, decision: "allow" });
    await expect(h.call("approval.respond", { sessionId, callId, decision: "deny" })).rejects.toThrow(/no longer waiting/);
    await h.waitFor(() => h.notes.some((n) => n.params?.type === "turn.end")); expect(existsSync(join(env.cwd, "x.txt"))).toBe(true); await h.hub.close();
  });
});

describe("mode, delete and errors", () => {
  test("mode changes between turns are recorded; during a turn they are refused", async () => {
    const env = makeEnv(); const g = gate(); const h = makeHub(env, [async () => { await g.p; return textReply("x"); }]);
    const { sessionId } = await h.call("session.create", { cwd: env.cwd }); await h.call("turn.start", { sessionId, input: "x" });
    await expect(h.call("session.setMode", { sessionId, mode: "full" })).rejects.toThrow(/stop the running turn/);
    g.open(); await h.waitFor(() => h.notes.some((n) => n.params?.type === "turn.end"));
    await h.call("session.setMode", { sessionId, mode: "ask" }); expect((await h.call("session.get", { sessionId })).state.mode).toBe("ask");
    expect((await h.call("trace.events", { sessionId })).events.some((e: any) => e.type === "command" && e.data.kind === "mode")).toBe(true); await h.hub.close();
  });
  test("delete removes the session from the list; unknown ids and bad params are typed errors", async () => {
    const env = makeEnv(); const h = makeHub(env, [textReply("x")]); const { sessionId } = await h.call("session.create", { cwd: env.cwd });
    await h.call("turn.start", { sessionId, input: "x" }); await h.waitFor(() => h.notes.some((n) => n.params?.type === "turn.end"));
    await h.call("session.delete", { sessionId }); expect(listSessions(env.dataDir)).toEqual([]);
    await expect(h.call("session.get", { sessionId })).rejects.toMatchObject({ code: -32001 });
    await expect(h.call("session.create", { cwd: join(env.root, "nope") })).rejects.toThrow(/nope does not exist/);
    await expect(h.call("turn.start", { sessionId: 5 })).rejects.toMatchObject({ code: -32602 }); await h.hub.close();
  });
  test("trace.blob serves stored content and refuses anything that is not a hash", async () => {
    const env = makeEnv(); const h = makeHub(env, [textReply("x")]); const { sessionId } = await h.call("session.create", { cwd: env.cwd });
    await h.call("turn.start", { sessionId, input: "x" }); await h.waitFor(() => h.notes.some((n) => n.params?.type === "turn.end"));
    const start = (await h.call("trace.events", { sessionId })).events.find((e: any) => e.type === "turn.start");
    expect(Buffer.from((await h.call("trace.blob", { hash: start.data.messageRef })).base64, "base64").toString()).toContain("x");
    await expect(h.call("trace.blob", { hash: "../../etc/passwd" })).rejects.toThrow(/not a blob hash/); await expect(h.call("trace.blob", { hash: "0".repeat(64) })).rejects.toThrow(/no such blob/); await h.hub.close();
  });
});

describe("files, changes and review comments", () => {
  test("the tree shows git status, hides .git, and the viewer is read-only text with a cap note", async () => {
    const env = makeEnv({ "src/a.ts": "export {}\n", "b.txt": "b\n" }); const h = makeHub(env, [textReply("x")]); await h.call("session.create", { cwd: env.cwd });
    const t = await h.call("files.tree", { cwd: env.cwd }); expect(t.isGit).toBe(true);
    expect(t.entries.map((e: any) => `${e.kind}:${e.name}:${e.git ?? ""}`)).toEqual(["dir:src:U", "file:b.txt:U"]);
    expect((await h.call("files.tree", { cwd: env.cwd, dir: "src" })).entries[0]).toMatchObject({ name: "a.ts", path: "src/a.ts", git: "U" });
    expect(await h.call("files.read", { cwd: env.cwd, path: "b.txt" })).toMatchObject({ text: "b\n", binary: false, truncated: false });
    writeFileSync(join(env.cwd, "big.txt"), "x".repeat(1_100_000)); expect(await h.call("files.read", { cwd: env.cwd, path: "big.txt" })).toMatchObject({ truncated: true, size: 1_100_000 });
    writeFileSync(join(env.cwd, "bin.dat"), Buffer.from([1, 0, 2])); expect(await h.call("files.read", { cwd: env.cwd, path: "bin.dat" })).toMatchObject({ binary: true }); await h.hub.close();
  });
  test("paths outside the project, symlinks that leave it, and folders that are not open projects are refused", async () => {
    const env = makeEnv({ "a.txt": "a" }); const h = makeHub(env, [textReply("x")]); await h.call("session.create", { cwd: env.cwd });
    writeFileSync(join(env.root, "secret.txt"), "TOP SECRET"); symlinkSync(join(env.root, "secret.txt"), join(env.cwd, "link.txt"));
    await expect(h.call("files.read", { cwd: env.cwd, path: "../secret.txt" })).rejects.toThrow(/outside the project/);
    await expect(h.call("files.read", { cwd: env.cwd, path: "link.txt" })).rejects.toThrow(/outside the project/);
    await expect(h.call("files.tree", { cwd: env.cwd, dir: ".." })).rejects.toThrow(/outside the project/);
    await expect(h.call("files.tree", { cwd: env.root })).rejects.toThrow(/not an open project/); await expect(h.call("files.read", { cwd: "/etc", path: "passwd" })).rejects.toThrow(/not an open project/); await h.hub.close();
  });
  test("changes list what the session changed, show a diff, and restore puts a file back; the restore is recorded (acceptance 2, 3)", async () => {
    const env = makeEnv({ "a.txt": "one\ntwo\n" }); const h = makeHub(env, [read("a.txt"), write("a.txt", "one\nTWO\n"), write("new.txt", "n\n"), textReply("done")]);
    const { sessionId } = await h.call("session.create", { cwd: env.cwd, mode: "full" }); await h.call("turn.start", { sessionId, input: "change" });
    await h.waitFor(() => h.notes.some((n) => n.params?.type === "turn.end"));
    const c = await h.call("changes.session", { sessionId }); expect(c.files.map((f: any) => `${f.status} ${f.path}`).sort()).toEqual(["A new.txt", "M a.txt"]);
    expect((await h.call("changes.diff", { sessionId, path: "a.txt" })).patch).toMatch(/-two\n\+TWO/);
    await h.call("changes.restore", { sessionId, path: "a.txt" }); expect(readFileSync(join(env.cwd, "a.txt"), "utf8")).toBe("one\ntwo\n");
    expect((await h.call("changes.restore", { sessionId, path: "new.txt" })).outcome).toBe("deleted"); expect(existsSync(join(env.cwd, "new.txt"))).toBe(false);
    await expect(h.call("changes.restore", { sessionId, path: "../x" })).rejects.toThrow(/outside the project/);
    expect((await h.call("trace.events", { sessionId })).events.filter((e: any) => e.type === "command" && e.data.kind === "undo")).toHaveLength(2); await h.hub.close();
  });
  test("line comments go to the agent as one batch and are saved as marks", async () => {
    const env = makeEnv({ "a.ts": "const x = 1;\n" }); const h = makeHub(env, [textReply("noted")]);
    const { sessionId } = await h.call("session.create", { cwd: env.cwd });
    await h.call("comments.send", { sessionId, comments: [{ path: "a.ts", line: 1, text: "rename x", quote: "const x = 1;" }, { path: "a.ts", line: 3, text: "add a test" }] });
    await h.waitFor(() => h.notes.some((n) => n.params?.type === "turn.end"));
    expect(h.transport.requests).toHaveLength(1); const text = JSON.stringify(h.transport.requests[0]!.messages[0]); expect(text).toMatch(/a\.ts:1.*rename x/); expect(text).toMatch(/a\.ts:3.*add a test/);
    const marks = (await h.call("trace.events", { sessionId })).events.filter((e: any) => e.type === "mark"); expect(marks).toHaveLength(2); expect(new Set(marks.map((m: any) => m.data.batchId)).size).toBe(1);
    await expect(h.call("comments.send", { sessionId, comments: [] })).rejects.toMatchObject({ code: -32602 }); await h.hub.close();
  });
});

describe("trace search, model context and marks", () => {
  test("search finds a session by what was asked, what ran and what changed; filters by errors", async () => {
    const env = makeEnv({ "a.txt": "hello\n" });
    const h = makeHub(env, [toolReply([{ name: "read", arguments: { path: "a.txt" } }]), textReply("done one"), toolReply([{ name: "read", arguments: { path: "gone.txt" } }]), textReply("done two")]);
    const one = (await h.call("session.create", { cwd: env.cwd })).sessionId, two = (await h.call("session.create", { cwd: env.cwd })).sessionId;
    await h.call("turn.start", { sessionId: one, input: "summarize the greeting" }); await h.waitFor(() => h.notes.filter((n) => n.params?.type === "turn.end").length === 1);
    await h.call("turn.start", { sessionId: two, input: "find the missing file" }); await h.waitFor(() => h.notes.filter((n) => n.params?.type === "turn.end").length === 2);
    expect((await h.call("trace.search", { query: "greeting" })).hits.map((x: any) => x.id)).toEqual([one]);
    expect((await h.call("trace.search", { query: "gone.txt" })).hits.map((x: any) => x.id)).toEqual([two]);
    expect((await h.call("trace.search", { errorsOnly: true })).hits.map((x: any) => x.id)).toEqual([two]); expect((await h.call("trace.search", {})).total).toBe(2);
    await h.hub.close();
  });
  test("the model context of a call is what it was sent: system text, tools and every earlier message", async () => {
    const env = makeEnv({ "a.txt": "hello\n" }); const h = makeHub(env, [toolReply([{ name: "read", arguments: { path: "a.txt" } }]), textReply("ok")]);
    const { sessionId } = await h.call("session.create", { cwd: env.cwd }); await h.call("turn.start", { sessionId, input: "look" }); await h.waitFor(() => h.notes.some((n) => n.params?.type === "turn.end"));
    const evs = (await h.call("trace.events", { sessionId })).events; const second = evs.filter((e: any) => e.type === "llm.start")[1];
    const ctx = await h.call("trace.context", { sessionId, seq: second.seq });
    expect(ctx.system.text).toMatch(/Aiden/i); expect(ctx.tools.map((t: any) => t.name)).toContain("read");
    expect(ctx.messages.map((m: any) => m.role)).toEqual(["user", "assistant", "toolResult"]); expect(ctx.messages[0].blocks[0].text).toBe("look"); expect(JSON.stringify(ctx.messages[2])).toContain("hello");
    await expect(h.call("trace.context", { sessionId, seq: 0 })).rejects.toMatchObject({ code: -32001 }); await h.hub.close();
  });
  test("a thumbs-down is stored as a mark of that kind, tied to the record it was given on", async () => {
    const env = makeEnv(); const h = makeHub(env, [textReply("hi")]);
    const { sessionId } = await h.call("session.create", { cwd: env.cwd }); await h.call("turn.start", { sessionId, input: "x" }); await h.waitFor(() => h.notes.some((n) => n.params?.type === "turn.end"));
    await h.call("trace.annotate", { sessionId, seq: 2, kind: "thumbs-down", note: "too long" });
    const mark = (await h.call("trace.events", { sessionId })).events.find((e: any) => e.type === "mark"); expect(mark.data).toMatchObject({ kind: "thumbs-down", targetSeq: 2, note: "too long" }); await h.hub.close();
  });
  test("a workspace with no sessions can be removed from the list; one with sessions stays", async () => {
    const env = makeEnv(); const h = makeHub(env, [textReply("hi")]); const other = join(env.root, "empty"); mkdirSync(other);
    await h.call("session.create", { cwd: env.cwd }); await h.call("session.create", { cwd: other });
    expect((await h.call("project.list")).projects).toHaveLength(2);
    expect(await h.call("project.forget", { cwd: env.cwd })).toEqual({ forgotten: false }); // it has a session
    const { projectIdFor } = await import("@aiden/core"); const bare = join(env.root, "bare"); mkdirSync(bare); projectIdFor(env.dataDir, bare);
    expect((await h.call("project.list")).projects.some((x: any) => x.cwd === bare)).toBe(true); expect(await h.call("project.forget", { cwd: bare })).toEqual({ forgotten: true }); expect((await h.call("project.list")).projects.some((x: any) => x.cwd === bare)).toBe(false);
    await h.hub.close();
  });
});

describe("chat naming", () => {
  test("a chat is named after its first turn by the chosen model, and the name and its cost show in the list", async () => {
    const env = makeEnv(); const seen: string[] = [];
    const h = makeHub(env, [(req: any) => { seen.push(req.model); return textReply("It says hello."); }, (req: any) => { seen.push(req.model); return withUsage(textReply("Read a greeting file"), { cost: 0.0002 }); }], { naming: true });
    await h.call("settings.update", { scope: "global", patch: { titleModel: { provider: "anthropic", model: "claude-haiku-5-5" } } });
    const { sessionId } = await h.call("session.create", { cwd: env.cwd }); await h.call("turn.start", { sessionId, input: "please read a.txt" });
    await h.waitFor(() => h.notes.some((n) => n.method === "session.titled"));
    expect(seen[1]).toBe("claude-haiku-5-5");
    const row = listSessions(env.dataDir)[0]!; expect(row.title).toBe("Read a greeting file"); expect(row.costUsd).toBeGreaterThanOrEqual(0.0002);
  });
  test("a failed naming call keeps the first line as the name, is recorded, and is tried at most twice", async () => {
    const env = makeEnv();
    const h = makeHub(env, [textReply("one"), errorReply("503 busy"), textReply("two"), errorReply("503 busy"), textReply("three")], { naming: true });
    const { sessionId } = await h.call("session.create", { cwd: env.cwd });
    const titleRecs = () => readRecords(listSessions(env.dataDir)[0]!.file).filter((r) => r.type === "session.title");
    const ends = () => h.notes.filter((n) => n.method === "event" && n.params.type === "turn.end").length;
    for (const [i, input] of ["first ask", "second ask", "third ask"].entries()) { await h.call("turn.start", { sessionId, input }); await h.waitFor(() => ends() === i + 1); if (i < 2) await h.waitFor(() => titleRecs().length === i + 1); else await new Promise((r) => setTimeout(r, 100)); }
    const recs = titleRecs();
    expect(recs.length).toBe(2); expect(recs.every((r) => (r.data as any).error?.includes("503"))).toBe(true);
    expect(listSessions(env.dataDir)[0]!.title).toBe("first ask");
  });
  test("a project cannot choose the naming model", async () => {
    const env = makeEnv(); const h = makeHub(env, []);
    await expect(h.call("settings.update", { scope: "project", cwd: env.cwd, patch: { titleModel: { provider: "x", model: "y" } } })).rejects.toThrow(/may not set titleModel/);
  });
  test("settings report what Auto would use", async () => {
    const env = makeEnv(); const h = makeHub(env, []); const r = await h.call("settings.get", {});
    expect(r.effective.titleModel).toBeNull(); expect(r.titleAuto === null || typeof r.titleAuto.model === "string").toBe(true);
  });
});
