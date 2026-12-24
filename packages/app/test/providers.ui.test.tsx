// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ProviderSection } from "../src/renderer/Providers.tsx";
import { Store } from "../src/renderer/store.ts";

afterEach(cleanup);

const SECRET = "sk-test-NEVERSHOWTHIS-0001";
const models: Record<string, any[]> = {
  anthropic: [{ id: "claude-haiku-5-5", name: "Claude Haiku 5.5", contextWindow: 200000, inputPerMTok: 1, outputPerMTok: 5 }, { id: "claude-opus-5-5", contextWindow: 200000, inputPerMTok: 5, outputPerMTok: 25 }],
  openai: [{ id: "gpt-4.1", name: "GPT-4.1", contextWindow: 1047576, inputPerMTok: 2, outputPerMTok: 8 }, { id: "gpt-4.1-mini", contextWindow: 1047576, inputPerMTok: 0.4, outputPerMTok: 1.6 }],
};

/** A fake core that keeps its own key state, so the page is tested against what a real core would answer. */
function setup(over: Record<string, (p: any) => any> = {}) {
  const state: Record<string, { source: "stored" | "env" | "none"; hint?: string }> = { anthropic: { source: "env" }, openai: { source: "none" } };
  const calls: [string, any][] = []; const naming: { chosen: { provider: string; model: string } | null } = { chosen: null };
  const handlers: Record<string, (p: any) => any> = {
    "providers.list": () => ({ providers: [{ id: "anthropic", name: "Anthropic", models: 2, ...state.anthropic }, { id: "openai", name: "OpenAI", models: 2, ...state.openai }] }),
    "models.list": (p) => ({ provider: p.provider, models: models[p.provider] ?? [] }),
    "auth.set": (p) => { state[p.provider] = { source: "stored", hint: p.key.slice(-4) }; return null; },
    "auth.remove": (p) => { const had = state[p.provider]?.source === "stored"; state[p.provider] = { source: "none" }; return { removed: had }; },
    "auth.test": (p) => ({ ok: true, model: p.model ?? "cheapest" }),
    "settings.get": () => ({ effective: { titleModel: naming.chosen }, titleAuto: { provider: "anthropic", model: "claude-haiku-5-5", name: "Claude Haiku 5.5", inputPerMTok: 1, outputPerMTok: 5 } }),
    "settings.update": (p) => { if ("titleModel" in p.patch) naming.chosen = p.patch.titleModel; return {}; },
    "hello": () => ({ protocol: 1, platform: "x", hasKey: true, defaults: { provider: "anthropic", model: "claude-haiku-5-5", mode: "workspace" } }),
    "project.list": () => ({ projects: [] }), "session.list": () => ({ sessions: [] }), "approval.pending": () => ({ requests: [] }),
    ...over,
  };
  const rpc: any = { calls, call: vi.fn(async (m: string, p: any) => { calls.push([m, p]); if (!handlers[m]) throw new Error("unexpected " + m); return handlers[m](p); }), onNotify() {}, onStatus() {} };
  const store = new Store(rpc); store.set({ connected: true });
  return { store, calls, state };
}
const text = () => document.body.textContent ?? "";

describe("provider, key and model", () => {
  test("lists every provider with where its key comes from, and starts on the default provider and model", async () => {
    const { store } = setup(); render(<ProviderSection store={store} />);
    await waitFor(() => expect(screen.getByText("Anthropic — key from environment")).toBeTruthy()); expect(screen.getByText("OpenAI — no key")).toBeTruthy();
    expect((screen.getByLabelText("Provider") as HTMLSelectElement).value).toBe("anthropic");
    await waitFor(() => expect((screen.getByLabelText("Model") as HTMLSelectElement).value).toBe("claude-haiku-5-5"));
    expect(screen.getByText(/Claude Haiku 5.5 \(claude-haiku-5-5\) · 200k · \$1\/\$5 per M/)).toBeTruthy();
  });
  test("choosing another provider loads its models, and with no model chosen the default button stays off", async () => {
    const { store, calls } = setup(); render(<ProviderSection store={store} />);
    await waitFor(() => screen.getByText("OpenAI — no key")); fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "openai" } });
    await waitFor(() => expect(calls).toContainEqual(["models.list", { provider: "openai" }])); await waitFor(() => screen.getByText(/GPT-4.1 \(gpt-4.1\)/));
    expect((screen.getByLabelText("Model") as HTMLSelectElement).value).toBe(""); expect((screen.getByText("Set as default for new sessions") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("key-status").textContent).toMatch(/No key yet/);
  });
  test("a pasted key is sent once, the box is cleared, and the page shows only its last four characters, never the key", async () => {
    const { store, calls } = setup(); render(<ProviderSection store={store} />);
    await waitFor(() => screen.getByText("OpenAI — no key")); fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "openai" } });
    const box = screen.getByLabelText("API key") as HTMLInputElement; expect(box.type).toBe("password");
    expect((screen.getByText("Save key") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box, { target: { value: SECRET } }); fireEvent.click(screen.getByText("Save key"));
    await waitFor(() => expect(calls).toContainEqual(["auth.set", { provider: "openai", key: SECRET }]));
    await waitFor(() => expect(screen.getByText("OpenAI — key saved")).toBeTruthy()); expect(box.value).toBe("");
    expect(screen.getByTestId("key-status").textContent).toMatch(/ends in 0001/); expect(text()).not.toContain("NEVERSHOWTHIS");
  });
  test("Test reports a working key with the model used, and a rejected one with the provider's reason", async () => {
    let ok = true; const { store, calls } = setup({ "auth.test": (p) => (ok ? { ok: true, model: p.model } : { ok: false, model: p.model, error: "401 invalid x-api-key" }) });
    render(<ProviderSection store={store} />); await waitFor(() => expect((screen.getByLabelText("Model") as HTMLSelectElement).value).toBe("claude-haiku-5-5"));
    fireEvent.click(screen.getByText("Test (one tiny request)")); await waitFor(() => expect(screen.getByTestId("key-test").textContent).toBe("Works. Answered from claude-haiku-5-5."));
    expect(calls).toContainEqual(["auth.test", { provider: "anthropic", model: "claude-haiku-5-5" }]);
    ok = false; fireEvent.click(screen.getByText("Test (one tiny request)")); await waitFor(() => expect(screen.getByTestId("key-test").textContent).toBe("401 invalid x-api-key (model claude-haiku-5-5)"));
  });
  test("Test is off when the provider has no key at all", async () => {
    const { store } = setup(); render(<ProviderSection store={store} />); await waitFor(() => screen.getByText("OpenAI — no key"));
    fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "openai" } }); await waitFor(() => expect((screen.getByText("Test (one tiny request)") as HTMLButtonElement).disabled).toBe(true));
  });
  test("a saved key can be removed, but a key from the environment cannot be removed from here", async () => {
    const { store, calls, state } = setup(); state.openai = { source: "stored", hint: "1234" };
    render(<ProviderSection store={store} />); await waitFor(() => screen.getByText("OpenAI — key saved")); expect(screen.queryByText("Remove key")).toBeNull(); // anthropic comes from the environment
    fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "openai" } }); await waitFor(() => screen.getByText("Remove key")); fireEvent.click(screen.getByText("Remove key"));
    await waitFor(() => expect(calls).toContainEqual(["auth.remove", { provider: "openai" }])); await waitFor(() => expect(screen.getByText("OpenAI — no key")).toBeTruthy()); expect(screen.queryByText("Remove key")).toBeNull();
  });
  test("choosing a provider and model and pressing the button saves both as the global default and re-reads the server", async () => {
    const { store, calls } = setup(); render(<ProviderSection store={store} />); await waitFor(() => screen.getByText("OpenAI — no key"));
    fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "openai" } }); await waitFor(() => screen.getByText(/GPT-4.1 \(gpt-4.1\)/));
    fireEvent.change(screen.getByLabelText("Model"), { target: { value: "gpt-4.1-mini" } });
    expect(screen.getByText(/no key for this provider yet/)).toBeTruthy(); // saving a default without a key is allowed, but the page says it will fail
    fireEvent.click(screen.getByText("Set as default for new sessions"));
    await waitFor(() => expect(calls).toContainEqual(["settings.update", { scope: "global", patch: { provider: "openai", model: "gpt-4.1-mini" } }]));
    await waitFor(() => expect(calls.filter(([m]) => m === "hello").length).toBeGreaterThan(0)); // store.sync re-reads defaults
  });
  test("a long model list (a gateway with hundreds) can be filtered", async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ id: `vendor/model-${i}`, contextWindow: 8000 }));
    const { store } = setup({ "models.list": (p) => ({ provider: p.provider, models: p.provider === "anthropic" ? many : [] }) });
    render(<ProviderSection store={store} />); const f = await screen.findByLabelText("Filter models");
    fireEvent.change(f, { target: { value: "model-5" } }); await waitFor(() => expect(Array.from((screen.getByLabelText("Model") as HTMLSelectElement).options).filter((o) => o.value).length).toBe(11)); // model-5 and model-50..59
  });
});

describe("chat naming model", () => {
  test("Auto names the cheapest model it will use, with its price", async () => {
    const { store } = setup(); render(<ProviderSection store={store} />);
    await waitFor(() => expect(screen.getByTestId("naming-auto").textContent).toMatch(/Claude Haiku 5\.5.*\$1\/\$5 per M/));
    expect(screen.getByRole("button", { name: "Auto" }).getAttribute("aria-pressed")).toBe("true");
  });
  test("choosing a model of another provider saves provider and model together, and Auto clears it", async () => {
    const { store, calls } = setup(); render(<ProviderSection store={store} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Choose a model" }).hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Choose a model" }));
    await waitFor(() => expect(screen.getByLabelText("Naming model")).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Naming provider"), { target: { value: "openai" } });
    await waitFor(() => expect(screen.getByText(/gpt-4\.1-mini/)).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Naming model"), { target: { value: "gpt-4.1-mini" } });
    await waitFor(() => expect(calls.some(([m, p]) => m === "settings.update" && p.patch.titleModel?.model === "gpt-4.1-mini" && p.patch.titleModel?.provider === "openai")).toBe(true));
    await waitFor(() => expect(screen.getByText(/There is no key for openai/)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Auto" }));
    await waitFor(() => expect(calls.some(([m, p]) => m === "settings.update" && p.patch.titleModel === null)).toBe(true));
  });
});
