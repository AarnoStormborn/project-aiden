// edit / write. Starting design from docs/v2/research/10-edit-tools.md; deliberately tunable (M2b):
// string replacement, a matching ladder that is never similarity-based, atomic multi-edit, closest-region
// failure messages, placeholder rejection, and a new-syntax-error gate. Variant "strict" turns the
// ladder and the gate off so M2b can measure what they buy.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { basename, dirname, extname } from "node:path";
import { z } from "zod";
import { abs, sha } from "./files.ts";
import { fail, text, type EditVariant, type FileChange, type ToolContext, type ToolDef, type ToolOutput } from "./types.ts";

const one = z.object({ old_text: z.string(), new_text: z.string(), replace_all: z.boolean().optional() });
const editArgs = z.object({
  path: z.string(),
  old_text: z.string().optional(), new_text: z.string().optional(), replace_all: z.boolean().optional(),
  edits: z.array(one).min(1).optional(),
}).refine((a) => a.edits || (a.old_text !== undefined && a.new_text !== undefined), { message: "give old_text and new_text, or an edits array" });
type EditArgs = z.infer<typeof editArgs>;

const PLACEHOLDER = /^\s*(?:\/\/|#|\/\*|<!--|--|;)?\s*(?:\.{3}|…)\s*(?:\(?\s*)?(?:existing|rest|remaining|unchanged|other|same|previous|omitted)\b/im;
const PLACEHOLDER2 = /(?:existing|rest of(?: the)?|remaining|unchanged|previous) (?:code|file|content|implementation)(?: (?:here|goes here|unchanged|remains))?\s*(?:\.{3}|…)|\.{3}\s*(?:existing|rest of)\b/i;
export const hasPlaceholder = (s: string) => PLACEHOLDER.test(s) || PLACEHOLDER2.test(s);

export type Applied = { ok: true; content: string; replacements: number; rungs: string[] } | { ok: false; error: string };

const splitBom = (s: string) => (s.charCodeAt(0) === 0xfeff ? { bom: "\ufeff", body: s.slice(1) } : { bom: "", body: s });

/** Pure matching + replacement; exported so M2b and tests can drive it without files. */
export function applyEdits(original: string, edits: { old_text: string; new_text: string; replace_all?: boolean | undefined }[], variant: EditVariant): Applied {
  const { bom, body } = splitBom(original);
  const crlf = body.includes("\r\n");
  let cur = crlf && variant === "ladder" ? body.replace(/\r\n/g, "\n") : body;
  let total = 0; const rungs: string[] = [];
  for (const [i, e0] of edits.entries()) {
    const tag = edits.length > 1 ? `edit ${i + 1} of ${edits.length}: ` : "";
    let oldT = e0.old_text, newT = e0.new_text;
    if (crlf && variant === "ladder") { oldT = oldT.replace(/\r\n/g, "\n"); newT = newT.replace(/\r\n/g, "\n"); }
    if (oldT === "") return { ok: false, error: `${tag}old_text is empty. To create a file use write.` };
    if (oldT === newT) return { ok: false, error: `${tag}old_text and new_text are identical; nothing to change.` };
    if (hasPlaceholder(newT) && !hasPlaceholder(oldT)) return { ok: false, error: `${tag}new_text contains a placeholder such as "... existing code ...". Write the real code; placeholders would delete what they stand for.` };
    const r = applyOne(cur, oldT, newT, e0.replace_all ?? false, variant);
    if (!r.ok) return { ok: false, error: tag + r.error + "\nNo edits were applied." };
    cur = r.content; total += r.count; rungs.push(r.rung);
  }
  if (crlf && variant === "ladder") cur = cur.replace(/\n/g, "\r\n");
  return { ok: true, content: bom + cur, replacements: total, rungs };
}

function indexesOf(h: string, n: string): number[] { const out: number[] = []; let i = -1; while ((i = h.indexOf(n, i + 1)) !== -1) out.push(i); return out; }

function applyOne(content: string, oldT: string, newT: string, all: boolean, variant: EditVariant): { ok: true; content: string; count: number; rung: string } | { ok: false; error: string } {
  const exact = indexesOf(content, oldT);
  if (exact.length === 1 || (exact.length > 1 && all)) {
    let out = "", last = 0;
    for (const at of exact) { out += content.slice(last, at) + newT; last = at + oldT.length; }
    return { ok: true, content: out + content.slice(last), count: exact.length, rung: "exact" };
  }
  if (exact.length > 1) return { ok: false, error: `old_text matches ${exact.length} places (lines ${exact.slice(0, 5).map((i) => content.slice(0, i).split("\n").length).join(", ")}${exact.length > 5 ? ", …" : ""}). Add surrounding lines to make it unique, or set replace_all.` };
  if (variant === "ladder") {
    const lad = ladder(content, oldT, newT);
    if (lad === "ambiguous") return { ok: false, error: "old_text matches several places once whitespace differences are ignored. Add surrounding lines to make it unique." };
    if (lad) return { ok: true, content: lad.content, count: 1, rung: lad.rung };
  }
  return { ok: false, error: `old_text was not found.${closest(content, oldT)}` };
}

/** Rungs 3-4 of the ladder. Rung 2 (line endings) is handled by normalising before matching. Exact windows only. */
function ladder(content: string, oldT: string, newT: string): { content: string; rung: string } | "ambiguous" | undefined {
  const lines = content.split("\n"), o = oldT.replace(/\n+$/, "").split("\n"), n = newT.replace(/\n+$/, "").split("\n");
  const find = (norm: (s: string) => string): number[] => {
    const hits: number[] = [];
    outer: for (let i = 0; i + o.length <= lines.length; i++) {
      for (let j = 0; j < o.length; j++) if (norm(lines[i + j]!) !== norm(o[j]!)) continue outer;
      hits.push(i);
    }
    return hits;
  };
  const replaceAt = (at: number, repl: string[]) => [...lines.slice(0, at), ...repl, ...lines.slice(at + o.length)].join("\n");
  // rung 3: trailing whitespace differs
  let hits = find((s) => s.replace(/[ \t]+$/, ""));
  if (hits.length > 1) return "ambiguous";
  if (hits.length === 1) return { content: replaceAt(hits[0]!, n), rung: "trailing-space" };
  // rung 4: the whole block is uniformly indented differently (model dropped or added a common indent)
  const lead = (s: string) => /^[ \t]*/.exec(s)![0];
  const nonEmpty = o.filter((l) => l.trim());
  if (!nonEmpty.length) return undefined;
  const oldIndent = nonEmpty.map(lead).reduce((a, b) => (b.length < a.length ? b : a));
  const strip = (s: string) => (s.startsWith(oldIndent) ? s.slice(oldIndent.length) : s);
  const body = (s: string) => strip(s).replace(/[ \t]+$/, "");
  const cands: { at: number; indent: string }[] = [];
  for (let i = 0; i + o.length <= lines.length; i++) {
    const first = lines.slice(i, i + o.length).findIndex((l) => l.trim());
    if (first < 0) continue;
    const indent = lead(lines[i + first]!).slice(0, Math.max(0, lead(lines[i + first]!).length - lead(o[first]!).length + oldIndent.length));
    let ok = true;
    for (let j = 0; j < o.length && ok; j++) {
      const lj = lines[i + j]!; const oj = o[j]!;
      if (!oj.trim()) { ok = !lj.trim(); continue; }
      ok = lj.startsWith(indent) && lj.slice(indent.length).replace(/[ \t]+$/, "") === body(oj);
    }
    if (ok) cands.push({ at: i, indent });
  }
  if (cands.length > 1) return "ambiguous";
  if (cands.length === 1) {
    const { at, indent } = cands[0]!;
    return { content: replaceAt(at, n.map((l) => (l.trim() ? indent + strip(l) : l))), rung: "indent-shift" };
  }
  return undefined;
}

/** Failure help only; never applied. Shows the file region sharing the most words with old_text's first lines. */
function closest(content: string, oldT: string): string {
  const lines = content.split("\n");
  const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9_]{3,}/g) ?? []);
  const want = oldT.split("\n").find((l) => l.trim().length > 3) ?? oldT;
  const w = words(want);
  if (!w.size) return "";
  let best = -1, score = 0;
  lines.forEach((l, i) => { const lw = words(l); let c = 0; for (const x of w) if (lw.has(x)) c++; const s = c / (w.size + lw.size - c || 1); if (s > score) { score = s; best = i; } });
  if (best < 0 || score < 0.3) return " Nothing similar was found; read the file again.";
  const a = Math.max(0, best - 2), b = Math.min(lines.length, best + 3);
  return `\nClosest region (line ${best + 1}) is:\n` + lines.slice(a, b).map((l, i) => `${String(a + i + 1).padStart(6)}\t${l}`).join("\n") + "\nThe text must match the file exactly, including whitespace.";
}

// Syntax gate: only reports an error the edit introduced (the file parsed before, not after).
function syntaxError(path: string, content: string): string | undefined {
  const ext = extname(path).toLowerCase();
  if (ext === ".json") { try { JSON.parse(content); return undefined; } catch (e) { return (e as Error).message; } }
  if (ext === ".py") {
    const r = spawnSync("python3", ["-I", "-c", "import ast,sys\ntry:\n ast.parse(sys.stdin.read())\nexcept SyntaxError as e:\n print(f'{e.msg} (line {e.lineno})');sys.exit(3)"], { input: content, encoding: "utf8", timeout: 5000 });
    if (r.error || r.status === null) return undefined; // no python here: the gate is silent, not wrong
    return r.status === 3 ? r.stdout.trim() : undefined;
  }
  return undefined;
}

function atomicWrite(path: string, content: string, mode?: number) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${dirname(path)}/.${basename(path)}.${process.pid}.tmp`;
  writeFileSync(tmp, content);
  if (mode !== undefined) chmodSync(tmp, mode);
  renameSync(tmp, path);
}

function changeSummary(before: string, after: string): string {
  const a = before.split("\n"), b = after.split("\n");
  let s = 0; while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length, eb = b.length; while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const region = b.slice(s, eb), shown = region.slice(0, 12);
  return `lines ${s + 1}-${Math.max(s + 1, eb)} now:\n` + shown.map((l, i) => `${String(s + 1 + i).padStart(6)}\t${l}`).join("\n") + (region.length > 12 ? `\n  …(${region.length - 12} more changed lines)` : "");
}

export const editTool: ToolDef<EditArgs> = {
  name: "edit", schema: editArgs as unknown as z.ZodType<EditArgs>, effect: "write", readOnly: false,
  description: "Edit a file by replacing text. Give path and old_text/new_text (old_text must match exactly one place, or set replace_all), or an edits array applied atomically (all or none). Read the file first. Never use placeholders like '... existing code ...'.",
  access: (a, ctx) => ({ reads: [], writes: [abs(a.path, ctx)] }),
  summary: (a) => `edit ${a.path}`,
  async run(a, ctx): Promise<ToolOutput> {
    const p = abs(a.path, ctx);
    if (!existsSync(p)) return fail(`No such file: ${a.path}. To create a file use write.`);
    const original = readFileSync(p, "utf8");
    const seen = ctx.seen.get(p);
    if (!seen) return fail(`You have not read ${a.path} in this session. Read it first so the edit is based on its current content.`);
    if (seen.hash !== sha(original)) return fail(`${a.path} changed since you read it. Read it again, then retry the edit.`);
    const edits = a.edits ?? [{ old_text: a.old_text!, new_text: a.new_text!, replace_all: a.replace_all }];
    const r = applyEdits(original, edits, ctx.editVariant);
    if (!r.ok) return fail(`Edit to ${a.path} failed: ${r.error}`);
    if (ctx.editVariant === "ladder") {
      const was = syntaxError(p, original);
      if (was === undefined) { const now = syntaxError(p, r.content); if (now) return fail(`Edit to ${a.path} would introduce a syntax error: ${now}\nNo edits were applied.`); }
    }
    atomicWrite(p, r.content, statSync(p).mode & 0o777);
    ctx.seen.set(p, { hash: sha(r.content) });
    const note = r.rungs.some((x) => x !== "exact") ? ` (matched after ignoring ${[...new Set(r.rungs.filter((x) => x !== "exact"))].join(", ")})` : "";
    const change: FileChange = { path: p, op: "modify", before: original, after: r.content };
    return { ...text(`Edited ${a.path}: ${r.replacements} replacement${r.replacements === 1 ? "" : "s"}${note}; ${changeSummary(original, r.content)}`), fileChanges: [change] };
  },
};

const writeArgs = z.object({ path: z.string(), content: z.string() });
export const writeTool: ToolDef<z.infer<typeof writeArgs>> = {
  name: "write", schema: writeArgs, effect: "write", readOnly: false,
  description: "Create a file, or replace one you have read, with the given full content. Prefer edit for changes to existing files.",
  access: (a, ctx) => ({ reads: [], writes: [abs(a.path, ctx)] }),
  summary: (a) => `write ${a.path}`,
  async run(a, ctx): Promise<ToolOutput> {
    const p = abs(a.path, ctx);
    const exists = existsSync(p);
    let before: string | undefined;
    if (exists) {
      if (statSync(p).isDirectory()) return fail(`${a.path} is a directory.`);
      before = readFileSync(p, "utf8");
      const seen = ctx.seen.get(p);
      if (!seen) return fail(`${a.path} already exists and you have not read it. Read it first, or use edit.`);
      if (seen.hash !== sha(before)) return fail(`${a.path} changed since you read it. Read it again first.`);
      if (hasPlaceholder(a.content) && !hasPlaceholder(before)) return fail(`content contains a placeholder such as "... existing code ...". Write the whole file.`);
    }
    if (ctx.editVariant === "ladder" && (before === undefined || syntaxError(p, before) === undefined)) {
      const e = syntaxError(p, a.content); if (e) return fail(`Write to ${a.path} would produce a syntax error: ${e}\nNothing was written.`);
    }
    atomicWrite(p, a.content, exists ? statSync(p).mode & 0o777 : undefined);
    ctx.seen.set(p, { hash: sha(a.content) });
    const change: FileChange = { path: p, op: exists ? "modify" : "create", ...(before !== undefined ? { before } : {}), after: a.content };
    return { ...text(`${exists ? "Replaced" : "Created"} ${a.path} (${a.content.split("\n").length} lines)`), fileChanges: [change] };
  },
};
export type { ToolContext };
