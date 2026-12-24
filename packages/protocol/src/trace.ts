// Trace record format, version 1. Source of truth: docs/v2/specs/02-traces.md §3-§4.
// Frozen at M0: adding a record type or an optional field is allowed; renaming or removing is not,
// without bumping `v` (spec 02 §1). Unknown record types must be preserved by readers, not rejected.
import { z } from "zod";

export const TRACE_FORMAT_VERSION = 1;

const hash = z.string().regex(/^[0-9a-f]{64}$/, "sha256 hex"); // blob reference
const usage = z.object({
  input: z.number().int().nonnegative(),
  output: z.number().int().nonnegative(),
  cacheRead: z.number().int().nonnegative().default(0),
  cacheWrite: z.number().int().nonnegative().default(0),
  reasoning: z.number().int().nonnegative().optional(),
  raw: z.unknown().optional(), // provider's own numbers, kept as received
});

/** One schema per record type. `data` shapes follow the table in spec 02 §4. */
export const recordData = {
  "session.start": z.object({
    project: z.string(), cwd: z.string(),
    git: z.object({ commit: z.string(), branch: z.string(), dirty: z.boolean() }).optional(),
    harness: z.object({ version: z.string(), build: z.string() }),
    source: z.enum(["chat", "cli", "eval", "import"]),
    forkOf: z.object({ sessionId: z.string(), seq: z.number().int() }).optional(),
  }),
  "session.meta": z.object({
    title: z.string().optional(), pinned: z.boolean().optional(),
    tags: z.array(z.string()).optional(), archived: z.boolean().optional(),
  }),
  "context.set": z.object({
    systemRef: hash, toolsRef: hash,
    extensions: z.array(z.object({ id: z.string(), version: z.string(), hash })).default([]),
    skills: z.array(z.object({ id: z.string(), hash })).default([]),
    learnings: z.array(z.object({ id: z.string(), version: z.number().int(), hash })).default([]),
  }),
  "turn.start": z.object({ input: z.string(), attachmentRefs: z.array(hash).default([]), messageRef: hash.optional() }),
  "turn.end": z.object({
    status: z.enum(["done", "interrupted", "error", "limit"]), message: z.string().optional(),
    stopReason: z.string(), snapshotBefore: z.string().optional(), snapshotAfter: z.string().optional(),
  }),
  "llm.start": z.object({
    provider: z.string(), model: z.string(), params: z.record(z.string(), z.unknown()),
    thinking: z.string().optional(), partRefs: z.array(hash), requestHash: hash,
    attempt: z.number().int().min(1),
    purpose: z.enum(["main", "compaction", "learning", "title"]),
  }),
  "llm.end": z.object({
    servedModel: z.string(), responseId: z.string().optional(),
    outputRefs: z.array(hash), finishReason: z.string(), usage,
    cost: z.object({ total: z.number(), priceVersion: z.string(), fromProvider: z.boolean() }),
    ttftMs: z.number().optional(), durationMs: z.number(),
  }),
  "llm.error": z.object({
    class: z.enum(["rate_limit", "overloaded", "auth", "bad_request", "network", "truncated", "other"]),
    status: z.number().int().optional(), message: z.string(), retryDelayMs: z.number().optional(), partialRef: hash.optional(), willRetry: z.boolean().optional(),
  }),
  "tool.start": z.object({ callId: z.string(), name: z.string(), origin: z.string(), args: z.unknown(), readOnly: z.boolean().optional() }),
  "tool.end": z.object({
    callId: z.string(), error: z.string().optional(), truncated: z.boolean(),
    resultRef: hash.optional(), renderedRef: hash.optional(),
    exitCode: z.number().int().optional(), durationMs: z.number(),
  }),
  approval: z.object({
    callId: z.string(), decision: z.enum(["allow", "deny"]),
    decidedBy: z.enum(["user", "rule", "mode", "flag", "no-one-to-ask"]),
    rule: z.string().optional(), diffRef: hash.optional(), waitMs: z.number().optional(),
  }),
  "file.change": z.object({
    path: z.string(), op: z.enum(["create", "modify", "delete", "rename"]),
    beforeRef: hash.optional(), afterRef: hash.optional(),
  }),
  snapshot: z.object({ tree: z.string(), baseCommit: z.string().optional() }),
  "context.compact": z.object({
    summaryRef: hash, replacedFromSeq: z.number().int(), replacedToSeq: z.number().int(),
    tokensBefore: z.number().int(), tokensAfter: z.number().int(), reason: z.string(),
  }),
  notice: z.object({ text: z.string(), why: z.string() }),
  "extension.effect": z.object({ extensionId: z.string(), hook: z.string(), beforeRef: hash.optional(), afterRef: hash.optional() }),
  "learning.injected": z.object({ learningId: z.string(), version: z.number().int(), reason: z.string(), tokens: z.number().int() }),
  "learning.opened": z.object({ learningId: z.string(), version: z.number().int(), reason: z.string(), tokens: z.number().int() }),
  "agent.spawn": z.object({ childSessionId: z.string(), model: z.string(), budget: z.unknown().optional() }),
  "agent.end": z.object({ childSessionId: z.string(), usage }),
  command: z.object({ kind: z.enum(["model", "undo", "mode", "other"]), detail: z.unknown().optional() }),
  diagnostic: z.object({ level: z.enum(["debug", "info", "warn", "error"]), code: z.string(), message: z.string() }),
  // Added after format v1 was frozen (an added record type is allowed): a person's mark on a step or a line (spec 03 §3 screen 3, §3a).
  mark: z.object({
    kind: z.enum(["thumbs-up", "thumbs-down", "note", "correction", "comment"]),
    targetSeq: z.number().int().nonnegative().optional(), note: z.string().optional(),
    path: z.string().optional(), line: z.number().int().positive().optional(), batchId: z.string().optional(),
  }),
  // Added after format v1 was frozen: the name a small model gave the session. The latest one with a `title` wins; a record with only `error` says the attempt failed.
  "session.title": z.object({
    title: z.string().optional(), provider: z.string(), model: z.string(), auto: z.boolean(), cost: z.number().nonnegative().optional(), error: z.string().optional(),
  }),
} as const;

export type RecordType = keyof typeof recordData;

export const envelope = z.object({
  v: z.literal(TRACE_FORMAT_VERSION),
  seq: z.number().int().nonnegative(), // +1 per session file
  id: z.string(),
  ts: z.iso.datetime(), // wall clock, UTC; durations come from a monotonic clock
  type: z.string(),
  session_id: z.string(),
  turn_id: z.string().optional(),
  span_id: z.string().optional(),
  parent_span_id: z.string().optional(),
  data: z.record(z.string(), z.unknown()),
  redactions: z.array(z.object({ path: z.string(), kind: z.string() })).optional(),
});
export type Envelope = z.infer<typeof envelope>;

export type ParsedRecord =
  | { known: true; type: RecordType; envelope: Envelope; data: unknown }
  | { known: false; envelope: Envelope };

/** Parse one JSONL line. Unknown types are kept (known:false) so newer files stay readable. */
export function parseRecord(line: string): ParsedRecord {
  const env = envelope.parse(JSON.parse(line));
  const schema = (recordData as Record<string, z.ZodType>)[env.type];
  if (!schema) return { known: false, envelope: env };
  return { known: true, type: env.type as RecordType, envelope: env, data: schema.parse(env.data) };
}

/** A session file is valid when seq runs 0,1,2,… with no gap (spec 02 §3). */
export function checkSequence(records: readonly Envelope[]): string | undefined {
  for (let i = 0; i < records.length; i++) if (records[i]!.seq !== i) return `seq gap at line ${i}: expected ${i}, got ${records[i]!.seq}`;
  return undefined;
}
