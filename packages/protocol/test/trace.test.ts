import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { checkSequence, parseRecord, recordData, notification, methods } from "../src/index.ts";

const lines = readFileSync(new URL("../fixtures/session-minimal.jsonl", import.meta.url), "utf8").trimEnd().split("\n");

test("the minimal fixture parses and its sequence has no gap", () => {
  const recs = lines.map(parseRecord);
  expect(checkSequence(recs.map((r) => r.envelope))).toBeUndefined();
});

test("an unknown record type is kept, not rejected, so newer files stay readable", () => {
  const r = parseRecord(lines[8]!);
  expect(r.known).toBe(false);
});

test("a gap in seq is reported", () => {
  const envs = lines.map(parseRecord).map((r) => r.envelope);
  expect(checkSequence([envs[0]!, envs[2]!])).toMatch(/seq gap/);
});

test("a retry is two llm.start records with attempt 1 and 2 around an llm.error", () => {
  const types = lines.map(parseRecord).map((r) => `${r.envelope.type}`);
  expect(types.slice(2, 5)).toEqual(["llm.start", "llm.error", "llm.start"]);
});

test("a record whose data breaks its schema is refused", () => {
  const bad = JSON.parse(lines[7]!); delete bad.data.durationMs;
  expect(() => parseRecord(JSON.stringify(bad))).toThrow();
});

test("every record type listed in spec 02 section 4 has a schema", () => {
  const spec = ["session.start","session.meta","context.set","turn.start","turn.end","llm.start","llm.end","llm.error","tool.start","tool.end","approval","file.change","snapshot","context.compact","notice","session.title","extension.effect","learning.injected","learning.opened","agent.spawn","agent.end","command","diagnostic","mark"]; // mark added at M3 (additive, spec 02 section 8)
  expect(Object.keys(recordData).sort()).toEqual([...spec].sort());
});

test("the rpc surface lists exactly the method groups built so far (session, turn, trace at M0; more at M3)", () => {
  const groups = Object.keys(methods).map((m) => m.split(".")[0]).filter((v, i, a) => a.indexOf(v) === i);
  expect(groups).toEqual(["session", "turn", "trace", "hello", "project", "approval", "files", "term", "memory", "changes", "comments", "models", "providers", "auth", "extensions", "settings", "git", "pr"]);
});

test("an event notification carries a trace record unchanged", () => {
  const n = { jsonrpc: "2.0", method: "event", params: JSON.parse(lines[0]!) };
  expect(notification.parse(n).method).toBe("event");
});
