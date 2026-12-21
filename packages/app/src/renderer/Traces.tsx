import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Rec } from "../shared/model.ts";
import { buildTimeline, nextError, type Span, type Timeline } from "../shared/spans.ts";
import { Thumb } from "./Chat.tsx";
import { ago, base, midTruncate, money, secs, tokens } from "./format.ts";
import { type Store, useStore } from "./store.ts";
import { groupHits, type GroupBy, type Hit, type SortBy } from "./traceGroups.ts";
import { VirtualList } from "./VirtualList.tsx";

/** Where the page is lives in the store, so leaving for Settings and coming back finds the same list and the same open trace. */
export function Traces({ store }: { store: Store }) {
  const openId = useStore(store, (s) => s.traces.openId);
  return <div className="traces">{openId ? <TraceView store={store} id={openId} onBack={() => store.setTraces({ openId: undefined })} /> : <SessionList store={store} onOpen={(id) => store.setTraces({ openId: id })} />}</div>;
}

/** Wraps the part of a line that matched the search in <mark>, so it is clear why a session was found. */
export function Highlight({ text, q }: { text: string; q: string }) {
  const n = q.trim().toLowerCase(); if (!n) return <>{text}</>; const at = text.toLowerCase().indexOf(n); if (at < 0) return <>{text}</>;
  return <>{text.slice(0, at)}<mark>{text.slice(at, at + n.length)}</mark>{text.slice(at + n.length)}</>;
}
const shortModel = (m?: string) => (m ?? "").replace(/^claude-/, "");
const STATUS: Record<string, string> = { done: "done", running: "running", error: "failed", failed: "failed", interrupted: "stopped" };

function SessionList({ store, onOpen }: { store: Store; onOpen: (id: string) => void }) {
  const { q, errorsOnly, group, sort, collapsed } = useStore(store, (s) => s.traces);
  const [hits, setHits] = useState<Hit[]>([]); const [total, setTotal] = useState(0); const [ms, setMs] = useState<number>(); const [loaded, setLoaded] = useState(false);
  const seq = useRef(0); const connected = useStore(store, (s) => s.connected); const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!connected) return; const n = ++seq.current;
    const h = setTimeout(async () => { const t0 = performance.now(); try { const r = await store.rpc.call("trace.search", { query: q, errorsOnly, limit: 200 }); if (n === seq.current) { setHits(r.hits); setTotal(r.total); setMs(performance.now() - t0); setLoaded(true); } } catch (e) { store.error((e as Error).message); } }, q ? 120 : 0);
    return () => clearTimeout(h);
  }, [q, errorsOnly, store, connected]);
  const groups = useMemo(() => groupHits(hits, group, sort), [hits, group, sort]);
  const searching = q.trim() !== "" || errorsOnly; // a search shows every group that has a hit, open, whatever was collapsed before
  const isShut = (k: string) => !searching && group !== "none" && collapsed.includes(k);
  const toggle = (k: string) => store.setTraces({ collapsed: collapsed.includes(k) ? collapsed.filter((x) => x !== k) : [...collapsed, k] });
  const projects = new Set(hits.map((h) => h.cwd)).size;
  /** Up and Down move between group headers and rows; Left and Right close and open a header; "/" jumps to the search box. */
  const nav = (e: React.KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t instanceof HTMLInputElement && t.type === "search" && e.key === "ArrowDown") { e.preventDefault(); box.current?.querySelector<HTMLElement>("[data-nav]")?.focus(); return; }
    if (t instanceof HTMLInputElement || t instanceof HTMLSelectElement) return;
    const all = [...(box.current?.querySelectorAll<HTMLElement>("[data-nav]") ?? [])]; const i = all.indexOf(t);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); all[Math.max(0, Math.min(all.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))]?.focus(); }
    else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && t.dataset.group) { const k = t.dataset.group, shut = collapsed.includes(k); if ((e.key === "ArrowLeft") !== shut) { e.preventDefault(); if (!searching) toggle(k); } }
    else if (e.key === "/") { e.preventDefault(); box.current?.querySelector<HTMLInputElement>("input[type=search]")?.focus(); }
  };
  const row = (h: Hit) => (
    <tr key={h.id} className="trace-row" onClick={() => onOpen(h.id)} tabIndex={0} data-nav onKeyDown={(e) => { if (e.key === "Enter") onOpen(h.id); }} data-testid="trace-row">
      <td className="ttask"><div className="ttitle" title={h.title}><Highlight text={h.title} q={q} /></div>{h.snippet && <div className="meta snippet"><Highlight text={h.snippet} q={q} /></div>}</td>
      {group !== "project" && <td className="tcell" title={h.cwd}>{base(h.cwd)}</td>}
      <td className="tcell mono" title={h.model}>{shortModel(h.model)}</td><td className="tcell num">{h.turns}</td><td className="tcell num">{money(h.costUsd)}</td>
      <td className="tcell">{h.errors > 0 ? <span className="pill err" title={`${h.errors} error${h.errors === 1 ? "" : "s"}`}>{h.errors}</span> : <span className="meta">–</span>}</td>
      <td className="tcell"><span className={`pill ${STATUS[h.status] ?? "done"}`}>{STATUS[h.status] ?? h.status}</span></td><td className="tcell">{ago(h.updated)}</td>
      <td className="tcell"><button className="link" onClick={(e) => { e.stopPropagation(); void store.open(h.id); }} title="Open this session in the chat">Open in chat</button></td>
    </tr>);
  const cols = group === "project" ? 8 : 9;
  return (
    <div className="page wide" data-testid="session-list" ref={box} onKeyDown={nav}>
      <h2>Traces</h2>
      <div className="searchbar">
        <input autoFocus type="search" value={q} onChange={(e) => store.setTraces({ q: e.target.value })} placeholder="Search what was asked, what ran, what failed, which files changed…  ( / )" aria-label="Search sessions" />
        <label className="chipcheck"><input type="checkbox" checked={errorsOnly} onChange={(e) => store.setTraces({ errorsOnly: e.target.checked })} /> with errors</label>
      </div>
      <div className="tracetools">
        <div className="seg" role="group" aria-label="Group by"><span className="meta seglabel">Group by</span>
          {(["project", "day", "none"] as GroupBy[]).map((g) => <button key={g} aria-pressed={group === g} onClick={() => store.setTraces({ group: g })}>{g === "project" ? "Project" : g === "day" ? "Day" : "None"}</button>)}</div>
        <label className="meta">Sort <select aria-label="Sort by" value={sort} onChange={(e) => store.setTraces({ sort: e.target.value as SortBy })}><option value="updated">Newest</option><option value="cost">Cost</option><option value="errors">Errors</option><option value="turns">Turns</option></select></label>
        <span className="spacer" />
        <span className="meta" title={ms !== undefined ? `Searched in ${Math.round(ms)} ms` : undefined}>{total} session{total === 1 ? "" : "s"}{projects ? ` across ${projects} project${projects === 1 ? "" : "s"}` : ""}{hits.length < total ? ` (showing ${hits.length})` : ""}</span>
      </div>
      <table className="sessions"><thead><tr><th>Task</th>{group !== "project" && <th>Project</th>}<th>Model</th><th className="num">Turns</th><th className="num">Cost</th><th>Errors</th><th>Status</th><th>Updated</th><th /></tr></thead>
        <tbody>{groups.map((g) => {
          const shut = isShut(g.key);
          return [
            group !== "none" && (
              <tr key={"h" + g.key} className="ghead"><td colSpan={cols}>
                <button className="gbtn" data-nav data-group={g.key} aria-expanded={!shut} onClick={() => { if (!searching) toggle(g.key); }} title={g.path ?? g.title}>
                  <svg className={`gchev ${shut ? "shut" : ""}`} viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
                  <span className="gname">{g.title}</span>{g.path && <span className="gpath">{midTruncate(g.path, 48)}</span>}
                  <span className="gstats"><span>{g.rows.length} session{g.rows.length === 1 ? "" : "s"}</span><span>{g.turns} turn{g.turns === 1 ? "" : "s"}</span><span>{money(g.cost)}</span>{g.errors > 0 && <span className="pill err">{g.errors} error{g.errors === 1 ? "" : "s"}</span>}<span>{ago(g.updated)}</span></span>
                </button></td></tr>),
            ...(shut ? [] : g.rows.map(row)),
          ];
        })}</tbody></table>
      {loaded && hits.length === 0 && <div className="meta pad" role="status">{q || errorsOnly ? <>No session matches{q ? ` “${q}”` : ""}. <button className="link" onClick={() => store.setTraces({ q: "", errorsOnly: false })}>Clear the search</button></> : <>No traces yet. Run a session and its steps will appear here. <button className="link" onClick={() => store.newSession()}>New session</button></>}</div>}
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
        <span className="meta" title="Active time adds up the turns. Elapsed runs from the first record to the last, and includes time spent waiting or idle.">{records.length} records · {secs(tl.spans.filter((s) => s.kind === "turn").reduce((a, s) => a + s.durMs, 0))} active · {secs(tl.totalMs)} elapsed · {tokens(tl.totalTokens)} tokens · {money(tl.totalCostUsd)}{loadMs !== undefined ? ` · loaded in ${Math.round(loadMs)} ms` : ""}</span>
        <span className="spacer" />
        <label className="meta"><input type="checkbox" checked={onlyKey} onChange={(e) => setOnlyKey(e.target.checked)} /> hide housekeeping</label>
        <button onClick={() => setPlaying(!playing)} aria-pressed={playing}>{playing ? "Pause" : "Play"}</button>
        <button onClick={() => move(-1)} aria-label="Previous step">‹</button><button onClick={() => move(1)} aria-label="Next step">›</button>
        <button onClick={goError} disabled={tl.errors.length === 0} title="Jump to the next error (e)">{tl.errors.length ? `Next error (${tl.errors.length})` : "No errors"}</button>
        <button onClick={() => void store.open(id)} title="Open this session in chat">Open in chat</button>
      </div>
      <div className="tracebody">
        <div className="timeline">
          <VirtualList count={rows.length} rowHeight={ROW} height={Math.max(240, (typeof innerHeight === "number" ? innerHeight : 800) - 300)} scrollTo={selRow >= 0 ? selRow : undefined} render={(k) => <TimelineRow span={rows[k]!.s} total={tl.totalMs} selected={rows[k]!.i === sel} onSelect={() => setSel(rows[k]!.i)} />} />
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
      {marks.length > 0 && <div className="marks">{marks.map((m) => <div key={m.seq} className="comment">{m.data.kind === "thumbs-up" ? "good · " : m.data.kind === "thumbs-down" ? "bad · " : ""}{m.data.note ?? m.data.kind}</div>)}</div>}
      <div className="markbox"><input aria-label="Note" value={note} placeholder="Add a note about this step…" onChange={(e) => setNote(e.target.value)} />
        <button onClick={() => void annotate("note")} disabled={!note.trim()}>Note</button><button onClick={() => void annotate("correction")} disabled={!note.trim()} title="What it should have done">Correction</button>
        <button onClick={() => void annotate("thumbs-up")} aria-label="good"><Thumb /></button><button onClick={() => void annotate("thumbs-down")} aria-label="bad"><Thumb down /></button></div>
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
