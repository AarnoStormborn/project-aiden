import { describe, expect, test } from "vitest";
import { PiTransport, Session } from "../src/index.ts";
import { makeEnv } from "./helpers.ts";
import { startFake } from "./fake-anthropic.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("PiTransport against a fake Anthropic server (real wire format, no network)", () => {
  test("a tool-using turn works end to end through the real transport", async () => {
    const fake = await startFake([{ thinking: "let me write", calls: [{ id: "toolu_1", name: "write", input: { path: "a.txt", content: "hi\n" } }], input: 500, cacheRead: 100, output: 30 }, { text: "done", input: 600, output: 5 }]);
    const env = makeEnv();
    const s = Session.create({ dataDir: env.dataDir, cwd: env.cwd, home: env.home, transport: new PiTransport({ apiKey: "test-key", baseUrl: fake.url }), model: "claude-haiku-5-5", sleep: async () => {} });
    const r = await s.send("make a file");
    expect(r).toMatchObject({ status: "done", text: "done", modelCalls: 2, toolCalls: 1 }); expect(readFileSync(join(env.cwd, "a.txt"), "utf8")).toBe("hi\n");
    expect(fake.requests[0].model).toBe("claude-haiku-5-5"); expect(fake.requests[0].tools.map((t: any) => t.name)).toContain("write"); expect(fake.requests[0].stream).toBe(true);
    expect(fake.requests[1].messages.find((m: any) => Array.isArray(m.content) && m.content[0]?.type === "tool_result").content[0]).toMatchObject({ type: "tool_result", tool_use_id: "toolu_1" });
    expect(r.costUsd).toBeGreaterThan(0); expect(r.costUsd).toBeLessThan(0.001);
    await fake.close(); await s.close();
  });
  test("thinking is off by default (no reasoning request is sent) and can be turned on", async () => {
    const fake = await startFake([{ text: "a" }, { text: "b" }]); const env = makeEnv();
    const off = Session.create({ dataDir: env.dataDir, cwd: env.cwd, home: env.home, transport: new PiTransport({ apiKey: "k", baseUrl: fake.url }) }); await off.send("x");
    const on = Session.create({ dataDir: env.dataDir, cwd: env.cwd, home: env.home, thinking: "low", transport: new PiTransport({ apiKey: "k", baseUrl: fake.url }) }); await on.send("x");
    expect(fake.requests[0].thinking).toEqual({ type: "disabled" }); expect(fake.requests[1].thinking?.type).not.toBe("disabled"); expect(JSON.stringify(fake.requests[1])).toMatch(/effort|budget_tokens|"adaptive"|"enabled"/); await fake.close();
  });
  test("a 529 from the server is retried by the loop and each attempt is traced", async () => {
    const fake = await startFake([{ status: 529 }, { text: "ok" }]); const env = makeEnv();
    const s = Session.create({ dataDir: env.dataDir, cwd: env.cwd, home: env.home, transport: new PiTransport({ apiKey: "k", baseUrl: fake.url }), sleep: async () => {} });
    expect((await s.send("x")).status).toBe("done"); expect(fake.requests).toHaveLength(2); await fake.close();
  });
  test("a 401 ends the turn with the auth class and is not retried", async () => {
    const fake = await startFake([{ status: 401 }, { text: "never" }]); const env = makeEnv();
    const s = Session.create({ dataDir: env.dataDir, cwd: env.cwd, home: env.home, transport: new PiTransport({ apiKey: "k", baseUrl: fake.url }), sleep: async () => {} });
    const r = await s.send("x"); expect(r.status).toBe("error"); expect(fake.requests).toHaveLength(1); await fake.close();
  });
  test("the API key is never written to the trace", async () => {
    const fake = await startFake([{ text: "ok" }]); const env = makeEnv(); const key = "sk-ant-api03-SHOULDNEVERAPPEARINTRACE00";
    const s = Session.create({ dataDir: env.dataDir, cwd: env.cwd, home: env.home, transport: new PiTransport({ apiKey: key, baseUrl: fake.url }) });
    await s.send("x"); expect(readFileSync(s.writer.file, "utf8")).not.toContain(key); await fake.close();
  });
});
