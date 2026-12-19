import { useState, type ReactNode } from "react";
import { ago, base, money } from "./format.ts";
import { type SessionRow, type Store, useStore } from "./store.ts";


const PATHS: Record<string, string> = {
  plus: '<path d="M8 3v10M3 8h10"/>', search: '<circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2L13.5 13.5"/>',
  stack: '<path d="M2.5 5.5L8 3l5.5 2.5L8 8z"/><path d="M2.5 8.5L8 11l5.5-2.5M2.5 11.5L8 14l5.5-2.5"/>',
  more: '<circle cx="3.5" cy="8" r="1" fill="currentColor"/><circle cx="8" cy="8" r="1" fill="currentColor"/><circle cx="12.5" cy="8" r="1" fill="currentColor"/>',
  puzzle: '<path d="M6.5 3.5a1.5 1.5 0 013 0V5H12a1 1 0 011 1v2.5h-1.5a1.5 1.5 0 000 3H13V14a1 1 0 01-1 1H9.5v-1.5a1.5 1.5 0 00-3 0V15H4a1 1 0 01-1-1v-2.5h1.5a1.5 1.5 0 000-3H3V6a1 1 0 011-1h2.5z"/>',
  trace: '<path d="M2 8h2.5l1.5-4 3 8 1.5-4H14"/>', gear: '<circle cx="8" cy="8" r="2"/><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1"/>',
  chev: '<path d="M4 6l4 4 4-4"/>', folder: '<path d="M2 4.5a1 1 0 011-1h3l1.5 1.5H13a1 1 0 011 1V12a1 1 0 01-1 1H3a1 1 0 01-1-1z"/>',
};
function Ic({ n, cls = "" }: { n: keyof typeof PATHS; cls?: string }) { return <svg className={`nv-ic ${cls}`} viewBox="0 0 16 16" aria-hidden="true" dangerouslySetInnerHTML={{ __html: PATHS[n]! }} />; }
function NavItem({ icon, children, current, onClick, label }: { icon: keyof typeof PATHS; children: ReactNode; current?: boolean; onClick: () => void; label?: string }) {
  return <button className={`nv-item ${current ? "current" : ""}`} onClick={onClick} {...(label ? { "aria-label": label } : {})}><Ic n={icon} />{children}</button>;
}

export function Sidebar({ store }: { store: Store }) {
  const sessions = useStore(store, (s) => s.sessions); const projects = useStore(store, (s) => s.projects); const states = useStore(store, (s) => s.states);
  const approvals = useStore(store, (s) => s.approvals); const currentId = useStore(store, (s) => s.currentId); const view = useStore(store, (s) => s.view); const connected = useStore(store, (s) => s.connected);
  const [searching, setSearching] = useState(false); const [q, setQ] = useState(""); const [wsOpen, setWsOpen] = useState(true); 
  const ql = q.trim().toLowerCase(); const shown = ql ? sessions.filter((s) => `${s.title} ${base(s.cwd)}`.toLowerCase().includes(ql)) : sessions;
  const byProject = new Map<string, SessionRow[]>(); for (const s of shown) byProject.set(s.cwd, [...(byProject.get(s.cwd) ?? []), s]);
  if (!ql) for (const p of projects) if (!byProject.has(p.cwd)) byProject.set(p.cwd, []);
  const dot = (s: SessionRow) => { const st = states[s.id] ?? s.live; if (approvals.some((a) => a.sessionId === s.id)) return <span className="dot ask" title="Needs your approval" aria-label="needs approval" />; if (st?.busy) return <span className="dot run" title="Running" aria-label="running" />; if (s.status === "error") return <span className="dot err" title="Last turn failed" aria-label="error" />; return <span className="dot" />; };
  return (
    <nav className="sidebar" aria-label="Sessions">
      <div className="brand"><strong>Aiden</strong><span className={`conn ${connected ? "up" : "down"}`} title={connected ? "Connected to the core" : "Reconnecting…"}>{connected ? "●" : "○"}</span></div>
      <div className="nv-top">
        <NavItem icon="plus" onClick={() => store.newSession()} current={view === "chat" && !currentId}>New</NavItem>
        <NavItem icon="search" current={searching} onClick={() => { setSearching((s) => !s); setQ(""); }}>Search</NavItem>
        <NavItem icon="trace" current={view === "traces"} onClick={() => store.set({ view: "traces" })}>Traces</NavItem>
        <NavItem icon="puzzle" current={view === "extras"} onClick={() => store.set({ view: "extras" })}>Extras</NavItem>
        {searching && <input className="nv-search" autoFocus placeholder="Title or folder" aria-label="Search sessions" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") { setSearching(false); setQ(""); } }} />}
      </div>
      <div className="nv-head"><button className="nv-toggle" aria-expanded={wsOpen} onClick={() => setWsOpen((o) => !o)}><Ic n="stack" />Workspaces<Ic n="chev" cls={`chev ${wsOpen ? "" : "shut"}`} /></button><button className="link plus" aria-label="New session in a folder" title="New session in a folder" onClick={() => store.newSession()}>＋</button></div>
      <div className="list">
        {wsOpen && [...byProject].map(([cwd, rows]) => (
          <div key={cwd} className="project">
            <div className="projname" title={cwd}><span className="pn"><Ic n="folder" />{base(cwd)}</span><button className="link plus" aria-label={`New session in ${base(cwd)}`} onClick={() => store.newSession(cwd)}>＋</button></div>
            {rows.map((s) => (
              <button key={s.id} className={`sess ${s.id === currentId && view === "chat" ? "current" : ""}`} onClick={() => void store.open(s.id)} data-testid="session-row">
                {dot(s)}<span className="stitle">{s.title}</span><span className="smeta">{ago(s.updated)} · {money(s.costUsd)}</span>
              </button>
            ))}
          </div>
        ))}
        {wsOpen && ql && shown.length === 0 && <div className="meta pad">No session matches “{q}”.</div>}
        {wsOpen && !ql && sessions.length === 0 && projects.length === 0 && <div className="meta pad">No sessions yet.</div>}
      </div>
      <div className="nv-extras">
        <NavItem icon="gear" current={view === "settings"} onClick={() => store.set({ view: "settings" })}>Settings</NavItem>
      </div>
    </nav>
  );
}
