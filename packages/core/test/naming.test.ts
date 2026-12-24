import { describe, expect, test } from "vitest";
import { cheapestModel, cleanTitle, nameSession, pickTitleModel, textReply, errorReply, ScriptedTransport, type ModelInfo } from "../src/index.ts";

const m = (id: string, i?: number, o?: number, reasoning = false): ModelInfo => ({ id, provider: "p", ...(i !== undefined ? { inputPerMTok: i } : {}), ...(o !== undefined ? { outputPerMTok: o } : {}), ...(reasoning ? { reasoning } : {}) });

describe("choosing the naming model", () => {
  test("Auto takes the cheapest priced model, skipping free and unpriced ones", () => {
    expect(cheapestModel([m("big", 15, 75), m("small", 1, 5), m("free", 0, 0), m("unknown")])?.id).toBe("small");
  });
  test("a reasoning model is only chosen when nothing else is priced", () => {
    expect(cheapestModel([m("think", 0.1, 0.4, true), m("plain", 1, 5)])?.id).toBe("plain");
    expect(cheapestModel([m("think", 0.1, 0.4, true)])?.id).toBe("think");
  });
  test("with no prices to rank, the chat's own model names it", () => {
    expect(pickTitleModel(undefined, { provider: "p", model: "mine" }, [m("a"), m("b")])).toEqual({ provider: "p", model: "mine", auto: true });
  });
  test("a model the person chose wins, even from another provider", () => {
    expect(pickTitleModel({ provider: "openai", model: "x" }, { provider: "p", model: "mine" }, [m("small", 1, 5)])).toEqual({ provider: "openai", model: "x", auto: false });
  });
});

describe("making a title", () => {
  test("quotes, labels, trailing full stops and extra lines are removed", () => {
    expect(cleanTitle('Title: "Fix the failing test."\nBecause it broke')).toBe("Fix the failing test");
    expect(cleanTitle("  **Add   a docstring**  ")).toBe("Add a docstring");
    expect(cleanTitle("")).toBe("");
  });
  test("a long title is cut at a word and says so", () => {
    const t = cleanTitle("word ".repeat(40)); expect(t.length).toBeLessThanOrEqual(61); expect(t.endsWith("…")).toBe(true);
  });
  test("the request carries the first message and the reply, cut to the cap, with thinking off", async () => {
    const seen: any[] = []; const t = new ScriptedTransport([(req) => { seen.push(req); return textReply("Explain calc.py"); }]);
    const r = await nameSession(t, { provider: "p", model: "small" }, "x".repeat(5000), "It adds numbers.");
    expect(r.title).toBe("Explain calc.py"); expect(seen[0]).toMatchObject({ model: "small", thinking: "off", tools: [] });
    expect(String(seen[0].messages[0].content).length).toBeLessThan(2200);
  });
  test("a failed call is a value with the reason, not a throw", async () => {
    expect(await nameSession(new ScriptedTransport([errorReply("429 rate limited")]), { provider: "p", model: "s" }, "hi", undefined)).toMatchObject({ error: "429 rate limited" });
    expect((await nameSession(new ScriptedTransport([]), { provider: "p", model: "s" }, "hi", undefined)).error).toMatch(/exhausted/);
    expect((await nameSession(new ScriptedTransport([textReply("  \n ")]), { provider: "p", model: "s" }, "hi", undefined)).error).toMatch(/no text/);
  });
});
