import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { KeyStore, PiTransport, authPath, listModels, listProviders } from "../src/index.ts";
import { tmp } from "./helpers.ts";

const ask = { system: "", messages: [], tools: [], maxTokens: 8 };

describe("the key store", () => {
  test("a key is kept per provider, readable by the next process, and removable", () => {
    const dir = tmp(); const a = new KeyStore(dir);
    expect(a.get("anthropic")).toBeUndefined();
    a.set("anthropic", "  sk-ant-aaaaaaaaaaaa1234\n"); a.set("openai", "sk-oooooooooooo5678");
    const b = new KeyStore(dir); // a second instance stands for the CLI reading what the app wrote
    expect(b.get("anthropic")).toBe("sk-ant-aaaaaaaaaaaa1234"); expect(b.providers().sort()).toEqual(["anthropic", "openai"]);
    expect(b.remove("openai")).toBe(true); expect(b.remove("openai")).toBe(false); expect(b.get("openai")).toBeUndefined(); expect(b.get("anthropic")).toBeDefined();
  });
  test("the file is private to the owner, in a private folder", () => {
    const dir = tmp(); new KeyStore(join(dir, "fresh")).set("anthropic", "sk-ant-bbbbbbbbbbbb9999");
    expect(statSync(authPath(join(dir, "fresh"))).mode & 0o777).toBe(0o600); expect(statSync(join(dir, "fresh")).mode & 0o777).toBe(0o700);
  });
  test("an empty key or one with spaces or line breaks is refused, and nothing is written", () => {
    const dir = tmp(); const s = new KeyStore(dir);
    expect(() => s.set("anthropic", "   ")).toThrow(/empty/); expect(() => s.set("anthropic", "sk-ant abc def")).toThrow(/spaces/); expect(() => s.set("anthropic", "a\nb")).toThrow(/spaces/);
    expect(s.providers()).toEqual([]);
  });
  test("a hint shows only the last four characters, and nothing for a key too short to hide", () => {
    const s = new KeyStore(tmp()); s.set("a", "sk-ant-cccccccccccc4321"); s.set("b", "short");
    expect(s.hint("a")).toBe("4321"); expect(s.hint("b")).toBe(""); expect(s.hint("zzz")).toBeUndefined();
  });
  test("a damaged file reads as no keys instead of crashing, and the next save repairs it", () => {
    const dir = tmp(); const s = new KeyStore(dir); s.set("anthropic", "sk-ant-dddddddddddd0000");
    writeFileSync(authPath(dir), "{ not json"); expect(s.get("anthropic")).toBeUndefined();
    s.set("anthropic", "sk-ant-eeeeeeeeeeee1111"); expect(JSON.parse(readFileSync(authPath(dir), "utf8")).version).toBe(1);
  });
});

describe("providers and models", () => {
  const none = { get: () => undefined, hint: () => undefined };
  test("a provider reads as configured from its own environment variable, and a stored key wins over it", async () => {
    const env = await listProviders(none, { OPENAI_API_KEY: "sk-env-xxxxxxxx" });
    expect(env.find((p) => p.id === "openai")).toMatchObject({ source: "env" }); expect(env.find((p) => p.id === "anthropic")).toMatchObject({ source: "none" });
    const stored = await listProviders({ get: (p) => (p === "openai" ? "sk-stored-zzzzzzzz9876" : undefined), hint: () => "9876" }, { OPENAI_API_KEY: "sk-env-xxxxxxxx" });
    expect(stored.find((p) => p.id === "openai")).toMatchObject({ source: "stored", hint: "9876" });
  });
  test("configured providers come first, and a result never carries a key", async () => {
    const list = await listProviders({ get: (p) => (p === "mistral" ? "sk-mmmmmmmmmmmmSECRET" : undefined), hint: () => "CRET" }, {});
    expect(list[0]!.id).toBe("mistral"); expect(JSON.stringify(list)).not.toContain("sk-mmmm");
    expect(list.every((p) => p.models > 0)).toBe(true); expect(list.map((p) => p.id)).not.toContain("openai-codex"); // subscription-only sign-in is not offered
  });
  test("the model list carries the context window and per-million-token prices a picker shows", async () => {
    const ms = await listModels("anthropic", {}); const haiku = ms.find((m) => m.id === "claude-haiku-5-5")!;
    expect(haiku.contextWindow).toBeGreaterThan(10_000); expect(haiku.inputPerMTok).toBeGreaterThan(0); expect((await listModels("no-such-provider", {})).length).toBe(0);
  });
});

describe("the transport picks the key of the provider being called", () => {
  test("with no stored key and no environment variable the call fails before any request, naming the provider", async () => {
    const t = new PiTransport({ keyFor: () => undefined, env: {} });
    const m = await t.call({ provider: "openai", model: "gpt-4.1", ...ask });
    expect(m.stopReason).toBe("error"); expect(m.errorMessage).toMatch(/^401 No API key for openai/);
  });
  test("an unknown model is a thrown error (a programming mistake), not a model reply", async () => {
    await expect(new PiTransport({ keyFor: () => "k", env: {} }).call({ provider: "anthropic", model: "nope-1", ...ask })).rejects.toThrow(/unknown model anthropic\/nope-1/);
  });
});
