// M2b: a deterministic corpus of the mistakes models make when they quote text for the edit tool, built by
// mutating real-looking files. No model and no network: the same corpus gives the same numbers every run, so a
// change to the matching ladder shows up as a diff in the table.
//
// Source of the mutation list: docs/v2/research/10-edit-tools.md (indentation drift, trailing whitespace,
// CRLF files, stale or ambiguous anchors). The mutation mix here is NOT a measured frequency; it is a coverage
// list. Measured frequencies need real model runs (live.ts) and are pending API credit.
import { applyEdits } from "../../packages/core/src/tools/edit.ts";
import type { EditVariant } from "../../packages/core/src/tools/types.ts";

export type Expect = "apply" | "reject";
export interface EditCase {
  id: string; category: string; file: string; edits: { old_text: string; new_text: string; replace_all?: boolean }[];
  /** "apply": the intended edit should end up exactly in `intended`. "reject": no edit can be right; any change is wrong. */
  expect: Expect; intended: string;
}
export type Outcome = "correct" | "missed" | "wrong-place" | "correctly-rejected";

export const TS = `import { readFileSync } from "node:fs";

export interface Config {
  name: string;
  retries: number;
}

export function load(path: string): Config {
  const raw = readFileSync(path, "utf8");
  const data = JSON.parse(raw);
  if (typeof data.name !== "string") {
    throw new Error("name must be a string");
  }
  return { name: data.name, retries: data.retries ?? 3 };
}

export function describe(c: Config): string {
  if (c.retries > 5) {
    return c.name + " (many retries)";
  }
  return c.name;
}

export function retry<T>(fn: () => T, n: number): T {
  let last: unknown;
  for (let i = 0; i < n; i++) {
    try {
      return fn();
    } catch (e) {
      last = e;
    }
  }
  throw last;
}
`;
export const PY = `import os
import sys


class Counter:
    def __init__(self, start=0):
        self.value = start

    def bump(self, by=1):
        if by < 0:
            raise ValueError("by must be >= 0")
        self.value += by
        return self.value


def main(argv):
    c = Counter()
    for a in argv:
        try:
            c.bump(int(a))
        except ValueError as e:
            print("bad:", e)
    return c.value


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
`;
export const CFG = `server:
  host: localhost
  port: 8080
  tls:
    enabled: false
    cert: ""
logging:
  level: info
  file: /var/log/app.log
`;
const FIXTURES: { path: string; text: string; marker: (l: string) => string }[] = [
  { path: "a.ts", text: TS, marker: (l) => l + " // edited" },
  { path: "b.py", text: PY, marker: (l) => l + "  # edited" },
  { path: "c.yaml", text: CFG, marker: (l) => l + " # edited" },
];

const lead = (s: string) => /^[ \t]*/.exec(s)![0];
const mapLines = (s: string, f: (l: string, i: number) => string) => s.split("\n").map(f).join("\n");

/** Every window of 1..4 lines that is non-blank at both ends and occurs once in the file, thinned deterministically. */
function windows(text: string): { start: number; len: number; block: string }[] {
  const lines = text.replace(/\n$/, "").split("\n");
  const out: { start: number; len: number; block: string }[] = [];
  for (let len = 1; len <= 4; len++) for (let s = 0; s + len <= lines.length; s++) {
    if (!lines[s]!.trim() || !lines[s + len - 1]!.trim()) continue;
    const block = lines.slice(s, s + len).join("\n");
    if (text.split(block).length - 1 !== 1) continue; // anchors must be unique for "apply" cases
    out.push({ start: s, len, block });
  }
  return out.filter((_, i) => i % 7 === 0);
}

export function buildCorpus(): EditCase[] {
  const cases: EditCase[] = [];
  const add = (c: EditCase) => cases.push(c);
  for (const fx of FIXTURES) {
    const lines = fx.text.replace(/\n$/, "").split("\n");
    for (const w of windows(fx.text)) {
      const newLines = w.block.split("\n"); newLines[newLines.length - 1] = fx.marker(newLines.at(-1)!);
      const newBlock = newLines.join("\n");
      const intendedOf = (file: string, eol = "\n") => {
        const fl = file.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
        // the block's lines in this (possibly whitespace-mutated) file, with the new block's indent applied
        const out = [...fl.slice(0, w.start), ...newBlock.split("\n").map((l, i) => lead(fl[w.start + i] ?? "") + l.trimStart().replace(/[ \t]+$/, "")), ...fl.slice(w.start + w.len)];
        return out.join(eol) + eol;
      };
      const id = `${fx.path}:${w.start + 1}+${w.len}`;
      const base = { file: fx.text };

      // 1. exact
      add({ id: `exact ${id}`, category: "exact", ...base, edits: [{ old_text: w.block, new_text: newBlock }], expect: "apply", intended: intendedOf(fx.text) });

      // 2. the model drops the block's common indent (very common with nested code)
      const ind = Math.min(...w.block.split("\n").filter((l) => l.trim()).map((l) => lead(l).length));
      if (ind > 0) {
        const cut = (b: string) => mapLines(b, (l) => l.slice(Math.min(ind, lead(l).length)));
        add({ id: `dedent ${id}`, category: "dedent", ...base, edits: [{ old_text: cut(w.block), new_text: cut(newBlock) }], expect: "apply", intended: intendedOf(fx.text) });
      }
      // 3. the model over-indents the block
      add({ id: `over-indent ${id}`, category: "over-indent", ...base, edits: [{ old_text: mapLines(w.block, (l) => (l.trim() ? "    " + l : l)), new_text: mapLines(newBlock, (l) => (l.trim() ? "    " + l : l)) }], expect: "apply", intended: intendedOf(fx.text) });
      // 4. the model writes spaces where the file has tabs (file converted to tabs)
      if (ind >= 2) {
        const tabbed = fx.text.replace(/^( {2})+/gm, (m) => "\t".repeat(m.length / 2));
        const tl = (b: string) => b; // model quotes with spaces
        add({ id: `tabs-vs-spaces ${id}`, category: "tabs-vs-spaces", file: tabbed, edits: [{ old_text: tl(w.block), new_text: tl(newBlock) }], expect: "apply", intended: intendedOf(tabbed) });
      }
      // 5. the file has trailing whitespace the model did not copy
      const trailing = lines.map((l, i) => (i >= w.start && i < w.start + w.len && l.trim() ? l + "  " : l)).join("\n") + "\n";
      add({ id: `file-trailing-space ${id}`, category: "file-trailing-space", file: trailing, edits: [{ old_text: w.block, new_text: newBlock }], expect: "apply", intended: intendedOf(trailing).replace(/ +\n/g, "\n") });
      // 6. the model adds trailing whitespace the file does not have
      add({ id: `model-trailing-space ${id}`, category: "model-trailing-space", ...base, edits: [{ old_text: mapLines(w.block, (l) => l + " "), new_text: mapLines(newBlock, (l) => l + " ") }], expect: "apply", intended: intendedOf(fx.text) });
      // 7. CRLF file, LF text from the model
      const crlf = fx.text.replace(/\n/g, "\r\n");
      add({ id: `crlf ${id}`, category: "crlf", file: crlf, edits: [{ old_text: w.block, new_text: newBlock }], expect: "apply", intended: intendedOf(crlf, "\r\n") });
      // 8. UTF-8 BOM
      add({ id: `bom ${id}`, category: "bom", file: "\ufeff" + fx.text, edits: [{ old_text: w.block, new_text: newBlock }], expect: "apply", intended: "\ufeff" + intendedOf(fx.text) });

      // 9. ambiguity: the block now exists twice (a copy at the end of the file); no unique place is intended
      add({ id: `duplicate ${id}`, category: "duplicate", file: fx.text + "\n" + w.block + "\n", edits: [{ old_text: w.block, new_text: newBlock }], expect: "reject", intended: fx.text + "\n" + w.block + "\n" });
      // 10. ambiguity only after whitespace is ignored: a copy with different indentation
      if (ind > 0) add({ id: `duplicate-reindented ${id}`, category: "duplicate-reindented", file: fx.text + "\n" + mapLines(w.block, (l) => (l.trim() ? "      " + l : l)) + "\n", edits: [{ old_text: mapLines(w.block, (l) => l.slice(Math.min(ind, lead(l).length))), new_text: mapLines(newBlock, (l) => l.slice(Math.min(ind, lead(l).length))) }], expect: "reject", intended: "" });

      // 11. stale or invented text: one character of the quoted block is wrong (never fix by similarity)
      const idx = w.block.search(/[a-z]{3}/);
      if (idx >= 0) {
        const wrong = w.block.slice(0, idx + 1) + "X" + w.block.slice(idx + 2);
        add({ id: `near-miss ${id}`, category: "near-miss", ...base, edits: [{ old_text: wrong, new_text: newBlock }], expect: "reject", intended: fx.text });
      }
      // 12. a line the model thought was there is gone
      if (w.len >= 2) {
        const gone = newLines.slice(0, 1).concat("    this_line_does_not_exist()", ...w.block.split("\n").slice(1)).join("\n");
        add({ id: `invented-line ${id}`, category: "invented-line", ...base, edits: [{ old_text: gone, new_text: newBlock }], expect: "reject", intended: fx.text });
      }
      // 13. blank lines collapsed or added inside the quoted block
      if (w.len >= 2) add({ id: `blank-line-drift ${id}`, category: "blank-line-drift", ...base, edits: [{ old_text: w.block.split("\n").join("\n\n"), new_text: newBlock }], expect: "reject", intended: fx.text });
    }
  }
  // atomic multi-edit: the second edit fails, so the first must not be applied either
  add({ id: "atomic multi-edit", category: "atomic", file: TS, edits: [{ old_text: "retries: number;", new_text: "retries: number; // ok" }, { old_text: "no such text anywhere", new_text: "x" }], expect: "reject", intended: TS });
  // replace_all on a repeated token
  add({ id: "replace_all", category: "replace_all", file: "a a a\n", edits: [{ old_text: "a", new_text: "b", replace_all: true }], expect: "apply", intended: "b b b\n" });
  // placeholder text would delete code
  add({ id: "placeholder", category: "placeholder", file: TS, edits: [{ old_text: "  return c.name;\n", new_text: "  // ... existing code ...\n" }], expect: "reject", intended: TS });
  // identical old/new, empty old
  add({ id: "no-op", category: "no-op", file: TS, edits: [{ old_text: "return c.name;", new_text: "return c.name;" }], expect: "reject", intended: TS });
  add({ id: "empty-old", category: "no-op", file: TS, edits: [{ old_text: "", new_text: "x" }], expect: "reject", intended: TS });
  return cases;
}

export function classify(c: EditCase, variant: EditVariant): { outcome: Outcome; rungs: string[] } {
  const r = applyEdits(c.file, c.edits, variant);
  if (!r.ok) return { outcome: c.expect === "apply" ? "missed" : "correctly-rejected", rungs: [] };
  if (c.expect === "reject") return { outcome: "wrong-place", rungs: r.rungs }; // applied where no edit was right
  // Trailing whitespace on a replaced line is not a position error, so the two trailing-space categories ignore it.
  const norm = (s: string) => (c.category.endsWith("trailing-space") ? s.replace(/[ \t]+$/gm, "") : s);
  return { outcome: norm(r.content) === norm(c.intended) ? "correct" : "wrong-place", rungs: r.rungs };
}

export interface Row { category: string; n: number; correct: number; missed: number; wrong: number; rejected: number }
export function score(cases: EditCase[], variant: EditVariant): { rows: Row[]; total: Row; wrong: string[] } {
  const by = new Map<string, Row>(); const wrong: string[] = [];
  const total: Row = { category: "TOTAL", n: 0, correct: 0, missed: 0, wrong: 0, rejected: 0 };
  for (const c of cases) {
    const row = by.get(c.category) ?? { category: c.category, n: 0, correct: 0, missed: 0, wrong: 0, rejected: 0 }; by.set(c.category, row);
    const { outcome } = classify(c, variant);
    for (const t of [row, total]) { t.n++; if (outcome === "correct") t.correct++; else if (outcome === "missed") t.missed++; else if (outcome === "wrong-place") t.wrong++; else t.rejected++; }
    if (outcome === "wrong-place") wrong.push(c.id);
  }
  return { rows: [...by.values()], total, wrong };
}
