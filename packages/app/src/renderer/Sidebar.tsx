import { useState } from "react";
import { ago, base, money } from "./format.ts";
import { type SessionRow, type Store, useStore } from "./store.ts";

export function Sidebar({ store }: { store: Store }) {
  const sessions = useStore(store, (s) => s.sessions); const projects = useStore(store, (s) => s.projects); const states = useStore(store, (s) => s.states);
  const approvals = useStore(store, (s) => s.approvals); const currentId = useStore(store, (s) => s.currentId); const view = useStore(store, (s) => s.view); const connected = useStore(store, (s) => s.connected);
  const [adding, setAdding] = useState(false); const [path, setPath] = useState("");
  const create = async (cwd: string) => {
    try { const r = await store.rpc.call("session.create", { cwd }); await store.refreshSessions(); await store.open(r.sessionId); setAdding(false); setPath(""); } catch (e) { store.error((e as Error).message); }
  };
  const pick = async () => { const p = await (window as any).aiden?.pickFolder?.(); if (p) await create(p); else setAdding(true); };
  const byProject = new Map<string, SessionRow[]>(); for (const s of sessions) byProject.set(s.cwd, [...(byProject.get(s.cwd) ?? []), s]);
  for (const p of projects) if (!byProject.has(p.cwd)) byProject.set(p.cwd, []);
  const dot = (s: SessionRow) => { const st = states[s.id] ?? s.live; if (approvals.some((a) => a.sessionId === s.id)) return <span className="dot ask" title="Needs your approval" aria-label="needs approval" />; if (st?.busy) return <span className="dot run" title="Running" aria-label="running" />; if (s.status === "error") return <span className="dot err" title="Last turn failed" aria-label="error" />; return <span className="dot" />; };
  return (
    <nav className="sidebar" aria-label="Sessions">
      <div className="brand"><strong>Aiden</strong><span className={`conn ${connected ? "up" : "down"}`} title={connected ? "Connected to the core" : "Reconnecting…"}>{connected ? "●" : "○"}</span></div>
      <button className="primary newbtn" onClick={() => void pick()}>New session…</button>
      {adding && (
        <div className="addbox">
          <input autoFocus value={path} placeholder="/path/to/project" aria-label="Project folder" onChange={(e) => setPath(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && path.trim()) void create(path.trim()); }} />
          {projects.map((p) => <button key={p.id} className="link" onClick={() => void create(p.cwd)}>{base(p.cwd)}</button>)}
          <button className="primary" disabled={!path.trim()} onClick={() => void create(path.trim())}>Start</button>
        </div>
      )}
      <div className="list">
        {[...byProject].map(([cwd, rows]) => (
          <div key={cwd} className="project">
            <div className="projname" title={cwd}>{base(cwd)}<button className="link plus" aria-label={`New session in ${base(cwd)}`} onClick={() => void create(cwd)}>＋</button></div>
            {rows.map((s) => (
              <button key={s.id} className={`sess ${s.id === currentId && view === "chat" ? "current" : ""}`} onClick={() => void store.open(s.id)} data-testid="session-row">
                {dot(s)}<span className="stitle">{s.title}</span><span className="smeta">{ago(s.updated)} · {money(s.costUsd)}</span>
              </button>
            ))}
          </div>
        ))}
        {sessions.length === 0 && projects.length === 0 && <div className="meta pad">No sessions yet.</div>}
      </div>
      <div className="navfoot">
        <button className={view === "traces" ? "current" : ""} onClick={() => store.set({ view: "traces" })}>Traces</button>
        <button className={view === "settings" ? "current" : ""} onClick={() => store.set({ view: "settings" })}>Settings</button>
      </div>
    </nav>
  );
}
