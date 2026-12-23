// @vitest-environment jsdom
// UI tests check rendered state (spec 03 quality bars), against a fake RPC so each interaction's call is visible.
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ApprovalCard, ChatPane, Composer, ToolRow, TurnView } from "../src/renderer/Chat.tsx";
import { ChangesPanel, DiffView, SidePanel } from "../src/renderer/SidePanel.tsx";
import { Markdown, StreamingMarkdown } from "../src/renderer/Markdown.tsx";
import { Store } from "../src/renderer/store.ts";
import { parsePatch } from "../src/shared/diff.ts";
import { fromRecords, type Rec } from "../src/shared/model.ts";

// CodeMirror measures text with layout APIs jsdom does not have.
if (typeof Range !== "undefined") { (Range.prototype as any).getClientRects ??= () => []; (Range.prototype as any).getBoundingClientRect ??= () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 }); }
afterEach(cleanup);
const fakeRpc = () => { const calls: [string, any][] = []; const rpc: any = { calls, call: vi.fn(async (m: string, p: any) => { calls.push([m, p]); return {}; }), onNotify() {}, onStatus() {} }; return rpc; };
const rec = (seq: number, type: string, data: any, x?: any): Rec => ({ seq, type, ts: `2026-12-19T10:00:${String(seq).padStart(2, "0")}Z`, session_id: "s1", turn_id: "t1", data, ...(x ? { x } : {}) });

describe("markdown rendering is safe", () => {
  test("script tags, event handlers and javascript: links never become live elements", () => {
    const { container } = render(<Markdown text={'<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">\n\n[click](javascript:alert(1)) and [ok](https://example.com)'} />);
    expect(container.querySelector("script")).toBeNull(); expect(container.querySelector("img")).toBeNull();
    const links = [...container.querySelectorAll("a")]; expect(links.map((a) => a.getAttribute("href"))).toEqual(["https://example.com"]); expect(links[0]!.getAttribute("rel")).toContain("noopener");
    expect(container.textContent).toContain("<script>alert(1)</script>"); // shown as text
  });
  test("headings, lists, code blocks and tables render as elements", () => {
    const { container } = render(<Markdown text={"# T\n\n- a\n- b\n\n```ts\nlet x = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |"} />);
    expect(container.querySelector("h1")?.textContent).toBe("T"); expect(container.querySelectorAll("li")).toHaveLength(2); expect(container.querySelector("pre code")?.textContent).toContain("let x = 1;"); expect(container.querySelectorAll("td")).toHaveLength(2);
  });
  test("while streaming, an unfinished fence is shown as plain text and the finished paragraph as markdown", () => {
    const { container } = render(<StreamingMarkdown text={"Done **bold**.\n\n```ts\nlet x"} />);
    expect(container.querySelector("strong")?.textContent).toBe("bold"); expect(container.querySelector("pre.pending")?.textContent).toContain("```ts"); expect(container.querySelector("pre code")).toBeNull();
  });
});

describe("tool rows and approvals", () => {
  const item: any = { kind: "tool", seq: 1, callId: "c1", name: "bash", args: { command: "npm test" }, summary: "npm test", status: "error", readOnly: false, durationMs: 2300, output: "a\nb\nc", error: "exit 1", exitCode: 1 };
  test("a failed call says so, shows duration and line count, and expands to the command, error and output", () => {
    render(<ToolRow t={item} />); expect(screen.getByLabelText("failed")).toBeTruthy(); expect(screen.getByText("2.3 s", { exact: false })).toBeTruthy(); expect(screen.getByText(/3 lines/)).toBeTruthy();
    expect(screen.queryByText("exit 1")).toBeNull(); fireEvent.click(screen.getByRole("button", { expanded: false })); expect(screen.getByText("exit 1")).toBeTruthy(); expect(screen.getByText("npm test", { selector: "pre.args" })).toBeTruthy();
  });
  test("the approval card shows the command first and each button sends the matching decision", () => {
    const rpc = fakeRpc(); const store = new Store(rpc);
    const a = { sessionId: "s1", callId: "c9", tool: "bash", summary: "rm -rf build", rule: "x", reason: "full access is off", noCheckpoint: true, args: { command: "rm -rf build" } };
    render(<ApprovalCard a={a} store={store} />);
    expect(screen.getByText("rm -rf build", { selector: "pre.cmd" })).toBeTruthy(); expect(screen.getByText(/cannot be undone/)).toBeTruthy();
    for (const [label, want] of [["Allow once", { decision: "allow", remember: "once" }], ["Allow for this session", { decision: "allow", remember: "session" }], ["Allow for this project", { decision: "allow", remember: "project" }], ["Deny", { decision: "deny", remember: "once" }]] as const) {
      fireEvent.click(screen.getByText(label)); expect(rpc.calls.at(-1)).toEqual(["approval.respond", { sessionId: "s1", callId: "c9", ...want }]);
    }
  });
  test("an edit approval shows removed and added lines", () => {
    render(<ApprovalCard store={new Store(fakeRpc())} a={{ sessionId: "s", callId: "c", tool: "edit", summary: "a.py", rule: "r", reason: "r", noCheckpoint: false, args: { path: "a.py", old_text: "a - b", new_text: "a + b" } }} />);
    expect(screen.getByText("- a - b")).toBeTruthy(); expect(screen.getByText("+ a + b")).toBeTruthy();
  });
});

describe("composer", () => {
  const st: any = { sessionId: "s1", cwd: "/p", model: "m", mode: "ask", busy: false, queue: [], pendingApprovals: 0, costUsd: 0, contextTokens: 0 };
  test("Enter sends and clears at once; Shift+Enter does not send; empty text sends nothing", async () => {
    const rpc = fakeRpc(); const store = new Store(rpc); render(<Composer store={store} sessionId="s1" state={st} />);
    const box = screen.getByLabelText("Message") as HTMLTextAreaElement; const turns = () => rpc.calls.filter(([m]: any) => /^(turn|session)\./.test(m)); // the catalog and branch lookups are not what is under test
    fireEvent.keyDown(box, { key: "Enter" }); expect(turns()).toEqual([]);
    fireEvent.change(box, { target: { value: "hi" } }); fireEvent.keyDown(box, { key: "Enter", shiftKey: true }); expect(turns()).toEqual([]);
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); }); expect(box.value).toBe(""); expect(turns()).toEqual([["turn.start", { sessionId: "s1", input: "hi" }]]);
  });
  test("while busy the button queues, steer and stop appear, and /mode switches mode without starting a turn", async () => {
    const rpc = fakeRpc(); const store = new Store(rpc); render(<Composer store={store} sessionId="s1" state={{ ...st, busy: true, queue: ["next one"] }} />);
    expect(screen.getByLabelText("Queue")).toBeTruthy(); expect(screen.getByText("Steer")).toBeTruthy(); expect(screen.getByLabelText("Stop")).toBeTruthy(); expect(screen.getByTestId("queued").textContent).toContain("next one");
    cleanup(); render(<Composer store={store} sessionId="s1" state={st} />); const box = screen.getByLabelText("Message");
    fireEvent.change(box, { target: { value: "/mode full" } }); await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    expect(rpc.calls.filter(([m]: any) => /^(turn|session)\./.test(m))).toEqual([["session.setMode", { sessionId: "s1", mode: "full" }]]);
    fireEvent.change(box, { target: { value: "/bogus" } }); await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); }); expect(store.state.errors[0]).toMatch(/Unknown command \/bogus/);
  });
});

describe("chat pane", () => {
  test("renders the turn from records: user message, collapsed-by-default work block for a finished turn, answer, footer", () => {
    const rpc = fakeRpc(); const store = new Store(rpc);
    const records = [rec(0, "session.start", { cwd: "/p" }), rec(1, "turn.start", { input: "do it" }), rec(2, "llm.start", { model: "m" }),
      rec(3, "llm.end", { usage: { input: 100, output: 20, cacheRead: 300 }, cost: { total: 0.01 } }, { content: [{ type: "text", text: "Reading." }] }),
      rec(4, "tool.start", { callId: "c", name: "read", args: { path: "a.txt" }, readOnly: true }), rec(5, "tool.end", { callId: "c", durationMs: 4 }, { output: "hello" }),
      rec(6, "llm.end", { usage: { input: 100, output: 20 }, cost: { total: 0.01 } }, { content: [{ type: "text", text: "All **done**." }] }), rec(7, "turn.end", { status: "done" })];
    store.set({ currentId: "s1", hasKey: true, states: { s1: { sessionId: "s1", cwd: "/p", model: "m", mode: "ask", busy: false, queue: [], pendingApprovals: 0, costUsd: 0.02, contextTokens: 1000 } }, chats: { s1: fromRecords(records) } });
    render(<ChatPane store={store} />);
    expect(screen.getByTestId("user-message").textContent).toBe("do it"); expect(screen.getByTestId("answer").querySelector("strong")?.textContent).toBe("done");
    expect(screen.getByText(/Worked for .*1 tool call|Worked · 1 tool call/)).toBeTruthy(); expect(screen.queryByTestId("tool-read")).toBeNull(); // collapsed
    expect(within(screen.getByTestId("turn-footer")).getByText(/\$0\.02/)).toBeTruthy(); expect(screen.getByTestId("cwd").textContent).toBe("/p");
    fireEvent.click(screen.getByText(/Worked for .*1 tool call|Worked · 1 tool call/)); expect(screen.getByTestId("tool-read")).toBeTruthy();
  });
  test("with no session selected it shows the new-session screen: a greeting and the composer, and no turn is started", () => {
    const store = new Store(fakeRpc()); render(<ChatPane store={store} />);
    expect(screen.getByRole("heading", { level: 2 })).toBeTruthy(); expect(screen.getByTestId("composer")).toBeTruthy();
  });
});

describe("diff view line comments", () => {
  const file = parsePatch("diff --git a/a.py b/a.py\n--- a/a.py\n+++ b/a.py\n@@ -1,2 +1,2 @@\n def f():\n-    return 1\n+    return 2\n")[0]!;
  test("a comment is added on the new line number and shown under it", () => {
    const added: any[] = []; const { rerender } = render(<DiffView file={file} comments={[]} onAdd={(c) => added.push(c)} />);
    fireEvent.click(screen.getByLabelText("Comment on line 2")); fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "why 2?" } }); fireEvent.click(screen.getByText("Add comment"));
    expect(added).toEqual([{ path: "a.py", line: 2, text: "why 2?", quote: "    return 2" }]);
    rerender(<DiffView file={file} comments={added} onAdd={() => {}} />); expect(screen.getByText(/why 2\?/)).toBeTruthy();
  });
  test("a removed line cannot be commented on (it has no new line number)", () => {
    render(<DiffView file={file} comments={[]} onAdd={() => {}} />); expect(screen.queryAllByLabelText(/Comment on line/)).toHaveLength(2); // the context line and the added line
  });
});

describe("work is shown as a muted log", () => {
  const rec = (seq: number, type: string, data: any, x?: any) => ({ seq, ts: new Date(Date.UTC(2026, 11, 22, 9, 0, seq)).toISOString(), type, data, session_id: "s", turn_id: "t1", ...(x ? { x } : {}) });
  const records: any[] = [rec(0, "session.start", { cwd: "/w" }), rec(1, "turn.start", { input: "go" }), rec(2, "llm.start", { model: "m" }),
    rec(3, "llm.end", { durationMs: 1500, usage: { input: 1, output: 1 }, cost: { total: 0 } }, { content: [{ type: "thinking", text: "I should read the file first." }, { type: "toolCall", id: "c", name: "read", arguments: { path: "a.txt" } }] }),
    rec(4, "tool.start", { callId: "c", name: "read", args: { path: "a.txt" } }), rec(5, "tool.end", { callId: "c", durationMs: 3 }, { output: "hello" }),
    rec(6, "llm.end", { durationMs: 500, usage: { input: 1, output: 1 }, cost: { total: 0 } }, { content: [{ type: "text", text: "It says hello." }] }), rec(7, "turn.end", { status: "done" })];
  test("a finished turn folds its work under 'Worked for', and opening it shows thinking and a verb for each tool call, both collapsed by default", () => {
    const store = new Store({ call: async () => ({}), onNotify() {}, onStatus() {} } as any); const chat = fromRecords(records); const turn = chat.turns[0]!;
    render(<TurnView turn={turn} store={store} sessionId="s" />); const head = screen.getByText(/Worked for/); expect(head.textContent).toMatch(/1 tool call/); expect(head.textContent).toMatch(/thinking/);
    expect(screen.queryByTestId("thinking")).toBeNull(); fireEvent.click(head); expect(screen.getByTestId("thinking").textContent).toMatch(/Thought/); expect(screen.queryByText("I should read the file first.")).toBeNull();
    fireEvent.click(screen.getByText(/^Thought/)); expect(screen.getByText("I should read the file first.")).toBeTruthy(); expect(screen.getByTestId("tool-read").textContent).toMatch(/Read.*a\.txt/);
    expect(screen.getByTestId("answer").textContent).toMatch(/It says hello\./);
  });
});

describe("a call that did not happen is not described as done", () => {
  const base: any = { kind: "tool", seq: 1, callId: "c", name: "edit", args: { path: "README.md" }, summary: "README.md", readOnly: false };
  test("a declined edit reads Declined and a failed read reads Failed, with the tool name beside the verb", () => {
    const { rerender } = render(<ToolRow t={{ ...base, status: "denied" }} />); const row = screen.getByTestId("tool-edit"); expect(row.textContent).toMatch(/Declined/); expect(row.textContent).not.toMatch(/Edited/); expect(row.textContent).toMatch(/edit/);
    rerender(<ToolRow t={{ ...base, name: "read", status: "error" }} />); expect(screen.getByTestId("tool-read").textContent).toMatch(/Failed/); expect(screen.getByTestId("tool-read").textContent).not.toMatch(/Read README/);
  });
});
describe("the editor", () => {
  test("a file larger than the load limit opens read-only and says so", async () => {
    const { FilesPanel } = await import("../src/renderer/SidePanel.tsx");
    const rpc: any = { call: vi.fn(async (m: string) => (m === "files.tree" ? { isGit: true, entries: [{ name: "big.txt", path: "big.txt", kind: "file" }] } : m === "files.read" ? { text: "line 1\nline 2", binary: false, truncated: true, size: 5_000_000, mtimeMs: 1 } : {})), onNotify() {}, onStatus() {} };
    render(<FilesPanel store={new Store(rpc)} cwd="/w" />); fireEvent.click(await screen.findByText(/big\.txt/)); expect((await screen.findByText(/Read-only: only the first part of a 5000000 byte file/)).textContent).toBeTruthy();
    expect((screen.getByText("Save").closest("button") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("the chat can be scrolled up while it follows the end", () => {
  test("scrolling up stops the follow at once, and reaching the bottom again resumes it", async () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    const store = new Store({ call: async () => ({}), onNotify() {}, onStatus() {} } as any); store.set({ currentId: "s", chats: { s: { ...fromRecords([{ seq: 0, type: "turn.start", ts: "2026-12-22T00:00:00Z", session_id: "s", data: { input: "x" } } as any]) } } as any });
    const { container } = render(<ChatPane store={store} />); const box = container.querySelector(".messages") as HTMLDivElement;
    Object.defineProperty(box, "scrollHeight", { configurable: true, value: 2000 }); Object.defineProperty(box, "clientHeight", { configurable: true, value: 500 }); let top = 1500; Object.defineProperty(box, "scrollTop", { configurable: true, get: () => top, set: (v) => { top = v; } });
    fireEvent.wheel(box, { deltaY: -40 }); top = 1460; fireEvent.scroll(box);
    for (let i = 0; i < 5; i++) await act(async () => { vi.advanceTimersByTime(17); }); expect(top).toBe(1460); // not pulled back
    top = 1500; fireEvent.scroll(box); // back at the very end (2000 - 500)
    Object.defineProperty(box, "scrollHeight", { configurable: true, value: 2300 }); // new content arrives
    for (let i = 0; i < 3; i++) await act(async () => { vi.advanceTimersByTime(17); }); expect(top).toBe(2300);
    vi.useRealTimers();
  });
});

describe("the review panel", () => {
  const patch = "diff --git a/calc.py b/calc.py\n--- a/calc.py\n+++ b/calc.py\n@@ -1,2 +1,2 @@\n-return a - b\n+return a + b\n";
  const panelRpc = (over: Record<string, (p: any) => any> = {}) => { const calls: [string, any][] = []; const h: Record<string, (p: any) => any> = { "git.diff": () => ({ files: [{ status: "M", path: "calc.py" }, { status: "U", path: "new.txt" }], patch, notes: [] }), "changes.session": () => ({ files: [], noSnapshots: false }), "changes.diff": () => ({ patch: "" }), "changes.restore": () => ({}), ...over }; const rpc: any = { calls, call: vi.fn(async (m: string, p: any) => { calls.push([m, p]); return h[m] ? h[m]!(p) : {}; }), onNotify() {}, onStatus() {} }; return rpc; };
  test("uncommitted work is listed with status and counts even when the session changed nothing", async () => {
    const rpc = panelRpc(); render(<ChangesPanel store={new Store(rpc)} sessionId="s1" cwd="/w" />);
    expect((await screen.findAllByText("calc.py")).length).toBeGreaterThan(0); expect(screen.getByTestId("changes-summary").textContent).toMatch(/2 files/); expect(screen.queryByText(/No files changed yet/)).toBeNull(); expect(screen.getByTitle("modified")).toBeTruthy(); expect(screen.getByTitle("new, untracked")).toBeTruthy();
    expect(screen.getByTestId("diff-calc.py").textContent).toContain("return a + b");
  });
  test("an empty session scope names itself and offers the other scope", async () => {
    const rpc = panelRpc(); render(<ChangesPanel store={new Store(rpc)} sessionId="s1" cwd="/w" />); await screen.findAllByText("calc.py");
    fireEvent.click(screen.getByText("This session")); expect((await screen.findByTestId("changes-empty")).textContent).toMatch(/This session hasn't changed any files/);
    fireEvent.click(screen.getByText("Show all uncommitted changes")); expect((await screen.findAllByText("calc.py")).length).toBeGreaterThan(0);
  });
  test("restore asks inside the panel, names the file, and Cancel changes nothing", async () => {
    const rpc = panelRpc({ "changes.session": () => ({ files: [{ status: "M", path: "calc.py" }], noSnapshots: false }), "changes.diff": () => ({ patch }) }); const confirmSpy = vi.spyOn(window, "confirm");
    render(<ChangesPanel store={new Store(rpc)} sessionId="s1" cwd="/w" />); await screen.findAllByText("calc.py"); fireEvent.click(screen.getByText("This session")); fireEvent.click(await screen.findByText("Restore"));
    const dlg = screen.getByRole("alertdialog"); expect(dlg.textContent).toMatch(/calc\.py/); fireEvent.click(within(dlg).getByText("Cancel"));
    expect(rpc.calls.some(([m]: [string]) => m === "changes.restore")).toBe(false); expect(confirmSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Restore")); fireEvent.click(within(screen.getByRole("alertdialog")).getByText("Restore")); await vi.waitFor(() => expect(rpc.calls.some(([m]: [string]) => m === "changes.restore")).toBe(true));
  });
  test("the panel can be given the whole window and Esc gives the chat back", () => {
    const store = new Store(panelRpc()); store.set({ currentId: "s1" } as any); render(<SidePanel store={store} />);
    fireEvent.click(screen.getByLabelText("Give the panel the whole window")); expect(store.state.panelWide).toBe(true); fireEvent.keyDown(window, { key: "Escape" }); expect(store.state.panelWide).toBe(false);
  });
  test("the resize handle moves with the arrow keys and the width is remembered", () => {
    const store = new Store(panelRpc()); store.set({ currentId: "s1" } as any); render(<SidePanel store={store} />); const h = screen.getByRole("separator");
    fireEvent.keyDown(h, { key: "ArrowLeft" }); const w = store.state.panelW; expect(w).toBeGreaterThanOrEqual(380); expect(JSON.parse(localStorage.getItem("aiden.panel.v1")!).w).toBe(w);
  });
});

describe("the review panel keeps what a person wrote and says what it cut", () => {
  const patch = "diff --git a/calc.py b/calc.py\n--- a/calc.py\n+++ b/calc.py\n@@ -1,1 +1,1 @@\n-a\n+b\n";
  const rpcWith = (diffPatch: string) => ({ call: vi.fn(async (m: string) => (m === "git.diff" ? { files: [{ status: "M", path: "calc.py" }], patch: diffPatch, notes: [] } : {})), onNotify() {}, onStatus() {} }) as any;
  test("a comment waiting to be sent survives leaving the Changes tab and coming back", async () => {
    const store = new Store(rpcWith(patch)); const a = render(<ChangesPanel store={store} sessionId="keep1" cwd="/w" />);
    fireEvent.click((await screen.findAllByLabelText(/Comment on line 1/))[0]!); fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "why b?" } }); fireEvent.click(screen.getByText("Add comment")); expect(screen.getByTestId("comment-batch").textContent).toMatch(/1 comment/);
    a.unmount(); render(<ChangesPanel store={store} sessionId="keep1" cwd="/w" />); expect((await screen.findByTestId("comment-batch")).textContent).toMatch(/1 comment/);
  });
  test("a diff of thousands of lines is cut at the cap and the real count is named", async () => {
    const big = "diff --git a/calc.py b/calc.py\n--- a/calc.py\n+++ b/calc.py\n@@ -0,0 +1,5000 @@\n" + Array.from({ length: 5000 }, (_, i) => `+l${i}`).join("\n") + "\n";
    render(<ChangesPanel store={new Store(rpcWith(big))} sessionId="big1" cwd="/w" />); expect((await screen.findByTestId("diff-cap")).textContent).toMatch(/2,000 of 5,000/);
  });
  test("a folder that is not a repository does not claim the tree matches the last commit", async () => {
    const rpc: any = { call: vi.fn(async (m: string) => { if (m === "git.diff") throw new Error("this folder is not a git repository"); return {}; }), onNotify() {}, onStatus() {} };
    render(<ChangesPanel store={new Store(rpc)} sessionId="ng1" cwd="/w" />); expect(await screen.findByText(/not a git repository/)).toBeTruthy(); expect(screen.queryByText(/Nothing to commit/)).toBeNull();
  });
});

describe("saving from the editor", () => {
  const mk = (writeImpl: (p: any) => any) => { const calls: [string, any][] = []; const rpc: any = { calls, call: vi.fn(async (m: string, p: any) => { calls.push([m, p]); if (m === "files.tree") return { isGit: true, entries: [{ name: "a.txt", path: "a.txt", kind: "file" }] }; if (m === "files.read") return { text: "one", binary: false, truncated: false, size: 3, mtimeMs: 100 }; if (m === "files.write") return writeImpl(p); return {}; }), onNotify() {}, onStatus() {} }; return rpc; };
  const edit = async (rpc: any) => { const { FilesPanel } = await import("../src/renderer/SidePanel.tsx"); render(<FilesPanel store={new Store(rpc)} cwd="/w" />); fireEvent.click(await screen.findByText(/a\.txt/)); await screen.findByTestId("code-editor"); const { EditorView } = await import("@codemirror/view"); const view = EditorView.findFromDOM(document.querySelector(".cm-editor") as HTMLElement)!; view.dispatch({ changes: { from: 3, insert: "!" } }); };
  test("Save sends the text with the modification time that was read, then the file is clean", async () => {
    const rpc = mk(() => ({ mtimeMs: 200 })); await edit(rpc); const save = await screen.findByText("Save"); await vi.waitFor(() => expect((save.closest("button") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(save); await vi.waitFor(() => expect(rpc.calls.find(([m]: [string]) => m === "files.write")![1]).toMatchObject({ path: "a.txt", text: "one!", expectedMtime: 100 }));
    await vi.waitFor(() => expect(screen.queryByLabelText("Unsaved changes")).toBeNull());
  });
  test("a save refused because the file moved on offers Reload or Overwrite and writes nothing by itself", async () => {
    const rpc = mk(() => { throw Object.assign(new Error("changed"), { code: -32004 }); }); await edit(rpc); const save = await screen.findByText("Save"); await vi.waitFor(() => expect((save.closest("button") as HTMLButtonElement).disabled).toBe(false)); fireEvent.click(save);
    expect((await screen.findByRole("alert")).textContent).toMatch(/changed on disk/); expect(screen.getByText("Reload from disk")).toBeTruthy(); expect(screen.getByText("Overwrite")).toBeTruthy(); expect(rpc.calls.filter(([m]: [string]) => m === "files.write")).toHaveLength(1);
  });
  test("typing is not lost when the panel re-renders around the editor", async () => {
    const rpc = mk(() => ({ mtimeMs: 1 })); await edit(rpc); await screen.findAllByLabelText("Unsaved changes"); await new Promise((r) => setTimeout(r, 50)); expect(rpc.calls.filter(([m]: [string]) => m === "files.read")).toHaveLength(1); expect(screen.getAllByLabelText("Unsaved changes").length).toBeGreaterThan(0);
  });
  test("closing a tab with unsaved changes asks first", async () => {
    const rpc = mk(() => ({ mtimeMs: 1 })); await edit(rpc); await screen.findAllByLabelText("Unsaved changes"); fireEvent.click(screen.getByLabelText("Close a.txt")); expect(screen.getByRole("alertdialog").textContent).toMatch(/lose your unsaved changes/); fireEvent.click(screen.getByText("Keep editing")); expect(screen.getByTestId("code-editor")).toBeTruthy();
  });
});
describe("terminal, memory and the panel buttons", () => {
  test("the panel's own buttons are icons with names, not words", () => {
    const store = new Store(fakeRpc()); store.set({ currentId: "s1" } as any); render(<SidePanel store={store} />);
    for (const n of ["Give the panel the whole window", "Hide the panel"]) { const b = screen.getByLabelText(n); expect(b.textContent).toBe(""); expect(b.querySelector("svg")).toBeTruthy(); }
    expect(screen.queryByText("Expand")).toBeNull(); expect(screen.queryByText("Hide panel")).toBeNull();
    for (const n of ["Changes", "Files", "Terminal", "Memory", "Pull request"]) expect(screen.getByRole("tab", { name: n })).toBeTruthy();
  });
  test("a command runs through the terminal, its output streams in, and Stop interrupts it", async () => {
    const { TerminalPanel } = await import("../src/renderer/Terminal.tsx"); const calls: [string, any][] = [];
    const rpc: any = { call: vi.fn(async (m: string, p: any) => { calls.push([m, p]); if (m === "term.list") return { terminals: [] }; if (m === "term.open") return { id: "tm_1", cwd: "/w/app" }; if (m === "term.run") return { pid: 42 }; return null; }), onNotify() {}, onStatus() {} };
    const store = new Store(rpc); render(<TerminalPanel store={store} cwd="/w/app" active />); const box = await screen.findByLabelText("Command");
    fireEvent.change(box, { target: { value: "npm test" } }); fireEvent.keyDown(box, { key: "Enter" }); await vi.waitFor(() => expect(calls.some(([m]) => m === "term.run")).toBe(true));
    act(() => { for (const f of store.termSubs) f("term.data", { id: "tm_1", data: "\x1b[32mPASS\x1b[0m a.test\n" }); }); expect(await screen.findByText("PASS")).toBeTruthy();
    expect(screen.getByTestId("processes").textContent).toMatch(/npm test/); fireEvent.click(screen.getByText("Stop")); await vi.waitFor(() => expect(calls.find(([m]) => m === "term.stop")![1]).toEqual({ id: "tm_1", signal: "INT" }));
    act(() => { for (const f of store.termSubs) f("term.exit", { id: "tm_1", code: null, signal: "SIGINT", cwd: "/w/app" }); }); await vi.waitFor(() => expect(screen.queryByTestId("processes")).toBeNull());
  });
  test("memory shows the instruction files by scope and an empty place for learnings", async () => {
    const { MemoryPanel } = await import("../src/renderer/Memory.tsx");
    const rpc: any = { call: vi.fn(async (m: string) => (m === "memory.list" ? { items: [{ scope: "project", name: "AGENTS.md", path: "/w/AGENTS.md", exists: true, bytes: 20 }, { scope: "global", name: "AGENTS.md", path: "/d/AGENTS.md", exists: false, bytes: 0 }], learnings: [] } : {})), onNotify() {}, onStatus() {} };
    render(<MemoryPanel store={new Store(rpc)} cwd="/w" active />); expect((await screen.findByTestId("mem-instructions")).textContent).toMatch(/loaded/); expect(screen.getByTestId("mem-learnings").textContent).toMatch(/Nothing learned yet/);
    fireEvent.click(screen.getByText("Global")); expect((await screen.findByText("Create AGENTS.md"))).toBeTruthy(); fireEvent.click(screen.getByText("This session")); expect(screen.queryByTestId("mem-instructions")).toBeNull(); expect(screen.getByTestId("mem-learnings").textContent).toMatch(/from this session/);
  });
});
describe("the ANSI reader", () => {
  test("colours become spans, a carriage return rewrites the line, and other escapes vanish", async () => {
    const { ansiLines } = await import("../src/shared/ansi.ts");
    expect(ansiLines("\x1b[31mred\x1b[0m ok\n")[0]).toEqual([{ text: "red", fg: 1 }, { text: " ok" }]);
    expect(ansiLines("10%\r50%\r100%\n")[0]!.map((s) => s.text).join("")).toBe("100%"); expect(ansiLines("a\x1b[2Kb\x1b]0;title\x07c")[0]!.map((s) => s.text).join("")).toBe("abc");
  });
});

describe("the editor keeps line endings and says what it will write", () => {
  test("CRLF is detected, shown, and written back as CRLF; mixed endings are read-only", async () => {
    const { splitEol } = await import("../src/renderer/EditorPane.tsx");
    expect(splitEol("a\r\nb\r\n")).toEqual({ text: "a\nb\n", eol: "crlf" }); expect(splitEol("a\nb\n")).toEqual({ text: "a\nb\n", eol: "lf" });
    expect(splitEol("a\r\nb\n").eol).toBe("mixed"); expect(splitEol("a\rb").eol).toBe("mixed");
  });
  test("saving a CRLF file sends CRLF text", async () => {
    const { FilesPanel } = await import("../src/renderer/SidePanel.tsx"); const calls: [string, any][] = [];
    const rpc: any = { call: vi.fn(async (m: string, p: any) => { calls.push([m, p]); if (m === "files.tree") return { isGit: true, entries: [{ name: "w.txt", path: "w.txt", kind: "file" }] }; if (m === "files.read") return { text: "a\r\nb\r\n", binary: false, truncated: false, size: 6, mtimeMs: 5 }; if (m === "files.write") return { mtimeMs: 6 }; return {}; }), onNotify() {}, onStatus() {} };
    render(<FilesPanel store={new Store(rpc)} cwd="/w" />); fireEvent.click(await screen.findByText(/w\.txt/)); await screen.findByTestId("code-editor"); expect(await screen.findByText(/CRLF/)).toBeTruthy();
    const { EditorView } = await import("@codemirror/view"); EditorView.findFromDOM(document.querySelector(".cm-editor") as HTMLElement)!.dispatch({ changes: { from: 0, insert: "X" } });
    const save = await screen.findByText("Save"); await vi.waitFor(() => expect((save.closest("button") as HTMLButtonElement).disabled).toBe(false)); fireEvent.click(save);
    await vi.waitFor(() => expect(calls.find(([m]) => m === "files.write")![1].text).toBe("Xa\r\nb\r\n"));
  });
});
