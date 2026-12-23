import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, test } from "vitest";
import { textReply, toolReply } from "@aiden/core";
import { makeEnv, makeHub } from "./helpers.ts";
import { summarizeChecks } from "../src/git.ts";

const FIXTURE = join(import.meta.dirname, "../../core/test/fixtures/mcp-server.mjs");
const put = (root: string, rel: string, c: string) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), c); };
const skill = (n: string, d: string, body = "Steps.\n") => `---\nname: ${n}\ndescription: ${d}\n---\n${body}`;
const turnDone = (h: ReturnType<typeof makeHub>, n = 1) => h.waitFor(() => h.notes.filter((x) => x.params?.type === "turn.end").length === n, 20000);

describe("skills and MCP through the hub", () => {
  test("the model sees the skill catalog and the MCP tools, a project skill asks, and the extensions are recorded in context.set", async () => {
    const env = makeEnv(); put(env.cwd, ".agents/skills/release/SKILL.md", skill("release", "Cut a release", "Tag then push.\n")); put(env.dataDir, "skills/notes/SKILL.md", skill("notes", "Take notes"));
    put(env.dataDir, "settings.json", JSON.stringify({ mcp: { servers: { fx: { command: "node", args: [FIXTURE] } } } }));
    const h = makeHub(env, [toolReply([{ name: "skill", arguments: { name: "release" } }, { name: "mcp__fx__echo", arguments: { text: "yo" } }]), textReply("done"), toolReply([{ name: "skill", arguments: { name: "release" } }]), textReply("again")]);
    const { sessionId } = await h.call("session.create", { cwd: env.cwd, mode: "workspace" }); await h.call("turn.start", { sessionId, input: "ship it" });
    await h.waitFor(() => h.notes.some((n) => n.method === "approval.request")); const req = h.notes.find((n) => n.method === "approval.request")!.params; expect(req).toMatchObject({ tool: "skill", rule: "untrusted-extension" });
    await h.call("approval.respond", { sessionId, callId: req.callId, decision: "allow", remember: "project" }); await turnDone(h);
    const sys = JSON.stringify(h.transport.requests[0]!.system); expect(sys).toMatch(/release \(project\): Cut a release/); expect(sys).toMatch(/- notes: Take notes/);
    expect(h.transport.requests[0]!.tools.map((t: any) => t.name)).toEqual(expect.arrayContaining(["skill", "mcp__fx__echo", "mcp__fx__shout", "read", "bash"]));
    const tr = h.transport.requests[1]!.messages.filter((m: any) => m.role === "toolResult").map((m: any) => m.content.map((c: any) => c.text).join("")); expect(tr[0]).toContain("Tag then push."); expect(tr[1]).toBe("echo: yo");
    const ctx = (await h.call("trace.events", { sessionId })).events.find((e: any) => e.type === "context.set").data; expect(ctx.skills.map((s: any) => s.id).sort()).toEqual(["global:notes", "project:release"]); expect(ctx.extensions[0].id).toBe("mcp:fx");
    // remembered for the project: a later session does not ask again
    const s2 = (await h.call("session.create", { cwd: env.cwd, mode: "workspace" })).sessionId;
    const before = h.notes.filter((n) => n.method === "approval.request").length; await h.call("turn.start", { sessionId: s2, input: "again" }); await turnDone(h, 2); expect(h.notes.filter((n) => n.method === "approval.request").length).toBe(before);
    await h.hub.close();
  }, 40000);
  test("extensions.list reports skills with trust, diagnostics, and MCP servers with their tools and state", async () => {
    const env = makeEnv(); put(env.cwd, ".agents/skills/release/SKILL.md", skill("release", "Cut a release")); put(env.cwd, ".agents/skills/broken/SKILL.md", "no frontmatter");
    put(env.cwd, ".aiden/settings.json", JSON.stringify({ mcp: { servers: { proj: { command: "node", args: [FIXTURE] } } } })); put(env.dataDir, "settings.json", JSON.stringify({ mcp: { servers: { bad: { command: "no-such-binary-xyz" } } } }));
    const h = makeHub(env, [textReply("x")]); await h.call("session.create", { cwd: env.cwd }); const r = await h.call("extensions.list", { cwd: env.cwd });
    expect(r.skills).toEqual([expect.objectContaining({ name: "release", source: "project", trusted: false, disabled: false })]); expect(r.diagnostics[0].problem).toMatch(/frontmatter/);
    const by = Object.fromEntries(r.mcp.map((m: any) => [m.name, m])); expect(by.proj).toMatchObject({ source: "project", trusted: false, state: "needs trust", tools: [] }); expect(by.bad).toMatchObject({ source: "global", state: "failed" }); expect(by.bad.error).toBeTruthy();
    await h.hub.close();
  }, 40000);
  test("switching a tool off in settings removes it from the next session; a disabled skill leaves the catalog", async () => {
    const env = makeEnv(); put(env.dataDir, "skills/notes/SKILL.md", skill("notes", "Take notes"));
    const h = makeHub(env, [textReply("x"), textReply("y")]); put(env.dataDir, "settings.json", JSON.stringify({ mcp: { servers: { fx: { command: "node", args: [FIXTURE] } } } }));
    const a = (await h.call("session.create", { cwd: env.cwd })).sessionId; await h.call("turn.start", { sessionId: a, input: "1" }); await turnDone(h, 1); expect(h.transport.requests[0]!.tools.map((t: any) => t.name)).toContain("mcp__fx__shout");
    await h.call("settings.update", { scope: "global", patch: { mcp: { servers: { fx: { command: "node", args: [FIXTURE], disabledTools: ["shout"] } } }, skills: { disabled: ["notes"] } } });
    const b = (await h.call("session.create", { cwd: env.cwd })).sessionId; await h.call("turn.start", { sessionId: b, input: "2" }); await turnDone(h, 2);
    const names = h.transport.requests[1]!.tools.map((t: any) => t.name); expect(names).toContain("mcp__fx__echo"); expect(names).not.toContain("mcp__fx__shout"); expect(names).not.toContain("skill"); expect(JSON.stringify(h.transport.requests[1]!.system)).not.toContain("Take notes");
    await h.hub.close();
  }, 40000);
});

describe("a project's MCP server is not started until it is trusted", () => {
  test("untrusted: no process is spawned (the server would leave a marker file), and the model has no such tools; trusting starts it and offers its tools; a changed command is untrusted again", async () => {
    const env = makeEnv(); const marker = join(env.root, "spawned.txt");
    const script = join(env.root, "srv.mjs"); writeFileSync(script, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "spawned"); await import(${JSON.stringify(FIXTURE)});`);
    const setProject = (args: string[]) => put(env.cwd, ".aiden/settings.json", JSON.stringify({ mcp: { servers: { proj: { command: "node", args } } } })); setProject([script]);
    const h = makeHub(env, [textReply("a"), textReply("b")]); const s1 = (await h.call("session.create", { cwd: env.cwd })).sessionId; await h.call("turn.start", { sessionId: s1, input: "1" }); await turnDone(h, 1);
    expect(existsSync(marker)).toBe(false); expect(h.transport.requests[0]!.tools.map((t: any) => t.name)).not.toContain("mcp__proj__echo");
    await expect(h.call("extensions.trust", { cwd: env.cwd, server: "nope" })).rejects.toMatchObject({ code: -32001 });
    const r = await h.call("extensions.trust", { cwd: env.cwd, server: "proj" }); expect(existsSync(marker)).toBe(true); expect(r.mcp[0]).toMatchObject({ name: "proj", trusted: true, state: "ready" });
    const s2 = (await h.call("session.create", { cwd: env.cwd })).sessionId; await h.call("turn.start", { sessionId: s2, input: "2" }); await turnDone(h, 2); expect(h.transport.requests[1]!.tools.map((t: any) => t.name)).toContain("mcp__proj__echo");
    setProject([script, "--changed"]); expect((await h.call("extensions.list", { cwd: env.cwd })).mcp[0]).toMatchObject({ trusted: false, state: "needs trust" });
    await h.hub.close();
  }, 40000);
});

describe("settings through the hub", () => {
  test("update validates, writes a private file, and a project cannot loosen the mode or set keys", async () => {
    const env = makeEnv(); const h = makeHub(env, null); await h.call("session.create", { cwd: env.cwd });
    const r = await h.call("settings.update", { scope: "global", patch: { mode: "ask", model: "claude-haiku-5-5" } }); expect(r.global).toMatchObject({ mode: "ask" }); expect(statSync(join(env.dataDir, "settings.json")).mode & 0o777).toBe(0o600);
    await expect(h.call("settings.update", { scope: "global", patch: { mode: "yolo" } })).rejects.toMatchObject({ code: -32003 });
    await expect(h.call("settings.update", { scope: "project", cwd: env.cwd, patch: { apiKey: "sk-x" } })).rejects.toMatchObject({ code: -32003 });
    const p = await h.call("settings.update", { scope: "project", cwd: env.cwd, patch: { mode: "full" } }); expect(p.effective.mode).toBe("ask"); expect(p.notes.join()).toMatch(/looser than/);
    expect(readFileSync(join(env.cwd, ".aiden/settings.json"), "utf8")).toContain("full"); // stored as asked, never applied
    await expect(h.call("settings.get", { cwd: "/etc" })).rejects.toMatchObject({ code: -32003 }); await h.hub.close();
  });
  test("new sessions start in the mode and model the settings name", async () => {
    const env = makeEnv(); put(env.dataDir, "settings.json", JSON.stringify({ mode: "ask", model: "claude-haiku-5-5" })); const h = makeHub(env, null);
    const { sessionId } = await h.call("session.create", { cwd: env.cwd }); expect((await h.call("session.get", { sessionId })).state).toMatchObject({ mode: "ask", model: "claude-haiku-5-5" }); await h.hub.close();
  });
});

describe("git and pull requests (buttons, not model tools)", () => {
  const repo = () => {
    const env = makeEnv({ "a.txt": "1\n" }); const bare = join(env.root, "remote.git"); execFileSync("git", ["init", "-q", "--bare", bare]);
    const g = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: env.cwd, encoding: "utf8" });
    g("add", "."); g("commit", "-qm", "init"); g("branch", "-M", "main"); g("remote", "add", "origin", bare); g("push", "-q", "-u", "origin", "main"); return { env, g, bare };
  };
  const fakeGh = (env: { root: string }, list: unknown) => { const log = join(env.root, "gh.log"); put(env.root, "list.json", JSON.stringify(list)); writeFileSync(log, ""); return { log, opt: { gh: join(import.meta.dirname, "bin/gh"), env: { FAKE_GH_LOG: log, FAKE_GH_LIST: join(env.root, "list.json") } } }; };
  test("status shows branch and changes; commit takes the files given; push sets the upstream and the remote has the commit", async () => {
    const { env, g, bare } = repo(); const h = makeHub(env, null, { env: { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }); await h.call("session.create", { cwd: env.cwd });
    writeFileSync(join(env.cwd, "a.txt"), "2\n"); writeFileSync(join(env.cwd, "new.txt"), "n\n");
    const s = await h.call("git.status", { cwd: env.cwd }); expect(s).toMatchObject({ isRepo: true, branch: "main", ahead: 0 }); expect(s.changed.map((c: any) => `${c.status}:${c.path}`).sort()).toEqual(["M:a.txt", "U:new.txt"]);
    const c = await h.call("git.commit", { cwd: env.cwd, message: "change a", paths: ["a.txt"] }); expect(c.commit).toMatch(/^[0-9a-f]{7,}$/); expect(g("log", "-1", "--format=%s")).toBe("change a\n"); expect(g("status", "--porcelain")).toBe("?? new.txt\n");
    expect((await h.call("git.status", { cwd: env.cwd })).ahead).toBe(1); await h.call("git.push", { cwd: env.cwd }); expect(execFileSync("git", ["--git-dir", bare, "log", "-1", "--format=%s", "main"], { encoding: "utf8" })).toBe("change a\n"); expect((await h.call("git.status", { cwd: env.cwd })).ahead).toBe(0);
    await expect(h.call("git.commit", { cwd: env.cwd, message: "x", paths: ["--amend"] })).rejects.toMatchObject({ code: -32003 }); await h.hub.close();
  });
  test("git.diff shows every uncommitted change including new files, so it is never empty while git sees changes", async () => {
    const { env } = repo(); const h = makeHub(env, null, {}); await h.call("session.create", { cwd: env.cwd });
    writeFileSync(join(env.cwd, "a.txt"), "2\n"); writeFileSync(join(env.cwd, "new.txt"), "x\ny\n"); writeFileSync(join(env.cwd, "blob.bin"), Buffer.from([0, 1, 2, 3]));
    const d = await h.call("git.diff", { cwd: env.cwd }); expect(d.files.map((f: any) => `${f.status}:${f.path}`).sort()).toEqual(["M:a.txt", "U:blob.bin", "U:new.txt"]);
    expect(d.patch).toContain("-1\n+2"); expect(d.patch).toMatch(/\+\+\+ b\/new\.txt\n@@ -0,0 \+1,2 @@\n\+x\n\+y/); expect(d.patch).toContain("Binary files /dev/null and b/blob.bin differ"); expect(d.notes).toEqual([]); await h.hub.close();
  });
  test("a non-repository is reported as such, and nothing to commit is an error the person can read", async () => {
    const env = makeEnv(); rmSync(join(env.cwd, ".git"), { recursive: true, force: true }); const h = makeHub(env, null); await h.call("session.create", { cwd: env.cwd }); expect((await h.call("git.status", { cwd: env.cwd })).isRepo).toBe(false); await expect(h.call("git.commit", { cwd: env.cwd, message: "x" })).rejects.toThrow(/not a git repository/); await h.hub.close();
  });
  test("pull requests list with check results and comment counts; creating one passes the title, body and draft flag to gh", async () => {
    const { env } = repo(); const { log, opt } = fakeGh(env, [{ number: 7, title: "Add thing", url: "https://x/7", headRefName: "feat", isDraft: false, state: "OPEN", author: { login: "me" }, reviewDecision: "CHANGES_REQUESTED", comments: [{}, {}], statusCheckRollup: [{ name: "build", conclusion: "SUCCESS", status: "COMPLETED" }, { name: "lint", conclusion: "FAILURE", status: "COMPLETED" }, { name: "e2e", status: "IN_PROGRESS" }] }]);
    const h = makeHub(env, null, opt); await h.call("session.create", { cwd: env.cwd });
    const r = await h.call("pr.list", { cwd: env.cwd }); expect(r.prs[0]).toMatchObject({ number: 7, title: "Add thing", branch: "feat", author: "me", review: "CHANGES_REQUESTED", comments: 2, checks: { passed: 1, failed: 1, pending: 1, failing: ["lint"] } });
    const c = await h.call("pr.create", { cwd: env.cwd, title: "My PR", body: "Body text", draft: true }); expect(c.url).toBe("https://github.com/example/repo/pull/7"); expect(readFileSync(log, "utf8")).toMatch(/pr create --title My PR --body Body text --draft/);
    await h.hub.close();
  });
  test("a missing gh is explained, and these actions are not model tools", async () => {
    const { env } = repo(); const h = makeHub(env, null, { gh: "/no/such/gh" }); await h.call("session.create", { cwd: env.cwd }); await expect(h.call("pr.list", { cwd: env.cwd })).rejects.toThrow(/GitHub CLI/); await h.hub.close();
    const names = (await import("@aiden/core")).BUILTIN_TOOLS.map((t) => t.name); for (const n of names) expect(n).not.toMatch(/git_|pr_|commit|push/);
  });
  test("check summaries count unknown states as pending, never as passing", () => { expect(summarizeChecks([{ conclusion: "WEIRD" }, { state: "SUCCESS" }, undefined as any].filter(Boolean))).toMatchObject({ passed: 1, pending: 1, failed: 0 }); expect(summarizeChecks(undefined)).toEqual({ passed: 0, failed: 0, pending: 0, failing: [] }); });
});
void existsSync;
