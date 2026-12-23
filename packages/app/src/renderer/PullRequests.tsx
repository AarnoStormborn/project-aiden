import { useCallback, useEffect, useState } from "react";
import { type Store, useStore } from "./store.ts";

interface GitSt { isRepo: boolean; branch?: string; upstream?: string; ahead: number; behind: number; changed: { status: string; path: string }[]; remote?: string }
interface Pr { number: number; title: string; url: string; branch: string; draft: boolean; state: string; author?: string; review?: string; comments: number; checks: { passed: number; failed: number; pending: number; failing: string[] } }

/** Commit, push and create-PR are buttons the person presses; the model has no such tools (spec 03 §3a). */
export function PullRequestPanel({ store, cwd }: { store: Store; cwd: string }) {
  const version = useStore(store, (s) => s.changesVersion); const [st, setSt] = useState<GitSt>(); const [prs, setPrs] = useState<Pr[]>(); const [prErr, setPrErr] = useState<string>();
  const [msg, setMsg] = useState(""); const [busy, setBusy] = useState(false); const [out, setOut] = useState<string>(); const [title, setTitle] = useState(""); const [body, setBody] = useState(""); const [draft, setDraft] = useState(true);
  const refresh = useCallback(async () => {
    try { setSt(await store.rpc.call("git.status", { cwd })); } catch (e) { store.error((e as Error).message); }
    try { setPrs((await store.rpc.call("pr.list", { cwd })).prs); setPrErr(undefined); } catch (e) { setPrs(undefined); setPrErr((e as Error).message); }
  }, [store, cwd]);
  useEffect(() => { void refresh(); }, [refresh, version]);
  const act = async (label: string, f: () => Promise<string | undefined>) => { setBusy(true); setOut(undefined); try { setOut((await f()) ?? `${label} done`); await refresh(); } catch (e) { setOut((e as Error).message); } finally { setBusy(false); } };
  const noRemote = !!prErr && /no git remotes|no remote/i.test(prErr);
  const subject = msg.split("\n")[0] ?? "";
  if (!st) return <div className="meta pad">Loading…</div>;
  if (!st.isRepo) return <div className="meta pad">This folder is not a git repository.</div>;
  return (
    <div className="prpanel" data-testid="pr-panel">
      <section className="pcard">
        <div className="pc-h"><h4>Branch</h4>{st.upstream ? <span className="schip ok-chip">{st.upstream}</span> : <span className="schip warn-chip">no upstream</span>}</div>
        <div className="pc-branch mono">{st.branch}</div>
        <div className="pc-stats"><div><b>{st.ahead}</b><small>ahead</small></div><div><b>{st.behind}</b><small>behind</small></div><div><b>{st.changed.length}</b><small>uncommitted</small></div></div>
      </section>
      <section className="pcard">
        <div className="pc-h"><h4>Commit</h4><span className="meta">Working tree</span></div>
        {st.changed.length === 0 ? <div className="meta">Working tree clean. Nothing to commit.</div> : <><div className="meta">{st.changed.length} changed file{st.changed.length === 1 ? "" : "s"}</div><div className="pc-files">{st.changed.slice(0, 12).map((c) => <div key={c.path} className="pc-file"><span className={`schip ${c.status}`}>{c.status}</span><span className="mono">{c.path}</span></div>)}{st.changed.length > 12 && <div className="meta">… and {st.changed.length - 12} more</div>}</div></>}
        <textarea aria-label="Commit message" rows={3} placeholder="Commit message: a short summary on the first line" value={msg} onChange={(e) => setMsg(e.target.value)} />
        <div className={`pc-check${subject.length > 72 ? " warn" : ""}`} data-testid="commit-check">{st.changed.length === 0 ? "Nothing to commit." : !msg.trim() ? "Write a message to commit." : subject.length > 72 ? `The first line is ${subject.length} characters; under 72 reads better.` : st.changed.length === 0 ? "Nothing to commit." : `Ready to commit ${st.changed.length} file${st.changed.length === 1 ? "" : "s"}.`}<span className="meta">{subject.length}/72</span></div>
        <div className="row"><button className="primary" disabled={busy || !msg.trim() || st.changed.length === 0} onClick={() => void act("Commit", async () => { const r = await store.rpc.call("git.commit", { cwd, message: msg.trim() }); setMsg(""); return `Committed ${r.commit}`; })}>Commit all changes</button>
          <button disabled={busy || noRemote || (!!st.upstream && st.ahead === 0)} title={noRemote ? "This repository has no remote to push to" : st.upstream && st.ahead === 0 ? "Nothing to push: the branch matches its upstream" : ""} onClick={() => void act("Push", async () => (await store.rpc.call("git.push", { cwd })).output || "Pushed")}>Push{st.upstream ? "" : " (set upstream)"}</button></div>
        {out && <pre className="out" role="status">{out}</pre>}
      </section>
      <section className="pcard">
        <div className="pc-h"><h4>Pull requests</h4></div>
        {prErr && <div className="meta pc-soft" data-testid="pr-err">{/no git remotes|no remote/i.test(prErr) ? "No remote yet. Add one (git remote add origin …) to open pull requests." : prErr}</div>}
        {prs?.length === 0 && <div className="meta">No open pull requests.</div>}
        {prs?.map((p) => (
          <div key={p.number} className="prrow" data-testid="pr-row">
            <a href={p.url} target="_blank" rel="noreferrer noopener">#{p.number} {p.title}</a> {p.draft && <span className="badge">draft</span>}
            <div className="meta">{p.branch}{p.author ? ` · ${p.author}` : ""}{p.review ? ` · ${p.review.toLowerCase().replace("_", " ")}` : ""} · {p.comments} comment{p.comments === 1 ? "" : "s"}</div>
            <div className="meta checks">{p.checks.failed > 0 ? <span className="bad">✕ {p.checks.failed} failing ({p.checks.failing.join(", ")})</span> : null} {p.checks.pending > 0 ? <span>◌ {p.checks.pending} running</span> : null} {p.checks.passed > 0 ? <span className="okc">✓ {p.checks.passed} passed</span> : null}</div>
          </div>))}
        <details className="pc-new"><summary>Create a pull request from this branch</summary>
          <input aria-label="PR title" placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} /><textarea aria-label="PR body" rows={3} placeholder="Description" value={body} onChange={(e) => setBody(e.target.value)} />
          <label className="meta"><input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} /> as a draft</label>
          <div className="pc-check">{!st.upstream ? "Push the branch first (it has no upstream yet)." : st.ahead > 0 ? `Push ${st.ahead} commit${st.ahead === 1 ? "" : "s"} first.` : !title.trim() ? "Add a title." : "Ready to create."}</div>
          <button className="primary" disabled={busy || !title.trim() || st.ahead > 0 || !st.upstream} title={!st.upstream || st.ahead > 0 ? "Push the branch first" : ""} onClick={() => void act("Create", async () => { const r = await store.rpc.call("pr.create", { cwd, title: title.trim(), body, draft }); setTitle(""); setBody(""); return `Created ${r.url}`; })}>Create pull request</button>
        </details>
      </section>
    </div>
  );
}
