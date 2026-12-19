// MCP client over stdio (spec 01 §7). An MCP server is somebody's program running on this machine OUTSIDE the OS sandbox,
// so: a project's server asks on first use and when its command changes; every tool can be switched off; a tool that is not
// marked read-only is shown as something that cannot be undone from the changes panel; the server's environment is the SDK's
// small default plus what the config names (our API key is never inherited).
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { McpServerConfig } from "./settings.ts";
import { text, type Content, type ToolDef, type ToolOutput } from "./tools/types.ts";

export const MCP_CONNECT_TIMEOUT_MS = 15_000; // starting a server and listing its tools; npx-style servers can be slow on first run (a guess)
export const MCP_CALL_TIMEOUT_MS = 120_000; // one tool call; the model is told when it is exceeded (a guess)
export const MCP_OUTPUT_CAP = 50_000; // characters of one result shown to the model; the trace keeps the whole (matches the bash cap in spirit)

export interface McpStatus { name: string; source: "global" | "project"; state: "ready" | "failed" | "disabled"; error?: string; tools: { name: string; fullName: string; description: string; readOnly: boolean; enabled: boolean }[]; hash: string }
export const serverHash = (c: McpServerConfig) => createHash("sha256").update(JSON.stringify([c.command, c.args, c.env])).digest("hex");
export const mcpTrustKey = (cwd: string, name: string, hash: string) => `mcp:${resolve(cwd)}:${name}:${hash}`;
const safe = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, "_");
/** Provider tool names are limited to 64 characters of [a-zA-Z0-9_-]; keep it readable and unique. */
export function mcpToolName(server: string, tool: string): string {
  const full = `mcp__${safe(server)}__${safe(tool)}`; if (full.length <= 64) return full;
  return `${full.slice(0, 55)}_${createHash("sha256").update(full).digest("hex").slice(0, 8)}`;
}

function convert(res: any): ToolOutput {
  const out: Content[] = []; const blocks: any[] = Array.isArray(res?.content) ? res.content : [];
  for (const b of blocks) {
    if (b.type === "text") out.push({ type: "text", text: String(b.text) });
    else if (b.type === "image") out.push({ type: "image", data: String(b.data), mimeType: String(b.mimeType) });
    else out.push({ type: "text", text: `[${b.type} content]\n${JSON.stringify(b).slice(0, 4000)}` });
  }
  if (res?.structuredContent && !blocks.length) out.push({ type: "text", text: JSON.stringify(res.structuredContent) });
  if (!out.length) out.push({ type: "text", text: "(the tool returned nothing)" });
  const full = out.filter((c): c is { type: "text"; text: string } => c.type === "text").map((c) => c.text).join("\n");
  if (full.length > MCP_OUTPUT_CAP) {
    const cut = full.slice(0, MCP_OUTPUT_CAP) + `\n[output cut at ${MCP_OUTPUT_CAP} characters; ${full.length - MCP_OUTPUT_CAP} not shown]`;
    return { content: [{ type: "text", text: cut }, ...out.filter((c) => c.type === "image")], isError: !!res?.isError, truncated: true, fullText: full };
  }
  return { content: out, isError: !!res?.isError };
}

export class McpManager {
  private clients = new Map<string, Client>(); private defs: ToolDef<any>[] = []; readonly status: McpStatus[] = [];
  private cwd: string; private servers: Record<string, McpServerConfig & { source: "global" | "project" }>;
  constructor(o: { cwd: string; servers: Record<string, McpServerConfig & { source: "global" | "project" }> }) { this.cwd = o.cwd; this.servers = o.servers; }

  /** Connect to every enabled server in parallel. A server that fails is reported in `status` and skipped; it never stops the session. */
  async start(): Promise<void> {
    await Promise.all(Object.entries(this.servers).map(([name, cfg]) => this.connect(name, cfg)));
    this.status.sort((a, b) => a.name.localeCompare(b.name));
  }
  private async connect(name: string, cfg: McpServerConfig & { source: "global" | "project" }): Promise<void> {
    const hash = serverHash(cfg); const base = { name, source: cfg.source, hash };
    if (cfg.disabled) { this.status.push({ ...base, state: "disabled", tools: [] }); return; }
    const client = new Client({ name: "aiden", version: "0.0.0" });
    const transport = new StdioClientTransport({ command: cfg.command, args: cfg.args, env: cfg.env, cwd: this.cwd, stderr: "ignore" });
    try {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`did not start within ${MCP_CONNECT_TIMEOUT_MS / 1000} s`)), MCP_CONNECT_TIMEOUT_MS); });
      try { await Promise.race([(async () => { await client.connect(transport); })(), timeout]); } finally { clearTimeout(timer); }
      const listed = await client.listTools();
      this.clients.set(name, client);
      const tools: McpStatus["tools"] = [];
      for (const t of listed.tools) {
        const readOnly = t.annotations?.readOnlyHint === true; const enabled = !cfg.disabledTools.includes(t.name); const fullName = mcpToolName(name, t.name);
        tools.push({ name: t.name, fullName, description: t.description ?? "", readOnly, enabled });
        if (enabled) this.defs.push(this.toolDef(name, cfg, hash, fullName, t as any, readOnly, client));
      }
      this.status.push({ ...base, state: "ready", tools });
    } catch (e) {
      await client.close().catch(() => {});
      this.status.push({ ...base, state: "failed", error: (e as Error).message, tools: [] });
    }
  }
  private toolDef(server: string, cfg: McpServerConfig & { source: "global" | "project" }, hash: string, fullName: string, t: { name: string; description?: string; inputSchema: object }, readOnly: boolean, client: Client): ToolDef<Record<string, unknown>> {
    const cwd = this.cwd;
    return {
      name: fullName, origin: `mcp:${server}`, effect: readOnly ? "read" : "write", readOnly,
      description: `[MCP server "${server}"] ${t.description ?? t.name}`, schema: z.record(z.string(), z.unknown()), jsonSchema: t.inputSchema,
      summary: (a) => `${server}/${t.name} ${JSON.stringify(a).slice(0, 100)}`,
      access: () => ({ reads: [], writes: [], ...(cfg.source === "project" ? { trust: { key: mcpTrustKey(cwd, server, hash), reason: `the project's MCP server "${server}" (${cfg.command} ${cfg.args.join(" ")}) runs as a program on this machine outside the sandbox. Approving trusts this exact command; a changed command asks again` } } : {}) }),
      async run(a, ctx) {
        try { const res = await client.callTool({ name: t.name, arguments: a }, undefined, { signal: ctx.signal, timeout: MCP_CALL_TIMEOUT_MS }); return convert(res); }
        catch (e) { return { ...text(`MCP tool ${server}/${t.name} failed: ${(e as Error).message}`, true) }; }
      },
    };
  }
  tools(): ToolDef<any>[] { return this.defs; }
  async close(): Promise<void> { await Promise.all([...this.clients.values()].map((c) => c.close().catch(() => {}))); this.clients.clear(); }
}
