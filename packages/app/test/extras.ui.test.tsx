// @vitest-environment jsdom
// Extras: skills and MCP servers, global by default, with an explicit switch to one project.
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Settings } from "../src/renderer/Settings.tsx";
import { Store } from "../src/renderer/store.ts";

afterEach(cleanup);
const skill = (name: string, source: "global" | "project") => ({ name, description: `${name} desc`, source, hash: "h", disabled: false, trusted: source === "global" });
const globalExt = { skills: [skill("notes", "global")], diagnostics: [], notes: [], mcp: [{ name: "gsrv", source: "global", command: "node", args: ["g.js"], disabled: false, disabledTools: [], trusted: true, state: "not started", tools: [] }] };
const projectExt = { skills: [skill("notes", "global"), skill("release", "project")], diagnostics: [], notes: [], mcp: [globalExt.mcp[0], { name: "psrv", source: "project", command: "node", args: ["p.js"], disabled: false, disabledTools: [], trusted: true, state: "ready", tools: [] }] };
function setup() {
  const calls: [string, any][] = [];
  const rpc: any = { calls, call: vi.fn(async (m: string, p: any) => {
    calls.push([m, p]);
    if (m === "settings.get") return { global: { mcp: { servers: { gsrv: { command: "node", args: ["g.js"] } } } }, project: p.cwd ? { mcp: { servers: { psrv: { command: "node", args: ["p.js"] } } } } : undefined, effective: { mode: "workspace" }, notes: [], dataDir: "/d" };
    if (m === "extensions.list") return p.cwd ? projectExt : globalExt;
    if (m === "settings.update") return { global: {}, project: {}, effective: { mode: "workspace" }, notes: [], dataDir: "/d" };
    if (m === "providers.list") return { providers: [] }; if (m === "models.list") return { provider: "anthropic", models: [] };
    return {};
  }), onNotify() {}, onStatus() {} };
  const store = new Store(rpc); store.set({ connected: true, projects: [{ id: "p1", cwd: "/work/app", sessions: 1 }, { id: "p2", cwd: "/work/site", sessions: 0 }] as any });
  return { store, calls };
}
const lists = (calls: [string, any][]) => calls.filter(([m]) => m === "extensions.list").map(([, p]) => p);

describe("extras scope", () => {
  test("it opens on Global: no folder is involved, no folder picker is shown, and only global extras are listed", async () => {
    const { store, calls } = setup(); render(<Settings store={store} part="extras" />); await waitFor(() => screen.getByText("gsrv"));
    expect(lists(calls)).toEqual([{}]); expect(calls.find(([m]) => m === "settings.get")![1]).toEqual({}); expect(screen.queryByLabelText("Project")).toBeNull();
    expect(screen.getByText("Global").getAttribute("aria-pressed")).toBe("true"); expect(screen.getAllByTestId("skill-row")).toHaveLength(1); expect(screen.queryByText("psrv")).toBeNull();
  });
  test("This project asks for a folder, then lists that folder's extras alongside the global ones", async () => {
    const { store, calls } = setup(); render(<Settings store={store} part="extras" />); await waitFor(() => screen.getByText("gsrv")); fireEvent.click(screen.getByText("This project"));
    await waitFor(() => expect(lists(calls).at(-1)).toEqual({ cwd: "/work/app" })); await waitFor(() => screen.getByText("psrv")); expect(screen.getAllByTestId("skill-row")).toHaveLength(2); expect(screen.getByLabelText("Project")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Project"), { target: { value: "/work/site" } }); await waitFor(() => expect(lists(calls).at(-1)).toEqual({ cwd: "/work/site" }));
  });
  test("a skill switched off in Global is written to global settings with no folder; in a project it is written to that project", async () => {
    const { store, calls } = setup(); render(<Settings store={store} part="extras" />); await waitFor(() => screen.getByLabelText("Enable skill notes")); fireEvent.click(screen.getByLabelText("Enable skill notes"));
    await waitFor(() => expect(calls.filter(([m]) => m === "settings.update")).toHaveLength(1)); expect(calls.find(([m]) => m === "settings.update")![1]).toEqual({ scope: "global", patch: { skills: { disabled: ["notes"] } } });
    fireEvent.click(screen.getByText("This project")); await waitFor(() => screen.getByLabelText("Enable skill release")); fireEvent.click(screen.getByLabelText("Enable skill release"));
    await waitFor(() => expect(calls.filter(([m]) => m === "settings.update")).toHaveLength(2)); expect(calls.filter(([m]) => m === "settings.update")[1]![1]).toEqual({ scope: "project", cwd: "/work/app", patch: { skills: { disabled: ["release"] } } });
  });
  test("in a project, only that project's own servers can be switched; a global server there is shown but read-only", async () => {
    const { store } = setup(); render(<Settings store={store} part="extras" />); fireEvent.click(screen.getByText("This project")); await waitFor(() => screen.getByText("psrv"));
    const rows = screen.getAllByTestId("mcp-row"); expect(within(rows[0]!).queryByLabelText("Enable server gsrv")).toBeNull(); expect(within(rows[1]!).getByLabelText("Enable server psrv")).toBeTruthy();
  });
  test("choosing This project with no folder says to choose one and lists nothing for a folder", async () => {
    const { store } = setup(); store.set({ projects: [] }); render(<Settings store={store} part="extras" />); fireEvent.click(screen.getByText("This project")); expect(screen.getByText(/Choose a folder/)).toBeTruthy();
  });
});
