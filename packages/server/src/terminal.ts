// The Terminal tab's shells. A person types a command; it runs in the project folder with their own rights, exactly as in
// their own terminal (so it is NOT sandboxed: the sandbox is for the model, AGENTS.md rule 8/9). Differences from a real
// terminal: there is no pty, so full-screen programs (vim, top) do not work; each command is its own process and only the
// working directory carries over. Secrets in this process's environment are not handed to commands (same scrub as the model's shell).
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { scrubEnv } from "@aiden/core";
import { RpcError, APP } from "./rpc.ts";

/** Scrollback kept per terminal so a reload can redraw it; older output is dropped and counted, not silently lost (rule 3). A guess. */
export const SCROLLBACK_CAP = 256 * 1024;
export const MAX_TERMINALS = 8; // a guess: more than a person watches

interface Term { id: string; cwd: string; scrollback: string; dropped: number; child?: ChildProcess | undefined; pgids: Set<number>; running: { pid: number; command: string; startedAt: number } | null; dir: string }
type Emit = (method: string, params: unknown) => void;

export class Terminals {
  private terms = new Map<string, Term>();
  private emit: Emit; private env: NodeJS.ProcessEnv;
  constructor(emit: Emit, env: NodeJS.ProcessEnv = process.env) { this.emit = emit; this.env = env; }
  open(cwd: string) {
    if (this.terms.size >= MAX_TERMINALS) throw new RpcError(APP.refused, `at most ${MAX_TERMINALS} terminals; close one first`);
    const id = "tm_" + randomBytes(3).toString("hex"); this.terms.set(id, { id, cwd, scrollback: "", dropped: 0, running: null, pgids: new Set(), dir: mkdtempSync(join(tmpdir(), "aiden-tm-")) });
    return { id, cwd };
  }
  private get(id: string) { const t = this.terms.get(id); if (!t) throw new RpcError(APP.notFound, "no such terminal"); return t; }
  private push(t: Term, data: string) {
    t.scrollback += data;
    if (t.scrollback.length > SCROLLBACK_CAP) { const cut = t.scrollback.length - SCROLLBACK_CAP; t.scrollback = t.scrollback.slice(cut); t.dropped += cut; }
    this.emit("term.data", { id: t.id, data });
  }
  run(id: string, command: string) {
    const t = this.get(id); if (t.running) throw new RpcError(APP.badState, "a command is still running here; stop it or open another terminal");
    const cwdFile = join(t.dir, "cwd");
    const script = `${command}\n__rc=$?; pwd -P > ${JSON.stringify(cwdFile)} 2>/dev/null; exit $__rc`;
    const child = spawn("/bin/bash", ["-c", script], { cwd: t.cwd, env: { ...scrubEnv(this.env), TERM: "dumb", FORCE_COLOR: "1" }, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    t.child = child; t.running = { pid: child.pid ?? 0, command, startedAt: Date.now() };
    const take = (b: Buffer) => this.push(t, b.toString("utf8"));
    child.stdout!.on("data", take); child.stderr!.on("data", take); child.stdin!.on("error", () => {});
    let settled = false;
    const done = (code: number | null, signal: string | null, err?: string) => {
      if (settled) return; settled = true;
      try { const d = readFileSync(cwdFile, "utf8").trim(); if (d) t.cwd = d; } catch { /* the command ended before it could record a directory */ }
      t.running = null; t.child = undefined;
      this.emit("term.exit", { id: t.id, code, signal, cwd: t.cwd, ...(err ? { error: err } : {}) });
    };
    child.on("error", (e) => { this.push(t, `\n${e.message}\n`); done(null, null, e.message); });
    child.on("close", (code, signal) => done(code, signal));
    // `cmd &` leaves the shell's pipes open until the job ends, so "close" never comes; the shell's own exit is what ends the command.
    // A short grace lets the last buffered output arrive, then the pipes are released. The job keeps running; closing the terminal stops its group.
    child.on("exit", (code, signal) => setTimeout(() => { child.stdout?.destroy(); child.stderr?.destroy(); done(code, signal); }, 80));
    if (child.pid) t.pgids.add(child.pid);
    return { pid: child.pid ?? 0 };
  }
  input(id: string, data: string) { const t = this.get(id); if (!t.child?.stdin?.writable) throw new RpcError(APP.badState, "nothing is running to type into"); t.child.stdin.write(data); }
  /** Signals the whole process group: a command that started children (npm run dev) is stopped as a unit. */
  stop(id: string, signal: "INT" | "TERM" | "KILL") {
    const t = this.get(id); const pid = t.running?.pid; if (!pid) return;
    try { process.kill(-pid, `SIG${signal}`); } catch { try { process.kill(pid, `SIG${signal}`); } catch { /* already gone */ } }
  }
  close(id: string) { const t = this.terms.get(id); if (!t) return; this.stop(id, "KILL"); for (const g of t.pgids) { try { process.kill(-g, "SIGKILL"); } catch { /* nothing left */ } } rmSync(t.dir, { recursive: true, force: true }); this.terms.delete(id); }
  list() { return [...this.terms.values()].map((t) => ({ id: t.id, cwd: t.cwd, running: t.running, scrollback: t.scrollback, dropped: t.dropped })); }
  closeAll() { for (const id of [...this.terms.keys()]) this.close(id); }
}
