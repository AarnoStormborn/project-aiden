import { useEffect, useRef, useState, type ReactNode } from "react";
import { cacheHit, durationMs, splitTurn, toolCount, type Item, type ToolItem, type Turn } from "../shared/model.ts";
import { money, secs, tokens } from "./format.ts";
import { Markdown, StreamingMarkdown } from "./Markdown.tsx";
import { type ApprovalReq, type LiveState, type Store, useStore } from "./store.ts";

const ICON: Record<string, string> = { running: "◌", awaiting: "⏸", ok: "✓", error: "✕", denied: "⊘", interrupted: "■" };
const LABEL: Record<string, string> = { running: "running", awaiting: "waiting for you", ok: "done", error: "failed", denied: "declined", interrupted: "stopped" };

export function ToolRow({ t, open: initial = false }: { t: ToolItem; open?: boolean }) {
  const [open, setOpen] = useState(initial);
  const lines = t.output ? t.output.split("\n").length : 0;
  return (
    <div className={`tool ${t.status}`} data-testid={`tool-${t.name}`}>
      <button className="toolhead" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="icon" aria-label={LABEL[t.status]} title={LABEL[t.status]}>{ICON[t.status]}</span>
        <span className="name">{t.name}</span><span className="summary">{t.summary}</span>
        <span className="meta">{t.status === "awaiting" ? "waiting for you" : t.durationMs !== undefined ? secs(t.durationMs) : ""}{lines > 1 ? ` · ${lines} lines` : ""}</span>
      </button>
      {open && (
        <div className="toolbody">
          {t.approval && <div className="approved">{t.approval.decision === "allow" ? "allowed" : "declined"} by {t.approval.decidedBy === "user" ? "you" : t.approval.decidedBy}{t.approval.waitMs ? ` (waited ${secs(t.approval.waitMs)})` : ""}</div>}
          <pre className="args">{t.name === "bash" ? String(t.args?.command ?? "") : JSON.stringify(t.args, null, 2)}</pre>
          {t.error && <pre className="err">{t.error}</pre>}
          {t.output !== undefined && <pre className="out">{t.output}{t.outputTruncated ? "\n… (shortened here; the full output is in the trace)" : ""}</pre>}
        </div>
      )}
    </div>
  );
}

function WorkBlock({ items, running }: { items: Item[]; running: boolean }) {
  const n = toolCount(items); const [open, setOpen] = useState(running);
  useEffect(() => { if (running) setOpen(true); }, [running]);
  if (!items.length) return null;
  return (
    <div className="work">
      <button className="workhead" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? "▾" : "▸"} {running ? "Working" : "Worked"} · {n} tool call{n === 1 ? "" : "s"}</button>
      {open && items.map((i, k) => i.kind === "tool" ? <ToolRow key={i.callId} t={i} /> : i.kind === "text" ? <div key={k} className="aside"><Markdown text={i.text} /></div> : i.kind === "thinking" ? <details key={k} className="thinking"><summary>thinking</summary><pre>{i.text}</pre></details> : <div key={k} className={`notice ${i.level}`}>{i.text}</div>)}
    </div>
  );
}

export function TurnView({ turn, store, sessionId, live }: { turn: Turn; store: Store; sessionId: string; live?: { text: string; thinking: string } }) {
  const { work, final } = splitTurn(turn); const running = turn.status === "running";
  const u = turn.usage; const [marked, setMarked] = useState<string>();
  const mark = (kind: "thumbs-up" | "thumbs-down") => { setMarked(kind); void store.rpc.call("trace.annotate", { sessionId, seq: turn.seq, kind }).catch((e) => store.error(e.message)); };
  return (
    <section className="turn" data-testid="turn">
      <div className="user" data-testid="user-message">{turn.input}</div>
      <WorkBlock items={work} running={running} />
      {running && live?.text ? <StreamingMarkdown text={live.text} /> : null}
      {final && <div className="answer" data-testid="answer"><Markdown text={final.text} /></div>}
      {turn.status !== "running" && turn.status !== "done" && <div className={`status ${turn.status}`}>{turn.status === "interrupted" ? "Stopped. Partial work is kept and shown above." : turn.message ?? turn.status}</div>}
      {!running && (
        <footer className="foot" data-testid="turn-footer">
          <span>{tokens(u.input + u.cacheRead + u.cacheWrite)} in · {tokens(u.output)} out</span><span>cache {Math.round(cacheHit(u) * 100)}%</span><span>{money(u.costUsd)}</span><span>{secs(durationMs(turn))}</span>
          <span className="spacer" />
          <button className={marked === "thumbs-up" ? "on" : ""} onClick={() => mark("thumbs-up")} title="Mark this turn as good" aria-label="good">👍</button>
          <button className={marked === "thumbs-down" ? "on" : ""} onClick={() => mark("thumbs-down")} title="Mark this turn as bad" aria-label="bad">👎</button>
          <button disabled title="Learnings arrive with milestone M6">Learn from this</button>
        </footer>
      )}
    </section>
  );
}

function Diffish({ a }: { a: ApprovalReq }) {
  const args = a.args ?? {};
  if (a.tool === "bash") return <pre className="cmd">{String(args.command ?? "")}</pre>;
  if (a.tool === "edit") {
    const edits = args.edits ?? [{ old_text: args.old_text, new_text: args.new_text }];
    return <div className="diffbox">{edits.map((e: any, i: number) => <div key={i}>{String(e.old_text ?? "").split("\n").map((l: string, j: number) => <div key={"o" + j} className="del">- {l}</div>)}{String(e.new_text ?? "").split("\n").map((l: string, j: number) => <div key={"n" + j} className="add">+ {l}</div>)}</div>)}</div>;
  }
  if (a.tool === "write") { const c = String(args.content ?? ""); const ls = c.split("\n"); return <div className="diffbox">{ls.slice(0, 30).map((l, j) => <div key={j} className="add">+ {l}</div>)}{ls.length > 30 ? <div className="meta">… {ls.length - 30} more lines</div> : null}</div>; }
  return <pre className="cmd">{JSON.stringify(args, null, 2)}</pre>;
}

export function ApprovalCard({ a, store }: { a: ApprovalReq; store: Store }) {
  const answer = (decision: "allow" | "deny", remember: "once" | "session" | "project" = "once") => store.rpc.call("approval.respond", { sessionId: a.sessionId, callId: a.callId, decision, remember }).catch((e) => store.error(e.message));
  return (
    <div className="approval" role="alertdialog" aria-label="Approval needed" data-testid="approval">
      <div className="title">Aiden wants to {a.tool === "bash" ? "run a command" : `use ${a.tool}`}: <strong>{a.summary}</strong></div>
      <div className="reason">{a.reason}</div>
      <Diffish a={a} />
      {a.noCheckpoint && <div className="warn">This runs outside the sandbox, so it cannot be undone from the changes panel.</div>}
      <div className="buttons">
        <button className="primary" onClick={() => answer("allow")}>Allow once</button>
        <button onClick={() => answer("allow", "session")}>Allow for this session</button>
        <button onClick={() => answer("allow", "project")}>Allow for this project</button>
        <button className="danger" onClick={() => answer("deny")}>Deny</button>
      </div>
    </div>
  );
}

export function Composer({ store, sessionId, state }: { store: Store; sessionId: string; state?: LiveState }) {
  const [text, setText] = useState(""); const busy = !!state?.busy;
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { ref.current?.focus(); }, [sessionId]);
  const run = async (input: string, how: "start" | "steer") => {
    const t = input.trim(); if (!t) return;
    setText(""); // cleared before any await, so text typed while a command runs is not glued onto it
    if (t.startsWith("/")) { await command(t); return; }
    try { await store.rpc.call(how === "steer" ? "turn.steer" : "turn.start", { sessionId, input: t }); } catch (e) { store.error((e as Error).message); setText(t); }
  };
  const command = async (t: string): Promise<boolean> => {
    const [c, arg] = t.split(/\s+/);
    if (c === "/stop") { await store.rpc.call("turn.interrupt", { sessionId }); return true; }
    if (c === "/mode" && arg && ["ask", "workspace", "full"].includes(arg)) { await store.rpc.call("session.setMode", { sessionId, mode: arg }).catch((e) => store.error(e.message)); return true; }
    if (c === "/traces") { store.set({ view: "traces" }); return true; }
    store.error(`Unknown command ${c}. Try /mode ask|workspace|full, /stop or /traces.`); return true;
  };
  return (
    <div className="composer" data-testid="composer">
      {state && state.queue.length > 0 && <div className="queued" data-testid="queued">{state.queue.length} queued: {state.queue.map((q, i) => <span key={i} className="chip">{q.slice(0, 40)}</span>)}</div>}
      <textarea ref={ref} value={text} rows={2} placeholder={busy ? "Type to queue the next message, or steer the current one…" : "Ask Aiden to do something… (/mode, /stop, /traces)"} aria-label="Message"
        onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void run(text, "start"); } }} />
      <div className="row">
        <span className="meta">{state ? `${state.model} · ` : ""}</span>
        {state && <select aria-label="Permission mode" value={state.mode} disabled={busy} onChange={(e) => void store.rpc.call("session.setMode", { sessionId, mode: e.target.value }).catch((er) => store.error(er.message))}>
          <option value="ask">Ask before changes</option><option value="workspace">Workspace (sandboxed)</option><option value="full">Full access</option></select>}
        <span className="spacer" />
        {busy && <button onClick={() => void run(text, "steer")} disabled={!text.trim()} title="Inject this before the next model call">Steer</button>}
        {busy ? <button className="danger" onClick={() => void store.rpc.call("turn.interrupt", { sessionId })}>Stop</button> : null}
        <button className="primary" onClick={() => void run(text, "start")} disabled={!text.trim()}>{busy ? "Queue" : "Send"}</button>
      </div>
    </div>
  );
}

export function ChatPane({ store }: { store: Store }): ReactNode {
  const id = useStore(store, (s) => s.currentId); const chats = useStore(store, (s) => s.chats); const approvals = useStore(store, (s) => s.approvals);
  const liveAll = useStore(store, (s) => s.live); const state = useStore(store, (s) => (id ? s.states[id] : undefined)); const hasKey = useStore(store, (s) => s.hasKey);
  const end = useRef<HTMLDivElement>(null); const chat = store.chatOf(id); void chats;
  useEffect(() => { end.current?.scrollIntoView?.({ block: "end" }); }, [chat.lastSeq, liveAll[id ?? ""]?.text, approvals.length]);
  if (!id) return <div className="empty"><h2>Aiden</h2><p>Pick a session, or start a new one in a project folder.</p>{!hasKey && <p className="warn">No API key found. Set ANTHROPIC_API_KEY before starting, or add one in Settings.</p>}</div>;
  const mine = approvals.filter((a) => a.sessionId === id);
  const ctx = state ? Math.min(100, Math.round((state.contextTokens / (store.state.models.find((m) => m.id === state.model)?.contextWindow ?? 200_000)) * 100)) : 0;
  return (
    <div className="chat">
      <header className="chathead"><strong data-testid="cwd">{chat.cwd || state?.cwd}</strong><span className="spacer" />{state && <><span title="Spent this session">{money(state.costUsd)}</span><span title="Context window in use">ctx {ctx}%</span></>}</header>
      {!hasKey && <div className="banner warn">No API key is set, so the model cannot be called. Set ANTHROPIC_API_KEY and restart, or add a key in Settings.</div>}
      <div className="messages" data-testid="messages">
        {chat.turns.length === 0 && <div className="hint">Ask a question or describe a task.</div>}
        {chat.turns.map((t) => <TurnView key={t.id} turn={t} store={store} sessionId={id} {...(t.status === "running" && liveAll[id] ? { live: liveAll[id] } : {})} />)}
        {mine.map((a) => <ApprovalCard key={a.callId} a={a} store={store} />)}
        <div ref={end} />
      </div>
      <Composer store={store} sessionId={id} {...(state ? { state } : {})} />
    </div>
  );
}
