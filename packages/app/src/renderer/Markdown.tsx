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

/** Reveal `target` a few characters per frame instead of in the lumps the network delivers. The step grows with the backlog
 *  (a tenth of it per frame), so a slow stream reads like typing and a burst catches up in about a fifth of a second, never
 *  falling far behind. Starts from what is already there, so opening a session mid-stream does not replay it. */
export function useSmoothText(target: string, enabled = true): string {
  const [shown, setShown] = useState(target.length); const want = useRef(target); want.current = target;
  useEffect(() => {
    if (!enabled) return; let raf = 0;
    const tick = () => {
      setShown((n) => {
        const len = want.current.length; if (n > len) return len; // the text was replaced by something shorter
        if (n === len) return n; return Math.min(len, n + Math.max(1, Math.ceil((len - n) / 10)));
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick); return () => cancelAnimationFrame(raf);
  }, [enabled]);
  return enabled ? target.slice(0, Math.min(shown, target.length)) : target;
}

/** Streaming text: committed blocks render as markdown, the unfinished last block as plain text (spec 03 §2). */
export function StreamingMarkdown({ text, smooth = true }: { text: string; smooth?: boolean }) {
  const { stable, pending } = splitStable(useSmoothText(text, smooth));
  return <div className="md streaming">{stable ? <Markdown text={stable} /> : null}{pending.trim() ? <pre className="pending">{pending}</pre> : null}</div>;
}
