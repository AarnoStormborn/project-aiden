import { useCallback, useEffect, useState } from "react";
import { parsePatch, type DiffFile } from "../shared/diff.ts";
import { PullRequestPanel } from "./PullRequests.tsx";
import { type Store, useStore } from "./store.ts";

interface Comment { path: string; line: number; text: string; quote?: string }

export function DiffView({ file, comments, onAdd }: { file: DiffFile; comments: Comment[]; onAdd: (c: Comment) => void }) {
  const [editing, setEditing] = useState<number>(); const [text, setText] = useState("");
  if (file.binary) return <div className="meta">Binary file</div>;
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
                  <span className="sign">{l.type === "add" ? "+" : l.type === "del" ? "-" : " "}</span><span className="code">{l.text}</span>
                  {l.newNo !== undefined && <button className="addc" title="Comment on this line" aria-label={`Comment on line ${l.newNo}`} onClick={() => { setEditing(key); setText(""); }}>＋</button>}
                </div>
                {mine.map((c, i) => <div key={i} className="comment">💬 {c.text}</div>)}
                {editing === key && l.newNo !== undefined && (
                  <div className="commentbox">
                    <textarea autoFocus value={text} onChange={(e) => setText(e.target.value)} aria-label="Comment" rows={2} />
                    <button className="primary" disabled={!text.trim()} onClick={() => { onAdd({ path: file.path, line: l.newNo!, text: text.trim(), quote: l.text }); setEditing(undefined); }}>Add comment</button>
                    <button onClick={() => setEditing(undefined)}>Cancel</button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

export function ChangesPanel({ store, sessionId }: { store: Store; sessionId: string }) {
  const version = useStore(store, (s) => s.changesVersion); const busy = useStore(store, (s) => !!s.states[sessionId]?.busy);
  const [files, setFiles] = useState<{ status: string; path: string }[]>([]); const [none, setNone] = useState(false);
  const [open, setOpen] = useState<string>(); const [patch, setPatch] = useState<DiffFile[]>([]); const [comments, setComments] = useState<Comment[]>([]);
  const refresh = useCallback(async () => { try { const r = await store.rpc.call("changes.session", { sessionId }); setFiles(r.files); setNone(r.noSnapshots); } catch (e) { store.error((e as Error).message); } }, [store, sessionId]);
  useEffect(() => { void refresh(); }, [refresh, version]);
  useEffect(() => { setComments([]); setOpen(undefined); }, [sessionId]);
  useEffect(() => { if (!open) return setPatch([]); store.rpc.call("changes.diff", { sessionId, path: open }).then((r) => setPatch(parsePatch(r.patch))).catch((e) => store.error(e.message)); }, [open, version, sessionId, store]);
  const restore = async (path: string) => { if (!confirm(`Put ${path} back as it was when this session started? (A snapshot is taken first, so this can be undone.)`)) return; try { await store.rpc.call("changes.restore", { sessionId, path }); await refresh(); setOpen(undefined); } catch (e) { store.error((e as Error).message); } };
  const send = async () => { try { await store.rpc.call("comments.send", { sessionId, comments }); setComments([]); } catch (e) { store.error((e as Error).message); } };
  const name = (s: string) => ({ A: "added", M: "changed", D: "deleted" } as Record<string, string>)[s] ?? s;
  return (
    <div className="changes" data-testid="changes">
      <div className="panelhead">Changes in this session <button className="link" onClick={() => void refresh()}>refresh</button></div>
      {none && <div className="meta">Snapshots are unavailable here, so changes cannot be listed.</div>}
      {!none && files.length === 0 && <div className="meta panel-empty">No files changed yet.</div>}
      {files.map((f) => (
        <div key={f.path} className="changefile">
          <div className="filerow"><button className="link" onClick={() => setOpen(open === f.path ? undefined : f.path)} aria-expanded={open === f.path}><span className={`st ${f.status}`}>{name(f.status)}</span> {f.path}</button>
            <button className="link" disabled={busy} onClick={() => void restore(f.path)} title="Put this file back as it was at the start of the session">restore</button></div>
          {open === f.path && patch.map((d) => <DiffView key={d.path} file={d} comments={comments} onAdd={(c) => setComments((cs) => [...cs, c])} />)}
        </div>
      ))}
      {comments.length > 0 && <div className="batch" data-testid="comment-batch"><span>{comments.length} comment{comments.length === 1 ? "" : "s"} ready</span><button className="primary" onClick={() => void send()}>Send to Aiden</button><button onClick={() => setComments([])}>Discard</button></div>}
    </div>
  );
}

/** At most VIEW_LINES lines are drawn; the rest is named, not silently dropped (AGENTS.md rule 3). 2,000 is a guess at what stays responsive. */
const VIEW_LINES = 2000;
function ViewerText({ text }: { text: string }) {
  const lines = text.split("\n"); const shown = lines.slice(0, VIEW_LINES);
  return <><pre className="code">{shown.map((l, i) => <div key={i}><span className="no">{i + 1}</span>{l}</div>)}</pre>{lines.length > VIEW_LINES && <div className="meta warn" data-testid="viewer-cap">Showing the first {VIEW_LINES.toLocaleString()} of {lines.length.toLocaleString()} lines.</div>}</>;
}

export function FilesPanel({ store, cwd }: { store: Store; cwd: string }) {
  const [dirs, setDirs] = useState<Record<string, { name: string; path: string; kind: string; git?: string }[]>>({}); const [expanded, setExpanded] = useState<Set<string>>(new Set([""]));
  const [file, setFile] = useState<{ path: string; text?: string; binary: boolean; truncated: boolean; size: number }>(); const [isGit, setIsGit] = useState(true);
  const load = useCallback(async (dir: string) => { try { const r = await store.rpc.call("files.tree", { cwd, dir }); setDirs((d) => ({ ...d, [dir]: r.entries })); setIsGit(r.isGit); } catch (e) { store.error((e as Error).message); } }, [store, cwd]);
  const version = useStore(store, (s) => s.changesVersion);
  useEffect(() => { setDirs({}); setFile(undefined); void load(""); }, [cwd, load]);
  useEffect(() => { for (const d of expanded) void load(d); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (p: string) => { const n = new Set(expanded); if (n.has(p)) n.delete(p); else { n.add(p); void load(p); } setExpanded(n); };
  const view = async (p: string) => { try { const r = await store.rpc.call("files.read", { cwd, path: p }); setFile({ path: p, ...r }); } catch (e) { store.error((e as Error).message); } };
  const render = (dir: string, depth: number): React.ReactNode => (dirs[dir] ?? []).map((e) => (
    <div key={e.path}>
      <button className={`treerow ${e.git ?? ""}`} style={{ paddingLeft: 8 + depth * 14 }} onClick={() => (e.kind === "dir" ? toggle(e.path) : void view(e.path))}>
        <span>{e.kind === "dir" ? (expanded.has(e.path) ? "▾" : "▸") : "·"} {e.name}</span>{e.git && <span className="gitst" title="git status">{e.git}</span>}
      </button>
      {e.kind === "dir" && expanded.has(e.path) && render(e.path, depth + 1)}
    </div>
  ));
  return (
    <div className="files" data-testid="files">
      <div className="panelhead">Files {!isGit && <span className="meta">(not a git repository)</span>}</div>
      <div className="tree">{render("", 0)}</div>
      {file && (
        <div className="viewer" data-testid="viewer">
          <div className="panelhead">{file.path} <button className="link" onClick={() => setFile(undefined)}>close</button> <button className="link" onClick={() => void navigator.clipboard?.writeText(file.path)}>copy path</button>
            {(window as any).aiden?.openInEditor && <button className="link" onClick={() => (window as any).aiden.openInEditor(cwd + "/" + file.path)}>open in editor</button>}</div>
          {file.binary ? <div className="meta">Binary file, {file.size} bytes.</div> : <ViewerText text={file.text ?? ""} />}
          {file.truncated && <div className="meta warn">Showing the first part only ({file.size} bytes in total).</div>}
        </div>
      )}
    </div>
  );
}

export function SidePanel({ store }: { store: Store }) {
  const id = useStore(store, (s) => s.currentId); const panel = useStore(store, (s) => s.panel); const cwd = store.chatOf(id).cwd || (id ? store.state.states[id]?.cwd : "") || "";
  if (!id) return null;
  return (
    <aside className="side">
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={panel === "changes"} onClick={() => store.set({ panel: "changes" })}>Changes</button>
        <button role="tab" aria-selected={panel === "files"} onClick={() => store.set({ panel: "files" })}>Files</button>
        <button role="tab" aria-selected={panel === "pr"} onClick={() => store.set({ panel: "pr" })}>Pull request</button>
      </div>
      {panel === "changes" ? <ChangesPanel store={store} sessionId={id} /> : !cwd ? null : panel === "files" ? <FilesPanel store={store} cwd={cwd} /> : <PullRequestPanel store={store} cwd={cwd} />}
    </aside>
  );
}
