// Streaming markdown: text is committed at block boundaries. Everything before the last block is final and never
// changes as more text arrives (so nothing reflows); the last block, which may be an unfinished table or code fence,
// is held back and shown as plain text until it is complete (spec 03 §2, carried over from v1).
import { marked, type Token } from "marked";

export interface Split { stable: string; pending: string }

export function splitStable(text: string): Split {
  const toks = marked.lexer(text) as Token[];
  const meaningful = toks.map((t, i) => ({ t, i })).filter((x) => x.t.type !== "space");
  if (meaningful.length === 0) return { stable: "", pending: text };
  const last = meaningful[meaningful.length - 1]!;
  // an unclosed code fence is a single code token that lacks its closing line: it is pending as a whole
  const offset = toks.slice(0, last.i).reduce((n, t) => n + t.raw.length, 0);
  return { stable: text.slice(0, offset), pending: text.slice(offset) };
}

/** Whether a finished text should be treated as fully committed (a turn that has ended has no pending part). */
export const finalSplit = (text: string): Split => ({ stable: text, pending: "" });
export { marked };
export type { Token };
