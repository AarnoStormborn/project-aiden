// ATIF v1.8 export (Harbor's Agent Trajectory Interchange Format). ATIF is an export format only: the native
// trace is richer. One agent step per LLM inference, as the RFC recommends. Message contents are left out
// unless asked (spec 02 §8); benchmark runs ask for them because a judge audits passing trials.
import type { AssistantMessage, Message, ToolResultMessage } from "@earendil-works/pi-ai";
import type { Envelope } from "@aiden/protocol";
import type { BlobStore } from "./store.ts";

export const ATIF_VERSION = "ATIF-v1.8";
type Json = Record<string, unknown>;
export interface AtifOptions { includeMessages?: boolean; agentVersion?: string; sessionId?: string }

const OMITTED = "[omitted: export without message contents]";
const textOf = (c: unknown): string => typeof c === "string" ? c : Array.isArray(c) ? c.map((p: { type: string; text?: string }) => (p.type === "text" ? p.text ?? "" : `[${p.type}]`)).join("") : "";

export function toAtif(records: Envelope[], blobs: BlobStore, o: AtifOptions = {}): Json {
  const inc = o.includeMessages ?? false;
  const steps: Json[] = [];
  const results = new Map<string, ToolResultMessage>();
  for (const r of records) if (r.type === "tool.end") { const d = r.data as { callId: string; renderedRef?: string }; if (d.renderedRef) results.set(d.callId, blobs.getJson<ToolResultMessage>(d.renderedRef)); }
  const add = (s: Json) => { steps.push({ step_id: steps.length + 1, ...s }); };
  let model: string | undefined, toolDefs: unknown[] | undefined, sessionId = o.sessionId ?? records[0]?.session_id;
  let totals = { prompt: 0, completion: 0, cached: 0, cost: 0 };
  let attempts = 0;

  for (const r of records) {
    const d = r.data as Record<string, any>;
    switch (r.type) {
      case "context.set": {
        const sys = blobs.getText(d.systemRef);
        if (!steps.length || steps.at(-1)!.source !== "system") add({ timestamp: r.ts, source: "system", message: inc ? sys : OMITTED });
        const tools = JSON.parse(blobs.getText(d.toolsRef)) as { name: string; description: string; parameters: unknown }[];
        toolDefs = tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
        break;
      }
      case "turn.start": add({ timestamp: r.ts, source: "user", message: inc ? d.input : OMITTED }); break;
      case "command": if (d.detail?.steer) add({ timestamp: r.ts, source: "user", message: inc ? d.detail.steer : OMITTED, extra: { steer: true } }); break;
      case "notice": add({ timestamp: r.ts, source: "system", message: inc ? d.text : OMITTED, extra: { context_management: { type: "injection", boundary: "append" }, why: d.why } }); break;
      case "llm.error": attempts++; break;
      case "llm.end": {
        if (d.finishReason === "aborted") break;
        const m = blobs.getJson<AssistantMessage>(d.outputRefs[0]); model = d.servedModel ?? m.model;
        const calls = m.content.filter((b) => b.type === "toolCall") as Extract<AssistantMessage["content"][number], { type: "toolCall" }>[];
        const u = d.usage as { input: number; output: number; cacheRead: number; cacheWrite: number; reasoning?: number };
        const prompt = u.input + u.cacheRead + u.cacheWrite; // ATIF: prompt_tokens includes cached tokens
        totals.prompt += prompt; totals.completion += u.output; totals.cached += u.cacheRead; totals.cost += d.cost.total;
        const reasoning = m.content.filter((b) => b.type === "thinking").map((b) => (b as { thinking: string }).thinking).join("\n");
        add({
          timestamp: r.ts, source: "agent", model_name: model,
          message: inc ? textOf(m.content.filter((b) => b.type === "text")) : OMITTED,
          ...(reasoning && inc ? { reasoning_content: reasoning } : {}),
          ...(calls.length ? { tool_calls: calls.map((c) => ({ tool_call_id: c.id, function_name: c.name, arguments: inc ? c.arguments : {} })) } : {}),
          ...(calls.length ? { observation: { results: calls.map((c) => ({ source_call_id: c.id, content: inc ? textOf(results.get(c.id)?.content) : OMITTED, ...(results.get(c.id)?.isError ? { extra: { is_error: true } } : {}) })) } } : {}),
          metrics: { prompt_tokens: prompt, completion_tokens: u.output, cached_tokens: u.cacheRead, cost_usd: d.cost.total, extra: { cache_creation_input_tokens: u.cacheWrite, ...(u.reasoning !== undefined ? { reasoning_tokens: u.reasoning } : {}) } },
          llm_call_count: 1,
        });
        break;
      }
    }
  }
  return {
    schema_version: ATIF_VERSION, ...(sessionId ? { session_id: sessionId } : {}),
    agent: { name: "aiden", version: o.agentVersion ?? "0.0.0", ...(model ? { model_name: model } : {}), ...(toolDefs ? { tool_definitions: toolDefs } : {}) },
    steps,
    final_metrics: { total_prompt_tokens: totals.prompt, total_completion_tokens: totals.completion, total_cached_tokens: totals.cached, total_cost_usd: totals.cost, total_steps: steps.length, extra: { failed_model_attempts: attempts } },
    notes: inc ? undefined : "Message contents were left out of this export.",
  };
}

/** Structural validation against the RFC's rules (Harbor's own validator needs Python; this runs in tests). */
export function validateAtif(t: unknown): string[] {
  const errs: string[] = []; const e = (m: string) => errs.push(m);
  const root = t as Json;
  const allowedRoot = new Set(["schema_version", "session_id", "trajectory_id", "agent", "steps", "notes", "final_metrics", "continued_trajectory_ref", "extra", "subagent_trajectories"]);
  for (const k of Object.keys(root)) if (!allowedRoot.has(k) && root[k] !== undefined) e(`unknown root field ${k}`);
  if (!/^ATIF-v1\.\d+$/.test(String(root.schema_version))) e("schema_version must look like ATIF-v1.8");
  const agent = root.agent as Json | undefined;
  if (!agent || typeof agent.name !== "string" || typeof agent.version !== "string") e("agent.name and agent.version are required");
  const steps = root.steps as Json[] | undefined;
  if (!Array.isArray(steps) || !steps.length) { e("steps must be a non-empty array"); return errs; }
  const stepKeys = new Set(["step_id", "timestamp", "source", "model_name", "reasoning_effort", "message", "reasoning_content", "tool_calls", "observation", "metrics", "extra", "llm_call_count", "is_copied_context"]);
  const agentOnly = ["model_name", "reasoning_effort", "reasoning_content", "tool_calls", "metrics"];
  steps.forEach((s, i) => {
    const w = `step ${i + 1}`;
    if (s.step_id !== i + 1) e(`${w}: step_id must be ${i + 1}, got ${String(s.step_id)}`);
    if (!["system", "user", "agent"].includes(String(s.source))) e(`${w}: bad source`);
    if (s.message === undefined) e(`${w}: message is required`);
    for (const k of Object.keys(s)) if (!stepKeys.has(k)) e(`${w}: unknown field ${k}`);
    if (s.source !== "agent") for (const k of agentOnly) if (s[k] !== undefined) e(`${w}: ${k} is only allowed on agent steps`);
    const calls = (s.tool_calls as Json[] | undefined) ?? [];
    const ids = new Set<string>();
    for (const c of calls) {
      if (typeof c.tool_call_id !== "string" || typeof c.function_name !== "string" || typeof c.arguments !== "object" || c.arguments === null) e(`${w}: tool call needs tool_call_id, function_name, arguments`);
      if (ids.has(c.tool_call_id as string)) e(`${w}: duplicate tool_call_id`); ids.add(c.tool_call_id as string);
    }
    const res = ((s.observation as Json | undefined)?.results as Json[] | undefined) ?? [];
    for (const r of res) if (r.source_call_id !== undefined && !ids.has(r.source_call_id as string)) e(`${w}: observation refers to unknown tool_call_id ${String(r.source_call_id)}`);
    const m = s.metrics as Json | undefined;
    if (m?.cached_tokens !== undefined && m.prompt_tokens !== undefined && (m.cached_tokens as number) > (m.prompt_tokens as number)) e(`${w}: cached_tokens exceeds prompt_tokens`);
  });
  const fm = root.final_metrics as Json | undefined;
  if (fm?.total_prompt_tokens !== undefined) {
    const sum = steps.reduce((a, s) => a + (((s.metrics as Json | undefined)?.prompt_tokens as number | undefined) ?? 0), 0);
    if (sum !== fm.total_prompt_tokens) e(`final_metrics.total_prompt_tokens ${String(fm.total_prompt_tokens)} != sum of steps ${sum}`);
  }
  return errs;
}
export type { Message };
