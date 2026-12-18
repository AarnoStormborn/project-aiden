import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, afterEach } from "vitest";
import { bashTool, capOutput, scrubEnv, sandboxAvailable } from "../src/index.ts";
import { makeEnv, toolCtx, run, out, tmp } from "./helpers.ts";

const sandboxed = sandboxAvailable();
const live: ReturnType<typeof toolCtx>[] = [];
const ctxFor = (env: ReturnType<typeof makeEnv>, o = {}) => { const c = toolCtx(env, o); live.push(c); return c; };
afterEach(async () => { for (const c of live.splice(0)) await c.shells.killAll(); });

describe("bash basics (unsandboxed full mode, fast)", () => {
  test("runs a command and reports its output and exit code", async () => {
    const env = makeEnv(); const r = await run(bashTool, { command: "echo hi; echo err >&2; exit 3" }, ctxFor(env, { mode: "full" }));
    expect(out(r)).toContain("hi"); expect(out(r)).toContain("err"); expect(out(r)).toContain("[exit code 3]"); expect(r.isError).toBe(true); expect(r.exitCode).toBe(3);
  });
  test("exit code 0 is not an error", async () => { const env = makeEnv(); expect((await run(bashTool, { command: "true" }, ctxFor(env, { mode: "full" }))).isError).toBe(false); });
  test("only the working directory persists between commands", async () => {
    const env = makeEnv({ "sub/f": "" }); const c = ctxFor(env, { mode: "full" });
    await run(bashTool, { command: "cd sub && export FOO=1" }, c);
    expect(out(await run(bashTool, { command: "pwd; echo \"[$FOO]\"" }, c))).toMatch(/\/sub\n\[\]/);
  });
  test("the working directory is kept even when the command fails", async () => {
    const env = makeEnv({ "sub/f": "" }); const c = ctxFor(env, { mode: "full" });
    await run(bashTool, { command: "cd sub; false" }, c); expect(c.shell.cwd.endsWith("/sub")).toBe(true);
  });
  test("secrets in this process's environment are not visible to commands", async () => {
    process.env.AIDEN_TEST_SECRET_KEY = "super-secret-value-12345";
    const env = makeEnv(); const r = await run(bashTool, { command: "env | grep -c AIDEN_TEST_SECRET_KEY; echo $AIDEN_TEST_SECRET_KEY" }, ctxFor(env, { mode: "full" }));
    delete process.env.AIDEN_TEST_SECRET_KEY;
    expect(out(r)).not.toContain("super-secret-value-12345");
  });
  test("scrubEnv drops KEY, TOKEN, SECRET, PASSWORD and CREDENTIAL variables only", () => {
    expect(Object.keys(scrubEnv({ A_KEY: "1", B_TOKEN: "1", C_SECRET: "1", D_PASSWORD: "1", E_CREDENTIAL: "1", PATH: "/bin", HOME: "/h" })).sort()).toEqual(["HOME", "PATH"]);
  });
  test("a command that runs past its timeout becomes a session that can be polled and stopped", async () => {
    const env = makeEnv(); const c = ctxFor(env, { mode: "full" });
    const r = await run(bashTool, { command: "echo start; sleep 30; echo never", timeout_s: 1 }, c);
    const id = /session (sh_\w+)/.exec(out(r))![1]!;
    expect(out(r)).toContain("start"); expect(out(r)).toMatch(/still running/);
    expect(out(await run(bashTool, { session: id, action: "poll", timeout_s: 1 }, c))).toMatch(/still running/);
    const stopped = await run(bashTool, { session: id, action: "stop" }, c);
    expect(out(stopped)).toMatch(/stopped/); expect(c.shells.procs.size).toBe(0);
  });
  test("input can be typed into a running session", async () => {
    const env = makeEnv(); const c = ctxFor(env, { mode: "full" });
    const r = await run(bashTool, { command: "read x; echo got:$x", timeout_s: 1 }, c);
    const id = /session (sh_\w+)/.exec(out(r))![1]!;
    const r2 = await run(bashTool, { session: id, action: "input", input: "ping\n" }, c);
    expect(out(r2)).toContain("got:ping"); expect(out(r2)).toContain("[exit code 0]");
  });
  test("polling an unknown session is a clear error", async () => {
    const env = makeEnv(); expect(out(await run(bashTool, { session: "sh_nope", action: "poll" }, ctxFor(env, { mode: "full" })))).toMatch(/No shell session/);
  });
  test("an interrupt kills the command and its children and reports the output so far", async () => {
    const env = makeEnv(); const ac = new AbortController(); const c = ctxFor(env, { mode: "full", signal: ac.signal });
    const marker = join(env.root, "child-alive");
    const p = run(bashTool, { command: `echo before; (sleep 0.5; touch ${marker}) & sleep 30` }, c);
    setTimeout(() => ac.abort(), 300);
    const r = await p; expect(out(r)).toContain("before"); expect(out(r)).toMatch(/interrupted/); expect(r.isError).toBe(true);
    await new Promise((res) => setTimeout(res, 900)); expect(existsSync(marker)).toBe(false);
  });
  test("a command with no output and a missing binary report failure plainly", async () => {
    const env = makeEnv(); const r = await run(bashTool, { command: "definitely-not-a-command-xyz" }, ctxFor(env, { mode: "full" }));
    expect(r.isError).toBe(true); expect(out(r)).toMatch(/not found/);
  });
});

describe("output caps leave a trace", () => {
  test("short output is untouched", () => { expect(capOutput("abc")).toEqual({ shown: "abc", truncated: false }); });
  test("long output keeps head and tail, says how much was omitted, and the full text stays available", async () => {
    const env = makeEnv(); const r = await run(bashTool, { command: "seq 1 20000" }, ctxFor(env, { mode: "full" }));
    expect(r.truncated).toBe(true); expect(out(r)).toMatch(/\[… \d+ characters omitted; the full output is saved in the trace …\]/);
    expect(out(r).startsWith("1\n2\n")).toBe(true); expect(out(r)).toContain("20000"); expect(r.fullText!.split("\n").length).toBeGreaterThan(19999); expect(out(r).length).toBeLessThan(21_000);
  });
});

describe.runIf(sandboxed)("OS sandbox in workspace mode (real srt)", () => {
  const setup = () => { const env = makeEnv({ "in.txt": "a\nb\na\n" }); const outside = tmp(); return { env, outside, c: ctxFor(env) }; };
  test("writes inside the project work", async () => {
    const { env, c } = setup(); const r = await run(bashTool, { command: "echo x > made.txt && cat made.txt" }, c);
    expect(r.isError).toBe(false); expect(readFileSync(join(env.cwd, "made.txt"), "utf8")).toBe("x\n");
  });
  test.each([
    ["redirect", (o: string) => `echo x > ${o}/a.txt`],
    ["uniq second operand (v1 allow-list bypass)", (o: string) => `uniq in.txt ${o}/u.txt`],
    ["sort -o (v1 allow-list bypass)", (o: string) => `sort -o ${o}/s.txt in.txt`],
    ["tee", (o: string) => `echo x | tee ${o}/t.txt`],
    ["sed -i", (o: string) => `echo a > ${o}/f.txt; sed -i.bak s/a/b/ ${o}/f.txt`],
    ["cp", (o: string) => `cp in.txt ${o}/c.txt`],
  ])("writing outside the project is blocked: %s", async (_n, cmd) => {
    const { outside, c } = setup(); const r = await run(bashTool, { command: cmd(outside) }, c);
    expect(r.isError).toBe(true); expect(existsSync(join(outside, "a.txt")) || existsSync(join(outside, "u.txt")) || existsSync(join(outside, "s.txt")) || existsSync(join(outside, "t.txt")) || existsSync(join(outside, "c.txt"))).toBe(false);
  });
  test("credential folders are unreadable", async () => {
    const { env, c } = setup(); mkdirSync(join(env.home, ".ssh")); writeFileSync(join(env.home, ".ssh", "id"), "private");
    expect((await run(bashTool, { command: `cat ${join(env.home, ".ssh", "id")}` }, c)).isError).toBe(true);
  });
  test("the trace and settings folder is unreadable and unwritable", async () => {
    const { env, c } = setup(); writeFileSync(join(env.dataDir, "auth.json"), "key");
    expect((await run(bashTool, { command: `cat ${join(env.dataDir, "auth.json")}` }, c)).isError).toBe(true);
    expect((await run(bashTool, { command: `echo x > ${join(env.dataDir, "evil")}` }, c)).isError).toBe(true);
  });
  test("network is off", async () => { const { c } = setup(); expect((await run(bashTool, { command: "curl -sS -m 4 https://example.com" }, c)).isError).toBe(true); });
  test("git hooks and git config cannot be written, but git add and commit work", async () => {
    const { env, c } = setup();
    expect((await run(bashTool, { command: "mkdir -p .git/hooks; echo 'exit 0' > .git/hooks/pre-commit" }, c)).isError).toBe(true);
    const r = await run(bashTool, { command: "git add -A && git -c user.email=a@b.c -c user.name=t commit -qm one && git log --oneline" }, c);
    expect(r.isError).toBe(false); expect(out(r)).toMatch(/one/); void env;
  });
  test("Aiden's own project settings folder is not writable by commands", async () => {
    const { c } = setup(); expect((await run(bashTool, { command: "mkdir -p .aiden && echo x > .aiden/settings.json" }, c)).isError).toBe(true);
  });
  test("ask mode makes the project read-only to commands", async () => {
    const env = makeEnv({ "in.txt": "a" }); const c = ctxFor(env, { mode: "ask" });
    expect((await run(bashTool, { command: "echo x > new.txt" }, c)).isError).toBe(true); expect(existsSync(join(env.cwd, "new.txt"))).toBe(false);
    expect((await run(bashTool, { command: "cat in.txt" }, c)).isError).toBe(false);
  });
  test("a real toolchain runs: node executes a script that writes a file", async () => {
    const { env, c } = setup(); writeFileSync(join(env.cwd, "w.mjs"), "import {writeFileSync} from 'node:fs'; writeFileSync('out.txt','ok')");
    expect((await run(bashTool, { command: "node w.mjs && cat out.txt" }, c)).isError).toBe(false);
  });
});
