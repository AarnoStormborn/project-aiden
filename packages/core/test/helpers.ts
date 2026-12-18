import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { afterAll } from "vitest";
import { Session, type SessionOptions, type Transport, ScriptedTransport, type ScriptStep } from "../src/index.ts";
import { parseRecord } from "@aiden/protocol";
import { readRecords } from "../src/store.ts";

const made: string[] = [];
afterAll(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** Hard rule 5: the data directory is injected and must never be inside the real home folder. */
export function assertOutsideHome(p: string): void {
  const home = realpathSync(homedir()), real = realpathSync(p);
  if (real === home || real.startsWith(home + sep)) throw new Error(`test data dir ${real} is inside the real home ${home}`);
}

export function tmp(prefix = "aiden-test-"): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix))); made.push(d); assertOutsideHome(d); return d;
}
export interface Env { root: string; dataDir: string; cwd: string; home: string }
export function makeEnv(files: Record<string, string> = {}, git = true): Env {
  const root = tmp(); const dataDir = join(root, "data"), cwd = join(root, "proj"), home = join(root, "home");
  mkdirSync(dataDir); mkdirSync(cwd); mkdirSync(home);
  for (const [p, c] of Object.entries(files)) { mkdirSync(dirname(join(cwd, p)), { recursive: true }); writeFileSync(join(cwd, p), c); }
  if (git) execFileSync("git", ["init", "-q"], { cwd });
  return { root, dataDir, cwd, home };
}

export function makeSession(env: Env, steps: ScriptStep[] | Transport, o: Partial<SessionOptions> = {}) {
  const transport = Array.isArray(steps) ? new ScriptedTransport(steps) : steps;
  const s = Session.create({ dataDir: env.dataDir, cwd: env.cwd, home: env.home, transport, sleep: async () => {}, ...o });
  return { s, transport: transport as ScriptedTransport };
}

export const sessionRecords = (s: Session) => readRecords(s.writer.file);
export const types = (s: Session) => sessionRecords(s).map((r) => r.type);
/** Every record in a session file must satisfy the frozen schema and seq must run 0..n-1. */
export function assertValidTrace(file: string): void {
  const recs = readRecords(file);
  recs.forEach((r, i) => { if (r.seq !== i) throw new Error(`seq gap at ${i}`); });
  recs.forEach((r) => parseRecord(JSON.stringify(r)));
}

import { type ToolContext, ShellManager, sandboxAvailable, guardedGet, type ToolDef, type ToolOutput } from "../src/index.ts";
export function toolCtx(env: Env, o: Partial<ToolContext> = {}): ToolContext {
  return {
    cwd: env.cwd, mode: "workspace", home: env.home, dataDir: env.dataDir, signal: new AbortController().signal, seen: new Map(),
    shell: { cwd: env.cwd }, sandboxAvailable: sandboxAvailable(), httpGet: guardedGet, fetchCache: new Map(), shells: new ShellManager(),
    editVariant: "ladder", now: () => Date.now(), ...o,
  };
}
export async function run<A>(t: ToolDef<A>, args: unknown, ctx: ToolContext): Promise<ToolOutput> {
  const parsed = t.schema.parse(args);
  return t.run(parsed, ctx);
}
export const out = (o: ToolOutput) => o.content.map((c) => (c.type === "text" ? c.text : `[image]`)).join("\n");
