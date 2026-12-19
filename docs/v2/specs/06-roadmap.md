# Spec 06: roadmap and migration

Status: **agreed 18 December 2026.** Ordered by dependency, with an exit test for each step. No durations: measure the first milestone instead of guessing.

## 1. Migration from v1

| Step | What |
|---|---|
| 1 | Tag the current commit `v1-python`. Nothing is lost by removing code later |
| 2 | Extract language-neutral fixtures from v1 tests: wire recordings, loop scripts, write-gate, path, SSRF and command cases, compaction cases, plus the holes found in the review |
| 3 | Build v2 in `packages/`, next to `aiden/` |
| 4 | Remove all v1 Python (`aiden/`, `tests/`, `scripts/`) and the old docs layers as soon as step 2 is done (in M0) |

The only Python that remains is the Harbor benchmark adapter. Do not port the TUI. Old sessions need no migration; the few real ones
can be imported later if wanted.

## 2. Milestones

| M | Delivers | Exit test |
|---|---|---|
| M0 | Tag and remove v1 once its fixtures are saved; frozen trace and protocol formats; prototypes S3 (sandbox) and S4 (`pi-ai`) | each prototype has a written yes or no. **Done 18 Dec 2026**, except S4 against real providers (needs keys) |
| M1 | Core: conversation loop, model transport, streaming, limits, tools, permissions, trace store with blobs and secret hiding, `AGENTS.md` loading | a scripted multi-turn build replays exactly; killed mid-command, the log still reads. **Done 19 Dec 2026** (no compaction yet; see the log) |
| M2 | Headless CLI, ATIF export, Harbor adapter | a small benchmark set runs in containers for Aiden and `pi`; first baseline recorded. **Done 19 Dec 2026**: 5 tasks, Aiden 2/5 and `pi` 2/5 with Haiku (see the log) |
| M2b | Editing benchmark of our own, to tune `edit` and `bash` | wrong-place edits are zero; variants compared on cost and pass rate. **Corpus done 19 Dec 2026** (315 cases, zero wrong-place; ladder 96% vs strict 40%); live run on 4 easy tasks did not separate the variants; harder tasks needed |
| M3 | Desktop chat, approvals, changes panel, file tree and viewer, diff with line comments. Prototype S5 first | acceptance 1–3 of spec 03. **Built 19 Dec 2026** (server, renderer, Electron shell). Verified with a real Haiku run in a browser; the Electron window itself was not launched (the binary download did not complete here), so acceptance 1–3 is not yet checked in the packaged app |
| M4 | Traces page, line-to-step links. Prototype S2 first | acceptance 4–5 of spec 03. **Built 19 Dec 2026**: search over 1000 sessions 46 ms cold, a 10,000-record trace opens in 55 ms; line-to-step links are at file level only (see LATER.md) |
| M5 | Skills, MCP, global and project settings, trust prompts, pull request view | a project skill and an MCP server load after a trust prompt, and their use shows in the trace. **Built 19 Dec 2026**: a project skill loaded after a trust prompt in a real Haiku run; MCP tested against a real stdio server; the pull request view is tested against a fake `gh` only |
| M6 | Marks, "Learn from this", ledger, loading, learnings page | acceptance 6 of spec 03 |
| M7 | Re-run, fork, side-by-side compare | two traces compared, first difference marked |
| M8 | First published comparison | both benchmarks run, with set size and cost |

`aiden` is usable from the command line after M2 and as an app after M3.

**Hands-on testing (decided 19 Dec 2026).** No interactive chat client before the app. Until M3, M1 and M2 are checked by scripted runs, replay tests and benchmark runs; you first chat with Aiden in the desktop app. An early `aiden chat` was offered and declined. The trace store exists from
M1, so every early session is already there when the trace page arrives.

```
M0 ─► M1 ─► M2 ─► M2b
             └─► M3 ─► M4 ─► M5 ─► M6 ─► M7 ─► M8
```

M2 is deliberately early: it tests the loop against real tasks while it is still cheap to change.

**Distribution.** Releases are published on GitHub with checksums. An install script downloads and
verifies them, puts the app in `/Applications` and the `aiden` command on the path; `aiden update`
runs it again. No Apple Developer account is needed. Revisit if you want double-click downloads
and automatic updates.

**Phase 2 (not scheduled).** Code extensions with a verification method, Aiden writing extensions,
model-written learnings (D4), auto-fix and merge-when-ready, `check` learnings, subagents,
past-session search, team export, an always-on agent (D6), Linux and Windows (D7).

**Needed before M2:** Docker, API keys and a monthly budget (D5), and which models to use. None of
these block M0 or M1.

## 3. Risks

| Risk | Sign | Response |
|---|---|---|
| Scope: a harness, an app, a trace product and a learning system at once | M1–M4 keep growing | cut fork/compare, model proposals and general benchmarks first; never cut capture |
| `pi-ai` churn or missing trace detail | spike S4 fails | own the adapters behind the same `Transport` |
| Sandbox breaks real toolchains | spike S3 fails | ask for every command in `ask` mode; containers for benchmarks |
| Traces leak secrets | a planted key is found on disk | redaction tests gate every release |
| Benchmark costs | first baseline exceeds budget | cheaper model, smaller nightly set, run on change only |
| Learning shows no gain | M7–M8 results flat | keep the claim to inspectability and control |
| Docs run ahead of code again | a feature listed but not observed | a status line changes only with a passing end-to-end check |
