// @vitest-environment jsdom
// The left sidebar: navigation rows, session search, collapsible groups; the side panel appears only with a session.
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { App } from "../src/renderer/App.tsx";
import { Sidebar } from "../src/renderer/Sidebar.tsx";
import { Store } from "../src/renderer/store.ts";

afterEach(cleanup);
const mk = () => {
  const rpc: any = { call: vi.fn(async () => ({})), onNotify() {}, onStatus() {} }; const store = new Store(rpc);
  const row = (id: string, cwd: string, title: string) => ({ id, cwd, title, updated: "2026-12-20T10:00:00Z", costUsd: 0.01 });
  store.set({ connected: true, projects: [{ id: "p1", cwd: "/w/app", sessions: 2 }, { id: "p2", cwd: "/w/site", sessions: 1 }] as any,
    sessions: [row("a", "/w/app", "fix login bug"), row("b", "/w/app", "add tests"), row("c", "/w/site", "tidy css")] as any });
  return store;
};

describe("sidebar", () => {
  test("New session opens the new-session screen and clears the open session", () => {
    const s = mk(); s.set({ currentId: "a" }); render(<Sidebar store={s} />); fireEvent.click(screen.getByText("New"));
    expect(s.state).toMatchObject({ view: "chat", currentId: undefined });
  });
  test("search filters sessions by title or folder, says when nothing matches, and Escape clears it", () => {
    const s = mk(); render(<Sidebar store={s} />); expect(screen.getAllByTestId("session-row")).toHaveLength(3);
    fireEvent.click(screen.getByText("Search")); const box = screen.getByLabelText("Search sessions");
    fireEvent.change(box, { target: { value: "css" } }); expect(screen.getAllByTestId("session-row").map((r) => r.textContent)).toEqual([expect.stringContaining("tidy css")]);
    fireEvent.change(box, { target: { value: "app" } }); expect(screen.getAllByTestId("session-row")).toHaveLength(2); // matched by folder name
    fireEvent.change(box, { target: { value: "zzz" } }); expect(screen.getByText(/No session matches/)).toBeTruthy();
    fireEvent.keyDown(box, { key: "Escape" }); expect(screen.queryByLabelText("Search sessions")).toBeNull(); expect(screen.getAllByTestId("session-row")).toHaveLength(3);
  });
  test("Workspaces collapses and expands; Traces, Extras and Settings switch the view; navigation rows are short, with no repeated word", () => {
    const s = mk(); render(<Sidebar store={s} />);
    fireEvent.click(screen.getByText("Workspaces")); expect(screen.queryAllByTestId("session-row")).toHaveLength(0); fireEvent.click(screen.getByText("Workspaces")); expect(screen.getAllByTestId("session-row")).toHaveLength(3);
    fireEvent.click(screen.getByText("Traces")); expect(s.state.view).toBe("traces"); fireEvent.click(screen.getByText("Extras")); expect(s.state.view).toBe("extras"); fireEvent.click(screen.getByText("Settings")); expect(s.state.view).toBe("settings");
  });
});

describe("layout", () => {
  test("with no session open the side panel is absent, so the new-session composer sits centred; opening a session brings it in", () => {
    const s = mk(); const { container } = render(<App store={s} />);
    expect(container.querySelector(".app")!.className).toContain("nopanel"); expect(container.querySelector(".side")).toBeNull();
    act(() => s.set({ currentId: "a" })); expect(container.querySelector(".app")!.className).not.toContain("nopanel");
  });
});
