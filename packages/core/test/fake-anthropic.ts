// A local server that speaks Anthropic's streaming Messages wire format, driven by a script. It lets tests
// exercise the real PiTransport and the CLI end to end with no network and no cost.
import { createServer, type Server } from "node:http";
import type { AssistantMessage } from "@earendil-works/pi-ai";

export interface FakeReply { text?: string; thinking?: string; calls?: { id: string; name: string; input: unknown }[]; input?: number; output?: number; cacheRead?: number; status?: number; stop?: string }
export interface Fake { url: string; requests: any[]; close(): Promise<void> }

const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

export function replyToSse(r: FakeReply, model = "claude-haiku-5-5"): string {
  let out = sse("message_start", { type: "message_start", message: { id: "msg_fake", type: "message", role: "assistant", model, usage: { input_tokens: r.input ?? 100, cache_read_input_tokens: r.cacheRead ?? 0, cache_creation_input_tokens: 0, output_tokens: 1 } } });
  let i = 0;
  if (r.thinking) { out += sse("content_block_start", { type: "content_block_start", index: i, content_block: { type: "thinking", thinking: "" } }) + sse("content_block_delta", { type: "content_block_delta", index: i, delta: { type: "thinking_delta", thinking: r.thinking } }) + sse("content_block_delta", { type: "content_block_delta", index: i, delta: { type: "signature_delta", signature: "sig" } }) + sse("content_block_stop", { type: "content_block_stop", index: i }); i++; }
  if (r.text) { out += sse("content_block_start", { type: "content_block_start", index: i, content_block: { type: "text", text: "" } }) + sse("content_block_delta", { type: "content_block_delta", index: i, delta: { type: "text_delta", text: r.text } }) + sse("content_block_stop", { type: "content_block_stop", index: i }); i++; }
  for (const c of r.calls ?? []) {
    const json = JSON.stringify(c.input); const mid = Math.floor(json.length / 2);
    out += sse("content_block_start", { type: "content_block_start", index: i, content_block: { type: "tool_use", id: c.id, name: c.name, input: {} } })
      + sse("content_block_delta", { type: "content_block_delta", index: i, delta: { type: "input_json_delta", partial_json: json.slice(0, mid) } })
      + sse("content_block_delta", { type: "content_block_delta", index: i, delta: { type: "input_json_delta", partial_json: json.slice(mid) } })
      + sse("content_block_stop", { type: "content_block_stop", index: i }); i++;
  }
  out += sse("message_delta", { type: "message_delta", delta: { stop_reason: r.stop ?? ((r.calls?.length ?? 0) > 0 ? "tool_use" : "end_turn") }, usage: { output_tokens: r.output ?? 20 } }) + sse("message_stop", { type: "message_stop" });
  return out;
}

/** `script` entries are consumed one per request; a function gets the parsed request body. */
export async function startFake(script: (FakeReply | ((body: any) => FakeReply))[]): Promise<Fake> {
  const requests: any[] = []; let n = 0;
  const server: Server = createServer((req, res) => {
    let body = ""; req.on("data", (c) => (body += c));
    req.on("end", () => {
      let parsed: any; try { parsed = JSON.parse(body); } catch { parsed = body; }
      requests.push(parsed);
      const step = script[n++];
      if (!step) { res.writeHead(500, { "content-type": "application/json" }); res.end('{"type":"error","error":{"type":"api_error","message":"fake server: script exhausted"}}'); return; }
      const r = typeof step === "function" ? step(parsed) : step;
      if (r.status) { res.writeHead(r.status, { "content-type": "application/json" }); res.end(JSON.stringify({ type: "error", error: { type: r.status === 529 ? "overloaded_error" : "api_error", message: "fake " + r.status } })); return; }
      res.writeHead(200, { "content-type": "text/event-stream" }); res.end(replyToSse(r, parsed?.model));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, requests, close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}
export type { AssistantMessage };
