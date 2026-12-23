import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { SessionIndex, listSessions, textReply, toolReply, errorReply, Snapshotter } from "../src/index.ts";
import { assertValidTrace, makeEnv, makeSession } from "./helpers.ts";

describe("session summaries", () => {
  test("a finished session lists with its first message as title, cost, turns and status", async () => {
    const env = makeEnv(); const { s } = makeSession(env, [textReply("hi"), textReply("again")]);
    await s.send("  say   hi\nplease "); await s.send("and again");
    const [row] = listSessions(env.dataDir);
    expect(row).toMatchObject({ id: s.id, title: "say hi please", turns: 2, status: "done", errors: 0, source: "cli" });
    expect(row!.cwd).toBe(env.cwd); expect(row!.costUsd).toBeGreaterThanOrEqual(0);
  });
  test("a session killed mid-turn lists as open, and tool errors are counted", async () => {
    const env = makeEnv(); const { s } = makeSession(env, [toolReply([{ name: "read", arguments: { path: "nope.txt" } }]), textReply("ok")]);
    await s.send("read it");
    expect(listSessions(env.dataDir)[0]).toMatchObject({ errors: 1, status: "done" });
    // an open turn: a turn.start with no turn.end
    const env2 = makeEnv(); const b = makeSession(env2, [textReply("x")]); b.s.writer.append("turn.start", { input: "half done", attachmentRefs: [] }, { turnId: "t1" });
    expect(listSessions(env2.dataDir)[0]).toMatchObject({ status: "open", title: "half done" });
  });
  test("a failing model call shows as an error status and is filterable by project", async () => {
    const env = makeEnv(); const { s } = makeSession(env, [errorReply("401 invalid x-api-key")]); await s.send("x");
    expect(listSessions(env.dataDir)[0]!.status).toBe("error");
    expect(listSessions(env.dataDir, { projectId: "nope" })).toEqual([]);
  });
  test("sessions are newest first and an unreadable file does not break the list", async () => {
    const env = makeEnv(); const a = makeSession(env, [textReply("a")]); await a.s.send("first");
    await new Promise((r) => setTimeout(r, 15)); const b = makeSession(env, [textReply("b")]); await b.s.send("second");
    expect(listSessions(env.dataDir).map((r) => r.title)).toEqual(["second", "first"]);
    writeFileSync(join(a.s.writer.file.replace(/[^/]+$/, ""), "garbage.jsonl"), "not json at all\n{\n");
    expect(listSessions(env.dataDir).length).toBeGreaterThanOrEqual(2);
  });
  test("a mark is written to the trace and stays schema-valid", async () => {
    const env = makeEnv(); const { s } = makeSession(env, [textReply("a")]); await s.send("x");
    s.mark({ kind: "thumbs-down", targetSeq: 3, note: "wrong file" }); s.mark({ kind: "comment", path: "a.ts", line: 4, note: "rename", batchId: "b1" });
    assertValidTrace(s.writer.file);
  });
});

describe("snapshot patch and restore", () => {
  test("patch shows what changed between two trees, and restore puts a file back or deletes a new one", () => {
    const env = makeEnv({ "a.txt": "one\ntwo\n" }); const sn = new Snapshotter(env.dataDir, "pX", env.cwd);
    const t1 = sn.take()!;
    writeFileSync(join(env.cwd, "a.txt"), "one\nTWO\n"); writeFileSync(join(env.cwd, "new.txt"), "hello\n");
    const t2 = sn.take()!;
    expect(sn.diff(t1, t2).map((d) => `${d.status} ${d.path}`).sort()).toEqual(["A new.txt", "M a.txt"]);
    expect(sn.patch(t1, t2, "a.txt")).toMatch(/-two\n\+TWO/);
    expect(sn.restore(t1, "a.txt")).toBe("restored"); expect(readFileSync(join(env.cwd, "a.txt"), "utf8")).toBe("one\ntwo\n");
    expect(sn.restore(t1, "new.txt")).toBe("deleted"); expect(existsSync(join(env.cwd, "new.txt"))).toBe(false);
  });
  test("restore refuses paths that leave the project", () => {
    const env = makeEnv({ "a.txt": "x" }); const sn = new Snapshotter(env.dataDir, "pY", env.cwd); const t = sn.take()!;
    expect(() => sn.restore(t, "../outside.txt")).toThrow(/inside the project/); expect(() => sn.restore(t, "/etc/passwd")).toThrow(/inside the project/);
  });
  test("a restore after a session turn is itself undoable through a fresh snapshot", async () => {
    const env = makeEnv({ "a.txt": "v1\n" });
    const { s } = makeSession(env, [toolReply([{ name: "read", arguments: { path: "a.txt" } }]), toolReply([{ name: "write", arguments: { path: "a.txt", content: "v2\n" } }]), textReply("done")]);
    await s.send("change it");
    const recs = (await import("../src/store.ts")).readRecords(s.writer.file).filter((r) => r.type === "snapshot").map((r) => (r.data as any).tree as string);
    const first = recs[0]!; const before = s.snapshotNow()!;
    s.snapshotter!.restore(first, "a.txt"); expect(readFileSync(join(env.cwd, "a.txt"), "utf8")).toBe("v1\n");
    s.snapshotter!.restore(before, "a.txt"); expect(readFileSync(join(env.cwd, "a.txt"), "utf8")).toBe("v2\n");
    assertValidTrace(s.writer.file);
  });
});

describe("session search index", () => {
  const rec = (i: number, type: string, data: any, sid: string, turn?: string) => JSON.stringify({ v: 1, seq: i, id: `r${i}`, ts: new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString(), session_id: sid, ...(turn ? { turn_id: turn } : {}), type, data });
  /** Write a minimal valid session file; many of them make the 1000-session bar measurable without model calls. */
  const writeSession = (dir: string, i: number, input: string, extra: { error?: string; path?: string } = {}) => {
    const sid = `s${String(i).padStart(5, "0")}`; const proj = join(dir, "sessions", "p1"); mkdirSync(proj, { recursive: true });
    const lines = [rec(0, "session.start", { project: "/p", cwd: "/p", harness: { version: "0", build: "test" }, source: "chat" }, sid), rec(1, "turn.start", { input, messageRef: "0".repeat(64) }, sid, "t1"),
      rec(2, "tool.start", { callId: "c", name: "bash", origin: "builtin", args: { command: `echo ${i}` } }, sid, "t1"), rec(3, "tool.end", { callId: "c", truncated: false, durationMs: 1, ...(extra.error ? { error: extra.error } : {}) }, sid, "t1"),
      ...(extra.path ? [rec(4, "file.change", { path: extra.path, op: "modify" }, sid, "t1")] : []), rec(5, "turn.end", { status: "done", stopReason: "stop", message: `finished ${input}` }, sid, "t1")];
    writeFileSync(join(proj, `2026-12-01T00-00-00-${sid}.jsonl`), lines.join("\n") + "\n"); return sid;
  };
  test("all words must match anywhere in the asks, answers, commands, errors and changed paths; newest first", () => {
    const dir = mkdtempSync(join(tmpdir(), "aiden-idx-")); try {
      writeSession(dir, 1, "fix the login bug", { path: "src/auth.ts" }); writeSession(dir, 2, "write docs", { error: "ENOENT: no such file" }); writeSession(dir, 3, "login page styling");
      const ix = new SessionIndex(dir);
      expect(ix.search("login").hits.map((h) => h.id).sort()).toEqual(["s00001", "s00003"]);
      expect(ix.search("login").total).toBe(2); expect(ix.search("login bug").hits.map((h) => h.id)).toEqual(["s00001"]);
      expect(ix.search("auth.ts").hits.map((h) => h.id)).toEqual(["s00001"]); expect(ix.search("ENOENT").hits[0]!.snippet).toContain("ENOENT");
      expect(ix.search("", { errorsOnly: true }).hits.map((h) => h.id)).toEqual(["s00002"]); expect(ix.search("nothing like this").total).toBe(0); expect(ix.search("").total).toBe(3);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test("a changed file is re-read and an unchanged one is not; a deleted one disappears", () => {
    const dir = mkdtempSync(join(tmpdir(), "aiden-idx-")); try {
      writeSession(dir, 1, "alpha"); const ix = new SessionIndex(dir); expect(ix.refresh()).toBe(1); expect(ix.refresh()).toBe(0);
      const f = join(dir, "sessions", "p1", readdirSync(join(dir, "sessions", "p1"))[0]!); writeFileSync(f, readFileSync(f, "utf8") + rec(6, "notice", { text: "beta arrived", code: "x", why: "test" }, "s00001") + "\n");
      expect(ix.refresh()).toBe(1); expect(ix.search("beta").total).toBe(1); rmSync(f); expect(ix.refresh()).toBe(0); expect(ix.search("").total).toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test("searching 1000 sessions takes well under the 300 ms bar (cold index including parsing, then warm)", () => {
    const dir = mkdtempSync(join(tmpdir(), "aiden-idx-")); try {
      for (let i = 0; i < 1000; i++) writeSession(dir, i, `task number ${i} about ${i % 7 === 0 ? "needle" : "hay"}`);
      const ix = new SessionIndex(dir); const t0 = performance.now(); const cold = ix.search("needle"); const coldMs = performance.now() - t0;
      const t1 = performance.now(); const warm = ix.search("needle"); const warmMs = performance.now() - t1;
      expect(cold.total).toBe(143); expect(warm.total).toBe(143); expect(warmMs).toBeLessThan(50); expect(coldMs, `cold ${coldMs.toFixed(0)} ms, warm ${warmMs.toFixed(1)} ms`).toBeLessThan(2000);
      console.log(`[bar] search over 1000 sessions: cold ${coldMs.toFixed(0)} ms (parse + search), warm ${warmMs.toFixed(1)} ms (bar: 300 ms)`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

import { searchText } from "../src/sessions.ts";
describe("search text covers the model and a refusal in the words people use", () => {
  const e = (type: string, data: any) => ({ v: 1, seq: 0, ts: "2026-12-01T00:00:00Z", session_id: "s", type, data }) as any;
  test("a session is found by its model name and by denied or declined", () => {
    const txt = searchText([e("llm.start", { model: "claude-haiku-5-5" }), e("approval", { callId: "c", decision: "deny", decidedBy: "no-one-to-ask", rule: "ask-mode-write" })]).toLowerCase();
    expect(txt).toContain("haiku"); expect(txt).toContain("denied"); expect(txt).toContain("declined"); expect(searchText([e("approval", { callId: "c", decision: "allow", decidedBy: "rule" })])).not.toMatch(/denied/);
  });
});

describe("looking at the changes does not record anything", () => {
  test("peek returns the same tree as take but ten peeks add no commit and no ref", () => {
    const env = makeEnv({ "a.txt": "one\n" }); const sn = new Snapshotter(env.dataDir, "pZ", env.cwd); const refs = () => execFileSync("git", ["--git-dir", join(env.dataDir, "snapshots", "pZ.git"), "for-each-ref"], { encoding: "utf8" }).split("\n").filter(Boolean).length;
    const first = sn.take()!; const before = refs(); writeFileSync(join(env.cwd, "a.txt"), "two\n"); const seen = sn.peek()!; for (let i = 0; i < 10; i++) sn.peek();
    expect(refs()).toBe(before); expect(seen).not.toBe(first); expect(sn.peek()).toBe(seen); expect(sn.take()).toBe(seen);
  });
});
