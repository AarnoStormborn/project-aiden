// @vitest-environment jsdom
// Traces: grouped by project or day, sorted, collapsible, and kept across leaving the page.
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { dayBucket, groupHits, sortHits, type Hit } from "../src/renderer/traceGroups.ts";
import { Traces } from "../src/renderer/Traces.tsx";
import { Store } from "../src/renderer/store.ts";

afterEach(() => { cleanup(); localStorage.clear(); });
const H = (id: string, cwd: string, updated: string, over: Partial<Hit> = {}): Hit => ({ id, title: `task ${id}`, cwd, model: "claude-haiku-5-5", updated, turns: 1, costUsd: 0.001, errors: 0, status: "done", ...over });
const NOW = new Date("2026-12-21T12:00:00");

describe("grouping", () => {
  const hits = [H("a", "/w/app", "2026-12-21T09:00:00", { costUsd: 0.5 }), H("b", "/w/site", "2026-12-20T09:00:00", { errors: 2 }), H("c", "/w/app", "2026-12-10T09:00:00", { costUsd: 0.1 })];
  test("by project, each folder is one group with summed cost, turns and errors, newest group first", () => {
    const g = groupHits(hits, "project", "updated", NOW); expect(g.map((x) => x.title)).toEqual(["app", "site"]);
    expect(g[0]!.rows.map((r) => r.id)).toEqual(["a", "c"]); expect(g[0]!.cost).toBeCloseTo(0.6); expect(g[1]!.errors).toBe(2); expect(g[0]!.turns).toBe(2);
  });
  test("by day, buckets run Today, Yesterday, This week, Older in that order", () => {
    expect(groupHits(hits, "day", "updated", NOW).map((x) => x.title)).toEqual(["Today", "Yesterday", "Older"]);
    expect(dayBucket("2026-12-17T09:00:00", NOW)).toBe("This week"); expect(dayBucket("2026-12-21T00:01:00", NOW)).toBe("Today");
  });
  test("with no grouping there is one group holding every row", () => { const g = groupHits(hits, "none", "updated", NOW); expect(g).toHaveLength(1); expect(g[0]!.rows).toHaveLength(3); });
  test("sorting by cost puts the dearest first, and ties fall back to newest", () => {
    expect(sortHits(hits, "cost").map((h) => h.id)).toEqual(["a", "c", "b"]); expect(sortHits([H("x", "/", "2026-01-01T00:00:00"), H("y", "/", "2026-02-01T00:00:00")], "cost").map((h) => h.id)).toEqual(["y", "x"]);
  });
});

function page(hits: Hit[]) {
  const rpc: any = { call: vi.fn(async (m: string) => (m === "trace.search" ? { hits, total: hits.length } : {})), onNotify() {}, onStatus() {} };
  const s = new Store(rpc); s.set({ connected: true }); return s;
}
const two = [H("a", "/w/app", new Date().toISOString()), H("b", "/w/app", new Date().toISOString()), H("c", "/w/site", new Date().toISOString(), { errors: 1 })];

describe("traces page", () => {
  test("it opens grouped by project with a header per folder showing counts, and the count line says how many projects", async () => {
    render(<Traces store={page(two)} />); await screen.findByText("task a");
    const heads = screen.getAllByRole("button", { expanded: true }); expect(heads.map((b) => b.textContent)).toEqual([expect.stringContaining("app"), expect.stringContaining("site")]);
    expect(screen.getByText("3 sessions across 2 projects")).toBeTruthy(); expect(within(heads[0]!).getByText("2 sessions")).toBeTruthy();
  });
  test("collapsing a group hides its rows, is remembered after a reload, and a search shows matching groups open", async () => {
    const s = page(two); const { unmount } = render(<Traces store={s} />); await screen.findByText("task a"); fireEvent.click(screen.getAllByRole("button", { expanded: true })[0]!);
    expect(screen.queryByText("task a")).toBeNull(); expect(screen.getByText("task c")).toBeTruthy(); unmount();
    const again = page(two); render(<Traces store={again} />); await screen.findByText("task c"); expect(screen.queryByText("task a")).toBeNull();
    again.setTraces({ q: "task" }); await waitFor(() => expect(screen.getAllByTestId("trace-row")).toHaveLength(3)); // the collapsed group opened for the search
  });
  test("the query and the open trace survive leaving the page", async () => {
    const s = page(two); const { unmount } = render(<Traces store={s} />); await screen.findByText("task a"); fireEvent.change(screen.getByLabelText("Search sessions"), { target: { value: "calc" } }); unmount();
    render(<Traces store={s} />); expect((screen.getByLabelText("Search sessions") as HTMLInputElement).value).toBe("calc");
  });
  test("Down arrow moves from a group header to its first row, and Left closes the group", async () => {
    render(<Traces store={page(two)} />); await screen.findByText("task a"); const head = screen.getAllByRole("button", { expanded: true })[0]!; head.focus();
    fireEvent.keyDown(head, { key: "ArrowDown" }); expect(document.activeElement?.getAttribute("data-testid")).toBe("trace-row");
    head.focus(); fireEvent.keyDown(head, { key: "ArrowLeft" }); expect(screen.queryByText("task a")).toBeNull();
  });
  test("an empty list says what to do, and a search with no hits offers to clear it", async () => {
    const s = page([]); render(<Traces store={s} />); await screen.findByText(/No traces yet/); s.setTraces({ q: "zzz" }); await screen.findByText(/No session matches/); fireEvent.click(screen.getByText("Clear the search")); expect(s.state.traces.q).toBe("");
  });
  test("a search wraps the matched text in a mark, and Down from the search box enters the list", async () => {
    const s = page(two); s.setTraces({ q: "task" }); render(<Traces store={s} />); await screen.findAllByText("task", { selector: "mark" });
    fireEvent.keyDown(screen.getByLabelText("Search sessions"), { key: "ArrowDown" }); expect(document.activeElement?.hasAttribute("data-nav")).toBe(true);
  });
});
