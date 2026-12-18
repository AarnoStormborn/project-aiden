// Optional live check against the real API with the cheapest model. Skipped unless a key is present;
// also skipped (with the reason printed) when the account has no credit, so the suite never fails on billing.
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { PiTransport, Session } from "../src/index.ts";
import { makeEnv } from "./helpers.ts";

const envFile = join(import.meta.dirname, "..", "..", "..", ".env");
const key = process.env.ANTHROPIC_API_KEY ?? (existsSync(envFile) ? /^ANTHROPIC_API_KEY=(.+)$/m.exec(readFileSync(envFile, "utf8"))?.[1]?.trim() : undefined);
const MODEL = "claude-haiku-5-5"; // the only model used in tests (cost: $0.10 / $0.50 per million tokens)

describe.runIf(!!key && process.env.AIDEN_LIVE === "1")("live Haiku", () => {
  test("a real tool-using turn works end to end and is traced", async (ctx) => {
    const env = makeEnv({ "hello.txt": "the answer is 42\n" });
    const s = Session.create({ dataDir: env.dataDir, cwd: env.cwd, home: env.home, transport: new PiTransport({ apiKey: key! }), model: MODEL, limits: { maxCostUsd: 0.1, maxTokens: 1000 } });
    const r = await s.send("Read hello.txt and tell me the number in it. Reply with just the number.");
    if (r.message?.includes("credit balance")) { console.warn("live test skipped: the Anthropic account has no credit"); ctx.skip(); return; }
    expect(r.status).toBe("done"); expect(r.text).toContain("42"); expect(r.toolCalls).toBeGreaterThanOrEqual(1); expect(r.costUsd).toBeLessThan(0.05);
  }, 60_000);
});
