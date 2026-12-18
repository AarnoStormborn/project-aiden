// M2b live runner: real-model edit tasks, run once per edit variant, comparing success, model calls and cost.
// `node --env-file=.env bench/edit/live.ts [--runs 3]`. Haiku only (the guard below refuses any other model, to
// keep the spend small). Needs API credit; without it the run reports the provider error and exits 1 rather
// than printing numbers. The runner itself takes any Transport so it is tested against a scripted model.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PiTransport, Session, type Transport } from "../../packages/core/src/index.ts";
import type { EditVariant } from "../../packages/core/src/tools/types.ts";
import { CFG, PY, TS } from "./corpus.ts";

export interface Task { id: string; file: string; text: string; prompt: string; check: (after: string) => boolean }
export const TASKS: Task[] = [
  { id: "ts-nested-guard", file: "a.ts", text: TS, prompt: "In a.ts, change the thrown error message in load() from \"name must be a string\" to \"config name is required\". Change nothing else.", check: (s) => s.includes('"config name is required"') && !s.includes("name must be a string") && s.split("\n").length === TS.split("\n").length },
  { id: "ts-default-retries", file: "a.ts", text: TS, prompt: "In a.ts, make the default for retries in load() 5 instead of 3. Change nothing else.", check: (s) => s.includes("data.retries ?? 5") && !s.includes("?? 3") },
  { id: "py-by-check", file: "b.py", text: PY, prompt: "In b.py, make Counter.bump raise ValueError when by is 0 or negative (the message should say 'by must be > 0'). Keep the indentation style.", check: (s) => /if by <= 0:/.test(s) && s.includes("by must be > 0") },
  { id: "yaml-port", file: "c.yaml", text: CFG, prompt: "In c.yaml, change the server port to 9090 and enable tls. Change nothing else.", check: (s) => s.includes("port: 9090") && /tls:\n    enabled: true/.test(s) && s.includes("level: info") },
];

export interface Result { task: string; variant: EditVariant; ok: boolean; modelCalls: number; toolCalls: number; editErrors: number; costUsd: number; status: string }

export async function runTask(t: Task, variant: EditVariant, transport: Transport, model: string): Promise<Result> {
  if (!/haiku/i.test(model)) throw new Error(`refusing to run model ${model}: this benchmark is Haiku-only to keep cost low`);
  const root = realpathSync(mkdtempSync(join(tmpdir(), "aiden-editbench-")));
  const cwd = join(root, "p"), dataDir = join(root, "data"); mkdirSync(cwd);
  try {
    writeFileSync(join(cwd, t.file), t.text);
    const errors = { n: 0 };
    const s = Session.create({ dataDir, cwd, transport, model, mode: "workspace", editVariant: variant, snapshots: false, source: "eval", limits: { maxCostUsd: 0.25 },
      onEvent: (e) => { if (e.kind === "record" && e.record.type === "tool.end" && (e.record.data as { error?: string }).error) errors.n++; } });
    const r = await s.send(t.prompt); await s.close();
    return { task: t.id, variant, ok: r.status === "done" && t.check(readFileSync(join(cwd, t.file), "utf8")), modelCalls: r.modelCalls, toolCalls: r.toolCalls, editErrors: errors.n, costUsd: r.costUsd, status: r.status };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export function summarize(results: Result[]) {
  const by = new Map<EditVariant, Result[]>();
  for (const r of results) by.set(r.variant, [...(by.get(r.variant) ?? []), r]);
  return [...by].map(([variant, rs]) => ({ variant, runs: rs.length, passed: rs.filter((r) => r.ok).length, modelCalls: rs.reduce((a, r) => a + r.modelCalls, 0), toolErrors: rs.reduce((a, r) => a + r.editErrors, 0), costUsd: rs.reduce((a, r) => a + r.costUsd, 0) }));
}

if (import.meta.main) {
  const runs = Number(process.argv[process.argv.indexOf("--runs") + 1]) || 1;
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) { console.error("ANTHROPIC_API_KEY is not set (use node --env-file=.env)"); process.exit(2); }
  const model = process.env.AIDEN_MODEL ?? "claude-haiku-5-5";
  const results: Result[] = [];
  for (const variant of ["strict", "ladder"] as const) for (const t of TASKS) for (let i = 0; i < runs; i++) {
    const r = await runTask(t, variant, new PiTransport({ apiKey: key }), model); results.push(r);
    console.log(`${variant.padEnd(7)} ${t.id.padEnd(20)} ${r.ok ? "ok  " : "FAIL"} ${r.modelCalls} calls ${r.editErrors} tool errors $${r.costUsd.toFixed(4)} ${r.status}`);
    if (r.status === "error") { console.error("the provider returned an error; stopping so no half-run numbers are reported"); process.exit(1); }
  }
  console.table(summarize(results));
}
