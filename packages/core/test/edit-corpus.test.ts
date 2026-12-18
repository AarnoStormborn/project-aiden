// M2b exit condition: wrong-place edits are zero, for every variant, over the whole corpus and over a seeded fuzz.
import { mkdirSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { ScriptedTransport, textReply, toolReply, Session } from "../src/index.ts";
import { applyEdits } from "../src/tools/edit.ts";
import { buildCorpus, classify, score, TS, PY, CFG } from "../../../bench/edit/corpus.ts";
import { runTask, summarize, TASKS } from "../../../bench/edit/live.ts";

const corpus = buildCorpus();
const variants = ["strict", "ladder"] as const;

describe("edit corpus (deterministic; no model, no network)", () => {
  test("the corpus is large and covers every mutation category", () => {
    expect(corpus.length).toBeGreaterThan(250);
    const cats = new Set(corpus.map((c) => c.category));
    for (const c of ["exact", "dedent", "over-indent", "tabs-vs-spaces", "file-trailing-space", "model-trailing-space", "crlf", "bom", "duplicate", "duplicate-reindented", "near-miss", "invented-line", "blank-line-drift", "atomic", "placeholder", "no-op", "replace_all"]) expect(cats.has(c), c).toBe(true);
  });
  test("the corpus is deterministic: building it twice gives identical cases", () => { expect(JSON.stringify(buildCorpus())).toBe(JSON.stringify(buildCorpus())); });
  for (const v of variants) test(`no wrong-place edits with the ${v} variant`, () => { const s = score(corpus, v); expect(s.wrong).toEqual([]); expect(s.total.wrong).toBe(0); });
  test("an ambiguous or stale anchor is always rejected, never guessed", () => {
    for (const c of corpus.filter((c) => c.expect === "reject")) for (const v of variants) expect(applyEdits(c.file, c.edits, v).ok, `${v} ${c.id}`).toBe(false);
  });
  test("the ladder applies at least 95% of the edits that should apply, strict applies fewer (so the ladder earns its place)", () => {
    const a = score(corpus, "strict").total, b = score(corpus, "ladder").total, should = b.correct + b.missed;
    expect(b.correct / should).toBeGreaterThanOrEqual(0.95); expect(b.correct).toBeGreaterThan(a.correct * 2);
  });
  test("the ladder never misses what strict applies (it is a superset)", () => {
    for (const c of corpus) if (classify(c, "strict").outcome === "correct") expect(classify(c, "ladder").outcome, c.id).toBe("correct");
  });
  test("the known misses are only tabs-versus-spaces indentation (documented limit)", () => {
    expect([...new Set(corpus.filter((c) => classify(c, "ladder").outcome === "missed").map((c) => c.category))]).toEqual(["tabs-vs-spaces"]);
  });
});

// A small seeded PRNG so a failure is reproducible from the seed.
function rng(seed: number) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32); }

describe("fuzz: random whitespace damage never produces a wrong-place edit", () => {
  for (const seed of [1, 2, 3, 4, 5]) test(`seed ${seed}`, () => {
    const r = rng(seed); let applied = 0, rejected = 0;
    for (const text of [TS, PY, CFG]) {
      const lines = text.replace(/\n$/, "").split("\n");
      for (let n = 0; n < 150; n++) {
        const len = 1 + Math.floor(r() * 4), start = Math.floor(r() * (lines.length - len + 1));
        const block = lines.slice(start, start + len);
        if (!block[0]!.trim() || !block.at(-1)!.trim()) continue;
        // damage each quoted line independently: maybe drop/add indent, maybe add trailing space, maybe CRLF
        const damaged = block.map((l) => { let x = l; const k = r(); if (k < 0.2) x = x.replace(/^ {1,2}/, ""); else if (k < 0.3) x = "  " + x; if (r() < 0.2) x += "  "; return x; });
        const file = r() < 0.2 ? text.replace(/\n/g, "\r\n") : text;
        const newText = damaged.map((l) => l + (l.trim() ? "" : "")).join("\n") + " // x";
        const res = applyEdits(file, [{ old_text: damaged.join("\n"), new_text: newText }], "ladder");
        if (!res.ok) { rejected++; continue; }
        applied++;
        // Whatever it applied, exactly the quoted window's lines changed and every other line is untouched.
        const eol = file.includes("\r\n") ? "\r\n" : "\n";
        const out = res.content.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
        const before = lines, delta = out.length - before.length + len; // lines now standing where the window was
        const head = before.slice(0, start), tail = before.slice(start + len);
        expect(out.slice(0, start), `seed ${seed} n ${n}`).toEqual(head);
        expect(out.slice(out.length - tail.length), `seed ${seed} n ${n}`).toEqual(tail);
        expect(out.slice(start, start + delta).join("\n")).toContain("// x");
        expect(res.content.endsWith(eol)).toBe(true);
      }
    }
    expect(applied).toBeGreaterThan(20); expect(rejected).toBeGreaterThan(5);
  });
});

describe("the live-runner machinery, driven by a scripted model (no key, no network)", () => {
  // A scripted "model" that quotes the code with its indentation dropped, which is the mistake the ladder exists for.
  const rd = () => toolReply([{ name: "read", arguments: { path: "a.ts" } }]); // the edit tool requires the file to have been read
  const dropped = () => new ScriptedTransport([
    rd(), toolReply([{ name: "edit", arguments: { path: "a.ts", old_text: "throw new Error(\"name must be a string\");", new_text: "throw new Error(\"config name is required\");" } }]),
    textReply("done"),
  ]);
  test("the runner reports success, calls and tool errors per variant", async () => {
    const t = TASKS.find((x) => x.id === "ts-nested-guard")!;
    const ladder = await runTask(t, "ladder", dropped(), "claude-haiku-5-5"), strict = await runTask(t, "strict", dropped(), "claude-haiku-5-5");
    // a single-line anchor is a substring of the indented line, so even strict applies it; the point here is the plumbing
    expect(ladder).toMatchObject({ ok: true, modelCalls: 3, toolCalls: 2, editErrors: 0, status: "done" });
    expect(strict.ok).toBe(true);
    expect(summarize([ladder, strict]).map((s) => s.variant)).toEqual(["ladder", "strict"]);
  });
  test("a dedented multi-line quote fails once under strict (an extra model round trip) and succeeds first time under ladder", async () => {
    const t = TASKS.find((x) => x.id === "ts-nested-guard")!;
    const old = "if (typeof data.name !== \"string\") {\n  throw new Error(\"name must be a string\");\n}";
    // A reactive scripted model: if the edit result says "not found" it retries with the exact text, otherwise it finishes.
    const bad = () => new ScriptedTransport([
      rd(),
      toolReply([{ name: "edit", arguments: { path: "a.ts", old_text: old, new_text: old.replace("name must be a string", "config name is required") } }]),
      (req) => JSON.stringify(req.messages.at(-1)).includes("not found")
        ? toolReply([{ name: "edit", arguments: { path: "a.ts", old_text: "throw new Error(\"name must be a string\");", new_text: "throw new Error(\"config name is required\");" } }])
        : textReply("done"),
      textReply("done"),
    ], { onExhausted: "stop" });
    const ladder = await runTask(t, "ladder", bad(), "claude-haiku-5-5"), strict = await runTask(t, "strict", bad(), "claude-haiku-5-5");
    expect(ladder.editErrors).toBe(0); expect(strict.editErrors).toBe(1);
    expect(ladder.ok && strict.ok).toBe(true);
  });
  test("a wrong result is reported as a failure even when the model says done", async () => {
    const t = TASKS.find((x) => x.id === "ts-default-retries")!;
    const r = await runTask(t, "ladder", new ScriptedTransport([textReply("I did it, trust me")]), "claude-haiku-5-5");
    expect(r.ok).toBe(false);
  });
  test("the runner refuses any model that is not Haiku, so a mistake cannot run up cost", async () => {
    await expect(runTask(TASKS[0]!, "ladder", dropped(), "claude-opus-5-5")).rejects.toThrow(/Haiku-only/);
  });
});
void Session; void mkdirSync;
