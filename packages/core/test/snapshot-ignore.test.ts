import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { Snapshotter } from "../src/index.ts";
import { makeEnv } from "./helpers.ts";

const files = (tree: string, dataDir: string, pid: string) =>
  execFileSync("git", ["--git-dir", join(dataDir, "snapshots", `${pid}.git`), "ls-tree", "-r", "--name-only", tree], { encoding: "utf8" }).split("\n").filter(Boolean);

describe("what a snapshot covers", () => {
  test("files the project ignores, and dependency folders, stay out of the snapshot", () => {
    const env = makeEnv(); const put = (p: string, c: string) => { mkdirSync(join(env.cwd, p, ".."), { recursive: true }); writeFileSync(join(env.cwd, p), c); };
    execFileSync("git", ["init", "-q"], { cwd: env.cwd });
    put(".gitignore", "secrets.env\nbuild-out/\n"); put("src/a.ts", "a"); put("secrets.env", "KEY=1"); put("build-out/x.js", "x"); put("node_modules/dep/i.js", "d");
    const tree = new Snapshotter(env.dataDir, "p1", env.cwd).take()!;
    expect(files(tree, env.dataDir, "p1").sort()).toEqual([".gitignore", "src/a.ts"]);
  });
  test("a folder with no .gitignore still skips the usual dependency and cache folders", () => {
    const env = makeEnv(); const put = (p: string, c: string) => { mkdirSync(join(env.cwd, p, ".."), { recursive: true }); writeFileSync(join(env.cwd, p), c); };
    put("main.py", "x"); put("node_modules/a/b.js", "x"); put(".next/cache/c", "x"); put("__pycache__/m.pyc", "x");
    const tree = new Snapshotter(env.dataDir, "p2", env.cwd).take()!;
    expect(files(tree, env.dataDir, "p2")).toEqual(["main.py"]);
  });
});
