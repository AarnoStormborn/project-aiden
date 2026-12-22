// Turns a session's records into rows for the trace page (spec 03 §3 screens 3-6). Pure; tested on real records.
import type { Rec } from "./model.ts";

export type SpanKind = "turn" | "llm" | "tool" | "approval" | "file" | "notice" | "error" | "snapshot" | "command" | "mark" | "other";
export interface Span {
  seq: number; endSeq: number; kind: SpanKind; label: string; detail: string;
  /** milliseconds from the first record of the session */ startMs: number; durMs: number;
  status: "ok" | "error" | "running" | "denied" | "info";
  /** the step exited 0 but its output reads like a failure (a wrapper such as `; echo exit=$?` hides the real code); a hint, never an error */ warn?: string;
  turnSeq?: number; callId?: string; tokens?: number; costUsd?: number; model?: string; attempt?: number;
}
export interface Timeline { spans: Span[]; totalMs: number; errors: number[]; totalCostUsd: number; totalTokens: number; files: { seq: number; path: string; op: string }[]; byCall: Map<string, number>; bySeq: Map<number, number> }

const ms = (a: string, b: string) => Math.max(0, Date.parse(a) - Date.parse(b));

/** Output that says a command failed although the tool reported success. Only a hint: the exit code the harness saw is still shown as it was. */
export function looksFailed(output: unknown): string | undefined {
  if (typeof output !== "string" || !output) return undefined;
  const code = /\bexit(?: code)?[=: ]+([1-9]\d*)\b/i.exec(output.replace(/\n\[exit code 0\]\s*$/, "")); if (code) return `The output says exit ${code[1]}, but the command wrapper returned 0.`;
  if (/command not found|Traceback \(most recent call last\)|No such file or directory|Permission denied/.test(output)) return "The output contains an error message, but the command returned 0.";
  return undefined;
}

export function buildTimeline(records: Rec[]): Timeline {
  const t0 = records[0]?.ts ?? ""; const spans: Span[] = []; const open = new Map<string, number>(); // key -> index in spans
  const files: Timeline["files"] = []; let cost = 0, tokens = 0; let turnSeq: number | undefined;
  for (const r of records) {
    const d = r.data; const start = ms(r.ts, t0);
    switch (r.type) {
      case "turn.start": turnSeq = r.seq; open.set("turn", spans.length); spans.push({ seq: r.seq, endSeq: r.seq, kind: "turn", label: "turn", detail: String(d.input ?? "").replace(/\s+/g, " ").slice(0, 200), startMs: start, durMs: 0, status: "running", turnSeq: r.seq }); break;
      case "turn.end": { const i = open.get("turn"); if (i !== undefined) { const s = spans[i]!; s.endSeq = r.seq; s.durMs = start - s.startMs; s.status = d.status === "done" ? "ok" : d.status === "interrupted" ? "info" : "error"; open.delete("turn"); } break; }
      case "llm.start": open.set(`llm:${r.span_id ?? r.seq}`, spans.length); spans.push({ seq: r.seq, endSeq: r.seq, kind: "llm", label: `model call`, detail: `${d.model ?? ""}${d.attempt > 1 ? ` (attempt ${d.attempt})` : ""}`, startMs: start, durMs: 0, status: "running", ...(turnSeq !== undefined ? { turnSeq } : {}), model: d.model, attempt: d.attempt }); break;
      case "llm.end": case "llm.error": {
        const i = open.get(`llm:${r.span_id ?? ""}`) ?? [...open.entries()].filter(([k]) => k.startsWith("llm:")).at(-1)?.[1]; if (i === undefined) break;
        const s = spans[i]!; s.endSeq = r.seq; s.durMs = d.durationMs ?? start - s.startMs;
        if (r.type === "llm.end") { s.status = "ok"; const u = d.usage ?? {}; const tk = (u.input ?? 0) + (u.output ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0), c = d.cost?.total ?? 0; s.tokens = tk; s.costUsd = c; cost += c; tokens += tk; s.detail += `  ${tk} tokens`; }
        else { s.status = "error"; s.detail += `  ${d.class ?? "error"}${d.status ? " " + d.status : ""}: ${String(d.message ?? "").slice(0, 120)}`; }
        for (const [k, v] of open) if (v === i) open.delete(k); break;
      }
      case "tool.start": open.set(`tool:${d.callId}`, spans.length); spans.push({ seq: r.seq, endSeq: r.seq, kind: "tool", label: d.name, detail: summarize(d.name, d.args), startMs: start, durMs: 0, status: "running", callId: d.callId, ...(turnSeq !== undefined ? { turnSeq } : {}) }); break;
      case "tool.end": { const i = open.get(`tool:${d.callId}`); if (i === undefined) break; const s = spans[i]!; s.endSeq = r.seq; s.durMs = d.durationMs ?? start - s.startMs; if (s.status !== "denied") s.status = d.error ? "error" : "ok"; if (s.status === "ok" && s.label === "bash") { const w = looksFailed(r.x?.output); if (w) s.warn = w; } if (d.error) s.detail += `  → ${String(d.error).slice(0, 120)}`; open.delete(`tool:${d.callId}`); break; }
      case "approval": { const i = [...spans].reverse().findIndex((s) => s.callId === d.callId); const idx = i < 0 ? -1 : spans.length - 1 - i; spans.push({ seq: r.seq, endSeq: r.seq, kind: "approval", label: d.decision === "allow" ? "approved" : "declined", detail: `${d.rule ?? ""} by ${d.decidedBy}${d.waitMs ? `, waited ${Math.round(d.waitMs)} ms` : ""}`, startMs: start, durMs: d.waitMs ?? 0, status: d.decision === "allow" ? "ok" : "denied", callId: d.callId, ...(turnSeq !== undefined ? { turnSeq } : {}) }); if (idx >= 0 && d.decision === "deny") spans[idx]!.status = "denied"; break; }
      case "file.change": files.push({ seq: r.seq, path: d.path, op: d.op }); spans.push({ seq: r.seq, endSeq: r.seq, kind: "file", label: String(d.op ?? "change"), detail: d.path, startMs: start, durMs: 0, status: "info", ...(turnSeq !== undefined ? { turnSeq } : {}) }); break;
      case "notice": spans.push({ seq: r.seq, endSeq: r.seq, kind: "notice", label: "notice", detail: String(d.text ?? ""), startMs: start, durMs: 0, status: "info" }); break;
      case "diagnostic": spans.push({ seq: r.seq, endSeq: r.seq, kind: d.level === "error" ? "error" : "notice", label: "diagnostic", detail: String(d.message ?? ""), startMs: start, durMs: 0, status: d.level === "error" ? "error" : "info" }); break;
      case "snapshot": spans.push({ seq: r.seq, endSeq: r.seq, kind: "snapshot", label: "snapshot", detail: String(d.tree ?? "").slice(0, 10), startMs: start, durMs: 0, status: "info" }); break;
      case "command": spans.push({ seq: r.seq, endSeq: r.seq, kind: "command", label: String(d.kind), detail: d.detail ? JSON.stringify(d.detail).slice(0, 120) : "", startMs: start, durMs: 0, status: "info" }); break;
      case "mark": spans.push({ seq: r.seq, endSeq: r.seq, kind: "mark", label: String(d.kind), detail: `${d.note ?? ""}${d.path ? ` ${d.path}:${d.line}` : ""}`, startMs: start, durMs: 0, status: "info" }); break;
      case "session.start": case "session.meta": case "context.set": spans.push({ seq: r.seq, endSeq: r.seq, kind: "other", label: r.type, detail: r.type === "session.start" ? String(d.cwd ?? "") : "", startMs: start, durMs: 0, status: "info" }); break;
      default: spans.push({ seq: r.seq, endSeq: r.seq, kind: "other", label: r.type, detail: "", startMs: start, durMs: 0, status: "info" });
    }
  }
  const last = records.at(-1); const totalMs = last ? ms(last.ts, t0) : 0;
  for (const s of spans) if (s.status === "running" && (s.kind === "turn" || s.kind === "llm" || s.kind === "tool")) s.durMs = Math.max(0, totalMs - s.startMs); // unfinished: drawn to the end of the trace, flagged "running"
  const byCall = new Map<string, number>(), bySeq = new Map<number, number>();
  spans.forEach((s, i) => { bySeq.set(s.seq, i); if (s.callId && s.kind === "tool") byCall.set(s.callId, i); });
  return { spans, totalMs, errors: spans.flatMap((s, i) => (s.status === "error" ? [i] : [])), totalCostUsd: cost, totalTokens: tokens, files, byCall, bySeq };
}

function summarize(name: string, a: any): string {
  const v = (k: string) => (typeof a?.[k] === "string" ? (a[k] as string) : "");
  return name === "bash" ? v("command").split("\n")[0]!.slice(0, 160) : name === "grep" ? v("pattern") : v("path") || v("url") || v("pattern") || JSON.stringify(a ?? {}).slice(0, 100);
}

/** Index of the next error after `from` (wrapping), or -1 when there is none. */
export function nextError(tl: Timeline, from: number): number {
  if (!tl.errors.length) return -1; return tl.errors.find((i) => i > from) ?? tl.errors[0]!;
}

/** The "story strip": one row per turn, one node per model call, tool call or file change, in record order. Every node is one existing span
 *  (a node with no source record is impossible by construction). A tool that was declined shows as a denied node, not a separate approval.
 *  `after` marks the first model call following a failed or declined tool: that is the only inference made (the model's next call is shown as
 *  reacting to the failure), so the UI draws it as an arrow only there. docs/v2/report/design-review.html, round 7. */
export interface StoryNode { index: number; seq: number; kind: "llm" | "tool" | "file"; name: string; status: Span["status"]; after: boolean }
export interface StoryTurn { seq: number; title: string; nodes: StoryNode[]; errors: number; denied: number }
export function buildStory(tl: Timeline): StoryTurn[] {
  const turns: StoryTurn[] = []; let cur: StoryTurn | undefined; let failed = false;
  tl.spans.forEach((s, index) => {
    if (s.kind === "turn") { cur = { seq: s.seq, title: s.detail, nodes: [], errors: 0, denied: 0 }; turns.push(cur); failed = false; return; }
    if (!cur || (s.kind !== "llm" && s.kind !== "tool" && s.kind !== "file")) return;
    const after = s.kind === "llm" && failed; if (s.kind === "llm") failed = false;
    cur.nodes.push({ index, seq: s.seq, kind: s.kind, name: s.kind === "llm" ? "model" : s.label, status: s.status, after });
    if (s.kind === "tool" && s.status === "error") { cur.errors++; failed = true; } else if (s.kind === "tool" && s.status === "denied") { cur.denied++; failed = true; }
  });
  return turns;
}
