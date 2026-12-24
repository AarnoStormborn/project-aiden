// App state: one external store read through useSyncExternalStore. All server state arrives as the same records the
// trace stores; the store only folds them into the chat view model and tracks what is live.
import { useSyncExternalStore } from "react";
import { applyRecord, emptyChat, fromRecords, withPending, type Chat, type Rec } from "../shared/model.ts";
import { RpcClient } from "./rpc.ts";
import type { GroupBy, SortBy } from "./traceGroups.ts";

export interface LiveState { sessionId: string; cwd: string; provider?: string; thinking?: string; model: string; mode: "ask" | "workspace" | "full"; busy: boolean; queue: string[]; pendingApprovals: number; costUsd: number; contextTokens: number }
export interface SessionRow { id: string; projectId: string; cwd: string; title: string; model?: string; source?: string; started: string; updated: string; turns: number; costUsd: number; errors: number; status: string; live: LiveState | null }
export interface ApprovalReq { sessionId: string; callId: string; tool: string; summary: string; rule: string; reason: string; noCheckpoint: boolean; args?: any }
export interface Project { id: string; cwd: string; sessions: number }
export interface LiveText { text: string; thinking: string }
export type SettingsPage = "provider" | "appearance" | "permissions" | "data";
export interface TracesState { q: string; openId?: string | undefined; /** The step selected in the open trace, kept so coming back finds it. */ sel?: number | undefined; /** which trace `sel` belongs to */ selId?: string | undefined; group: GroupBy; sort: SortBy; errorsOnly: boolean; collapsed: string[] }
const TRACES_KEY = "aiden.traces.v1";
/** Grouping, sort and collapsed groups are preferences, so they outlive a reload; the query and the open trace do not. */
export function loadTracesPrefs(): Pick<TracesState, "group" | "sort" | "collapsed"> {
  const d = { group: "project" as GroupBy, sort: "updated" as SortBy, collapsed: [] as string[] };
  try { const r = JSON.parse(localStorage.getItem(TRACES_KEY) ?? "{}"); return { group: ["project", "day", "none"].includes(r.group) ? r.group : d.group, sort: ["updated", "cost", "errors", "turns"].includes(r.sort) ? r.sort : d.sort, collapsed: Array.isArray(r.collapsed) ? r.collapsed.filter((x: unknown) => typeof x === "string") : [] }; } catch { return d; }
}
export const saveTracesPrefs = (t: TracesState) => { try { localStorage.setItem(TRACES_KEY, JSON.stringify({ group: t.group, sort: t.sort, collapsed: t.collapsed })); } catch { /* private mode: not kept */ } };
export type View = "chat" | "traces" | "settings" | "extras";

export interface AppState {
  connected: boolean; hasKey: boolean; defaults: { provider: string; model: string; mode: "ask" | "workspace" | "full" }; models: { id: string; contextWindow?: number }[];
  projects: Project[]; sessions: SessionRow[]; currentId?: string | undefined; /** Folder chosen on the new-session screen. */ draftCwd?: string | undefined; view: View;
  chats: Record<string, Chat>; live: Record<string, LiveText>; states: Record<string, LiveState>; approvals: ApprovalReq[];
  errors: string[]; panel: "changes" | "files" | "terminal" | "memory" | "pr"; /** width of the review panel in px, and whether it is expanded to take the centre (the chat folds to a rail) */ panelW: number; panelWide: boolean; /** a file the Files tab asked the Changes tab to open; cleared once shown */ panelFile?: string; /** a file another tab asked the Files tab to open; cleared once shown */ panelOpenFile?: string; /** The right-hand panel; closed by default on a narrow window, where it would squeeze the conversation. */ panelOpen: boolean; changesVersion: number;
  /** The Traces page: kept here so leaving and coming back finds the same query, grouping and open trace. */ traces: TracesState; /** Which Settings page is open. */ settingsPage: SettingsPage; /** Sidebar shown (Cmd+B). */ sidebarOpen: boolean; /** Set by the Workspaces plus; the folder menu opens once and clears it. */ folderMenuWanted: boolean;
}
/** Panel size is a per-window preference, kept in localStorage; the default is a bit under half of a normal window (guess, adjustable by dragging). */
export const PANEL_MIN = 380;
export function loadPanelPrefs(): { panelW: number; panelWide: boolean } {
  // 0 means "half of the space beside the sidebar", worked out in CSS so it follows the window; a dragged width is kept as pixels
  try { const o = JSON.parse(localStorage.getItem("aiden.panel.v1") ?? "{}"); return { panelW: typeof o.w === "number" ? Math.max(PANEL_MIN, o.w) : 0, panelWide: false }; } catch { return { panelW: 0, panelWide: false }; }
}
export const savePanelPrefs = (w: number) => { try { localStorage.setItem("aiden.panel.v1", JSON.stringify({ w })); } catch { /* private mode */ } };
const initial: AppState = { settingsPage: "provider", traces: { q: "", errorsOnly: false, ...loadTracesPrefs() }, sidebarOpen: true, folderMenuWanted: false, panelOpen: typeof innerWidth !== "number" || innerWidth >= 1000, connected: false, hasKey: true, defaults: { provider: "anthropic", model: "claude-haiku-5-5", mode: "workspace" }, models: [], projects: [], sessions: [], view: "chat", chats: {}, live: {}, states: {}, approvals: [], errors: [], panel: "changes", changesVersion: 0, ...loadPanelPrefs() };

export class Store {
  // Trace preferences are read again per store: a reload starts a new one.
  state: AppState = { ...initial, traces: { ...initial.traces, ...loadTracesPrefs() } }; private subs = new Set<() => void>(); rpc: RpcClient;
  private lastSeq = new Map<string, number>();
  constructor(rpc: RpcClient) {
    this.rpc = rpc;
    rpc.onStatus = (c) => { this.set({ connected: c }); if (c) void this.sync(); };
    rpc.onNotify = (m, p) => this.notify(m, p);
  }
  subscribe = (f: () => void) => { this.subs.add(f); return () => this.subs.delete(f); };
  getState = () => this.state;
  set(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) { this.state = { ...this.state, ...(typeof patch === "function" ? patch(this.state) : patch) }; for (const f of this.subs) f(); }
  setTraces(patch: Partial<TracesState>) { this.set((s) => { const traces = { ...s.traces, ...patch }; saveTracesPrefs(traces); return { traces }; }); }
  error(msg: string) { this.set((s) => ({ errors: [...s.errors.slice(-4), msg] })); }
  dismissError(i: number) { this.set((s) => ({ errors: s.errors.filter((_, j) => j !== i) })); }

  /** Everything the server knows that the UI shows, re-read after (re)connecting. */
  async sync() {
    try {
      const hello = await this.rpc.call("hello");
      const [pl, sl, ap, ml] = await Promise.all([this.rpc.call("project.list"), this.rpc.call("session.list", {}), this.rpc.call("approval.pending", {}), this.rpc.call("models.list", { provider: hello.defaults.provider }).catch(() => ({ models: [] }))]);
      const states: Record<string, LiveState> = {}; for (const s of sl.sessions as SessionRow[]) if (s.live) states[s.id] = s.live;
      this.set({ hasKey: hello.hasKey, defaults: hello.defaults, projects: pl.projects, sessions: sl.sessions, approvals: ap.requests, states, models: ml.models });
      for (const id of Object.keys(this.state.chats)) await this.load(id, true);
    } catch (e) { this.error((e as Error).message); }
  }
  /** A background refresh; a failure here (connection dropped) is picked up by the next sync, so it is not an error to show. */
  /** Show the new-session screen (optionally with a folder already chosen). */
  newSession(cwd?: string) { this.set({ view: "chat", currentId: undefined, draftCwd: cwd, errors: [] }); }
  /** The Workspaces plus: the new-session screen with the folder menu already open, so the click always shows something. */
  addWorkspace() { this.set({ view: "chat", currentId: undefined, errors: [], folderMenuWanted: true }); }
  refreshQuietly() { this.refreshSessions().catch(() => {}); }
  async refreshSessions() { const sl = await this.rpc.call("session.list", {}); const pl = await this.rpc.call("project.list"); this.set({ sessions: sl.sessions, projects: pl.projects }); }

  /** Load (or catch up) a session's records. From the last seq we hold, so a reconnect only fetches what was missed. */
  async load(id: string, catchUp = false) {
    const from = catchUp ? (this.lastSeq.get(id) ?? -1) + 1 : 0;
    const r = await this.rpc.call("trace.events", { sessionId: id, fromSeq: from, expand: true });
    let chat = catchUp && this.state.chats[id] ? this.state.chats[id]! : emptyChat();
    chat = (r.events as Rec[]).reduce(applyRecord, chat);
    if (r.events.length) this.lastSeq.set(id, r.events.at(-1).seq);
    this.set((s) => ({ chats: { ...s.chats, [id]: chat }, live: { ...s.live, [id]: { text: "", thinking: "" } } }));
  }
  async open(id: string) {
    this.set({ currentId: id, view: "chat", errors: [] });
    try { await this.rpc.call("session.resume", { sessionId: id }); await this.load(id); const g = await this.rpc.call("session.get", { sessionId: id }); this.set((s) => ({ states: { ...s.states, [id]: g.state } })); }
    catch (e) { this.error((e as Error).message); }
  }

  /** Terminal output and exits are not app state; the Terminal tab listens directly (so a keystroke's output never re-renders the app). */
  readonly termSubs = new Set<(method: string, p: any) => void>();
  notify(method: string, p: any) {
    if (method === "term.data" || method === "term.exit") { for (const f of this.termSubs) f(method, p); return; }
    if (method === "event") {
      const r = p as Rec; const id = r.session_id;
      this.set((s) => {
        const prev = s.chats[id] ?? emptyChat();
        const chat = applyRecord(prev, r); if (chat !== prev) this.lastSeq.set(id, r.seq);
        const live = r.type === "llm.end" || r.type === "turn.end" ? { ...s.live, [id]: { text: "", thinking: "" } } : s.live;
        return { chats: { ...s.chats, [id]: chat }, live, changesVersion: r.type === "turn.end" || r.type === "file.change" ? s.changesVersion + 1 : s.changesVersion };
      });
      if (r.type === "turn.end" || r.type === "turn.start") this.refreshQuietly();
    } else if (method === "delta") {
      this.set((s) => { const cur = s.live[p.sessionId] ?? { text: "", thinking: "" }; return { live: { ...s.live, [p.sessionId]: p.kind === "text" ? { ...cur, text: cur.text + p.delta } : p.kind === "thinking" ? { ...cur, thinking: cur.thinking + p.delta } : cur } }; });
    } else if (method === "state") this.set((s) => ({ states: { ...s.states, [p.sessionId]: p } }));
    else if (method === "approval.request") { this.set((s) => ({ approvals: [...s.approvals.filter((a) => a.callId !== p.callId), p] })); (globalThis as any).aiden?.notify?.("Aiden needs your approval", p.summary); }
    else if (method === "approval.resolved") this.set((s) => ({ approvals: s.approvals.filter((a) => a.callId !== p.callId) }));
    else if (method === "session.created" || method === "session.deleted" || method === "session.titled") this.refreshQuietly();
    else if (method === "error") this.error(p.message);
  }

  chatOf(id?: string): Chat { return id ? withPending(this.state.chats[id] ?? emptyChat(), new Set(this.state.approvals.filter((a) => a.sessionId === id).map((a) => a.callId))) : emptyChat(); }
}
export function useStore<T>(store: Store, pick: (s: AppState) => T): T {
  return useSyncExternalStore(store.subscribe, () => pick(store.state));
}
void fromRecords;
