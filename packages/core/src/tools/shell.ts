// Shell sessions: a new process per command; one still running when the wait ends becomes a session
// the model can poll, type into or stop (spec 01 agreed bash design). Only the working directory persists.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newId } from "../ids.ts";
import { wrap, type SandboxSpec } from "../sandbox.ts";

const SECRET_ENV = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)/i;
/** Commands never see this process's secrets: a model that can run `env` must not be able to read the API key. */
export function scrubEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (!SECRET_ENV.test(k)) out[k] = v;
  return out;
}

export const OUTPUT_CAP = 20_000, HEAD = 8_000, TAIL = 12_000; // ~5k tokens: enough for a failing test report, small enough to keep context
const MEMORY_CAP = 20 * 1024 * 1024; // beyond this the oldest output is dropped and the session says so

export interface ShellProc {
  id: string; command: string; child: ChildProcess; chunks: string[]; bytes: number; dropped: number;
  readOffset: number; done: boolean; exitCode: number | null; signal: string | null; startedAt: number;
  cwdFile: string; cleanup: () => void; finished: Promise<void>;
}
export interface StartOpts { command: string; cwd: string; env: NodeJS.ProcessEnv; sandbox?: SandboxSpec; unsandboxed?: boolean }

export class ShellManager {
  readonly procs = new Map<string, ShellProc>();
  start(o: StartOpts): ShellProc {
    const id = "sh_" + newId().slice(-6);
    let argv: string[], dir: string, cleanupDir: () => void;
    const tail = `\n__aiden_rc=$?; pwd -P > "$AIDEN_CWDFILE" 2>/dev/null; exit $__aiden_rc`;
    if (o.sandbox && !o.unsandboxed) {
      const w = wrap("true", o.sandbox); // creates the settings dir; the real command replaces the placeholder below
      dir = w.dir; cleanupDir = () => rmSync(dir, { recursive: true, force: true });
      argv = [...w.argv.slice(0, -1), `AIDEN_CWDFILE=${JSON.stringify(join(dir, "cwd"))}; export AIDEN_CWDFILE; ${o.command}${tail}`];
    } else {
      dir = mkdtempSync(join(tmpdir(), "aiden-sh-")); cleanupDir = () => rmSync(dir, { recursive: true, force: true });
      argv = ["/bin/bash", "-c", `AIDEN_CWDFILE=${JSON.stringify(join(dir, "cwd"))}; export AIDEN_CWDFILE; ${o.command}${tail}`];
    }
    const child = spawn(argv[0]!, argv.slice(1), { cwd: o.cwd, env: scrubEnv(o.env), detached: true, stdio: ["pipe", "pipe", "pipe"] });
    const p: ShellProc = { id, command: o.command, child, chunks: [], bytes: 0, dropped: 0, readOffset: 0, done: false, exitCode: null, signal: null, startedAt: Date.now(), cwdFile: join(dir, "cwd"), cleanup: cleanupDir, finished: undefined as never };
    const take = (b: Buffer) => {
      p.chunks.push(b.toString("utf8")); p.bytes += b.length;
      while (p.bytes > MEMORY_CAP && p.chunks.length > 1) { const d = p.chunks.shift()!; p.bytes -= Buffer.byteLength(d); p.dropped += d.length; p.readOffset = Math.max(0, p.readOffset - 1); }
    };
    child.stdout!.on("data", take); child.stderr!.on("data", take);
    child.stdin!.on("error", () => {});
    p.finished = new Promise<void>((res) => {
      child.on("close", (code, sig) => { p.done = true; p.exitCode = code; p.signal = sig; res(); });
      child.on("error", (e) => { take(Buffer.from(`\n[spawn error: ${e.message}]`)); p.done = true; p.exitCode = 127; res(); });
    });
    this.procs.set(id, p);
    return p;
  }

  output(p: ShellProc): string { return (p.dropped ? `[earliest ${p.dropped} chars dropped: output exceeded ${MEMORY_CAP} bytes in memory]\n` : "") + p.chunks.join(""); }
  newOutput(p: ShellProc): string { const all = p.chunks.join(""); const s = all.slice(p.readOffset); p.readOffset = all.length; return s; }

  /** Working directory after the command, if the command got to record it. */
  finalCwd(p: ShellProc): string | undefined { try { const c = readFileSync(p.cwdFile, "utf8").trim(); return c && existsSync(c) ? c : undefined; } catch { return undefined; } }

  async wait(p: ShellProc, ms: number, signal: AbortSignal): Promise<"exited" | "timeout" | "aborted"> {
    if (p.done) return "exited";
    return await new Promise((res) => {
      const t = setTimeout(() => done("timeout"), ms);
      const onAbort = () => done("aborted");
      const done = (r: "exited" | "timeout" | "aborted") => { clearTimeout(t); signal.removeEventListener("abort", onAbort); res(r); };
      signal.addEventListener("abort", onAbort, { once: true });
      void p.finished.then(() => done("exited"));
      if (signal.aborted) done("aborted");
    });
  }

  async kill(p: ShellProc): Promise<void> {
    if (p.done) return;
    const pid = p.child.pid;
    const send = (s: NodeJS.Signals) => { try { if (pid) process.kill(-pid, s); } catch { try { p.child.kill(s); } catch { /* gone */ } } };
    send("SIGTERM");
    await Promise.race([p.finished, new Promise((r) => setTimeout(r, 1500))]);
    if (!p.done) { send("SIGKILL"); await Promise.race([p.finished, new Promise((r) => setTimeout(r, 1500))]); }
  }

  async killAll(): Promise<void> { await Promise.all([...this.procs.values()].map((p) => this.kill(p))); for (const p of this.procs.values()) p.cleanup(); this.procs.clear(); }
  release(p: ShellProc): void { p.cleanup(); this.procs.delete(p.id); }
}

/** Head and tail with an explicit marker in the middle; the caller stores the whole thing (caps leave traces). */
export function capOutput(full: string): { shown: string; truncated: boolean } {
  if (full.length <= OUTPUT_CAP) return { shown: full, truncated: false };
  const omitted = full.length - HEAD - TAIL;
  return { shown: `${full.slice(0, HEAD)}\n[… ${omitted} characters omitted; the full output is saved in the trace …]\n${full.slice(-TAIL)}`, truncated: true };
}
