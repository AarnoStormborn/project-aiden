import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { afterAll } from "vitest";
import { ScriptedTransport, type ScriptStep, type Transport } from "@aiden/core";
import { Hub, dispatch, type HubOptions } from "../src/index.ts";

const made: string[] = [];
afterAll(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });

export function makeEnv(files: Record<string, string> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "aiden-srv-"))); made.push(root);
  const home = realpathSync(homedir());
  if (root === home || root.startsWith(home + sep)) throw new Error("test dir inside the real home");
  const dataDir = join(root, "data"), cwd = join(root, "proj"), homeDir = join(root, "home");
  mkdirSync(dataDir); mkdirSync(cwd); mkdirSync(homeDir);
  for (const [p, c] of Object.entries(files)) { mkdirSync(dirname(join(cwd, p)), { recursive: true }); writeFileSync(join(cwd, p), c); }
  execFileSync("git", ["init", "-q"], { cwd });
  return { root, dataDir, cwd, home: homeDir };
}

/** A hub driven through the real dispatcher, with a notification log. */
export function makeHub(env: ReturnType<typeof makeEnv>, steps: ScriptStep[] | Transport | null, o: Partial<HubOptions> = {}) {
  const transport = steps === null ? undefined : Array.isArray(steps) ? new ScriptedTransport(steps) : steps;
  const hub = new Hub({ dataDir: env.dataDir, home: env.home, makeTransport: () => transport, sleep: async () => {}, ...o });
  const handlers = hub.handlers(); const notes: { method: string; params: any }[] = [];
  hub.subscribe((method, params) => notes.push({ method, params }));
  let n = 0;
  const call = async (method: string, params: unknown = {}) => {
    const r: any = await dispatch(handlers, JSON.stringify({ jsonrpc: "2.0", id: ++n, method, params }));
    if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code, data: r.error.data });
    return r.result;
  };
  const waitFor = async (pred: () => boolean, ms = 4000) => { const t0 = Date.now(); while (!pred()) { if (Date.now() - t0 > ms) throw new Error("timed out waiting"); await new Promise((r) => setTimeout(r, 5)); } };
  return { hub, call, notes, transport: transport as ScriptedTransport, waitFor, handlers };
}
/** A scripted step that waits for a gate before answering, to hold a turn open. */
export const gate = () => { let open!: () => void; const p = new Promise<void>((r) => { open = r; }); return { p, open }; };
