import { useCallback, useEffect, useState } from "react";
import { base } from "./format.ts";
import { Appearance } from "./Appearance.tsx";
import { ProviderSection } from "./Providers.tsx";
import { type SettingsPage, type Store, useStore } from "./store.ts";

const PAGES: [SettingsPage, string, string][] = [["provider", "Providers and keys", "Where the model runs"], ["appearance", "Appearance", "Theme, fonts, sizes"], ["permissions", "Permissions", "Modes and projects"], ["data", "Data", "Where things are kept"]];

interface Ext { skills: { name: string; description: string; source: "global" | "project"; hash: string; disabled: boolean; trusted: boolean }[]; diagnostics: { dir: string; problem: string }[]; mcp: McpRow[]; notes: string[] }
interface McpRow { name: string; source: "global" | "project"; command: string; args: string[]; disabled: boolean; disabledTools: string[]; trusted: boolean; state: string; error?: string; tools: { name: string; description: string; readOnly: boolean; enabled: boolean }[] }

/** `part` splits the one page in two views: "settings" (provider, defaults, appearance, data) and "extras" (skills and MCP servers); "all" is both. */
export function Settings({ store, part = "all" }: { store: Store; part?: "all" | "settings" | "extras" }) {
  const showSettings = part !== "extras", showExtras = part !== "settings";
  const page = useStore(store, (s) => s.settingsPage); const pg = (id: SettingsPage) => part !== "settings" || page === id; // dedicated pages in Settings; the old single page elsewhere
  const currentId = useStore(store, (s) => s.currentId);
  const defaults = useStore(store, (s) => s.defaults); const projects = useStore(store, (s) => s.projects); const connected = useStore(store, (s) => s.connected);
  const cwdOfCurrent = currentId ? store.state.states[currentId]?.cwd ?? store.chatOf(currentId).cwd : undefined;
  const [cwd, setCwd] = useState<string | undefined>(cwdOfCurrent || projects[0]?.cwd);
  // Extras are global unless the person picks a project: what an extra does everywhere is the default, a project adds to it.
  const [scope, setScope] = useState<"global" | "project">("global"); const target: "global" | "project" = part === "extras" && scope === "project" ? "project" : "global";
  const at = part === "extras" && scope === "global" ? undefined : cwd; // the folder the calls are about; none means "global"
  const [data, setData] = useState<any>(); const [ext, setExt] = useState<Ext>(); const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setData(await store.rpc.call("settings.get", at ? { cwd: at } : {})); setExt(showExtras || at ? await store.rpc.call("extensions.list", at ? { cwd: at } : {}) : undefined); } catch (e) { store.error((e as Error).message); }
  }, [store, at, showExtras]);
  useEffect(() => { if (connected) void load(); }, [load, connected]);
  const update = async (scope: "global" | "project", patch: Record<string, unknown>) => { setBusy(true); try { setData(await store.rpc.call("settings.update", { scope, ...(at ? { cwd: at } : {}), patch })); if (showExtras || at) setExt(await store.rpc.call("extensions.list", at ? { cwd: at } : {})); } catch (e) { store.error((e as Error).message); } finally { setBusy(false); } };
  const eff = data?.effective;
  const servers = (data?.[target]?.mcp?.servers ?? {}) as Record<string, any>;
  const setServer = (name: string, patch: Record<string, unknown>) => update(target, { mcp: { servers: { ...servers, [name]: { ...servers[name], ...patch } } } });
  const toggleSkill = (name: string, off: boolean) => { const cur: string[] = data?.[target]?.skills?.disabled ?? []; return update(target, { skills: { disabled: off ? [...new Set([...cur, name])] : cur.filter((x) => x !== name) } }); };
  const [nm, setNm] = useState(""), [cmd, setCmd] = useState(""), [args, setArgs] = useState("");

  return (
    <div className={`page settings ${part === "settings" ? "withrail" : ""}`} data-testid={part === "extras" ? "extras" : "settings"}>
      <h2>{part === "extras" ? "Extras" : "Settings"}</h2>
      {part === "extras" && <p className="meta">Skills and MCP servers extend what the agent can do.</p>}
      {part === "settings" && <nav className="srail" aria-label="Settings pages">{PAGES.map(([id, name, hint]) => <button key={id} aria-current={page === id ? "page" : undefined} onClick={() => store.set({ settingsPage: id })}><span>{name}</span><small>{hint}</small></button>)}</nav>}
      <div className="spage">
      {showSettings && <>{pg("provider") && <ProviderSection store={store} />}
      {pg("appearance") && <Appearance />}
      {pg("permissions") && <section id="defaults"><h3>Defaults</h3>
        <label>Permission mode <select aria-label="Default mode" value={data?.global?.mode ?? defaults.mode} onChange={(e) => void update("global", { mode: e.target.value })}><option value="ask">Ask before changes</option><option value="workspace">Workspace (sandboxed)</option><option value="full">Full access</option></select></label>
      </section>}</>}
      {part === "extras" && (
        <section className="scope" data-testid="extras-scope"><div className="seg" role="group" aria-label="Scope">
          <button aria-pressed={scope === "global"} onClick={() => setScope("global")}>Global</button>
          <button aria-pressed={scope === "project"} onClick={() => setScope("project")}>This project</button></div>
          {scope === "project" && <label className="scope-folder">Folder <select aria-label="Project" value={cwd ?? ""} onChange={(e) => setCwd(e.target.value || undefined)}><option value="">(choose a folder)</option>{projects.map((p) => <option key={p.id} value={p.cwd}>{base(p.cwd)}</option>)}</select></label>}
          <p className="meta">{scope === "global" ? "These apply in every project. Switch to This project to add extras for one folder only." : cwd ? `Shown with what the global extras add: ${base(cwd)} gets both. A project can add extras and switch them off, never loosen a global rule.` : "Choose a folder to see and change its extras."}</p>
        </section>)}
      {part !== "extras" && pg("permissions") && <section id="project"><h3>Project</h3>
        <label>Folder <select aria-label="Project" value={cwd ?? ""} onChange={(e) => setCwd(e.target.value || undefined)}><option value="">(none)</option>{projects.map((p) => <option key={p.id} value={p.cwd}>{base(p.cwd)}</option>)}</select></label>
        {showSettings && cwd && data && <>
          <p className="meta">A project can only make things stricter than your global settings. Effective mode here: <strong>{eff?.mode ?? defaults.mode}</strong>.</p>
          <label>Project mode <select aria-label="Project mode" value={data.project?.mode ?? ""} onChange={(e) => void update("project", { mode: e.target.value || null })}><option value="">(use the global setting)</option><option value="ask">Ask before changes</option><option value="workspace">Workspace (sandboxed)</option><option value="full">Full access</option></select></label>
        </>}
        {showSettings && data?.notes?.length > 0 && <div className="notes" data-testid="settings-notes">{data.notes.map((n: string, i: number) => <div key={i} className="notice warn">{n}</div>)}</div>}
      </section>}
      {showExtras && ext && <>
        <section><h3>Skills</h3>
          {ext.skills.length === 0 && <p className="meta">{scope === "global" && part === "extras" ? <>No global skills. Put a folder with a SKILL.md in the <code>skills</code> folder of the data directory.</> : <>No skills found. Put a folder with a SKILL.md in <code>.agents/skills/</code> in a project, or in the skills folder of the data directory.</>}</p>}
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
              {m.source === target && <label className="meta"><input type="checkbox" checked={!m.disabled} disabled={busy} onChange={(e) => void setServer(m.name, { disabled: !e.target.checked })} aria-label={`Enable server ${m.name}`} /> enabled</label>}
              {m.tools.map((t) => (
                <label key={t.name} className="tooltoggle" title={t.description}><input type="checkbox" checked={t.enabled} disabled={busy || m.source !== target} aria-label={`Tool ${m.name}/${t.name}`}
                  onChange={(e) => void setServer(m.name, { disabledTools: e.target.checked ? m.disabledTools.filter((x) => x !== t.name) : [...m.disabledTools, t.name] })} /> {t.name}{t.readOnly ? <span className="meta"> (read-only)</span> : null}</label>))}
            </div>))}
          <details><summary>Add a server</summary>
            <div className="row"><input aria-label="Server name" placeholder="name" value={nm} onChange={(e) => setNm(e.target.value)} /><input aria-label="Command" placeholder="command (for example npx)" value={cmd} onChange={(e) => setCmd(e.target.value)} /><input aria-label="Arguments" placeholder="arguments, space separated" value={args} onChange={(e) => setArgs(e.target.value)} />
              <button disabled={!nm || !cmd || busy} onClick={async () => { await setServer(nm, { command: cmd, args: args.split(/\s+/).filter(Boolean) }); setNm(""); setCmd(""); setArgs(""); }}>Add</button></div>
          </details>
        </section></>}
      {showSettings && pg("data") && <section id="data"><h3>Data</h3><p className="meta">Sessions, traces and settings live in <code>{data?.dataDir ?? "…"}</code>, outside any project.</p></section>}
      </div>
    </div>
  );
}
