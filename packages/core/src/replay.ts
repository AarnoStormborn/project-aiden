// Rebuild a conversation from a trace (spec 02 §6, replay levels R1-R2) and re-run it against a recorded transport.
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { Envelope } from "@aiden/protocol";
import type { BlobStore } from "./store.ts";
import { ScriptedTransport } from "./transport.ts";

export interface Rebuilt { messages: Message[]; systemRef?: string; toolsRef?: string; llmOutputs: AssistantMessage[] }

/** Conversation exactly as the model saw it, rebuilt from the records (after secret redaction). */
export function rebuild(records: Envelope[], blobs: BlobStore): Rebuilt {
  const messages: Message[] = []; const llmOutputs: AssistantMessage[] = [];
  let systemRef: string | undefined, toolsRef: string | undefined;
  for (const r of records) {
    const d = r.data as Record<string, unknown>;
    if (r.type === "turn.start" && typeof d.messageRef === "string") messages.push(blobs.getJson<Message>(d.messageRef));
    else if (r.type === "llm.end" && Array.isArray(d.outputRefs) && d.finishReason !== "aborted") { const m = blobs.getJson<AssistantMessage>(d.outputRefs[0] as string); messages.push(m); llmOutputs.push(m); }
    else if (r.type === "tool.end" && typeof d.renderedRef === "string") messages.push(blobs.getJson<Message>(d.renderedRef));
    else if (r.type === "command" && (d.detail as { messageRef?: string } | undefined)?.messageRef) messages.push(blobs.getJson<Message>((d.detail as { messageRef: string }).messageRef));
    else if (r.type === "context.set") { systemRef = d.systemRef as string; toolsRef = d.toolsRef as string; }
  }
  return { messages, ...(systemRef ? { systemRef } : {}), ...(toolsRef ? { toolsRef } : {}), llmOutputs };
}

/** A transport that replays what the model said in a recorded session: same words, same tool calls. */
export function recordedTransport(records: Envelope[], blobs: BlobStore): ScriptedTransport {
  return new ScriptedTransport(rebuild(records, blobs).llmOutputs);
}

/** The inputs of each user turn, in order. */
export function turnInputs(records: Envelope[]): string[] {
  return records.filter((r) => r.type === "turn.start").map((r) => (r.data as { input: string }).input);
}
