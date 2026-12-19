// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Settings } from "../src/renderer/Settings.tsx";
import { PullRequestPanel } from "../src/renderer/PullRequests.tsx";
import { Store } from "../src/renderer/store.ts";

afterEach(() => { cleanup(); delete (window as any).aiden; });
const fake = (handlers: Record<string, (p: any) => any>) => { const calls: [string, any][] = []; const rpc: any = { calls, call: vi.fn(async (m: string, p: any) => { calls.push([m, p]); if (!handlers[m]) throw new Error("unexpected " + m); return handlers[m](p); }), onNotify() {}, onStatus() {} }; const s = new Store(rpc); s.set({ connected: true, projects: [{ id: "p1", cwd: "/work/app", sessions: 1 }], hasKey: true }); return { store: s, rpc }; };
const settingsData = { global: { mode: "workspace", mcp: { servers: { fx: { command: "node", args: ["s.js"], disabledTools: [] } } } }, project: {}, effective: { mode: "workspace" }, notes: ["Project settings asked for mode \"full\", which is looser than \"workspace\"; kept \"workspace\"."], dataDir: "/home/u/.aiden" };
const extData = { skills: [{ name: "release", description: "Cut a release", source: "project", hash: "abc", disabled: false, trusted: false }, { name: "notes", description: "Take notes", source: "global", hash: "def", disabled: false, trusted: true }], diagnostics: [{ dir: "/work/app/.agents/skills/bad", problem: "description is missing" }],
  mcp: [{ name: "fx", source: "global", command: "node", args: ["s.js"], disabled: false, disabledTools: [], trusted: true, state: "ready", tools: [{ name: "echo", description: "Echo", readOnly: true, enabled: true }, { name: "shout", description: "Up", readOnly: false, enabled: true }] }, { name: "projsrv", source: "project", command: "sh", args: ["x"], disabled: false, disabledTools: [], trusted: false, state: "needs trust", tools: [] }], notes: [] };

describe("settings page", () => {
  const setup = () => fake({ "settings.get": () => settingsData, "extensions.list": () => extData, "settings.update": (p) => ({ ...settingsData, global: { ...settingsData.global, ...p.patch } }) });
  test("shows skills with their trust state, MCP servers with tools, refusal notes, and the data folder", async () => {
    const { store } = setup(); render(<Settings store={store} />); await waitFor(() => expect(screen.getAllByTestId("skill-row")).toHaveLength(2));
    const rel = screen.getAllByTestId("skill-row")[0]!; expect(within(rel).getByText("asks on first use")).toBeTruthy(); expect(within(screen.getAllByTestId("skill-row")[1]!).queryByText("asks on first use")).toBeNull();
    expect(screen.getByText(/description is missing/)).toBeTruthy(); expect(screen.getByTestId("settings-notes").textContent).toMatch(/looser than/); expect(screen.getByText("/home/u/.aiden")).toBeTruthy();
    expect(screen.getAllByTestId("mcp-row")).toHaveLength(2); expect(screen.getByText(/has not been started/)).toBeTruthy(); expect(screen.queryByLabelText(/Tool projsrv/)).toBeNull(); // an untrusted project server shows no tools: it was never started
  });
  test("an untrusted project server has a button that trusts that exact command and shows the result", async () => {
    const f = fake({ "settings.get": () => settingsData, "extensions.list": () => extData, "extensions.trust": () => ({ ...extData, mcp: [extData.mcp[0], { ...extData.mcp[1], trusted: true, state: "ready", tools: [{ name: "t", description: "", readOnly: false, enabled: true }] }] }) });
    render(<Settings store={f.store} />); await waitFor(() => screen.getByText("Trust this command and start it")); fireEvent.click(screen.getByText("Trust this command and start it"));
    await waitFor(() => expect(f.rpc.calls).toContainEqual(["extensions.trust", { cwd: "/work/app", server: "projsrv" }])); await waitFor(() => screen.getByLabelText("Tool projsrv/t")); expect(screen.queryByText(/has not been started/)).toBeNull();
  });
  test("switching a tool off sends the new disabled list for that server; switching a skill off sends it to the global list", async () => {
    const { store, rpc } = setup(); render(<Settings store={store} />); await waitFor(() => screen.getByLabelText("Tool fx/shout"));
    fireEvent.click(screen.getByLabelText("Tool fx/shout")); await waitFor(() => expect(rpc.calls.find(([m]: any) => m === "settings.update")).toBeTruthy());
    expect(rpc.calls.find(([m]: any) => m === "settings.update")[1]).toEqual({ scope: "global", cwd: "/work/app", patch: { mcp: { servers: { fx: { command: "node", args: ["s.js"], disabledTools: ["shout"] } } } } });
    fireEvent.click(screen.getByLabelText("Enable skill notes")); await waitFor(() => expect(rpc.calls.filter(([m]: any) => m === "settings.update")).toHaveLength(2)); expect(rpc.calls.filter(([m]: any) => m === "settings.update")[1][1].patch).toEqual({ skills: { disabled: ["notes"] } });
  });
  test("the project mode choice is sent as a project-scope update; the key box appears only in the desktop app and never shows the key back", async () => {
    const { store, rpc } = setup(); render(<Settings store={store} />); await waitFor(() => screen.getByLabelText("Project mode")); fireEvent.change(screen.getByLabelText("Project mode"), { target: { value: "ask" } });
    await waitFor(() => expect(rpc.calls.find(([m, p]: any) => m === "settings.update" && p.scope === "project")).toBeTruthy()); expect(screen.queryByLabelText("API key")).toBeNull(); cleanup();
    const saveKey = vi.fn(async () => {}); (window as any).aiden = { saveKey }; const s2 = setup(); render(<Settings store={s2.store} />); const box = await screen.findByLabelText("API key") as HTMLInputElement; expect(box.type).toBe("password");
    fireEvent.change(box, { target: { value: "sk-ant-test-1234567890" } }); fireEvent.click(screen.getByText("Save to the system keychain")); await waitFor(() => expect(saveKey).toHaveBeenCalledWith("sk-ant-test-1234567890")); await waitFor(() => expect(box.value).toBe(""));
  });
});

describe("pull request panel", () => {
  const status = { isRepo: true, branch: "feat", upstream: "origin/feat", ahead: 0, behind: 0, changed: [{ status: "M", path: "a.ts" }], remote: "x" };
  const prs = [{ number: 7, title: "Add thing", url: "https://github.com/o/r/pull/7", branch: "feat", draft: false, state: "OPEN", author: "me", review: "CHANGES_REQUESTED", comments: 2, checks: { passed: 3, failed: 1, pending: 1, failing: ["lint"] } }];
  test("shows the branch, changes and each pull request with its checks and comments; commit and push are buttons that call the core", async () => {
    const { store, rpc } = fake({ "git.status": () => status, "pr.list": () => ({ prs }), "git.commit": () => ({ commit: "abc1234" }), "git.push": () => ({ output: "pushed" }) });
    render(<PullRequestPanel store={store} cwd="/work/app" />); await waitFor(() => screen.getByTestId("pr-row")); const row = screen.getByTestId("pr-row");
    expect(within(row).getByText(/#7 Add thing/)).toBeTruthy(); expect(within(row).getByText(/1 failing \(lint\)/)).toBeTruthy(); expect(within(row).getByText(/2 comments/)).toBeTruthy(); expect(within(row).getByText(/changes requested/)).toBeTruthy();
    expect((screen.getByText("Commit all changes") as HTMLButtonElement).disabled).toBe(true); fireEvent.change(screen.getByLabelText("Commit message"), { target: { value: "fix a" } }); fireEvent.click(screen.getByText("Commit all changes"));
    await waitFor(() => expect(rpc.calls).toContainEqual(["git.commit", { cwd: "/work/app", message: "fix a" }])); await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Committed abc1234"));
  });
  test("a missing gh is explained next to the git controls rather than breaking the panel; creating a PR needs the branch pushed", async () => {
    const { store } = fake({ "git.status": () => ({ ...status, upstream: undefined, ahead: 1 }), "pr.list": () => { throw new Error("The GitHub CLI (`gh`) is not installed or not on PATH."); } });
    render(<PullRequestPanel store={store} cwd="/work/app" />); await waitFor(() => screen.getByText(/GitHub CLI/)); expect(screen.getByText(/Push \(set upstream\)/)).toBeTruthy();
    fireEvent.click(screen.getByText("Create a pull request from this branch")); fireEvent.change(screen.getByLabelText("PR title"), { target: { value: "T" } }); expect((screen.getByText("Create pull request") as HTMLButtonElement).disabled).toBe(true);
  });
  test("a folder that is not a repository says so", async () => { const { store } = fake({ "git.status": () => ({ isRepo: false, ahead: 0, behind: 0, changed: [] }), "pr.list": () => ({ prs: [] }) }); render(<PullRequestPanel store={store} cwd="/x" />); await waitFor(() => screen.getByText(/not a git repository/)); });
});
