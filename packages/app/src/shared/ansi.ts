// A small ANSI reader for the Terminal tab: colours (the 16 standard ones), bold, dim, italic, underline, and carriage returns
// (a progress bar that rewrites its line). Every other escape sequence is dropped, never shown as garbage. There is no pty, so
// cursor movement does not occur; commands that want it get TERM=dumb from the server.
export interface AnsiSpan { text: string; fg?: number; bold?: boolean; dim?: boolean; italic?: boolean; underline?: boolean }
const CSI = /\x1b\[([0-9;?]*)([ -/]*)([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Za-z0-9]|\x1b[=>78MNDEHc]/g;

export function ansiLines(text: string): AnsiSpan[][] {
  const lines: AnsiSpan[][] = [[]]; let st: Omit<AnsiSpan, "text"> = {};
  const put = (s: string) => { if (!s) return; const line = lines[lines.length - 1]!; const last = line[line.length - 1]; if (last && last.fg === st.fg && last.bold === st.bold && last.dim === st.dim && last.italic === st.italic && last.underline === st.underline) last.text += s; else line.push({ text: s, ...st }); };
  let i = 0; let m: RegExpExecArray | null; CSI.lastIndex = 0;
  const chunk = (s: string) => { for (const ch of s.split(/(\r\n|\n|\r)/)) { if (ch === "\n" || ch === "\r\n") lines.push([]); else if (ch === "\r") lines[lines.length - 1] = []; else put(ch.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "")); } };
  while ((m = CSI.exec(text))) {
    chunk(text.slice(i, m.index)); i = CSI.lastIndex;
    if (m[3] === "m") for (const code of (m[1] || "0").split(";").map(Number)) {
      if (code === 0) st = {}; else if (code === 1) st = { ...st, bold: true }; else if (code === 2) st = { ...st, dim: true }; else if (code === 3) st = { ...st, italic: true }; else if (code === 4) st = { ...st, underline: true };
      else if (code === 22) { const { bold, dim, ...r } = st; void bold; void dim; st = r; } else if (code >= 30 && code <= 37) st = { ...st, fg: code - 30 }; else if (code >= 90 && code <= 97) st = { ...st, fg: code - 90 + 8 }; else if (code === 39) { const { fg, ...r } = st; void fg; st = r; }
    }
  }
  chunk(text.slice(i)); return lines;
}
