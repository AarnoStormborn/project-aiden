import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Rec } from "../shared/model.ts";
import { buildTimeline, nextError, type Span, type Timeline } from "../shared/spans.ts";
import { ago, base, money, secs, tokens } from "./format.ts";
import { type Store, useStore } from "./store.ts";
import { VirtualList } from "./VirtualList.tsx";

interface Hit { id: string; title: string; cwd: string; model?: string; updated: string; turns: number; costUsd: number; errors: number; status: string; snippet?: string }

export function Traces({ store }: { store: Store }) {
  const [openId, setOpenId] = useState<string>();
  return <div className="traces">{openId ? <TraceView store={store} id={openId} onBack={() => setOpenId(undefined)} /> : <SessionList store={store} onOpen={setOpenId} />}</div>;
}

function SessionList({ store, onOpen }: { store: Store; onOpen: (id: string) => void }) {
  const [q, setQ] = useState(""); const [errorsOnly, setErrorsOnly] = useState(false); const [hits, setHits] = useState<Hit[]>([]); const [total, setTotal] = useState(0); const [ms, setMs] = useState<number>();
  const seq = useRef(0); const connected = useStore(store, (s) => s.connected);
  useEffect(() => {
    if (!connected) return; const n = ++seq.current;
    const h = setTimeout(async () => { const t0 = performance.now(); try { const r = await store.rpc.call("trace.search", { query: q, errorsOnly, limit: 200 }); if (n === seq.current) { setHits(r.hits); setTotal(r.total); setMs(performance.now() - t0); } } catch (e) { store.error((e as Error).message); } }, q ? 120 : 0);
    return () => clearTimeout(h);
  }, [q, errorsOnly, store, connected]);
  return (
    <div className="page wide" data-testid="session-list">
      <h2>Traces</h2>
      <div className="searchbar">
        <input autoFocus type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search what was asked, what ran, what failed, which files changed…" aria-label="Search sessions" />
        <label><input type="checkbox" checked={errorsOnly} onChange={(e) => setErrorsOnly(e.target.checked)} /> with errors</label>
      </div>
      <div className="meta">{total} session{total === 1 ? "" : "s"}{hits.length < total ? ` (showing ${hits.length})` : ""}{ms !== undefined ? ` · ${Math.round(ms)} ms` : ""}</div>
      <table className="sessions"><thead><tr><th>Task</th><th>Project</th><th>Model</th><th>Turns</th><th>Cost</th><th>Errors</th><th>Status</th><th>Updated</th></tr></thead>
        <tbody>{hits.map((h) => (
          <tr key={h.id} onClick={() => onOpen(h.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") onOpen(h.id); }} data-testid="trace-row">
            <td><div className="ttitle">{h.title}</div>{h.snippet && <div className="meta snippet">…{h.snippet}…</div>}</td><td title={h.cwd}>{base(h.cwd)}</td><td>{h.model ?? ""}</td><td>{h.turns}</td><td>{money(h.costUsd)}</td><td className={h.errors ? "bad" : ""}>{h.errors || ""}</td><td>{h.status}</td><td>{ago(h.updated)}</td>
          </tr>))}</tbody></table>
      {hits.length === 0 && <div className="meta pad">{q || errorsOnly ? "Nothing matches." : "No sessions yet."}</div>}
    </div>
  );
}

const ICON: Record<string, string> = { turn: "▣", llm: "✦", tool: "⚙", approval: "✋", file: "✎", notice: "ℹ", error: "⚠", snapshot: "◈", command: "⌘", mark: "★", other: "·" };
export const ROW = 26;

export function TraceView({ store, id, onBack }: { store: Store; id: string; onBack: () => void }) {
  const [records, setRecords] = useState<Rec[]>(); const [sel, setSel] = useState<number>(); const [loadMs, setLoadMs] = useState<number>(); const [playing, setPlaying] = useState(false);
  const [onlyKey, setOnlyKey] = useState(true); const connected = useStore(store, (s) => s.connected);
  const load = useCallback(async () => { const t0 = performance.now(); try { const r = await store.rpc.call("trace.events", { sessionId: id, expand: true }); setRecords(r.events); setLoadMs(performance.now() - t0); } catch (e) { store.error((e as Error).message); } }, [store, id]);
  useEffect(() => { if (connected) void load(); }, [load, connected]);
  const tl = useMemo<Timeline | undefined>(() => (records ? buildTimeline(records) : undefined), [records]);
  // rows shown: everything, or only the spans a person reads (turns, model calls, tools, approvals, files, errors, marks)
  const rows = useMemo(() => (tl ? tl.spans.map((s, i) => ({ s, i })).filter(({ s }) => !onlyKey || !["snapshot", "other", "command"].includes(s.kind)) : []), [tl, onlyKey]);
  const selSpan = sel !== undefined && tl ? tl.spans[sel] : undefined; const selRow = rows.findIndex((r) => r.i === sel);
  useEffect(() => { if (!playing || !tl) return; const h = setInterval(() => setSel((cur) => { const at = rows.findIndex((r) => r.i === cur); if (at + 1 >= rows.length) { setPlaying(false); return cur; } return rows[at + 1]!.i; }), 500); return () => clearInterval(h); }, [playing, rows, tl]);
  const move = (d: number) => { if (!rows.length) return; const at = selRow < 0 ? (d > 0 ? -1 : rows.length) : selRow; setSel(rows[Math.min(rows.length - 1, Math.max(0, at + d))]!.i); };
  if (!records || !tl) return <div className="page"><button className="link" onClick={onBack}>← all sessions</button><div className="meta pad">Loading trace…</div></div>;
  const goError = () => { const n = nextError(tl, sel ?? -1); if (n >= 0) setSel(n); };
  return (
    <div className="traceview" data-testid="trace-view" tabIndex={0} onKeyDown={(e) => { if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) return; if (e.key === "j" || e.key === "ArrowDown") { e.preventDefault(); move(1); } else if (e.key === "k" || e.key === "ArrowUp") { e.preventDefault(); move(-1); } else if (e.key === "e") goError(); }}>
      <div className="tracehead">
        <button className="link" onClick={onBack}>← all sessions</button>
        <span className="meta">{records.length} records · {secs(tl.totalMs)} · {tokens(tl.totalTokens)} tokens · {money(tl.totalCostUsd)}{loadMs !== undefined ? ` · loaded in ${Math.round(loadMs)} ms` : ""}</span>
        <span className="spacer" />
        <label className="meta"><input type="checkbox" checked={onlyKey} onChange={(e) => setOnlyKey(e.target.checked)} /> hide housekeeping</label>
        <button onClick={() => setPlaying(!playing)} aria-pressed={playing}>{playing ? "Pause" : "Play"}</button>
        <button onClick={() => move(-1)} aria-label="Previous step">‹</button><button onClick={() => move(1)} aria-label="Next step">›</button>
        <button onClick={goError} disabled={tl.errors.length === 0} title="Jump to the next error (e)">{tl.errors.length ? `Next error (${tl.errors.length})` : "No errors"}</button>
        <button onClick={() => void store.open(id)} title="Open this session in chat">Open in chat</button>
      </div>
      <div className="tracebody">
        <div className="timeline">
          <VirtualList count={rows.length} rowHeight={ROW} height={560} scrollTo={selRow >= 0 ? selRow : undefined} render={(k) => <TimelineRow span={rows[k]!.s} total={tl.totalMs} selected={rows[k]!.i === sel} onSelect={() => setSel(rows[k]!.i)} />} />
        </div>
        <Inspector store={store} sessionId={id} span={selSpan} records={records} tl={tl} onSelectSeq={(seq) => { const i = tl.bySeq.get(seq); if (i !== undefined) setSel(i); }} onMarked={() => void load()} />
      </div>
      <FilesChanged tl={tl} onSelect={(seq) => { const i = tl.bySeq.get(seq); if (i !== undefined) setSel(i); }} />
    </div>
  );
}

export function TimelineRow({ span: s, total, selected, onSelect }: { span: Span; total: number; selected: boolean; onSelect: () => void }) {
  const left = total ? (s.startMs / total) * 100 : 0; const width = total ? Math.max(0.4, (s.durMs / total) * 100) : 0.4;
  return (
    <button className={`trow ${s.status} ${s.kind} ${selected ? "sel" : ""}`} onClick={onSelect} data-testid="trace-span" data-seq={s.seq} aria-pressed={selected}>
      <span className="ticon" aria-hidden>{ICON[s.kind]}</span><span className="tlabel">{s.label}</span><span className="tdetail">{s.detail}</span>
      <span className="tbar"><span className={`bar ${s.status}`} style={{ left: `${left}%`, width: `${Math.min(width, 100 - left)}%` }} /></span>
      <span className="tdur">{s.kind === "turn" || s.kind === "llm" || s.kind === "tool" ? secs(s.durMs) : ""}</span>
    </button>
  );
}

function FilesChanged({ tl, onSelect }: { tl: Timeline; onSelect: (seq: number) => void }) {
  if (!tl.files.length) return null;
  return <div className="fileschanged"><strong>Files changed</strong> {tl.files.map((f) => <button key={f.seq} className="link" onClick={() => onSelect(f.seq)} title="Jump to the step that changed it">{f.path} <span className="meta">({f.op}, step {f.seq})</span></button>)}</div>;
}

function Inspector({ store, sessionId, span, records, tl, onSelectSeq, onMarked }: { store: Store; sessionId: string; span: Span | undefined; records: Rec[]; tl: Timeline; onSelectSeq: (seq: number) => void; onMarked: () => void }) {
  const [ctx, setCtx] = useState<any>(); const [note, setNote] = useState(""); const [err, setErr] = useState<string>();
  useEffect(() => { setCtx(undefined); setErr(undefined); }, [span?.seq]);
  if (!span) return <div className="inspector meta pad">Select a step to see its arguments, result, and what the model saw. Keys: j/k to move, e for the next error.</div>;
  const rec = records.find((r) => r.seq === span.seq)!; const end = span.endSeq !== span.seq ? records.find((r) => r.seq === span.endSeq) : undefined;
  const marks = records.filter((r) => r.type === "mark" && r.data.targetSeq === span.seq);
  const showContext = async () => { try { setCtx(await store.rpc.call("trace.context", { sessionId, seq: span.seq })); } catch (e) { setErr((e as Error).message); } };
  const annotate = async (kind: "thumbs-up" | "thumbs-down" | "note" | "correction") => { try { await store.rpc.call("trace.annotate", { sessionId, seq: span.seq, kind, note }); setNote(""); onMarked(); } catch (e) { setErr((e as Error).message); } };
  const data = { ...rec.data } as Record<string, any>; for (const k of Object.keys(data)) if (/Ref$|Refs$/.test(k)) delete data[k];
  return (
    <div className="inspector" data-testid="inspector">
      <div className="panelhead">{span.kind} · {span.label} <span className="meta">step {span.seq}{span.endSeq !== span.seq ? `–${span.endSeq}` : ""} · {rec.ts}</span></div>
      {span.status === "error" && <div className="notice error">This step failed.</div>}
      {span.kind === "tool" && <><div className="meta">arguments</div><pre>{JSON.stringify(rec.data.args, null, 2)}</pre>{end?.data.error && <pre className="err">{String(end.data.error)}</pre>}{end?.x?.output !== undefined && <><div className="meta">result{end.data.truncated ? " (shortened for the model; the full output is in the trace)" : ""}</div><pre>{end.x.output}{end.x.outputTruncated ? "\n… (shortened here)" : ""}</pre></>}{end && <div className="meta">{secs(end.data.durationMs ?? 0)}{end.data.exitCode !== undefined ? ` · exit ${end.data.exitCode}` : ""}</div>}</>}
      {span.kind === "llm" && <>
        {end?.x?.content?.map((b: any, i: number) => b.type === "text" ? <pre key={i}>{b.text}</pre> : b.type === "thinking" ? <details key={i}><summary>thinking</summary><pre>{b.text}</pre></details> : <div key={i} className="meta">called {b.name}</div>)}
        {end && <div className="meta">in {end.data.usage?.input ?? 0} · cached {end.data.usage?.cacheRead ?? 0} · out {end.data.usage?.output ?? 0} · {money(end.data.cost?.total ?? 0)} · first token {end.data.ttftMs !== undefined ? secs(end.data.ttftMs) : "n/a"} · {end.data.finishReason}</div>}
        {!ctx ? <button onClick={() => void showContext()}>What the model saw</button> : <ContextView ctx={ctx} />}
      </>}
      {span.kind === "turn" && <pre>{String(rec.data.input)}</pre>}
      {span.kind === "file" && <div>Changed <code>{String(rec.data.path)}</code> ({String(rec.data.op)}). The step that wrote it is <button className="link" onClick={() => { const callId = [...tl.spans].reverse().find((s) => s.kind === "tool" && s.seq < span.seq && !["read", "grep", "glob"].includes(s.label))?.seq; if (callId !== undefined) onSelectSeq(callId); }}>the previous write or command</button>.</div>}
      {!["tool", "llm", "turn"].includes(span.kind) && <pre>{JSON.stringify(data, null, 2)}</pre>}
      {marks.length > 0 && <div className="marks">{marks.map((m) => <div key={m.seq} className="comment">{m.data.kind === "thumbs-up" ? "👍" : m.data.kind === "thumbs-down" ? "👎" : "📝"} {m.data.note ?? m.data.kind}</div>)}</div>}
      <div className="markbox"><input aria-label="Note" value={note} placeholder="Add a note about this step…" onChange={(e) => setNote(e.target.value)} />
        <button onClick={() => void annotate("note")} disabled={!note.trim()}>Note</button><button onClick={() => void annotate("correction")} disabled={!note.trim()} title="What it should have done">Correction</button>
        <button onClick={() => void annotate("thumbs-up")} aria-label="good">👍</button><button onClick={() => void annotate("thumbs-down")} aria-label="bad">👎</button></div>
      {err && <div className="notice error">{err}</div>}
    </div>
  );
}

function ContextView({ ctx }: { ctx: any }) {
  return (
    <div className="context" data-testid="model-context">
      <div className="meta">{ctx.model} · {ctx.messages.length} messages · {ctx.tools?.length ?? "?"} tools</div>
      <details><summary>system ({ctx.system ? `${ctx.system.chars} chars` : "missing"})</summary><pre>{ctx.system?.text}{ctx.system?.truncated ? "\n… (shortened)" : ""}</pre></details>
      <details><summary>tools</summary>{ctx.tools?.map((t: any) => <div key={t.name}><strong>{t.name}</strong> <span className="meta">{t.description}</span></div>)}</details>
      {ctx.messages.map((m: any, i: number) => <details key={i} open={i === ctx.messages.length - 1}><summary>{m.role}</summary>{m.blocks.map((b: any, j: number) => <pre key={j}>{b.type === "image" ? "[image]" : b.type === "toolCall" ? `${b.name}(${b.text})` : b.text}</pre>)}</details>)}
    </div>
  );
}
