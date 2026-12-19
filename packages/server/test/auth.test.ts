import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { errorReply, textReply, readRecords, findSessionFile } from "@aiden/core";
import { makeEnv, makeHub } from "./helpers.ts";

const KEY = "sk-test-SECRETSECRETSECRET1234";
const done = (h: ReturnType<typeof makeHub>, n = 1) => h.waitFor(() => h.notes.filter((x) => x.params?.type === "turn.end").length >= n);

describe("keys and providers through the hub", () => {
  test("a key goes in once, shows up only as its source and last four characters, and is never in any result or notification", async () => {
    const env = makeEnv(); const h = makeHub(env, [textReply("x")], { env: {} });
    const before = (await h.call("providers.list")).providers; expect(before.find((p: any) => p.id === "openai")).toMatchObject({ source: "none" });
    expect(await h.call("auth.set", { provider: "openai", key: KEY })).toBeNull();
    const after = await h.call("providers.list"); expect(after.providers[0]).toMatchObject({ id: "openai", source: "stored", hint: "1234" });
    const { sessionId } = await h.call("session.create", { cwd: env.cwd, provider: "openai", model: "gpt-4.1" });
    await h.call("turn.start", { sessionId, input: "hi" }); await done(h);
    const seen = JSON.stringify([after, await h.call("hello"), await h.call("settings.get", {}), h.notes]);
    expect(seen).not.toContain("SECRETSECRET"); expect(readFileSync(env.dataDir + "/auth.json", "utf8")).toContain(KEY); // only the key file has it
    const trace = JSON.stringify(readRecords(findSessionFile(env.dataDir, sessionId)!)); expect(trace).not.toContain("SECRETSECRET");
    await h.hub.close();
  });
  test("a bad key (spaces) or an unknown provider is refused with a reason, and removal works and says whether anything was removed", async () => {
    const env = makeEnv(); const h = makeHub(env, [], { env: {} });
    await expect(h.call("auth.set", { provider: "openai", key: "has a space" })).rejects.toMatchObject({ message: expect.stringMatching(/spaces/) });
    await expect(h.call("auth.set", { provider: "no-such", key: KEY })).rejects.toMatchObject({ message: expect.stringMatching(/unknown provider/) });
    expect(await h.call("auth.remove", { provider: "openai" })).toEqual({ removed: false });
    await h.call("auth.set", { provider: "openai", key: KEY }); expect(await h.call("auth.remove", { provider: "openai" })).toEqual({ removed: true });
    expect((await h.call("providers.list")).providers.find((p: any) => p.id === "openai").source).toBe("none");
    await h.hub.close();
  });
  test("hello reports whether the chosen provider has a key: stored, from its environment variable, or neither", async () => {
    const e1 = makeEnv(); const a = makeHub(e1, null, { env: {}, makeTransport: undefined as never }); // the real transport, no network used
    expect((await a.call("hello")).hasKey).toBe(false); await a.call("auth.set", { provider: "anthropic", key: KEY }); expect((await a.call("hello")).hasKey).toBe(true);
    const e2 = makeEnv(); const b = makeHub(e2, null, { env: { OPENAI_API_KEY: "sk-env-abcdefghijkl" }, makeTransport: undefined as never });
    expect((await b.call("hello")).hasKey).toBe(false); await b.call("settings.update", { scope: "global", patch: { provider: "openai", model: "gpt-4.1" } });
    expect(await b.call("hello")).toMatchObject({ hasKey: true, defaults: { provider: "openai", model: "gpt-4.1" } });
    await a.hub.close(); await b.hub.close();
  });
  test("with the real transport and no key, a turn on a chosen provider ends in a clear error that names it, with no network call", async () => {
    const env = makeEnv(); const h = makeHub(env, null, { env: {}, makeTransport: undefined as never });
    const { sessionId } = await h.call("session.create", { cwd: env.cwd, provider: "mistral", model: "mistral-large-latest" });
    await h.call("turn.start", { sessionId, input: "hi" }); await done(h);
    expect(h.notes.find((n) => n.params?.type === "turn.end")!.params.data.message).toMatch(/No API key for mistral/);
    await h.hub.close();
  });
});

describe("choosing a provider and model", () => {
  test("the session records the chosen provider and model, and sends them with every request, also after a restart", async () => {
    const env = makeEnv(); const a = makeHub(env, [textReply("one")]);
    const { sessionId } = await a.call("session.create", { cwd: env.cwd, provider: "openai", model: "gpt-4.1" }); await a.call("turn.start", { sessionId, input: "1" }); await done(a);
    expect(a.transport.requests[0]).toMatchObject({ provider: "openai", model: "gpt-4.1" });
    expect(readRecords(findSessionFile(env.dataDir, sessionId)!).find((r) => r.type === "llm.start")!.data).toMatchObject({ provider: "openai", model: "gpt-4.1" });
    await a.hub.close();
    const b = makeHub(env, [textReply("two")]); await b.call("turn.start", { sessionId, input: "2" }); await done(b); expect(b.transport.requests[0]).toMatchObject({ provider: "openai", model: "gpt-4.1" });
    await b.hub.close();
  });
  test("a provider other than the default needs a model (no guessing one that may not exist there)", async () => {
    const env = makeEnv(); const h = makeHub(env, []);
    await expect(h.call("session.create", { cwd: env.cwd, provider: "google" })).rejects.toMatchObject({ message: expect.stringMatching(/choose a model for google/) });
    await h.hub.close();
  });
  test("the default from Settings is used by new sessions, and a project cannot change the provider", async () => {
    const env = makeEnv(); const h = makeHub(env, [textReply("x")], { env: {} });
    await h.call("settings.update", { scope: "global", patch: { provider: "google", model: "gemini-2.5-flash" } });
    const { sessionId } = await h.call("session.create", { cwd: env.cwd }); await h.call("turn.start", { sessionId, input: "hi" }); await done(h);
    expect(h.transport.requests[0]).toMatchObject({ provider: "google", model: "gemini-2.5-flash" });
    await expect(h.call("settings.update", { scope: "project", cwd: env.cwd, patch: { provider: "openai" } })).rejects.toMatchObject({ message: expect.stringMatching(/may not set provider/) });
    await h.hub.close();
  });
  test("models.list answers for the provider asked, with prices, and for the default when none is named", async () => {
    const env = makeEnv(); const h = makeHub(env, [], { env: {} });
    const r = await h.call("models.list", { provider: "openai" }); expect(r.provider).toBe("openai"); expect(r.models.some((m: any) => m.id === "gpt-4.1" && m.inputPerMTok > 0)).toBe(true);
    expect((await h.call("models.list")).provider).toBe("anthropic");
    await h.hub.close();
  });
});

describe("testing a key", () => {
  test("a working key reports ok with the cheap model it used", async () => {
    const env = makeEnv(); const h = makeHub(env, [textReply("OK")], { env: {} });
    const r = await h.call("auth.test", { provider: "anthropic", model: "claude-haiku-5-5" }); expect(r).toEqual({ ok: true, model: "claude-haiku-5-5" });
    expect(h.transport.requests[0]).toMatchObject({ provider: "anthropic", maxTokens: 16, tools: [] });
    await h.hub.close();
  });
  test("a rejected key reports the provider's reason, with the key itself removed if the server echoed it", async () => {
    const env = makeEnv(); const h = makeHub(env, [errorReply(`401 invalid x-api-key: ${KEY}`)], { env: {} });
    await h.call("auth.set", { provider: "anthropic", key: KEY });
    const r = await h.call("auth.test", { provider: "anthropic" }); expect(r.ok).toBe(false); expect(r.error).toMatch(/401 invalid x-api-key/); expect(r.error).not.toContain("SECRETSECRET"); expect(r.error).toContain("[key]");
    await h.hub.close();
  });
  test("without a model named, the cheapest paid model of that provider is used", async () => {
    const env = makeEnv(); const h = makeHub(env, [textReply("OK")], { env: {} });
    const r = await h.call("auth.test", { provider: "openai" }); const ms = (await h.call("models.list", { provider: "openai" })).models.filter((m: any) => m.inputPerMTok + m.outputPerMTok > 0);
    const cheapest = Math.min(...ms.map((m: any) => m.inputPerMTok + m.outputPerMTok)); expect(ms.find((m: any) => m.id === r.model).inputPerMTok + ms.find((m: any) => m.id === r.model).outputPerMTok).toBe(cheapest);
    await h.hub.close();
  });
});
