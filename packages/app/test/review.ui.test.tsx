// @vitest-environment jsdom
// Changes agreed after the design and function review: header, Workspaces plus, Esc, slash menu, history, shortcuts.
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ComposerView, SLASH, MODE } from "../src/renderer/Composer.tsx";
import { Sidebar } from "../src/renderer/Sidebar.tsx";
import { NewSession } from "../src/renderer/Composer.tsx";
import { ToolRow } from "../src/renderer/Chat.tsx";
import { Store } from "../src/renderer/store.ts";

afterEach(cleanup);
const mkStore = () => {
  const rpc: any = { call: vi.fn(async (m: string) => m === "providers.list" ? { providers: [{ id: "anthropic", name: "Anthropic", models: 1, source: "stored" }] } : m === "models.list" ? { provider: "anthropic", models: [{ id: "m", name: "M" }] } : m === "git.branches" ? { isRepo: false } : {}), onNotify() {}, onStatus() {} };
  const s = new Store(rpc); s.set({ connected: true, projects: [{ id: "p1", cwd: "/w/app", sessions: 1 }] as any, sessions: [], defaults: { provider: "anthropic", model: "m", mode: "workspace" } }); return s;
};
const view = (store: Store, over: Record<string, unknown> = {}) => {
  const onSend = vi.fn(async () => true); const onStop = vi.fn();
  render(<ComposerView store={store} choice={{ provider: "anthropic", model: "m", thinking: "off", mode: "workspace" }} onChoice={() => {}} busy={false} queue={[]} onSend={onSend} onStop={onStop} folder={null} cwd={undefined} hostLocked focusKey="k" {...over} />);
  return { onSend, onStop, box: () => screen.getByLabelText("Message") as HTMLTextAreaElement };
};

describe("composer keys", () => {
  test("Esc stops a running turn and the queued messages come back into the box instead of vanishing", async () => {
    const v = view(mkStore(), { busy: true, queue: ["then say hi"] }); fireEvent.keyDown(window, { key: "Escape" });
    expect(v.onStop).toHaveBeenCalledTimes(1); await waitFor(() => expect(v.box().value).toBe("then say hi"));
  });
  test("Esc does nothing when no turn is running", () => { const v = view(mkStore()); fireEvent.keyDown(window, { key: "Escape" }); expect(v.onStop).not.toHaveBeenCalled(); });
  test("typing / lists the commands, filters as you type, and Tab completes the highlighted one", () => {
    const v = view(mkStore(), { commands: SLASH }); fireEvent.change(v.box(), { target: { value: "/" } }); expect(screen.getAllByRole("option")).toHaveLength(SLASH.length);
    fireEvent.change(v.box(), { target: { value: "/mo" } }); expect(screen.getAllByRole("option")).toHaveLength(1); fireEvent.keyDown(v.box(), { key: "Tab" }); expect(v.box().value).toBe("/mode ");
  });
  test("an unknown command shows a hint that Esc clears, and Esc empties the box", () => {
    const v = view(mkStore(), { commands: SLASH }); fireEvent.change(v.box(), { target: { value: "/zzz" } }); expect(screen.getByText(/No such command/)).toBeTruthy(); fireEvent.keyDown(v.box(), { key: "Escape" }); expect(v.box().value).toBe("");
  });
  test("Up in an empty box recalls earlier messages newest first, and Down walks back to empty", () => {
    const v = view(mkStore(), { history: ["first", "second"] }); fireEvent.keyDown(v.box(), { key: "ArrowUp" }); expect(v.box().value).toBe("second");
    fireEvent.keyDown(v.box(), { key: "ArrowUp" }); expect(v.box().value).toBe("first"); fireEvent.keyDown(v.box(), { key: "ArrowDown" }); expect(v.box().value).toBe("second"); fireEvent.keyDown(v.box(), { key: "ArrowDown" }); expect(v.box().value).toBe("");
  });
  test("Up does not recall history while there is text being typed", () => { const v = view(mkStore(), { history: ["old"] }); fireEvent.change(v.box(), { target: { value: "draft" } }); fireEvent.keyDown(v.box(), { key: "ArrowUp" }); expect(v.box().value).toBe("draft"); });
  test("sending clears an old error banner so it does not follow you around", async () => {
    const s = mkStore(); s.error("Unknown command /foo"); const v = view(s); fireEvent.change(v.box(), { target: { value: "hello" } }); fireEvent.keyDown(v.box(), { key: "Enter" });
    await waitFor(() => expect(v.onSend).toHaveBeenCalled()); expect(s.state.errors).toEqual([]);
  });
});

describe("sidebar", () => {
  test("the Workspaces plus opens the folder menu on the new-session screen, once", async () => {
    const s = mkStore(); s.set({ currentId: "x" }); render(<><Sidebar store={s} /><NewSession store={s} /></>);
    fireEvent.click(screen.getByLabelText("Add a workspace")); await screen.findByLabelText("Folder path"); expect(s.state.currentId).toBeUndefined(); expect(s.state.folderMenuWanted).toBe(false);
  });
  test("a folder chosen before its first session shows in the list with a plain note", () => {
    const s = mkStore(); s.set({ draftCwd: "/w/fresh" }); render(<Sidebar store={s} />); expect(screen.getByText("fresh")).toBeTruthy(); expect(screen.getAllByText("No sessions yet")).toHaveLength(2); // the fixture's /w/app has none either
  });
  test("Ctrl+B hides and shows the sidebar, Ctrl+N opens a new session", () => {
    const s = mkStore(); s.set({ currentId: "x" }); render(<Sidebar store={s} />);
    fireEvent.keyDown(window, { key: "b", ctrlKey: true }); expect(s.state.sidebarOpen).toBe(false); fireEvent.keyDown(window, { key: "b", ctrlKey: true }); expect(s.state.sidebarOpen).toBe(true);
    fireEvent.keyDown(window, { key: "n", ctrlKey: true }); expect(s.state.currentId).toBeUndefined();
  });
  test("Ctrl+K opens the search box", () => { const s = mkStore(); render(<Sidebar store={s} />); fireEvent.keyDown(window, { key: "k", metaKey: true }); expect(screen.getByLabelText("Search sessions")).toBeTruthy(); });
  test("the brand is a button to a new session and the dot reports the connection in words", () => {
    const s = mkStore(); s.set({ currentId: "x", connected: false }); render(<Sidebar store={s} />); expect(screen.getByRole("status").getAttribute("aria-label")).toMatch(/Disconnected/);
    fireEvent.click(screen.getByLabelText("Aiden, new session")); expect(s.state.currentId).toBeUndefined();
  });
});

describe("honest wording", () => {
  test("Ask mode does not claim to ask about commands, because sandboxed commands run in every mode but full", () => { expect(MODE.ask.desc).not.toMatch(/runs a command/); expect(MODE.ask.desc).toMatch(/sandbox/); });
  test("a tool row names the rule that allowed it", () => {
    render(<ToolRow open t={{ kind: "tool", callId: "c", name: "bash", summary: "ls", args: { command: "ls" }, status: "ok", approval: { decision: "allow", decidedBy: "rule", rule: "sandboxed-exec" } } as any} />);
    expect(screen.getByText(/rule: runs inside the sandbox/)).toBeTruthy(); expect(screen.getByLabelText("Copy the command")).toBeTruthy();
  });
});

describe("paths are not commands", () => {
  test("a message that starts with an absolute path is sent, while a short word after the slash is a command", async () => {
    const { isCommand } = await import("../src/renderer/Composer.tsx");
    expect(isCommand("/mode ask")).toBe(true); expect(isCommand("/stop")).toBe(true); expect(isCommand("/private/tmp/x/calc.py is wrong")).toBe(false); expect(isCommand("/tmp")).toBe(true);
  });
});

import { Settings } from "../src/renderer/Settings.tsx";
describe("settings pages", () => {
  const mk = () => { const rpc: any = { call: vi.fn(async (m: string) => (m === "providers.list" ? { providers: [{ id: "anthropic", name: "Anthropic", models: 1, source: "stored", hint: "_AAA" }] } : m === "models.list" ? { models: [{ id: "m", name: "M" }] } : m === "settings.get" ? { global: {}, effective: { mode: "workspace" }, notes: [], dataDir: "/d" } : {})), onNotify() {}, onStatus() {} }; const s = new Store(rpc); s.set({ connected: true }); return s; };
  test("it opens on Providers and keys, and only that page is on screen", async () => {
    render(<Settings store={mk()} part="settings" />); await screen.findByTestId("providers");
    expect(screen.queryByTestId("appearance")).toBeNull(); expect(screen.queryByText("Where things are kept")).toBeTruthy(); expect(screen.getByText("Providers and keys", { selector: "h3" })).toBeTruthy();
    expect(document.querySelector('.srail [aria-current="page"]')?.textContent).toMatch(/Providers and keys/);
  });
  test("each rail entry shows its own page and hides the others, and the choice is kept in the store", async () => {
    const s = mk(); render(<Settings store={s} part="settings" />); await screen.findByTestId("providers");
    fireEvent.click(screen.getByText("Appearance", { selector: ".srail span" })); expect(screen.getByTestId("appearance")).toBeTruthy(); expect(screen.queryByTestId("providers")).toBeNull(); expect(s.state.settingsPage).toBe("appearance");
    fireEvent.click(screen.getByText("Permissions", { selector: ".srail span" })); await screen.findByLabelText("Default mode"); expect(screen.queryByTestId("appearance")).toBeNull();
    fireEvent.click(screen.getByText("Data", { selector: ".srail span" })); expect(screen.getByText(/live in/)).toBeTruthy(); expect(screen.queryByLabelText("Default mode")).toBeNull();
  });
  test("the provider page is four cards: provider with its key state, the key with its actions, the model, and chat naming", async () => {
    render(<Settings store={mk()} part="settings" />); await screen.findByText("key saved", { selector: ".pill" });
    expect(document.querySelectorAll(".scard")).toHaveLength(4); expect(screen.getByTestId("key-status").textContent).toMatch(/ends in _AAA/); expect(screen.getByText("Remove key")).toBeTruthy();
  });
});
