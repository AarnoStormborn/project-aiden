export const money = (v: number) => (v === 0 ? "$0" : v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(2)}`);
export const tokens = (n: number) => (n >= 10_000 ? `${(n / 1000).toFixed(0)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
export const secs = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} m ${Math.round((ms % 60_000) / 1000)} s`);
export const ago = (iso: string, now = Date.now()) => { const s = Math.max(0, (now - Date.parse(iso)) / 1000); return s < 60 ? "just now" : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`; };
export const base = (p: string) => p.split("/").filter(Boolean).at(-1) ?? p;

/** Shorten a long path in the middle, keeping the start (which drive or home) and the end (the folder name). */
export function midTruncate(s: string, max = 56): string { if (s.length <= max) return s; const tail = Math.ceil(max * 0.62), head = max - tail - 1; return `${s.slice(0, head)}…${s.slice(s.length - tail)}`; }
