// One open document: load, edit, save, and the three ways the file can move under you. Used by the Files tab (one pane per open
// file) and the Memory tab (AGENTS.md), through a `DocSource`, so both get the same conflict handling.
//  - Save is explicit (Cmd/Ctrl+S): the agent edits the same files, so a silent auto-save could race it. (Claude Code auto-saves by default
//    and warns on conflict; we keep the warning and choose explicit save. Open question, see LATER.md.)
//  - If the file changed on disk and you have not edited it, it reloads quietly; if you have, a bar offers Reload or Overwrite.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { Store } from "./store.ts";
import { useStore } from "./store.ts";
import { CodeEditor } from "./CodeEditor.tsx";
import { IconCopy, IconSave, IconUndo, IconWrap } from "./Icons.tsx";

/** Line endings are kept exactly: the editor works on LF text, CRLF files are converted back on save, and a file with mixed or lone-CR endings opens read-only rather than being silently rewritten (Rook round 12). */
export type Eol = "lf" | "crlf" | "mixed";
export function splitEol(text: string): { text: string; eol: Eol } {
  const crlf = (text.match(/\r\n/g) ?? []).length; const lf = (text.match(/\n/g) ?? []).length; const lone = text.replace(/\r\n/g, "").includes("\r");
  if (lone || (crlf > 0 && crlf !== lf)) return { text, eol: "mixed" };
  return crlf > 0 ? { text: text.replace(/\r\n/g, "\n"), eol: "crlf" } : { text, eol: "lf" };
}
export interface LoadedDoc { text: string; mtimeMs?: number | undefined; exists?: boolean; binary?: boolean; truncated?: boolean; size?: number }
export interface DocSource { key: string; label: string; path: string; load: () => Promise<LoadedDoc>; save: (text: string, expectedMtime?: number) => Promise<{ mtimeMs: number }> }
const CONFLICT = -32004;

export function EditorPane({ store, source, active, onDirty, actions, emptyHint, showTitle = true }: { store: Store; source: DocSource; active: boolean; onDirty?: (dirty: boolean) => void; actions?: ReactNode; emptyHint?: string; showTitle?: boolean }) {
  const version = useStore(store, (s) => s.changesVersion);
  const [doc, setDoc] = useState<LoadedDoc>(); const [err, setErr] = useState<string>(); const [dirty, setDirty] = useState(false); const [conflict, setConflict] = useState<"disk" | "save">(); const [saving, setSaving] = useState(false);
  const [eol, setEol] = useState<Eol>("lf"); const eolRef = useRef<Eol>("lf"); const [wrap, setWrap] = useState(false); const [reload, setReload] = useState(0); const draft = useRef(""); const docRef = useRef<LoadedDoc | undefined>(undefined); docRef.current = doc;
  const dirtyRef = useRef(false); const onDirtyRef = useRef(onDirty); onDirtyRef.current = onDirty; // a ref: an inline callback from the parent must not make the file reload on every render
  // Tell the parent outside any state updater: calling it inside one updates another component while this renders.
  const setDirtyBoth = useCallback((d: boolean) => { if (dirtyRef.current === d) return; dirtyRef.current = d; setDirty(d); onDirtyRef.current?.(d); }, []);
  const apply = useCallback((raw: LoadedDoc) => { const s = splitEol(raw.text); eolRef.current = s.eol; setEol(s.eol); const d = { ...raw, text: s.text }; setDoc(d); draft.current = d.text; setDirtyBoth(false); setConflict(undefined); setErr(undefined); setReload((n) => n + 1); }, [setDirtyBoth]);
  const load = useCallback(async () => { try { apply(await source.load()); } catch (e) { setErr((e as Error).message); } }, [source, apply]);
  useEffect(() => { void load(); }, [load]);
  // Did it move on disk? Checked when the agent finishes something and when the window is looked at again.
  const check = useCallback(async () => {
    const cur = docRef.current; if (!cur) return;
    try { const d = await source.load(); if (d.mtimeMs !== cur.mtimeMs || d.exists !== cur.exists) { if (draft.current === cur.text) apply(d); else setConflict("disk"); } } catch (e) { if (/does not exist|no such file/i.test((e as Error).message)) setErr("This file was deleted or moved. Your text is still here; close the tab to discard it."); }
  }, [source, apply]);
  useEffect(() => { void check(); }, [version, check]);
  useEffect(() => { const h = () => { if (document.visibilityState === "visible") void check(); }; window.addEventListener("focus", h); document.addEventListener("visibilitychange", h); return () => { window.removeEventListener("focus", h); document.removeEventListener("visibilitychange", h); }; }, [check]);
  // Edits made in a shell or another app do not announce themselves; the open file is looked at every few seconds while it is on screen.
  useEffect(() => { if (!active) return; const t = setInterval(() => { if (document.visibilityState === "visible") void check(); }, 3000); return () => clearInterval(t); }, [active, check]);
  const readOnly = !!doc && (!!doc.binary || !!doc.truncated || eol === "mixed");
  const save = useCallback(async (force = false) => {
    const cur = docRef.current; if (!cur || readOnly || saving) return; setSaving(true);
    try { const r = await source.save(eolRef.current === "crlf" ? draft.current.replace(/\n/g, "\r\n") : draft.current, force ? undefined : cur.mtimeMs); setDoc({ ...cur, text: draft.current, mtimeMs: r.mtimeMs, exists: true }); setDirtyBoth(false); setConflict(undefined); setErr(undefined); }
    catch (e) { if ((e as { code?: number }).code === CONFLICT) setConflict("save"); else setErr((e as Error).message); }
    finally { setSaving(false); }
  }, [source, readOnly, saving, setDirtyBoth]);
  // Cmd/Ctrl+S also works when focus is on the toolbar rather than in the editor.
  useEffect(() => { if (!active) return; const h = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key === "s") { e.preventDefault(); void save(); } }; window.addEventListener("keydown", h); return () => window.removeEventListener("keydown", h); }, [active, save]);
  const lines = doc ? (doc.text === "" ? 0 : doc.text.split("\n").length) : 0;
  return (
    <div className="epane" hidden={!active} data-testid="editor-pane">
      <div className="rv-dhead ep-head">
        {showTitle ? <div className="rv-dtitle"><span className="mono" title={source.path}>{source.label}</span>{dirty && <span className="dirtydot" title="Unsaved changes" aria-label="Unsaved changes" />}</div> : <div />}
        <div className="rv-dsub">{!doc ? (err ? "" : "Loading…") : doc.binary ? `Binary file, ${doc.size ?? 0} bytes` : eol === "mixed" ? "Read-only: this file mixes line endings, and saving would rewrite them" : readOnly ? `Read-only: only the first part of a ${doc.size} byte file is loaded` : doc.exists === false ? "Not created yet. Saving creates it." : `${lines.toLocaleString()} lines · ${eol === "crlf" ? "CRLF" : "LF"} · UTF-8${dirty ? " · modified" : " · saved"}`}</div>
        <div className="rv-dacts">
          <button className="icon-btn" aria-pressed={wrap} aria-label="Wrap long lines" title="Wrap long lines" onClick={() => setWrap((w) => !w)}><IconWrap /></button>
          <button className="icon-btn" aria-label="Copy path" title="Copy path" onClick={() => void navigator.clipboard?.writeText(source.path)}><IconCopy /></button>
          <button className="icon-btn" aria-label="Revert to the saved version" title="Revert to the saved version" disabled={!dirty} onClick={() => { if (docRef.current) apply(docRef.current); }}><IconUndo /></button>
          {actions}
          <button className="primary sm" disabled={!doc || !dirty || saving || readOnly} onClick={() => void save()} title="Save (Cmd/Ctrl+S)"><IconSave /> Save</button>
        </div>
      </div>
      {conflict && <div className="rv-confirm" role="alert"><span>{conflict === "disk" ? "This file changed on disk while you were editing." : "Not saved: this file changed on disk since you opened it."}</span><button onClick={() => void load()}>Reload from disk</button><button className="danger" onClick={() => void save(true)}>Overwrite</button></div>}
      {err && <div className="notice warn rv-note">{err}</div>}
      <div className="ep-body">
        {doc && !doc.binary && <CodeEditor key={`${source.key}:${reload}`} path={source.path} initial={doc.text} readOnly={readOnly} wrap={wrap} onChange={(t) => { draft.current = t; setDirtyBoth(t !== docRef.current?.text); }} onSave={() => void save()} />}
        {doc?.binary && <div className="pempty"><div className="meta">This is a binary file. There is nothing to edit here.</div></div>}
        {doc && doc.exists === false && emptyHint && !dirty && <div className="ep-hint meta">{emptyHint}</div>}
      </div>
    </div>
  );
}
