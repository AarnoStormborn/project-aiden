import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Rec } from "../shared/model.ts";
import { buildStory, buildTimeline, nextError, type Span, type Timeline } from "../shared/spans.ts";
import { RULE_WORDS, Thumb } from "./Chat.tsx";
import { CopyButton } from "./Copy.tsx";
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
  const projects = new Set(hits.map((h) => h.cwd)).size; const mixed = new Set(hits.map((h) => h.model)).size > 1; // the model column only earns its space when models differ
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
      <td className="ttask">
        <div className="ttitle"><Highlight text={h.title} q={q} /></div>{h.snippet && <div className="meta snippet"><Highlight text={h.snippet} q={q} /></div>}
        <div className="tcard" role="tooltip"><div className="tcard-t">{h.title}</div><div className="meta">{shortModel(h.model)} · {h.turns} turn{h.turns === 1 ? "" : "s"}</div><div className="meta mono">{h.cwd}</div></div>
      </td>
      {group !== "project" && <td className="tcell">{base(h.cwd)}</td>}
      {mixed && <td className="tcell mono">{shortModel(h.model)}</td>}
      <td className="tcell">{h.errors > 0 && (h.status === "done" || !h.status) ? <span className="pill warn" title="Finished, but some steps failed">{h.errors} error{h.errors === 1 ? "" : "s"}</span> : <span className={`pill ${STATUS[h.status] ?? "done"}`}>{STATUS[h.status] ?? h.status}</span>}</td>
      <td className="tcell num">{money(h.costUsd)}</td><td className="tcell num">{h.turns}</td>
      <td className="tcell" title={new Date(h.updated).toLocaleString()}>{ago(h.updated)}</td>
      <td className="tcell act"><button className="link" onClick={(e) => { e.stopPropagation(); void store.open(h.id); }} title="Open this session in the chat">Open in chat</button></td>
    </tr>);
  const cols = 6 + (group === "project" ? 0 : 1) + (mixed ? 1 : 0);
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
      <table className="sessions"><thead><tr><th>Task</th>{group !== "project" && <th>Project</th>}{mixed && <th>Model</th>}<th>Status</th><th className="num">Cost</th><th className="num">Turns</th><th>Updated</th><th /></tr></thead>
        <tbody>{groups.map((g) => {
          const shut = isShut(g.key);
          return [
            group !== "none" && (
              <tr key={"h" + g.key} className="ghead"><td colSpan={cols}>
                <button className="gbtn" data-nav data-group={g.key} aria-expanded={!shut} onClick={() => { if (!searching) toggle(g.key); }} title={g.path ?? g.title}>
                  <svg className={`gchev ${shut ? "shut" : ""}`} viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
                  <span className="gname">{g.title}</span><span className="gcount">{g.rows.length} session{g.rows.length === 1 ? "" : "s"}</span>{g.errors > 0 && <span className="pill err">{g.errors} error{g.errors === 1 ? "" : "s"}</span>}
                  <span className="gstats"><span>{money(g.cost)}</span><span>{ago(g.updated)}</span></span>
                </button></td></tr>),
            ...(shut ? [] : g.rows.map(row)),
          ];
        })}</tbody></table>
      {loaded && hits.length === 0 && <div className="meta pad empty" role="status">{q || errorsOnly ? <>No session matches{q ? ` “${q}”` : ""}. <button className="link" onClick={() => store.setTraces({ q: "", errorsOnly: false })}>Clear the search</button></> : <>No traces yet. Run a session and its steps will appear here. <button className="link" onClick={() => store.newSession()}>New session</button></>}</div>}
    </div>
  );
}

const ICON: Record<string, string> = { turn: "▣", llm: "✦", tool: "⚙", approval: "✋", file: "✎", notice: "ℹ", error: "⚠", snapshot: "◈", command: "⌘", mark: "★", other: "·" };
export const ROW = 26;

export function TraceView({ store, id, onBack }: { store: Store; id: string; onBack: () => void }) {
  const [records, setRecords] = useState<Rec[]>(); const [sel, setSelState] = useState<number | undefined>(() => (store.state.traces.selId === id ? store.state.traces.sel : undefined)); const [shut, setShut] = useState<Set<number>>(new Set());
  const setSel = (v: number | undefined | ((c: number | undefined) => number | undefined)) => setSelState((c) => { const n = typeof v === "function" ? v(c) : v; store.setTraces({ sel: n, selId: id }); return n; }); const [loadMs, setLoadMs] = useState<number>(); const [playing, setPlaying] = useState(false);
  const [onlyKey, setOnlyKey] = useState(true); const connected = useStore(store, (s) => s.connected);
  const load = useCallback(async () => { const t0 = performance.now(); try { const r = await store.rpc.call("trace.events", { sessionId: id, expand: true }); setRecords(r.events); setLoadMs(performance.now() - t0); } catch (e) { store.error((e as Error).message); } }, [store, id]);
  useEffect(() => { if (connected) void load(); }, [load, connected]);
  const tl = useMemo<Timeline | undefined>(() => (records ? buildTimeline(records) : undefined), [records]);
  // rows shown: everything, or only the spans a person reads (turns, model calls, tools, approvals, files, errors, marks)
  const rows = useMemo(() => (tl ? tl.spans.map((s, i) => ({ s, i })).filter(({ s }) => (!onlyKey || !(["snapshot", "other", "command"].includes(s.kind) || (s.kind === "approval" && s.label === "approved" && /by rule|by mode/.test(s.detail)))) && !(s.kind !== "turn" && s.turnSeq !== undefined && shut.has(s.turnSeq))) : []), [tl, onlyKey, shut]);
  const selSpan = sel !== undefined && tl ? tl.spans[sel] : undefined; const selRow = rows.findIndex((r) => r.i === sel);
  useEffect(() => { if (!playing || !tl) return; const h = setInterval(() => setSel((cur) => { const at = rows.findIndex((r) => r.i === cur); if (at + 1 >= rows.length) { setPlaying(false); return cur; } return rows[at + 1]!.i; }), 500); return () => clearInterval(h); }, [playing, rows, tl]);
  const move = (d: number) => { if (!rows.length) return; const at = selRow < 0 ? (d > 0 ? -1 : rows.length) : selRow; setSel(rows[Math.min(rows.length - 1, Math.max(0, at + d))]!.i); };
  if (!records || !tl) return <div className="page"><button className="link" onClick={onBack}>← all sessions</button><div className="meta pad">Loading trace…</div></div>;
  const goError = () => { const n = nextError(tl, sel ?? -1); if (n >= 0) setSel(n); };
  return (
    <div className="traceview" data-testid="trace-view" tabIndex={0} onKeyDown={(e) => { if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) return; if (e.key === "j" || e.key === "ArrowDown") { e.preventDefault(); move(1); } else if (e.key === "k" || e.key === "ArrowUp") { e.preventDefault(); move(-1); } else if (e.key === "e") goError(); }}>
      <div className="tracehead">
        <button className="link" onClick={onBack}>← all sessions</button>
        <span className="meta" title="Active time adds up the turns. Elapsed runs from the first record to the last, and includes time spent waiting or idle.">{records.length} records · {secs(tl.spans.filter((s) => s.kind === "turn").reduce((a, s) => a + s.durMs, 0))} active · {secs(tl.totalMs)} elapsed</span>
        <span className="spacer" />
        <label className="meta"><input type="checkbox" aria-label="Hide internal steps" checked={onlyKey} onChange={(e) => setOnlyKey(e.target.checked)} /> Internal steps hidden</label>
        <button onClick={() => setPlaying(!playing)} aria-pressed={playing}>{playing ? "Pause" : "Play"}</button>
        <button onClick={() => move(-1)} aria-label="Previous step">‹</button><button onClick={() => move(1)} aria-label="Next step">›</button>
        <button onClick={goError} disabled={tl.errors.length === 0} title="Jump to the next error (e)">{tl.errors.length ? `Next error (${tl.errors.length})` : "No errors"}</button>
        <button onClick={() => void store.open(id)} title="Open this session in chat">Open in chat</button>
      </div>
      <Summary store={store} id={id} records={records} tl={tl} onSelect={(seq) => { const i = tl.bySeq.get(seq); if (i !== undefined) setSel(i); }} goError={goError} />
      <StoryStrip tl={tl} selected={sel} onSelect={(i) => setSel(i)} />
      <div className="tracebody">
        <div className="timeline">
          <VirtualList count={rows.length} rowHeight={ROW} height={Math.max(240, (typeof innerHeight === "number" ? innerHeight : 800) - 300)} scrollTo={selRow >= 0 ? selRow : undefined} render={(k) => <TimelineRow span={rows[k]!.s} total={tl.totalMs} selected={rows[k]!.i === sel} onSelect={() => setSel(rows[k]!.i)} {...(rows[k]!.s.kind === "turn" ? { shut: shut.has(rows[k]!.s.seq), onToggle: () => setShut((cur) => { const n = new Set(cur); if (!n.delete(rows[k]!.s.seq)) n.add(rows[k]!.s.seq); return n; }) } : {})} />} />
        </div>
        <Inspector store={store} sessionId={id} span={selSpan} records={records} tl={tl} onSelectSeq={(seq) => { const i = tl.bySeq.get(seq); if (i !== undefined) setSel(i); }} onMarked={() => void load()} />
      </div>
      <FilesChanged tl={tl} onSelect={(seq) => { const i = tl.bySeq.get(seq); if (i !== undefined) setSel(i); }} />
    </div>
  );
}

export function TimelineRow({ span: s, total, selected, onSelect, shut, onToggle }: { span: Span; total: number; selected: boolean; onSelect: () => void; shut?: boolean; onToggle?: () => void }) {
  const left = total ? (s.startMs / total) * 100 : 0; const width = total ? Math.max(0.4, (s.durMs / total) * 100) : 0.4;
  return (
    <button className={`trow ${s.status} ${s.kind}${s.warn ? " warned" : ""} ${selected ? "sel" : ""}`} onClick={onSelect} data-testid="trace-span" data-seq={s.seq} aria-pressed={selected}>
      <span className="ticon" aria-hidden>{s.kind === "turn" && onToggle ? <span role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); onToggle(); } }} className="tchev" aria-label={shut ? "Show this turn's steps" : "Hide this turn's steps"} onClick={(e) => { e.stopPropagation(); onToggle(); }}>{shut ? "▸" : "▾"}</span> : ICON[s.kind]}</span><span className="tlabel">{s.label}</span><span className="tdetail">{s.kind === "llm" ? <span className="muted-model">{s.detail.replace(/^claude-/, "").replace(/\s+\d+ tokens\s*$/, "")}</span> : s.detail}</span>
      <span className="tpills">{s.kind === "llm" && s.tokens !== undefined && <span className="tp acc" title={`${s.tokens} tokens in, out and cached together`}>{tokens(s.tokens)} tok</span>}{s.kind === "llm" && s.costUsd !== undefined && <span className="tp cost" title="Cost of this model call">{money(s.costUsd)}</span>}</span>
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
      {span.warn && <div className="notice warnbox" data-testid="warn-note">{span.warn} Check the output below.</div>}
      {span.status === "error" && <div className="notice error">This step failed.{end?.data.error ? <> <code>{String(end.data.error).slice(0, 300)}</code></> : null}</div>}
      {span.kind === "tool" && <><div className="meta">arguments</div><pre>{JSON.stringify(rec.data.args, null, 2)}</pre>{end?.x?.output !== undefined && String(end.x.output) !== String(end?.data.error ?? "\u0000") && <><div className="meta">result{end.data.truncated ? " (shortened for the model; the full output is in the trace)" : ""}</div><pre>{end.x.output}{end.x.outputTruncated ? "\n… (shortened here)" : ""}</pre></>}{end && <div className="meta">{secs(end.data.durationMs ?? 0)}{end.data.exitCode !== undefined ? ` · exit ${end.data.exitCode}` : ""}</div>}</>}
      {span.kind === "llm" && <>
        {end?.x?.content?.map((b: any, i: number) => b.type === "text" ? <pre key={i}>{b.text}</pre> : b.type === "thinking" ? <details key={i}><summary>thinking</summary><pre>{b.text}</pre></details> : <div key={i} className="meta">called {b.name}</div>)}
        {end && <div className="ipills"><span className="tp">in {end.data.usage?.input ?? 0}</span><span className="tp">cached {end.data.usage?.cacheRead ?? 0}</span><span className="tp acc">out {end.data.usage?.output ?? 0}</span><span className="tp">{money(end.data.cost?.total ?? 0)}</span>{end.data.ttftMs !== undefined && <span className="tp">first token {secs(end.data.ttftMs)}</span>}{end.data.finishReason && <span className="tp">{String(end.data.finishReason)}</span>}</div>}
        {!ctx ? <button onClick={() => void showContext()}>What the model saw</button> : <ContextView ctx={ctx} />}
      </>}
      {span.kind === "turn" && <pre>{String(rec.data.input)}</pre>}
      {span.kind === "approval" && <ApprovalCard rec={rec} tl={tl} records={records} onSelectSeq={onSelectSeq} />}
      {span.kind === "file" && <FileCard rec={rec} span={span} tl={tl} records={records} onSelectSeq={onSelectSeq} />}
      {span.kind === "notice" && <div className="notice">{String(rec.data.text ?? rec.data.message ?? "")}</div>}
      {!["tool", "llm", "turn"].includes(span.kind) && <details className="raw"><summary>Raw record</summary><pre>{JSON.stringify(data, null, 2)}</pre></details>}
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

/** The tool call a step refers to: its record and span. */
function callOf(tl: Timeline, records: Rec[], callId: unknown) { const i = typeof callId === "string" ? tl.byCall.get(callId) : undefined; return i === undefined ? undefined : { span: tl.spans[i]!, rec: records.find((r) => r.seq === tl.spans[i]!.seq)! }; }

function ApprovalCard({ rec, tl, records, onSelectSeq }: { rec: Rec; tl: Timeline; records: Rec[]; onSelectSeq: (seq: number) => void }) {
  const d = rec.data as any; const call = callOf(tl, records, d.callId); const allow = d.decision === "allow";
  const who = d.decidedBy === "user" ? (allow ? "Allowed by you" : "Declined by you") : d.decidedBy === "rule" ? `${allow ? "Allowed" : "Declined"} automatically by rule: ${RULE_WORDS[d.rule] ?? d.rule ?? "unknown"}` : d.decidedBy === "mode" ? "Allowed because full access is on" : d.decidedBy === "no-one-to-ask" ? "Declined: nobody was there to ask" : String(d.decidedBy);
  const cmd = call?.rec.data.args?.command ?? call?.rec.data.args?.path;
  return (
    <div className={`card ${allow ? "okc" : "badc"}`} data-testid="approval-card">
      <div className="card-line"><span className={`pill ${allow ? "done" : "err"}`}>{allow ? "allowed" : "declined"}</span> {who}{d.waitMs ? <span className="meta"> · waited {secs(d.waitMs)}</span> : null}</div>
      {cmd !== undefined && <div className="withcopy"><pre className="args">{String(cmd)}</pre><CopyButton text={String(cmd)} label="Copy" /></div>}
      {call && <button className="link" onClick={() => onSelectSeq(call.span.seq)}>Go to the {call.span.label} step</button>}
    </div>
  );
}

/** A file change with what changed, taken from the arguments of the edit or write that made it. */
function FileCard({ rec, span, tl, records, onSelectSeq }: { rec: Rec; span: Span; tl: Timeline; records: Rec[]; onSelectSeq: (seq: number) => void }) {
  const d = rec.data as any; const at = tl.bySeq.get(span.seq) ?? 0;
  const writer = [...tl.spans.slice(0, at)].reverse().find((s) => s.kind === "tool" && (s.label === "edit" || s.label === "write") && s.turnSeq === span.turnSeq);
  const args = writer ? records.find((r) => r.seq === writer.seq)?.data.args : undefined;
  const edits: { old_text?: string; new_text?: string }[] = args?.edits ?? (args?.old_text !== undefined ? [{ old_text: args.old_text, new_text: args.new_text }] : []);
  const lines = (s: string | undefined) => String(s ?? "").split("\n");
  const verb = { create: "Created", modify: "Changed", delete: "Deleted", rename: "Renamed" }[d.op as string] ?? "Changed";
  return (
    <div className="card" data-testid="file-card">
      <div className="card-line"><span className="pill">{String(d.op)}</span> {verb} <code>{String(d.path)}</code> <CopyButton text={String(d.path)} label="Copy the path" /></div>
      {edits.length > 0 && <div className="diffbox">{edits.map((e, i) => <div key={i}>{e.old_text ? lines(e.old_text).map((l, j) => <div key={"o" + j} className="del">- {l}</div>) : null}{lines(e.new_text).map((l, j) => <div key={"n" + j} className="add">+ {l}</div>)}</div>)}</div>}
      {edits.length === 0 && args?.content !== undefined && <div className="diffbox">{lines(args.content).slice(0, 40).map((l, j) => <div key={j} className="add">+ {l}</div>)}{lines(args.content).length > 40 ? <div className="meta">… {lines(args.content).length - 40} more lines</div> : null}</div>}
      {writer && <button className="link" onClick={() => onSelectSeq(writer.seq)}>Go to the {writer.label} step that made it</button>}
    </div>
  );
}

/** One strip at the top of a trace that answers "what did this do, and did it work?" before any step is opened. */
function Summary({ store, id, records, tl, onSelect, goError }: { store: Store; id: string; records: Rec[]; tl: Timeline; onSelect: (seq: number) => void; goError: () => void }) {
  const turns = tl.spans.filter((s) => s.kind === "turn"); const task = String(records.find((r) => r.type === "turn.start")?.data.input ?? "");
  const last = [...records].reverse().find((r) => r.type === "llm.end" && (r as any).x?.content?.some((b: any) => b.type === "text"));
  const answer = last ? ((last as any).x.content as any[]).filter((b) => b.type === "text").map((b) => b.text).join(" ").replace(/[*_`#>]+/g, "").replace(/\s+/g, " ").trim() : ""; // the preview is plain text: markdown marks would show as stray symbols
  const denied = tl.spans.filter((s) => s.kind === "approval" && s.label === "declined").length; const errors = tl.errors.length; const warned = tl.spans.filter((s) => s.warn).length;
  const lastStatus = turns.at(-1)?.status; const outcome = lastStatus === "running" ? "running" : errors > 0 ? "with errors" : warned > 0 ? "looks failed" : lastStatus === "info" ? "stopped" : "done";
  const active = turns.reduce((a, s) => a + s.durMs, 0); const models = [...new Set(records.filter((r) => r.type === "llm.start").map((r) => String(r.data.model ?? "").replace(/^claude-/, "")))].filter(Boolean);
  const files = [...new Map(tl.files.map((f) => [f.path, f])).values()];
  return (
    <div className="summary" data-testid="trace-summary">
      <div className="sum-task"><div className="sum-title" title={task}>{task || "(no task)"}</div>{answer && <div className="sum-answer" title={answer}>{answer.slice(0, 260)}{answer.length > 260 ? "…" : ""}</div>}</div>
      <div className="sum-tiles">
        <div><small>Outcome</small><span className={`pill ${outcome === "done" ? "done" : outcome === "with errors" || outcome === "looks failed" ? "warn" : outcome === "running" ? "running" : ""}`}>{outcome}</span></div>
        <div><small>Active time</small><b>{secs(active)}</b></div><div><small>Cost</small><b>{money(tl.totalCostUsd)}</b></div>
        <div title="input, output and cached tokens added together"><small>Tokens</small><b>{tokens(tl.totalTokens)}</b></div><div><small>Turns</small><b>{turns.length}</b></div><div><small>Steps</small><b>{records.length}</b></div>
        {models.length > 0 && <div><small>Model</small><b>{models.join(", ")}</b></div>}
        {errors > 0 && <div><small>Errors</small><button className="link bad" onClick={goError} title="Jump to the first error">{errors}</button></div>}
        {warned > 0 && <div><small>Suspect</small><b title="Steps that returned 0 but whose output reads like a failure">{warned}</b></div>}
        {denied > 0 && <div><small>Declined</small><b>{denied}</b></div>}
        {files.length > 0 && <div className="sum-files"><small>Files changed</small><span>{files.map((f) => <button key={f.path} className="link" onClick={() => onSelect(f.seq)} title="Jump to the change">{base(f.path)}</button>)}</span></div>}
        <div className="sum-ids"><CopyButton text={id} label="Copy the session id" /></div>
      </div>
    </div>
  );
}

/** One row per turn: what happened, in order, at a glance. A red arrow marks the model call that came right after a failed or declined tool. The plain step list stays the way to reach everything. */
function StoryStrip({ tl, selected, onSelect }: { tl: Timeline; selected: number | undefined; onSelect: (index: number) => void }) {
  const turns = useMemo(() => buildStory(tl), [tl]);
  if (!turns.length) return null;
  return (
    <div className="story" data-testid="story-strip" aria-label="How each turn played out">
      {turns.map((t, n) => (
        <div className="story-turn" key={t.seq}>
          <span className="story-lab" title={t.title}>Turn {n + 1}</span>
          <div className="story-nodes">
            {t.nodes.map((nd) => (
              <span className="story-item" key={nd.seq}>
                {nd.after && <span className="story-react" title="The next model call after a failed or declined step" aria-hidden="true">↳</span>}
                <button className={`sn ${nd.kind} ${nd.status}${selected === nd.index ? " sel" : ""}`} onClick={() => onSelect(nd.index)} title={`${nd.name}${nd.status === "error" ? " (failed)" : nd.status === "denied" ? " (declined)" : ""}`} data-testid="story-node">
                  {nd.kind === "llm" ? "◆" : nd.name}
                </button>
              </span>
            ))}
          </div>
          {(t.errors > 0 || t.denied > 0) && <span className="story-sum">{t.errors > 0 && <span className="pill err">{t.errors} failed</span>}{t.denied > 0 && <span className="pill warn">{t.denied} declined</span>}</span>}
        </div>
      ))}
    </div>
  );
}
