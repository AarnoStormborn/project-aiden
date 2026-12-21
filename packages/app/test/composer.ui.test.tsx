// @vitest-environment jsdom
// The composer's controls (design A): model, effort, mode, branch, host, folder, and the new-session screen.
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Composer, NewSession, fitThinking } from "../src/renderer/Composer.tsx";
import { Store } from "../src/renderer/store.ts";

afterEach(() => { cleanup(); delete (window as any).aiden; });

const MODELS: Record<string, any[]> = {
  anthropic: [
    { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", contextWindow: 1_000_000, thinkingLevels: ["off", "low", "medium", "high"], inputPerMTok: 0.1, outputPerMTok: 0.5 },
    { id: "claude-opus-5-5", name: "Claude Opus 5.5", contextWindow: 200_000, thinkingLevels: ["low", "medium", "high", "max"], inputPerMTok: 5, outputPerMTok: 25 }],
  openai: [{ id: "gpt-4.1", name: "GPT-4.1", contextWindow: 1_047_576, inputPerMTok: 2, outputPerMTok: 8 }],
  google: [{ id: "gemini-2.5-flash", name: "Gemini 2.5 Flash", contextWindow: 1_000_000, thinkingLevels: ["off", "low"] }],
};
const PROVIDERS = [{ id: "anthropic", name: "Anthropic", models: 2, source: "stored" }, { id: "openai", name: "OpenAI", models: 1, source: "env" }, { id: "google", name: "Google", models: 1, source: "none" }];
const BRANCHES = { isRepo: true, current: "main", branches: ["main", "feature/x"], dirty: 3 };

function setup(over: Record<string, (p: any) => any> = {}, state: Record<string, unknown> = {}) {
  const calls: [string, any][] = [];
  const handlers: Record<string, (p: any) => any> = {
    "providers.list": () => ({ providers: PROVIDERS }), "models.list": (p) => ({ provider: p.provider, models: MODELS[p.provider] ?? [] }), "git.branches": () => BRANCHES,
    "session.setModel": () => null, "session.setThinking": () => null, "session.setMode": () => null, "turn.start": () => ({ turnId: "t" }), "turn.interrupt": () => null,
    "session.create": () => ({ sessionId: "new1" }), "project.check": (p) => ({ path: p.path.replace(/\/$/, ""), state: p.path.includes("missing") ? "missing" : p.path.includes("file") ? "file" : p.path.startsWith("rel") ? "relative" : "folder" }), "project.createFolder": (p) => ({ path: p.path, state: "folder" }), "session.list": () => ({ sessions: [] }), "project.list": () => ({ projects: [] }), ...over,
  };
  const rpc: any = { calls, call: vi.fn(async (m: string, p: any) => { calls.push([m, p]); if (!handlers[m]) throw new Error("unexpected " + m); return handlers[m](p); }), onNotify() {}, onStatus() {} };
  const store = new Store(rpc);
  store.set({ connected: true, projects: [{ id: "p1", cwd: "/work/app", sessions: 1 }, { id: "p2", cwd: "/work/site", sessions: 0 }], defaults: { provider: "anthropic", model: "claude-haiku-5-5", mode: "workspace" } });
  (store as any).open = vi.fn(async () => {}); (store as any).refreshSessions = vi.fn(async () => {});
  const st: any = { sessionId: "s1", cwd: "/work/app", provider: "anthropic", model: "claude-haiku-5-5", thinking: "medium", mode: "workspace", busy: false, queue: [], pendingApprovals: 0, costUsd: 0.03, contextTokens: 120_000, ...state };
  return { store, rpc, calls, st };
}
const sessionCalls = (calls: [string, any][]) => calls.filter(([m]) => /^(session|turn)\./.test(m));
const mounted = async (u: ReturnType<typeof setup>) => { render(<Composer store={u.store} sessionId="s1" state={u.st} />); await screen.findByText("Claude Haiku 5.5"); };

describe("model", () => {
  test("the button names the model; the menu lists providers with their key state and each model's context and price", async () => {
    const u = setup(); await mounted(u); fireEvent.click(screen.getByLabelText("Model"));
    expect(await screen.findByText("key saved")).toBeTruthy(); expect(screen.getByText("key from environment")).toBeTruthy(); expect(screen.getByText("no key")).toBeTruthy();
    const haiku = screen.getByRole("option", { name: /Claude Haiku 5\.5/ }); expect(haiku.getAttribute("aria-selected")).toBe("true"); expect(haiku.textContent).toContain("1M"); expect(haiku.textContent).toContain("$0.10/$0.50");
    expect(screen.getByText("GPT-4.1")).toBeTruthy(); expect(screen.queryByText("Gemini 2.5 Flash")).toBeNull(); // a provider with no key shows one row to add a key, not its models
  });
  test("choosing a model in an open session calls setModel with provider and model, and closes the menu", async () => {
    const u = setup(); await mounted(u); fireEvent.click(screen.getByLabelText("Model")); fireEvent.click(await screen.findByText("GPT-4.1"));
    await waitFor(() => expect(sessionCalls(u.calls)).toEqual([["session.setModel", { sessionId: "s1", provider: "openai", model: "gpt-4.1" }]])); expect(screen.queryByRole("dialog")).toBeNull();
  });
  test("search narrows the list; a provider without a key leads to Settings", async () => {
    const u = setup(); await mounted(u); fireEvent.click(screen.getByLabelText("Model")); await screen.findByText("GPT-4.1");
    fireEvent.change(screen.getByLabelText("Search models"), { target: { value: "opus" } }); expect(screen.queryByText("GPT-4.1")).toBeNull(); expect(screen.getByText("Claude Opus 5.5")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search models"), { target: { value: "google" } }); fireEvent.click(screen.getByText("Add a key to use Google")); expect(u.store.state.view).toBe("settings");
  });
  test("nothing matching says so", async () => {
    const u = setup(); await mounted(u); fireEvent.click(screen.getByLabelText("Model")); await screen.findByText("GPT-4.1");
    fireEvent.change(screen.getByLabelText("Search models"), { target: { value: "zzzz" } }); expect(screen.getByText(/No model matches/)).toBeTruthy();
  });
});

describe("effort", () => {
  test("the menu offers exactly the levels the model has and the pick goes to setThinking", async () => {
    const u = setup(); await mounted(u); expect(screen.getByLabelText("Effort").textContent).toBe("Medium"); fireEvent.click(screen.getByLabelText("Effort"));
    const labels = within(screen.getByRole("dialog")).getAllByRole("button").map((b) => b.textContent); expect(labels.join("|")).toMatch(/Off.*Low.*Medium.*High/); expect(labels.join("|")).not.toMatch(/Max/);
    fireEvent.click(screen.getByText("High")); await waitFor(() => expect(sessionCalls(u.calls)).toEqual([["session.setThinking", { sessionId: "s1", thinking: "high" }]]));
  });
  test("a model without effort shows that, and has no menu", async () => {
    const u = setup({}, { provider: "openai", model: "gpt-4.1", thinking: "off" }); render(<Composer store={u.store} sessionId="s1" state={u.st} />); await screen.findByText("GPT-4.1");
    expect(screen.getByText("No effort setting")).toBeTruthy(); expect(screen.queryByLabelText("Effort")).toBeNull();
  });
  test("moving to a model that lacks the current level picks the closest valid one (draft logic)", () => {
    expect(fitThinking("medium", ["off", "low", "medium"])).toBe("medium"); expect(fitThinking("high", ["off", "low", "medium"])).toBe("medium");
    expect(fitThinking("off", ["low", "high"])).toBe("low"); expect(fitThinking("high", undefined)).toBe("off"); expect(fitThinking("max", ["off"])).toBe("off");
  });
});

describe("mode", () => {
  test("Ask and Workspace change at once; the card's colour class follows the mode", async () => {
    const u = setup(); await mounted(u); expect(document.querySelector(".cx-card")!.className).toContain("cx-m-workspace");
    fireEvent.click(screen.getByLabelText("Permission mode")); fireEvent.click(screen.getByText("Ask"));
    await waitFor(() => expect(sessionCalls(u.calls)).toEqual([["session.setMode", { sessionId: "s1", mode: "ask" }]]));
  });
  test("Full access asks first: cancelling changes nothing, confirming sets it", async () => {
    const u = setup(); await mounted(u); fireEvent.click(screen.getByLabelText("Permission mode")); fireEvent.click(screen.getByText("Full access"));
    expect(screen.getByText("Turn on full access?")).toBeTruthy(); expect(sessionCalls(u.calls)).toEqual([]); fireEvent.click(screen.getByText("Cancel")); expect(sessionCalls(u.calls)).toEqual([]);
    fireEvent.click(screen.getByText("Full access")); fireEvent.click(screen.getByText("Use full access"));
    await waitFor(() => expect(sessionCalls(u.calls)).toEqual([["session.setMode", { sessionId: "s1", mode: "full" }]]));
  });
});

describe("while a turn runs", () => {
  test("mode, model and effort are locked with a reason; Stop interrupts; the branch menu explains why it cannot switch", async () => {
    const u = setup({}, { busy: true }); await mounted(u);
    for (const l of ["Permission mode", "Model", "Effort"]) { const b = screen.getByLabelText(l) as HTMLButtonElement; expect(b.disabled).toBe(true); expect(b.title).toMatch(/Wait for the running turn/); }
    fireEvent.click(screen.getByLabelText("Stop")); await waitFor(() => expect(sessionCalls(u.calls)).toEqual([["turn.interrupt", { sessionId: "s1" }]]));
    fireEvent.click(await screen.findByLabelText("Git branch")); expect(screen.getByText(/The agent is working/)).toBeTruthy(); expect(u.calls.filter(([m]) => m === "git.checkout")).toEqual([]);
  });
});

describe("git branch", () => {
  test("shows the branch and the number of changed files; picking another calls checkout and updates the label", async () => {
    const u = setup({ "git.checkout": (p) => ({ ...BRANCHES, current: p.branch, dirty: 3 }) }); await mounted(u);
    const b = await screen.findByLabelText("Git branch"); expect(b.textContent).toContain("main"); expect(b.textContent).toContain("3");
    fireEvent.click(b); expect(screen.getByText(/3 changed files/)).toBeTruthy(); fireEvent.click(screen.getByText("feature/x"));
    await waitFor(() => expect(u.calls).toContainEqual(["git.checkout", { cwd: "/work/app", branch: "feature/x" }])); await waitFor(() => expect(screen.getByLabelText("Git branch").textContent).toContain("feature/x"));
  });
  test("a refused switch shows git's reason inside the menu and leaves the branch alone", async () => {
    const u = setup({ "git.checkout": () => { throw new Error("Your local changes would be overwritten by checkout"); } }); await mounted(u);
    fireEvent.click(await screen.findByLabelText("Git branch")); fireEvent.click(screen.getByText("feature/x"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/would be overwritten/); expect(screen.getByLabelText("Git branch").textContent).toContain("main");
  });
  test("a new branch is created from the name typed, with Enter", async () => {
    const u = setup({ "git.createBranch": (p) => ({ ...BRANCHES, current: p.name, branches: [...BRANCHES.branches, p.name], dirty: 0 }) }); await mounted(u);
    fireEvent.click(await screen.findByLabelText("Git branch")); fireEvent.click(screen.getByText(/New branch from main/));
    const box = screen.getByLabelText("New branch name"); fireEvent.change(box, { target: { value: "wip/composer" } }); await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    await waitFor(() => expect(u.calls).toContainEqual(["git.createBranch", { cwd: "/work/app", name: "wip/composer" }])); await waitFor(() => expect(screen.getByLabelText("Git branch").textContent).toContain("wip/composer"));
  });
  test("a folder that is not a repository shows no branch control", async () => {
    const u = setup({ "git.branches": () => ({ isRepo: false, branches: [], dirty: 0 }) }); await mounted(u); await waitFor(() => expect(u.calls.some(([m]) => m === "git.branches")).toBe(true)); expect(screen.queryByLabelText("Git branch")).toBeNull();
  });
});

describe("place and cost", () => {
  test("in a session the folder and host are locked, and the meter shows context used and cost", async () => {
    const u = setup(); await mounted(u);
    expect(screen.queryByLabelText("Project folder")).toBeNull(); expect(screen.queryByLabelText("Host")).toBeNull(); expect(screen.getAllByTitle("Fixed once the session starts").length).toBe(1); // host; the folder chip carries its path as its title
    expect(screen.getByTitle("/work/app").textContent).toContain("app"); expect(screen.getByTitle(/Context window in use/).textContent).toBe("12% · $0.03"); // 120k of a 1M window
  });
});

describe("the new-session screen", () => {
  test("the folder defaults to the first project and can be changed from the list; the host menu offers Local only", async () => {
    const u = setup(); render(<NewSession store={u.store} />); await screen.findByText("Claude Haiku 5.5");
    expect(screen.getByLabelText("Project folder").textContent).toContain("app"); fireEvent.click(screen.getByLabelText("Project folder")); fireEvent.click(screen.getByText("site"));
    expect(screen.getByLabelText("Project folder").textContent).toContain("site");
    fireEvent.click(screen.getByLabelText("Host")); expect((screen.getByText("SSH host…").closest("button") as HTMLButtonElement).disabled).toBe(true); expect((screen.getByText("Container").closest("button") as HTMLButtonElement).disabled).toBe(true);
  });
  test("sending creates the session with the chosen folder, mode, provider, model and effort, opens it, then starts the turn, in that order", async () => {
    const u = setup(); render(<NewSession store={u.store} />); await screen.findByText("Claude Haiku 5.5");
    fireEvent.click(screen.getByLabelText("Permission mode")); fireEvent.click(screen.getByText("Ask"));
    fireEvent.click(screen.getByLabelText("Model")); fireEvent.click(await screen.findByText("Claude Opus 5.5")); // opus has no "off"; the draft effort (off) moves to the closest valid level
    expect(screen.getByLabelText("Effort").textContent).toBe("Medium");
    const box = screen.getByLabelText("Message"); fireEvent.change(box, { target: { value: "fix the bug" } }); await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    await waitFor(() => expect(sessionCalls(u.calls).map(([m]) => m)).toEqual(["session.create", "turn.start"]));
    expect(sessionCalls(u.calls)[0]).toEqual(["session.create", { cwd: "/work/app", mode: "ask", provider: "anthropic", model: "claude-opus-5-5", thinking: "medium" }]);
    expect(sessionCalls(u.calls)[1]).toEqual(["turn.start", { sessionId: "new1", input: "fix the bug" }]); expect((u.store as any).open).toHaveBeenCalledWith("new1");
  });
  test("with the default effort off, no thinking is sent; the folder typed by path is used", async () => {
    const u = setup(); render(<NewSession store={u.store} />); await screen.findByText("Claude Haiku 5.5");
    fireEvent.click(screen.getByLabelText("Project folder")); const p = screen.getByLabelText("Folder path"); fireEvent.change(p, { target: { value: "/tmp/other" } }); await act(async () => { fireEvent.keyDown(p, { key: "Enter" }); });
    const box = screen.getByLabelText("Message"); fireEvent.change(box, { target: { value: "hi" } }); await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    await waitFor(() => expect(u.calls.find(([m]) => m === "session.create")![1]).toEqual({ cwd: "/tmp/other", mode: "workspace", provider: "anthropic", model: "claude-haiku-5-5" }));
  });
  test("a provider with no key blocks sending and says so, with a way to add one", async () => {
    const u = setup(); u.store.set({ defaults: { provider: "google", model: "gemini-2.5-flash", mode: "workspace" } }); render(<NewSession store={u.store} />);
    expect((await screen.findByRole("status")).textContent).toMatch(/Google has no API key/); const box = screen.getByLabelText("Message"); fireEvent.change(box, { target: { value: "hi" } });
    expect((screen.getByLabelText("Send") as HTMLButtonElement).disabled).toBe(true); await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); }); expect(u.calls.some(([m]) => m === "session.create")).toBe(false);
    fireEvent.click(screen.getByText("Add a key")); expect(u.store.state.view).toBe("settings");
  });
  test("a failed start keeps the typed text and shows the reason; a slash command is explained, not sent", async () => {
    const u = setup({ "session.create": () => { throw new Error("no such folder: /work/app"); } }); render(<NewSession store={u.store} />); await screen.findByText("Claude Haiku 5.5");
    const box = screen.getByLabelText("Message") as HTMLTextAreaElement; fireEvent.change(box, { target: { value: "hello" } }); await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    await waitFor(() => expect(box.value).toBe("hello")); expect(u.store.state.errors.at(-1)).toMatch(/no such folder/);
    fireEvent.change(box, { target: { value: "/mode ask" } }); await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); }); expect(u.store.state.errors.at(-1)).toMatch(/Commands work inside a session/); expect(box.value).toBe("/mode ask");
  });
  test("a default provider with no model chosen asks for one instead of failing", async () => {
    const u = setup(); u.store.set({ defaults: { provider: "openai", model: "", mode: "workspace" } }); render(<NewSession store={u.store} />);
    expect((await screen.findByRole("status")).textContent).toMatch(/Choose a model for OpenAI/); expect(screen.getByText("Choose a model")).toBeTruthy();
  });
  test("the sidebar's New session shows this screen (store.newSession clears the open session and can preselect a folder)", () => {
    const u = setup(); u.store.set({ currentId: "s1", view: "traces" }); u.store.newSession("/work/site"); expect(u.store.state).toMatchObject({ view: "chat", currentId: undefined, draftCwd: "/work/site" });
    render(<NewSession store={u.store} />); expect(screen.getByLabelText("Project folder").textContent).toContain("site");
  });
});

describe("choosing a folder by typing", () => {
  const open = async (u: ReturnType<typeof setup>) => { render(<NewSession store={u.store} />); await screen.findByText("Claude Haiku 5.5"); fireEvent.click(screen.getByLabelText("Project folder")); return screen.getByLabelText("Folder path"); };
  test("the core's canonical path is used, so ~ and trailing slashes never reach a session as typed", async () => {
    const u = setup({ "project.check": () => ({ path: "/home/u/proj", state: "folder" }) }); const p = await open(u);
    fireEvent.change(p, { target: { value: "~/proj/" } }); await act(async () => { fireEvent.keyDown(p, { key: "Enter" }); }); expect(screen.getByLabelText("Project folder").textContent).toContain("proj");
    const box = screen.getByLabelText("Message"); fireEvent.change(box, { target: { value: "hi" } }); await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    await waitFor(() => expect(u.calls.find(([m]) => m === "session.create")![1].cwd).toBe("/home/u/proj"));
  });
  test("a folder that does not exist offers Create folder; creating it selects it", async () => {
    const u = setup(); const p = await open(u); fireEvent.change(p, { target: { value: "/work/missing-one" } }); await act(async () => { fireEvent.keyDown(p, { key: "Enter" }); });
    expect((await screen.findByRole("alert")).textContent).toContain("does not exist"); expect(screen.getByLabelText("Project folder").textContent).not.toContain("missing-one");
    await act(async () => { fireEvent.click(screen.getByText("Create folder")); }); await waitFor(() => expect(u.calls).toContainEqual(["project.createFolder", { path: "/work/missing-one" }]));
    await waitFor(() => expect(screen.getByLabelText("Project folder").textContent).toContain("missing-one"));
  });
  test("a file or a relative path is refused in the menu, with no create button, and the folder is left as it was", async () => {
    const u = setup(); const p = await open(u); fireEvent.change(p, { target: { value: "/work/a-file.txt" } }); await act(async () => { fireEvent.keyDown(p, { key: "Enter" }); });
    expect((await screen.findByRole("alert")).textContent).toContain("is a file"); expect(screen.queryByText("Create folder")).toBeNull();
    fireEvent.change(p, { target: { value: "rel/dir" } }); await act(async () => { fireEvent.keyDown(p, { key: "Enter" }); }); expect((await screen.findByRole("alert")).textContent).toMatch(/start with \/ or ~/); expect(screen.getByLabelText("Project folder").textContent).toContain("app");
  });
});
