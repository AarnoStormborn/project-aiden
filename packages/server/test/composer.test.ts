import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { findSessionFile, readRecords, textReply, thinkingLevelsOf } from "@aiden/core";
import { gate, makeEnv, makeHub } from "./helpers.ts";

const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd, stdio: "pipe" }).toString();
/** A repository with one commit on main and two more branches, so branch listing has something to list. */
function repo() {
  const env = makeEnv({ "a.txt": "one\n" }); git(env.cwd, "checkout", "-q", "-b", "main"); git(env.cwd, "add", "."); git(env.cwd, "commit", "-q", "-m", "first");
  git(env.cwd, "branch", "feature/x"); git(env.cwd, "branch", "fix/y"); return env;
}
const done = (h: ReturnType<typeof makeHub>, n = 1) => h.waitFor(() => h.notes.filter((x) => x.params?.type === "turn.end").length >= n);
/** A folder is queryable once it is an open project, which a session in it makes so (files.read and git.status work the same way). */
const open = (h: ReturnType<typeof makeHub>, cwd: string) => h.call("session.create", { cwd });
const stateOf = (h: ReturnType<typeof makeHub>) => h.notes.filter((n) => n.method === "state").at(-1)!.params;

describe("effort levels a model offers", () => {
  test("a model that does not reason offers none; one with a map offers what the map does not forbid; one without a map offers the common four", () => {
    expect(thinkingLevelsOf({ reasoning: false })).toBeUndefined();
    expect(thinkingLevelsOf({ reasoning: true })).toEqual(["off", "low", "medium", "high"]);
    expect(thinkingLevelsOf({ reasoning: true, thinkingLevelMap: { off: null, minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: null, max: null } })).toEqual(["minimal", "low", "medium", "high"]);
    expect(thinkingLevelsOf({ reasoning: true, thinkingLevelMap: { minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" } })).toEqual(["off", "low", "medium", "high", "xhigh", "max"]);
  });
  test("models.list carries the levels per model", async () => {
    const h = makeHub(makeEnv(), [], { env: {} });
    const a = (await h.call("models.list", { provider: "anthropic" })).models.find((m: any) => m.id === "claude-haiku-5-5"); expect(a.thinkingLevels).toContain("medium");
    const o = (await h.call("models.list", { provider: "openai" })).models.find((m: any) => m.id === "gpt-4.1"); expect(o.thinkingLevels).toBeUndefined();
    await h.hub.close();
  });
});

describe("changing model and effort in an open session", () => {
  test("the next request uses the new provider and model, the state says so, and the trace records who changed it", async () => {
    const env = makeEnv(); const h = makeHub(env, [textReply("one"), textReply("two")], { env: {} });
    const { sessionId } = await h.call("session.create", { cwd: env.cwd });
    await h.call("turn.start", { sessionId, input: "1" }); await done(h, 1);
    await h.call("session.setModel", { sessionId, provider: "openai", model: "gpt-4.1" });
    expect(stateOf(h)).toMatchObject({ provider: "openai", model: "gpt-4.1" });
    await h.call("turn.start", { sessionId, input: "2" }); await done(h, 2);
    expect(h.transport.requests.map((r) => [r.provider, r.model])).toEqual([["anthropic", "claude-haiku-5-5"], ["openai", "gpt-4.1"]]);
    const recs = readRecords(findSessionFile(env.dataDir, sessionId)!);
    expect(recs.find((r) => r.type === "command" && (r.data as any).kind === "model")!.data).toMatchObject({ detail: { provider: "openai", model: "gpt-4.1" } });
    await h.hub.close();
  });
  test("a model the provider does not have is refused, and so is a change while a turn is running", async () => {
    const env = makeEnv(); const g = gate(); const h = makeHub(env, [async () => { await g.p; return textReply("late"); }], { env: {} });
    const { sessionId } = await h.call("session.create", { cwd: env.cwd });
    await expect(h.call("session.setModel", { sessionId, provider: "anthropic", model: "no-such" })).rejects.toMatchObject({ message: expect.stringMatching(/no model no-such/) });
    await h.call("turn.start", { sessionId, input: "go" });
    await expect(h.call("session.setModel", { sessionId, provider: "anthropic", model: "claude-opus-5-5" })).rejects.toMatchObject({ message: expect.stringMatching(/wait for the running turn/) });
    await expect(h.call("session.setThinking", { sessionId, thinking: "high" })).rejects.toMatchObject({ message: expect.stringMatching(/wait for the running turn/) });
    g.open(); await done(h); await h.hub.close();
  });
  test("effort is sent with the next request; a level the model lacks is refused; moving to a model without effort resets it to off", async () => {
    const env = makeEnv(); const h = makeHub(env, [textReply("a"), textReply("b")], { env: {} });
    const { sessionId } = await h.call("session.create", { cwd: env.cwd, thinking: "high" }); expect(stateOf(h)).toMatchObject({ thinking: "high" });
    await h.call("session.setThinking", { sessionId, thinking: "low" }); await h.call("turn.start", { sessionId, input: "1" }); await done(h, 1); expect(h.transport.requests[0]!.thinking).toBe("low");
    await h.call("session.setModel", { sessionId, provider: "openai", model: "gpt-4.1" }); expect(stateOf(h)).toMatchObject({ thinking: "off" });
    await expect(h.call("session.setThinking", { sessionId, thinking: "high" })).rejects.toMatchObject({ message: expect.stringMatching(/does not offer effort "high"/) });
    await h.call("session.setThinking", { sessionId, thinking: "off" }); // always allowed
    await h.call("turn.start", { sessionId, input: "2" }); await done(h, 2); expect(h.transport.requests[1]!.thinking).toBe("off");
    await h.hub.close();
  });
  test("a model that cannot switch effort off keeps a level it supports when the model changes", async () => {
    const env = makeEnv(); const h = makeHub(env, [], { env: {} });
    const { sessionId } = await h.call("session.create", { cwd: env.cwd, thinking: "max" });
    await h.call("session.setModel", { sessionId, provider: "anthropic", model: "claude-haiku-5-5" }); expect(stateOf(h).thinking).toBe("max"); // haiku 5.5 offers max
    await h.hub.close();
  });
  test("after a restart the session resumes on the model and effort it last used", async () => {
    const env = makeEnv(); const a = makeHub(env, [textReply("a")], { env: {} });
    const { sessionId } = await a.call("session.create", { cwd: env.cwd });
    await a.call("session.setModel", { sessionId, provider: "anthropic", model: "claude-opus-5-5" }); await a.call("session.setThinking", { sessionId, thinking: "medium" });
    await a.call("turn.start", { sessionId, input: "1" }); await done(a, 1); await a.hub.close();
    const b = makeHub(env, [textReply("b")], { env: {} }); await b.call("turn.start", { sessionId, input: "2" }); await done(b, 1);
    expect(b.transport.requests[0]).toMatchObject({ provider: "anthropic", model: "claude-opus-5-5", thinking: "medium" });
    await b.hub.close();
  });
});

describe("git branches (buttons for the person, never model tools)", () => {
  test("lists local branches with the current one and the number of changed files", async () => {
    const env = repo(); writeFileSync(join(env.cwd, "a.txt"), "changed\n"); writeFileSync(join(env.cwd, "new.txt"), "x\n");
    const h = makeHub(env, []); await open(h, env.cwd); const r = await h.call("git.branches", { cwd: env.cwd });
    expect(r).toMatchObject({ isRepo: true, current: "main", dirty: 2 }); expect(r.branches.sort()).toEqual(["feature/x", "fix/y", "main"]); await h.hub.close();
  });
  test("a folder nobody has opened is not readable through this call", async () => {
    const env = repo(); const h = makeHub(env, []);
    await expect(h.call("git.branches", { cwd: env.cwd })).rejects.toMatchObject({ message: expect.stringMatching(/not an open project/) }); await h.hub.close();
  });
  test("a folder that is not a repository reports so instead of failing", async () => {
    const env = makeEnv(); execFileSync("rm", ["-rf", join(env.cwd, ".git")]); const h = makeHub(env, []); await open(h, env.cwd);
    expect(await h.call("git.branches", { cwd: env.cwd })).toEqual({ isRepo: false, branches: [], dirty: 0 }); await h.hub.close();
  });
  test("switching goes to an existing branch only; a name that is not a branch (or looks like a flag) is refused", async () => {
    const env = repo(); const h = makeHub(env, []); await open(h, env.cwd);
    expect((await h.call("git.checkout", { cwd: env.cwd, branch: "feature/x" })).current).toBe("feature/x"); expect(git(env.cwd, "branch", "--show-current").trim()).toBe("feature/x");
    await expect(h.call("git.checkout", { cwd: env.cwd, branch: "nope" })).rejects.toMatchObject({ message: expect.stringMatching(/no local branch named nope/) });
    await expect(h.call("git.checkout", { cwd: env.cwd, branch: "--orphan=evil" })).rejects.toMatchObject({ message: expect.stringMatching(/no local branch/) });
    expect(git(env.cwd, "branch", "--show-current").trim()).toBe("feature/x"); await h.hub.close();
  });
  test("changes that conflict with the target branch are refused by git and left alone", async () => {
    const env = repo(); git(env.cwd, "checkout", "-q", "fix/y"); writeFileSync(join(env.cwd, "a.txt"), "on fix\n"); git(env.cwd, "commit", "-qam", "fix"); git(env.cwd, "checkout", "-q", "main");
    writeFileSync(join(env.cwd, "a.txt"), "dirty on main\n"); const h = makeHub(env, []); await open(h, env.cwd);
    await expect(h.call("git.checkout", { cwd: env.cwd, branch: "fix/y" })).rejects.toMatchObject({ code: -32003 }); // refused (APP.refused)
    expect(git(env.cwd, "branch", "--show-current").trim()).toBe("main"); expect(execFileSync("cat", [join(env.cwd, "a.txt")]).toString()).toBe("dirty on main\n"); await h.hub.close();
  });
  test("a new branch is made from the current one; bad names and existing names are refused", async () => {
    const env = repo(); const h = makeHub(env, []); await open(h, env.cwd);
    const r = await h.call("git.createBranch", { cwd: env.cwd, name: "wip/composer" }); expect(r.current).toBe("wip/composer"); expect(r.branches).toContain("main");
    for (const bad of ["", "-x", "a b", "a..b", "main"]) await expect(h.call("git.createBranch", { cwd: env.cwd, name: bad })).rejects.toBeTruthy();
    expect(git(env.cwd, "branch", "--show-current").trim()).toBe("wip/composer"); await h.hub.close();
  });
  test("no branch change while an agent is working in that folder", async () => {
    const env = repo(); const g = gate(); const h = makeHub(env, [async () => { await g.p; return textReply("x"); }], { env: {} });
    const { sessionId } = await h.call("session.create", { cwd: env.cwd }); await h.call("turn.start", { sessionId, input: "go" });
    await expect(h.call("git.checkout", { cwd: env.cwd, branch: "fix/y" })).rejects.toMatchObject({ message: expect.stringMatching(/agent is working/) });
    await expect(h.call("git.createBranch", { cwd: env.cwd, name: "z" })).rejects.toMatchObject({ message: expect.stringMatching(/agent is working/) });
    g.open(); await done(h); await h.call("git.checkout", { cwd: env.cwd, branch: "fix/y" }); await h.hub.close();
  });
});
