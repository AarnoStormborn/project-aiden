// Model transport: one normalised call that returns the final assistant message (spec 01 §9).
// Retries are done by the loop, not by pi-ai (maxRetries 0), so every HTTP attempt is its own
// llm.start / llm.error pair in the trace. S4 showed pi-ai's onPayload fires once per request.
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";

export interface ToolSpec { name: string; description: string; parameters: object }
export interface ModelRequest {
  provider: string; model: string; system: string; messages: Message[]; tools: ToolSpec[];
  maxTokens: number; signal?: AbortSignal;
  /** Reasoning effort; "off" sends no reasoning request. */
  thinking?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
}
export interface StreamHooks { onText?(d: string): void; onThinking?(d: string): void; onToolArgs?(d: string): void }
export interface Transport {
  call(req: ModelRequest, hooks?: StreamHooks): Promise<AssistantMessage>;
}

export type ErrorClass = "rate_limit" | "overloaded" | "auth" | "bad_request" | "network" | "truncated" | "other";

/** Classify a failed assistant message (stopReason "error"). Retry only what can plausibly succeed. */
export function classifyError(msg: string): { cls: ErrorClass; status?: number; retry: boolean } {
  const m = /^\s*(\d{3})\b/.exec(msg);
  const status = m ? Number(m[1]) : undefined;
  if (status === 429) return { cls: "rate_limit", status, retry: true };
  if (status === 529 || status === 503 || status === 502 || status === 504 || (status !== undefined && status >= 500)) return { cls: "overloaded", status, retry: true };
  if (status === 401 || status === 403) return { cls: "auth", status, retry: false };
  if (status !== undefined && status >= 400) return { cls: "bad_request", status, retry: false };
  if (/terminated|ECONNRESET|socket|fetch failed|ETIMEDOUT|network|other side closed/i.test(msg)) return { cls: "network", retry: true };
  return { cls: "other", retry: false };
}

export function zeroUsage(): AssistantMessage["usage"] {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
}

// ---------------------------------------------------------------------------------------------
// pi-ai backed transport
// ---------------------------------------------------------------------------------------------
export interface PiTransportOptions {
  apiKey?: string; baseUrl?: string;
  /** Stored key for a provider (checked first). Without a stored key pi-ai falls back to the provider's environment variable. */
  keyFor?: (provider: string) => string | undefined;
  /** Where environment variables come from (tests inject one; default is process.env). */
  env?: Record<string, string | undefined>;
}
type Catalog = ReturnType<typeof import("@earendil-works/pi-ai/providers/all").builtinModels>;
const cleanEnv = (env: Record<string, string | undefined>): Record<string, string> => Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => typeof e[1] === "string"));

/** One catalog per environment, built lazily because importing every provider is not free. */
export async function loadCatalog(env: Record<string, string | undefined> = process.env): Promise<Catalog> {
  const { builtinModels } = await import("@earendil-works/pi-ai/providers/all");
  const { defaultProviderAuthContext } = await import("@earendil-works/pi-ai");
  const base = (defaultProviderAuthContext as unknown as () => { fileExists(p: string): Promise<boolean> })();
  return builtinModels({ authContext: { env: async (n: string) => env[n], fileExists: (p: string) => base.fileExists(p) } } as never);
}

export class PiTransport implements Transport {
  private models: Catalog | undefined;
  private opts: PiTransportOptions;
  constructor(opts: PiTransportOptions = {}) { this.opts = opts; }
  async call(req: ModelRequest, hooks: StreamHooks = {}): Promise<AssistantMessage> {
    if (!this.models) this.models = await loadCatalog(this.opts.env);
    const found = this.models.getModel(req.provider as never, req.model as never);
    if (!found) throw new Error(`unknown model ${req.provider}/${req.model}`);
    const model = this.opts.baseUrl ? { ...found, baseUrl: this.opts.baseUrl } : found;
    const stored = this.opts.apiKey ?? this.opts.keyFor?.(req.provider);
    // A missing key is reported before any request, naming the provider, so the person is told where to add it.
    if (!stored && !this.opts.baseUrl && this.opts.keyFor && !(await this.models.checkAuth(req.provider))) return errorReply(`401 No API key for ${req.provider}. Add one in Settings, or set its environment variable before starting Aiden.`);
    const level = req.thinking ?? "off";
    const stream = this.models.streamSimple(model as never, { systemPrompt: req.system, messages: req.messages, tools: req.tools as never }, {
      maxTokens: req.maxTokens, maxRetries: 0, ...(level !== "off" ? { reasoning: level } : {}), ...(req.signal ? { signal: req.signal } : {}), ...(stored ? { apiKey: stored } : {}),
      ...(this.opts.env ? { env: cleanEnv(this.opts.env) } : {}),
    } as never);
    for await (const e of stream as AsyncIterable<{ type: string; delta?: string }>) {
      if (e.type === "text_delta") hooks.onText?.(e.delta ?? "");
      else if (e.type === "thinking_delta") hooks.onThinking?.(e.delta ?? "");
      else if (e.type === "toolcall_delta") hooks.onToolArgs?.(e.delta ?? "");
    }
    return await (stream as { result(): Promise<AssistantMessage> }).result();
  }
}

export interface ModelInfo { id: string; name?: string; provider: string; contextWindow?: number; reasoning?: boolean; /** Effort levels the model accepts; absent when it does not reason. */ thinkingLevels?: string[]; inputPerMTok?: number; outputPerMTok?: number }
/** pi-ai marks an unsupported level null in a model's thinkingLevelMap and leaves the rest to provider defaults. Without a map we offer only the common four (a guess: xhigh and max exist only where a map says so). */
export function thinkingLevelsOf(m: { reasoning?: boolean; thinkingLevelMap?: Record<string, string | null> }): string[] | undefined {
  if (!m.reasoning) return undefined;
  const map = m.thinkingLevelMap; const base = map ? ["off", "minimal", "low", "medium", "high", "xhigh", "max"] : ["off", "low", "medium", "high"];
  const out = base.filter((l) => map?.[l] !== null && !(l === "minimal" && map?.[l] === undefined));
  return out.length ? out : ["off"];
}
/** Models the catalog knows for a provider, for pickers. Cost is dollars per million tokens as the catalog states it. */
export async function listModels(provider = "anthropic", env?: Record<string, string | undefined>): Promise<ModelInfo[]> {
  const all = await loadCatalog(env);
  return all.getModels(provider).map((m) => {
    const x = m as unknown as { name?: string; contextWindow?: number; reasoning?: boolean; thinkingLevelMap?: Record<string, string | null>; cost?: { input?: number; output?: number } };
    const levels = thinkingLevelsOf(x);
    return { id: m.id, provider: m.provider, ...(x.name ? { name: x.name } : {}), ...(typeof x.contextWindow === "number" ? { contextWindow: x.contextWindow } : {}), ...(typeof x.reasoning === "boolean" ? { reasoning: x.reasoning } : {}), ...(levels ? { thinkingLevels: levels } : {}),
      ...(typeof x.cost?.input === "number" ? { inputPerMTok: x.cost.input } : {}), ...(typeof x.cost?.output === "number" ? { outputPerMTok: x.cost.output } : {}) };
  });
}

export interface ProviderInfo { id: string; name: string; models: number; source: "stored" | "env" | "none"; hint?: string }
/** Every provider that takes an API key, with where its key comes from. Providers that only offer a subscription sign-in are left out (not built yet). */
export async function listProviders(keys: { hint(p: string): string | undefined; get(p: string): string | undefined }, env?: Record<string, string | undefined>): Promise<ProviderInfo[]> {
  const all = await loadCatalog(env);
  const out: ProviderInfo[] = [];
  for (const p of all.getProviders()) {
    const auth = p.auth as { apiKey?: unknown } | undefined; const n = all.getModels(p.id).length;
    if (!auth?.apiKey || n === 0) continue;
    const stored = keys.get(p.id) !== undefined;
    const source: ProviderInfo["source"] = stored ? "stored" : (await all.checkAuth(p.id).catch(() => undefined)) ? "env" : "none";
    out.push({ id: p.id, name: p.name, models: n, source, ...(stored ? { hint: keys.hint(p.id) ?? "" } : {}) });
  }
  const known: Record<string, number> = { anthropic: 0, openai: 1, google: 2, openrouter: 3 };
  const rank = (p: ProviderInfo) => (p.source !== "none" ? 0 : 10) + (known[p.id] ?? 5);
  return out.sort((a, b) => (rank(a) - rank(b)) || a.name.localeCompare(b.name));
}

/** Used when no key is configured: the loop records a clear, non-retryable auth error instead of a crash. */
export class NoKeyTransport implements Transport {
  async call(): Promise<AssistantMessage> { return errorReply("401 No API key is configured. Add one in Settings (or set ANTHROPIC_API_KEY before starting Aiden)."); }
}

// ---------------------------------------------------------------------------------------------
// Scripted transport for tests and replay: each call consumes the next scripted reply.
// A reply is an AssistantMessage, a function of the request, or an Error to throw.
// ---------------------------------------------------------------------------------------------
export type ScriptStep = AssistantMessage | ((req: ModelRequest) => AssistantMessage | Promise<AssistantMessage>);

export class ScriptedTransport implements Transport {
  readonly requests: ModelRequest[] = [];
  private i = 0;
  private steps: ScriptStep[];
  private opts: { onExhausted?: "throw" | "stop" };
  constructor(steps: ScriptStep[], opts: { onExhausted?: "throw" | "stop" } = {}) { this.steps = steps; this.opts = opts; }
  get remaining(): number { return this.steps.length - this.i; }
  async call(req: ModelRequest, hooks: StreamHooks = {}): Promise<AssistantMessage> {
    this.requests.push({ ...req, messages: [...req.messages] });
    if (req.signal?.aborted) return { ...textReply("", "aborted"), stopReason: "aborted" };
    const step = this.steps[this.i++];
    if (!step) {
      if (this.opts.onExhausted === "stop") return textReply("(script exhausted)");
      throw new Error("scripted transport exhausted: the loop made more model calls than the test scripted");
    }
    const msg = typeof step === "function" ? await step(req) : step;
    for (const b of msg.content) {
      if (b.type === "text") hooks.onText?.(b.text);
      else if (b.type === "thinking") hooks.onThinking?.(b.thinking);
      else if (b.type === "toolCall") hooks.onToolArgs?.(JSON.stringify(b.arguments));
    }
    return msg;
  }
}

// Builders used by tests, scripted benchmarks and the recorded-trace replay.
const base = { api: "anthropic-messages", provider: "anthropic", model: "scripted" } as const;
export function textReply(text: string, stopReason: AssistantMessage["stopReason"] = "stop", usage = zeroUsage()): AssistantMessage {
  return { role: "assistant", content: [{ type: "text", text }], ...base, usage, stopReason, timestamp: Date.now() } as AssistantMessage;
}
export function toolReply(calls: { id?: string; name: string; arguments: Record<string, unknown> }[], text = "", usage = zeroUsage()): AssistantMessage {
  const content: AssistantMessage["content"] = [];
  if (text) content.push({ type: "text", text });
  calls.forEach((c, i) => content.push({ type: "toolCall", id: c.id ?? `call_${i}_${Math.random().toString(36).slice(2, 8)}`, name: c.name, arguments: c.arguments as never }));
  return { role: "assistant", content, ...base, usage, stopReason: "toolUse", timestamp: Date.now() } as AssistantMessage;
}
export function errorReply(message: string, partial: AssistantMessage["content"] = []): AssistantMessage {
  return { role: "assistant", content: partial, ...base, usage: zeroUsage(), stopReason: "error", errorMessage: message, timestamp: Date.now() } as AssistantMessage;
}
export function withUsage(msg: AssistantMessage, u: { input?: number; output?: number; cost?: number }): AssistantMessage {
  const usage = zeroUsage();
  usage.input = u.input ?? 0; usage.output = u.output ?? 0; usage.totalTokens = usage.input + usage.output; usage.cost.total = u.cost ?? 0;
  return { ...msg, usage };
}
