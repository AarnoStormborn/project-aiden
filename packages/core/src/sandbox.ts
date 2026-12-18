// OS sandbox for shell commands via @anthropic-ai/sandbox-runtime (spec 01 §6, S3).
// S3 findings baked in: .git stays writable except hooks/config so `git commit` works; network off;
// credential folders unreadable. `uv` is known to crash inside the macOS sandbox (S3 log).
import { existsSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { platform } from "node:os";
import { spawnSync } from "node:child_process";
import { protectedReadRoots, type Mode } from "./permissions.ts";

export interface SandboxSpec { cwd: string; mode: Mode; home: string; dataDir: string; extraWrite?: string[]; network?: boolean }

/** Path of srt's JavaScript entry; it is run with the current node, so no PATH or .bin lookup is needed. */
export function srtBinary(): string | undefined {
  try {
    const pkg = createRequire(import.meta.url).resolve("@anthropic-ai/sandbox-runtime/package.json");
    const cli = join(dirname(pkg), "dist", "cli.js");
    return existsSync(cli) ? cli : undefined;
  } catch { return undefined; }
}

let probed: boolean | undefined;
/** True when a trivial command really runs inside the sandbox on this machine (probed once). */
export function sandboxAvailable(): boolean {
  if (probed !== undefined) return probed;
  const bin = srtBinary();
  if (!bin || !["darwin", "linux"].includes(platform())) return (probed = false);
  const dir = mkdtempSync(join(tmpdir(), "aiden-probe-"));
  try {
    const f = join(dir, "s.json"); writeFileSync(f, JSON.stringify(settings({ cwd: dir, mode: "workspace", home: dir, dataDir: join(dir, "d") })));
    const r = spawnSync(process.execPath, [bin, "--settings", f, "-c", "true"], { timeout: 15000 });
    probed = r.status === 0;
  } catch { probed = false; } finally { rmSync(dir, { recursive: true, force: true }); }
  return probed;
}

export function settings(s: SandboxSpec): object {
  const cwd = realpathSync(s.cwd);
  return {
    network: { allowedDomains: s.network ? ["*"] : [], deniedDomains: [] },
    filesystem: {
      denyRead: protectedReadRoots(s.home, s.dataDir),
      // ask mode: the project is read-only to commands (spec 01 §6); workspace mode: writable.
      allowWrite: s.mode === "ask" ? [...(s.extraWrite ?? [])] : [cwd, ...(s.extraWrite ?? [])],
      denyWrite: [join(cwd, ".git", "hooks"), join(cwd, ".git", "config"), join(cwd, ".aiden"), s.dataDir],
    },
  };
}

/** Write a settings file and return argv to run `command` under the sandbox. Caller removes `dir`. */
export function wrap(command: string, s: SandboxSpec): { argv: string[]; dir: string } {
  const bin = srtBinary();
  if (!bin) throw new Error("sandbox-runtime not installed");
  const dir = mkdtempSync(join(tmpdir(), "aiden-sbx-"));
  const f = join(dir, "settings.json");
  writeFileSync(f, JSON.stringify(settings({ ...s, extraWrite: [...(s.extraWrite ?? []), realpathSync(dir)] })));
  return { argv: [process.execPath, bin, "--settings", f, "-c", command], dir };
}
