// @vitest-environment jsdom
// Look and feel: theme parsing and application, the Appearance settings, greetings, and smooth streaming.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Appearance } from "../src/renderer/Appearance.tsx";
import { GREETINGS, NewSession, pickGreeting } from "../src/renderer/Composer.tsx";
import { StreamingMarkdown } from "../src/renderer/Markdown.tsx";
import { Settings } from "../src/renderer/Settings.tsx";
import { Store } from "../src/renderer/store.ts";
import { DEFAULT_THEME, PRESETS, applyTheme, loadTheme, parseTheme, themeVars } from "../src/renderer/theme.ts";

beforeEach(() => { localStorage.clear(); document.documentElement.removeAttribute("style"); });
afterEach(cleanup);
const css = (k: string) => document.documentElement.style.getPropertyValue(k);

describe("theme model", () => {
  test("anything stored is re-checked: bad colours, unknown presets and out-of-range sizes fall back or clamp", () => {
    const t = parseTheme({ preset: "nope", custom: { bg: "red", accent: "#ABCDEF", dark: "yes" }, font: "comic", uiSize: 900, chatSize: 2, codeSize: "big" });
    expect(t.preset).toBe("auto"); expect(t.custom.bg).toBe(DEFAULT_THEME.custom.bg); expect(t.custom.accent).toBe("#abcdef"); expect(t.custom.dark).toBe(true);
    expect(t.font).toBe("instrument"); expect(t.uiSize).toBe(125); expect(t.chatSize).toBe(13); expect(t.codeSize).toBe(DEFAULT_THEME.codeSize);
    expect(parseTheme(null)).toEqual(DEFAULT_THEME); expect(loadTheme({ getItem: () => "{not json" })).toEqual(DEFAULT_THEME);
  });
  test("a custom font name cannot break out of the CSS value", () => {
    const v = themeVars(parseTheme({ font: "custom", customFont: 'Evil; } body { display:none' }), true); expect(v["--font"]).not.toMatch(/[;{}]/); expect(v["--font"]).toContain("Evil");
  });
  test("auto follows the system; a preset is fixed; the muted shade is mixed from text and background", () => {
    expect(themeVars(DEFAULT_THEME, true)["--bg"]).toBe(PRESETS.nocturne!.bg); expect(themeVars(DEFAULT_THEME, false)["--bg"]).toBe(PRESETS.daylight!.bg);
    expect(themeVars({ ...DEFAULT_THEME, preset: "ember" }, false)["--bg"]).toBe(PRESETS.ember!.bg); expect(themeVars(DEFAULT_THEME, true)["--muted"]).toContain("color-mix");
  });
  test("applying sets the variables, the colour scheme and the zoom on the root element", () => {
    applyTheme({ ...DEFAULT_THEME, preset: "frost", uiSize: 110, chatSize: 17 }, document, false);
    expect(css("--accent")).toBe(PRESETS.frost!.accent); expect(css("color-scheme")).toBe("light"); expect(css("zoom")).toBe("1.1"); expect(css("--fs-chat")).toBe("17px");
  });
});

describe("appearance settings", () => {
  test("choosing a preset applies it at once and keeps it for next time", () => {
    render(<Appearance />); fireEvent.click(screen.getByLabelText("Moss"));
    expect(css("--accent")).toBe(PRESETS.moss!.accent); expect(loadTheme().preset).toBe("moss"); expect(screen.getByLabelText("Moss").getAttribute("aria-pressed")).toBe("true");
  });
  test("editing one colour starts a custom theme from what is on screen and changes only that colour", () => {
    render(<Appearance />); fireEvent.click(screen.getByLabelText("Ember")); fireEvent.change(screen.getByLabelText("Accent"), { target: { value: "#ff0066" } });
    const t = loadTheme(); expect(t.preset).toBe("custom"); expect(t.custom.accent).toBe("#ff0066"); expect(t.custom.bg).toBe(PRESETS.ember!.bg); expect(css("--accent")).toBe("#ff0066");
  });
  test("fonts and the three sizes apply; a font that is not bundled can be typed in; reset restores the defaults", () => {
    render(<Appearance />); fireEvent.change(screen.getByLabelText("Interface font"), { target: { value: "inter" } }); expect(css("--font")).toContain("Inter Variable");
    fireEvent.change(screen.getByLabelText("Interface font"), { target: { value: "custom" } }); fireEvent.change(screen.getByLabelText("Interface font name"), { target: { value: "Avenir Next" } }); expect(css("--font")).toMatch(/^Avenir Next,/);
    fireEvent.change(screen.getByLabelText("Message text"), { target: { value: "18" } }); expect(css("--fs-chat")).toBe("18px");
    fireEvent.change(screen.getByLabelText("Code text"), { target: { value: "14" } }); expect(css("--fs-code")).toBe("14px");
    fireEvent.change(screen.getByLabelText("Interface size"), { target: { value: "115" } }); expect(css("zoom")).toBe("1.15");
    fireEvent.click(screen.getByText("Reset appearance")); expect(loadTheme()).toEqual(DEFAULT_THEME); expect(css("--fs-chat")).toBe("15px");
  });
  test("Settings shows Appearance, and the Extras part shows skills and servers but not appearance", () => {
    const rpc: any = { call: async () => ({}), onNotify() {}, onStatus() {} }; const s = new Store(rpc);
    const a = render(<Settings store={s} part="settings" />); fireEvent.click(screen.getByText("Appearance")); expect(screen.getByTestId("appearance")).toBeTruthy(); a.unmount();
    render(<Settings store={s} part="extras" />); expect(screen.queryByTestId("appearance")).toBeNull(); expect(screen.getByTestId("extras")).toBeTruthy();
  });
});

describe("greetings", () => {
  test("each is a short line, they are all different, and the pick covers the whole list", () => {
    expect(new Set(GREETINGS).size).toBe(GREETINGS.length); expect(GREETINGS.every((g) => g.length < 50)).toBe(true);
    expect(pickGreeting(() => 0)).toBe(GREETINGS[0]); expect(pickGreeting(() => 0.999999)).toBe(GREETINGS.at(-1));
  });
  test("the new-session screen shows one of them", () => {
    const rpc: any = { call: async () => ({}), onNotify() {}, onStatus() {} }; render(<NewSession store={new Store(rpc)} />);
    expect(GREETINGS).toContain(screen.getByRole("heading", { level: 2 }).textContent);
  });
});

describe("smooth streaming", () => {
  test("new text is revealed over several frames, never lost, and never ahead of what has arrived", async () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    const { container, rerender } = render(<StreamingMarkdown text="Hello" />); const shown = () => container.textContent ?? "";
    expect(shown()).toBe("Hello"); // starts from what is there: no replay on open
    rerender(<StreamingMarkdown text={"Hello, this is a longer piece of streamed text that arrives in one lump."} />);
    expect(shown().length).toBeLessThan(30); // not all at once
    for (let i = 0; i < 4; i++) await act(async () => { vi.advanceTimersByTime(17); }); const mid = shown().length; expect(mid).toBeGreaterThan(5); expect(mid).toBeLessThan(70);
    for (let i = 0; i < 80; i++) await act(async () => { vi.advanceTimersByTime(17); }); expect(shown()).toContain("arrives in one lump."); vi.useRealTimers();
  });
  test("with smoothing off the text is shown as it arrives", () => {
    const { container } = render(<StreamingMarkdown text="abc def" smooth={false} />); expect(container.textContent).toBe("abc def");
  });
});

describe("streaming pace has an upper bound", () => {
  test("a large burst is never revealed faster than MAX_CPS, and the live text carries on into the final answer without replaying", async () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    const { MAX_CPS } = await import("../src/renderer/Markdown.tsx"); const big = "word ".repeat(400);
    const { container, rerender } = render(<StreamingMarkdown text="" />); const shown = () => (container.textContent ?? "").length;
    rerender(<StreamingMarkdown text={big} />);
    for (let i = 0; i < 60; i++) await act(async () => { vi.advanceTimersByTime(17); }); // about one second
    expect(shown()).toBeLessThanOrEqual(MAX_CPS * 1.2); expect(shown()).toBeGreaterThan(MAX_CPS * 0.5);
    const before = shown(); rerender(<StreamingMarkdown text={big} final />); expect(shown()).toBeLessThanOrEqual(before + 2); // the turn ending does not dump the rest
    vi.useRealTimers();
  });
});
