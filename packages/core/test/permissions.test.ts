import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { canonical, decide, type Access, type Effect, type Mode, type PolicyConfig } from "../src/permissions.ts";
import { makeEnv } from "./helpers.ts";

const env = makeEnv();
const cfg = (mode: Mode, extra: Partial<PolicyConfig> = {}): PolicyConfig => ({ mode, cwd: env.cwd, dataDir: env.dataDir, home: env.home, fetchAllow: [], remembered: new Set(), ...extra });
const acc = (a: Partial<Access>): Access => ({ reads: [], writes: [], ...a });
const exec = (command: string, o: { net?: boolean; sandboxed?: boolean } = {}) => acc({ exec: { command, needsNetwork: !!o.net, sandboxed: o.sandboxed ?? true } });
const d = (tool: string, e: Effect, a: Access, mode: Mode, extra?: Partial<PolicyConfig>) => decide(tool, e, a, cfg(mode, extra));

describe("path rules", () => {
  test.each(["ask", "workspace", "full"] as Mode[])("%s: .git is never writable by a tool", (m) => {
    expect(d("edit", "write", acc({ writes: [join(env.cwd, ".git", "hooks", "pre-commit")] }), m).action).toBe("deny");
    expect(d("write", "write", acc({ writes: [join(env.cwd, ".git", "config")] }), m).rule).toBe("git-dir-write");
  });
  test.each(["ask", "workspace", "full"] as Mode[])("%s: the trace folder is never writable", (m) => {
    expect(d("write", "write", acc({ writes: [join(env.dataDir, "sessions", "x")] }), m).rule).toBe("trace-folder-write");
  });
  test("credential folders and the trace folder are unreadable except in full mode", () => {
    for (const p of [join(env.home, ".ssh", "id_rsa"), join(env.home, ".aws", "credentials"), join(env.dataDir, "auth.json"), join(env.home, ".netrc")]) {
      expect(d("read", "read", acc({ reads: [p] }), "workspace").rule).toBe("protected-read");
      expect(d("read", "read", acc({ reads: [p] }), "ask").action).toBe("deny");
      expect(d("read", "read", acc({ reads: [p] }), "full").action).toBe("allow");
    }
  });
  test("an ordinary read, inside or outside the project, is allowed", () => {
    expect(d("read", "read", acc({ reads: [join(env.cwd, "a.ts")] }), "workspace").action).toBe("allow");
    expect(d("read", "read", acc({ reads: ["/etc/hosts"] }), "workspace").action).toBe("allow");
  });
  test("a symlink inside the project that points at ~/.ssh does not hide the target", () => {
    mkdirSync(join(env.home, ".ssh"), { recursive: true });
    symlinkSync(join(env.home, ".ssh"), join(env.cwd, "link"));
    expect(d("read", "read", acc({ reads: [join(env.cwd, "link", "id_rsa")] }), "workspace").rule).toBe("protected-read");
  });
  test("dot-dot segments are resolved before the check", () => {
    expect(canonical("../x", env.cwd)).not.toContain("..");
    expect(d("write", "write", acc({ writes: [join(env.cwd, "a", "..", "..", "evil")] }), "workspace").rule).toBe("write-outside-project");
  });
  test("writing Aiden's own project settings asks, even in workspace mode", () => {
    expect(d("write", "write", acc({ writes: [join(env.cwd, ".aiden", "skills", "x.md")] }), "workspace").rule).toBe("aiden-config-write");
  });
});

describe("modes", () => {
  const inProject = acc({ writes: [join(env.cwd, "src", "a.ts")] });
  test("workspace allows edits inside the project; ask mode asks; full allows", () => {
    expect(d("edit", "write", inProject, "workspace").action).toBe("allow");
    expect(d("edit", "write", inProject, "ask").action).toBe("ask");
    expect(d("edit", "write", inProject, "full").action).toBe("allow");
  });
  test("workspace asks before writing outside the project", () => {
    expect(d("write", "write", acc({ writes: ["/tmp/elsewhere.txt"] }), "workspace").rule).toBe("write-outside-project");
  });
  test("sandboxed commands run without asking; unsandboxed ones ask", () => {
    expect(d("bash", "exec", exec("ls"), "workspace").action).toBe("allow");
    expect(d("bash", "exec", exec("ls", { sandboxed: false }), "workspace").rule).toBe("no-sandbox");
  });
  test("a command that wants the network asks, with the reason in the rule", () => {
    expect(d("bash", "exec", exec("curl x", { net: true }), "workspace").rule).toBe("needs-network");
  });
  test.each(["git commit -m x", "git push origin main", "ls && git commit -am y", "git -C sub commit -m z"])("git history changes ask: %s", (c) => {
    expect(d("bash", "exec", exec(c), "workspace").rule).toBe("git-commit");
  });
  test.each(["git status", "git diff", "git log --oneline", "echo commit", "git add ."])("other commands do not trip the commit rule: %s", (c) => {
    expect(d("bash", "exec", exec(c), "workspace").action).toBe("allow");
  });
  test("full mode never asks for commands, even git commit and network", () => {
    expect(d("bash", "exec", exec("git commit -m x", { net: true }), "full").action).toBe("allow");
  });
  test("every fetch asks unless the host is on the allow list; subdomains of allowed hosts count", () => {
    const f = (host: string) => acc({ fetch: { url: `https://${host}/p`, host } });
    expect(d("web_fetch", "network", f("example.com"), "workspace").rule).toBe("fetch");
    expect(d("web_fetch", "network", f("docs.example.com"), "workspace", { fetchAllow: ["example.com"] }).action).toBe("allow");
    expect(d("web_fetch", "network", f("badexample.com"), "workspace", { fetchAllow: ["example.com"] }).action).toBe("ask");
  });
  test("a remembered approval turns an ask into an allow for that exact target only", () => {
    const a = exec("git commit -m x");
    const first = d("bash", "exec", a, "workspace");
    expect(first.action).toBe("ask");
    const key = "bash:git commit -m x";
    expect(d("bash", "exec", a, "workspace", { remembered: new Set([key]) }).action).toBe("allow");
    expect(d("bash", "exec", exec("git commit -m other"), "workspace", { remembered: new Set([key]) }).action).toBe("ask");
  });
  test("a remembered approval can never upgrade a deny", () => {
    const a = acc({ writes: [join(env.cwd, ".git", "config")] });
    expect(d("edit", "write", a, "workspace", { remembered: new Set([`edit:${join(env.cwd, ".git", "config")}`]) }).action).toBe("deny");
  });
});
