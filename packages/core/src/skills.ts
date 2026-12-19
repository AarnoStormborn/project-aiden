// Agent Skills (SKILL.md), spec 01 §7. A skill is a folder with a SKILL.md: frontmatter (name, description) and a body.
// Only the catalog (name + description) is in the system prompt; the `skill` tool loads the body on demand.
// Global skills live in <dataDir>/skills, project skills in <project>/.agents/skills. A project skill is somebody else's
// text that steers the model, so it asks on first use and again when its content changes (the trust key holds its hash).
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import type { PromptSection } from "./prompt.ts";
import { fail, text, type ToolDef } from "./tools/types.ts";

export interface Skill { name: string; description: string; dir: string; file: string; body: string; hash: string; source: "global" | "project" }
export interface SkillDiagnostic { dir: string; problem: string }
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/; // Agent Skills spec: lowercase letters, digits, single hyphens; max 64
export const SKILL_BODY_CAP = 64 * 1024; // one skill load's budget in the context; larger bodies are cut and the cut is stated (a guess, see docs/v2/LATER.md)
export const SKILL_CATALOG_MAX = 100; // catalog entries shown to the model; more are listed as a count

/** A small YAML subset: `key: value`, quoted values, and `>`/`|` blocks. Enough for the frontmatter of real SKILL.md files; anything else is a diagnostic, not a guess. */
export function parseFrontmatter(src: string): { meta: Record<string, string>; body: string } | undefined {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(src); if (!m) return undefined;
  const meta: Record<string, string> = {}; const lines = m[1]!.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(lines[i]!); if (!kv) continue; let v = kv[2]!.trim();
    if (/^[>|][+-]?$/.test(v)) { const fold = v[0] === ">"; const buf: string[] = []; while (i + 1 < lines.length && /^\s+\S|^\s*$/.test(lines[i + 1]!) && !/^[A-Za-z][\w-]*:/.test(lines[i + 1]!)) buf.push(lines[++i]!.trim()); v = buf.join(fold ? " " : "\n").trim(); }
    else if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    meta[kv[1]!] = v;
  }
  return { meta, body: m[2]! };
}

export function discoverSkills(o: { dataDir: string; cwd: string }): { skills: Skill[]; diagnostics: SkillDiagnostic[] } {
  const skills: Skill[] = [], diagnostics: SkillDiagnostic[] = []; const seen = new Set<string>();
  // project skills first so that a name clash is reported against the one that would shadow a global skill
  for (const [root, source] of [[join(o.cwd, ".agents", "skills"), "project"], [join(o.dataDir, "skills"), "global"]] as const) {
    if (!existsSync(root)) continue;
    for (const entry of readdirSync(root).sort()) {
      const dir = join(root, entry); let st; try { st = lstatSync(dir); } catch { continue; }
      if (st.isSymbolicLink()) { diagnostics.push({ dir, problem: "a symlinked skill folder is ignored" }); continue; }
      if (!st.isDirectory()) continue; const file = join(dir, "SKILL.md"); if (!existsSync(file)) continue;
      if (lstatSync(file).isSymbolicLink()) { diagnostics.push({ dir, problem: "SKILL.md is a symlink; ignored" }); continue; }
      const raw = readFileSync(file, "utf8"); const fm = parseFrontmatter(raw);
      if (!fm) { diagnostics.push({ dir, problem: "SKILL.md has no frontmatter (--- name/description ---)" }); continue; }
      const { name, description } = fm.meta;
      if (!name || !NAME.test(name) || name.length > 64) { diagnostics.push({ dir, problem: `invalid name ${JSON.stringify(name ?? "")}: use lowercase letters, digits and single hyphens, up to 64` }); continue; }
      if (name !== entry) { diagnostics.push({ dir, problem: `name "${name}" must match its folder "${entry}"` }); continue; }
      if (!description || description.length > 1024) { diagnostics.push({ dir, problem: description ? "description is longer than 1024 characters" : "description is missing" }); continue; }
      if (seen.has(name)) { diagnostics.push({ dir, problem: `a ${source} skill named "${name}" is shadowed by one with the same name found earlier` }); continue; }
      seen.add(name); skills.push({ name, description, dir, file, body: fm.body, hash: createHash("sha256").update(raw).digest("hex"), source });
    }
  }
  return { skills, diagnostics };
}

export function skillCatalog(skills: Skill[]): PromptSection | undefined {
  if (!skills.length) return undefined;
  const shown = skills.slice(0, SKILL_CATALOG_MAX);
  const lines = shown.map((s) => `- ${s.name}${s.source === "project" ? " (project)" : ""}: ${s.description.replace(/\s+/g, " ").slice(0, 300)}`);
  return { id: "skills", text: ["# Skills", "Skills are procedures written down for recurring tasks. When one matches the task, load it with the `skill` tool before you start, then follow it. A skill may name files in its folder; load those with `skill` and a `file`.", ...lines, ...(skills.length > shown.length ? [`(${skills.length - shown.length} more not shown)`] : [])].join("\n") };
}

export const skillTrustKey = (cwd: string, s: Skill) => `skill:${resolve(cwd)}:${s.name}:${s.hash}`;

/** The `skill` tool. Reading a file inside a skill's folder is allowed through it, so a global skill's bundled files are reachable even though the data folder is otherwise unreadable. */
export function skillTool(skills: Skill[], cwd: string): ToolDef<{ name: string; file?: string | undefined }> {
  const by = new Map(skills.map((s) => [s.name, s]));
  return {
    name: "skill", origin: "skill", effect: "read", readOnly: true,
    description: `Load a skill (a written procedure) by name, or one of its files. Available: ${skills.map((s) => s.name).join(", ") || "none"}.`,
    schema: z.object({ name: z.string().describe("the skill's name"), file: z.string().optional().describe("a file inside the skill's folder, relative to it; omit to load SKILL.md") }),
    summary: (a) => `skill ${a.name}${a.file ? ` / ${a.file}` : ""}`,
    access(a) {
      const s = by.get(a.name);
      if (s?.source !== "project") return { reads: [], writes: [] };
      return { reads: [], writes: [], trust: { key: skillTrustKey(cwd, s), reason: `the project skill "${s.name}" is text from this repository that will steer the model${a.file ? ` (loading ${a.file})` : ""}; its content hash is ${s.hash.slice(0, 12)}` } };
    },
    async run(a) {
      const s = by.get(a.name); if (!s) return fail(`No skill named "${a.name}". Available: ${skills.map((x) => x.name).join(", ") || "none"}.`);
      let raw: string; try { raw = readFileSync(s.file, "utf8"); } catch (e) { return fail(`Could not read the skill: ${(e as Error).message}`); }
      if (createHash("sha256").update(raw).digest("hex") !== s.hash) return fail(`The skill "${s.name}" changed on disk after this session started, so it was not loaded. Start a new session to use the new version.`);
      if (!a.file) { const body = s.body.length > SKILL_BODY_CAP ? s.body.slice(0, SKILL_BODY_CAP) + `\n\n[skill cut at ${SKILL_BODY_CAP} characters; ${s.body.length - SKILL_BODY_CAP} not shown. Load the rest through its files.]` : s.body; return { ...text(`# Skill: ${s.name}\nFolder: ${s.dir}\n\n${body}`), ...(s.body.length > SKILL_BODY_CAP ? { truncated: true, fullText: s.body } : {}) }; }
      const target = resolve(s.dir, a.file); const root = realpathSync(s.dir);
      if (!existsSync(target)) return fail(`No file ${a.file} in the skill "${s.name}".`);
      const real = realpathSync(target); if (real !== root && !real.startsWith(root + sep)) return fail(`${a.file} resolves outside the skill's folder; refused.`);
      if (!statSync(real).isFile()) return fail(`${a.file} is not a file.`);
      const buf = readFileSync(real); if (buf.includes(0)) return fail(`${relative(s.dir, real)} is a binary file.`);
      const t = buf.toString("utf8"); return t.length > SKILL_BODY_CAP ? { ...text(t.slice(0, SKILL_BODY_CAP) + "\n[cut]"), truncated: true, fullText: t } : text(t);
    },
  };
}
