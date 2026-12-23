// Git and pull-request actions for the changes panel (spec 03 §3a). These are buttons the PERSON presses: they are RPC
// methods for the app, and are never given to the model as tools. GitHub goes through the `gh` command-line tool, so
// there is no login of our own. Commands run with execFile and an argument array, never a shell.
import { execFile } from "node:child_process";
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { safeJoin } from "./files.ts";
import { RpcError, APP } from "./rpc.ts";

export interface GitTools { git: string; gh: string; env?: NodeJS.ProcessEnv }
const TIMEOUT_MS = 60_000; // push and gh can wait on the network; a minute is a guess, reported as a timeout when exceeded

function run(bin: string, args: string[], cwd: string, env: NodeJS.ProcessEnv | undefined, what: string): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { cwd, env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: "0" }, timeout: TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve({ stdout: String(stdout), stderr: String(stderr) });
      const e = err as NodeJS.ErrnoException & { killed?: boolean };
      if (e.code === "ENOENT") return reject(new RpcError(APP.badState, bin === "gh" || bin.endsWith("/gh") ? "The GitHub CLI (`gh`) is not installed or not on PATH. Install it and run `gh auth login`." : `${bin} is not installed`));
      if (e.killed) return reject(new RpcError(APP.badState, `${what} timed out after ${TIMEOUT_MS / 1000} s`));
      reject(new RpcError(APP.badState, `${what} failed: ${(String(stderr).trim() || String(stdout).trim() || e.message).slice(0, 1500)}`));
    });
  });
}

export interface GitStatus { isRepo: boolean; branch?: string; upstream?: string; ahead: number; behind: number; changed: { status: string; path: string }[]; remote?: string }

export async function gitStatus(t: GitTools, cwd: string): Promise<GitStatus> {
  try { await run(t.git, ["rev-parse", "--is-inside-work-tree"], cwd, t.env, "git"); } catch { return { isRepo: false, ahead: 0, behind: 0, changed: [] }; }
  const porcelain = (await run(t.git, ["status", "--porcelain=v2", "--branch", "-z"], cwd, t.env, "git status")).stdout.split("\0").filter(Boolean);
  const s: GitStatus = { isRepo: true, ahead: 0, behind: 0, changed: [] };
  for (let i = 0; i < porcelain.length; i++) {
    const l = porcelain[i]!;
    if (l.startsWith("# branch.head ")) s.branch = l.slice(14); else if (l.startsWith("# branch.upstream ")) s.upstream = l.slice(18);
    else if (l.startsWith("# branch.ab ")) { const m = /\+(\d+) -(\d+)/.exec(l); if (m) { s.ahead = Number(m[1]); s.behind = Number(m[2]); } }
    else if (l.startsWith("1 ")) { const f = l.split(" "); s.changed.push({ status: f[1]!.replace(".", "").slice(0, 1) || "M", path: f.slice(8).join(" ") }); }
    else if (l.startsWith("2 ")) { const f = l.split(" "); s.changed.push({ status: "R", path: f.slice(9).join(" ") }); i++; } // a rename carries its old path in the next entry
    else if (l.startsWith("? ")) s.changed.push({ status: "U", path: l.slice(2) });
  }
  try { s.remote = (await run(t.git, ["remote", "get-url", "origin"], cwd, t.env, "git remote")).stdout.trim(); } catch { /* no remote */ }
  return s;
}

export interface WorktreeDiff { files: { status: string; path: string }[]; patch: string; /** what was left out, in words; empty when nothing was */ notes: string[] }
/** Caps, each named in `notes` when hit (AGENTS.md rule 3). All three are guesses at what the viewer stays responsive with. */
const MAX_PATCH_BYTES = 2 * 1024 * 1024, MAX_UNTRACKED_FILES = 100, MAX_UNTRACKED_BYTES = 256 * 1024;

/** Everything uncommitted in the folder against HEAD, as one unified patch: tracked changes from git, and each untracked text file written
 *  as an all-added diff (git does not diff files it does not track). This is what a person means by "what changed", unlike the per-session
 *  snapshot diff, which is empty once the session that made the edits is over. Read-only. */
export async function gitWorktreeDiff(t: GitTools, cwd: string): Promise<WorktreeDiff> {
  const st = await gitStatus(t, cwd); if (!st.isRepo) throw new RpcError(APP.badState, "this folder is not a git repository");
  const notes: string[] = []; let patch = "";
  try { patch = (await run(t.git, ["-c", "core.quotepath=off", "diff", "HEAD", "--no-color", "--no-ext-diff", "-M", "--"], cwd, t.env, "git diff")).stdout; }
  catch { try { patch = (await run(t.git, ["-c", "core.quotepath=off", "diff", "--cached", "--no-color", "--no-ext-diff", "--"], cwd, t.env, "git diff")).stdout; } catch { notes.push("Could not read tracked changes (the repository has no commits yet?)."); } }
  const untracked = st.changed.filter((c) => c.status === "U");
  for (const [i, c] of untracked.entries()) {
    if (i >= MAX_UNTRACKED_FILES) { notes.push(`${untracked.length - MAX_UNTRACKED_FILES} more new files are not shown.`); break; }
    let abs: string; try { abs = safeJoin(cwd, c.path); } catch { continue; }
    try {
      const size = statSync(abs).size; if (!statSync(abs).isFile()) continue;
      if (size > MAX_UNTRACKED_BYTES) { patch += `diff --git a/${c.path} b/${c.path}\nnew file mode 100644\nBinary files /dev/null and b/${c.path} differ\n`; notes.push(`${c.path} is new and large (${size} bytes); its content is not shown.`); continue; }
      const fd = openSync(abs, "r"); let buf: Buffer; try { buf = Buffer.alloc(size); readSync(fd, buf, 0, size, 0); } finally { closeSync(fd); }
      if (buf.subarray(0, 8192).includes(0)) { patch += `diff --git a/${c.path} b/${c.path}\nnew file mode 100644\nBinary files /dev/null and b/${c.path} differ\n`; continue; }
      const text = buf.toString("utf8"); const lines = text.length ? text.replace(/\n$/, "").split("\n") : [];
      patch += `diff --git a/${c.path} b/${c.path}\nnew file mode 100644\n--- /dev/null\n+++ b/${c.path}\n` + (lines.length ? `@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => "+" + l).join("\n")}\n` : "");
    } catch { /* unreadable or vanished between status and read: skipped */ }
  }
  if (patch.length > MAX_PATCH_BYTES) { patch = patch.slice(0, patch.lastIndexOf("\ndiff --git", MAX_PATCH_BYTES) > 0 ? patch.lastIndexOf("\ndiff --git", MAX_PATCH_BYTES) + 1 : MAX_PATCH_BYTES); notes.push("The diff is very large; the files after this point are not shown."); }
  return { files: st.changed, patch, notes };
}

export interface BranchList { isRepo: boolean; current?: string; branches: string[]; dirty: number }
export async function gitBranches(t: GitTools, cwd: string): Promise<BranchList> {
  const s = await gitStatus(t, cwd); if (!s.isRepo) return { isRepo: false, branches: [], dirty: 0 };
  const out = (await run(t.git, ["for-each-ref", "--format=%(refname:short)", "--sort=-committerdate", "refs/heads"], cwd, t.env, "git branches")).stdout;
  return { isRepo: true, ...(s.branch && s.branch !== "(detached)" ? { current: s.branch } : {}), branches: out.split("\n").map((l) => l.trim()).filter(Boolean), dirty: s.changed.length };
}
/** Switch to an existing local branch. The name must be one git lists (never a flag or a path), and git itself refuses a switch that would overwrite changes. */
export async function gitCheckout(t: GitTools, cwd: string, branch: string): Promise<BranchList> {
  const have = (await gitBranches(t, cwd)).branches; if (!have.includes(branch)) throw new Error(`no local branch named ${branch}`);
  await run(t.git, ["checkout", branch, "--"], cwd, t.env, "git checkout"); return gitBranches(t, cwd);
}
export async function gitCreateBranch(t: GitTools, cwd: string, name: string): Promise<BranchList> {
  const n = name.trim(); if (!n || n.startsWith("-")) throw new Error("that is not a valid branch name");
  try { await run(t.git, ["check-ref-format", "--branch", n], cwd, t.env, "git check-ref-format"); } catch { throw new Error(`"${n}" is not a valid branch name`); }
  if ((await gitBranches(t, cwd)).branches.includes(n)) throw new Error(`a branch named ${n} already exists`);
  await run(t.git, ["checkout", "-b", n], cwd, t.env, "git checkout -b"); return gitBranches(t, cwd);
}

export async function gitCommit(t: GitTools, cwd: string, message: string, paths?: string[]): Promise<{ commit: string }> {
  const st = await gitStatus(t, cwd); if (!st.isRepo) throw new RpcError(APP.badState, "this folder is not a git repository");
  const files = paths?.length ? paths : st.changed.map((c) => c.path);
  if (!files.length) throw new RpcError(APP.badState, "there is nothing to commit");
  for (const f of files) if (f.startsWith("-") || f.includes("\0")) throw new RpcError(APP.refused, `refusing the path ${JSON.stringify(f)}`);
  await run(t.git, ["add", "--", ...files], cwd, t.env, "git add");
  await run(t.git, ["commit", "-m", message, "--", ...files], cwd, t.env, "git commit");
  return { commit: (await run(t.git, ["rev-parse", "--short", "HEAD"], cwd, t.env, "git rev-parse")).stdout.trim() };
}

export async function gitPush(t: GitTools, cwd: string): Promise<{ output: string }> {
  const st = await gitStatus(t, cwd); if (!st.branch || st.branch === "(detached)") throw new RpcError(APP.badState, "there is no branch to push");
  const args = st.upstream ? ["push"] : ["push", "--set-upstream", "origin", st.branch];
  const r = await run(t.git, args, cwd, t.env, "git push"); return { output: (r.stderr + r.stdout).trim().slice(0, 2000) };
}

export interface PrRow { number: number; title: string; url: string; branch: string; draft: boolean; state: string; author?: string; review?: string; comments: number; checks: { passed: number; failed: number; pending: number; failing: string[] } }
export function summarizeChecks(rollup: any[] | undefined): PrRow["checks"] {
  const c = { passed: 0, failed: 0, pending: 0, failing: [] as string[] };
  for (const x of rollup ?? []) {
    const concl = String(x.conclusion ?? x.state ?? "").toUpperCase(), status = String(x.status ?? "").toUpperCase();
    if (["SUCCESS", "NEUTRAL", "SKIPPED"].includes(concl)) c.passed++;
    else if (["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(concl)) { c.failed++; c.failing.push(String(x.name ?? x.context ?? "check")); }
    else if (concl === "" || ["PENDING", "EXPECTED"].includes(concl) || (status && status !== "COMPLETED")) c.pending++;
    else c.pending++; // an unknown state is shown as pending, not as passing
  }
  return c;
}
export async function prList(t: GitTools, cwd: string): Promise<{ prs: PrRow[] }> {
  const r = await run(t.gh, ["pr", "list", "--limit", "30", "--json", "number,title,url,headRefName,isDraft,state,author,reviewDecision,comments,statusCheckRollup"], cwd, t.env, "gh pr list");
  let rows: any[]; try { rows = JSON.parse(r.stdout || "[]"); } catch { throw new RpcError(APP.badState, "`gh pr list` did not return JSON"); }
  return { prs: rows.map((x) => ({ number: x.number, title: x.title, url: x.url, branch: x.headRefName, draft: !!x.isDraft, state: x.state, ...(x.author?.login ? { author: x.author.login } : {}), ...(x.reviewDecision ? { review: x.reviewDecision } : {}), comments: Array.isArray(x.comments) ? x.comments.length : 0, checks: summarizeChecks(x.statusCheckRollup) })) };
}
export async function prCreate(t: GitTools, cwd: string, o: { title: string; body: string; draft: boolean }): Promise<{ url: string }> {
  const args = ["pr", "create", "--title", o.title, "--body", o.body, ...(o.draft ? ["--draft"] : [])];
  const r = await run(t.gh, args, cwd, t.env, "gh pr create"); const url = r.stdout.trim().split("\n").at(-1) ?? ""; return { url };
}
