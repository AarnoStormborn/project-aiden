import { describe, expect, test } from "vitest";
import { readRecords, toAtif, validateAtif, textReply, toolReply, withUsage } from "../src/index.ts";
import { makeEnv, makeSession } from "./helpers.ts";

async function run(includeMessages: boolean) {
  const env = makeEnv({ "a.txt": "x" });
  const { s } = makeSession(env, [withUsage(toolReply([{ id: "c1", name: "read", arguments: { path: "a.txt" } }, { id: "c2", name: "read", arguments: { path: "nope" } }], "reading"), { input: 100, output: 20, cost: 0.01 }), withUsage(textReply("done"), { input: 150, output: 5, cost: 0.02 })]);
  await s.send("look at a.txt");
  return toAtif(readRecords(s.writer.file), s.writer.blobs, { includeMessages }) as any;
}

describe("ATIF export", () => {
  test("a scripted run exports a trajectory that validates against the RFC rules", async () => {
    const t = await run(true); expect(validateAtif(t)).toEqual([]); expect(t.schema_version).toBe("ATIF-v1.8");
    expect(t.steps.map((s: any) => s.source)).toEqual(["system", "user", "agent", "agent"]); expect(t.steps.map((s: any) => s.step_id)).toEqual([1, 2, 3, 4]);
  });
  test("one agent step per LLM call, with tool calls, their observations and per-step metrics", async () => {
    const t = await run(true); const a = t.steps[2];
    expect(a.tool_calls.map((c: any) => c.tool_call_id)).toEqual(["c1", "c2"]); expect(a.observation.results.map((r: any) => r.source_call_id)).toEqual(["c1", "c2"]);
    expect(a.observation.results[0].content).toContain("x"); expect(a.observation.results[1].extra).toEqual({ is_error: true });
    expect(a.metrics).toMatchObject({ prompt_tokens: 100, completion_tokens: 20, cost_usd: 0.01 }); expect(a.llm_call_count).toBe(1);
  });
  test("final metrics add up across steps", async () => {
    const t = await run(true); expect(t.final_metrics).toMatchObject({ total_prompt_tokens: 250, total_completion_tokens: 25, total_cost_usd: 0.03, total_steps: 4 });
  });
  test("prompt tokens include cached tokens as the RFC defines them", async () => {
    const env = makeEnv(); const u = textReply("ok"); u.usage = { ...u.usage, input: 100, cacheRead: 900, cacheWrite: 50, output: 3, totalTokens: 1053 };
    const { s } = makeSession(env, [u]); await s.send("x");
    const t = toAtif(readRecords(s.writer.file), s.writer.blobs, { includeMessages: true }) as any; const m = t.steps.at(-1).metrics;
    expect(m).toMatchObject({ prompt_tokens: 1050, cached_tokens: 900 }); expect(m.extra.cache_creation_input_tokens).toBe(50); expect(validateAtif(t)).toEqual([]);
  });
  test("without includeMessages no message, argument or output content leaks", async () => {
    const t = await run(false); const s = JSON.stringify(t);
    expect(s).not.toContain("look at a.txt"); expect(s).not.toContain("You are Aiden"); expect(s).not.toContain("reading"); expect(validateAtif(t)).toEqual([]); expect(t.steps[2].tool_calls[0].arguments).toEqual({});
  });
  test("harness notices become system steps marked as context injection", async () => {
    const env = makeEnv(); const cut = toolReply([{ name: "write", arguments: { path: "x", content: "y" } }]); cut.stopReason = "length";
    const { s } = makeSession(env, [cut, textReply("ok")]); await s.send("x");
    const t = toAtif(readRecords(s.writer.file), s.writer.blobs, { includeMessages: true }) as any;
    const n = t.steps.find((x: any) => x.extra?.context_management); expect(n.source).toBe("system"); expect(n.extra.context_management).toEqual({ type: "injection", boundary: "append" }); expect(validateAtif(t)).toEqual([]);
  });
  test("failed model attempts are counted, not turned into steps", async () => {
    const env = makeEnv(); const { s } = makeSession(env, [{ ...textReply(""), stopReason: "error", errorMessage: "529 x", content: [] } as never, textReply("ok")]); await s.send("x");
    const t = toAtif(readRecords(s.writer.file), s.writer.blobs, { includeMessages: true }) as any; expect(t.final_metrics.extra.failed_model_attempts).toBe(1); expect(t.steps.filter((x: any) => x.source === "agent")).toHaveLength(1);
  });
  test("the validator catches the mistakes the RFC forbids", () => {
    const base = { schema_version: "ATIF-v1.8", agent: { name: "a", version: "1" }, steps: [{ step_id: 1, source: "user", message: "hi" }] };
    expect(validateAtif(base)).toEqual([]);
    expect(validateAtif({ ...base, steps: [{ step_id: 2, source: "user", message: "hi" }] })[0]).toMatch(/step_id must be 1/);
    expect(validateAtif({ ...base, steps: [{ step_id: 1, source: "user", message: "hi", tool_calls: [] }] })[0]).toMatch(/only allowed on agent/);
    expect(validateAtif({ ...base, steps: [{ step_id: 1, source: "agent", message: "x", tool_calls: [{ tool_call_id: "a", function_name: "f", arguments: {} }], observation: { results: [{ source_call_id: "zzz" }] } }] })[0]).toMatch(/unknown tool_call_id/);
    expect(validateAtif({ ...base, bogus: 1 } as never)[0]).toMatch(/unknown root field/);
    expect(validateAtif({ ...base, steps: [{ step_id: 1, source: "agent", message: "x", mystery: 1 }] })[0]).toMatch(/unknown field mystery/);
  });
});
