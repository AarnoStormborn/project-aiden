import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, sep } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { ScriptedTransport, textReply, toolReply, validateAtif } from "@aiden/core";
import { runCli, type Io } from "../src/main.ts";
import { startFake, type FakeReply } from "../../core/test/fake-anthropic.ts";

const made: string[] = [];
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
function env() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "aiden-cli-"))); made.push(root);
  if (root.startsWith(realpathSync(homedir()) + sep)) throw new Error("test dir inside the real home");
  const cwd = join(root, "proj"), data = join(root, "data"); mkdirSync(cwd); return { root, cwd, data };
}
function io(extra: Partial<Io> = {}) { const out: string[] = [], err: string[] = []; return { out, err, io: { stdin: async () => "", stdout: (s: string) => out.push(s), stderr: (s: string) => err.push(s), env: {}, ...extra } as Io }; }
const bin = join(import.meta.dirname, "..", "src", "bin.ts");

function exec(args: string[], o: { env: Record<string, string>; stdin?: string; cwd?: string; signalAfterMs?: number }) {
  return new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const c = spawn(process.execPath, [bin, ...args], { env: { PATH: process.env.PATH!, ...o.env }, cwd: o.cwd, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = ""; c.stdout.on("data", (d) => (out += d)); c.stderr.on("data", (d) => (err += d));
    c.stdin.end(o.stdin ?? ""); if (o.signalAfterMs) setTimeout(() => c.kill("SIGINT"), o.signalAfterMs);
    c.on("close", (code) => resolve({ code, out, err }));
  });
}
const writeScript = (): FakeReply[] => [{ calls: [{ id: "t1", name: "write", input: { path: "hello.txt", content: "hello world\n" } }], input: 400, output: 30 }, { text: "I created hello.txt.", input: 500, output: 10 }];

describe("aiden run against a fake Anthropic server (subprocess, real transport)", () => {
  test("runs a task from stdin: creates the file, prints the answer, reports the session, exits 0", async () => {
    const e = env(), fake = await startFake(writeScript());
    const r = await exec(["run", "--cwd", e.cwd, "--data-dir", e.data, "--mode", "workspace"], { env: { ANTHROPIC_API_KEY: "test-key", AIDEN_BASE_URL: fake.url }, stdin: "create hello.txt saying hello world" });
    expect(r.code).toBe(0); expect(r.out.trim()).toBe("I created hello.txt."); expect(readFileSync(join(e.cwd, "hello.txt"), "utf8")).toBe("hello world\n");
    expect(r.err).toMatch(/→ write hello\.txt/); expect(r.err).toMatch(/session \w+  done  2 model calls, 1 tool calls, \$0\.000\d/);
    expect(fake.requests[0].messages[0].content[0].text).toBe("create hello.txt saying hello world"); await fake.close();
  }, 30_000);
  test("the prompt can be an argument, the default model is Haiku, and thinking is off", async () => {
    const e = env(), fake = await startFake([{ text: "ok" }]);
    const r = await exec(["run", "--cwd", e.cwd, "--data-dir", e.data, "say", "ok"], { env: { ANTHROPIC_API_KEY: "k", AIDEN_BASE_URL: fake.url } });
    expect(r.code).toBe(0); expect(fake.requests[0].model).toBe("claude-haiku-5-5"); expect(fake.requests[0].thinking).toEqual({ type: "disabled" }); await fake.close();
  }, 30_000);
  test("--atif writes a valid trajectory with message contents, and the API key is in none of the outputs", async () => {
    const e = env(), fake = await startFake(writeScript()), key = "sk-ant-api03-NEVERPRINTTHISKEY0000000";
    const f = join(e.root, "t.json");
    const r = await exec(["run", "--cwd", e.cwd, "--data-dir", e.data, "--atif", f, "make hello"], { env: { ANTHROPIC_API_KEY: key, AIDEN_BASE_URL: fake.url } });
    const t = JSON.parse(readFileSync(f, "utf8")); expect(validateAtif(t)).toEqual([]); expect(t.steps.some((s: any) => s.message === "make hello")).toBe(true); expect(t.final_metrics.total_steps).toBe(t.steps.length);
    const everything = r.out + r.err + readFileSync(f, "utf8") + readdirSync(e.data, { recursive: true }).map((p) => { try { return readFileSync(join(e.data, String(p)), "latin1"); } catch { return ""; } }).join("");
    expect(everything).not.toContain(key); await fake.close();
  }, 30_000);
  test("--json prints each trace record as one JSON line and nothing else on stdout", async () => {
    const e = env(), fake = await startFake([{ text: "ok" }]);
    const r = await exec(["run", "--json", "--cwd", e.cwd, "--data-dir", e.data, "hi"], { env: { ANTHROPIC_API_KEY: "k", AIDEN_BASE_URL: fake.url } });
    const lines = r.out.trim().split("\n").map((l) => JSON.parse(l)); expect(lines[0].type).toBe("session.start"); expect(lines.at(-1).type).toBe("turn.end"); await fake.close();
  }, 30_000);
  test("a cost limit ends the run with exit code 1 and says why", async () => {
    const e = env(), fake = await startFake([{ calls: [{ id: "a", name: "glob", input: { pattern: "*" } }], input: 5_000_000, output: 1_000_000 }, { text: "never" }]);
    const r = await exec(["run", "--max-cost", "0.01", "--cwd", e.cwd, "--data-dir", e.data, "go"], { env: { ANTHROPIC_API_KEY: "k", AIDEN_BASE_URL: fake.url } });
    expect(r.code).toBe(1); expect(r.err).toMatch(/cost limit/); await fake.close();
  }, 30_000);
  test("a model that keeps failing ends the run with exit code 1", async () => {
    const e = env(), fake = await startFake([{ status: 401 }]);
    const r = await exec(["run", "--cwd", e.cwd, "--data-dir", e.data, "go"], { env: { ANTHROPIC_API_KEY: "k", AIDEN_BASE_URL: fake.url } }); expect(r.code).toBe(1); expect(r.err).toMatch(/auth 401/); await fake.close();
  }, 30_000);
  test("Ctrl-C (SIGINT) interrupts a running command and exits 130 with a readable trace", async () => {
    const e = env(), fake = await startFake([{ calls: [{ id: "s", name: "bash", input: { command: "sleep 30" } }] }, { text: "never" }]);
    const r = await exec(["run", "--mode", "full", "--cwd", e.cwd, "--data-dir", e.data, "wait"], { env: { ANTHROPIC_API_KEY: "k", AIDEN_BASE_URL: fake.url }, signalAfterMs: 2500 });
    expect(r.code).toBe(130); await fake.close();
    const s = await exec(["sessions", "--data-dir", e.data], { env: {} }); expect(s.out).toMatch(/interrupted/);
  }, 40_000);
  test("sessions, trace and export work on a finished run", async () => {
    const e = env(), fake = await startFake(writeScript());
    const r = await exec(["run", "--cwd", e.cwd, "--data-dir", e.data, "make hello"], { env: { ANTHROPIC_API_KEY: "k", AIDEN_BASE_URL: fake.url } });
    const id = /session (\w+)/.exec(r.err)![1]!;
    const ls = await exec(["sessions", "--data-dir", e.data], { env: {} }); expect(ls.out).toContain(id); expect(ls.out).toContain("done"); expect(ls.out).toContain("make hello");
    const tr = await exec(["trace", id, "--data-dir", e.data], { env: {} }); expect(tr.out).toMatch(/tool\.start\s+write hello\.txt/); expect(tr.out).toMatch(/file\.change\s+create hello\.txt/); expect(tr.out).toMatch(/turn\.end\s+done/);
    const ex = await exec(["export", id, "--data-dir", e.data], { env: {} }); const t = JSON.parse(ex.out); expect(validateAtif(t)).toEqual([]); expect(JSON.stringify(t)).not.toContain("make hello"); // contents left out by default
    const ex2 = await exec(["export", id, "--include-messages", "--data-dir", e.data], { env: {} }); expect(JSON.stringify(JSON.parse(ex2.out))).toContain("make hello");
    await fake.close();
  }, 40_000);
  test("--resume continues an earlier session with its history", async () => {
    const e = env(), fake = await startFake([{ text: "first" }, (b: any) => ({ text: `saw ${b.messages.length} messages` })]);
    const r1 = await exec(["run", "--cwd", e.cwd, "--data-dir", e.data, "one"], { env: { ANTHROPIC_API_KEY: "k", AIDEN_BASE_URL: fake.url } }); const id = /session (\w+)/.exec(r1.err)![1]!;
    const r2 = await exec(["run", "--resume", id, "--cwd", e.cwd, "--data-dir", e.data, "two"], { env: { ANTHROPIC_API_KEY: "k", AIDEN_BASE_URL: fake.url } });
    expect(r2.out.trim()).toBe("saw 3 messages"); await fake.close();
  }, 40_000);
});

describe("argument handling (in process)", () => {
  test("no command prints help and exits 2; help exits 0", async () => { const a = io(); expect(await runCli([], a.io)).toBe(2); expect(a.out.join("")).toMatch(/Usage:/); expect(await runCli(["--help"], io().io)).toBe(0); });
  test("an unknown command and unknown options exit 2", async () => { expect(await runCli(["fly"], io().io)).toBe(2); expect(await runCli(["run", "--bogus", "x"], io().io)).toBe(2); });
  test("a missing prompt, missing key, bad mode, bad number and missing folder are usage errors (2) with a clear message", async () => {
    const e = env(); const base = ["--data-dir", e.data, "--cwd", e.cwd];
    let a = io({ env: { ANTHROPIC_API_KEY: "k" } }); expect(await runCli(["run", ...base], a.io)).toBe(2); expect(a.err.join("")).toMatch(/no prompt/);
    a = io(); expect(await runCli(["run", ...base, "x"], a.io)).toBe(2); expect(a.err.join("")).toMatch(/no API key/);
    a = io({ env: { ANTHROPIC_API_KEY: "k" } }); expect(await runCli(["run", ...base, "--mode", "yolo", "x"], a.io)).toBe(2); expect(a.err.join("")).toMatch(/--mode/);
    a = io({ env: { ANTHROPIC_API_KEY: "k" } }); expect(await runCli(["run", ...base, "--max-cost=-1", "x"], a.io)).toBe(2); expect(a.err.join("")).toMatch(/positive number/);
    a = io({ env: { ANTHROPIC_API_KEY: "k" } }); expect(await runCli(["run", "--data-dir", e.data, "--cwd", join(e.root, "nope"), "x"], a.io)).toBe(2); expect(a.err.join("")).toMatch(/no such folder/);
  });
  test("an injected transport drives a run in process: tool call then answer, exit 0", async () => {
    const e = env(); const a = io({ transport: new ScriptedTransport([toolReply([{ name: "write", arguments: { path: "x.txt", content: "1" } }]), textReply("finished")]) });
    expect(await runCli(["run", "--data-dir", e.data, "--cwd", e.cwd, "do it"], a.io)).toBe(0); expect(a.out.join("")).toBe("finished\n"); expect(existsSync(join(e.cwd, "x.txt"))).toBe(true);
  });
  test("headless runs cannot approve: an ask in ask mode is denied and the model is told", async () => {
    const e = env(); const t = new ScriptedTransport([toolReply([{ name: "write", arguments: { path: "x.txt", content: "1" } }]), textReply("could not")]);
    const a = io({ transport: t }); await runCli(["run", "--mode", "ask", "--data-dir", e.data, "--cwd", e.cwd, "do it"], a.io);
    expect(existsSync(join(e.cwd, "x.txt"))).toBe(false); expect(JSON.stringify(t.requests[1]!.messages.at(-1))).toMatch(/no one is available to ask/);
  });
  test("trace, export and sessions on an unknown id or empty data dir say so", async () => {
    const e = env(); let a = io(); expect(await runCli(["trace", "nope", "--data-dir", e.data], a.io)).toBe(1); expect(a.err.join("")).toMatch(/no session nope/);
    a = io(); expect(await runCli(["sessions", "--data-dir", e.data], a.io)).toBe(0); expect(a.out.join("")).toMatch(/no sessions/);
    a = io(); expect(await runCli(["export", "--data-dir", e.data], a.io)).toBe(2);
  });
});
void writeFileSync;
