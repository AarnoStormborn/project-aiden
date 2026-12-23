// The Memory tab. What exists today is the instruction files Aiden already loads (AGENTS.md: global, then the project's).
// Learnings (spec 04: rules, facts, skills, checks, with scope session/project/user and a review state) will list here;
// until they exist the tab shows where they will live, so the space is already part of the layout.
import { useEffect, useState } from "react";
import { EditorPane, type DocSource } from "./EditorPane.tsx";
import type { Store } from "./store.ts";
import { useStore } from "./store.ts";

type Scope = "session" | "project" | "global";
interface Item { scope: "project" | "global"; name: string; path: string; exists: boolean; bytes: number }
const WHERE: Record<Scope, string> = { session: "Only this conversation", project: "Every session in this project", global: "Every session, in every project" };

export function MemoryPanel({ store, cwd, active }: { store: Store; cwd: string; active: boolean }) {
  const [scope, setScope] = useState<Scope>("project"); const [items, setItems] = useState<Item[]>([]); const [learnings, setLearnings] = useState<unknown[]>([]); const [editing, setEditing] = useState<"project" | "global">(); const [dirty, setDirty] = useState(false); const [ask, setAsk] = useState<Scope | "done">();
  const version = useStore(store, (s) => s.changesVersion); const [tick, setTick] = useState(0);
  useEffect(() => { const h = () => { if (active && document.visibilityState === "visible") setTick((n) => n + 1); }; const t = setInterval(h, 4000); window.addEventListener("focus", h); return () => { clearInterval(t); window.removeEventListener("focus", h); }; }, [active]);
  useEffect(() => { void (async () => { try { const r = await store.rpc.call("memory.list", { cwd }); setItems(r.items); setLearnings(r.learnings); } catch (e) { store.error((e as Error).message); } })(); }, [store, cwd, version, editing, tick]);
  const item = scope === "session" ? undefined : items.find((i) => i.scope === scope);
  const source = (s: "project" | "global"): DocSource => ({ key: `mem:${cwd}:${s}`, label: "AGENTS.md", path: items.find((i) => i.scope === s)?.path ?? "AGENTS.md",
    load: async () => { const r = await store.rpc.call("memory.read", { cwd, scope: s }); return { text: r.text, mtimeMs: r.mtimeMs, exists: r.exists }; },
    save: (text, mtime) => store.rpc.call("memory.write", { cwd, scope: s, text, ...(mtime !== undefined ? { expectedMtime: mtime } : {}) }) });
  const go = (s: Scope | "done") => { setAsk(undefined); setEditing(undefined); setDirty(false); if (s !== "done") setScope(s); };
  const pick = (s: Scope | "done") => { if (editing && dirty) setAsk(s); else go(s); };
  return (
    <div className="mempanel" data-testid="memory" hidden={!active}>
      <div className="rv-tools"><div className="seg" role="group" aria-label="Memory scope">{(["session", "project", "global"] as const).map((s) => <button key={s} aria-pressed={scope === s} onClick={() => pick(s)}>{s === "session" ? "This session" : s === "project" ? "Project" : "Global"}</button>)}</div><span className="meta">{WHERE[scope]}</span></div>
      {editing && item ? (
        <div className="mem-edit"><div className="rv-confirm plain"><span>Editing <b>{item.scope === "global" ? "global" : "project"}</b> instructions. Aiden reads this file at the start of every session it applies to.</span><button onClick={() => pick("done")}>Done</button></div>
          {ask && <div className="rv-confirm" role="alertdialog" aria-label="Unsaved changes"><span>Discard your unsaved changes to AGENTS.md?</span><button className="danger" onClick={() => go(ask)}>Discard changes</button><button onClick={() => setAsk(undefined)}>Keep editing</button></div>}
          <EditorPane store={store} source={source(editing)} active onDirty={setDirty} emptyHint="Write instructions Aiden should always follow, in plain Markdown." /></div>
      ) : (
        <div className="mem-body">
          {scope !== "session" && item && (
            <section className="pcard" data-testid="mem-instructions">
              <div className="pc-h"><h4>Instructions</h4><span className={`schip ${item.exists ? "ok-chip" : "warn-chip"}`}>{item.exists ? "loaded" : "not created"}</span></div>
              <div className="mono mem-path" title={item.path}>{item.path}</div>
              <div className="meta">{item.exists ? `${item.bytes.toLocaleString()} bytes. Aiden reads this at the start of every session it applies to.` : "No AGENTS.md here yet. Write one to give Aiden standing instructions."}</div>
              <div className="row"><button className="primary" onClick={() => setEditing(item.scope)}>{item.exists ? "Edit" : "Create AGENTS.md"}</button></div>
            </section>
          )}
          <section className="pcard" data-testid="mem-learnings">
            <div className="pc-h"><h4>Learnings</h4><span className="meta">{learnings.length} {scope === "session" ? "from this session" : scope === "project" ? "for this project" : "everywhere"}</span></div>
            {learnings.length === 0 ? (
              <div className="mem-empty"><div className="pe-title">Nothing learned yet</div>
                <div className="meta">Rules, facts and skills Aiden proposes from your sessions will be listed here. You approve, edit or retire each one, and see where it came from. Nothing is added without you.</div></div>
            ) : null}
          </section>
        </div>
      )}
    </div>
  );
}
