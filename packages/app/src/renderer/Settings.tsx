import { useCallback, useEffect, useState } from "react";
import { base } from "./format.ts";
import { type Store, useStore } from "./store.ts";

interface Ext { skills: { name: string; description: string; source: "global" | "project"; hash: string; disabled: boolean; trusted: boolean }[]; diagnostics: { dir: string; problem: string }[]; mcp: McpRow[]; notes: string[] }
interface McpRow { name: string; source: "global" | "project"; command: string; args: string[]; disabled: boolean; disabledTools: string[]; trusted: boolean; state: string; error?: string; tools: { name: string; description: string; readOnly: boolean; enabled: boolean }[] }

export function Settings({ store }: { store: Store }) {
  const currentId = useStore(store, (s) => s.currentId); const hasKey = useStore(store, (s) => s.hasKey); const models = useStore(store, (s) => s.models);
  const defaults = useStore(store, (s) => s.defaults); const projects = useStore(store, (s) => s.projects); const connected = useStore(store, (s) => s.connected);
  const cwdOfCurrent = currentId ? store.state.states[currentId]?.cwd ?? store.chatOf(currentId).cwd : undefined;
  const [cwd, setCwd] = useState<string | undefined>(cwdOfCurrent || projects[0]?.cwd);
  const [data, setData] = useState<any>(); const [ext, setExt] = useState<Ext>(); const [key, setKey] = useState(""); const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setData(await store.rpc.call("settings.get", cwd ? { cwd } : {})); setExt(cwd ? await store.rpc.call("extensions.list", { cwd }) : undefined); } catch (e) { store.error((e as Error).message); }
  }, [store, cwd]);
  useEffect(() => { if (connected) void load(); }, [load, connected]);
  const update = async (scope: "global" | "project", patch: Record<string, unknown>) => { setBusy(true); try { setData(await store.rpc.call("settings.update", { scope, ...(cwd ? { cwd } : {}), patch })); if (cwd) setExt(await store.rpc.call("extensions.list", { cwd })); } catch (e) { store.error((e as Error).message); } finally { setBusy(false); } };
  const electron = (window as any).aiden; const eff = data?.effective;
  const servers = (data?.global?.mcp?.servers ?? {}) as Record<string, any>;
  const setServer = (name: string, patch: Record<string, unknown>) => update("global", { mcp: { servers: { ...servers, [name]: { ...servers[name], ...patch } } } });
  const toggleSkill = (name: string, off: boolean) => { const cur: string[] = data?.global?.skills?.disabled ?? []; return update("global", { skills: { disabled: off ? [...new Set([...cur, name])] : cur.filter((x) => x !== name) } }); };
  const [nm, setNm] = useState(""), [cmd, setCmd] = useState(""), [args, setArgs] = useState("");

  return (
    <div className="page settings" data-testid="settings">
      <h2>Settings</h2>
      <section><h3>Provider and key</h3>
        <p>{hasKey ? "An Anthropic API key is available to the core." : "No API key is available, so the model cannot be called."}</p>
        {electron?.saveKey ? (
          <div className="row"><input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk-ant-…" aria-label="API key" />
            <button className="primary" disabled={!key || busy} onClick={async () => { setBusy(true); try { await electron.saveKey(key); setKey(""); } catch (e) { store.error((e as Error).message); } finally { setBusy(false); } }}>Save to the system keychain</button></div>
        ) : <p className="meta">Keys are read from the <code>ANTHROPIC_API_KEY</code> environment variable when you start Aiden. The desktop app stores one in the operating system's keychain instead. A project can never set a key or an endpoint.</p>}
      </section>
      <section><h3>Defaults</h3>
        <label>Model <select aria-label="Default model" value={data?.global?.model ?? defaults.model} onChange={(e) => void update("global", { model: e.target.value })}>{[...new Set([data?.global?.model ?? defaults.model, ...models.map((m) => m.id)])].map((m) => <option key={m}>{m}</option>)}</select></label>{" "}
        <label>Permission mode <select aria-label="Default mode" value={data?.global?.mode ?? defaults.mode} onChange={(e) => void update("global", { mode: e.target.value })}><option value="ask">Ask before changes</option><option value="workspace">Workspace (sandboxed)</option><option value="full">Full access</option></select></label>
      </section>
      <section><h3>Project</h3>
        <label>Folder <select aria-label="Project" value={cwd ?? ""} onChange={(e) => setCwd(e.target.value || undefined)}><option value="">(none)</option>{projects.map((p) => <option key={p.id} value={p.cwd}>{base(p.cwd)}</option>)}</select></label>
        {cwd && data && <>
          <p className="meta">A project can only make things stricter than your global settings. Effective mode here: <strong>{eff?.mode ?? defaults.mode}</strong>.</p>
          <label>Project mode <select aria-label="Project mode" value={data.project?.mode ?? ""} onChange={(e) => void update("project", { mode: e.target.value || null })}><option value="">(use the global setting)</option><option value="ask">Ask before changes</option><option value="workspace">Workspace (sandboxed)</option><option value="full">Full access</option></select></label>
        </>}
        {data?.notes?.length > 0 && <div className="notes" data-testid="settings-notes">{data.notes.map((n: string, i: number) => <div key={i} className="notice warn">{n}</div>)}</div>}
      </section>
      {ext && <>
        <section><h3>Skills</h3>
          {ext.skills.length === 0 && <p className="meta">No skills found. Put a folder with a SKILL.md in <code>.agents/skills/</code> in a project, or in the skills folder of the data directory.</p>}
          {ext.skills.map((s) => (
            <div key={s.name} className="extrow" data-testid="skill-row">
              <label><input type="checkbox" checked={!s.disabled} disabled={busy} onChange={(e) => void toggleSkill(s.name, !e.target.checked)} aria-label={`Enable skill ${s.name}`} /> <strong>{s.name}</strong></label>
              <span className={`badge ${s.source}`}>{s.source}</span>{s.source === "project" && <span className={`badge ${s.trusted ? "ok" : "ask"}`}>{s.trusted ? "trusted" : "asks on first use"}</span>}
              <div className="meta">{s.description}</div>
            </div>))}
          {ext.diagnostics.map((d, i) => <div key={i} className="notice warn">{base(d.dir)}: {d.problem}</div>)}
        </section>
        <section><h3>MCP servers</h3>
          <p className="meta">An MCP server is a program that runs on this computer outside the sandbox. A server from a project asks before its first use and again when its command changes.</p>
          {ext.mcp.length === 0 && <p className="meta">None configured.</p>}
          {ext.mcp.map((m) => (
            <div key={m.name} className="extrow" data-testid="mcp-row">
              <strong>{m.name}</strong> <span className={`badge ${m.source}`}>{m.source}</span> <span className={`badge ${m.state === "ready" ? "ok" : m.state === "failed" ? "err" : ""}`}>{m.state}</span>{m.source === "project" && <span className={`badge ${m.trusted ? "ok" : "ask"}`}>{m.trusted ? "trusted" : "not started"}</span>}
              <div className="meta"><code>{m.command} {m.args.join(" ")}</code></div>
              {m.source === "project" && !m.trusted && <div className="notice warn">This project wants to run the program above on your computer, outside the sandbox. It has not been started. <button disabled={busy} onClick={async () => { setBusy(true); try { setExt(await store.rpc.call("extensions.trust", { cwd, server: m.name })); } catch (e) { store.error((e as Error).message); } finally { setBusy(false); } }}>Trust this command and start it</button></div>}{m.error && <div className="notice error">{m.error}</div>}
              {m.source === "global" && <label className="meta"><input type="checkbox" checked={!m.disabled} disabled={busy} onChange={(e) => void setServer(m.name, { disabled: !e.target.checked })} aria-label={`Enable server ${m.name}`} /> enabled</label>}
              {m.tools.map((t) => (
                <label key={t.name} className="tooltoggle" title={t.description}><input type="checkbox" checked={t.enabled} disabled={busy || m.source !== "global"} aria-label={`Tool ${m.name}/${t.name}`}
                  onChange={(e) => void setServer(m.name, { disabledTools: e.target.checked ? m.disabledTools.filter((x) => x !== t.name) : [...m.disabledTools, t.name] })} /> {t.name}{t.readOnly ? <span className="meta"> (read-only)</span> : null}</label>))}
            </div>))}
          <details><summary>Add a server</summary>
            <div className="row"><input aria-label="Server name" placeholder="name" value={nm} onChange={(e) => setNm(e.target.value)} /><input aria-label="Command" placeholder="command (for example npx)" value={cmd} onChange={(e) => setCmd(e.target.value)} /><input aria-label="Arguments" placeholder="arguments, space separated" value={args} onChange={(e) => setArgs(e.target.value)} />
              <button disabled={!nm || !cmd || busy} onClick={async () => { await setServer(nm, { command: cmd, args: args.split(/\s+/).filter(Boolean) }); setNm(""); setCmd(""); setArgs(""); }}>Add</button></div>
          </details>
        </section></>}
      <section><h3>Data</h3><p className="meta">Sessions, traces and settings live in <code>{data?.dataDir ?? "…"}</code>, outside any project.</p></section>
    </div>
  );
}
