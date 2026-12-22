// The chat view model: a pure function from trace records (the same records written to disk, spec 02) to what the
// chat shows. No DOM and no network, so it is tested on its own. The renderer never invents state the trace does not have.
export interface Rec { seq: number; type: string; ts: string; session_id: string; turn_id?: string; span_id?: string; data: Record<string, any>; x?: any }

export type ToolStatus = "running" | "awaiting" | "ok" | "error" | "denied" | "interrupted";
export interface ToolItem {
  kind: "tool"; seq: number; callId: string; name: string; args: any; summary: string; status: ToolStatus; readOnly: boolean;
  durationMs?: number; output?: string; outputTruncated?: boolean; error?: string; exitCode?: number;
  approval?: { decision: "allow" | "deny"; decidedBy: string; rule?: string; waitMs?: number };
}
export interface TextItem { kind: "text"; seq: number; text: string }
/** `durationMs` is the model call's time, set only when thinking was all that call produced: otherwise the time spent thinking is not known. */
export interface ThinkingItem { kind: "thinking"; seq: number; text: string; durationMs?: number }
export interface NoticeItem { kind: "notice"; seq: number; level: "info" | "warn" | "error"; text: string }
export type Item = ToolItem | TextItem | ThinkingItem | NoticeItem;

export interface Usage { input: number; output: number; cacheRead: number; cacheWrite: number; costUsd: number; modelCalls: number }
export interface Turn {
  id: string; seq: number; input: string; ts: string; endTs?: string; status: "running" | "done" | "interrupted" | "error" | "limit";
  message?: string; items: Item[]; usage: Usage; changedFiles: string[]; model?: string;
}
export interface Mark { seq: number; kind: string; targetSeq?: number; note?: string; path?: string; line?: number; batchId?: string }
export interface Approval { decision: "allow" | "deny"; decidedBy: string; rule?: string; waitMs?: number }
export interface Chat { turns: Turn[]; marks: Mark[]; cwd: string; lastSeq: number; model?: string; /** decisions by call id; the approval record is written before the call's own tool.start */ approvals: Record<string, Approval> }

export const emptyChat = (): Chat => ({ turns: [], marks: [], cwd: "", lastSeq: -1, approvals: {} });
const zeroUsage = (): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, modelCalls: 0 });

export function summarizeCall(name: string, a: any): string {
  const v = (k: string) => (typeof a?.[k] === "string" ? (a[k] as string) : "");
  switch (name) {
    case "bash": return v("command").split("\n")[0]!.slice(0, 160) || "(poll)";
    case "read": case "edit": case "write": return v("path");
    case "grep": return `${v("pattern")}${v("path") ? "  in " + v("path") : ""}`;
    case "glob": return v("pattern");
    case "web_fetch": return v("url");
    case "skill": return v("name") + (v("file") ? ` / ${v("file")}` : "");
    default: return JSON.stringify(a ?? {}).slice(0, 120);
  }
}

/** Apply one record. Records must arrive in seq order; a repeat (reconnect overlap) is ignored, a gap is reported by the caller. */
export function applyRecord(chat: Chat, r: Rec): Chat {
  if (r.seq <= chat.lastSeq) return chat;
  const c: Chat = { ...chat, lastSeq: r.seq };
  const turns = c.turns.slice(); c.turns = turns;
  const cur = () => turns[turns.length - 1];
  const upd = (f: (t: Turn) => Turn) => { const t = cur(); if (t) turns[turns.length - 1] = f({ ...t, items: t.items.slice() }); };
  const d = r.data;
  switch (r.type) {
    case "session.start": return { ...c, cwd: d.cwd ?? c.cwd };
    case "turn.start": turns.push({ id: r.turn_id ?? `t${r.seq}`, seq: r.seq, input: d.input, ts: r.ts, status: "running", items: [], usage: zeroUsage(), changedFiles: [] }); return c;
    case "turn.end": upd((t) => ({ ...t, status: d.status, endTs: r.ts, ...(d.message ? { message: d.message } : {}),
      // a call still running when the turn ended was cut short; never leave a spinner on a finished turn
      items: t.items.map((i) => (i.kind === "tool" && (i.status === "running" || i.status === "awaiting") ? { ...i, status: "interrupted" as const } : i)) })); return c;
    case "llm.start": upd((t) => ({ ...t, model: d.model })); return { ...c, model: d.model };
    case "llm.end": upd((t) => {
      const u = d.usage ?? {};
      t.usage = { input: t.usage.input + (u.input ?? 0), output: t.usage.output + (u.output ?? 0), cacheRead: t.usage.cacheRead + (u.cacheRead ?? 0), cacheWrite: t.usage.cacheWrite + (u.cacheWrite ?? 0), costUsd: t.usage.costUsd + (d.cost?.total ?? 0), modelCalls: t.usage.modelCalls + 1 };
      const blocks: any[] = r.x?.content ?? []; const onlyThinking = blocks.length > 0 && blocks.every((b) => b.type === "thinking");
      for (const b of blocks) {
        if (b.type === "text" && b.text?.trim()) t.items.push({ kind: "text", seq: r.seq, text: b.text });
        else if (b.type === "thinking" && b.text?.trim()) t.items.push({ kind: "thinking", seq: r.seq, text: b.text, ...(onlyThinking && typeof d.durationMs === "number" ? { durationMs: d.durationMs } : {}) });
      }
      return t;
    }); return c;
    case "llm.error": upd((t) => { t.items.push({ kind: "notice", seq: r.seq, level: d.willRetry ? "warn" : "error", text: `${d.willRetry ? "Model call failed, retrying" : "Model call failed"} (${d.class}${d.status ? " " + d.status : ""}): ${String(d.message).slice(0, 300)}` }); return t; }); return c;
    case "tool.start": upd((t) => { const ap = c.approvals[d.callId]; t.items.push({ kind: "tool", seq: r.seq, callId: d.callId, name: d.name, args: d.args, summary: summarizeCall(d.name, d.args), status: ap?.decision === "deny" ? "denied" : "running", readOnly: !!d.readOnly, ...(ap ? { approval: ap } : {}) }); return t; }); return c;
    case "approval": { const ap: Approval = { decision: d.decision, decidedBy: d.decidedBy, ...(d.rule ? { rule: d.rule } : {}), ...(d.waitMs ? { waitMs: d.waitMs } : {}) };
      upd((t) => { t.items = t.items.map((i) => i.kind === "tool" && i.callId === d.callId ? { ...i, approval: ap, ...(d.decision === "deny" ? { status: "denied" as const } : {}) } : i); return t; });
      return { ...c, approvals: { ...c.approvals, [d.callId]: ap } }; }
    case "tool.end": upd((t) => { t.items = t.items.map((i) => i.kind === "tool" && i.callId === d.callId ? {
      ...i, status: i.status === "denied" ? "denied" : d.error ? "error" : "ok", durationMs: d.durationMs,
      ...(d.error ? { error: d.error } : {}), ...(d.exitCode !== undefined ? { exitCode: d.exitCode } : {}),
      ...(r.x?.output !== undefined ? { output: r.x.output, outputTruncated: !!r.x.outputTruncated } : {}) } : i); return t; }); return c;
    case "file.change": upd((t) => ({ ...t, changedFiles: t.changedFiles.includes(d.path) ? t.changedFiles : [...t.changedFiles, d.path] })); return c;
    case "notice": upd((t) => { t.items.push({ kind: "notice", seq: r.seq, level: "info", text: d.text }); return t; }); return c;
    case "diagnostic": if (d.level === "warn" || d.level === "error") { if (cur()) upd((t) => { t.items.push({ kind: "notice", seq: r.seq, level: d.level, text: d.message }); return t; }); } return c;
    case "mark": return { ...c, marks: [...c.marks, { seq: r.seq, kind: d.kind, ...(d.targetSeq !== undefined ? { targetSeq: d.targetSeq } : {}), ...(d.note ? { note: d.note } : {}), ...(d.path ? { path: d.path } : {}), ...(d.line ? { line: d.line } : {}), ...(d.batchId ? { batchId: d.batchId } : {}) }] };
    default: return c; // unknown and not-yet-shown record types are kept by the trace, ignored by the chat (spec 02: readers keep what they do not know)
  }
}
export const fromRecords = (records: Rec[]): Chat => records.reduce(applyRecord, emptyChat());

/** Mark calls that are waiting for an answer. */
export function withPending(chat: Chat, pendingCallIds: ReadonlySet<string>): Chat {
  if (!pendingCallIds.size) return chat;
  return { ...chat, turns: chat.turns.map((t) => ({ ...t, items: t.items.map((i) => (i.kind === "tool" && pendingCallIds.has(i.callId) ? { ...i, status: "awaiting" as const } : i)) })) };
}

/** The part of a turn shown outside the collapsed "worked" block: the last text of a finished turn. */
export function splitTurn(t: Turn): { work: Item[]; final?: TextItem } {
  const last = t.items[t.items.length - 1];
  if (last?.kind === "text" && t.status !== "running") return { work: t.items.slice(0, -1), final: last };
  return { work: t.items };
}
export const cacheHit = (u: Usage) => { const all = u.input + u.cacheRead + u.cacheWrite; return all ? u.cacheRead / all : 0; };
export function durationMs(t: Turn): number { return t.endTs ? Math.max(0, Date.parse(t.endTs) - Date.parse(t.ts)) : 0; }
export const toolCount = (items: Item[]) => items.filter((i) => i.kind === "tool").length;
