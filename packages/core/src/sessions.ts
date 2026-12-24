// Session summaries for lists and search (spec 03 §3 screen 2). Reads the JSONL files; an index comes with M4's search.
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Envelope } from "@aiden/protocol";
import { readRecords } from "./store.ts";

export interface SessionSummary {
  id: string; projectId: string; file: string; cwd: string; title: string; model?: string; source?: string;
  started: string; updated: string; turns: number; costUsd: number; errors: number; status: "done" | "error" | "limit" | "interrupted" | "open";
}

export function summarize(records: Envelope[], file: string, projectId: string): SessionSummary | undefined {
  const first = records[0]; if (!first) return undefined;
  const start = records.find((r) => r.type === "session.start");
  const turns = records.filter((r) => r.type === "turn.start");
  const lastEnd = [...records].reverse().find((r) => r.type === "turn.end");
  let cost = 0, errors = 0, model: string | undefined, named: string | undefined;
  for (const r of records) {
    const d = r.data as Record<string, any>;
    if (r.type === "llm.end") cost += d.cost?.total ?? 0;
    else if (r.type === "session.title") { cost += typeof d.cost === "number" ? d.cost : 0; if (typeof d.title === "string" && d.title) named = d.title; }
    else if (r.type === "llm.start" && !model) model = d.model;
    else if ((r.type === "tool.end" && d.error) || (r.type === "llm.error" && !d.willRetry)) errors++;
  }
  const lastTurnOpen = turns.length > 0 && (!lastEnd || (lastEnd.turn_id !== turns.at(-1)!.turn_id));
  const s = start?.data as Record<string, any> | undefined;
  return {
    id: first.session_id, projectId, file, cwd: s?.cwd ?? "", title: named ?? String((turns[0]?.data as any)?.input ?? "(no messages yet)").replace(/\s+/g, " ").trim().slice(0, 120),
    ...(model ? { model } : {}), ...(s?.source ? { source: s.source } : {}),
    started: first.ts, updated: records.at(-1)!.ts, turns: turns.length, costUsd: cost, errors,
    status: lastTurnOpen ? "open" : ((lastEnd?.data as any)?.status ?? "open"),
  };
}

export function listSessions(dataDir: string, filter: { projectId?: string } = {}): SessionSummary[] {
  const root = join(dataDir, "sessions");
  if (!existsSync(root)) return [];
  const out: SessionSummary[] = [];
  for (const proj of readdirSync(root)) {
    if (filter.projectId && proj !== filter.projectId) continue;
    const dir = join(root, proj);
    if (!statSync(dir).isDirectory()) continue;
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".jsonl"))) {
      try { const s = summarize(readRecords(join(dir, f)), join(dir, f), proj); if (s) out.push(s); } catch { /* an unreadable file is skipped, not fatal */ }
    }
  }
  return out.sort((a, b) => b.updated.localeCompare(a.updated));
}

// ------------------------------------------------------------------------------------------------ search index
// Full-text search over sessions (spec 03 §3 screen 2; bar: 1000 sessions in under 300 ms). The index is in memory and
// keyed by file size and mtime, so only a changed file is parsed again. A SQLite index was considered (spec 02 §6) and
// not needed: the searchable text is small and a substring scan over 1000 sessions measured well inside the bar (see test).
export interface SearchHit extends SessionSummary { snippet?: string; matches: number }
export interface SearchOptions { limit?: number; status?: SessionSummary["status"][]; errorsOnly?: boolean; projectId?: string }

/** The text of a session that search looks in: what the user asked, what the agent said, what ran, what failed. Blob contents (full tool output, model context) are not indexed. */
export function searchText(records: Envelope[]): string {
  const parts: string[] = [];
  for (const r of records) {
    const d = r.data as Record<string, any>;
    switch (r.type) {
      case "turn.start": parts.push(String(d.input ?? "")); break;
      case "turn.end": if (d.message) parts.push(String(d.message)); break;
      // the model name and the words people use for a refusal, so "haiku" and "denied" find sessions (round 8)
      case "llm.start": if (d.model) parts.push(String(d.model)); break;
      case "approval": if (d.decision === "deny") parts.push(`denied declined ${d.rule ?? ""} ${d.decidedBy ?? ""}`); break;
      case "tool.start": parts.push(`${d.name} ${typeof d.args === "object" ? Object.values(d.args ?? {}).filter((v) => typeof v === "string").map((v) => (v as string).slice(0, 300)).join(" ") : ""}`); break;
      case "tool.end": if (d.error) parts.push(String(d.error).slice(0, 300)); break;
      case "llm.error": parts.push(String(d.message ?? "").slice(0, 300)); break;
      case "file.change": parts.push(String(d.path ?? "")); break;
      case "notice": parts.push(String(d.text ?? "")); break;
      case "mark": if (d.note) parts.push(String(d.note)); break;
    }
  }
  return parts.join("\n");
}

export class SessionIndex {
  private entries = new Map<string, { sig: string; summary: SessionSummary; text: string; lower: string }>();
  private dataDir: string;
  constructor(dataDir: string) { this.dataDir = dataDir; }

  /** Re-read only files whose size or mtime changed; forget files that are gone. Returns how many were parsed. */
  refresh(): number {
    const root = join(this.dataDir, "sessions"); const seen = new Set<string>(); let parsed = 0;
    if (existsSync(root)) for (const proj of readdirSync(root)) {
      const dir = join(root, proj); try { if (!statSync(dir).isDirectory()) continue; } catch { continue; }
      for (const f of readdirSync(dir)) {
        if (!f.endsWith(".jsonl")) continue; const file = join(dir, f); seen.add(file);
        let st; try { st = statSync(file); } catch { continue; }
        const sig = `${st.size}:${st.mtimeMs}`; if (this.entries.get(file)?.sig === sig) continue;
        try { const recs = readRecords(file); const summary = summarize(recs, file, proj); if (!summary) { this.entries.delete(file); continue; } const text = searchText(recs); this.entries.set(file, { sig, summary, text, lower: text.toLowerCase() }); parsed++; } catch { this.entries.delete(file); }
      }
    }
    for (const k of [...this.entries.keys()]) if (!seen.has(k)) this.entries.delete(k);
    return parsed;
  }

  /** All query words must appear (case-insensitive); the title counts. Newest first. An empty query lists everything. */
  search(query: string, o: SearchOptions = {}): { hits: SearchHit[]; total: number } {
    this.refresh();
    const words = query.toLowerCase().split(/\s+/).filter(Boolean); const hits: SearchHit[] = [];
    for (const e of this.entries.values()) {
      const s = e.summary;
      if (o.projectId && s.projectId !== o.projectId) continue; if (o.status && !o.status.includes(s.status)) continue; if (o.errorsOnly && s.errors === 0) continue;
      let ok = true, matches = 0; const hay = e.lower + "\n" + s.title.toLowerCase();
      for (const w of words) { const i = hay.indexOf(w); if (i < 0) { ok = false; break; } matches++; }
      if (!ok) continue;
      let snippet: string | undefined;
      if (words.length) { const i = e.lower.indexOf(words[0]!); if (i >= 0) snippet = e.text.slice(Math.max(0, i - 40), i + 100).replace(/\s+/g, " ").trim(); }
      hits.push({ ...s, matches, ...(snippet ? { snippet } : {}) });
    }
    hits.sort((a, b) => b.updated.localeCompare(a.updated));
    return { hits: hits.slice(0, o.limit ?? 100), total: hits.length };
  }
}
