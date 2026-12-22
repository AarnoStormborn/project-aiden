// The composer (design "A, Dock"): the message box with mode, model and effort inside the card, and where the work happens
// (folder, git branch, host) and what it has cost in a quiet row below. One view serves an open session (changes go to the core
// as calls) and the new-session screen (changes are kept locally until the first message creates the session).
import { createPortal } from "react-dom";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { base, money } from "./format.ts";
import { type LiveState, type Store, useStore } from "./store.ts";

export type Mode = "ask" | "workspace" | "full";
export type Thinking = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export interface Choice { provider: string; model: string; thinking: Thinking; mode: Mode }
export type ChoiceChange = Partial<Choice>;
export interface ModelRow { id: string; name?: string; contextWindow?: number; thinkingLevels?: string[]; inputPerMTok?: number; outputPerMTok?: number }
interface ProviderRow { id: string; name: string; models: number; source: "stored" | "env" | "none" }

export const LEVEL: Record<string, [string, string]> = {
  off: ["Off", "Answers directly, no thinking"], minimal: ["Minimal", "A little thinking"], low: ["Low", "Quick thinking"], medium: ["Medium", "Balanced"],
  high: ["High", "Thorough"], xhigh: ["Extra high", "Very thorough, slower"], max: ["Max", "Slowest and most thorough"],
};
export const MODE: Record<Mode, { label: string; desc: string }> = {
  ask: { label: "Ask", desc: "Asks before it edits or writes a file. Commands still run inside the sandbox." },
  workspace: { label: "Workspace", desc: "Edits files in this folder and runs commands in a sandbox. Asks for anything else." },
  full: { label: "Full access", desc: "Runs anything without asking, outside the sandbox." },
};
const KEY_STATE = { stored: "key saved", env: "key from environment", none: "no key" } as const;

/** Keep an effort level valid for a model: unchanged if it applies, else medium, else the first the model offers, else off. */
export function fitThinking(level: Thinking, levels: string[] | undefined): Thinking {
  if (!levels) return "off"; if (levels.includes(level)) return level;
  return (levels.includes("medium") ? "medium" : levels[0] ?? "off") as Thinking;
}

const ICONS: Record<string, string> = {
  branch: '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="5.5" r="1.5"/><path d="M4.5 5v6M11.5 7c0 2.5-3 2.5-7 4"/>',
  folder: '<path d="M2 4.5a1 1 0 011-1h3l1.5 1.5H13a1 1 0 011 1V12a1 1 0 01-1 1H3a1 1 0 01-1-1z"/>',
  laptop: '<rect x="3" y="3.5" width="10" height="7" rx="1"/><path d="M1.5 12.5h13"/>',
  up: '<path d="M8 13V3M4 7l4-4 4 4"/>', stop: '<rect x="4.5" y="4.5" width="7" height="7" rx="1.4" fill="currentColor" stroke="none"/>',
  check: '<path d="M3.5 8.5l3 3 6-7"/>', chev: '<path d="M4 6l4 4 4-4"/>', lock: '<rect x="3.5" y="7" width="9" height="6.5" rx="1.2"/><path d="M5.5 7V5a2.5 2.5 0 015 0v2"/>',
};
function Ic({ n, cls = "" }: { n: keyof typeof ICONS; cls?: string }) { return <svg className={`cx-ic ${cls}`} viewBox="0 0 16 16" aria-hidden="true" dangerouslySetInnerHTML={{ __html: ICONS[n]! }} />; }
const Chev = () => <Ic n="chev" cls="chev" />;

// ------------------------------------------------------------------------------------------------ popovers
function Pop({ anchor, onClose, narrow, children }: { anchor: HTMLElement | null; onClose: () => void; narrow?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null); const [pos, setPos] = useState<{ top: number; left: number }>();
  useLayoutEffect(() => {
    const el = ref.current; if (!el || !anchor) return;
    const r = anchor.getBoundingClientRect(), h = el.offsetHeight, w = el.offsetWidth;
    let top = r.bottom + 6; if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6); // flip above when there is no room below
    const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
    setPos((p) => (p && p.top === top && p.left === left ? p : { top, left }));
  });
  useEffect(() => {
    const down = (e: MouseEvent) => { const t = e.target as Node; if (ref.current?.contains(t) || anchor?.contains(t)) return; onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { onClose(); anchor?.focus(); } };
    document.addEventListener("mousedown", down); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key); };
  }, [anchor, onClose]);
  return createPortal(<div ref={ref} className={`cx-pop ${narrow ? "narrow" : ""}`} role="dialog" style={pos ? { top: pos.top, left: pos.left } : { visibility: "hidden", top: 0, left: 0 }}>{children}</div>, document.body);
}

function PopButton({ cls = "", label, title, disabled, narrow, ariaLabel, content, openNow, onOpened }: { openNow?: boolean; onOpened?: () => void; cls?: string; label: ReactNode; title?: string; disabled?: boolean; narrow?: boolean; ariaLabel?: string; content: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false); const ref = useRef<HTMLButtonElement>(null); const close = useCallback(() => setOpen(false), []);
  useEffect(() => { if (openNow) { setOpen(true); onOpened?.(); } }, [openNow, onOpened]); // opened from outside, e.g. the Workspaces plus
  return (
    <>
      <button ref={ref} type="button" className={`cx-chip ${cls}`} {...(title ? { title } : {})} {...(ariaLabel ? { "aria-label": ariaLabel } : {})} disabled={!!disabled} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{label}</button>
      {open && <Pop anchor={ref.current} onClose={close} narrow={!!narrow}>{content(close)}</Pop>}
    </>
  );
}

// ------------------------------------------------------------------------------------------------ catalog
interface Catalog { providers: ProviderRow[]; models: Record<string, ModelRow[]> }
/** Providers and their models, fetched once per mount: the chosen provider's and every provider that has a key. */
function useCatalog(store: Store, chosen: string): Catalog {
  const connected = useStore(store, (s) => s.connected); const stamp = useStore(store, (s) => s.hasKey);
  const [providers, setProviders] = useState<ProviderRow[]>([]); const [models, setModels] = useState<Record<string, ModelRow[]>>({}); const asked = useRef(new Set<string>());
  useEffect(() => {
    if (!connected) return; let live = true;
    store.rpc.call("providers.list").then((r: { providers: ProviderRow[] }) => { if (live) setProviders(r.providers ?? []); }).catch(() => {});
    return () => { live = false; };
  }, [store, connected, stamp]);
  useEffect(() => {
    if (!connected) return;
    for (const id of new Set([chosen, ...providers.filter((p) => p.source !== "none").map((p) => p.id)])) {
      if (!id || asked.current.has(id)) continue; asked.current.add(id);
      store.rpc.call("models.list", { provider: id }).then((r: { models: ModelRow[] }) => setModels((m) => ({ ...m, [id]: r.models ?? [] }))).catch(() => asked.current.delete(id));
    }
  }, [store, connected, providers, chosen]);
  return { providers, models };
}
const findModel = (c: Catalog, provider: string, model: string) => c.models[provider]?.find((m) => m.id === model);
const price = (n?: number) => (n === undefined ? "" : n < 1 ? n.toFixed(2) : String(+n.toFixed(2)));

// ------------------------------------------------------------------------------------------------ menus
function ModelMenu({ catalog, choice, onPick, close, store }: { catalog: Catalog; choice: Choice; onPick: (provider: string, m: ModelRow) => void; close: () => void; store: Store }) {
  const [q, setQ] = useState(""); const ql = q.trim().toLowerCase();
  const settings = () => { close(); store.set({ view: "settings" }); };
  const groups = catalog.providers.map((p) => ({ p, ms: (catalog.models[p.id] ?? []).filter((m) => !ql || `${m.id} ${m.name ?? ""} ${p.name}`.toLowerCase().includes(ql)) }))
    .filter(({ p, ms }) => (p.source === "none" ? !ql || p.name.toLowerCase().includes(ql) : catalog.models[p.id] === undefined || ms.length > 0));
  return (
    <>
      <div className="cx-pop-h"><input autoFocus placeholder="Search models" aria-label="Search models" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <div className="cx-list" role="listbox" aria-label="Models">
        {groups.map(({ p, ms }) => (
          <div key={p.id}>
            <div className="cx-grp"><span>{p.name}</span><span className={`cx-keystate ${p.source}`}>{KEY_STATE[p.source]}</span></div>
            {p.source === "none"
              ? <button className="cx-opt" onClick={settings}><span className="t"><b>Add a key to use {p.name}</b><small>{p.models} models once a key is saved</small></span></button>
              : catalog.models[p.id] === undefined ? <div className="cx-note">Loading…</div>
              : ms.map((m) => { const sel = choice.provider === p.id && choice.model === m.id;
                return <button key={m.id} className="cx-opt" role="option" aria-selected={sel} onClick={() => { onPick(p.id, m); close(); }}>
                  <Ic n="check" cls={`ck ${sel ? "" : "hide"}`} /><span className="t"><b>{m.name && m.name !== m.id ? m.name : m.id}</b></span>
                  <span className="meta">{m.contextWindow ? `${m.contextWindow >= 1e6 ? `${+(m.contextWindow / 1e6).toFixed(1)}M` : `${Math.round(m.contextWindow / 1000)}k`}` : ""}{m.inputPerMTok !== undefined ? ` · $${price(m.inputPerMTok)}/$${price(m.outputPerMTok)}` : ""}</span></button>; })}
          </div>))}
        {groups.length === 0 && <div className="cx-note">{catalog.providers.length === 0 ? "Loading…" : `No model matches “${q}”.`}</div>}
      </div>
      <div className="cx-pop-f"><button onClick={settings}>Manage providers and keys</button></div>
    </>
  );
}

function EffortMenu({ levels, value, onPick, close }: { levels: string[]; value: Thinking; onPick: (t: Thinking) => void; close: () => void }) {
  return (
    <>
      <div className="cx-list">{levels.map((l) => <button key={l} className="cx-opt" onClick={() => { onPick(l as Thinking); close(); }}><Ic n="check" cls={`ck ${value === l ? "" : "hide"}`} /><span className="t"><b>{LEVEL[l]?.[0] ?? l}</b><small>{LEVEL[l]?.[1] ?? ""}</small></span></button>)}</div>
      <div className="cx-pop-f"><p>Higher effort costs more and takes longer. It applies from the next message.</p></div>
    </>
  );
}

function ModeMenu({ value, onPick, close }: { value: Mode; onPick: (m: Mode) => void; close: () => void }) {
  const [confirm, setConfirm] = useState(false);
  if (confirm) return (
    <div className="cx-confirm"><h4>Turn on full access?</h4>
      <p>The agent will run commands and change files anywhere your account can, without asking and outside the sandbox. Use it only in a folder you trust.</p>
      <div className="cx-btns"><button onClick={() => setConfirm(false)}>Cancel</button><button className="cx-danger" onClick={() => { onPick("full"); close(); }}>Use full access</button></div></div>);
  return (
    <>
      <div className="cx-list">{(["ask", "workspace", "full"] as Mode[]).map((m) => (
        <button key={m} className="cx-opt" onClick={() => { if (m === "full" && value !== "full") setConfirm(true); else { onPick(m); close(); } }}>
          <i className={`cx-dot m-${m}`} /><span className="t"><b>{MODE[m].label}</b><small>{MODE[m].desc}</small></span><Ic n="check" cls={`ck ${value === m ? "" : "hide"}`} /></button>))}</div>
      <div className="cx-pop-f"><p>A project can only make this stricter than your global setting.</p></div>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ where the work happens
interface Branches { isRepo: boolean; current?: string; branches: string[]; dirty: number }
function BranchMenu({ store, cwd, info, busy, onInfo, close }: { store: Store; cwd: string; info: Branches; busy: boolean; onInfo: (b: Branches) => void; close: () => void }) {
  const [creating, setCreating] = useState(false); const [name, setName] = useState(""); const [err, setErr] = useState<string>(); const [working, setWorking] = useState(false);
  const go = async (method: "git.checkout" | "git.createBranch", params: Record<string, string>) => {
    setWorking(true); setErr(undefined);
    try { onInfo(await store.rpc.call(method, { cwd, ...params })); close(); } catch (e) { setErr((e as Error).message); } finally { setWorking(false); }
  };
  if (busy) return (<><div className="cx-banner">The agent is working. Switching branches now would change files under it. Stop it or wait for the turn to end.</div><div className="cx-list"><button className="cx-opt" disabled><span className="t"><b className="mono">{info.current ?? "detached"}</b><small>Current branch</small></span></button></div></>);
  return (
    <>
      {info.dirty > 0 && <div className="cx-banner">{info.dirty} changed file{info.dirty === 1 ? "" : "s"}. They come with you when you switch, unless the other branch changes the same lines.</div>}
      <div className="cx-list" role="listbox" aria-label="Branches">{info.branches.map((b) => <button key={b} className="cx-opt" role="option" aria-selected={b === info.current} disabled={working} onClick={() => b === info.current ? close() : void go("git.checkout", { branch: b })}><Ic n="check" cls={`ck ${b === info.current ? "" : "hide"}`} /><span className="t"><b className="mono">{b}</b></span></button>)}</div>
      {err && <div className="cx-banner red" role="alert">{err}</div>}
      {creating
        ? <div className="cx-pop-h"><input autoFocus placeholder="New branch name" aria-label="New branch name" autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && name.trim()) void go("git.createBranch", { name: name.trim() }); }} /></div>
        : <div className="cx-pop-f"><button onClick={() => setCreating(true)}>New branch from {info.current ?? "here"}…</button></div>}
      {creating && <div className="cx-pop-f"><button disabled={!name.trim() || working} onClick={() => void go("git.createBranch", { name: name.trim() })}>Create and switch</button></div>}
    </>
  );
}

function BranchControl({ store, cwd, busy, version }: { store: Store; cwd: string; busy: boolean; version: number }) {
  const [info, setInfo] = useState<Branches>();
  useEffect(() => { let live = true; store.rpc.call("git.branches", { cwd }).then((r: Branches) => { if (live) setInfo(r); }).catch(() => { if (live) setInfo(undefined); }); return () => { live = false; }; }, [store, cwd, busy, version]);
  if (!info?.isRepo) return null; // not a repository, or not an open project yet: nothing to show
  return <PopButton cls="cx-branch" narrow ariaLabel="Git branch" title="Git branch" label={<><Ic n="branch" /><span className="nm">{info.current ?? "detached"}</span>{info.dirty > 0 && <span className="cx-dirty" title={`${info.dirty} changed files`}>{info.dirty}</span>}<Chev /></>}
    content={(close) => <BranchMenu store={store} cwd={cwd} info={info} busy={busy} onInfo={setInfo} close={close} />} />;
}

function HostControl({ locked }: { locked: boolean }) {
  if (locked) return <span className="cx-chip locked" title="Fixed once the session starts"><Ic n="laptop" />Local<Ic n="lock" cls="lk" /></span>;
  return <PopButton ariaLabel="Host" title="Where the session runs" narrow label={<><Ic n="laptop" />Local<Chev /></>} content={() => (
    <>
      <div className="cx-list"><button className="cx-opt"><Ic n="check" cls="ck" /><span className="t"><b>Local</b><small>This computer</small></span></button>
        <button className="cx-opt" disabled><span className="ck-gap" /><span className="t"><b>SSH host…</b><small>Not built yet</small></span></button>
        <button className="cx-opt" disabled><span className="ck-gap" /><span className="t"><b>Container</b><small>Not built yet</small></span></button></div>
      <div className="cx-pop-f"><p>Keys and sessions live with the host that runs them.</p></div>
    </>)} />;
}

function FolderPicker({ store, cwd, onPick }: { store: Store; cwd: string | undefined; onPick: (cwd: string) => void }) {
  const projects = useStore(store, (s) => s.projects); const [path, setPath] = useState(""); const [issue, setIssue] = useState<{ path: string; state: string }>(); const [working, setWorking] = useState(false);
  type Closer = () => void;
  // A typed path is checked by the core before it is used: "~" is expanded, a missing folder can be created, a file is refused.
  const use = async (close: Closer) => {
    const raw = path.trim(); if (!raw) return; setWorking(true);
    try {
      const r = await store.rpc.call("project.check", { path: raw });
      if (r.state === "folder") { onPick(r.path); close(); } else setIssue(r);
    } catch (e) { store.error((e as Error).message); } finally { setWorking(false); }
  };
  const create = async (close: Closer) => {
    if (!issue) return; setWorking(true);
    try { const r = await store.rpc.call("project.createFolder", { path: issue.path }); onPick(r.path); close(); } catch (e) { store.error((e as Error).message); } finally { setWorking(false); }
  };
  const note = issue && ({ missing: `${issue.path} does not exist.`, file: `${issue.path} is a file, not a folder.`, unreadable: `${issue.path} cannot be opened: no permission to read it.`, relative: "Use a full path: start with / or ~.", empty: "" } as Record<string, string>)[issue.state];
  const wanted = useStore(store, (s) => s.folderMenuWanted); const opened = useCallback(() => store.set({ folderMenuWanted: false }), [store]);
  return <PopButton openNow={wanted} onOpened={opened} ariaLabel="Project folder" title={cwd ?? "Choose a folder"} narrow label={<><Ic n="folder" />{cwd ? base(cwd) : "Choose a folder"}<Chev /></>} content={(close) => (
    <>
      <div className="cx-list">{projects.map((p) => <button key={p.id} className="cx-opt" onClick={() => { onPick(p.cwd); close(); }}><Ic n="check" cls={`ck ${p.cwd === cwd ? "" : "hide"}`} /><span className="t"><b>{base(p.cwd)}</b><small className="mono">{p.cwd}</small></span></button>)}
        {projects.length === 0 && <div className="cx-note">No folders yet. Open one below.</div>}</div>
      <div className="cx-pop-h" style={{ borderTop: "1px solid var(--line)", borderBottom: 0 }}><input autoFocus ref={(el) => { if (el) setTimeout(() => el.focus(), 0); }} placeholder="/path/to/folder or ~/folder" aria-label="Folder path" autoComplete="off" value={path} onChange={(e) => { setPath(e.target.value); setIssue(undefined); }} onKeyDown={(e) => { if (e.key === "Enter") void use(close); }} /></div>
      {note && <div className="cx-banner red" role="alert">{note}{issue?.state === "missing" && <button className="cx-inline" disabled={working} onClick={() => void create(close)}>Create folder</button>}</div>}
      <div className="cx-pop-f">
        {(window as any).aiden?.pickFolder && <button onClick={async () => { const p = await (window as any).aiden.pickFolder(); if (p) { onPick(p); close(); } }}>Browse…</button>}
        <button disabled={!path.trim() || working} onClick={() => void use(close)}>Use this folder</button></div>
    </>)} />;
}

// ------------------------------------------------------------------------------------------------ the view
export interface ViewProps {
  store: Store; choice: Choice; onChoice: (c: ChoiceChange) => void | Promise<void>;
  busy: boolean; queue: string[]; onSend: (text: string, how: "start" | "steer") => Promise<boolean>; onStop?: () => void;
  folder: ReactNode; cwd: string | undefined; hostLocked: boolean; usage?: { contextTokens: number; costUsd: number };
  focusKey: string; branchVersion?: number;
  /** Earlier messages of this session, newest last: Up in an empty box recalls them. */ history?: string[]; /** Slash commands offered when the text starts with "/". Only inside a session. */ commands?: SlashCommand[];
}
export interface SlashCommand { name: string; hint: string; desc: string }
/** A command is a short word after the slash; "/tmp/x/y" is a path the person is talking about, so it is sent as a message. */
export const isCommand = (t: string) => /^\/[a-z]+(\s|$)/i.test(t);
export const SLASH: SlashCommand[] = [
  { name: "/mode", hint: "ask | workspace | full", desc: "Change the permission mode" }, { name: "/stop", hint: "", desc: "Stop the running turn" }, { name: "/traces", hint: "", desc: "Open the traces page" },
];
export function ComposerView(p: ViewProps) {
  const { store, choice, busy } = p; const catalog = useCatalog(store, choice.provider);
  const [text, setText] = useState(""); const ref = useRef<HTMLTextAreaElement>(null); const [pick, setPick] = useState(0); const hist = useRef(-1);
  const slash = p.commands && /^\/\S*$/.test(text) ? p.commands.filter((c) => c.name.startsWith(text.toLowerCase())) : [];
  const showSlash = !!p.commands && /^\/\S*$/.test(text);
  // Esc stops the running turn from anywhere in the window unless a menu is open (which takes the Esc itself). What was queued comes back into the box, not away.
  const stop = () => { if (p.queue.length) setText((t) => [...p.queue, t].filter(Boolean).join("\n")); p.onStop?.(); };
  const stopRef = useRef(stop); stopRef.current = stop;
  useEffect(() => {
    if (!busy || !p.onStop) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector(".cx-pop")) stopRef.current(); };
    window.addEventListener("keydown", esc); return () => window.removeEventListener("keydown", esc);
  }, [busy, p.onStop]);
  useEffect(() => { ref.current?.focus(); }, [p.focusKey]);
  const model = findModel(catalog, choice.provider, choice.model); const prov = catalog.providers.find((x) => x.id === choice.provider);
  const noKey = prov?.source === "none"; const noModel = !choice.model;
  const submit = async (how: "start" | "steer") => {
    const t = text.trim(); if (!t || (noKey && !isCommand(t)) || noModel) return;
    setText(""); hist.current = -1; store.set({ errors: [] }); // cleared before any await, so text typed while a call runs is not glued onto it
    if (!(await p.onSend(t, how))) setText(t);
  };
  const lockMsg = "Wait for the running turn to end to change this";
  const ctx = p.usage ? Math.min(100, Math.round((p.usage.contextTokens / (model?.contextWindow ?? 200_000)) * 100)) : undefined;
  const levels = model?.thinkingLevels;
  return (
    <div className="composer" data-testid="composer">
      {p.queue.length > 0 && <div className="queued" data-testid="queued">{p.queue.length} queued: {p.queue.map((q, i) => <span key={i} className="chip">{q.slice(0, 40)}</span>)}</div>}
      <div className={`cx-card cx-m-${choice.mode}`}>
        {showSlash && <div className="cx-slash" role="listbox" aria-label="Commands">{slash.length === 0 ? <div className="meta pad">No such command. Esc clears it.</div> : slash.map((c, i) => <button key={c.name} role="option" aria-selected={i === pick % slash.length} className={`cx-opt ${i === pick % slash.length ? "on" : ""}`} onMouseDown={(e) => { e.preventDefault(); setText(c.name + (c.hint ? " " : "")); ref.current?.focus(); }}><code>{c.name}</code><span className="meta">{c.hint}</span><span className="t"><small>{c.desc}</small></span></button>)}</div>}
        <textarea ref={ref} value={text} rows={2} aria-label="Message" placeholder={busy ? "Type to queue the next message, or steer the current one…" : "Ask anything, or describe a task…"}
          onChange={(e) => { setText(e.target.value); setPick(0); }} onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (showSlash && slash.length) {
              if (e.key === "ArrowDown") { e.preventDefault(); setPick((i) => (i + 1) % slash.length); return; } if (e.key === "ArrowUp") { e.preventDefault(); setPick((i) => (i - 1 + slash.length) % slash.length); return; }
              if (e.key === "Tab" || (e.key === "Enter" && text.toLowerCase() !== slash[pick % slash.length]!.name)) { e.preventDefault(); const c = slash[pick % slash.length]!; setText(c.name + (c.hint ? " " : "")); return; }
            }
            if (e.key === "Escape" && showSlash) { e.preventDefault(); setText(""); return; }
            const h = p.history ?? [];
            if (e.key === "ArrowUp" && h.length && (text === "" || hist.current >= 0) && !e.shiftKey) { e.preventDefault(); hist.current = Math.min(h.length - 1, hist.current + 1); setText(h[h.length - 1 - hist.current]!); return; }
            if (e.key === "ArrowDown" && hist.current >= 0) { e.preventDefault(); hist.current -= 1; setText(hist.current < 0 ? "" : h[h.length - 1 - hist.current]!); return; }
            if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void submit("start"); }
          }} />
        <div className="cx-row">
          <div className="cx-l">
            <PopButton cls={`cx-mode m-${choice.mode}`} ariaLabel="Permission mode" disabled={busy} title={busy ? lockMsg : "Permission mode"} label={<><i className={`cx-dot m-${choice.mode}`} /><span className="lbl">{MODE[choice.mode].label}</span><Chev /></>}
              content={(close) => <ModeMenu value={choice.mode} onPick={(m) => void p.onChoice({ mode: m })} close={close} />} />
            <PopButton ariaLabel="Model" disabled={busy} title={busy ? lockMsg : `${choice.provider} · ${choice.model || "choose a model"}`} narrow={false}
              label={<span className="cx-model">{model?.name ?? (choice.model || "Choose a model")}<Chev /></span>}
              content={(close) => <ModelMenu catalog={catalog} choice={choice} store={store} close={close} onPick={(prov, m) => void p.onChoice({ provider: prov, model: m.id, thinking: fitThinking(choice.thinking, m.thinkingLevels) })} />} />
            {model && !levels
              ? <span className="cx-chip quiet off" title="This model has no effort setting">No effort setting</span>
              : <PopButton cls="quiet" ariaLabel="Effort" disabled={busy || !levels} title={busy ? lockMsg : "How much the model thinks before answering"} narrow label={<>{LEVEL[choice.thinking]?.[0] ?? choice.thinking}<Chev /></>}
                  content={(close) => <EffortMenu levels={levels ?? ["off"]} value={choice.thinking} onPick={(t) => void p.onChoice({ thinking: t })} close={close} />} />}
          </div>
          <span className="spacer" />
          {busy && <button className="cx-text" onClick={() => void submit("steer")} disabled={!text.trim()} title="Inject this before the next model call">Steer</button>}
          {busy && p.onStop && <button className="cx-send stop" aria-label="Stop" title="Stop the running turn (Esc)" onClick={stop}><Ic n="stop" /></button>}
          <button className="cx-send" aria-label={busy ? "Queue" : "Send"} title={busy ? "Queue this message for after the turn" : "Send"} onClick={() => void submit("start")} disabled={!text.trim() || (noKey && !text.trim().startsWith("/")) || noModel}><Ic n="up" /></button>
        </div>
      </div>
      {noKey && <div className="cx-warn" role="status">{prov?.name ?? choice.provider} has no API key, so nothing can be sent. <button className="link" onClick={() => store.set({ view: "settings" })}>Add a key</button></div>}
      {!noKey && noModel && <div className="cx-warn" role="status">Choose a model for {prov?.name ?? choice.provider} to start.</div>}
      <div className="cx-sub">
        {p.folder}
        {p.cwd && <BranchControl store={store} cwd={p.cwd} busy={busy} version={p.branchVersion ?? 0} />}
        <HostControl locked={p.hostLocked} />
        <span className="spacer" />
        {p.usage && <span className="cx-meter" title="Context window in use, and what this session has cost"><span className="bar"><i style={{ width: `${ctx}%` }} className={ctx! >= 85 ? "hot" : ""} /></span>{ctx}% · {money(p.usage.costUsd)}</span>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ inside a session
export function Composer({ store, sessionId, state }: { store: Store; sessionId: string; state?: LiveState }) {
  const defaults = useStore(store, (s) => s.defaults); const chat = store.chatOf(sessionId);
  const choice: Choice = { provider: state?.provider ?? defaults.provider, model: state?.model ?? defaults.model, thinking: (state?.thinking ?? "off") as Thinking, mode: state?.mode ?? defaults.mode };
  const turns = chat.turns.length;
  const onChoice = async (c: ChoiceChange) => {
    try {
      if (c.model && c.provider) await store.rpc.call("session.setModel", { sessionId, provider: c.provider, model: c.model }); // the core keeps the effort valid for the new model
      else if (c.thinking) await store.rpc.call("session.setThinking", { sessionId, thinking: c.thinking });
      if (c.mode) await store.rpc.call("session.setMode", { sessionId, mode: c.mode });
    } catch (e) { store.error((e as Error).message); }
  };
  const command = async (t: string): Promise<boolean> => {
    const [c, arg] = t.split(/\s+/);
    if (c === "/stop") { await store.rpc.call("turn.interrupt", { sessionId }); return true; }
    if (c === "/mode" && arg && ["ask", "workspace", "full"].includes(arg)) { await store.rpc.call("session.setMode", { sessionId, mode: arg }).catch((e) => store.error(e.message)); return true; }
    if (c === "/mode") { store.error("Use /mode ask, /mode workspace or /mode full."); return false; }
    if (c === "/traces") { store.set({ view: "traces" }); return true; }
    store.error(`Unknown command ${c}. Try /mode ask|workspace|full, /stop or /traces.`); return false; // false keeps what was typed
  };
  const onSend = async (t: string, how: "start" | "steer") => {
    if (isCommand(t)) return command(t);
    try { await store.rpc.call(how === "steer" ? "turn.steer" : "turn.start", { sessionId, input: t }); return true; } catch (e) { store.error((e as Error).message); return false; }
  };
  return <ComposerView store={store} choice={choice} onChoice={onChoice} busy={!!state?.busy} queue={state?.queue ?? []} onSend={onSend} onStop={() => void store.rpc.call("turn.interrupt", { sessionId })}
    folder={<span className="cx-chip locked" title={state?.cwd ?? chat.cwd}><Ic n="folder" />{base(state?.cwd ?? chat.cwd ?? "")}<Ic n="lock" cls="lk" /></span>} cwd={state?.cwd ?? chat.cwd} hostLocked
    {...(state ? { usage: { contextTokens: state.contextTokens, costUsd: state.costUsd } } : {})} focusKey={sessionId} branchVersion={turns} commands={SLASH} history={chat.turns.map((t) => t.input).filter(Boolean)} />;
}

// ------------------------------------------------------------------------------------------------ before a session exists
/** One is picked each time the screen opens. Short, plain, and about the work, not about the tool. */
export const GREETINGS = [
  "What should we work on?", "What are we building today?", "Where shall we start?", "What needs fixing?", "What's the next thing to ship?",
  "Got a bug that needs a second pair of eyes?", "What are we making better?", "Point me at a problem.", "What's on your mind?", "What shall we untangle?",
  "Ready when you are.", "What's the plan?",
];
export const pickGreeting = (rand: () => number = Math.random) => GREETINGS[Math.floor(rand() * GREETINGS.length)]!;

export function NewSession({ store }: { store: Store }) {
  const [greeting] = useState(() => pickGreeting());
  const defaults = useStore(store, (s) => s.defaults); const projects = useStore(store, (s) => s.projects); const draftCwd = useStore(store, (s) => s.draftCwd);
  const [cwd, setCwd] = useState<string | undefined>(draftCwd ?? projects[0]?.cwd); const touched = useRef(false);
  const [choice, setChoice] = useState<Choice>({ provider: defaults.provider, model: defaults.model, thinking: "off", mode: defaults.mode });
  useEffect(() => { if (draftCwd) setCwd(draftCwd); }, [draftCwd]);
  useEffect(() => { if (!cwd && !draftCwd && projects[0]) setCwd(projects[0].cwd); }, [projects, cwd, draftCwd]);
  useEffect(() => { if (!touched.current) setChoice((c) => ({ ...c, provider: defaults.provider, model: defaults.model, mode: defaults.mode })); }, [defaults.provider, defaults.model, defaults.mode]);
  const onChoice = (c: ChoiceChange) => { touched.current = true; setChoice((cur) => ({ ...cur, ...c })); };
  const onSend = async (t: string): Promise<boolean> => {
    if (isCommand(t)) { store.error("Commands work inside a session. Send a message to start one."); return false; }
    if (!cwd) { store.error("Choose a folder first."); return false; }
    try {
      const r = await store.rpc.call("session.create", { cwd, mode: choice.mode, provider: choice.provider, model: choice.model, ...(choice.thinking !== "off" ? { thinking: choice.thinking } : {}) });
      await store.refreshSessions(); await store.open(r.sessionId);
      await store.rpc.call("turn.start", { sessionId: r.sessionId, input: t }); return true;
    } catch (e) { store.error((e as Error).message); return false; }
  };
  return (
    <div className="cx-new" data-testid="new-session">
      <h2>{greeting}</h2>
      <p className="meta">{cwd ? `In ${base(cwd)}. Describe the task.` : "Pick a folder, then describe the task."}</p>
      <ComposerView store={store} choice={choice} onChoice={onChoice} busy={false} queue={[]} onSend={onSend} focusKey={cwd ?? ""}
        folder={<FolderPicker store={store} cwd={cwd} onPick={(c) => { setCwd(c); store.set({ draftCwd: c }); }} />} cwd={cwd} hostLocked={false} />
    </div>
  );
}
