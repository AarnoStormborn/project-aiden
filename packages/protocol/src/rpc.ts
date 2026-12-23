// Client <-> core protocol, version 1. Source: docs/v2/specs/01-architecture.md §8.
// JSON-RPC 2.0, one JSON object per LF-terminated line on stdio.
import { z } from "zod";
import { envelope } from "./trace.ts";

export const PROTOCOL_VERSION = 1;

export const methods = {
  "session.create": { params: z.object({ cwd: z.string(), mode: z.enum(["ask", "workspace", "full"]).optional(), provider: z.string().optional(), model: z.string().optional(), thinking: z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]).optional() }), result: z.object({ sessionId: z.string() }) },
  "session.setModel": { params: z.object({ sessionId: z.string(), provider: z.string(), model: z.string() }), result: z.null() },
  "session.setThinking": { params: z.object({ sessionId: z.string(), thinking: z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]) }), result: z.null() },
  "session.list": { params: z.object({ project: z.string().optional() }), result: z.object({ sessions: z.array(z.object({ id: z.string(), title: z.string().optional(), updated: z.string() })) }) },
  "session.get": { params: z.object({ sessionId: z.string() }), result: z.unknown() },
  "session.resume": { params: z.object({ sessionId: z.string() }), result: z.null() },
  "session.fork": { params: z.object({ sessionId: z.string(), atSeq: z.number().int() }), result: z.object({ sessionId: z.string() }) },
  "session.delete": { params: z.object({ sessionId: z.string() }), result: z.null() },
  "session.export": { params: z.object({ sessionId: z.string(), format: z.enum(["atif"]), includeMessages: z.boolean().default(false) }), result: z.object({ path: z.string() }) },
  "turn.start": { params: z.object({ sessionId: z.string(), input: z.string() }), result: z.object({ turnId: z.string() }) },
  "turn.steer": { params: z.object({ sessionId: z.string(), input: z.string() }), result: z.null() },
  "turn.queue": { params: z.object({ sessionId: z.string(), input: z.string() }), result: z.null() },
  "turn.interrupt": { params: z.object({ sessionId: z.string() }), result: z.null() },
  "trace.events": { params: z.object({ sessionId: z.string(), fromSeq: z.number().int().default(0), limit: z.number().int().optional(), expand: z.boolean().default(false) }), result: z.object({ events: z.array(envelope), nextSeq: z.number().int() }) },
  "trace.search": { params: z.object({ query: z.string().default(""), limit: z.number().int().default(100), errorsOnly: z.boolean().default(false), status: z.array(z.string()).optional(), project: z.string().optional() }), result: z.unknown() },
  "trace.context": { params: z.object({ sessionId: z.string(), seq: z.number().int() }), result: z.unknown() },
  "trace.blob": { params: z.object({ hash: z.string() }), result: z.object({ base64: z.string() }) },
  "trace.annotate": { params: z.object({ sessionId: z.string(), seq: z.number().int(), note: z.string().default(""), kind: z.enum(["thumbs-up", "thumbs-down", "note", "correction"]).default("note") }), result: z.null() },
  // ---- added for the app (M3 to M5); additive to v1 ----
  "hello": { params: z.object({}), result: z.object({ protocol: z.number().int(), platform: z.string(), hasKey: z.boolean(), defaults: z.object({ provider: z.string().default("anthropic"), model: z.string(), mode: z.enum(["ask", "workspace", "full"]) }) }) },
  "project.forget": { params: z.object({ cwd: z.string() }), result: z.object({ forgotten: z.boolean() }) },
  "project.check": { params: z.object({ path: z.string() }), result: z.object({ path: z.string(), state: z.enum(["folder", "missing", "file", "relative", "empty", "unreadable"]) }) },
  "project.createFolder": { params: z.object({ path: z.string() }), result: z.object({ path: z.string(), state: z.enum(["folder", "missing", "file", "relative", "empty", "unreadable"]) }) },
  "project.list": { params: z.object({}), result: z.object({ projects: z.array(z.object({ id: z.string(), cwd: z.string(), sessions: z.number().int() })) }) },
  "session.setMode": { params: z.object({ sessionId: z.string(), mode: z.enum(["ask", "workspace", "full"]) }), result: z.null() },
  "approval.pending": { params: z.object({ sessionId: z.string().optional() }), result: z.object({ requests: z.array(z.unknown()) }) },
  "approval.respond": { params: z.object({ sessionId: z.string(), callId: z.string(), decision: z.enum(["allow", "deny"]), remember: z.enum(["once", "session", "project"]).default("once") }), result: z.null() },
  "files.tree": { params: z.object({ cwd: z.string(), dir: z.string().default("") }), result: z.object({ entries: z.array(z.object({ name: z.string(), path: z.string(), kind: z.enum(["dir", "file"]), git: z.string().optional() })), isGit: z.boolean() }) },
  "files.read": { params: z.object({ cwd: z.string(), path: z.string() }), result: z.object({ text: z.string().optional(), binary: z.boolean(), size: z.number().int(), truncated: z.boolean(), mtimeMs: z.number().optional() }) },
  "files.write": { params: z.object({ cwd: z.string(), path: z.string(), text: z.string(), expectedMtime: z.number().optional() }), result: z.object({ mtimeMs: z.number() }) },
  // Terminal: a person types, the shell runs it with their rights (like their own terminal). Output comes back as `term.data` / `term.exit` notifications.
  "term.open": { params: z.object({ cwd: z.string() }), result: z.object({ id: z.string(), cwd: z.string() }) },
  "term.run": { params: z.object({ id: z.string(), command: z.string().min(1) }), result: z.object({ pid: z.number().int() }) },
  "term.input": { params: z.object({ id: z.string(), data: z.string() }), result: z.null() },
  "term.stop": { params: z.object({ id: z.string(), signal: z.enum(["INT", "TERM", "KILL"]).default("INT") }), result: z.null() },
  "term.close": { params: z.object({ id: z.string() }), result: z.null() },
  "term.list": { params: z.object({ cwd: z.string().optional() }).default({}), result: z.object({ terminals: z.array(z.object({ id: z.string(), cwd: z.string(), running: z.object({ pid: z.number().int(), command: z.string(), startedAt: z.number() }).nullable(), scrollback: z.string(), dropped: z.number().int() })) }) },
  // Memory: instruction files by scope today; learnings (spec 04) land here later.
  "memory.list": { params: z.object({ cwd: z.string() }), result: z.object({ items: z.array(z.object({ scope: z.enum(["project", "global"]), kind: z.literal("instructions"), name: z.string(), path: z.string(), exists: z.boolean(), bytes: z.number().int() })), learnings: z.array(z.unknown()) }) },
  "memory.read": { params: z.object({ cwd: z.string(), scope: z.enum(["project", "global"]) }), result: z.object({ text: z.string(), exists: z.boolean(), mtimeMs: z.number().optional(), path: z.string() }) },
  "memory.write": { params: z.object({ cwd: z.string(), scope: z.enum(["project", "global"]), text: z.string(), expectedMtime: z.number().optional() }), result: z.object({ mtimeMs: z.number() }) },
  "changes.session": { params: z.object({ sessionId: z.string() }), result: z.object({ files: z.array(z.object({ status: z.string(), path: z.string() })), noSnapshots: z.boolean() }) },
  "changes.diff": { params: z.object({ sessionId: z.string(), path: z.string().optional() }), result: z.object({ patch: z.string() }) },
  "changes.restore": { params: z.object({ sessionId: z.string(), path: z.string() }), result: z.object({ outcome: z.enum(["restored", "deleted"]) }) },
  "comments.send": { params: z.object({ sessionId: z.string(), comments: z.array(z.object({ path: z.string(), line: z.number().int().positive(), text: z.string().min(1), quote: z.string().optional() })).min(1) }), result: z.null() },
  "models.list": { params: z.object({ provider: z.string().optional() }).default({}), result: z.object({ provider: z.string(), models: z.array(z.object({ id: z.string(), provider: z.string(), name: z.string().optional(), contextWindow: z.number().int().optional(), reasoning: z.boolean().optional(), thinkingLevels: z.array(z.string()).optional(), inputPerMTok: z.number().optional(), outputPerMTok: z.number().optional() })) }) },
  // Keys go in, never out: a result carries where a key comes from and its last four characters, nothing else.
  "providers.list": { params: z.object({}), result: z.object({ providers: z.array(z.object({ id: z.string(), name: z.string(), models: z.number().int(), source: z.enum(["stored", "env", "none"]), hint: z.string().optional() })) }) },
  "auth.set": { params: z.object({ provider: z.string(), key: z.string() }), result: z.null() },
  "auth.remove": { params: z.object({ provider: z.string() }), result: z.object({ removed: z.boolean() }) },
  "auth.test": { params: z.object({ provider: z.string(), model: z.string().optional() }), result: z.object({ ok: z.boolean(), model: z.string(), error: z.string().optional() }) },
  // ---- extensions, settings and git (M5); additive ----
  "extensions.list": { params: z.object({ cwd: z.string().optional() }), result: z.unknown() },
  "extensions.trust": { params: z.object({ cwd: z.string(), server: z.string() }), result: z.unknown() },
  "settings.get": { params: z.object({ cwd: z.string().optional() }), result: z.unknown() },
  "settings.update": { params: z.object({ scope: z.enum(["global", "project"]), cwd: z.string().optional(), patch: z.record(z.string(), z.unknown()) }), result: z.unknown() },
  "git.diff": { params: z.object({ cwd: z.string() }), result: z.object({ files: z.array(z.object({ status: z.string(), path: z.string() })), patch: z.string(), notes: z.array(z.string()) }) },
  "git.status": { params: z.object({ cwd: z.string() }), result: z.unknown() },
  "git.branches": { params: z.object({ cwd: z.string() }), result: z.unknown() },
  "git.checkout": { params: z.object({ cwd: z.string(), branch: z.string() }), result: z.unknown() },
  "git.createBranch": { params: z.object({ cwd: z.string(), name: z.string() }), result: z.unknown() },
  "git.commit": { params: z.object({ cwd: z.string(), message: z.string().min(1), paths: z.array(z.string()).optional() }), result: z.unknown() },
  "git.push": { params: z.object({ cwd: z.string() }), result: z.unknown() },
  "pr.list": { params: z.object({ cwd: z.string() }), result: z.unknown() },
  "pr.create": { params: z.object({ cwd: z.string(), title: z.string().min(1), body: z.string().default(""), draft: z.boolean().default(false) }), result: z.unknown() },
} as const;

/** Approval wait. Sent as the notification `approval.request` to every connected client and answered with `approval.respond`
 * (a state, not a request that dies with a connection, so a client that reconnects still sees what is waiting). The turn stays
 * paused until someone answers; it never times out silently. */
export const approvalRequest = {
  method: "approval.request" as const,
  params: z.object({ sessionId: z.string(), callId: z.string(), tool: z.string(), summary: z.string(), diff: z.string().optional(), noCheckpoint: z.boolean().default(false) }),
  result: z.object({ decision: z.enum(["allow", "deny"]), remember: z.enum(["once", "session", "project"]).default("once") }),
};

/** Notifications carry the same records that are written to disk, plus transient deltas (spec 01 §8). */
export const notification = z.union([
  z.object({ jsonrpc: z.literal("2.0"), method: z.literal("event"), params: envelope }),
  z.object({ jsonrpc: z.literal("2.0"), method: z.literal("delta"), params: z.object({ sessionId: z.string(), kind: z.enum(["text", "thinking", "toolcall"]), delta: z.string() }) }),
]);

export const rpcError = z.object({ code: z.number().int(), message: z.string(), data: z.unknown().optional() });
export const ERROR = { parse: -32700, invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602, internal: -32603 } as const;
