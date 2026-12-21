import { useCallback, useEffect, useMemo, useState } from "react";
import { type Store, useStore } from "./store.ts";

interface P { id: string; name: string; models: number; source: "stored" | "env" | "none"; hint?: string }
interface M { id: string; name?: string; contextWindow?: number; reasoning?: boolean; inputPerMTok?: number; outputPerMTok?: number }
const SOURCE = { stored: "key saved", env: "key from environment", none: "no key" } as const;
const price = (n?: number) => (n === undefined ? "?" : n < 1 ? n.toFixed(2) : String(+n.toFixed(2)));
const label = (m: M) => `${m.name && m.name !== m.id ? `${m.name} (${m.id})` : m.id}${m.contextWindow ? ` · ${Math.round(m.contextWindow / 1000)}k` : ""}${m.inputPerMTok !== undefined ? ` · $${price(m.inputPerMTok)}/$${price(m.outputPerMTok)} per M` : ""}`;

/** Pick a provider, give it a key, check the key works, pick a model, make that the default. The key goes to the core and is never shown again. */
export function ProviderSection({ store }: { store: Store }) {
  const defaults = useStore(store, (s) => s.defaults); const connected = useStore(store, (s) => s.connected);
  const [providers, setProviders] = useState<P[]>([]); const [sel, setSel] = useState(defaults.provider);
  const [models, setModels] = useState<M[]>([]); const [model, setModel] = useState(defaults.model); const [filter, setFilter] = useState("");
  const [key, setKey] = useState(""); const [busy, setBusy] = useState(false); const [test, setTest] = useState<{ ok: boolean; text: string } | undefined>();

  const loadProviders = useCallback(async () => { try { setProviders((await store.rpc.call("providers.list")).providers); } catch (e) { store.error((e as Error).message); } }, [store]);
  useEffect(() => { if (connected) void loadProviders(); }, [connected, loadProviders]);
  useEffect(() => { setSel(defaults.provider); setModel(defaults.model); }, [defaults.provider, defaults.model]);
  useEffect(() => {
    if (!connected) return;
    let live = true; setModels([]); setFilter(""); setTest(undefined);
    store.rpc.call("models.list", { provider: sel }).then((r: { models: M[] }) => {
      if (!live) return;
      setModels(r.models);
      setModel((cur) => (r.models.some((m) => m.id === cur) ? cur : sel === defaults.provider && r.models.some((m) => m.id === defaults.model) ? defaults.model : ""));
    }).catch((e: Error) => store.error(e.message));
    return () => { live = false; };
  }, [sel, connected, store, defaults.provider, defaults.model]);

  const cur = providers.find((p) => p.id === sel);
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return f ? models.filter((m) => `${m.id} ${m.name ?? ""}`.toLowerCase().includes(f) || m.id === model) : models;
  }, [models, filter, model]);
  const run = async (fn: () => Promise<void>) => { setBusy(true); try { await fn(); } catch (e) { store.error((e as Error).message); } finally { setBusy(false); } };
  const save = () => run(async () => { await store.rpc.call("auth.set", { provider: sel, key }); setKey(""); setTest(undefined); await loadProviders(); await store.sync(); });
  const remove = () => run(async () => { await store.rpc.call("auth.remove", { provider: sel }); setTest(undefined); await loadProviders(); await store.sync(); });
  const check = () => run(async () => {
    setTest(undefined);
    const r = await store.rpc.call("auth.test", { provider: sel, ...(model ? { model } : {}) });
    setTest(r.ok ? { ok: true, text: `Works. Answered from ${r.model}.` } : { ok: false, text: `${r.error ?? "The request failed."} (model ${r.model})` });
  });
  const makeDefault = () => run(async () => { await store.rpc.call("settings.update", { scope: "global", patch: { provider: sel, model } }); await store.sync(); });
  const isDefault = sel === defaults.provider && model === defaults.model;

  return (
    <section id="provider" data-testid="providers" className="prov">
      <header className="shead"><h3>Providers and keys</h3><p className="meta">Choose where the model runs, give Aiden a key for it, and pick the model new sessions start with. Keys stay on this computer.</p></header>
      <div className="scard">
        <div className="scard-h"><h4>Provider</h4>{cur && <span className={`pill ${cur.source === "none" ? "" : cur.source === "stored" ? "done" : "running"}`}>{SOURCE[cur.source]}</span>}</div>
        <select aria-label="Provider" className="wide" value={sel} onChange={(e) => setSel(e.target.value)}>
          {!providers.some((p) => p.id === sel) && <option value={sel}>{sel}</option>}
          {[...providers].sort((a, b) => Number(b.source !== "none") - Number(a.source !== "none")).map((p) => <option key={p.id} value={p.id}>{p.name} — {SOURCE[p.source]}</option>)}
        </select>
        <p className="meta hint">Providers with a key come first.</p>
      </div>
      <div className="scard">
        <div className="scard-h"><h4>API key</h4></div>
        {cur?.source === "stored" && <p className="meta" data-testid="key-status">A key is saved{cur.hint ? <> (ends in <code>{cur.hint}</code>)</> : null}. It is kept on this computer, readable only by your user account, and is never shown again.</p>}
        {cur?.source === "env" && <p className="meta" data-testid="key-status">This provider's key comes from an environment variable that was set when Aiden started. A key saved here would be used instead.</p>}
        {cur?.source === "none" && <p className="meta" data-testid="key-status">No key yet. Paste one below; it is used for this provider only.</p>}
        <div className="keyrow"><input type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} placeholder="Paste an API key" aria-label="API key" />
          <button className="primary" disabled={!key.trim() || busy} onClick={() => void save()}>Save key</button></div>
        <div className="btnrow">
          <button disabled={busy || cur?.source === "none"} onClick={() => void check()} title="Sends one tiny request (a few tokens) to check the key and model">Test (one tiny request)</button>
          {cur?.source === "stored" && <button className="quiet-danger" disabled={busy} onClick={() => void remove()}>Remove key</button>}
        </div>
        {test && <div className={`notice ${test.ok ? "ok" : "warn"}`} role="status" data-testid="key-test">{test.text}</div>}
      </div>
      <div className="scard">
        <div className="scard-h"><h4>Model</h4></div>
        {models.length > 30 && <input className="wide" aria-label="Filter models" placeholder="Type to narrow the list" value={filter} onChange={(e) => setFilter(e.target.value)} />}
        <select aria-label="Model" className="wide" value={model} onChange={(e) => setModel(e.target.value)}>
          {!model && <option value="">Choose a model…</option>}
          {shown.map((m) => <option key={m.id} value={m.id}>{label(m)}</option>)}
        </select>
        <div className="btnrow"><button className="primary" disabled={!model || isDefault || busy} onClick={() => void makeDefault()}>{isDefault ? "Default for new sessions" : "Set as default for new sessions"}</button>
          {model && cur?.source === "none" && <span className="meta">There is no key for this provider yet, so sessions using it will fail until you add one.</span>}</div>
        <p className="meta hint">Prices are dollars per million input and output tokens, from the model catalog. Existing sessions keep the model they started with.</p>
      </div>
    </section>
  );
}
