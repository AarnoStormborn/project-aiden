// Read-only file tree and viewer for a project (spec 03 §3a). Everything is resolved against the project root and
// real paths: a symlink that leaves the project is not followed.
import { execFileSync } from "node:child_process";
import { existsSync, openSync, readSync, closeSync, readdirSync, realpathSync, statSync, writeFileSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { RpcError, APP } from "./rpc.ts";

export const MAX_VIEW_BYTES = 1024 * 1024; // viewer cap; a bigger file says it is cut (hard rule 3). A guess, not measured.
const HIDDEN = new Set([".git"]);

export function safeJoin(root: string, rel: string): string {
  const rootReal = realpathSync(root);
  const target = resolve(rootReal, rel);
  const real = existsSync(target) ? realpathSync(target) : target;
  if (real !== rootReal && !real.startsWith(rootReal + sep)) throw new RpcError(APP.refused, `${rel} is outside the project`);
  return real;
}

function gitStatus(cwd: string): { isGit: boolean; map: Map<string, string> } {
  try {
    const top = execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const out = execFileSync("git", ["-C", cwd, "status", "--porcelain=v1", "-z", "--untracked-files=all"], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }).toString("utf8");
    const map = new Map<string, string>();
    const parts = out.split("\0");
    for (let i = 0; i < parts.length; i++) {
      const e = parts[i]!; if (e.length < 4) continue;
      const code = e.slice(0, 2).trim() || "M", path = e.slice(3);
      if (e[0] === "R" || e[0] === "C") i++; // the next field is the old name
      map.set(relative(realpathSync(cwd), join(realpathSync(top), path)), code === "??" ? "U" : code[0]!);
    }
    return { isGit: true, map };
  } catch { return { isGit: false, map: new Map() }; }
}

export function tree(cwd: string, dir: string) {
  const abs = safeJoin(cwd, dir);
  const { isGit, map } = gitStatus(cwd);
  const root = realpathSync(cwd);
  const entries = readdirSync(abs, { withFileTypes: true }).filter((e) => !HIDDEN.has(e.name)).map((e) => {
    const path = relative(root, join(abs, e.name));
    const kind = e.isDirectory() ? "dir" as const : "file" as const;
    // a directory takes the status of anything changed below it
    let git = map.get(path);
    if (kind === "dir" && !git) for (const [p, s] of map) if (p.startsWith(path + sep)) { git = s; break; }
    return { name: e.name, path, kind, ...(git ? { git } : {}) };
  }).sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "dir" ? -1 : 1));
  return { entries, isGit };
}

export function readFile(cwd: string, path: string) {
  const abs = safeJoin(cwd, path);
  const st = statSync(abs);
  if (!st.isFile()) throw new RpcError(APP.badState, `${path} is not a file`);
  const fd = openSync(abs, "r");
  try {
    const len = Math.min(st.size, MAX_VIEW_BYTES); const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, 0);
    // Text only if it decodes as UTF-8 without loss: a latin1 file shown as text and saved back would be rewritten with U+FFFD (Rook round 12).
    // A file cut at the view cap may end mid-character, so a failure in the last 3 bytes of a truncated read does not count.
    const lossless = (b: Buffer) => { try { new TextDecoder("utf-8", { fatal: true }).decode(b); return true; } catch { return false; } };
    const cut = st.size > MAX_VIEW_BYTES; const binary = buf.subarray(0, 8192).includes(0) || !(lossless(buf) || (cut && lossless(buf.subarray(0, Math.max(0, buf.length - 3)))));
    return { ...(binary ? {} : { text: buf.toString("utf8") }), binary, size: st.size, truncated: st.size > MAX_VIEW_BYTES, mtimeMs: st.mtimeMs };
  } finally { closeSync(fd); }
}

/** Saving from the editor. A person pressed Save; the model never gets this call. `expectedMtime` is what the editor read:
 *  if the file moved on since (the agent edited it, a shell did), the save is refused instead of overwriting (Rook round 10). */
export function writeTextFile(cwd: string, path: string, text: string, expectedMtime?: number) {
  const abs = safeJoin(cwd, path);
  if (!existsSync(abs)) throw new RpcError(APP.notFound, `${path} does not exist`);
  const st = statSync(abs); if (!st.isFile()) throw new RpcError(APP.badState, `${path} is not a file`);
  if (st.size > MAX_VIEW_BYTES) throw new RpcError(APP.refused, `${path} is larger than the ${MAX_VIEW_BYTES} byte editing limit; edit it elsewhere`);
  if (Buffer.byteLength(text) > MAX_VIEW_BYTES) throw new RpcError(APP.refused, `the text is larger than the ${MAX_VIEW_BYTES} byte editing limit`);
  try { new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(abs)); } catch { throw new RpcError(APP.refused, `${path} is not valid UTF-8 text; saving would corrupt it`); }
  if (expectedMtime !== undefined && Math.abs(st.mtimeMs - expectedMtime) > 1) throw new RpcError(APP.conflict, `${path} changed on disk since you opened it`);
  writeFileSync(abs, text, "utf8");
  return { mtimeMs: statSync(abs).mtimeMs };
}
