// Deny-first permission chain (spec 01 §6). Pure functions: given what a call will touch and the mode,
// return allow / ask / deny with the rule that decided. Deny beats allow and nothing downstream may
// upgrade a deny. "Ask" with nobody to ask becomes deny in the loop, never here.
import { realpathSync, existsSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";

export type Mode = "ask" | "workspace" | "full";
export type Effect = "read" | "write" | "exec" | "network";
export interface Access {
  reads: string[]; writes: string[];
  exec?: { command: string; needsNetwork: boolean; sandboxed: boolean };
  fetch?: { url: string; host: string };
  /** A call that runs someone else's content (a project skill or MCP server). It asks on first use and again when that content changes (spec 01 §7); `key` names the content by hash, so a change is a new key. */
  trust?: { key: string; reason: string };
}
export interface Decision { action: "allow" | "ask" | "deny"; rule: string; reason: string }
export interface PolicyConfig {
  mode: Mode; cwd: string; dataDir: string; home: string; fetchAllow: string[];
  /** Remembered approvals for this session/project, keyed by `rememberKey`. */
  remembered: ReadonlySet<string>;
}

/** Resolve a path the way the OS will: absolute, and with symlinks resolved on the nearest existing ancestor. */
export function canonical(p: string, cwd: string): string {
  const abs = isAbsolute(p) ? resolve(p) : resolve(cwd, p);
  let cur = abs; const tail: string[] = [];
  while (!existsSync(cur)) { const up = dirname(cur); if (up === cur) return abs; tail.unshift(cur.slice(up.length + (up.endsWith(sep) ? 0 : 1))); cur = up; }
  return join(realpathSync(cur), ...tail);
}
export const within = (p: string, root: string): boolean => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);

export function protectedReadRoots(home: string, dataDir: string): string[] {
  return [".ssh", ".aws", ".gnupg", ".config/gcloud", ".azure", ".kube", ".docker"].map((d) => join(home, d)).concat([dataDir, join(home, ".netrc")]);
}

export function decide(tool: string, effect: Effect, access: Access, cfg: PolicyConfig): Decision {
  const real = (p: string) => canonical(p, cfg.cwd);
  const cwd = real(cfg.cwd), data = real(cfg.dataDir), home = real(cfg.home);
  const full = cfg.mode === "full";
  const key = rememberKey(tool, effect, { ...access, trust: undefined as never });

  // 1. Hard denies (never upgraded).
  for (const w of access.writes.map(real)) {
    if (within(w, data)) return deny("trace-folder-write", "the trace and settings folder is never writable by a tool");
    if (w.split(sep).includes(".git")) return deny("git-dir-write", ".git is never writable by edit or write; use git through bash");
  }
  if (!full) for (const r of access.reads.map(real)) {
    const hit = protectedReadRoots(home, data).find((root) => within(r, root));
    if (hit) return deny("protected-read", `reading ${hit} is blocked outside full mode (credentials and traces)`);
  }
  // 2. Aiden's own config in a project asks (a skill or setting can change what later runs may do).
  for (const w of access.writes.map(real)) {
    if (within(w, join(cwd, ".aiden"))) return ask(key, cfg, "aiden-config-write", "this changes Aiden's own project settings or skills");
  }
  // 2b. Project extensions ask on first use and when changed. Full mode means no prompts, as everywhere else.
  if (access.trust && !full && !cfg.remembered.has(access.trust.key)) return { action: "ask", rule: "untrusted-extension", reason: access.trust.reason };
  // 3. By effect.
  switch (effect) {
    case "read": return allow("read", "reads are allowed");
    case "write": {
      const outside = access.writes.map(real).some((w) => !within(w, cwd));
      if (full) return allow("full-mode", "full mode: no prompts");
      if (outside) return ask(key, cfg, "write-outside-project", "writes outside the project folder");
      if (cfg.mode === "ask") return ask(key, cfg, "ask-mode-write", "ask mode asks before every change");
      return allow("workspace-write", "edits inside the project run in workspace mode");
    }
    case "exec": {
      const ex = access.exec!;
      if (full) return allow("full-mode", "full mode: no prompts");
      if (ex.needsNetwork) return ask(key, cfg, "needs-network", "the command asked for network access");
      if (/(^|[\s;&|(])git\s+(?:(?:-[Cc]\s+\S+|-\S+)\s+)*(commit|push)\b/.test(ex.command)) return ask(key, cfg, "git-commit", "git commit and push change history that others may see");
      if (!ex.sandboxed) return ask(key, cfg, "no-sandbox", "no OS sandbox is available, so this command would run unconfined");
      return allow("sandboxed-exec", "runs inside the OS sandbox");
    }
    case "network": {
      if (full) return allow("full-mode", "full mode: no prompts");
      const host = access.fetch!.host.toLowerCase();
      if (cfg.fetchAllow.some((h) => host === h || host.endsWith("." + h))) return allow("fetch-allowlist", `${host} is on the fetch allow list`);
      return ask(key, cfg, "fetch", `fetching ${access.fetch!.url}: a URL is opaque and its query can carry data out`);
    }
  }
}

const allow = (rule: string, reason: string): Decision => ({ action: "allow", rule, reason });
const deny = (rule: string, reason: string): Decision => ({ action: "deny", rule, reason });
function ask(key: string, cfg: PolicyConfig, rule: string, reason: string): Decision {
  return cfg.remembered.has(key) ? allow(`remembered:${rule}`, "approved earlier and remembered") : { action: "ask", rule, reason };
}

/** What a remembered approval matches. Deliberately narrow: one tool and one target, never "all bash". */
export function rememberKey(tool: string, effect: Effect, a: Access): string {
  if (effect === "exec") return `${tool}:${a.exec!.command}`;
  if (effect === "network") return `${tool}:${a.fetch!.host}`;
  return `${tool}:${[...a.writes].sort().join("|")}`;
}
