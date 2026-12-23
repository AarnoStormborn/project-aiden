import { useEffect, useRef, useState, type ReactNode } from "react";

/** The rule that decided, in words a person reads; the raw rule id stays in the trace. */
export const RULE_WORDS: Record<string, string> = { "sandboxed-exec": "runs inside the sandbox", "workspace-write": "edits inside the project", read: "reads are always allowed", "fetch-allowlist": "the address is on your allow list", "full-mode": "full access is on" };
const ruleWords = (r?: string) => (r ? (r.startsWith("remembered:") ? "you allowed this before" : RULE_WORDS[r] ?? r) : "");

export const Thumb = ({ down }: { down?: boolean }) => <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={down ? { transform: "rotate(180deg)" } : undefined}><path d="M5 7.2V14H3V7.2zM5 7.2l2.6-5c1.2 0 1.9.9 1.6 2L8.8 6h3.4a1.2 1.2 0 011.2 1.5l-1.1 5.2a1.4 1.4 0 01-1.4 1.1H5"/></svg>;
import { cacheHit, durationMs, splitTurn, toolCount, type Item, type ToolItem, type Turn } from "../shared/model.ts";
import { midTruncate, money, secs, tokens } from "./format.ts";
import { CopyButton } from "./Copy.tsx";
import { Markdown, StreamingMarkdown, useSmoothText } from "./Markdown.tsx";
import { Composer, NewSession } from "./Composer.tsx";
import { IconPanel } from "./Icons.tsx";
import { type ApprovalReq, type Store, useStore } from "./store.ts";

export { Composer };

const ICON: Record<string, string> = { running: "◌", awaiting: "⏸", ok: "", error: "✕", denied: "⊘", interrupted: "■" };
const LABEL: Record<string, string> = { running: "running", awaiting: "waiting for you", ok: "done", error: "failed", denied: "declined", interrupted: "stopped" };
/** What a tool call is called in the chat: a verb, so a column of calls reads as a log of what was done, not as function names. */
const VERB: Record<string, [string, string]> = { bash: ["Running", "Ran"], read: ["Reading", "Read"], edit: ["Editing", "Edited"], write: ["Writing", "Wrote"], grep: ["Searching", "Searched"], glob: ["Listing", "Listed"], web_fetch: ["Fetching", "Fetched"], skill: ["Loading skill", "Used skill"] };
const Chv = ({ open }: { open: boolean }) => <svg className={`chv${open ? " open" : ""}`} viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4" /></svg>;
const Brain = () => <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 4a3 3 0 00-3 3 3 3 0 00-2 5 3 3 0 002 5 3 3 0 003 3V4zM15 4a3 3 0 013 3 3 3 0 012 5 3 3 0 01-2 5 3 3 0 01-3 3V4z" /></svg>;

/** One tool call, muted: a verb and what it acted on, with its time; open it to see the arguments, the result and why it was allowed. */
export function ToolRow({ t, open: initial = false }: { t: ToolItem; open?: boolean }) {
  const [open, setOpen] = useState(initial);
  const lines = t.output ? t.output.split("\n").length : 0; const [ing, ed] = VERB[t.name] ?? [t.name, t.name];
  // a call that did not happen is not described as done: "Declined edit x", "Failed read x" (round 9: a declined edit read "Edited")
  const verb = t.status === "denied" ? "Declined" : t.status === "error" ? "Failed" : t.status === "running" || t.status === "awaiting" ? ing : ed; const showName = !VERB[t.name] || t.status === "denied" || t.status === "error";
  return (
    <div className={`tool ${t.status}`} data-testid={`tool-${t.name}`}>
      <button className="toolhead" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="icon" aria-label={LABEL[t.status]} title={LABEL[t.status]}>{ICON[t.status]}</span>
        <span className="verb">{verb}</span>{showName && <span className="name">{t.name}</span>}<span className="tsum">{t.summary}</span>
        <span className="meta">{t.status === "awaiting" ? "waiting for you" : t.durationMs !== undefined ? secs(t.durationMs) : ""}{lines > 1 ? ` · ${lines} lines` : ""}</span><Chv open={open} />
      </button>
      {open && (
        <div className="toolbody">
          {t.approval && <div className="approved">{t.approval.decision === "allow" ? "allowed" : "declined"} by {t.approval.decidedBy === "user" ? "you" : t.approval.decidedBy === "rule" ? `rule: ${ruleWords(t.approval.rule)}` : t.approval.decidedBy}{t.approval.waitMs ? ` (waited ${secs(t.approval.waitMs)})` : ""}</div>}
          <div className="withcopy"><pre className="args">{t.name === "bash" ? String(t.args?.command ?? "") : JSON.stringify(t.args, null, 2)}</pre><CopyButton text={t.name === "bash" ? String(t.args?.command ?? "") : JSON.stringify(t.args, null, 2)} label={t.name === "bash" ? "Copy the command" : "Copy the arguments"} /></div>
          {t.error && <pre className="err">{t.error}</pre>}
          {t.output !== undefined && <div className="withcopy"><pre className="out">{t.output}{t.outputTruncated ? "\n… (shortened here; the full output is in the trace)" : ""}</pre><CopyButton text={t.output} label="Copy the output" /></div>}
        </div>
      )}
    </div>
  );
}

/** The model's reasoning, muted. Open while it is being written; afterwards it folds to "Thought" and opens on a click. */
export function ThinkingRow({ text, durationMs, live = false }: { text: string; durationMs?: number | undefined; live?: boolean }) {
  const [open, setOpen] = useState(live); useEffect(() => { if (live) setOpen(true); }, [live]);
  return (
    <div className="think" data-testid="thinking">
      <button className="thinkhead" onClick={() => setOpen(!open)} aria-expanded={open}><Brain /><span>{live ? "Thinking…" : durationMs !== undefined ? `Thought for ${secs(durationMs)}` : "Thought"}</span><Chv open={open} /></button>
      {open && <div className="thinkbody">{text}</div>}
    </div>
  );
}

function WorkBlock({ items, running, durationMs: dur, liveThinking }: { items: Item[]; running: boolean; durationMs: number; liveThinking?: string | undefined }) {
  const n = toolCount(items); const [open, setOpen] = useState(running);
  useEffect(() => { if (running) setOpen(true); }, [running]);
  if (!items.length && !liveThinking) return null;
  const declined = items.filter((i) => i.kind === "tool" && i.status === "denied").length, failed = items.filter((i) => i.kind === "tool" && i.status === "error").length;
  const what = [n ? `${n} tool call${n === 1 ? "" : "s"}` : "", declined ? `${declined} declined` : "", failed ? `${failed} failed` : "", items.some((i) => i.kind === "thinking") || liveThinking ? "thinking" : ""].filter(Boolean).join(" · ");
  return (
    <div className="work">
      <button className="workhead" onClick={() => setOpen(!open)} aria-expanded={open}>{running ? "Working" : dur > 0 ? `Worked for ${secs(dur)}` : "Worked"}{what ? ` · ${what}` : ""}<Chv open={open} /></button>
      {open && <div className="workbody">{items.map((i, k) => i.kind === "tool" ? <ToolRow key={i.callId} t={i} /> : i.kind === "text" ? <div key={k} className="aside"><Markdown text={i.text} /></div> : i.kind === "thinking" ? <ThinkingRow key={k} text={i.text} durationMs={i.durationMs} /> : <div key={k} className={`notice ${i.level}`}>{i.text}</div>)}
        {liveThinking ? <ThinkingRow live text={liveThinking} /> : null}</div>}
    </div>
  );
}

export function TurnView({ turn, store, sessionId, live }: { turn: Turn; store: Store; sessionId: string; live?: { text: string; thinking: string } }) {
  const { work, final } = splitTurn(turn); const running = turn.status === "running";
  const u = turn.usage; const [marked, setMarked] = useState<string>();
  const mark = (kind: "thumbs-up" | "thumbs-down") => { setMarked(kind); void store.rpc.call("trace.annotate", { sessionId, seq: turn.seq, kind }).catch((e) => store.error(e.message)); };
  // The answer is paced as one piece from the first streamed character to the last: while the turn runs it is the live text (or the call's
  // text that just finished, before a tool call or the end of the turn says what it was); afterwards it is the final text, carrying on from where it was.
  const lastItem = turn.items[turn.items.length - 1]; const tail = running && !live?.text && lastItem?.kind === "text" ? lastItem : undefined;
  const streamText = running ? live?.text || tail?.text || "" : final?.text ?? "";
  // Only text that streamed in while this view was open is paced. A session opened from disk (or a turn replayed on reconnect) shows its text at once:
  // replaying a finished answer at reading speed would make opening an old session feel broken.
  const sawLive = useRef(false); if (running && live?.text) sawLive.current = true;
  const paced = sawLive.current; const shownText = useSmoothText(paced ? streamText : "", paced && turn.status !== "interrupted"); // a stopped turn shows what it has at once
  const revealing = paced && turn.status !== "interrupted" && shownText.length < streamText.length; const shownWork = tail && paced ? work.filter((i) => i !== tail) : work;
  return (
    <section className="turn" data-testid="turn">
      <div className="user" data-testid="user-message">{turn.input}</div>
      <WorkBlock items={shownWork} running={running} durationMs={durationMs(turn)} liveThinking={running ? live?.thinking : undefined} />
      {paced && streamText ? <div className={running ? "streamed" : "answer"} data-testid={running ? undefined : "answer"}><StreamingMarkdown text={turn.status === "interrupted" ? streamText : shownText} smooth={false} final={!running && !revealing} /></div>
        : !running && final ? <div className="answer" data-testid="answer"><Markdown text={final.text} /></div> : null}
      {!revealing && turn.status !== "running" && turn.status !== "done" && <div className={`status ${turn.status}`}>{turn.status === "interrupted" ? "Stopped. Partial work is kept and shown above." : turn.message ?? turn.status}</div>}
      {!running && !revealing && (
        <footer className="foot" data-testid="turn-footer">
          <span>{tokens(u.input + u.cacheRead + u.cacheWrite)} in · {tokens(u.output)} out</span><span>cache {Math.round(cacheHit(u) * 100)}%</span><span>{money(u.costUsd)}</span><span>{secs(durationMs(turn))}</span>
          <span className="foot-actions">
          <button className={marked === "thumbs-up" ? "on" : ""} onClick={() => mark("thumbs-up")} title="Mark this turn as good" aria-label="good"><Thumb /></button>
          <button className={marked === "thumbs-down" ? "on" : ""} onClick={() => mark("thumbs-down")} title="Mark this turn as bad" aria-label="bad"><Thumb down /></button>
          <button disabled title="Learnings arrive with milestone M6">Learn from this</button>
          </span>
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

export function ChatPane({ store }: { store: Store }): ReactNode {
  const id = useStore(store, (s) => s.currentId); const chats = useStore(store, (s) => s.chats); const approvals = useStore(store, (s) => s.approvals);
  const panelOpen = useStore(store, (s) => s.panelOpen); const liveAll = useStore(store, (s) => s.live); const state = useStore(store, (s) => (id ? s.states[id] : undefined));
  const box = useRef<HTMLDivElement>(null); const stick = useRef(true); const lastTop = useRef(0); const chat = store.chatOf(id); void chats;
  const loaded = !!(id && chats[id]);
  const running = chat.turns.some((x) => x.status === "running");
  // Follow the end of the conversation while it grows, unless the person has scrolled up to read: then leave them where they are.
  useEffect(() => { stick.current = true; }, [id]);
  useEffect(() => {
    const e = box.current; if (!e) return; let raf = 0;
    // keeps following while the answer is still being revealed after the turn has ended, not only while it runs
    const tick = () => { if (stick.current && e.scrollTop + e.clientHeight < e.scrollHeight - 1) { e.scrollTop = e.scrollHeight; lastTop.current = e.scrollTop; } raf = requestAnimationFrame(tick); };
    tick(); return () => cancelAnimationFrame(raf);
  }, [running, chat.lastSeq, approvals.length, id]);
  if (!id) return <NewSession store={store} />;
  const mine = approvals.filter((a) => a.sessionId === id);
  return (
    <div className="chat">
      <header className="chathead"><strong data-testid="cwd" title={chat.cwd || state?.cwd}>{midTruncate(chat.cwd || state?.cwd || "")}</strong><span className="spacer" /><button className="icon-btn" aria-pressed={panelOpen} aria-label={panelOpen ? "Hide the panel" : "Show the panel"} title={panelOpen ? "Hide the panel" : "Show the panel"} onClick={() => store.set({ panelOpen: !panelOpen })}><IconPanel /></button></header>
      <div className="messages" data-testid="messages" ref={box} // Leaving the bottom is the reader\'s choice and wins at once: any upward wheel or drag stops the follow before the next frame can pull the view back
        // (round 10: with the follow loop running all the time, small upward steps were undone every frame and the chat could not be scrolled up).
        onWheel={(e) => { if (e.deltaY < 0) stick.current = false; }} onTouchMove={() => { stick.current = false; }}
        // resume only when really back at the end: a wider margin pulled small upward steps back
        onScroll={(e) => { const el = e.currentTarget; const up = el.scrollTop < lastTop.current - 2; lastTop.current = el.scrollTop; if (up) stick.current = false; else if (el.scrollHeight - el.scrollTop - el.clientHeight < 24) stick.current = true; }}>
        {chat.turns.length === 0 && <div className="hint">{loaded ? "Ask a question or describe a task." : "Loading the conversation…"}</div>}
        {chat.turns.map((t) => <TurnView key={t.id} turn={t} store={store} sessionId={id} {...(t.status === "running" && liveAll[id] ? { live: liveAll[id] } : {})} />)}
        {mine.map((a) => <ApprovalCard key={a.callId} a={a} store={store} />)}
      </div>
      <Composer store={store} sessionId={id} {...(state ? { state } : {})} />
    </div>
  );
}
