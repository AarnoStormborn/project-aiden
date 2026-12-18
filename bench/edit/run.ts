// Prints the M2b corpus table for both edit variants. `node bench/edit/run.ts` (no network, no key).
import { buildCorpus, score } from "./corpus.ts";

const cases = buildCorpus();
const s = { strict: score(cases, "strict"), ladder: score(cases, "ladder") };
const pad = (x: string | number, n: number) => String(x).padStart(n);
console.log(`corpus: ${cases.length} cases\n`);
console.log("category".padEnd(22), " n |  strict: ok miss WRONG rej |  ladder: ok miss WRONG rej");
for (const [i, row] of s.ladder.rows.entries()) {
  const a = s.strict.rows[i]!;
  console.log(row.category.padEnd(22), pad(row.n, 3), "|", pad(a.correct, 15), pad(a.missed, 4), pad(a.wrong, 5), pad(a.rejected, 3), "|", pad(row.correct, 14), pad(row.missed, 4), pad(row.wrong, 5), pad(row.rejected, 3));
}
const a = s.strict.total, b = s.ladder.total;
console.log("TOTAL".padEnd(22), pad(a.n, 3), "|", pad(a.correct, 15), pad(a.missed, 4), pad(a.wrong, 5), pad(a.rejected, 3), "|", pad(b.correct, 14), pad(b.missed, 4), pad(b.wrong, 5), pad(b.rejected, 3));
const applicable = a.correct + a.missed;
console.log(`\nof ${applicable} edits that should apply: strict applies ${a.correct} (${((100 * a.correct) / applicable).toFixed(0)}%), ladder applies ${b.correct} (${((100 * b.correct) / applicable).toFixed(0)}%)`);
console.log(`wrong-place edits: strict ${a.wrong}, ladder ${b.wrong}  (exit condition: both zero)`);
for (const v of ["strict", "ladder"] as const) for (const id of s[v].wrong) console.log(`  WRONG [${v}] ${id}`);
process.exitCode = a.wrong || b.wrong ? 1 : 0;
