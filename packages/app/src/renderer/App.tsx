import type { CSSProperties } from "react";
import { ChatPane } from "./Chat.tsx";
import { SidePanel } from "./SidePanel.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { type Store, useStore } from "./store.ts";
import { Settings } from "./Settings.tsx";
import { Traces } from "./Traces.tsx";

export function App({ store }: { store: Store }) {
  const view = useStore(store, (s) => s.view); const errors = useStore(store, (s) => s.errors); const approvals = useStore(store, (s) => s.approvals); const currentId = useStore(store, (s) => s.currentId); const panelOpen = useStore(store, (s) => s.panelOpen);
  const sidebarOpen = useStore(store, (s) => s.sidebarOpen); const panelW = useStore(store, (s) => s.panelW); const panelWide = useStore(store, (s) => s.panelWide);
  const elsewhere = approvals.filter((a) => a.sessionId !== currentId);
  return (
    <div className={`app ${view === "chat" && currentId && panelOpen ? "" : "nopanel"} ${sidebarOpen ? "" : "noside"} ${panelWide && view === "chat" && currentId && panelOpen ? "panelwide" : ""}`} style={{ "--panelw": panelW ? `${panelW}px` : "calc((100vw - 270px) * 0.58)" } as CSSProperties}>
      <Sidebar store={store} />
      <main className="main">
        {!sidebarOpen && <button className="showside" aria-label="Show the sidebar" title="Show the sidebar (Ctrl/Cmd+B)" onClick={() => store.set({ sidebarOpen: true })}>☰</button>}
        {elsewhere.length > 0 && <button className="banner ask" onClick={() => void store.open(elsewhere[0]!.sessionId)}>{elsewhere.length} other session{elsewhere.length === 1 ? " needs" : "s need"} your approval. Open</button>}
        {errors.map((e, i) => <div key={i} className="banner err" role="alert">{e}<button className="link" onClick={() => store.dismissError(i)}>dismiss</button></div>)}
        {view === "chat" && panelWide && currentId && panelOpen && <button className="chatrail" onClick={() => store.set({ panelWide: false })} title="Show the chat (Esc)" aria-label="Show the chat">Chat</button>}
        {view === "chat" && <ChatPane store={store} />}
        {view === "traces" && <Traces store={store} />}
        {view === "settings" && <Settings store={store} part="settings" />}
        {view === "extras" && <Settings store={store} part="extras" />}
      </main>
      {view === "chat" && currentId && panelOpen && <SidePanel store={store} />}
    </div>
  );
}
