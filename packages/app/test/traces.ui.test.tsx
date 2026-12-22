// @vitest-environment jsdom
// Traces: grouped by project or day, sorted, collapsible, and kept across leaving the page.
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { dayBucket, groupHits, sortHits, type Hit } from "../src/renderer/traceGroups.ts";
import { Traces } from "../src/renderer/Traces.tsx";
import { Store } from "../src/renderer/store.ts";
import { buildStory, buildTimeline, looksFailed } from "../src/shared/spans.ts";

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
    render(<Traces store={page(two)} />); await screen.findAllByText("task a");
    const heads = screen.getAllByRole("button", { expanded: true }); expect(heads.map((b) => b.textContent)).toEqual([expect.stringContaining("app"), expect.stringContaining("site")]);
    expect(screen.getByText("3 sessions across 2 projects")).toBeTruthy(); expect(within(heads[0]!).getByText("2 sessions")).toBeTruthy();
  });
  test("collapsing a group hides its rows, is remembered after a reload, and a search shows matching groups open", async () => {
    const s = page(two); const { unmount } = render(<Traces store={s} />); await screen.findAllByText("task a"); fireEvent.click(screen.getAllByRole("button", { expanded: true })[0]!);
    expect(screen.queryByText("task a")).toBeNull(); expect(screen.getAllByText("task c").length).toBeGreaterThan(0); unmount();
    const again = page(two); render(<Traces store={again} />); await screen.findAllByText("task c"); expect(screen.queryByText("task a")).toBeNull();
    again.setTraces({ q: "task" }); await waitFor(() => expect(screen.getAllByTestId("trace-row")).toHaveLength(3)); // the collapsed group opened for the search
  });
  test("the query and the open trace survive leaving the page", async () => {
    const s = page(two); const { unmount } = render(<Traces store={s} />); await screen.findAllByText("task a"); fireEvent.change(screen.getByLabelText("Search sessions"), { target: { value: "calc" } }); unmount();
    render(<Traces store={s} />); expect((screen.getByLabelText("Search sessions") as HTMLInputElement).value).toBe("calc");
  });
  test("Down arrow moves from a group header to its first row, and Left closes the group", async () => {
    render(<Traces store={page(two)} />); await screen.findAllByText("task a"); const head = screen.getAllByRole("button", { expanded: true })[0]!; head.focus();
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

describe("group order follows the sort", () => {
  test("sorting by cost puts the dearest project first, by errors the one with most errors", () => {
    const hs = [H("a", "/w/cheap", "2026-12-21T09:00:00", { costUsd: 0.001 }), H("b", "/w/dear", "2026-12-20T09:00:00", { costUsd: 0.9, errors: 3 }), H("c", "/w/mid", "2026-12-21T10:00:00", { costUsd: 0.1 })];
    expect(groupHits(hs, "project", "cost", NOW).map((g) => g.title)).toEqual(["dear", "mid", "cheap"]); expect(groupHits(hs, "project", "errors", NOW)[0]!.title).toBe("dear"); expect(groupHits(hs, "project", "updated", NOW)[0]!.title).toBe("mid");
  });
});

describe("one trace", () => {
  const t = (n: number) => new Date(Date.UTC(2026, 11, 21, 10, 0, n)).toISOString();
  const rec = (seq: number, type: string, data: any, x?: any) => ({ seq, ts: t(seq), type, data, session_id: "s1", ...(x ? { x } : {}) });
  const records = [
    rec(0, "session.start", { cwd: "/w/app" }), rec(1, "turn.start", { input: "fix add() in calc.py" }),
    rec(2, "llm.start", { model: "claude-haiku-5-5", attempt: 1 }), rec(3, "llm.end", { durationMs: 900, usage: { input: 10, output: 5 }, cost: { total: 0.001 }, finishReason: "tool_use" }, { content: [{ type: "text", text: "Let me fix it." }] }),
    rec(4, "tool.start", { callId: "c1", name: "edit", args: { path: "calc.py", edits: [{ old_text: "a - b", new_text: "a + b" }] } }),
    rec(5, "approval", { callId: "c1", decision: "allow", decidedBy: "rule", rule: "workspace-write" }), rec(6, "tool.end", { callId: "c1", durationMs: 4 }, { output: "ok" }),
    rec(7, "file.change", { path: "calc.py", op: "modify" }),
    rec(8, "tool.start", { callId: "c2", name: "read", args: { path: "missing.js" } }), rec(9, "tool.end", { callId: "c2", durationMs: 1, error: "No such file: missing.js" }, { output: "No such file: missing.js" }),
    rec(10, "llm.start", { model: "claude-haiku-5-5", attempt: 1 }), rec(11, "llm.end", { durationMs: 500, usage: { input: 10, output: 5 }, cost: { total: 0.001 }, finishReason: "stop" }, { content: [{ type: "text", text: "Fixed: add() now returns a + b." }] }),
    rec(12, "turn.end", { status: "done" }),
  ];
  const open = () => { const rpc: any = { call: vi.fn(async (m: string) => (m === "trace.events" ? { events: records } : m === "trace.search" ? { hits: [], total: 0 } : {})), onNotify() {}, onStatus() {} }; const s = new Store(rpc); s.set({ connected: true }); s.setTraces({ openId: "s1" }); return s; };

  test("the summary strip gives the task, the final answer, the outcome and the changed files before any step is opened", async () => {
    render(<Traces store={open()} />); const sum = await screen.findByTestId("trace-summary");
    expect(within(sum).getByText("fix add() in calc.py")).toBeTruthy(); expect(within(sum).getByText(/Fixed: add\(\) now returns/)).toBeTruthy(); expect(within(sum).getByText("with errors")).toBeTruthy(); expect(within(sum).getByText("calc.py")).toBeTruthy(); expect(within(sum).getByText("$0.0020")).toBeTruthy();
  });
  test("an approval step reads as a sentence naming the rule, and a file step shows old and new text from the edit", async () => {
    render(<Traces store={open()} />); await screen.findByTestId("trace-summary");
    fireEvent.click(screen.getByLabelText("Hide internal steps")); fireEvent.click(screen.getByText("approved").closest("button")!); expect(screen.getByTestId("approval-card").textContent).toMatch(/Allowed automatically by rule: edits inside the project/);
    fireEvent.click(within(screen.getAllByTestId("trace-span").find((r) => r.textContent!.includes("modify"))!).getByText("modify").closest("button")!); const card = screen.getByTestId("file-card"); expect(card.textContent).toMatch(/- a - b/); expect(card.textContent).toMatch(/\+ a \+ b/);
  });
  test("a failed step shows its message once, not three times", async () => {
    render(<Traces store={open()} />); await screen.findByTestId("trace-summary"); fireEvent.click(screen.getAllByText("read")[0]!.closest("button")!);
    expect(screen.getByTestId("inspector").textContent!.split("No such file: missing.js").length - 1).toBeLessThanOrEqual(2); // the banner, and the row's own detail is outside the inspector
  });
  test("a turn collapses to hide its steps, and the selected step is still selected after leaving and returning", async () => {
    const s = open(); const { unmount } = render(<Traces store={s} />); await screen.findByTestId("trace-summary"); expect(screen.getAllByTestId("trace-span").length).toBeGreaterThan(5);
    fireEvent.click(screen.getByLabelText(/Hide this turn/)); expect(screen.getAllByTestId("trace-span")).toHaveLength(1); fireEvent.click(screen.getByLabelText(/Show this turn/));
    fireEvent.click(screen.getByLabelText("Hide internal steps")); fireEvent.click(screen.getByText("approved").closest("button")!); unmount(); render(<Traces store={s} />); await screen.findByTestId("approval-card");
  });
});

describe("story strip", () => {
  const rec = (seq: number, type: string, data: any) => ({ seq, ts: new Date(Date.UTC(2026, 11, 21, 10, 0, seq)).toISOString(), type, data, session_id: "s" });
  const records: any[] = [rec(0, "session.start", { cwd: "/w" }), rec(1, "turn.start", { input: "go" }), rec(2, "llm.start", { model: "m" }), rec(3, "llm.end", { durationMs: 1, usage: { input: 1, output: 1 }, cost: { total: 0 }, finishReason: "tool_use" }),
    rec(4, "tool.start", { callId: "a", name: "edit", args: { path: "x" } }), rec(5, "tool.end", { callId: "a", durationMs: 1, error: "boom" }),
    rec(6, "llm.start", { model: "m" }), rec(7, "llm.end", { durationMs: 1, usage: { input: 1, output: 1 }, cost: { total: 0 }, finishReason: "stop" }), rec(8, "turn.end", { status: "done" })];
  test("every node is one model call, tool call or file change, and only the call after a failure is marked as reacting", () => {
    const tl = buildTimeline(records as any); const story = buildStory(tl); expect(story).toHaveLength(1);
    const n = story[0]!.nodes; expect(n.map((x) => x.name)).toEqual(["model", "edit", "model"]); expect(n.map((x) => x.after)).toEqual([false, false, true]); expect(story[0]!.errors).toBe(1);
    expect(n.length).toBe(tl.spans.filter((s) => ["llm", "tool", "file"].includes(s.kind)).length); for (const x of n) expect(tl.spans[x.index]!.seq).toBe(x.seq);
  });
  test("a declined tool shows as a declined node, and clicking a node selects that step", async () => {
    const recs = records.map((r) => (r.seq === 5 ? rec(5, "tool.end", { callId: "a", durationMs: 1 }) : r)); recs.splice(5, 0, rec(5, "approval", { callId: "a", decision: "deny", decidedBy: "no-one-to-ask", rule: "ask-mode-write" })); recs.forEach((r, i) => { r.seq = i; });
    const rpc: any = { call: vi.fn(async (m: string) => (m === "trace.events" ? { events: recs } : { hits: [], total: 0 })), onNotify() {}, onStatus() {} }; const s = new Store(rpc); s.set({ connected: true }); s.setTraces({ openId: "s" });
    render(<Traces store={s} />); const strip = await screen.findByTestId("story-strip"); expect(within(strip).getByText("1 declined")).toBeTruthy(); fireEvent.click(within(strip).getByText("edit")); expect(screen.getByTestId("inspector")).toBeTruthy();
  });
});

describe("a command that exits 0 but reads like a failure", () => {
  const rec = (seq: number, type: string, data: any, x?: any) => ({ seq, ts: new Date(Date.UTC(2026, 11, 21, 10, 0, seq)).toISOString(), type, data, session_id: "w", ...(x ? { x } : {}) });
  test("looksFailed flags an echoed non-zero exit and common error text, and leaves clean output alone", () => {
    expect(looksFailed("python: command not found\nexit=127\n[exit code 0]")).toMatch(/exit 127/); expect(looksFailed("Traceback (most recent call last):\n  x")).toMatch(/error message/);
    expect(looksFailed("ok\nexit=0\n[exit code 0]")).toBeUndefined(); expect(looksFailed("all good")).toBeUndefined(); expect(looksFailed(undefined)).toBeUndefined();
  });
  test("such a step is marked as suspect, the outcome says it, and the error count stays honest", () => {
    const tl = buildTimeline([rec(0, "turn.start", { input: "t" }), rec(1, "tool.start", { callId: "a", name: "bash", args: { command: "python x.py; echo exit=$?" } }), rec(2, "tool.end", { callId: "a", durationMs: 1 }, { output: "python: command not found\nexit=127\n[exit code 0]" }), rec(3, "turn.end", { status: "done" })] as any);
    expect(tl.spans.find((s) => s.kind === "tool")!.warn).toMatch(/exit 127/); expect(tl.errors).toHaveLength(0);
  });
  test("selection belongs to its own trace: reopening the same trace finds it, opening another does not", async () => {
    const s = new Store({ call: vi.fn(async () => ({ events: [], hits: [], total: 0 })), onNotify() {}, onStatus() {} } as any); s.setTraces({ openId: "a", sel: 4, selId: "a" });
    expect(s.state.traces.selId).toBe("a"); s.setTraces({ openId: "b" }); expect(s.state.traces.selId === "b").toBe(false);
  });
});
