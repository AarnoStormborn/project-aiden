// Read-only file tree and viewer for a project (spec 03 §3a). Everything is resolved against the project root and
// real paths: a symlink that leaves the project is not followed.
import { execFileSync } from "node:child_process";
import { existsSync, openSync, readSync, closeSync, readdirSync, realpathSync, statSync } from "node:fs";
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
    const binary = buf.subarray(0, 8192).includes(0);
    return { ...(binary ? {} : { text: buf.toString("utf8") }), binary, size: st.size, truncated: st.size > MAX_VIEW_BYTES };
  } finally { closeSync(fd); }
}
