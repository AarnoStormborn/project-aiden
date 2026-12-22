// Grouping and sorting for the Traces list: pure, so it is tested without a screen.
export interface Hit { id: string; title: string; cwd: string; model?: string; updated: string; turns: number; costUsd: number; errors: number; status: string; snippet?: string }
export type GroupBy = "project" | "day" | "none";
export type SortBy = "updated" | "cost" | "errors" | "turns";
export interface Group { key: string; title: string; path?: string; rows: Hit[]; cost: number; errors: number; turns: number; updated: string }

const NUM: Record<Exclude<SortBy, "updated">, (h: Hit) => number> = { cost: (h) => h.costUsd, errors: (h) => h.errors, turns: (h) => h.turns };
/** Biggest or newest first: what a person looking for the expensive or broken session wants on top. */
export const sortHits = (hits: Hit[], by: SortBy) => [...hits].sort((a, b) => (by === "updated" ? b.updated.localeCompare(a.updated) : NUM[by](b) - NUM[by](a) || b.updated.localeCompare(a.updated)));

/** Day buckets are in the viewer's local time, so "Today" means today where they are. */
export function dayBucket(iso: string, now = new Date()): string {
  const d = new Date(iso); const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(now) - start(d)) / 86_400_000);
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : days < 7 ? "This week" : "Older";
}
const DAY_ORDER = ["Today", "Yesterday", "This week", "Older"];

export function groupHits(hits: Hit[], by: GroupBy, sort: SortBy, now = new Date()): Group[] {
  const sorted = sortHits(hits, sort); const map = new Map<string, Group>();
  for (const h of sorted) {
    const key = by === "project" ? h.cwd : by === "day" ? dayBucket(h.updated, now) : "all";
    let g = map.get(key); if (!g) { g = { key, title: by === "project" ? (h.cwd.split("/").filter(Boolean).pop() ?? h.cwd) : by === "day" ? key : "All sessions", ...(by === "project" ? { path: h.cwd } : {}), rows: [], cost: 0, errors: 0, turns: 0, updated: h.updated }; map.set(key, g); }
    g.rows.push(h); g.cost += h.costUsd; g.errors += h.errors; g.turns += h.turns; if (h.updated > g.updated) g.updated = h.updated;
  }
  const groups = [...map.values()];
  if (by === "day") return groups.sort((a, b) => DAY_ORDER.indexOf(a.key) - DAY_ORDER.indexOf(b.key));
  // Groups follow the same sort as the rows, using their totals, so sorting by cost puts the dearest project first.
  const weight: Record<SortBy, (g: Group) => number> = { updated: () => 0, cost: (g) => g.cost, errors: (g) => g.errors, turns: (g) => g.turns };
  return groups.sort((a, b) => weight[sort](b) - weight[sort](a) || b.updated.localeCompare(a.updated));
}
