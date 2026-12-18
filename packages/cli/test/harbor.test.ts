// Conformance against Harbor's own ATIF validator and the adapter's import, when Harbor is installed
// (bench/setup.sh creates bench/.venv). Skipped otherwise so the suite stays runnable without Python.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { startFake } from "../../core/test/fake-anthropic.ts";

const root = join(import.meta.dirname, "..", "..", "..");
const py = process.env.HARBOR_PYTHON ?? join(root, "bench", ".venv", "bin", "python");
const have = existsSync(py);
const made: string[] = []; afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const sh = (cmd: string, args: string[], env: Record<string, string> = {}, cwd?: string) => new Promise<{ code: number | null; out: string; err: string }>((res) => {
  const c = spawn(cmd, args, { env: { PATH: process.env.PATH!, ...env }, cwd }); let out = "", err = ""; c.stdout.on("data", (d) => (out += d)); c.stderr.on("data", (d) => (err += d)); c.on("close", (code) => res({ code, out, err }));
});

describe.runIf(have)("Harbor conformance", () => {
  test("the adapter imports and registers as an ATIF agent named aiden", async () => {
    const r = await sh(py, ["-c", "from bench.adapter.aiden_agent import Aiden; print(Aiden.name(), Aiden.capabilities.atif)"], { PYTHONPATH: root }, root);
    expect(r.err).toBe(""); expect(r.out.trim()).toBe("aiden True");
  });
  test("a trajectory from a real CLI run (thinking, parallel tool calls, an error result, cache tokens) passes Harbor's own validator", async () => {
    const d = realpathSync(mkdtempSync(join(tmpdir(), "aiden-harbor-"))); made.push(d); mkdirSync(join(d, "p")); writeFileSync(join(d, "p", "a.txt"), "x\n");
    const fake = await startFake([
      { thinking: "plan", text: "reading", calls: [{ id: "c1", name: "read", input: { path: "a.txt" } }, { id: "c2", name: "read", input: { path: "missing.txt" } }, { id: "c3", name: "bash", input: { command: "echo hi" } }], input: 800, cacheRead: 300, output: 40 },
      { text: "all done", input: 900, cacheRead: 700, output: 8 },
    ]);
    const traj = join(d, "trajectory.json");
    const run = await sh(process.execPath, [join(root, "packages", "cli", "src", "bin.ts"), "run", "--mode", "full", "--cwd", join(d, "p"), "--data-dir", join(d, "data"), "--atif", traj, "--thinking", "low", "go"], { ANTHROPIC_API_KEY: "k", AIDEN_BASE_URL: fake.url });
    expect(run.code).toBe(0); await fake.close();
    const v = await sh(py, ["-m", "harbor.utils.trajectory_validator", traj]);
    expect(v.err + v.out).toMatch(/valid/i); expect(v.code).toBe(0);
  }, 60_000);
  test("Harbor's validator rejects what ours rejects (a bad step_id), so the two agree", async () => {
    const d = realpathSync(mkdtempSync(join(tmpdir(), "aiden-harbor-"))); made.push(d);
    const f = join(d, "bad.json"); writeFileSync(f, JSON.stringify({ schema_version: "ATIF-v1.8", agent: { name: "a", version: "1" }, steps: [{ step_id: 2, source: "user", message: "hi" }] }));
    expect((await sh(py, ["-m", "harbor.utils.trajectory_validator", f])).code).not.toBe(0);
  }, 30_000);
});
