import { z } from "zod";
import { fail, text, type ToolDef, type ToolOutput } from "./types.ts";
import { capOutput } from "./shell.ts";

const DEFAULT_TIMEOUT_S = 120, MAX_TIMEOUT_S = 3600; // agreed: 2 minutes by default, up to 1 hour on request
const args = z.object({
  command: z.string().optional(),
  timeout_s: z.number().int().min(1).max(MAX_TIMEOUT_S).optional(),
  network: z.boolean().optional(), reason: z.string().optional(),
  session: z.string().optional(), action: z.enum(["poll", "stop", "input"]).optional(), input: z.string().optional(),
}).refine((a) => a.command || (a.session && a.action), { message: "give a command, or a session and an action (poll, stop, input)" });
type A = z.infer<typeof args>;

export const bashTool: ToolDef<A> = {
  name: "bash", schema: args as unknown as z.ZodType<A>, effect: "exec", readOnly: false,
  description: `Run a shell command (new process each time; only the working directory persists). Waits up to timeout_s (default ${DEFAULT_TIMEOUT_S}); a command still running then becomes a session: call bash again with session and action poll, input or stop. Network is off; set network true with a reason to ask for it. Output is capped to head and tail; the full output is kept.`,
  access: (a, ctx) => ({ reads: [], writes: [], exec: { command: a.command ?? `${a.action} ${a.session}`, needsNetwork: !!a.network, sandboxed: ctx.mode !== "full" && ctx.sandboxAvailable } }),
  summary: (a) => (a.command ? `bash: ${a.command.length > 80 ? a.command.slice(0, 80) + "…" : a.command}` : `bash ${a.action} ${a.session}`),
  async run(a, ctx): Promise<ToolOutput> {
    if (!a.command) {
      const p = ctx.shells.procs.get(a.session!);
      if (!p) return fail(`No shell session ${a.session}. It may have finished and been collected.`);
      if (a.action === "stop") { await ctx.shells.kill(p); const out = ctx.shells.output(p); ctx.shells.release(p); const c = capOutput(out); return { ...text(`${c.shown}\n[session ${p.id} stopped]`), truncated: c.truncated, fullText: out }; }
      if (a.action === "input") { p.child.stdin!.write(a.input ?? ""); await ctx.shells.wait(p, 500, ctx.signal); }
      else await ctx.shells.wait(p, Math.min((a.timeout_s ?? 5), 60) * 1000, ctx.signal);
      return report(a, ctx, p, true);
    }
    const sandbox = ctx.mode !== "full" && ctx.sandboxAvailable ? { cwd: ctx.cwd, mode: ctx.mode, home: ctx.home, dataDir: ctx.dataDir, ...(a.network ? { network: true } : {}) } : undefined;
    const p = ctx.shells.start({ command: a.command, cwd: ctx.shell.cwd, env: process.env, ...(sandbox ? { sandbox } : {}) });
    const how = await ctx.shells.wait(p, (a.timeout_s ?? DEFAULT_TIMEOUT_S) * 1000, ctx.signal);
    if (how === "aborted") { await ctx.shells.kill(p); const out = ctx.shells.output(p); ctx.shells.release(p); const c = capOutput(out); return { ...fail(`${c.shown}\n[interrupted: the command was killed]`), truncated: c.truncated, fullText: out }; }
    return report(a, ctx, p, how === "timeout");
  },
};

function report(a: A, ctx: Parameters<NonNullable<typeof bashTool.run>>[1], p: ReturnType<typeof ctx.shells.start>, background: boolean): ToolOutput {
  const full = ctx.shells.output(p);
  if (!p.done) {
    const fresh = a.command ? full : ctx.shells.newOutput(p);
    if (a.command) p.readOffset = full.length;
    const c = capOutput(fresh);
    return { ...text(`${c.shown}\n[still running after ${Math.round((ctx.now() - p.startedAt) / 1000)}s; session ${p.id}. Call bash with session "${p.id}" and action poll, input or stop]`), truncated: c.truncated, fullText: fresh };
  }
  const cwd = ctx.shells.finalCwd(p);
  if (cwd) ctx.shell.cwd = cwd;
  const shown = background && !a.command ? ctx.shells.newOutput(p) : full;
  ctx.shells.release(p);
  const c = capOutput(shown);
  const status = p.signal ? `killed by ${p.signal}` : `exit code ${p.exitCode}`;
  return { ...text(`${c.shown}${c.shown.endsWith("\n") || !c.shown ? "" : "\n"}[${status}]`, (p.exitCode ?? 1) !== 0), truncated: c.truncated, fullText: full, ...(p.exitCode !== null ? { exitCode: p.exitCode } : {}) };
}
