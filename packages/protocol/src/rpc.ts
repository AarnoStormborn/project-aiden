// Client <-> core protocol, version 1. Source: docs/v2/specs/01-architecture.md §8.
// JSON-RPC 2.0, one JSON object per LF-terminated line on stdio.
import { z } from "zod";
import { envelope } from "./trace.ts";

export const PROTOCOL_VERSION = 1;

export const methods = {
  "session.create": { params: z.object({ cwd: z.string(), mode: z.enum(["ask", "workspace", "full"]).optional() }), result: z.object({ sessionId: z.string() }) },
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
  "trace.events": { params: z.object({ sessionId: z.string(), fromSeq: z.number().int().default(0), limit: z.number().int().optional() }), result: z.object({ events: z.array(envelope), nextSeq: z.number().int() }) },
  "trace.search": { params: z.object({ query: z.string(), limit: z.number().int().default(50) }), result: z.unknown() },
  "trace.blob": { params: z.object({ hash: z.string() }), result: z.object({ base64: z.string() }) },
  "trace.annotate": { params: z.object({ sessionId: z.string(), seq: z.number().int(), note: z.string() }), result: z.null() },
} as const;

/** Server-initiated request. The turn is paused until the client replies; it never times out silently. */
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
