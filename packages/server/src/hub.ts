// The hub: every session the app has open, their approvals, and the JSON-RPC methods that act on them.
// It imports nothing from Electron, so it runs in a terminal, a test or a benchmark container (spec 01 §2).
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { platform } from "node:os";
import { PROTOCOL_VERSION, type Envelope } from "@aiden/protocol";
import {
  Session, SessionIndex, NoKeyTransport, PiTransport, KeyStore, loadCatalog, listProviders, BUILTIN_TOOLS, McpManager, discoverSkills, skillCatalog, skillTool, skillTrustKey, mcpTrustKey, loadSettings, pickTitleModel, nameSession, cheapestModel, globalSettingsPath, projectSettingsPath, settingsSchema, serverHash,
  type EffectiveSettings, type Skill, type SkillDiagnostic, listSessions, listModels, findSessionFile, readRecords, BlobStore, projectIdFor, newId,
  type ApprovalRequest, type ApprovalReply, type Mode, type SessionEvent, type Transport, type SessionOptions,
} from "@aiden/core";
import { Terminals } from "./terminal.ts";
import { memoryList, memoryPath, memoryRead, memoryWrite } from "./memory.ts";
import { checkFolder, createFolder, folderProblem } from "./folders.ts";
import { APP, RpcError, type Handler } from "./rpc.ts";
import { readFile, tree, safeJoin, writeTextFile } from "./files.ts";
import { gitBranches, gitCheckout, gitCommit, gitCreateBranch, gitPush, gitStatus, gitWorktreeDiff, prCreate, prList, type GitTools } from "./git.ts";

export const EXPAND_CAP = 20_000; // characters of one tool output sent inline to a client; the full text stays in the blob (a guess, not measured)

/** A record plus `x`: the assistant message of an llm.end and the rendered output of a tool.end, so a client needs no second round trip. */
export function expandRecord(r: Envelope, blobs: BlobStore): Envelope & { x?: unknown } {
  const d = r.data as Record<string, any>;
  try {
    if (r.type === "llm.end" && Array.isArray(d.outputRefs) && d.outputRefs[0]) {
      const m = blobs.getJson<{ content: { type: string; text?: string; thinking?: string; name?: string; arguments?: unknown; id?: string }[] }>(d.outputRefs[0]);
      return { ...r, x: { content: m.content.map((b) => b.type === "text" ? { type: "text", text: b.text } : b.type === "thinking" ? { type: "thinking", text: b.thinking } : { type: b.type, name: b.name, id: b.id, arguments: b.arguments }) } };
    }
    if (r.type === "tool.end" && typeof d.renderedRef === "string") {
      const m = blobs.getJson<{ content: { type: string; text?: string }[] }>(d.renderedRef);
      const text = m.content.map((b) => (b.type === "text" ? b.text : "[image]")).join("\n");
      return { ...r, x: { output: text.slice(0, EXPAND_CAP), outputTruncated: text.length > EXPAND_CAP, outputChars: text.length } };
    }
    if (r.type === "turn.start" && typeof d.messageRef === "string") return r; // the input text is already in data.input
  } catch { /* a missing blob leaves the plain record; the client shows what it has */ }
  return r;
}

export type Notify = (method: string, params: unknown) => void;
type Thinking = NonNullable<SessionOptions["thinking"]>;

export interface HubOptions {
  dataDir: string; home?: string;
  /** Returns the model transport, or undefined when no key is configured. */
  makeTransport?: () => Transport | undefined;
  /** Endpoint override for a compatible server (AIDEN_BASE_URL); applies to every provider. */
  baseUrl?: string;
  defaults?: { provider?: string; model: string; mode: Mode };
  /** Name chats with a small model after their first turn. Default: on, except when a transport is injected (tests), because the naming call would use up scripted replies. */
  naming?: boolean;
  snapshots?: boolean; sleep?: (ms: number) => Promise<void>;
  /** Extra session options (tools, fetch allow list); the settings layer supplies these in M5. */
  sessionOptions?: (cwd: string) => Partial<SessionOptions>;
  /** Binaries for the person's git and GitHub buttons; tests point these at fakes. */
  git?: string; gh?: string; env?: NodeJS.ProcessEnv;
  /** Turn MCP servers on. Off in tests that do not exercise them, so no child processes start. Default on. */
  mcp?: boolean;
}

interface Ext { settings: EffectiveSettings; skills: Skill[]; diagnostics: SkillDiagnostic[]; mcp?: McpManager; mcpKey: string; startable: EffectiveSettings["mcpServers"]; mcpServers: number }

interface Live {
  session: Session; cwd: string; projectId: string; model: string;
  pending: Map<string, { req: ApprovalRequest; resolve: (r: ApprovalReply) => void }>;
  turnWaiter?: (turnId: string) => void;
  /** Total input tokens of the last model call: how full the context window is. */
  lastInput: number;
  /** Naming state: unknown until the trace is read once; `tries` counts failed attempts so a broken model is not asked every turn. */
  naming?: { done: boolean; tries: number; running: boolean };
}

export class Hub {
  readonly dataDir: string;
  private o: HubOptions;
  private live = new Map<string, Live>();
  private terminals = new Terminals((m, p) => this.emit(m, p));
  private subs = new Set<Notify>();
  private approvalsFile: string;
  private index: SessionIndex;
  private mcp = new Map<string, { key: string; mgr: McpManager }>(); private retired: McpManager[] = [];

  readonly keys: KeyStore; private defaultTransport: Transport;
  /** The injected transport (tests) or the real one, which looks up the key of whichever provider a request names. */
  private transport(): Transport | undefined { return this.o.makeTransport ? this.o.makeTransport() : this.defaultTransport; }
  private async hasAuth(provider: string): Promise<boolean> {
    if (this.o.makeTransport) return this.o.makeTransport() !== undefined;
    if (this.keys.get(provider) !== undefined || this.o.baseUrl) return true;
    return (await (await loadCatalog(this.o.env ?? process.env)).checkAuth(provider).catch(() => undefined)) !== undefined;
  }
  constructor(o: HubOptions) {
    this.o = o; this.dataDir = o.dataDir;
    mkdirSync(o.dataDir, { recursive: true, mode: 0o700 });
    this.keys = new KeyStore(o.dataDir);
    this.defaultTransport = new PiTransport({ keyFor: (p) => this.keys.get(p), env: o.env ?? process.env, ...(o.baseUrl ? { baseUrl: o.baseUrl } : {}) });
    this.approvalsFile = join(o.dataDir, "approvals.json"); this.index = new SessionIndex(o.dataDir);
  }
  /** What the model saw at one llm.start: the system text, the tool list, and every message of the conversation so far (from blobs). Each message is shortened for display; the blob has the whole. */
  contextAt(sessionId: string, seq: number) {
    const file = findSessionFile(this.dataDir, sessionId); if (!file) throw new RpcError(APP.notFound, `no session ${sessionId}`);
    const recs = readRecords(file); const start = recs.find((r) => r.seq === seq && r.type === "llm.start"); if (!start) throw new RpcError(APP.notFound, `record ${seq} is not a model call`);
    const ctx = [...recs].reverse().find((r) => r.type === "context.set" && r.seq < seq); const blobs = new BlobStore(join(this.dataDir, "blobs"));
    const CAP = 20_000; const cut = (s: string) => (s.length > CAP ? { text: s.slice(0, CAP), chars: s.length, truncated: true } : { text: s, chars: s.length, truncated: false });
    const d = start.data as Record<string, any>; const cd = (ctx?.data ?? {}) as Record<string, any>;
    const safe = <T,>(f: () => T): T | undefined => { try { return f(); } catch { return undefined; } };
    const messages = ((d.partRefs ?? []) as string[]).map((h) => safe(() => blobs.getJson<{ role: string; content: unknown }>(h))).map((m) => {
      if (!m) return { role: "unknown", blocks: [{ type: "missing", ...cut("(blob missing)") }] };
      const content = typeof m.content === "string" ? [{ type: "text", text: m.content }] : (m.content as any[]);
      return { role: m.role, blocks: content.map((b) => b.type === "text" ? { type: "text", ...cut(String(b.text)) } : b.type === "thinking" ? { type: "thinking", ...cut(String(b.thinking ?? "")) } : b.type === "toolCall" ? { type: "toolCall", name: b.name, ...cut(JSON.stringify(b.arguments)) } : b.type === "image" ? { type: "image" } : { type: String(b.type), ...cut(JSON.stringify(b)) }) };
    });
    const sys = cd.systemRef ? safe(() => blobs.getText(cd.systemRef)) : undefined; const tools = cd.toolsRef ? safe(() => JSON.parse(blobs.getText(cd.toolsRef)) as any[]) : undefined;
    return { model: d.model, params: d.params, attempt: d.attempt, requestHash: d.requestHash, system: sys === undefined ? null : cut(sys), tools: tools?.map((x) => ({ name: x.name, description: String(x.description ?? "").slice(0, 300) })) ?? null, sections: cd.sections ?? [], messages };
  }
  get defaults() {
    const d = this.o.defaults ?? { model: "claude-haiku-5-5", mode: "workspace" as Mode };
    // What the person chose in Settings wins over the built-in default; a project cannot change the provider.
    const g = loadSettings({ dataDir: this.dataDir, cwd: join(this.dataDir, ".no-project") });
    const provider = g.provider ?? d.provider ?? "anthropic";
    return { provider, model: g.model ?? (provider === (d.provider ?? "anthropic") ? d.model : ""), mode: g.mode ?? d.mode };
  }
  subscribe(fn: Notify): () => void { this.subs.add(fn); return () => this.subs.delete(fn); }
  private emit(method: string, params: unknown) { for (const f of this.subs) { try { f(method, params); } catch { /* one broken client must not stop the others */ } } }
  async close(): Promise<void> { this.terminals.closeAll(); for (const l of this.live.values()) { for (const p of l.pending.values()) p.resolve({ decision: "deny" }); l.session.interrupt(); await l.session.close(); } this.live.clear(); for (const m of [...this.mcp.values()].map((x) => x.mgr).concat(this.retired)) await m.close(); this.mcp.clear(); this.retired = []; }

  // ------------------------------------------------------------------------------------ project approvals
  private projectApprovals(projectId: string): Set<string> {
    try { return new Set((JSON.parse(readFileSync(this.approvalsFile, "utf8")) as Record<string, string[]>)[projectId] ?? []); } catch { return new Set(); }
  }
  private rememberForProject(projectId: string, key: string) {
    let all: Record<string, string[]> = {};
    try { all = JSON.parse(readFileSync(this.approvalsFile, "utf8")); } catch { /* first one */ }
    all[projectId] = [...new Set([...(all[projectId] ?? []), key])];
    const tmp = `${this.approvalsFile}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(all, null, 1), { mode: 0o600 }); renameSync(tmp, this.approvalsFile);
  }


  // ------------------------------------------------------------------------------------ extensions (skills, MCP, settings)
  private get gitTools(): GitTools { return { git: this.o.git ?? "git", gh: this.o.gh ?? "gh", ...(this.o.env ? { env: this.o.env } : {}) }; }
  /** Settings and skills are read from disk each time (cheap, and an edit shows up in the next session); MCP servers are started once per project and configuration. */
  private extFor(cwd: string): Ext {
    const settings = loadSettings({ dataDir: this.dataDir, cwd });
    const found = discoverSkills({ dataDir: this.dataDir, cwd });
    // A project's server is somebody else's program: it is not even started until the person trusts that exact command (extensions.trust).
    const trusted = this.projectApprovals(projectIdFor(this.dataDir, cwd));
    const servers = Object.fromEntries(Object.entries(settings.mcpServers).filter(([n, s]) => !s.disabled && (s.source === "global" || trusted.has(mcpTrustKey(cwd, n, serverHash(s))))));
    const mcpKey = serverHashAll(servers);
    const cur = this.mcp.get(cwd);
    return { settings, skills: found.skills.filter((s) => !settings.disabledSkills.has(s.name)), diagnostics: found.diagnostics, ...(cur && cur.key === mcpKey ? { mcp: cur.mgr } : {}), mcpKey, startable: servers, mcpServers: Object.keys(servers).length };
  }
  /** Start this project's MCP servers if they are not running with the current configuration. */
  async warm(cwd: string): Promise<void> {
    if (this.o.mcp === false || !existsSync(cwd)) return;
    const e = this.extFor(cwd); if (e.mcp || e.mcpServers === 0) return;
    const old = this.mcp.get(cwd); if (old) this.retired.push(old.mgr); // sessions that already use it keep working; it is closed with the hub
    const mgr = new McpManager({ cwd, servers: e.startable }); await mgr.start(); this.mcp.set(cwd, { key: e.mcpKey, mgr });
  }
  private async prepare(method: string, p: any): Promise<void> {
    if (method === "session.create" || method === "extensions.list") { if (typeof p?.cwd === "string") { const c = checkFolder(p.cwd); if (c.state === "folder") await this.warm(c.path); } return; }
    if (typeof p?.sessionId !== "string" || this.live.has(p.sessionId)) return;
    if (!/^(session\.resume|turn\.|comments\.)/.test(method)) return;
    const file = findSessionFile(this.dataDir, p.sessionId); if (!file) return;
    const cwd = (readRecords(file).find((r) => r.type === "session.start")?.data as { cwd?: string } | undefined)?.cwd; if (cwd) await this.warm(cwd);
  }
  private extensionOptions(cwd: string): Partial<SessionOptions> {
    const e = this.extFor(cwd); const mcpTools = e.mcp?.tools() ?? []; const cat = skillCatalog(e.skills);
    return {
      tools: [...BUILTIN_TOOLS, ...(e.skills.length ? [skillTool(e.skills, cwd)] : []), ...mcpTools],
      ...(cat ? { extraSections: [cat] } : {}), fetchAllow: e.settings.fetchAllow,
      extensions: { skills: e.skills.map((s) => ({ id: `${s.source}:${s.name}`, hash: s.hash })), mcp: (e.mcp?.status ?? []).filter((s) => s.state === "ready").map((s) => ({ id: `mcp:${s.name}`, version: s.source, hash: s.hash })) },
    };
  }
  /** Without a folder this is the global view: only what applies to every project (a folder that never exists stands in for "no project"). */
  private extensionsList(folder: string | undefined) {
    const cwd = folder ?? join(this.dataDir, ".no-project"); const e = this.extFor(cwd); const projectId = projectIdFor(this.dataDir, cwd); const trusted = this.projectApprovals(projectId);
    const all = discoverSkills({ dataDir: this.dataDir, cwd }).skills;
    return {
      skills: all.map((s) => ({ name: s.name, description: s.description, source: s.source, hash: s.hash.slice(0, 12), disabled: e.settings.disabledSkills.has(s.name), trusted: s.source === "global" || trusted.has(skillTrustKey(cwd, s)) })),
      diagnostics: e.diagnostics.map((d) => ({ dir: d.dir, problem: d.problem })),
      mcp: Object.entries(e.settings.mcpServers).map(([name, cfg]) => {
        const st = (folder ? this.mcp.get(cwd)?.mgr.status : [...this.mcp.values()].flatMap((m) => m.mgr.status))?.find((s) => s.name === name); // global view: any running project that already started this server
        return { name, source: cfg.source, command: cfg.command, args: cfg.args, disabled: cfg.disabled, disabledTools: cfg.disabledTools, trusted: cfg.source === "global" || trusted.has(mcpTrustKey(cwd, name, serverHash(cfg))), state: cfg.disabled ? "disabled" : cfg.source === "project" && !trusted.has(mcpTrustKey(cwd, name, serverHash(cfg))) ? "needs trust" : st?.state ?? "not started", error: st?.error, tools: st?.tools ?? [] };
      }),
      notes: e.settings.notes,
    };
  }
  private settingsGet(cwd?: string) {
    const read = (f: string) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return {}; } };
    const eff = cwd ? loadSettings({ dataDir: this.dataDir, cwd }) : loadSettings({ dataDir: this.dataDir, cwd: join(this.dataDir, ".no-project") });
    return { global: read(globalSettingsPath(this.dataDir)), project: cwd ? read(projectSettingsPath(cwd)) : null, effective: { model: eff.model, titleModel: eff.titleModel ?? null, mode: eff.mode, fetchAllow: eff.fetchAllow, disabledSkills: [...eff.disabledSkills] }, notes: eff.notes, dataDir: this.dataDir };
  }
  /** What Auto would use right now: the cheapest priced model of the default provider. */
  private async titleAuto() {
    const provider = this.defaults.provider; const models = await listModels(provider, this.o.env ?? process.env).catch(() => []);
    const c = cheapestModel(models); return c ? { provider, model: c.id, name: c.name ?? c.id, inputPerMTok: c.inputPerMTok ?? null, outputPerMTok: c.outputPerMTok ?? null } : null;
  }
  private settingsUpdate(scope: "global" | "project", cwd: string | undefined, patch: Record<string, unknown>) {
    let file: string;
    if (scope === "project") for (const k of ["apiKey", "baseUrl", "headers", "provider", "titleModel"]) if (k in patch) throw new RpcError(APP.refused, `project settings may not set ${k}`); // before anything else, so the answer does not depend on the folder
    if (scope === "project") { if (!cwd) throw new RpcError(APP.badState, "a project scope needs a folder"); this.projectRoot(cwd); file = projectSettingsPath(cwd); } else file = globalSettingsPath(this.dataDir);
    let cur: Record<string, unknown> = {}; try { cur = JSON.parse(readFileSync(file, "utf8")); } catch { /* new file */ }
    const next = { ...cur, ...patch }; for (const k of Object.keys(next)) if (next[k] === null) delete next[k];
    const ok = settingsSchema.safeParse(next); if (!ok.success) throw new RpcError(APP.refused, `invalid settings: ${ok.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    if (scope === "project") for (const k of ["apiKey", "baseUrl", "headers", "provider", "titleModel"]) if (k in patch) throw new RpcError(APP.refused, `project settings may not set ${k}`);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 }); const tmp = `${file}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 }); renameSync(tmp, file);
    return this.settingsGet(cwd);
  }

  // ------------------------------------------------------------------------------------ sessions
  private sessionOpts(cwd: string, projectId: string, id: string | undefined, o: { mode: Mode; model: string; provider: string; thinking?: Thinking }, holder: { live?: Live }): SessionOptions {
    const transport = this.transport() ?? new NoKeyTransport();
    const approvals = this.projectApprovals(projectId);
    return {
      dataDir: this.dataDir, cwd, transport, mode: o.mode, model: o.model, provider: o.provider, source: "chat",
      ...(o.thinking ? { thinking: o.thinking } : {}), ...(this.o.home ? { home: this.o.home } : {}), ...(id ? { sessionId: id } : {}),
      ...(this.o.snapshots === false ? { snapshots: false } : {}), ...(this.o.sleep ? { sleep: this.o.sleep } : {}),
      projectRemembered: approvals, onRemember: (k) => { approvals.add(k); this.rememberForProject(projectId, k); },
      approver: (req) => new Promise<ApprovalReply>((resolve) => {
        const l = holder.live!; l.pending.set(req.callId, { req, resolve });
        this.emit("approval.request", req); this.pushState(l);
      }),
      onEvent: (e: SessionEvent) => {
        const l = holder.live; if (!l) return;
        if (e.kind === "delta") { this.emit("delta", { sessionId: l.session.id, kind: e.type, delta: e.delta }); return; }
        const r = e.record;
        if (r.type === "turn.start") l.turnWaiter?.(r.turn_id ?? "");
        if (r.type === "llm.end") { const u = (r.data as any).usage; l.lastInput = (u?.input ?? 0) + (u?.cacheRead ?? 0) + (u?.cacheWrite ?? 0); }
        this.emit("event", expandRecord(r, l.session.writer.blobs));
        if (r.type === "turn.start" || r.type === "turn.end" || r.type === "llm.end") this.pushState(l);
        if (r.type === "turn.end") void this.nameSession(l);
      },
      ...this.extensionOptions(cwd),
      ...this.o.sessionOptions?.(cwd),
    };
  }

  createSession(p: { cwd: string; mode?: Mode; model?: string; provider?: string; thinking?: Thinking }): string {
    const chk = checkFolder(p.cwd); const bad = folderProblem(chk); if (bad) throw new RpcError(APP.notFound, bad); p = { ...p, cwd: chk.path }; // "~/x" and "dir/" become one canonical path before anything keys off it
    const projectId = projectIdFor(this.dataDir, p.cwd);
    const holder: { live?: Live } = {};
    const eff = this.extFor(p.cwd).settings; const d = this.defaults;
    const provider = p.provider ?? d.provider; const model = p.model ?? (provider === d.provider ? eff.model ?? d.model : "");
    if (!model) throw new RpcError(APP.badState, `choose a model for ${provider} first`);
    const session = Session.create(this.sessionOpts(p.cwd, projectId, undefined, { mode: p.mode ?? eff.mode ?? d.mode, model, provider, ...(p.thinking ? { thinking: p.thinking } : {}) }, holder));
    holder.live = { session, cwd: p.cwd, projectId, model, pending: new Map(), lastInput: 0 };
    this.live.set(session.id, holder.live);
    this.emit("session.created", { sessionId: session.id });
    this.pushState(holder.live);
    return session.id;
  }

  /** The live session, resuming it from its trace if the app has not opened it since start. */
  ensure(id: string): Live {
    const have = this.live.get(id); if (have) return have;
    const file = findSessionFile(this.dataDir, id);
    if (!file) throw new RpcError(APP.notFound, `no session ${id}`);
    const recs = readRecords(file);
    const start = recs.find((r) => r.type === "session.start")?.data as { cwd?: string } | undefined;
    const cwd = start?.cwd ?? ""; if (!cwd || !existsSync(cwd)) throw new RpcError(APP.badState, `the project folder of this session no longer exists (${cwd})`);
    const projectId = projectIdFor(this.dataDir, cwd);
    const first = recs.filter((r) => r.type === "llm.start").at(-1)?.data as { model?: string; provider?: string; params?: { thinking?: Thinking } } | undefined; const model = first?.model ?? this.defaults.model; const provider = first?.provider ?? this.defaults.provider;
    const holder: { live?: Live } = {};
    const session = Session.resume(this.sessionOpts(cwd, projectId, undefined, { mode: this.defaults.mode, model, provider, ...(first?.params?.thinking && first.params.thinking !== "off" ? { thinking: first.params.thinking } : {}) }, holder), id);
    holder.live = { session, cwd, projectId, model, pending: new Map(), lastInput: 0 };
    this.live.set(id, holder.live);
    return holder.live;
  }

  /**
   * Give a session a short name once its first turn has ended. Runs beside the session and never blocks or fails it:
   * the result is a `session.title` record (the cost is in it, so it shows in the session total), and a failure is a record too (AGENTS.md rule 3).
   */
  private async nameSession(l: Live): Promise<void> {
    if (!(this.o.naming ?? !this.o.makeTransport)) return;
    const st = (l.naming ??= (() => { const recs = readRecords(l.session.writer.file).filter((r) => r.type === "session.title"); return { done: recs.some((r) => !!(r.data as { title?: string }).title), tries: recs.length, running: false }; })());
    if (st.done || st.running || st.tries >= 2) return;
    const t = this.transport(); if (!t) return;
    st.running = true;
    try {
      const recs = readRecords(l.session.writer.file);
      const input = String((recs.find((r) => r.type === "turn.start")?.data as { input?: unknown } | undefined)?.input ?? "").trim(); if (!input) return;
      const reply = l.session.messages.find((m) => m.role === "assistant"); const replyText = reply && reply.role === "assistant" ? reply.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("") : undefined;
      const s = loadSettings({ dataDir: this.dataDir, cwd: join(this.dataDir, ".no-project") });
      const provider = l.session.providerId;
      const pick = pickTitleModel(s.titleModel, { provider, model: l.model }, s.titleModel ? [] : await listModels(provider, this.o.env ?? process.env).catch(() => []));
      const res = await nameSession(t, pick, input, replyText || undefined);
      const err = res.error ? this.scrub(res.error, pick.provider) : undefined;
      l.session.writer.append("session.title", { provider: pick.provider, model: pick.model, auto: pick.auto, ...(res.title ? { title: res.title } : {}), ...(res.cost ? { cost: res.cost } : {}), ...(err ? { error: err } : {}) });
      if (res.title) { st.done = true; this.emit("session.titled", { sessionId: l.session.id, title: res.title }); } else st.tries++;
    } catch { st.tries++; } finally { st.running = false; }
  }

  private stateOf(l: Live) {
    return { sessionId: l.session.id, cwd: l.cwd, provider: l.session.providerId, model: l.model, thinking: l.session.thinkingLevel, mode: l.session.permissionMode, busy: l.session.isBusy, queue: [...l.session.pendingQueue], pendingApprovals: l.pending.size, costUsd: l.session.costUsd, contextTokens: l.lastInput };
  }
  private pushState(l: Live) { this.emit("state", this.stateOf(l)); }
  liveStates() { return [...this.live.values()].map((l) => this.stateOf(l)); }

  private async startTurn(l: Live, input: string): Promise<string> {
    const wait = new Promise<string>((res) => { l.turnWaiter = res; });
    const done = l.session.send(input).catch((e: Error) => { this.emit("error", { sessionId: l.session.id, message: e.message }); return undefined; }).then(() => { this.pushState(l); return ""; });
    // When busy, send() queues and no turn starts here; answer at once.
    if (l.session.isBusy && l.session.pendingQueue.includes(input)) { this.pushState(l); return ""; }
    return await Promise.race([wait, done]);
  }

  // ------------------------------------------------------------------------------------ methods
  handlers(): Record<string, Handler> {
    const h = this.rawHandlers();
    return Object.fromEntries(Object.entries(h).map(([name, fn]) => [name, async (p: any) => { await this.prepare(name, p); return fn(p); }]));
  }
  private rawHandlers(): Record<string, Handler> {
    return {
      "hello": async () => { const d = this.defaults; return { protocol: PROTOCOL_VERSION, platform: platform(), hasKey: await this.hasAuth(d.provider), defaults: d }; },
      "project.list": () => {
        let table: Record<string, string> = {}; try { table = JSON.parse(readFileSync(join(this.dataDir, "projects.json"), "utf8")); } catch { /* none yet */ }
        const counts = new Map<string, number>(); for (const s of listSessions(this.dataDir)) counts.set(s.projectId, (counts.get(s.projectId) ?? 0) + 1);
        return { projects: Object.entries(table).filter(([cwd]) => existsSync(cwd)).map(([cwd, id]) => ({ id, cwd, sessions: counts.get(id) ?? 0 })) };
      },
      // Takes a folder with no sessions off the workspace list. Folders with sessions stay: their history is the user's, and deleting it is a different action.
      "project.forget": (p) => {
        const file = join(this.dataDir, "projects.json"); let table: Record<string, string> = {}; try { table = JSON.parse(readFileSync(file, "utf8")); } catch { return { forgotten: false }; }
        const id = table[p.cwd]; if (!id || listSessions(this.dataDir, { projectId: id }).length > 0) return { forgotten: false };
        delete table[p.cwd]; writeFileSync(file, JSON.stringify(table, null, 1), { mode: 0o600 }); return { forgotten: true };
      },
      "project.check": (p) => checkFolder(p.path),
      "project.createFolder": (p) => { const c = createFolder(p.path); if (c.state !== "folder") throw new RpcError(APP.refused, folderProblem(c) ?? "could not create the folder"); return c; },
      "session.create": (p) => ({ sessionId: this.createSession(p) }),
      "session.list": (p) => {
        const live = new Map(this.liveStates().map((s) => [s.sessionId, s]));
        return { sessions: listSessions(this.dataDir, p.project ? { projectId: p.project } : {}).map((s) => ({ ...s, updated: s.updated, live: live.get(s.id) ?? null })) };
      },
      "session.get": (p) => {
        const l = this.ensure(p.sessionId); const recs = readRecords(l.session.writer.file);
        return { state: this.stateOf(l), approvals: [...l.pending.values()].map((x) => x.req), seq: recs.length };
      },
      "session.resume": (p) => { this.ensure(p.sessionId); return null; },
      "session.setModel": async (p) => {
        const l = this.ensure(p.sessionId); if (l.session.isBusy) throw new RpcError(APP.badState, "wait for the running turn to finish before changing the model");
        const info = (await listModels(p.provider, this.o.env ?? process.env)).find((m) => m.id === p.model); if (!info) throw new RpcError(APP.notFound, `${p.provider} has no model ${p.model}`);
        l.session.setModel(p.provider, p.model); l.model = p.model;
        // keep the effort valid for the new model: unchanged if it still applies, else medium, else the first the model offers, else off
        const cur = l.session.thinkingLevel;
        if (cur !== "off" && !info.thinkingLevels?.includes(cur)) l.session.setThinking((info.thinkingLevels?.includes("medium") ? "medium" : (info.thinkingLevels?.[0] ?? "off")) as Thinking);
        this.pushState(l); return null;
      },
      "session.setThinking": async (p) => {
        const l = this.ensure(p.sessionId); if (l.session.isBusy) throw new RpcError(APP.badState, "wait for the running turn to finish before changing the effort");
        if (p.thinking !== "off") { const info = (await listModels(l.session.providerId, this.o.env ?? process.env)).find((m) => m.id === l.model); if (!info?.thinkingLevels?.includes(p.thinking)) throw new RpcError(APP.refused, `${l.model} does not offer effort "${p.thinking}"`); }
        l.session.setThinking(p.thinking as Thinking); this.pushState(l); return null;
      },
      "git.branches": (p) => gitBranches(this.gitTools, this.projectRoot(p.cwd)),
      "git.checkout": async (p) => { this.noBusyIn(p.cwd); return gitCheckout(this.gitTools, this.projectRoot(p.cwd), p.branch).catch((e) => { throw new RpcError(APP.refused, e.message); }); },
      "git.createBranch": async (p) => { this.noBusyIn(p.cwd); return gitCreateBranch(this.gitTools, this.projectRoot(p.cwd), p.name).catch((e) => { throw new RpcError(APP.refused, e.message); }); },
      "session.setMode": (p) => { const l = this.ensure(p.sessionId); if (l.session.isBusy) throw new RpcError(APP.badState, "stop the running turn before changing the permission mode"); l.session.setMode(p.mode); this.pushState(l); return null; },
      "session.delete": async (p) => {
        const l = this.live.get(p.sessionId); if (l) { l.session.interrupt(); await l.session.close(); this.live.delete(p.sessionId); }
        const file = findSessionFile(this.dataDir, p.sessionId); if (!file) throw new RpcError(APP.notFound, `no session ${p.sessionId}`);
        const { rmSync } = await import("node:fs"); rmSync(file); this.emit("session.deleted", { sessionId: p.sessionId }); return null;
      },
      "turn.start": async (p) => {
        const l = this.ensure(p.sessionId);
        if (l.session.isBusy) { void l.session.send(p.input); this.pushState(l); return { turnId: "" }; } // typed while busy is queued, never lost
        return { turnId: await this.startTurn(l, p.input) };
      },
      "turn.queue": (p) => { const l = this.ensure(p.sessionId); void l.session.send(p.input); this.pushState(l); return null; },
      "turn.steer": (p) => { const l = this.ensure(p.sessionId); l.session.steer(p.input); this.pushState(l); return null; },
      "turn.interrupt": (p) => {
        const l = this.ensure(p.sessionId);
        // a stopped turn must not wait on a question nobody will answer, and every open client must drop the card (round 8: it stayed on screen)
        for (const [callId, x] of l.pending) { x.resolve({ decision: "deny" }); this.emit("approval.resolved", { sessionId: p.sessionId, callId, decision: "deny" }); } l.pending.clear();
        l.session.interrupt(); this.pushState(l); return null;
      },
      "approval.pending": (p) => ({ requests: [...this.live.values()].filter((l) => !p.sessionId || l.session.id === p.sessionId).flatMap((l) => [...l.pending.values()].map((x) => x.req)) }),
      "approval.respond": (p) => {
        const l = this.live.get(p.sessionId); const w = l?.pending.get(p.callId);
        if (!l || !w) throw new RpcError(APP.notFound, "that approval is no longer waiting (someone else answered, or the turn was stopped)");
        l.pending.delete(p.callId); w.resolve({ decision: p.decision, remember: p.remember }); this.emit("approval.resolved", { sessionId: p.sessionId, callId: p.callId, decision: p.decision }); this.pushState(l); return null;
      },
      "trace.events": (p) => {
        const file = findSessionFile(this.dataDir, p.sessionId); if (!file) throw new RpcError(APP.notFound, `no session ${p.sessionId}`);
        const recs = readRecords(file).filter((r) => r.seq >= p.fromSeq); const sliced = p.limit ? recs.slice(0, p.limit) : recs;
        const blobs = new BlobStore(join(this.dataDir, "blobs")); const events = p.expand ? sliced.map((r) => expandRecord(r, blobs)) : sliced;
        return { events, nextSeq: events.length ? events.at(-1)!.seq + 1 : p.fromSeq };
      },
      "trace.blob": (p) => {
        if (!/^[0-9a-f]{64}$/.test(p.hash)) throw new RpcError(APP.refused, "not a blob hash");
        const blobs = new BlobStore(join(this.dataDir, "blobs")); if (!blobs.has(p.hash)) throw new RpcError(APP.notFound, "no such blob");
        return { base64: blobs.get(p.hash).toString("base64") };
      },
      "trace.annotate": (p) => { const l = this.ensure(p.sessionId); l.session.mark({ kind: p.kind, targetSeq: p.seq, ...(p.note ? { note: p.note } : {}) }); return null; },
      "trace.search": (p) => this.index.search(p.query, { limit: p.limit, errorsOnly: p.errorsOnly, ...(p.status ? { status: p.status as any } : {}), ...(p.project ? { projectId: p.project } : {}) }),
      "trace.context": (p) => this.contextAt(p.sessionId, p.seq),
      "extensions.trust": async (p) => {
        const root = this.projectRoot(p.cwd); const cfg = loadSettings({ dataDir: this.dataDir, cwd: root }).mcpServers[p.server];
        if (!cfg || cfg.source !== "project") throw new RpcError(APP.notFound, `no project server named ${p.server}`);
        const key = mcpTrustKey(root, p.server, serverHash(cfg)); this.rememberForProject(projectIdFor(this.dataDir, root), key); await this.warm(root); return this.extensionsList(root);
      },
      "extensions.list": (p) => this.extensionsList(p.cwd ? this.projectRoot(p.cwd) : undefined),
      "settings.get": async (p) => ({ ...this.settingsGet(p.cwd ? this.projectRoot(p.cwd) : undefined), titleAuto: await this.titleAuto() }),
      "settings.update": (p) => this.settingsUpdate(p.scope, p.cwd, p.patch),
      "git.status": (p) => gitStatus(this.gitTools, this.projectRoot(p.cwd)),
      "git.diff": (p) => gitWorktreeDiff(this.gitTools, this.projectRoot(p.cwd)),
      "git.commit": (p) => gitCommit(this.gitTools, this.projectRoot(p.cwd), p.message, p.paths),
      "git.push": (p) => gitPush(this.gitTools, this.projectRoot(p.cwd)),
      "pr.list": (p) => prList(this.gitTools, this.projectRoot(p.cwd)),
      "pr.create": (p) => prCreate(this.gitTools, this.projectRoot(p.cwd), { title: p.title, body: p.body, draft: p.draft }),
      "files.tree": (p) => tree(this.projectRoot(p.cwd), p.dir),
      "files.read": (p) => readFile(this.projectRoot(p.cwd), p.path),
      "files.write": (p) => writeTextFile(this.projectRoot(p.cwd), p.path, p.text, p.expectedMtime),
      "term.open": (p) => this.terminals.open(this.projectRoot(p.cwd)),
      "term.run": (p) => this.terminals.run(p.id, p.command),
      "term.input": (p) => { this.terminals.input(p.id, p.data); return null; },
      "term.stop": (p) => { this.terminals.stop(p.id, p.signal); return null; },
      "term.close": (p) => { this.terminals.close(p.id); return null; },
      "term.list": (p) => ({ terminals: this.terminals.list().filter((t) => !p.cwd || t.cwd === realpathSync(p.cwd) || t.cwd.startsWith(realpathSync(p.cwd) + "/")) }),
      "memory.list": (p) => memoryList(this.dataDir, this.projectRoot(p.cwd)),
      "memory.read": (p) => memoryRead(memoryPath(p.scope, this.dataDir, this.projectRoot(p.cwd))),
      "memory.write": (p) => memoryWrite(memoryPath(p.scope, this.dataDir, this.projectRoot(p.cwd)), p.text, p.expectedMtime),
      "changes.session": (p) => {
        const l = this.ensure(p.sessionId); const sn = l.session.snapshotter; const trees = this.snapshotTrees(l);
        if (!sn) return { files: [], noSnapshots: true };
        if (!trees.first) return { files: [], noSnapshots: false }; // no tree has been recorded yet: nothing has changed
        const now = sn.peek() ?? trees.last; if (!now) return { files: [], noSnapshots: true };
        return { files: sn.diff(trees.first, now), noSnapshots: false };
      },
      "changes.diff": (p) => {
        const l = this.ensure(p.sessionId); const sn = l.session.snapshotter; const trees = this.snapshotTrees(l);
        if (!sn || !trees.first) return { patch: "" };
        const now = sn.peek() ?? trees.last; return { patch: now ? sn.patch(trees.first, now, p.path) : "" };
      },
      "changes.restore": (p) => {
        const l = this.ensure(p.sessionId); const sn = l.session.snapshotter; const trees = this.snapshotTrees(l);
        if (l.session.isBusy) throw new RpcError(APP.badState, "stop the running turn before restoring a file");
        if (!sn || !trees.first) throw new RpcError(APP.badState, "this session has no snapshots to restore from");
        safeJoin(l.cwd, p.path);
        l.session.snapshotNow(); // the restore is itself undoable
        const outcome = sn.restore(trees.first, p.path); l.session.recordCommand("undo", { path: p.path, outcome }); return { outcome };
      },
      "comments.send": async (p) => {
        const l = this.ensure(p.sessionId); const batchId = newId();
        for (const c of p.comments) l.session.mark({ kind: "comment", path: c.path, line: c.line, note: c.text, batchId });
        const body = "Review comments on your changes:\n\n" + p.comments.map((c: { path: string; line: number; text: string; quote?: string }) => `- ${c.path}:${c.line}${c.quote ? `  (${c.quote.trim().slice(0, 120)})` : ""}\n  ${c.text.replace(/\n/g, "\n  ")}`).join("\n");
        if (l.session.isBusy) { void l.session.send(body); this.pushState(l); } else await this.startTurn(l, body);
        return null;
      },
      "models.list": async (p) => { const provider = p?.provider ?? this.defaults.provider; return { provider, models: await listModels(provider, this.o.env ?? process.env) }; },
      "providers.list": async () => ({ providers: await listProviders(this.keys, this.o.env ?? process.env) }),
      "auth.set": async (p) => {
        await this.knownProvider(p.provider);
        try { this.keys.set(p.provider, p.key); } catch (e) { throw new RpcError(APP.refused, (e as Error).message); }
        return null;
      },
      "auth.remove": async (p) => ({ removed: this.keys.remove(p.provider) }),
      "auth.test": async (p) => this.testAuth(p.provider, p.model),
    };
  }

  /** A branch switch rewrites files, so it waits for any agent working in that folder. */
  private noBusyIn(cwd: string): void {
    for (const l of this.live.values()) if (l.cwd === cwd && l.session.isBusy) throw new RpcError(APP.badState, "the agent is working in this folder; stop it or wait for the turn to end before switching branches");
  }
  private async knownProvider(id: string): Promise<void> {
    if (!(await listProviders(this.keys, this.o.env ?? process.env)).some((x) => x.id === id)) throw new RpcError(APP.notFound, `unknown provider ${id}`);
  }
  /** One tiny real request, so a wrong key or a wrong model is found now and not in the middle of a task. */
  private async testAuth(provider: string, model?: string): Promise<{ ok: boolean; model: string; error?: string }> {
    await this.knownProvider(provider);
    let id = model;
    if (!id) {
      const ms = await listModels(provider, this.o.env ?? process.env);
      // The cheapest model that is not free (free tiers are often rate limited), so a test costs well under a cent.
      id = ms.filter((m) => (m.inputPerMTok ?? 0) + (m.outputPerMTok ?? 0) > 0).sort((a, b) => ((a.inputPerMTok ?? 0) + (a.outputPerMTok ?? 0)) - ((b.inputPerMTok ?? 0) + (b.outputPerMTok ?? 0)))[0]?.id ?? ms[0]?.id;
    }
    if (!id) return { ok: false, model: "", error: `${provider} has no models in the catalog` };
    const t = this.transport(); if (!t) return { ok: false, model: id, error: "no model transport is configured" };
    try {
      const msg = await t.call({ provider, model: id, system: "", messages: [{ role: "user", content: "Reply with the single word OK.", timestamp: Date.now() }], tools: [], maxTokens: 16, thinking: "off" });
      if (msg.stopReason === "error") return { ok: false, model: id, error: this.scrub(msg.errorMessage ?? "the request failed", provider) };
      return { ok: true, model: id };
    } catch (e) { return { ok: false, model: id, error: this.scrub((e as Error).message, provider) }; }
  }
  /** A provider's error text is shown to the person; take the stored key out of it in case a server echoed it. */
  private scrub(s: string, provider: string): string { const k = this.keys.get(provider); return (k ? s.split(k).join("[key]") : s).slice(0, 400); }

  /** The first and last snapshot trees recorded for a session (start of the work and its latest state). */
  private snapshotTrees(l: Live): { first?: string; last?: string } {
    const trees = readRecords(l.session.writer.file).filter((r) => r.type === "snapshot").map((r) => (r.data as { tree: string }).tree);
    return { ...(trees[0] ? { first: trees[0] } : {}), ...(trees.at(-1) ? { last: trees.at(-1)! } : {}) };
  }
  /** files.* only serve folders that are registered projects, so a client cannot read arbitrary directories. */
  private projectRoot(cwd: string): string {
    let table: Record<string, string> = {}; try { table = JSON.parse(readFileSync(join(this.dataDir, "projects.json"), "utf8")); } catch { /* none */ }
    const known = new Set(Object.keys(table)); for (const l of this.live.values()) known.add(l.cwd);
    let real = cwd; try { real = realpathSync(cwd); } catch { /* falls through to the check */ }
    if (!known.has(cwd) && !known.has(real)) throw new RpcError(APP.refused, `${cwd} is not an open project`);
    return cwd;
  }
}

function serverHashAll(servers: Record<string, { command: string; args: string[]; env: Record<string, string>; disabledTools: string[] }>): string {
  return JSON.stringify(Object.entries(servers).sort(([a], [b]) => a.localeCompare(b)).map(([n, s]) => [n, serverHash(s as any), s.disabledTools]));
}
