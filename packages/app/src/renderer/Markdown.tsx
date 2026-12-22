// Markdown to React elements, never to an HTML string: model output is untrusted, so nothing here can inject markup.
// Links are shown only if they are http(s); raw HTML in the text is shown as text.
import { Fragment, memo, useEffect, useRef, useState, type ReactNode } from "react";
import { CopyButton } from "./Copy.tsx";
import { marked, splitStable, type Token } from "../shared/markdown.ts";

const safeHref = (h: string) => /^https?:\/\//i.test(h) ? h : undefined;

function inline(tokens: Token[] | undefined, key = "i"): ReactNode {
  return (tokens ?? []).map((t: any, i) => {
    const k = `${key}${i}`;
    switch (t.type) {
      case "text": return t.tokens ? <Fragment key={k}>{inline(t.tokens, k)}</Fragment> : <Fragment key={k}>{t.text}</Fragment>;
      case "escape": return <Fragment key={k}>{t.text}</Fragment>;
      case "strong": return <strong key={k}>{inline(t.tokens, k)}</strong>;
      case "em": return <em key={k}>{inline(t.tokens, k)}</em>;
      case "del": return <del key={k}>{inline(t.tokens, k)}</del>;
      case "codespan": return <code key={k}>{t.text}</code>;
      case "br": return <br key={k} />;
      case "link": { const h = safeHref(t.href); return h ? <a key={k} href={h} target="_blank" rel="noreferrer noopener">{inline(t.tokens, k)}</a> : <span key={k} title={t.href}>{inline(t.tokens, k)}</span>; }
      case "image": return <span key={k}>[image: {t.text}]</span>;
      default: return <Fragment key={k}>{t.raw}</Fragment>; // html and anything unknown: as text
    }
  });
}

function block(tokens: Token[], key = "b"): ReactNode {
  return tokens.map((t: any, i) => {
    const k = `${key}${i}`;
    switch (t.type) {
      case "space": return null;
      case "paragraph": return <p key={k}>{inline(t.tokens, k)}</p>;
      case "heading": { const H = `h${Math.min(6, t.depth)}` as "h1"; return <H key={k}>{inline(t.tokens, k)}</H>; }
      case "code": return <div key={k} className="withcopy"><pre data-lang={t.lang || undefined}><code>{t.text}</code></pre><CopyButton text={t.text} label="Copy the code" /></div>;
      case "blockquote": return <blockquote key={k}>{block(t.tokens, k)}</blockquote>;
      case "hr": return <hr key={k} />;
      case "list": { const L = t.ordered ? "ol" : "ul"; return <L key={k} {...(t.ordered && t.start !== 1 ? { start: t.start } : {})}>{t.items.map((it: any, j: number) => <li key={j}>{it.task ? <input type="checkbox" checked={!!it.checked} readOnly /> : null}{block(it.tokens, `${k}.${j}`)}</li>)}</L>; }
      case "table": return <table key={k}><thead><tr>{t.header.map((c: any, j: number) => <th key={j}>{inline(c.tokens, `${k}h${j}`)}</th>)}</tr></thead><tbody>{t.rows.map((r: any[], j: number) => <tr key={j}>{r.map((c, m) => <td key={m}>{inline(c.tokens, `${k}${j}.${m}`)}</td>)}</tr>)}</tbody></table>;
      case "text": return <Fragment key={k}>{t.tokens ? inline(t.tokens, k) : t.text}</Fragment>;
      default: return <p key={k}>{t.raw}</p>; // html blocks and unknown tokens: as text
    }
  });
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return <div className="md">{block(marked.lexer(text) as Token[])}</div>;
});

/** Streamed text is revealed at a steady pace, never faster than MAX_CPS characters a second (the owner asked for an upper bound, none below).
 *  Speed follows the backlog (a quarter second's worth) so a trickle reads like typing and a burst is spread out rather than dumped.
 *  MAX_CPS is a guess at a comfortable reading-while-streaming pace (about 40 words a second); MIN_CPS only stops the last characters
 *  from taking forever. If the new text extends what is already shown (the live text becomes the final answer), the reveal carries on
 *  from where it was; text replaced by something different restarts at the common start. Opening a session starts fully shown: no replay. */
export const MAX_CPS = 200, MIN_CPS = 12;
export function useSmoothText(target: string, enabled = true): string {
  const [, redraw] = useState(0); const ref = useRef({ shown: target.length, last: target, t: 0 }); const s = ref.current;
  if (s.last !== target) { const m = Math.min(s.last.length, target.length); let i = 0; while (i < m && s.last.charCodeAt(i) === target.charCodeAt(i)) i++; s.shown = Math.min(s.shown, i); s.last = target; }
  useEffect(() => {
    if (!enabled) return; let raf = 0; s.t = 0;
    const tick = (ts: number) => {
      const dt = s.t ? Math.min(1, (ts - s.t) / 1000) : 1 / 60; s.t = ts; const len = s.last.length;
      if (s.shown < len) { const backlog = len - s.shown; s.shown = Math.min(len, s.shown + Math.min(MAX_CPS, Math.max(MIN_CPS, backlog * 4)) * dt); redraw((n) => n + 1); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick); return () => cancelAnimationFrame(raf);
  }, [enabled, s]);
  return enabled ? target.slice(0, Math.floor(s.shown)) : target;
}

/** The unfinished last block, read as markdown: a bold or code mark that has not closed yet is closed for display, so a half-written list or
 *  sentence does not show stray asterisks while it is still being revealed. Display only; the text itself is never changed. */
export function closeOpenMarks(s: string): string {
  let out = s; if ((out.match(/\*\*/g) ?? []).length % 2) out += "**"; if ((out.match(/`/g) ?? []).length % 2) out += "`"; return out;
}

/** Streaming text: committed blocks render as markdown, the unfinished last block as plain text (spec 03 §2). */
export function StreamingMarkdown({ text, smooth = true, final = false }: { text: string; smooth?: boolean; /** the turn is over: once everything is revealed, show the finished markdown (the last block is no longer "pending") */ final?: boolean }) {
  const shown = useSmoothText(text, smooth); if (final && shown.length >= text.length) return <Markdown text={text} />;
  const { stable, pending } = splitStable(shown);
  return <div className={`md streaming${shown.length < text.length ? " revealing" : ""}`}>{stable ? <Markdown text={stable} /> : null}{pending.trim() ? (/^\s*(```|~~~)/.test(pending) ? <pre className="pending">{pending}</pre> : <div className="pending-md"><Markdown text={closeOpenMarks(pending)} /></div>) : null}</div>;
}
