// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Traces, TraceView } from "../src/renderer/Traces.tsx";
import { VirtualList } from "../src/renderer/VirtualList.tsx";
import { Store } from "../src/renderer/store.ts";
import type { Rec } from "../src/shared/model.ts";

afterEach(cleanup);
const rec = (seq: number, type: string, data: any, x?: any): Rec => ({ seq, type, ts: `2026-12-19T10:00:${String(seq).padStart(2, "0")}Z`, session_id: "s1", data, ...(x ? { x } : {}) });
const records: Rec[] = [rec(0, "session.start", { cwd: "/p" }), rec(1, "turn.start", { input: "fix it" }), rec(2, "llm.start", { model: "m", attempt: 1 }), rec(3, "llm.end", { usage: { input: 10, output: 2 }, cost: { total: 0.001 }, durationMs: 800, finishReason: "toolUse" }, { content: [{ type: "text", text: "Running." }] }),
  rec(4, "tool.start", { callId: "a", name: "bash", args: { command: "ls" } }), rec(5, "tool.end", { callId: "a", durationMs: 30 }, { output: "file1" }),
  rec(6, "tool.start", { callId: "b", name: "bash", args: { command: "boom" } }), rec(7, "tool.end", { callId: "b", durationMs: 12, error: "exit 2" }, { output: "bad" }), rec(8, "turn.end", { status: "done" })];
const fake = (handlers: Record<string, (p: any) => any>) => { const rpc: any = { call: vi.fn(async (m: string, p: any) => { if (!handlers[m]) throw new Error("unexpected " + m); return handlers[m](p); }), onNotify() {}, onStatus() {} }; const s = new Store(rpc); s.set({ connected: true }); return { store: s, rpc }; };

describe("virtual list", () => {
  test("ten thousand rows put only the visible window in the DOM, and scrolling moves the window", () => {
    render(<VirtualList count={10_000} rowHeight={26} height={520} render={(i) => <span>row {i}</span>} />);
    const n = screen.getByTestId("vlist").querySelectorAll("span").length; expect(n).toBeLessThan(40); expect(screen.getByText("row 0")).toBeTruthy(); expect(screen.queryByText("row 9999")).toBeNull();
    const el = screen.getByTestId("vlist"); el.scrollTop = 26 * 9000; fireEvent.scroll(el); expect(screen.getByText("row 9000")).toBeTruthy(); expect(screen.queryByText("row 0")).toBeNull();
  });
});

describe("trace view", () => {
  test("shows each step; selecting a tool shows its arguments and result; the next-error button selects the failing call", async () => {
    const { store } = fake({ "trace.events": () => ({ events: records }) }); render(<TraceView store={store} id="s1" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByTestId("trace-view")).toBeTruthy());
    expect(screen.getAllByTestId("trace-span")).toHaveLength(4); // turn, model call, two tools; the session.start housekeeping row is hidden by default
    expect(screen.getByText(/9 records/)).toBeTruthy();
    fireEvent.click(screen.getByText("Next error (1)")); const ins = screen.getByTestId("inspector"); expect(within(ins).getByText("This step failed.")).toBeTruthy(); expect(within(ins).getByText("exit 2")).toBeTruthy(); expect(within(ins).getByText(/"command": "boom"/)).toBeTruthy();
    fireEvent.click(screen.getAllByTestId("trace-span").find((e) => e.textContent?.includes("ls"))!); expect(within(screen.getByTestId("inspector")).getByText("file1")).toBeTruthy();
  });
  test("keyboard j/k move the selection and e jumps to the error", async () => {
    const { store } = fake({ "trace.events": () => ({ events: records }) }); render(<TraceView store={store} id="s1" onBack={() => {}} />); await waitFor(() => screen.getByTestId("trace-view"));
    const root = screen.getByTestId("trace-view"); fireEvent.keyDown(root, { key: "j" }); fireEvent.keyDown(root, { key: "j" }); const sel = () => document.querySelector(".trow.sel")?.getAttribute("data-seq");
    const first = sel(); expect(first).toBeTruthy(); fireEvent.keyDown(root, { key: "j" }); expect(sel()).not.toBe(first); fireEvent.keyDown(root, { key: "k" }); expect(sel()).toBe(first); fireEvent.keyDown(root, { key: "e" }); expect(sel()).toBe("6");
  });
  test("'what the model saw' loads the context for that call and shows system, tools and messages", async () => {
    const { store, rpc } = fake({ "trace.events": () => ({ events: records }), "trace.context": () => ({ model: "m", messages: [{ role: "user", blocks: [{ type: "text", text: "fix it", chars: 6 }] }], tools: [{ name: "bash", description: "run" }], system: { text: "You are Aiden", chars: 13 } }) });
    render(<TraceView store={store} id="s1" onBack={() => {}} />); await waitFor(() => screen.getByTestId("trace-view")); fireEvent.click(screen.getAllByTestId("trace-span").find((e) => e.textContent?.includes("model call"))!);
    fireEvent.click(screen.getByText("What the model saw")); await waitFor(() => screen.getByTestId("model-context")); expect(rpc.call).toHaveBeenCalledWith("trace.context", { sessionId: "s1", seq: 2 }); const ctx = within(screen.getByTestId("model-context")); expect(ctx.getByText("fix it")).toBeTruthy(); expect(ctx.getByText("bash")).toBeTruthy(); expect(ctx.getByText(/system \(13 chars\)/)).toBeTruthy();
  });
  test("a note is sent with its kind and the step it is about", async () => {
    const { store, rpc } = fake({ "trace.events": () => ({ events: records }), "trace.annotate": () => null }); render(<TraceView store={store} id="s1" onBack={() => {}} />); await waitFor(() => screen.getByTestId("trace-view"));
    fireEvent.click(screen.getAllByTestId("trace-span").find((e) => e.textContent?.includes("boom"))!); fireEvent.change(screen.getByLabelText("Note"), { target: { value: "should have checked first" } }); fireEvent.click(screen.getByText("Correction"));
    await waitFor(() => expect(rpc.call).toHaveBeenCalledWith("trace.annotate", { sessionId: "s1", seq: 6, kind: "correction", note: "should have checked first" }));
  });
});

describe("session list", () => {
  test("searching sends the query (debounced) and shows results with snippets; errors-only is passed through", async () => {
    const hit = { id: "s1", title: "fix login", cwd: "/p/app", model: "m", updated: new Date().toISOString(), turns: 2, costUsd: 0.5, errors: 1, status: "done", snippet: "…login.ts…" };
    const { store, rpc } = fake({ "trace.search": () => ({ hits: [hit], total: 1 }) }); render(<Traces store={store} />);
    await waitFor(() => expect(screen.getAllByTestId("trace-row")).toHaveLength(1)); expect(screen.getByText("fix login")).toBeTruthy(); expect(screen.getByText(/login\.ts/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search sessions"), { target: { value: "login" } }); await waitFor(() => expect(rpc.call).toHaveBeenCalledWith("trace.search", { query: "login", errorsOnly: false, limit: 200 }));
    fireEvent.click(screen.getByLabelText(/with errors/)); await waitFor(() => expect(rpc.call).toHaveBeenCalledWith("trace.search", expect.objectContaining({ errorsOnly: true })));
  });
});
