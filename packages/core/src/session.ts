// The agent session and loop (spec 01 §5). One Session owns a conversation, its trace writer and its tools.
// Rules baked in: queue typed input by default; read-only calls run in parallel and are recorded in call
// order; an unfinished call after a crash is marked "interrupted, outcome unknown" and never re-run;
// approval waits do not count against the time limit; the same failing call repeated warns, then ends the turn.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { homedir, platform } from "node:os";
import { relative } from "node:path";
import type { AssistantMessage, Message, ToolCall, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import { newId } from "./ids.ts";
import { decide, rememberKey, type Access, type Decision, type Mode, type PolicyConfig } from "./permissions.ts";
import { buildSystem, coreSection, environmentSection, hashText, loadAgentsMd, type PromptSection } from "./prompt.ts";
import { projectIdFor } from "./projects.ts";
import { Redactor } from "./redact.ts";
import { sandboxAvailable } from "./sandbox.ts";
import { Snapshotter } from "./snapshot.ts";
import { findSessionFile, readRecords, TraceWriter } from "./store.ts";
import { BUILTIN_TOOLS, toolSpecs, type EditVariant, type ToolContext, type ToolDef, type ToolOutput } from "./tools/index.ts";
import { guardedGet } from "./tools/fetch.ts";
import { ShellManager } from "./tools/shell.ts";
import { classifyError, type Transport } from "./transport.ts";
import { rebuild } from "./replay.ts";
import type { Envelope } from "@aiden/protocol";

export const PRICE_VERSION = "pi-ai-1.10.0-catalog";

export interface Limits {
  /** Spend cap per session. Generous by default: a tight cap ends useful work (agreed). */
  maxCostUsd: number;
  /** Wall-clock cap per turn, excluding time spent waiting for approvals. */
  maxTurnMs: number;
  /** Model-call attempts per request before the turn ends with the error. */
  maxAttempts: number;
  /** Same call failing identically this many times in a row: warn, then end. Unmeasured guesses (spec 01 §5). */
  repeatWarn: number; repeatStop: number;
  maxTokens: number;
}
export const DEFAULT_LIMITS: Limits = { maxCostUsd: 5, maxTurnMs: 60 * 60 * 1000, maxAttempts: 4, repeatWarn: 3, repeatStop: 5, maxTokens: 16_000 };

export interface ApprovalRequest { sessionId: string; callId: string; tool: string; summary: string; rule: string; reason: string; noCheckpoint: boolean; detail?: string; /** the call's arguments, so a client can show the command or the change first */ args?: unknown }
export interface ApprovalReply { decision: "allow" | "deny"; remember?: "once" | "session" | "project" }
export type Approver = (r: ApprovalRequest) => Promise<ApprovalReply>;

export type SessionEvent =
  | { kind: "record"; record: Envelope }
  | { kind: "delta"; type: "text" | "thinking" | "toolcall"; delta: string };

export interface SessionOptions {
  dataDir: string; cwd: string; transport: Transport;
  provider?: string; model?: string; contextWindow?: number; thinking?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
  mode?: Mode; home?: string; source?: "chat" | "cli" | "eval" | "import";
  approver?: Approver; limits?: Partial<Limits>; tools?: ToolDef<any>[];
  fetchAllow?: string[]; editVariant?: EditVariant; redactor?: Redactor;
  sleep?: (ms: number) => Promise<void>; httpGet?: ToolContext["httpGet"]; now?: () => number;
  onEvent?: (e: SessionEvent) => void; snapshots?: boolean; sessionId?: string;
  /** Approvals remembered "for the project" (loaded by the host), and a callback to persist new ones. Session-scope approvals stay in memory. */
  projectRemembered?: ReadonlySet<string>; onRemember?: (key: string) => void;
  /** Extra system prompt sections from extensions (the skill catalog), and which extensions are in use, for the context.set record. */
  extraSections?: PromptSection[]; extensions?: { skills: { id: string; hash: string }[]; mcp: { id: string; version: string; hash: string }[] };
}

export interface TurnResult {
  status: "done" | "interrupted" | "error" | "limit"; message?: string; text: string;
  costUsd: number; modelCalls: number; toolCalls: number; turnId: string;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const textOf = (m: AssistantMessage) => m.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("");

export class Session {
  readonly id: string;
  readonly writer: TraceWriter;
  readonly cwd: string;
  messages: Message[] = [];
  costUsd = 0;
  private o: Required<Pick<SessionOptions, "dataDir" | "transport" | "mode" | "home" | "source">> & SessionOptions;
  private limits: Limits;
  private tools: ToolDef<any>[];
  private ctx: ToolContext;
  private sessionRemembered = new Set<string>();
  /** Policy sees the union of this session's and the project's remembered approvals. */
  private get remembered(): ReadonlySet<string> { const a = this.sessionRemembered, b = this.o.projectRemembered; return { has: (k: string) => a.has(k) || !!b?.has(k) } as ReadonlySet<string>; }
  private msgHash = new WeakMap<object, string>();
  private lastContextHash = "";
  private busy = false;
  private queueBuf: string[] = [];
  private steerBuf: string[] = [];
  private abort = new AbortController();
  private snap: Snapshotter | undefined;
  private lastSeen: { key: string; count: number } = { key: "", count: 0 };
  private approvalWaitMs = 0;
  private lastUsageTokens = 0;
  private sleep: (ms: number) => Promise<void>;
  private now: () => number;

  private constructor(o: SessionOptions, id: string, resumed: boolean) {
    this.o = { mode: "workspace", home: homedir(), source: "cli", ...o };
    this.cwd = o.cwd;
    this.id = id;
    this.limits = { ...DEFAULT_LIMITS, ...o.limits };
    this.tools = o.tools ?? BUILTIN_TOOLS;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = o.now ?? (() => Date.now());
    const projectId = projectIdFor(o.dataDir, o.cwd);
    this.writer = new TraceWriter({ dataDir: o.dataDir, projectId, sessionId: id, ...(o.redactor ? { redactor: o.redactor } : {}) });
    this.snap = o.snapshots === false ? undefined : new Snapshotter(o.dataDir, projectId, o.cwd);
    this.ctx = {
      cwd: o.cwd, mode: this.o.mode, home: this.o.home, dataDir: o.dataDir, signal: this.abort.signal, seen: new Map(), shell: { cwd: o.cwd },
      sandboxAvailable: sandboxAvailable(), httpGet: o.httpGet ?? guardedGet, fetchCache: new Map(), shells: new ShellManager(),
      editVariant: o.editVariant ?? "ladder", now: () => this.now(),
    };
    void resumed;
  }

  // ---------------------------------------------------------------------------------------- lifecycle
  static create(o: SessionOptions): Session {
    const s = new Session(o, o.sessionId ?? newId(), false);
    s.rec("session.start", {
      project: s.o.cwd, cwd: s.o.cwd, git: gitInfo(s.o.cwd), harness: { version: "0.0.0", build: "dev" }, source: s.o.source,
    });
    return s;
  }

  /** Rebuild a session from its trace and close any call a crash left open. Nothing is re-run. */
  static resume(o: SessionOptions, sessionId: string): Session {
    const file = findSessionFile(o.dataDir, sessionId);
    if (!file) throw new Error(`no session ${sessionId} in ${o.dataDir}`);
    const s = new Session(o, sessionId, true);
    const records = readRecords(file);
    s.messages = rebuild(records, s.writer.blobs).messages;
    if (s.writer.repairedBytes) s.rec("diagnostic", { level: "warn", code: "torn-line", message: `dropped ${s.writer.repairedBytes} bytes of a half-written last record (the previous run was killed mid-write)` });
    s.repairAfterCrash(records);
    return s;
  }

  async close(): Promise<void> { await this.ctx.shells.killAll(); }

  /** A person's mark on a step or line. Written to the trace like any other record. */
  mark(m: { kind: "thumbs-up" | "thumbs-down" | "note" | "correction" | "comment"; targetSeq?: number; note?: string; path?: string; line?: number; batchId?: string }): Envelope {
    return this.rec("mark", m as Record<string, unknown>);
  }
  /** Record that a person ran a command that changed things (undo, mode change). */
  recordCommand(kind: "model" | "undo" | "mode" | "other", detail?: unknown): void { this.rec("command", { kind, ...(detail === undefined ? {} : { detail }) }); }
  /** Take a snapshot now (used before a restore so the restore can be undone). */
  snapshotNow(): string | undefined { const t = this.snap?.take(); if (t) this.rec("snapshot", { tree: t }); return t; }
  get snapshotter(): Snapshotter | undefined { return this.snap; }
  get permissionMode(): Mode { return this.o.mode; }
  /** Change the permission mode between turns. Recorded, so a trace shows when and by whom the rules changed. */
  setMode(mode: Mode): void {
    if (this.busy) throw new Error("cannot change the mode while a turn is running");
    this.o.mode = mode; this.ctx.mode = mode; this.recordCommand("mode", { mode });
  }

  get providerId(): string { return this.o.provider ?? "anthropic"; }
  get modelId(): string { return this.o.model ?? "claude-haiku-5-5"; }
  get thinkingLevel(): NonNullable<SessionOptions["thinking"]> { return this.o.thinking ?? "off"; }
  /** Change provider and model between turns. Recorded, so a trace shows which model answered which turn (each llm.start also names its model). */
  setModel(provider: string, model: string): void {
    if (this.busy) throw new Error("cannot change the model while a turn is running");
    this.o.provider = provider; this.o.model = model; this.recordCommand("model", { provider, model });
  }
  setThinking(level: NonNullable<SessionOptions["thinking"]>): void {
    if (this.busy) throw new Error("cannot change the effort while a turn is running");
    this.o.thinking = level; this.recordCommand("model", { thinking: level });
  }

  /** Interrupt the running turn: abort the model call, kill running commands, drop queued input. */
  interrupt(): void { if (!this.busy) return; this.queueBuf = []; this.steerBuf = []; this.abort.abort(); }
  /** Inject input into the running turn, before its next model call. Idle: same as send(). */
  steer(input: string): void { if (this.busy) this.steerBuf.push(input); else void this.send(input); }
  get isBusy(): boolean { return this.busy; }
  get pendingQueue(): readonly string[] { return this.queueBuf; }

  /** Typed input while busy is queued (agreed default); it runs after the current turn ends. */
  async send(input: string): Promise<TurnResult> {
    if (this.busy) { this.queueBuf.push(input); return { status: "done", text: "", costUsd: 0, modelCalls: 0, toolCalls: 0, turnId: "queued", message: "queued" }; }
    let res = await this.runTurn(input);
    while (this.queueBuf.length && res.status !== "interrupted") res = await this.runTurn(this.queueBuf.shift()!);
    return res;
  }

  // ---------------------------------------------------------------------------------------- records
  private rec(type: string, data: Record<string, unknown>, ids: { turnId?: string; spanId?: string } = {}): Envelope {
    const env = this.writer.append(type, data, ids);
    this.o.onEvent?.({ kind: "record", record: env });
    return env;
  }
  private blobOf(m: Message): string {
    let h = this.msgHash.get(m); if (!h) { h = this.writer.blob(m); this.msgHash.set(m, h); } return h;
  }

  private repairAfterCrash(records: Envelope[]): void {
    const open = new Map<string, Envelope>(); const ended = new Set<string>();
    let openLlm: Envelope | undefined, openTurn: Envelope | undefined;
    for (const r of records) {
      if (r.type === "tool.start") open.set((r.data as { callId: string }).callId, r);
      else if (r.type === "tool.end") ended.add((r.data as { callId: string }).callId);
      else if (r.type === "llm.start") openLlm = r; else if (r.type === "llm.end" || r.type === "llm.error") openLlm = undefined;
      else if (r.type === "turn.start") openTurn = r; else if (r.type === "turn.end") openTurn = undefined;
    }
    const turnId = openTurn?.turn_id ?? records.at(-1)?.turn_id;
    if (openLlm) this.rec("llm.error", { class: "network", message: "interrupted: the previous run ended during this model call", willRetry: false }, { ...(turnId ? { turnId } : {}), ...(openLlm.span_id ? { spanId: openLlm.span_id } : {}) });
    // Every tool call in the conversation needs a result message, or the next model request is invalid.
    const answered = new Set(this.messages.filter((m): m is ToolResultMessage => m.role === "toolResult").map((m) => m.toolCallId));
    for (const m of this.messages) {
      if (m.role !== "assistant") continue;
      for (const c of m.content) if (c.type === "toolCall" && !answered.has(c.id)) {
        const started = open.has(c.id);
        this.finishCall(c, turnId, { content: [{ type: "text", text: `[interrupted: the previous run ended ${started ? "while this call was running; its outcome is unknown" : "before this call ran"}. It was not re-run. Check the current state before relying on it.]` }], isError: true },
          { error: "interrupted, outcome unknown", durationMs: 0, skipStart: started || ended.has(c.id) });
        answered.add(c.id);
      }
    }
    if (openTurn) this.rec("turn.end", { status: "interrupted", stopReason: "crash", message: "the previous run ended before this turn finished" }, { ...(turnId ? { turnId } : {}) });
  }

  // ---------------------------------------------------------------------------------------- the turn
  private async runTurn(input: string): Promise<TurnResult> {
    this.busy = true;
    this.abort = new AbortController(); this.ctx.signal = this.abort.signal;
    this.approvalWaitMs = 0; this.lastSeen = { key: "", count: 0 };
    const turnId = newId();
    const t0 = performance.now();
    const costAtStart = this.costUsd;
    let modelCalls = 0, toolCalls = 0, finalText = "";
    let status: TurnResult["status"] = "done", message: string | undefined, stopReason = "stop";
    try {
      this.syncContext(turnId);
      const user: UserMessage = { role: "user", content: input, timestamp: this.now() };
      this.messages.push(user);
      const before = this.snap?.take();
      this.rec("turn.start", { input, messageRef: this.blobOf(user) }, { turnId });
      if (before) this.rec("snapshot", { tree: before }, { turnId });
      else if (this.snap) this.rec("diagnostic", { level: "warn", code: "snapshot-skipped", message: `no workspace snapshot at the start of this turn: ${this.snap.lastError ?? "unknown reason"}` }, { turnId });

      for (;;) {
        if (this.abort.signal.aborted) { status = "interrupted"; stopReason = "interrupt"; break; }
        const limitMsg = this.limitHit(t0);
        if (limitMsg) { status = "limit"; message = limitMsg; stopReason = "limit"; this.notice(limitMsg, "limit", turnId); break; }
        while (this.steerBuf.length) {
          const s = this.steerBuf.shift()!;
          const um: UserMessage = { role: "user", content: s, timestamp: this.now() };
          this.messages.push(um);
          this.rec("command", { kind: "other", detail: { steer: s, messageRef: this.blobOf(um) } }, { turnId });
        }
        const r = await this.callModel(turnId);
        modelCalls++;
        if (r.kind === "aborted") { status = "interrupted"; stopReason = "interrupt"; break; }
        if (r.kind === "failed") { status = "error"; message = r.message; stopReason = "error"; break; }
        const msg = r.message;
        this.messages.push(msg);
        finalText = textOf(msg) || finalText;
        let calls = msg.content.filter((b): b is ToolCall => b.type === "toolCall");
        if (msg.stopReason === "length") {
          // Output hit the token cap: a tool call in it may be cut mid-argument. Never run those.
          if (calls.length) {
            for (const c of calls) this.finishCall(c, turnId, { content: [{ type: "text", text: "[not run: your reply was cut off at the output token limit, so this call may be incomplete. Retry with smaller steps, for example write a file in parts.]" }], isError: true }, { error: "not run: output truncated", durationMs: 0, skipStart: true });
            this.notice(`The model's reply hit the output limit; ${calls.length} tool call(s) were dropped, not run.`, "output-truncated", turnId);
            calls = [];
            continue;
          }
          this.notice("The model's reply hit the output limit and was cut off.", "output-truncated", turnId);
        }
        if (!calls.length) {
          if (this.steerBuf.length) continue;
          stopReason = msg.stopReason; break;
        }
        toolCalls += calls.length;
        const verdict = await this.runTools(calls, turnId);
        if (verdict === "interrupted") { status = "interrupted"; stopReason = "interrupt"; break; }
        if (verdict) { status = "error"; message = verdict.stop; stopReason = "repeat-failure"; this.notice(verdict.stop, "repeated-failure", turnId); break; }
      }
    } catch (e) {
      status = "error"; message = `internal error: ${(e as Error).message}`; stopReason = "internal";
      this.rec("diagnostic", { level: "error", code: "internal", message: (e as Error).stack ?? String(e) }, { turnId });
    } finally {
      await this.closeOpenCalls(turnId);
      const after = this.snap?.take();
      if (after) this.rec("snapshot", { tree: after }, { turnId });
      else if (this.snap) this.rec("diagnostic", { level: "warn", code: "snapshot-skipped", message: `no workspace snapshot at the end of this turn: ${this.snap.lastError ?? "unknown reason"}` }, { turnId });
      this.rec("turn.end", { status, stopReason, ...(message ? { message } : {}), ...(after ? { snapshotAfter: after } : {}) }, { turnId });
      this.busy = false;
    }
    void t0;
    return { status, ...(message ? { message } : {}), text: finalText, costUsd: this.costUsd - costAtStart, modelCalls, toolCalls, turnId };
  }

  private limitHit(t0: number): string | undefined {
    if (this.costUsd >= this.limits.maxCostUsd) return `Stopped: the session reached its cost limit ($${this.limits.maxCostUsd.toFixed(2)}; spent $${this.costUsd.toFixed(4)}).`;
    const elapsed = performance.now() - t0 - this.approvalWaitMs;
    if (elapsed >= this.limits.maxTurnMs) return `Stopped: the turn reached its time limit (${Math.round(this.limits.maxTurnMs / 1000)}s, not counting approval waits).`;
    const w = this.o.contextWindow;
    if (w && this.lastUsageTokens > w * 0.9) return `Stopped: the context is ${Math.round((this.lastUsageTokens / w) * 100)}% full (${this.lastUsageTokens} of ${w} tokens). Compaction is not implemented yet; start a new session.`;
    return undefined;
  }

  private notice(text: string, why: string, turnId: string): void { this.rec("notice", { text, why }, { turnId }); }

  private syncContext(turnId: string): PromptSection[] {
    const sections = [coreSection(), environmentSection({ cwd: this.cwd, mode: this.o.mode, date: new Date(this.now()).toISOString().slice(0, 10), platform: platform(), sandbox: this.ctx.sandboxAvailable }), ...loadAgentsMd(this.cwd, this.o.dataDir, this.o.home), ...(this.o.extraSections ?? [])];
    this.system = buildSystem(sections);
    const toolsJson = JSON.stringify(toolSpecs(this.tools));
    const h = sha(this.system + toolsJson);
    if (h !== this.lastContextHash) {
      this.lastContextHash = h;
      this.rec("context.set", {
        systemRef: this.writer.blob(this.system), toolsRef: this.writer.blob(toolsJson), extensions: this.o.extensions?.mcp ?? [], skills: this.o.extensions?.skills ?? [], learnings: [],
        sections: sections.map((s) => ({ id: s.id, hash: hashText(s.text), ...(s.truncated ? { truncated: true } : {}) })),
      }, { turnId });
    }
    return sections;
  }
  private system = "";

  // ---------------------------------------------------------------------------------------- model call
  private async callModel(turnId: string): Promise<{ kind: "ok"; message: AssistantMessage } | { kind: "failed"; message: string } | { kind: "aborted" }> {
    const specs = toolSpecs(this.tools);
    const provider = this.o.provider ?? "anthropic", model = this.o.model ?? "claude-haiku-5-5";
    let lastErr = "";
    for (let attempt = 1; attempt <= this.limits.maxAttempts; attempt++) {
      const spanId = newId();
      const partRefs = this.messages.map((m) => this.blobOf(m));
      const requestHash = sha(this.system + JSON.stringify(specs) + partRefs.join(","));
      this.rec("llm.start", { provider, model, params: { maxTokens: this.limits.maxTokens, thinking: this.o.thinking ?? "off" }, partRefs, requestHash, attempt, purpose: "main" }, { turnId, spanId });
      const t = performance.now(); let ttft: number | undefined;
      const first = () => { ttft ??= performance.now() - t; };
      let msg: AssistantMessage;
      try {
        msg = await this.o.transport.call({ provider, model, system: this.system, messages: this.messages, tools: specs, maxTokens: this.limits.maxTokens, signal: this.abort.signal, thinking: this.o.thinking ?? "off" }, {
          onText: (d) => { first(); this.o.onEvent?.({ kind: "delta", type: "text", delta: d }); },
          onThinking: (d) => { first(); this.o.onEvent?.({ kind: "delta", type: "thinking", delta: d }); },
          onToolArgs: (d) => { first(); this.o.onEvent?.({ kind: "delta", type: "toolcall", delta: d }); },
        });
      } catch (e) { msg = { role: "assistant", content: [], api: "anthropic-messages", provider, model, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "error", errorMessage: (e as Error).message, timestamp: this.now() } as AssistantMessage; }
      const durationMs = performance.now() - t;
      this.costUsd += msg.usage?.cost?.total ?? 0;
      if (msg.stopReason === "aborted") {
        this.rec("llm.end", { servedModel: msg.responseModel ?? msg.model, outputRefs: [this.blobOf(msg)], finishReason: "aborted", usage: usageOf(msg), cost: costOf(msg), durationMs }, { turnId, spanId });
        return { kind: "aborted" };
      }
      if (msg.stopReason === "error") {
        lastErr = msg.errorMessage ?? "unknown error";
        const c = classifyError(lastErr);
        const willRetry = c.retry && attempt < this.limits.maxAttempts && !this.abort.signal.aborted;
        const delay = willRetry ? backoff(attempt) : undefined;
        this.rec("llm.error", { class: c.cls, ...(c.status ? { status: c.status } : {}), message: lastErr.slice(0, 2000), ...(delay !== undefined ? { retryDelayMs: delay } : {}), ...(msg.content.length ? { partialRef: this.blobOf(msg) } : {}), willRetry }, { turnId, spanId });
        if (!willRetry) return { kind: "failed", message: `Model call failed (${c.cls}${c.status ? " " + c.status : ""}): ${lastErr.slice(0, 500)}` };
        await this.sleep(delay!);
        continue;
      }
      this.lastUsageTokens = msg.usage.input + msg.usage.cacheRead + msg.usage.cacheWrite + msg.usage.output;
      this.rec("llm.end", { servedModel: msg.responseModel ?? msg.model, ...(msg.responseId ? { responseId: msg.responseId } : {}), outputRefs: [this.blobOf(msg)], finishReason: msg.stopReason, usage: usageOf(msg), cost: costOf(msg), ...(ttft !== undefined ? { ttftMs: ttft } : {}), durationMs }, { turnId, spanId });
      return { kind: "ok", message: msg };
    }
    return { kind: "failed", message: `Model call failed after ${this.limits.maxAttempts} attempts: ${lastErr.slice(0, 500)}` };
  }

  // ---------------------------------------------------------------------------------------- tools
  private policy(): PolicyConfig {
    return { mode: this.o.mode, cwd: this.ctx.shell.cwd, dataDir: this.o.dataDir, home: this.o.home, fetchAllow: this.o.fetchAllow ?? [], remembered: this.remembered };
  }

  private async runTools(calls: ToolCall[], turnId: string): Promise<"interrupted" | { stop: string } | undefined> {
    // Group consecutive read-only calls so they run in parallel; everything else runs alone, in order.
    const groups: ToolCall[][] = [];
    for (const c of calls) {
      const ro = this.tools.find((t) => t.name === c.name)?.readOnly ?? false;
      const last = groups.at(-1);
      if (ro && last && (this.tools.find((t) => t.name === last[0]!.name)?.readOnly ?? false)) last.push(c); else groups.push([c]);
    }
    let snapped = false;
    for (let gi = 0; gi < groups.length; gi++) {
      const group = groups[gi]!;
      if (this.abort.signal.aborted) { this.skipRemaining(groups.slice(gi).flat(), turnId); return "interrupted"; }
      if (!snapped && group.some((c) => { const t = this.tools.find((x) => x.name === c.name); return t && !t.readOnly; })) {
        snapped = true; const tree = this.snap?.take(); if (tree) this.rec("snapshot", { tree }, { turnId });
      }
      const prepared = await Promise.all(group.map((c) => this.prepare(c, turnId)));
      // tool.start for every call in the group before any runs, so a crash shows exactly what was in flight.
      // A call that is refused or invalid gets a start too, so every end has a start and a client can show it.
      for (const p of prepared) this.rec("tool.start", { callId: p.call.id, name: p.call.name, origin: p.tool?.origin ?? "builtin", args: p.call.arguments, readOnly: p.tool?.readOnly ?? false }, { turnId });
      const t0s = prepared.map(() => performance.now());
      const outs = await Promise.all(prepared.map(async (p, i) => {
        if (!p.run) return p.early!;
        t0s[i] = performance.now();
        try { return await p.tool!.run(p.args, this.ctx); }
        catch (e) { return { content: [{ type: "text" as const, text: `Tool failed: ${(e as Error).message}` }], isError: true } as ToolOutput; }
      }));
      for (let i = 0; i < prepared.length; i++) {
        const p = prepared[i]!;
        let out = outs[i]!;
        const key = `${p.call.name}:${sha(JSON.stringify(p.call.arguments))}`;
        let stop: string | undefined;
        if (out.isError) {
          this.lastSeen = this.lastSeen.key === key ? { key, count: this.lastSeen.count + 1 } : { key, count: 1 };
          if (this.lastSeen.count === this.limits.repeatWarn) {
            out = { ...out, content: [...out.content, { type: "text", text: `\n[This exact call has now failed ${this.lastSeen.count} times in a row with the same arguments. Change your approach instead of repeating it.]` }] };
            this.notice(`The same ${p.call.name} call failed ${this.lastSeen.count} times in a row; the model was warned.`, "repeated-failure-warning", turnId);
          }
          if (this.lastSeen.count >= this.limits.repeatStop) stop = `Stopped: the same ${p.call.name} call failed ${this.lastSeen.count} times in a row.`;
        } else this.lastSeen = { key: "", count: 0 };
        this.finishCall(p.call, turnId, out, { durationMs: performance.now() - t0s[i]!, skipStart: true, ...(out.isError ? { error: firstText(out) } : {}) });
        if (stop) { this.skipRemaining([...group.slice(i + 1), ...groups.slice(gi + 1).flat()], turnId); return { stop }; }
      }
      if (this.abort.signal.aborted) { this.skipRemaining(groups.slice(gi + 1).flat(), turnId); return "interrupted"; }
    }
    return undefined;
  }

  private skipRemaining(calls: ToolCall[], turnId: string): void {
    for (const c of calls) this.finishCall(c, turnId, { content: [{ type: "text", text: "[not run: the turn was interrupted or stopped before this call ran]" }], isError: true }, { error: "not run", durationMs: 0, skipStart: true });
  }

  private async prepare(call: ToolCall, turnId: string): Promise<{ call: ToolCall; tool?: ToolDef<any>; args?: unknown; run: boolean; early?: ToolOutput }> {
    const tool = this.tools.find((t) => t.name === call.name);
    const early = (text: string): { call: ToolCall; run: false; early: ToolOutput } => ({ call, run: false, early: { content: [{ type: "text", text }], isError: true } });
    if (!tool) return early(`Unknown tool "${call.name}". Available tools: ${this.tools.map((t) => t.name).join(", ")}.`);
    if (call.argumentsError) return early(`Your arguments for ${call.name} were not valid JSON: ${call.argumentsError}`);
    const parsed = tool.schema.safeParse(call.arguments);
    if (!parsed.success) return early(`Invalid arguments for ${call.name}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`);
    let access: Access;
    try { access = await tool.access(parsed.data, this.ctx); } catch (e) { return early(`Could not check ${call.name}: ${(e as Error).message}`); }
    const d = decide(tool.name, tool.effect, access, this.policy());
    const approved = await this.resolveDecision(call, tool, parsed.data, access, d, turnId);
    if (!approved.allow) return early(approved.text);
    return { call, tool, args: parsed.data, run: true };
  }

  private async resolveDecision(call: ToolCall, tool: ToolDef<any>, args: unknown, access: Access, d: Decision, turnId: string): Promise<{ allow: true } | { allow: false; text: string }> {
    const base = { callId: call.id, rule: d.rule };
    if (d.action === "allow") { this.rec("approval", { ...base, decision: "allow", decidedBy: d.rule === "full-mode" ? "mode" : "rule" }, { turnId }); return { allow: true }; }
    if (d.action === "deny") { this.rec("approval", { ...base, decision: "deny", decidedBy: "rule" }, { turnId }); return { allow: false, text: `Denied (${d.rule}): ${d.reason}.` }; }
    if (!this.o.approver) {
      this.rec("approval", { ...base, decision: "deny", decidedBy: "no-one-to-ask" }, { turnId });
      return { allow: false, text: `Denied: this needs approval (${d.reason}) and no one is available to ask. A run with nobody to ask cannot do this.` };
    }
    const w0 = performance.now();
    const reply = await this.o.approver({ sessionId: this.id, callId: call.id, tool: tool.name, summary: tool.summary(args), rule: d.rule, reason: d.reason, noCheckpoint: tool.effect === "exec" || (tool.origin ?? "builtin") !== "builtin" && !tool.readOnly, args });
    const waitMs = performance.now() - w0; this.approvalWaitMs += waitMs;
    this.rec("approval", { ...base, decision: reply.decision, decidedBy: "user", waitMs }, { turnId });
    if (reply.decision === "deny") return { allow: false, text: `The user declined this call (${d.rule}). Do not retry it; ask the user how to proceed or choose another approach.` };
    const key = d.rule === "untrusted-extension" && access.trust ? access.trust.key : rememberKey(tool.name, tool.effect, access);
    if (reply.remember === "session") this.sessionRemembered.add(key);
    else if (reply.remember === "project") { this.sessionRemembered.add(key); this.o.onRemember?.(key); }
    return { allow: true };
  }

  /** Record the end of a call and add its result message to the conversation. */
  private finishCall(call: ToolCall, turnId: string | undefined, out: ToolOutput, o: { error?: string; durationMs: number; skipStart?: boolean }): void {
    const ids = turnId ? { turnId } : {};
    if (!o.skipStart) this.rec("tool.start", { callId: call.id, name: call.name, origin: this.tools.find((x) => x.name === call.name)?.origin ?? "builtin", args: call.arguments }, ids);
    const result: ToolResultMessage = { role: "toolResult", toolCallId: call.id, toolName: call.name, content: out.content, isError: out.isError, timestamp: this.now(), durationMs: Math.round(o.durationMs) };
    this.messages.push(result);
    for (const fc of out.fileChanges ?? []) {
      this.rec("file.change", { path: relative(this.cwd, fc.path) || fc.path, op: fc.op, ...(fc.before !== undefined ? { beforeRef: this.writer.blob(fc.before) } : {}), ...(fc.after !== undefined ? { afterRef: this.writer.blob(fc.after) } : {}) }, ids);
    }
    const full = out.fullText ?? out.content.map((c) => (c.type === "text" ? c.text : `[image ${c.mimeType}]`)).join("\n");
    this.rec("tool.end", {
      callId: call.id, ...(o.error ? { error: o.error.slice(0, 500) } : {}), truncated: !!out.truncated,
      resultRef: this.writer.blob(full), renderedRef: this.blobOf(result), ...(out.exitCode !== undefined ? { exitCode: out.exitCode } : {}), durationMs: Math.round(o.durationMs),
    }, ids);
  }

  /** Safety net at turn end: any assistant tool call without a result gets one, so the conversation stays valid. */
  private async closeOpenCalls(turnId: string): Promise<void> {
    const answered = new Set(this.messages.filter((m): m is ToolResultMessage => m.role === "toolResult").map((m) => m.toolCallId));
    for (const m of this.messages) if (m.role === "assistant") for (const c of m.content) if (c.type === "toolCall" && !answered.has(c.id)) {
      this.finishCall(c, turnId, { content: [{ type: "text", text: "[not run: the turn ended before this call ran]" }], isError: true }, { error: "not run", durationMs: 0, skipStart: true });
      answered.add(c.id);
    }
    await this.ctx.shells.killAll();
  }
}

function firstText(o: ToolOutput): string { const t = o.content.find((c) => c.type === "text"); return t && t.type === "text" ? t.text.split("\n")[0]!.slice(0, 300) : "error"; }
function usageOf(m: AssistantMessage) { const u = m.usage; return { input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite, ...(u.reasoning !== undefined ? { reasoning: u.reasoning } : {}), raw: u }; }
function costOf(m: AssistantMessage) { return { total: m.usage.cost.total, priceVersion: PRICE_VERSION, fromProvider: m.usage.cost.totalFromProvider ?? false }; }
/** Exponential backoff with a cap; jitter is left out so traces and tests are deterministic. */
export const backoff = (attempt: number) => Math.min(500 * 2 ** (attempt - 1), 8000);
function gitInfo(cwd: string) {
  try {
    const run = (a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return { commit: run(["rev-parse", "HEAD"]), branch: run(["rev-parse", "--abbrev-ref", "HEAD"]), dirty: run(["status", "--porcelain"]) !== "" };
  } catch { return undefined; }
}
