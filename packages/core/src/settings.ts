// Global and project settings (spec 01 §7, §9). Rules, in one place so they are testable:
//  - the project file may only TIGHTEN what the global one allows: a lower permission mode, fewer MCP tools or skills;
//  - it can never carry credentials, base URLs or headers, or widen the fetch allow list (a cloned repo must not be able to);
//  - what the project file asked for and was refused is reported in `notes`, never silently dropped (AGENTS.md rule 3).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Mode } from "./permissions.ts";

const MODES: Mode[] = ["ask", "workspace", "full"];
export const mcpServerSchema = z.object({
  command: z.string().min(1), args: z.array(z.string()).default([]), env: z.record(z.string(), z.string()).default({}),
  /** Tool names (as the server calls them) that are switched off. The default is on, and the user chooses (spec 01 §7). */
  disabledTools: z.array(z.string()).default([]), disabled: z.boolean().default(false),
});
export const settingsSchema = z.object({
  model: z.string().optional(), provider: z.string().optional(),
  /** The model that names chats. Absent means Auto (the cheapest model of the session's provider). Global only: it spends the person's key. */
  titleModel: z.object({ provider: z.string().min(1), model: z.string().min(1) }).optional(),
  mode: z.enum(["ask", "workspace", "full"]).optional(),
  fetchAllow: z.array(z.string()).optional(),
  skills: z.object({ disabled: z.array(z.string()).default([]) }).optional(),
  mcp: z.object({ servers: z.record(z.string(), mcpServerSchema).default({}) }).optional(),
});
export type Settings = z.infer<typeof settingsSchema>;
export type McpServerConfig = z.infer<typeof mcpServerSchema>;

export interface EffectiveSettings {
  model: string | undefined; provider: string | undefined; titleModel: { provider: string; model: string } | undefined; mode: Mode | undefined; fetchAllow: string[]; disabledSkills: Set<string>;
  mcpServers: Record<string, McpServerConfig & { source: "global" | "project" }>;
  /** What was refused or could not be read, for the settings page. */
  notes: string[];
}
const FORBIDDEN_IN_PROJECT = ["apiKey", "api_key", "baseUrl", "base_url", "headers", "keys", "providers", "provider", "titleModel"];

function readJson(file: string, notes: string[], label: string): Record<string, unknown> {
  if (!existsSync(file)) return {};
  try { const v = JSON.parse(readFileSync(file, "utf8")); return v && typeof v === "object" && !Array.isArray(v) ? v : (notes.push(`${label} settings: expected a JSON object`), {}); }
  catch (e) { notes.push(`${label} settings could not be read: ${(e as Error).message}`); return {}; }
}
function parse(raw: Record<string, unknown>, notes: string[], label: string): Settings {
  const r = settingsSchema.safeParse(raw);
  if (r.success) return r.data;
  notes.push(`${label} settings ignored: ${r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`);
  return {};
}

export const globalSettingsPath = (dataDir: string) => join(dataDir, "settings.json");
export const projectSettingsPath = (cwd: string) => join(cwd, ".aiden", "settings.json");

export function loadSettings(o: { dataDir: string; cwd: string }): EffectiveSettings {
  const notes: string[] = [];
  const g = parse(readJson(globalSettingsPath(o.dataDir), notes, "Global"), notes, "Global");
  const praw = readJson(projectSettingsPath(o.cwd), notes, "Project");
  for (const k of FORBIDDEN_IN_PROJECT) if (k in praw) { notes.push(`Project settings may not set "${k}"; ignored (credentials and endpoints are global only).`); delete praw[k]; }
  const p = parse(praw, notes, "Project");

  let mode = g.mode;
  if (p.mode) {
    const base = g.mode ?? "workspace"; // the default mode is the ceiling when the global file says nothing
    if (MODES.indexOf(p.mode) > MODES.indexOf(base)) notes.push(`Project settings asked for mode "${p.mode}", which is looser than "${base}"; kept "${base}".`);
    else mode = p.mode;
  }
  if (p.fetchAllow?.some((h) => !(g.fetchAllow ?? []).includes(h))) notes.push("Project settings may not add fetch hosts; ignored (only the global list applies).");
  const servers: EffectiveSettings["mcpServers"] = {};
  for (const [n, s] of Object.entries(g.mcp?.servers ?? {})) servers[n] = { ...s, source: "global" };
  for (const [n, s] of Object.entries(p.mcp?.servers ?? {})) {
    if (servers[n]?.source === "global") {
      // a project entry with a global name may only switch things off, never replace the command
      const gs = servers[n]!; servers[n] = { ...gs, disabled: gs.disabled || s.disabled, disabledTools: [...new Set([...gs.disabledTools, ...s.disabledTools])] };
      if (s.command !== gs.command || s.args.join("\0") !== gs.args.join("\0")) notes.push(`Project settings tried to change the command of the global MCP server "${n}"; ignored.`);
    } else servers[n] = { ...s, source: "project" };
  }
  return { model: p.model ?? g.model, provider: g.provider, titleModel: g.titleModel, mode, fetchAllow: g.fetchAllow ?? [], disabledSkills: new Set([...(g.skills?.disabled ?? []), ...(p.skills?.disabled ?? [])]), mcpServers: servers, notes };
}
