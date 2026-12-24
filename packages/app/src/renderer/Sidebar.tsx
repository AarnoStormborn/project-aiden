import { useEffect, useState, type ReactNode } from "react";
import { ago, base } from "./format.ts";
import { type SessionRow, type Store, useStore } from "./store.ts";


const PATHS: Record<string, string> = {
  plus: '<path d="M8 3v10M3 8h10"/>', search: '<circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2L13.5 13.5"/>',
  stack: '<path d="M2.5 5.5L8 3l5.5 2.5L8 8z"/><path d="M2.5 8.5L8 11l5.5-2.5M2.5 11.5L8 14l5.5-2.5"/>',
  more: '<circle cx="3.5" cy="8" r="1" fill="currentColor"/><circle cx="8" cy="8" r="1" fill="currentColor"/><circle cx="12.5" cy="8" r="1" fill="currentColor"/>',
  puzzle: '<path d="M6.5 3.5a1.5 1.5 0 013 0V5H12a1 1 0 011 1v2.5h-1.5a1.5 1.5 0 000 3H13V14a1 1 0 01-1 1H9.5v-1.5a1.5 1.5 0 00-3 0V15H4a1 1 0 01-1-1v-2.5h1.5a1.5 1.5 0 000-3H3V6a1 1 0 011-1h2.5z"/>',
  trace: '<path d="M2 8h2.5l1.5-4 3 8 1.5-4H14"/>', gear: '<circle cx="8" cy="8" r="2"/><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1"/>',
  panel: '<rect x="2.5" y="3" width="11" height="10" rx="1.6"/><path d="M6.2 3v10"/>', chev: '<path d="M4 6l4 4 4-4"/>', folder: '<path d="M2 4.5a1 1 0 011-1h3l1.5 1.5H13a1 1 0 011 1V12a1 1 0 01-1 1H3a1 1 0 01-1-1z"/>',
};
function Ic({ n, cls = "" }: { n: keyof typeof PATHS; cls?: string }) { return <svg className={`nv-ic ${cls}`} viewBox="0 0 16 16" aria-hidden="true" dangerouslySetInnerHTML={{ __html: PATHS[n]! }} />; }
function NavItem({ icon, children, current, onClick, label }: { icon: keyof typeof PATHS; children: ReactNode; current?: boolean; onClick: () => void; label?: string }) {
  return <button className={`nv-item ${current ? "current" : ""}`} onClick={onClick} {...(label ? { "aria-label": label } : {})}><Ic n={icon} />{children}</button>;
}

export function Sidebar({ store }: { store: Store }) {
  const sessions = useStore(store, (s) => s.sessions); const projects = useStore(store, (s) => s.projects); const states = useStore(store, (s) => s.states);
  const approvals = useStore(store, (s) => s.approvals); const currentId = useStore(store, (s) => s.currentId); const view = useStore(store, (s) => s.view); const connected = useStore(store, (s) => s.connected);
  const sidebarOpen = useStore(store, (s) => s.sidebarOpen); const draftCwd = useStore(store, (s) => s.draftCwd);
  const [searching, setSearching] = useState(false); const [q, setQ] = useState(""); const [wsOpen, setWsOpen] = useState(true); 
  const ql = q.trim().toLowerCase(); const shown = ql ? sessions.filter((s) => `${s.title} ${base(s.cwd)}`.toLowerCase().includes(ql)) : sessions;
  const byProject = new Map<string, SessionRow[]>(); for (const s of shown) byProject.set(s.cwd, [...(byProject.get(s.cwd) ?? []), s]);
  if (!ql) for (const p of projects) if (!byProject.has(p.cwd)) byProject.set(p.cwd, []);
  // A folder picked on the new-session screen shows at once, before its first session exists, so choosing it visibly did something.
  if (!ql && draftCwd && !byProject.has(draftCwd)) byProject.set(draftCwd, []);
  // Cmd/Ctrl+K search, +N new, +B sidebar: the same three that most agent apps share.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return; const k = e.key.toLowerCase();
      if (k === "k") { e.preventDefault(); store.set({ sidebarOpen: true }); setSearching(true); } else if (k === "n") { e.preventDefault(); store.newSession(); } else if (k === "b") { e.preventDefault(); store.set((s) => ({ sidebarOpen: !s.sidebarOpen })); }
    };
    window.addEventListener("keydown", key); return () => window.removeEventListener("keydown", key);
  }, [store]);
  const dot = (s: SessionRow) => { const st = states[s.id] ?? s.live; if (approvals.some((a) => a.sessionId === s.id)) return <span className="dot ask" title="Needs your approval" aria-label="needs approval" />; if (st?.busy) return <span className="dot run" title="Running" aria-label="running" />; if (s.status === "error") return <span className="dot err" title="Last turn failed" aria-label="error" />; return <span className="dot" />; };
  return (
    <nav className={`sidebar ${sidebarOpen ? "" : "shut"}`} aria-label="Sessions" hidden={!sidebarOpen}>
      <div className="brand">
        <button className="brandmark" onClick={() => store.newSession()} aria-label="Aiden, new session" title="New session">
          <svg viewBox="0 0 64 64" className="mark" aria-hidden="true"><path d="M10 54L32 9l22 45" fill="none" stroke="currentColor" strokeWidth="9.5" strokeLinecap="round" strokeLinejoin="round" /><circle cx="32" cy="42" r="6" fill="var(--accent)" /></svg><span className="word">aiden</span></button>
        <span className={`conn ${connected ? "up" : "down"}`} role="status" aria-label={connected ? "Connected to the core" : "Disconnected from the core"} title={connected ? "Connected to the core" : "Disconnected. Reconnecting…"} />
        <button className="link plus" aria-label="Hide the sidebar" title="Hide the sidebar (Ctrl/Cmd+B)" onClick={() => store.set({ sidebarOpen: false })}><Ic n="panel" /></button>
      </div>
      <div className="nv-top">
        <NavItem icon="plus" onClick={() => store.newSession()} current={view === "chat" && !currentId}>New</NavItem>
        <NavItem icon="search" current={searching} onClick={() => { setSearching((s) => !s); setQ(""); }}>Search</NavItem>
        <NavItem icon="trace" current={view === "traces"} onClick={() => store.set({ view: "traces" })}>Traces</NavItem>
        <NavItem icon="puzzle" current={view === "extras"} onClick={() => store.set({ view: "extras" })}>Extras</NavItem>
        {searching && <input className="nv-search" autoFocus placeholder="Title or folder" aria-label="Search sessions" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") { setSearching(false); setQ(""); } }} />}
      </div>
      <div className="nv-head"><button className="nv-toggle" aria-expanded={wsOpen} onClick={() => setWsOpen((o) => !o)}><Ic n="stack" />Workspaces<Ic n="chev" cls={`chev ${wsOpen ? "" : "shut"}`} /></button><button className="link plus" aria-label="Add a workspace" title="Add a workspace: choose a folder" onClick={() => store.addWorkspace()}>＋</button></div>
      <div className="list">
        {wsOpen && [...byProject].map(([cwd, rows]) => (
          <div key={cwd} className="project">
            <div className="projname" title={cwd}><span className="pn"><Ic n="folder" />{base(cwd)}</span><button className="link plus" aria-label={`New session in ${base(cwd)}`} title={`New session in ${base(cwd)}`} onClick={() => store.newSession(cwd)}>＋</button></div>
            {rows.length === 0 && <div className="meta pad nosess">No sessions yet <button className="link" onClick={() => void store.rpc.call("project.forget", { cwd }).then(() => store.refreshSessions())} title="Remove this folder from the list (nothing is deleted)">Remove</button></div>}
            {rows.map((s) => (
              <button key={s.id} className={`sess ${s.id === currentId && view === "chat" ? "current" : ""}`} onClick={() => void store.open(s.id)} data-testid="session-row" title={s.title}>
                {dot(s)}<span className="stitle">{s.title}</span><span className="smeta">{ago(s.updated)}</span>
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
