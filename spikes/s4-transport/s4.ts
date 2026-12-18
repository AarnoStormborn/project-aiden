// Prototype S4: can pi-ai give us a complete trace? (spec 01 §10)
// Runs pi-ai against a local fake server that replays conformance/sse/*.sse, so it needs no keys and
// costs nothing. Throwaway code: the findings go in docs/v2/report/log, the code is not reused.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { createModels, createProvider, type Context, type Model } from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";

const sse = (f: string) => readFileSync(new URL(`../../conformance/sse/${f}`, import.meta.url), "utf8");
const FIX = { anthropic: sse("anthropic_messages.sse"), openai: sse("openai_completions.sse") };

type Scenario = "ok" | "retry-after-529" | "cut-mid-toolcall" | "http-400";
let scenario: Scenario = "ok";
let hits = 0;
let lastBody: unknown;

const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    hits++;
    try { lastBody = JSON.parse(body); } catch { lastBody = body; }
    const kind = req.url?.includes("messages") ? "anthropic" : "openai";
    const stream = FIX[kind];
    if (scenario === "http-400") { res.writeHead(400, { "content-type": "application/json" }); res.end('{"error":{"message":"bad request"}}'); return; }
    if (scenario === "retry-after-529" && hits === 1) { res.writeHead(kind === "anthropic" ? 529 : 503, { "retry-after": "0" }); res.end('{"error":{"message":"overloaded"}}'); return; }
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (scenario === "cut-mid-toolcall") {
      // Stop partway through the tool call's JSON arguments, then drop the connection.
      const at = stream.indexOf(kind === "anthropic" ? '"\\"docs/BRIEF.md' : '\\"TODO');
      res.write(stream.slice(0, at > 0 ? at : Math.floor(stream.length * 0.7)));
      setTimeout(() => res.socket?.destroy(), 20);
      return;
    }
    res.end(stream);
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as { port: number }).port;
const base = `http://127.0.0.1:${port}`;

const mk = <A extends "anthropic-messages" | "openai-completions">(api: A, provider: string, id: string): Model<A> => ({
  id, name: id, api, provider, baseUrl: api === "anthropic-messages" ? base : `${base}/v1`,
  reasoning: true, input: ["text"], cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  contextWindow: 200000, maxTokens: 8000,
}) as Model<A>;

const anth = mk("anthropic-messages", "fake-anthropic", "claude-sonnet-4-6");
const oai = mk("openai-completions", "fake-openai", "gpt-fake");
const auth = { apiKey: { name: "fake", resolve: async () => ({ auth: { apiKey: "test-key" } }) } } as never;
const models = createModels();
models.setProvider(createProvider({ id: "fake-anthropic", name: "fake", baseUrl: base, auth, models: [anth], api: anthropicMessagesApi() }));
models.setProvider(createProvider({ id: "fake-openai", name: "fake", baseUrl: `${base}/v1`, auth, models: [oai], api: openAICompletionsApi() }));

const context: Context = {
  systemPrompt: "You are a test.",
  messages: [{ role: "user", content: "look at the repo", timestamp: Date.now() }],
  tools: [{ name: "read", description: "read a file", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } } as never],
};

const rows: Record<string, unknown>[] = [];
for (const [label, model] of [["anthropic", anth], ["openai", oai]] as const) {
  for (const s of ["ok", "retry-after-529", "cut-mid-toolcall", "http-400"] as Scenario[]) {
    scenario = s; hits = 0; lastBody = undefined;
    const responses: number[] = []; const payloads: unknown[] = []; let providerEvents = 0;
    const t0 = Date.now();
    const stream = models.stream(model as never, context, {
      maxRetries: 2,
      onResponse: (r) => { responses.push(r.status); },
      onPayload: (p) => { payloads.push(p); return undefined; },
      onProviderStreamEvent: () => { providerEvents++; },
    });
    let events = 0; for await (const _ of stream) events++;
    const m = await stream.result();
    const blocks = m.content.map((b: { type: string }) => b.type);
    const sig = m.content.find((b: { type: string }) => b.type === "thinking") as { thinkingSignature?: string } | undefined;
    const call = m.content.find((b: { type: string }) => b.type === "toolCall") as { arguments?: unknown } | undefined;
    rows.push({
      api: label, scenario: s, httpRequestsSeenByServer: hits, onResponseStatuses: responses.join(",") || "none",
      onPayloadCalls: payloads.length, providerEvents, normalisedEvents: events, ms: Date.now() - t0,
      stopReason: m.stopReason, errorMessage: (m as { errorMessage?: string }).errorMessage?.slice(0, 60),
      blocks: blocks.join("+"), thinkingSignature: sig?.thinkingSignature, toolArgs: JSON.stringify(call?.arguments),
      usage: m.usage ? { input: m.usage.input, output: m.usage.output, cacheRead: m.usage.cacheRead, cacheWrite: m.usage.cacheWrite, reasoning: m.usage.reasoning, total: m.usage.totalTokens, cost: Number(m.usage.cost.total.toFixed(6)), fromProvider: m.usage.cost.totalFromProvider } : undefined,
      requestBodyKeys: typeof lastBody === "object" && lastBody ? Object.keys(lastBody as object).join(",") : String(lastBody).slice(0, 30),
    });
  }
}
server.close();
console.log(JSON.stringify(rows, null, 1));
