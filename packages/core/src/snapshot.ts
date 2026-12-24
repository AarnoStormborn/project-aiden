// Workspace snapshots in a shadow git repo (spec 02 §6): never touches the project's own .git or index.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Kept out of snapshots even when the folder has no .gitignore. Dependency, cache and build-output folders that are large and never hand-edited (a guess at the common ones). */
export const EXCLUDES = [".git", ".aiden", "node_modules", ".venv", "venv", "__pycache__", ".next", ".nuxt", ".turbo", ".cache", ".gradle", "target", ".DS_Store"];
export const STAGE_TIMEOUT_MS = 60_000;
const reason = (e: unknown) => ((e as NodeJS.ErrnoException).code === "ETIMEDOUT" ? `staging the workspace took longer than ${STAGE_TIMEOUT_MS / 1000}s` : (e as Error).message.split("\n")[0]!).slice(0, 200);

export class Snapshotter {
  private gitDir: string;
  private ready = false;
  /** Why the last take or peek returned nothing (a timeout, git missing), so the session can record it instead of dropping it silently. */
  lastError: string | undefined;
  private cwd: string;
  constructor(dataDir: string, projectId: string, cwd: string) { this.cwd = cwd; this.gitDir = join(dataDir, "snapshots", `${projectId}.git`); }

  private git(args: string[], input?: string, timeout?: number): string {
    return execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=aiden", "-c", "user.email=aiden@localhost", "-c", "core.quotepath=off", ...args], {
      cwd: this.cwd, encoding: "utf8", input, ...(timeout ? { timeout } : {}), stdio: ["pipe", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, GIT_DIR: this.gitDir, GIT_WORK_TREE: this.cwd, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" },
    }).trim();
  }

  /** Tree id of the current workspace, or undefined when git is unavailable (the caller records a diagnostic). */
  /** The tree of the workspace right now, without recording it: no commit and no ref, so reading the changes panel does not grow the
   *  snapshot repository (each `take` keeps a commit and a ref). Use `take` at turn boundaries, `peek` to look. */
  peek(): string | undefined {
    try { this.init(); this.stage(); this.lastError = undefined; return this.git(["write-tree"]); } catch (e) { this.lastError = reason(e); return undefined; }
  }

  /**
   * Stage the workspace in the shadow index. No --force: the project's own .gitignore and the excludes below apply, so dependency
   * and build folders are not hashed (spec 02 §6: snapshots do not cover ignored files). With --force this walked a 1.4 GB node_modules
   * and, because git runs synchronously, froze the whole core for minutes. The time cap is a guess (a first snapshot of a large
   * source tree takes seconds; later ones reuse the index); hitting it is reported, not hidden.
   */
  private stage(): void { this.git(["add", "-A", "."], undefined, STAGE_TIMEOUT_MS); }

  private init(): void {
    if (this.ready) return;
    if (!existsSync(this.gitDir)) { mkdirSync(this.gitDir, { recursive: true, mode: 0o700 }); execFileSync("git", ["init", "-q", "--bare", this.gitDir], { stdio: "ignore" }); }
    mkdirSync(join(this.gitDir, "info"), { recursive: true });
    writeFileSync(join(this.gitDir, "info", "exclude"), EXCLUDES.join("\n") + "\n");
    this.ready = true;
  }

  take(): string | undefined {
    try {
      this.init();
      this.stage();
      const tree = this.git(["write-tree"]);
      // A commit keeps the tree reachable so gc cannot drop it while a trace still points at it.
      const commit = this.git(["commit-tree", tree, "-m", "aiden snapshot"]);
      this.git(["update-ref", `refs/aiden/${commit.slice(0, 12)}`, commit]);
      this.lastError = undefined;
      return tree;
    } catch (e) { this.lastError = reason(e); return undefined; }
  }

  /** Files that differ between two trees, with status letters (A, M, D). */
  diff(a: string, b: string): { status: string; path: string }[] {
    const out = this.git(["diff-tree", "-r", "--name-status", "--no-renames", a, b]);
    return out ? out.split("\n").map((l) => { const [status, ...p] = l.split("\t"); return { status: status!, path: p.join("\t") }; }) : [];
  }
  readFile(tree: string, path: string): string | undefined {
    try { return execFileSync("git", ["--git-dir", this.gitDir, "show", `${tree}:${path}`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }); } catch { return undefined; }
  }

  /** Unified diff between two trees, for one path or all. */
  patch(a: string, b: string, path?: string): string {
    try {
      return execFileSync("git", ["--git-dir", this.gitDir, "diff", "--no-color", "--no-renames", "-U3", a, b, ...(path ? ["--", path] : [])], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
    } catch { return ""; }
  }
  /** Put one file back as it was in `tree` (or delete it when it did not exist there). The caller snapshots first so a restore is itself undoable. */
  restore(tree: string, path: string): "restored" | "deleted" {
    if (path.startsWith("/") || path.split("/").includes("..")) throw new Error(`restore: path must stay inside the project: ${path}`);
    const target = join(this.cwd, path);
    const content = this.readBuffer(tree, path);
    if (content === undefined) { rmSync(target, { force: true }); return "deleted"; }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
    return "restored";
  }
  private readBuffer(tree: string, path: string): Buffer | undefined {
    try { return execFileSync("git", ["--git-dir", this.gitDir, "show", `${tree}:${path}`], { maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }); } catch { return undefined; }
  }
}
