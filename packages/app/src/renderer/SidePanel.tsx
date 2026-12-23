import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parsePatch, type DiffFile, type DiffLine } from "../shared/diff.ts";
import { PullRequestPanel } from "./PullRequests.tsx";
import { EditorPane, type DocSource } from "./EditorPane.tsx";
import { IconChanges, IconChevron, IconClose, IconCollapse, IconExpand, IconFiles, IconMemory, IconPR, IconTerminal } from "./Icons.tsx";
import { TerminalPanel } from "./Terminal.tsx";
import { MemoryPanel } from "./Memory.tsx";
import { PANEL_MIN, savePanelPrefs, type Store, useStore } from "./store.ts";

interface Comment { path: string; line: number; text: string; quote?: string }

/** A diff is drawn up to DIFF_LINES changed lines and the rest is named, not dropped (AGENTS.md rule 3). 2,000 matches the file viewer; a guess at what stays responsive. */
const DIFF_LINES = 2000;
function capFile(f: DiffFile): DiffFile { let left = DIFF_LINES; const hunks: DiffFile["hunks"] = []; for (const h of f.hunks) { if (left <= 0) break; const lines: typeof h.lines = []; for (const l of h.lines) { if (l.type !== "ctx") { if (left <= 0) break; left--; } lines.push(l); } hunks.push({ header: h.header, lines }); } return { ...f, hunks }; }
const CapNote = ({ total }: { total: number }) => <div className="meta warn pad" data-testid="diff-cap">Showing the first {DIFF_LINES.toLocaleString()} of {total.toLocaleString()} changed lines.</div>;
export function DiffView({ file, comments, onAdd, split }: { file: DiffFile; comments: Comment[]; onAdd: (c: Comment) => void; split?: boolean }) {
  const [editing, setEditing] = useState<number>(); const [text, setText] = useState("");
  if (file.binary) return <div className="meta pad">Binary file: no text to compare.</div>;
  if (file.hunks.length === 0) return <div className="meta pad">No line changes (the file mode or name changed).</div>;
  const total = file.added + file.removed; if (total > DIFF_LINES) file = capFile(file);
  if (split) return <><SplitDiff file={file} />{total > DIFF_LINES && <CapNote total={total} />}</>;
  return (
    <div className="diff" data-testid={`diff-${file.path}`}>
      {file.hunks.map((h, hi) => (
        <div key={hi}>
          <div className="hunk">{h.header}</div>
          {h.lines.map((l, li) => {
            const key = hi * 10000 + li; const mine = l.newNo !== undefined ? comments.filter((c) => c.path === file.path && c.line === l.newNo) : [];
            return (
              <div key={li}>
                <div className={`line ${l.type}`}>
                  <span className="no">{l.oldNo ?? ""}</span><span className="no">{l.newNo ?? ""}</span>
                  <span className="sign">{l.type === "add" ? "+" : l.type === "del" ? "−" : " "}</span><span className="code">{l.text}</span>
                  {l.newNo !== undefined && <button className="addc" title="Comment on this line" aria-label={`Comment on line ${l.newNo}`} onClick={() => { setEditing(key); setText(""); }}>＋</button>}
                </div>
                {mine.map((c, i) => <div key={i} className="comment">💬 {c.text}</div>)}
                {editing === key && l.newNo !== undefined && (
                  <div className="commentbox">
                    <textarea autoFocus value={text} onChange={(e) => setText(e.target.value)} aria-label="Comment" rows={2} />
                    <div className="row"><button className="primary" disabled={!text.trim()} onClick={() => { onAdd({ path: file.path, line: l.newNo!, text: text.trim(), quote: l.text }); setEditing(undefined); }}>Add comment</button>
                    <button onClick={() => setEditing(undefined)}>Cancel</button></div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
      {total > DIFF_LINES && <CapNote total={total} />}
    </div>
  );
}

/** Side-by-side: a run of deletions is paired with the additions that follow it; the missing side is left empty (Vesper round 10). Read-only: comments are made in the unified view. */
function SplitDiff({ file }: { file: DiffFile }) {
  return (
    <div className="diff split" data-testid={`diff-${file.path}`}>
      {file.hunks.map((h, hi) => {
        const rows: { l: DiffLine | undefined; r: DiffLine | undefined }[] = []; let dels: typeof h.lines = []; let adds: typeof h.lines = [];
        const flush = () => { for (let i = 0; i < Math.max(dels.length, adds.length); i++) rows.push({ l: dels[i], r: adds[i] }); dels = []; adds = []; };
        for (const l of h.lines) { if (l.type === "del") dels.push(l); else if (l.type === "add") adds.push(l); else { flush(); rows.push({ l, r: l }); } }
        flush();
        return (
          <div key={hi}><div className="hunk">{h.header}</div>
            {rows.map((r, i) => (
              <div key={i} className="sline">
                <span className={`no ${r.l ? "" : "gap"}`}>{r.l?.oldNo ?? ""}</span><span className={`code ${r.l?.type ?? "gap"}`}>{r.l?.text ?? ""}</span>
                <span className={`no ${r.r ? "" : "gap"}`}>{r.r?.newNo ?? ""}</span><span className={`code ${r.r?.type ?? "gap"}`}>{r.r?.text ?? ""}</span>
              </div>))}
          </div>);
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------- small pieces
const EXT: Record<string, [string, string]> = { py: ["PY", "info"], ts: ["TS", "info"], tsx: ["TX", "info"], js: ["JS", "warn"], jsx: ["JX", "warn"], json: ["{}", "ok"], toml: ["TM", "ok"], yml: ["YM", "ok"], yaml: ["YM", "ok"], md: ["MD", "muted"], css: ["CS", "accent"], html: ["HT", "accent"], sh: ["SH", "ok"], csv: ["CV", "ok"], txt: ["TX", "muted"], lock: ["LK", "muted"] };
export function FileIcon({ name, dir }: { name: string; dir?: boolean }) {
  if (dir) return <svg className="fi dir" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M1.5 4.5a1 1 0 011-1h3.2l1.3 1.5h6.5a1 1 0 011 1v6a1 1 0 01-1 1h-11a1 1 0 01-1-1z" fill="currentColor" opacity=".85" /></svg>;
  const [label, tone] = EXT[name.split(".").pop()?.toLowerCase() ?? ""] ?? ["··", "muted"];
  return <span className={`fi file ${tone}`} aria-hidden="true">{label}</span>;
}
const STATUS_NAME: Record<string, string> = { A: "added", M: "modified", D: "deleted", U: "new, untracked", R: "renamed" };
const Chip = ({ s }: { s: string }) => <span className={`schip ${s}`} title={STATUS_NAME[s] ?? s}>{s}</span>;
const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const baseOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** Why the list is empty, in words, with the other scope one click away: Changes never just says "nothing". */
function EmptyScope({ scope, other, none }: { scope: "session" | "all"; other: () => void; none?: boolean }) {
  return (
    <div className="pempty" data-testid="changes-empty">
      <div className="pe-title">{none ? "Changes can't be listed here" : scope === "session" ? "This session hasn't changed any files" : "Nothing to commit"}</div>
      <div className="meta">{none ? "Snapshots are unavailable for this folder." : scope === "session" ? "Files edited before it started, or by other tools, are in “All uncommitted”." : "The working tree matches the last commit."}</div>
      {scope === "session" && <button className="primary" onClick={other}>Show all uncommitted changes</button>}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------- changes
/** Review comments wait here per session, so glancing at Files or another session never loses them. */
const pendingComments = new Map<string, Comment[]>();
export function ChangesPanel({ store, sessionId, cwd }: { store: Store; sessionId: string; cwd: string }) {
  const version = useStore(store, (s) => s.changesVersion); const busy = useStore(store, (s) => !!s.states[sessionId]?.busy);
  const [scope, setScope] = useState<"session" | "all">("all"); // the default is what git sees: it is what a person means by "what changed"
  const [list, setList] = useState<{ status: string; path: string }[]>([]); const [files, setFiles] = useState<DiffFile[]>([]); const [notes, setNotes] = useState<string[]>([]);
  const [noSnap, setNoSnap] = useState(false); const [loaded, setLoaded] = useState(false); const [failed, setFailed] = useState(false);
  const [split, setSplit] = useState(false); const [viewed, setViewed] = useState<Set<string>>(new Set()); const [open, setOpen] = useState<string | undefined>(undefined); const [comments, setCommentsRaw] = useState<Comment[]>(() => pendingComments.get(sessionId) ?? []); const setComments = (f: Comment[] | ((c: Comment[]) => Comment[])) => setCommentsRaw((c) => { const n = typeof f === "function" ? f(c) : f; if (n.length) pendingComments.set(sessionId, n); else pendingComments.delete(sessionId); return n; }); const [confirming, setConfirming] = useState(false);
  const refresh = useCallback(async () => {
    try {
      if (scope === "all") { const r = await store.rpc.call("git.diff", { cwd }); setList(r.files); setFiles(parsePatch(r.patch)); setNotes(r.notes); setNoSnap(false); setFailed(false); }
      else { const r = await store.rpc.call("changes.session", { sessionId }); setList(r.files); setNoSnap(r.noSnapshots); setNotes([]); setFiles(r.files.length ? parsePatch((await store.rpc.call("changes.diff", { sessionId })).patch) : []); setFailed(false); }
    } catch (e) { setFailed(true); setList([]); setFiles([]); setNotes([`Could not read the changes: ${(e as Error).message}`]); }
    setLoaded(true);
  }, [store, sessionId, cwd, scope]);
  useEffect(() => { void refresh(); }, [refresh, version]);
  // Edits made outside the app (an editor, a shell) show up when the window is looked at again; no file watcher (Rook round 10).
  useEffect(() => { const h = () => { if (document.visibilityState === "visible") void refresh(); }; window.addEventListener("focus", h); document.addEventListener("visibilitychange", h); return () => { window.removeEventListener("focus", h); document.removeEventListener("visibilitychange", h); }; }, [refresh]);
  useEffect(() => { setCommentsRaw(pendingComments.get(sessionId) ?? []); setOpen(undefined); setViewed(new Set()); }, [sessionId]);
  useEffect(() => { setOpen(undefined); setConfirming(false); }, [scope]);
  const want = useStore(store, (s) => s.panelFile);
  useEffect(() => { if (want) { setScope("all"); setOpen(want); store.set({ panelFile: undefined as never }); } }, [want, store]);
  const byPath = useMemo(() => new Map(files.map((f) => [f.path, f])), [files]);
  const current = open && list.some((f) => f.path === open) ? open : list[0]?.path; const cur = current ? byPath.get(current) : undefined;
  const totals = useMemo(() => files.reduce((a, f) => ({ add: a.add + f.added, del: a.del + f.removed }), { add: 0, del: 0 }), [files]);
  const toggleViewed = (p: string) => setViewed((v) => { const n = new Set(v); if (n.has(p)) n.delete(p); else n.add(p); return n; });
  const move = (d: number) => { const i = list.findIndex((f) => f.path === current); const n = list[Math.min(list.length - 1, Math.max(0, i + d))]; if (n) setOpen(n.path); };
  const restore = async (path: string) => { try { await store.rpc.call("changes.restore", { sessionId, path }); setConfirming(false); await refresh(); } catch (e) { store.error((e as Error).message); } };
  const send = async () => { try { await store.rpc.call("comments.send", { sessionId, comments }); setComments([]); } catch (e) { store.error((e as Error).message); } };
  return (
    <div className="review" data-testid="changes">
      <div className="rv-master" onKeyDown={(e) => { if (e.key === "j" || e.key === "ArrowDown") { e.preventDefault(); move(1); } else if (e.key === "k" || e.key === "ArrowUp") { e.preventDefault(); move(-1); } else if (e.key === "s" && !(e.target instanceof HTMLInputElement)) setSplit((x) => !x); else if (e.key === "v" && current) toggleViewed(current); }}>
        <div className="rv-tools">
          <div className="seg" role="group" aria-label="Which changes">
            <button aria-pressed={scope === "all"} onClick={() => setScope("all")}>All uncommitted</button>
            <button aria-pressed={scope === "session"} onClick={() => setScope("session")}>This session</button>
          </div>
          <button className="link" onClick={() => void refresh()} title="Read the changes again">refresh</button>
        </div>
        {list.length > 0 && <div className="rv-sum" data-testid="changes-summary"><b>{list.length}</b> file{list.length === 1 ? "" : "s"} <span className="plus">+{totals.add}</span> <span className="minus">−{totals.del}</span><span className="meta"> · {viewed.size} of {list.length} viewed</span></div>}
        <div className="rv-list" role="listbox" aria-label="Changed files">
          {list.map((f) => { const d = byPath.get(f.path); return (
            <button key={f.path} role="option" aria-selected={f.path === current} className={`rv-row${f.path === current ? " sel" : ""}${viewed.has(f.path) ? " seen" : ""}`} onClick={() => setOpen(f.path)} title={f.path}>
              <FileIcon name={f.path} />
              <span className="rv-name"><span>{baseOf(f.path)}</span>{dirOf(f.path) && <small>{dirOf(f.path)}</small>}</span>
              <span className="rv-counts">{d && !d.binary && <><span className="plus">+{d.added}</span> <span className="minus">−{d.removed}</span></>}{d?.binary && <span className="meta">binary</span>}</span>
              <Chip s={f.status} />
            </button>); })}
        </div>
        {loaded && !failed && list.length === 0 && <EmptyScope scope={scope} none={noSnap} other={() => setScope("all")} />}
        {notes.map((n, i) => <div key={i} className="notice warn rv-note">{n}</div>)}
      </div>
      <div className="rv-detail">
        {cur || current ? (
          <>
            <div className="rv-dhead">
              <div className="rv-dtitle"><FileIcon name={current!} /><span className="mono">{current}</span></div>
              <div className="rv-dsub">{scope === "all" ? "Compared with the last commit" : "Compared with the start of this session"}{cur ? ` · +${cur.added} −${cur.removed}` : ""}</div>
              <div className="rv-dacts">
                <div className="seg sm" role="group" aria-label="Diff layout"><button aria-pressed={!split} onClick={() => setSplit(false)}>Unified</button><button aria-pressed={split} onClick={() => setSplit(true)}>Split</button></div>
                <button className="link" aria-pressed={viewed.has(current!)} onClick={() => toggleViewed(current!)} title="Mark as viewed (v)">{viewed.has(current!) ? "✓ Viewed" : "Mark viewed"}</button>
                <button className="link" onClick={() => void navigator.clipboard?.writeText(current!)}>Copy path</button>
                {scope === "session" && !confirming && <button className="link bad" disabled={busy} title={busy ? "Stop the running turn first" : "Put this file back as it was when the session started"} onClick={() => setConfirming(true)}>Restore</button>}
              </div>
            </div>
            {confirming && <div className="rv-confirm" role="alertdialog" aria-label="Restore this file"><span>Put <b>{baseOf(current!)}</b> back as it was when this session started? A snapshot is taken first, so this can be undone.</span>
              <button className="danger" onClick={() => void restore(current!)}>Restore</button><button onClick={() => setConfirming(false)}>Cancel</button></div>}
            <div className="rv-dbody">{cur ? <DiffView key={cur.path} file={cur} split={split} comments={comments} onAdd={(c) => setComments((cs) => [...cs, c])} /> : <div className="meta pad">Loading…</div>}</div>
            {comments.length > 0 && <div className="batch" data-testid="comment-batch"><span>{comments.length} comment{comments.length === 1 ? "" : "s"} ready</span><button className="primary" onClick={() => void send()}>Send to Aiden</button><button onClick={() => setComments([])}>Discard</button></div>}
          </>
        ) : <div className="pempty"><div className="meta">{loaded ? "Pick a file to see what changed." : "Loading…"}</div></div>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------- files
/** The Files tab is a small editor: a tree, open files as tabs, and an editor per file (EditorPane). Panes stay mounted while hidden so unsaved text survives switching tabs. */
export function FilesPanel({ store, cwd, onViewChanges }: { store: Store; cwd: string; onViewChanges?: (path: string) => void }) {
  type Entry = { name: string; path: string; kind: string; git?: string };
  const [dirs, setDirs] = useState<Record<string, Entry[]>>({}); const [expanded, setExpanded] = useState<Set<string>>(new Set([""])); const [q, setQ] = useState("");
  const [open, setOpen] = useState<string[]>([]); const [active, setActive] = useState<string>(); const [dirty, setDirty] = useState<Set<string>>(new Set()); const [closing, setClosing] = useState<string>(); const [isGit, setIsGit] = useState(true);
  const load = useCallback(async (dir: string) => { try { const r = await store.rpc.call("files.tree", { cwd, dir }); setDirs((d) => ({ ...d, [dir]: r.entries })); setIsGit(r.isGit); } catch (e) { store.error((e as Error).message); } }, [store, cwd]);
  const version = useStore(store, (s) => s.changesVersion);
  useEffect(() => { setDirs({}); setOpen([]); setActive(undefined); setDirty(new Set()); void load(""); }, [cwd, load]);
  useEffect(() => { for (const d of expanded) void load(d); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (p: string) => { const n = new Set(expanded); if (n.has(p)) n.delete(p); else { n.add(p); void load(p); } setExpanded(n); };
  const view = (p: string) => { setOpen((o) => (o.includes(p) ? o : [...o, p])); setActive(p); };
  const close = (p: string, force = false) => { if (!force && dirty.has(p)) { setClosing(p); return; } setClosing(undefined); setOpen((o) => { const i = o.indexOf(p); const n = o.filter((x) => x !== p); if (active === p) setActive(n[Math.min(i, n.length - 1)]); return n; }); setDirty((d) => { const n = new Set(d); n.delete(p); return n; }); };
  const sources = useRef(new Map<string, DocSource>()); const wanted = useStore(store, (s) => s.panelOpenFile);
  const sourceFor = (p: string): DocSource => { let s = sources.current.get(p); if (!s) { s = { key: p, label: p, path: p, load: async () => { const r = await store.rpc.call("files.read", { cwd, path: p }); return { text: r.text ?? "", mtimeMs: r.mtimeMs, binary: r.binary, truncated: r.truncated, size: r.size }; }, save: (text, mtime) => store.rpc.call("files.write", { cwd, path: p, text, ...(mtime !== undefined ? { expectedMtime: mtime } : {}) }) }; sources.current.set(p, s); } return s; };
  useEffect(() => { sources.current.clear(); }, [cwd]);
  useEffect(() => { if (wanted) { view(wanted); store.set({ panelOpenFile: undefined as never }); } }, [wanted]); // eslint-disable-line react-hooks/exhaustive-deps
  const needle = q.trim().toLowerCase();
  const all = Object.values(dirs).flat(); const matches = needle ? all.filter((e) => e.kind === "file" && e.path.toLowerCase().includes(needle)) : [];
  const row = (e: Entry, depth: number) => (
    <button key={e.path} className={`treerow ${e.git ?? ""}${active === e.path ? " sel" : ""}`} style={{ paddingLeft: 10 + depth * 16 }} onClick={() => (e.kind === "dir" ? toggle(e.path) : view(e.path))} aria-expanded={e.kind === "dir" ? expanded.has(e.path) : undefined}>
      <span className="tr-l">{e.kind === "dir" ? <span className={`chv${expanded.has(e.path) ? " open90" : ""}`}><IconChevron /></span> : <span className="chv-sp" />}<FileIcon name={e.name} dir={e.kind === "dir"} /><span className="tr-name">{needle ? e.path : e.name}</span></span>
      {e.git && <Chip s={e.git} />}
    </button>);
  const render = (dir: string, depth: number): React.ReactNode => (dirs[dir] ?? []).map((e) => <div key={e.path}>{row(e, depth)}{e.kind === "dir" && expanded.has(e.path) && render(e.path, depth + 1)}</div>);
  const changed = (p: string) => all.find((e) => e.path === p)?.git;
  return (
    <div className="review files" data-testid="files">
      <div className="rv-master">
        <div className="rv-tools"><input className="rv-filter" type="search" placeholder="Filter files" aria-label="Filter files" value={q} onChange={(e) => setQ(e.target.value)} />{!isGit && <span className="meta">not a git repository</span>}</div>
        <div className="tree">{needle ? (matches.length ? matches.map((e) => row(e, 0)) : <div className="meta pad">No loaded file matches “{q}”. Open a folder to include its files.</div>) : render("", 0)}</div>
      </div>
      <div className="rv-detail">
        {open.length > 0 && <div className="etabs" role="tablist" aria-label="Open files">{open.map((p) => (
          <div key={p} role="presentation" className={`etab${p === active ? " on" : ""}`}>
            <button role="tab" aria-selected={p === active} onClick={() => setActive(p)} title={p}><FileIcon name={p} /><span>{baseOf(p)}</span>{dirty.has(p) && <span className="dirtydot" aria-label="Unsaved changes" />}</button>
            <button className="x" aria-label={`Close ${baseOf(p)}`} title="Close" onClick={() => close(p)}><IconClose /></button>
          </div>))}</div>}
        {closing && <div className="rv-confirm" role="alertdialog" aria-label="Close with unsaved changes"><span>Close <b>{baseOf(closing)}</b> and lose your unsaved changes?</span><button className="danger" onClick={() => close(closing, true)}>Discard changes</button><button onClick={() => setClosing(undefined)}>Keep editing</button></div>}
        {open.map((p) => <EditorPane key={p} store={store} source={sourceFor(p)} active={p === active} showTitle={false} onDirty={(d) => setDirty((s) => { const n = new Set(s); if (d) n.add(p); else n.delete(p); return n; })}
          actions={changed(p) && onViewChanges ? <button className="link" onClick={() => onViewChanges(p)}>View changes</button> : undefined} />)}
        {open.length === 0 && <div className="pempty"><div className="pe-title">Open a file to read or edit it</div><div className="meta">Pick one from the tree. Cmd/Ctrl+S saves. Edits the agent makes appear here when it finishes.</div></div>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------- the panel
type Tab = "changes" | "files" | "terminal" | "memory" | "pr";
const TABS: { k: Tab; label: string; icon: () => React.JSX.Element; key: string }[] = [
  { k: "changes", label: "Changes", icon: IconChanges, key: "1" }, { k: "files", label: "Files", icon: IconFiles, key: "2" }, { k: "terminal", label: "Terminal", icon: IconTerminal, key: "3" }, { k: "memory", label: "Memory", icon: IconMemory, key: "4" }, { k: "pr", label: "Pull request", icon: IconPR, key: "5" },
];
export function SidePanel({ store }: { store: Store }) {
  const id = useStore(store, (s) => s.currentId); const panel = useStore(store, (s) => s.panel); const wide = useStore(store, (s) => s.panelWide);
  const cwd = useStore(store, (s) => (id ? s.chats[id]?.cwd || s.states[id]?.cwd : "") || ""); const drag = useRef<{ x: number; w: number } | undefined>(undefined);
  const [seen, setSeen] = useState<Set<Tab>>(new Set([panel])); const [running, setRunning] = useState(0);
  useEffect(() => { setSeen((s) => (s.has(panel) ? s : new Set(s).add(panel))); }, [panel]);
  useEffect(() => { if (!wide) return; const h = (e: KeyboardEvent) => { if (e.key === "Escape") store.set({ panelWide: false }); }; window.addEventListener("keydown", h); return () => window.removeEventListener("keydown", h); }, [wide, store]);
  useEffect(() => { const h = (e: KeyboardEvent) => { const t = e.target as HTMLElement; if (e.ctrlKey && e.key === "`") { e.preventDefault(); store.set({ panelOpen: true, panel: "terminal" }); return; } if (e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable || t.closest?.(".cm-editor")) return;
    // single keys only act while focus is inside the panel: a stray key elsewhere (or after a field loses focus) must not switch tabs
    if (!t.closest?.(".side")) return; const tab = TABS.find((x) => x.key === e.key); if (tab) store.set({ panel: tab.k }); else if (e.key === "e") store.set({ panelWide: !store.state.panelWide }); }; window.addEventListener("keydown", h); return () => window.removeEventListener("keydown", h); }, [store]);
  if (!id) return null;
  const maxW = () => Math.max(PANEL_MIN, (typeof innerWidth === "number" ? innerWidth : 1400) - 270 - 300); // the chat keeps at least 300px
  const setW = (w: number) => { const v = Math.round(Math.min(maxW(), Math.max(PANEL_MIN, w))); store.set({ panelW: v }); savePanelPrefs(v); };
  const mounted = (k: Tab) => seen.has(k) || panel === k;
  return (
    <aside className={`side${wide ? " wide" : ""}`} aria-label="Workspace panel">
      <div className="shandle" role="separator" aria-orientation="vertical" aria-label="Resize the panel" tabIndex={0} title="Drag to resize, double-click to reset"
        onPointerDown={(e) => { drag.current = { x: e.clientX, w: (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect().width }; (e.target as HTMLElement).setPointerCapture(e.pointerId); }}
        onPointerMove={(e) => { if (drag.current) setW(drag.current.w + (drag.current.x - e.clientX)); }} onPointerUp={() => { drag.current = undefined; }}
        onDoubleClick={() => setW(((typeof innerWidth === "number" ? innerWidth : 1400) - 270) * 0.58)}
        onKeyDown={(e) => { const cur = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect().width; if (e.key === "ArrowLeft") { e.preventDefault(); setW(cur + 40); } else if (e.key === "ArrowRight") { e.preventDefault(); setW(cur - 40); } }} />
      <div className="stabs" role="tablist">
        {TABS.map(({ k, label, icon: Ic, key }) => <button key={k} role="tab" aria-selected={panel === k} aria-label={label} title={`${label} (${key})`} onClick={() => store.set({ panel: k })}><Ic /><span className="tl">{label}</span>{k === "terminal" && running > 0 && <span className="rundot" aria-label={`${running} running`} />}</button>)}
        <span className="spacer" />
        <button className="icon-btn" aria-pressed={wide} aria-label={wide ? "Show the chat again" : "Give the panel the whole window"} title={wide ? "Show the chat again (Esc)" : "Give the panel the whole window (E)"} onClick={() => store.set({ panelWide: !wide })}>{wide ? <IconCollapse /> : <IconExpand />}</button>
        <button className="icon-btn" aria-label="Hide the panel" title="Hide the panel" onClick={() => store.set({ panelOpen: false })}><IconClose /></button>
      </div>
      {cwd && <>
        {mounted("changes") && <div className="tabbody" hidden={panel !== "changes"}><ChangesPanel store={store} sessionId={id} cwd={cwd} /></div>}
        {mounted("files") && <div className="tabbody" hidden={panel !== "files"}><FilesPanel store={store} cwd={cwd} onViewChanges={(p) => store.set({ panel: "changes", panelFile: p })} /></div>}
        {mounted("terminal") && <div className="tabbody" hidden={panel !== "terminal"}><TerminalPanel key={cwd} store={store} cwd={cwd} active={panel === "terminal"} onRunning={setRunning} /></div>}
        {mounted("memory") && <div className="tabbody" hidden={panel !== "memory"}><MemoryPanel key={cwd} store={store} cwd={cwd} active={panel === "memory"} /></div>}
        {mounted("pr") && <div className="tabbody" hidden={panel !== "pr"}><PullRequestPanel store={store} cwd={cwd} /></div>}
      </>}
    </aside>
  );
}
