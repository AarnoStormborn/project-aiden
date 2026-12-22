import { chmodSync, mkdirSync, mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { textReply } from "@aiden/core";
import { makeEnv, makeHub } from "./helpers.ts";
import { checkFolder, createFolder, expandPath, folderProblem } from "../src/folders.ts";

const home = mkdtempSync(join(tmpdir(), "aiden-home-")); // the real home folder is never touched (AGENTS.md rule 5)

test("~ and ~/x mean the injected home folder, and whitespace around a path is dropped", () => {
  expect(expandPath("~", home)).toBe(home); expect(expandPath("~/work/app", home)).toBe(join(home, "work/app")); expect(expandPath("  /a/b  ", home)).toBe("/a/b"); expect(expandPath("~user/x", home)).toBe("~user/x");
});
test("a folder, a missing path, a file, a relative path and nothing are told apart", () => {
  writeFileSync(join(home, "f.txt"), "x");
  expect(checkFolder(home, home).state).toBe("folder"); expect(checkFolder("~", home)).toEqual({ path: home, state: "folder" });
  expect(checkFolder(join(home, "nope"), home).state).toBe("missing"); expect(checkFolder(join(home, "f.txt"), home).state).toBe("file");
  expect(checkFolder("some/dir", home).state).toBe("relative"); expect(checkFolder("   ", home).state).toBe("empty");
});
test("a trailing slash and dot segments collapse to one canonical path, so one folder is one project", () => {
  expect(checkFolder(`${home}/`, home).path).toBe(home); expect(checkFolder(join(home, "a", "..", ""), home).path).toBe(home);
});
test("creating makes missing folders with their parents, and refuses a file, a relative path or an existing folder's recreation", () => {
  const c = createFolder("~/new/deep/project", home); expect(c).toEqual({ path: join(home, "new/deep/project"), state: "folder" }); expect(existsSync(c.path)).toBe(true);
  expect(createFolder(join(home, "f.txt"), home).state).toBe("file"); expect(createFolder("rel/x", home).state).toBe("relative"); expect(createFolder(home, home).state).toBe("folder");
});
test("each problem has a plain message that names the path, and a usable folder has none", () => {
  expect(folderProblem({ path: "/x", state: "missing" })).toContain("/x does not exist"); expect(folderProblem({ path: "/x", state: "file" })).toContain("is a file");
  expect(folderProblem({ path: "r", state: "relative" })).toMatch(/Start with \/ or ~/); expect(folderProblem({ path: "/x", state: "folder" })).toBeUndefined();
});

test("the hub refuses a file or a relative path as a session folder, and a trailing slash opens the same project as without", async () => {
  const env = makeEnv({ "a.txt": "x" }); const h = makeHub(env, [textReply("x")], { env: {} });
  await expect(h.call("session.create", { cwd: join(env.cwd, "a.txt") })).rejects.toThrow(/is a file, not a folder/);
  await expect(h.call("session.create", { cwd: "some/dir" })).rejects.toThrow(/not a full path/);
  await h.call("session.create", { cwd: `${env.cwd}/` }); await h.call("session.create", { cwd: env.cwd });
  expect((await h.call("project.list", {})).projects).toHaveLength(1); await h.hub.close();
});
test("project.check reports a folder's state and project.createFolder makes a missing one, only for the person's explicit call", async () => {
  const env = makeEnv(); const h = makeHub(env, [], { env: {} }); const target = join(env.root, "brand/new");
  expect(await h.call("project.check", { path: target })).toEqual({ path: target, state: "missing" });
  expect(await h.call("project.createFolder", { path: target })).toEqual({ path: target, state: "folder" });
  expect((await h.call("project.check", { path: target })).state).toBe("folder");
  await expect(h.call("project.createFolder", { path: "rel/x" })).rejects.toThrow(/not a full path/);
  const { sessionId } = await h.call("session.create", { cwd: target }); expect(sessionId).toBeTruthy(); await h.hub.close();
});

test("extensions.list without a folder is the global view: global skills and servers only, never a project's", async () => {
  const { mkdirSync, writeFileSync: wf } = await import("node:fs");
  const env = makeEnv(); const h = makeHub(env, [], { env: {} });
  mkdirSync(join(env.dataDir, "skills/gskill"), { recursive: true }); wf(join(env.dataDir, "skills/gskill/SKILL.md"), "---\nname: gskill\ndescription: global one\n---\nbody\n");
  mkdirSync(join(env.cwd, ".agents/skills/pskill"), { recursive: true }); wf(join(env.cwd, ".agents/skills/pskill/SKILL.md"), "---\nname: pskill\ndescription: project one\n---\nbody\n");
  await h.call("session.create", { cwd: env.cwd }); // makes the folder an open project
  const g = await h.call("extensions.list", {}); expect(g.skills.map((s: any) => s.name)).toEqual(["gskill"]); expect(g.skills[0].source).toBe("global");
  const p = await h.call("extensions.list", { cwd: env.cwd }); expect(p.skills.map((s: any) => s.name).sort()).toEqual(["gskill", "pskill"]); await h.hub.close();
});

test.skipIf(process.getuid?.() === 0)("a folder the person cannot open is refused with its own message, not accepted and then failing every tool call", () => {
  const d = join(home, "locked"); mkdirSync(d); chmodSync(d, 0o000);
  try { const c = checkFolder(d, home); expect(c.state).toBe("unreadable"); expect(folderProblem(c)).toMatch(/no permission/); } finally { chmodSync(d, 0o700); }
});
