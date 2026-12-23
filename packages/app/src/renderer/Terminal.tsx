// The Terminal tab. A shell the person types into, running in the project folder with their own rights; the model has no access to it.
// No pty: each command is its own process, so full-screen programs do not work, and only the working directory carries over
// (server/src/terminal.ts). What it does well: run commands, stream output, answer a prompt on stdin, and stop what is running.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ansiLines, type AnsiSpan } from "../shared/ansi.ts";
import type { Store } from "./store.ts";
import { IconClose, IconPlus, IconStop } from "./Icons.tsx";

interface Tm { id: string; cwd: string; text: string; dropped: number; running: { pid: number; command: string; startedAt: number } | null; history: string[]; stopped?: boolean }
const CAP = 256 * 1024; // matches the server's scrollback; a guess at what a person scrolls back through
const tail = (p: string) => { const parts = p.split("/").filter(Boolean); return parts.length <= 2 ? p : "…/" + parts.slice(-2).join("/"); };
const FG = ["#6b7280", "var(--err)", "var(--ok)", "var(--warn)", "var(--info, #6fb7e8)", "#c792ea", "#56b6c2", "var(--text)"];
const fgOf = (n: number) => (n < 8 ? FG[n] : n === 8 ? "var(--muted)" : `color-mix(in srgb, ${FG[n - 8]} 80%, white)`);
const spanStyle = (s: AnsiSpan) => ({ ...(s.fg !== undefined ? { color: fgOf(s.fg) } : {}), ...(s.bold ? { fontWeight: 600 } : {}), ...(s.dim ? { opacity: 0.6 } : {}), ...(s.italic ? { fontStyle: "italic" } : {}), ...(s.underline ? { textDecoration: "underline" } : {}) });

export function TerminalPanel({ store, cwd, active, onRunning }: { store: Store; cwd: string; active: boolean; onRunning?: (n: number) => void }) {
  const [terms, setTerms] = useState<Tm[]>([]); const [cur, setCur] = useState<string>(); const [input, setInput] = useState(""); const [hist, setHist] = useState(-1);
  const pending = useRef(new Map<string, string>()); const raf = useRef(0); const scroller = useRef<HTMLDivElement>(null); const stick = useRef(true); const inputRef = useRef<HTMLInputElement>(null); const booted = useRef(false);
  const update = useCallback((id: string, f: (t: Tm) => Tm) => setTerms((ts) => ts.map((t) => (t.id === id ? f(t) : t))), []);
  const append = (t: Tm, s: string): Tm => { let text = t.text + s, dropped = t.dropped; if (text.length > CAP) { dropped += text.length - CAP; text = text.slice(text.length - CAP); } return { ...t, text, dropped }; };
  const flush = useCallback(() => { raf.current = 0; const batch = [...pending.current]; pending.current.clear(); setTerms((ts) => ts.map((t) => { const add = batch.filter(([id]) => id === t.id).map(([, d]) => d).join(""); return add ? append(t, add) : t; })); }, []);
  const open = useCallback(async () => { try { const r = await store.rpc.call("term.open", { cwd }); setTerms((ts) => [...ts, { id: r.id, cwd: r.cwd, text: "", dropped: 0, running: null, history: [] }]); setCur(r.id); } catch (e) { store.error((e as Error).message); } }, [store, cwd]);
  // Reattach to terminals the server still has (after a reload), else start one.
  useEffect(() => {
    if (booted.current) return; booted.current = true;
    void (async () => { try { const r = await store.rpc.call("term.list", { cwd }); if (r.terminals.length) { setTerms(r.terminals.map((t: { id: string; cwd: string; scrollback: string; dropped: number; running: Tm["running"] }) => ({ id: t.id, cwd: t.cwd, text: t.scrollback, dropped: t.dropped, running: t.running, history: [] }))); setCur(r.terminals[0]!.id); } else await open(); } catch (e) { store.error((e as Error).message); } })();
  }, [store, cwd, open]);
  useEffect(() => {
    const f = (m: string, p: any) => {
      if (m === "term.data") { pending.current.set(p.id, (pending.current.get(p.id) ?? "") + p.data); if (!raf.current) raf.current = requestAnimationFrame(flush); }
      else { // flush what is queued first so the exit line lands after the output it belongs to
        flush();
        update(p.id, (t) => { const code = p.code; const secs = t.running ? ` · ${((Date.now() - t.running.startedAt) / 1000).toFixed(1)}s` : ""; const line = p.signal ? `[stopped by ${p.signal}${secs}]` : code === 0 ? `[exit 0${secs}]` : `[exit ${code}${secs}]`; return { ...append(t, `${t.text.endsWith("\n") || t.text === "" ? "" : "\n"}\x1b[2m${code === 0 ? "" : "\x1b[31m"}${line}\x1b[0m\n`), cwd: p.cwd ?? t.cwd, running: null, stopped: false }; });
      }
    };
    store.termSubs.add(f); return () => { store.termSubs.delete(f); if (raf.current) cancelAnimationFrame(raf.current); };
  }, [store, flush, update]);
  useEffect(() => { onRunning?.(terms.filter((t) => t.running).length); }, [terms, onRunning]);
  const t = terms.find((x) => x.id === cur); const lines = useMemo(() => (t ? ansiLines(t.text) : []), [t?.text]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const el = scroller.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [lines, cur]);
  useEffect(() => { if (active) inputRef.current?.focus(); }, [active, cur]);
  const run = async (command: string) => {
    if (!t) return; flush(); const echo = `\x1b[1m${tail(t.cwd)} ›\x1b[0m ${command}\n`;
    if (t.running) { update(t.id, (x) => append(x, `\x1b[2m${command}\x1b[0m\n`)); try { await store.rpc.call("term.input", { id: t.id, data: command + "\n" }); } catch (e) { store.error((e as Error).message); } return; }
    if (command.trim() === "clear") { update(t.id, (x) => ({ ...x, text: "", dropped: 0, history: [...x.history, command] })); return; }
    update(t.id, (x) => ({ ...append(x, echo), history: [...x.history, command] })); stick.current = true;
    try { const r = await store.rpc.call("term.run", { id: t.id, command }); update(t.id, (x) => ({ ...x, running: { pid: r.pid, command, startedAt: Date.now() } })); } catch (e) { update(t.id, (x) => append(x, `\x1b[31m${(e as Error).message}\x1b[0m\n`)); }
  };
  const stop = async (tm: Tm, signal: "INT" | "KILL") => { update(tm.id, (x) => ({ ...x, stopped: true })); try { await store.rpc.call("term.stop", { id: tm.id, signal }); } catch (e) { store.error((e as Error).message); } };
  const closeTerm = async (id: string) => { try { await store.rpc.call("term.close", { id }); } catch { /* already gone */ } setTerms((ts) => { const n = ts.filter((x) => x.id !== id); if (cur === id) setCur(n[n.length - 1]?.id); return n; }); };
  const running = terms.filter((x) => x.running);
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!t) return;
    if (e.key === "Enter") { const c = input; setInput(""); setHist(-1); if (c.trim() || t.running) void run(c); }
    else if (e.key === "c" && e.ctrlKey) { e.preventDefault(); if (t.running) void stop(t, "INT"); else setInput(""); }
    else if (e.key === "l" && e.ctrlKey) { e.preventDefault(); update(t.id, (x) => ({ ...x, text: "", dropped: 0 })); }
    else if (e.key === "ArrowUp") { e.preventDefault(); const n = Math.min(t.history.length - 1, hist + 1); if (n >= 0) { setHist(n); setInput(t.history[t.history.length - 1 - n]!); } }
    else if (e.key === "ArrowDown") { e.preventDefault(); const n = hist - 1; setHist(n); setInput(n < 0 ? "" : t.history[t.history.length - 1 - n]!); }
  };
  return (
    <div className="termpanel" data-testid="terminal" hidden={!active}>
      <div className="tmtabs" role="tablist" aria-label="Terminals">
        {terms.map((x, i) => <div key={x.id} role="presentation" className={`etab${x.id === cur ? " on" : ""}`}><button role="tab" aria-selected={x.id === cur} onClick={() => setCur(x.id)}>{x.running && <span className="rundot" aria-label="running" />}<span>Terminal {i + 1}</span></button><button className="x" aria-label={`Close terminal ${i + 1}`} title={x.running ? "Close and stop what is running" : "Close"} onClick={() => void closeTerm(x.id)}><IconClose /></button></div>)}
        <button className="icon-btn" aria-label="New terminal" title="New terminal" onClick={() => void open()}><IconPlus /></button>
      </div>
      {running.length > 0 && <div className="procbar" data-testid="processes" aria-label="Running processes">{running.map((x) => <div key={x.id} className="proc"><span className="rundot" /><code title={x.running!.command}>{x.running!.command}</code><span className="meta">pid {x.running!.pid}</span><button className="link" onClick={() => void stop(x, x.stopped ? "KILL" : "INT")} title={x.stopped ? "It did not stop: send SIGKILL" : "Interrupt (Ctrl+C)"}><IconStop /> {x.stopped ? "Force quit" : "Stop"}</button></div>)}</div>}
      <div className="tmout" ref={scroller} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }} onClick={() => { if (!getSelection()?.toString()) inputRef.current?.focus(); }}>
        {t && t.dropped > 0 && <div className="meta">Older output was dropped ({t.dropped.toLocaleString()} characters).</div>}
        {t && t.text === "" && <div className="tm-empty meta">Run a command in this project folder. Ctrl+C stops what is running, Ctrl+L clears, ↑ recalls history.</div>}
        <pre>{lines.map((l, i) => <div key={i}>{l.length ? l.map((s, j) => <span key={j} style={spanStyle(s)}>{s.text}</span>) : "\u00a0"}</div>)}</pre>
      </div>
      <div className="tmin"><span className="prompt" title={t?.cwd}>{t?.running ? "stdin" : tail(t?.cwd ?? cwd)} ›</span>
        <input ref={inputRef} aria-label={t?.running ? "Type into the running command" : "Command"} placeholder={t?.running ? "Type a line for the running command (Ctrl+C stops it)" : "Run a command"} spellCheck={false} autoCapitalize="off" autoCorrect="off" value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={onKey} disabled={!t} /></div>
    </div>
  );
}
