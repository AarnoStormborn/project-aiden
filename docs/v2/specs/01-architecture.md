# Spec 01: architecture, stack and extensions

Status: **draft for discussion.** Decided: TypeScript, our own loop with `pi-ai` for providers; code extensions deferred to phase 2. Evidence: [stack](../research/01-stack.md),
[extensible harnesses](../research/06-extensible-harnesses.md), [Codex](../research/03-codex.md),
[Claude Code](../research/02-claude-code.md).

## 1. Stack

| Choice | Decision |
|---|---|
| Language | TypeScript on Node 24 |
| Desktop | Electron, React renderer |
| Core | a separate headless process, reached only through a versioned protocol |
| Providers | `@earendil-works/pi-ai` (1.10.0, MIT), pinned, behind our own `Transport` interface |
| Loop, gate, trace, extension host | ours |
| Storage | JSONL + blob files + SQLite index (spec 02) |
| Rust | none at the start |

**Why TypeScript.** The deciding criterion is extensions: a user, or the agent, should be able to
write a `.ts` file and have it load without restarting. pi does this today. Rust harnesses (Codex,
Goose) push extension authors out to subprocesses, MCP, scripts or WASM. It also gives one set of
types from provider to UI, and `pi-ai` covers most of what v1's provider layer did and most of
what it got wrong.

**What it costs.** A 200–350 MB app. About 8.6k lines of v1 logic to port. One third-party
dependency with frequent breaking changes, which is why it sits behind `Transport`.

**Considered and not chosen.** Rust + Tauri (OpenCode is rewriting its desktop and CLI in Rust,
and Prime Agent already has) would have been competitive only with extensions limited to
*skills + MCP + shell hooks*. Keeping the Python core behind an Electron shell would have reached a
trace page sooner and ended with two languages and a bundled interpreter. Language does not decide
benchmark scores.

**Why Electron over Tauri.** OpenCode (April 2026) and Conductor (November 2026) moved from Tauri
to Electron, citing rendering differences and sidecar reliability. The trace page is a heavy,
long, scrolling view and benefits from one engine everywhere.

## 2. Processes

```
 ┌─ Electron renderer (React): Chat · Traces · Learnings · Settings ─┐
 └──────────────────────────────┬────────────────────────────────────┘
                                │ protocol (JSON-RPC 2.0, MessagePort)
 ┌──────────────────────────────▼────────────────────────────────────┐
 │ core process (Node)                                               │
 │  loop · permission gate · trace store · compaction · context      │
 │  extension host (built-ins + user extensions)                     │
 │  Transport ─► pi-ai                                               │
 └───▲──────────────────────────▲────────────────────────────────────┘
     │ same protocol, stdio     │
   `aiden` CLI (headless)     ACP adapter ─► editors, Harbor
```

- The core imports nothing from Electron, so it runs in a benchmark container.
- The renderer never runs extension code.
- The core outlives the window while the app runs. Clients resume by event sequence number, so a
  daemon can be added later without changing the protocol. This has to be decided now.

## 3. Repository layout

```
packages/
  protocol/     types and schemas: events, methods (no logic)
  core/         loop, gate, store, context, extension host
  transport/    pi-ai adapter
  extensions/   files, shell, search, web, mcp   (built in, each removable)
  cli/          headless runner, ACP adapter
  app/          Electron main and renderer
bench/          Harbor adapter (Python shim), task sets
conformance/    language-neutral fixtures: wire recordings, policy cases, loop scripts
```

## 4. Core versus extension

| In the core | Built-in extension (removable) | Skill |
|---|---|---|
| loop, limits, cancellation | read, write, edit | coding conventions |
| permission gate | shell | review, debugging, research procedures |
| trace store and redaction | search (grep, glob) | trace mining (later) |
| compaction, context assembly | web fetch | |
| `AGENTS.md` and skill loading | MCP client | |
| learning ledger and injection | subagents (later) | |
| extension host, protocol | learning proposer (later) | |

The test of the boundary: remove every extension and the core still chats, records and replays.

## 5. Loop

One conversation per session. One run per user turn.

| Behaviour | Rule |
|---|---|
| History | the session holds the messages; each turn sends them (v1 did not) |
| Streaming | provider → core → UI, token by token; persisted as final blocks plus timing |
| Mid-run input | **queue** (default), **steer** (next boundary), **interrupt** (cancel) |
| Cancel | aborts stream and tools; partial output is kept and marked aborted |
| Tools | read-only calls may run in parallel; results are recorded in call order |
| Truncation | a truncated tool call is never executed; every call gets a result |
| Limits | turns, cost, wall-clock, output tokens: all configurable, all removable |
| Recovery | one retry owner; every attempt recorded |
| Model history | append-only; editing earlier turns can invalidate thinking blocks |
| Frozen per session | system prompt, tool list, learning set. Later changes are appended as messages |

**Agreed 17 December 2026:**

- Mid-run input is queued by default.
- Cost and time limits have generous defaults; there is no tight step cap.
- A repeated failing call warns the model first and ends the turn if it continues (threshold to be measured).
- Read-only calls run together.
- After a crash, an unfinished call is marked "interrupted, outcome unknown" and never re-run automatically.
- Waiting for approval pauses the turn and does not count against the time limit.
- Subagents are added later, not part of the first core.

**Tools (agreed 17 December 2026):** `read` (with images), `grep`, `glob`, `edit`, `write`, `bash`,
`web_fetch`, `skill`, plus MCP tools; `web_search` as an optional extension. Shell timeout 2 minutes
by default, up to 1 hour; long-running commands run in the background. No built-in to-do or
ask-the-user tool. Edit/write internals are **open, to be optimised later**
([research/10](../research/10-edit-tools.md)). **Bash (agreed):** a new process per command, and one still
running when the wait ends becomes a session to poll, type into or stop; only the working directory
carries over; the OS sandbox is the safety boundary and allow lists never switch it off
([research/11](../research/11-bash-tool.md)). Output limits, waits and wording are tuned later.

## 6. Permissions

```
validate input → declared effects → rules (deny first)
     → mode → approver → snapshot → execute
```

- Every tool declares **effects**: `read(paths)`, `write(paths)`, `exec`, `network(hosts)`. Policy
  is evaluated on canonical targets: real path, case-folded where the filesystem is, every redirect.
- Any error in the pipeline denies. A preview is for display and never decides.
- `exec` runs inside an **OS sandbox** (writes limited to the workspace, network off) and may then
  run without asking. Outside a sandbox, it always asks. This replaces v1's command allowlist,
  which could not be made sound. Candidate: `@anthropic-ai/sandbox-runtime` (0.0.83, beta), macOS
  first. **Needs a spike.**

| Mode | File edits | Commands |
|---|---|---|
| `ask` | ask | sandbox cannot write to the project; anything more asks |
| `workspace` (default) | run | run in the sandbox; leaving it asks |
| `full` | run | unsandboxed; recorded as decided by flag; containers and benchmarks |

With no one to ask, anything that would ask is denied. **Agreed 18 December 2026:**

- Reading `~/.ssh`, cloud credentials, Aiden's key file and the trace folder is blocked, except in `full`.
- Git hooks and settings, and Aiden's settings and skill folders, ask or are refused.
- Network is off in the sandbox; a command that needs it asks and says why.
- `git commit` asks, since it writes inside `.git`.
- Remembered approvals are once, session or project; never global by default.

## 7. Extensions

**Agreed 18 December 2026.** The first release has three kinds, all in open formats:

| Kind | Format | Can do |
|---|---|---|
| Instructions | `AGENTS.md` | guidance |
| Skills | Agent Skills (`SKILL.md`), `.agents/skills` | procedures, loaded on demand |
| Tools | MCP servers | external tools, out of process |

- Each, and settings, can be global (`~/.aiden/`) or per project.
- Project skills and MCP servers ask on first use, and again when changed.
- Install from a local folder or Git, pinned to a version. No marketplace.
- You choose which MCP tools are on.
- Packaging follows the Agent Plugins 1.0 layout; anything of our own is marked experimental.

*Proposed:* project settings override global ones, except that a project may only tighten
permissions. API keys are global only.

Note that an MCP server is still someone's program running on your machine, outside the sandbox.
Trust on first use is consent, not verification.

Built-in tools are internal modules that can be turned off. There is no user code loading, no hooks
and no extension API in the first release.

### Phase 2 (deferred)

- **Code extensions**: TypeScript modules in the core process, with tools, hooks, commands, context
  and trace analyzers. Blocked on a verification method that shows code is safe to run.
- **Aiden writing extensions**, each off until you turn it on.

Rules to keep for then: `deny > ask > allow`; every hook change is a trace record; a failing gate
denies; an in-process module can ignore declared capabilities, so they are consent and not
isolation. Earlier API sketch: [research/06](../research/06-extensible-harnesses.md).

## 8. Protocol

JSON-RPC 2.0, newline-delimited on stdio (split on LF only), MessagePort in the app.

| Group | Methods |
|---|---|
| session | `create`, `list`, `get`, `resume`, `fork`, `delete`, `export` |
| turn | `start`, `steer`, `queue`, `interrupt` |
| approval | server-initiated `approval.request` / reply |
| trace | `events` (from a sequence number), `search`, `blob`, `annotate` |
| learning | `list`, `propose`, `approve`, `reject`, `retire` |
| config | `models`, `extensions`, `settings` |

Notifications carry the same event records that are written to disk (spec 02), plus transient
deltas. There is one vocabulary, not an event set and an entry set.

## 9. Providers, credentials and config

- `Transport` yields one normalised stream; accumulation happens in exactly one place.
- Record raw provider usage, a price snapshot and the served model.
- Keys live in the OS keychain for the app; environment variables for headless runs.
- **Project config may never change a base URL or headers for a provider that has credentials**
  without explicit approval.
- Data directory is injected. Nothing reads `~` implicitly.

## 10. Spikes before this is frozen

| Spike | Question | Fails if |
|---|---|---|
| S1 reload | *deferred with code extensions (phase 2)* | |
| S2 trace view (run at the start of M4) | 10,000 events with large outputs in a virtualised list | scroll or open is visibly slow |
| S3 sandbox | run a real build and test loop inside the macOS sandbox | common toolchains break | **Done 18 Dec 2026: yes with caveats.** 21 of 22 checks as expected; `uv` crashes inside it; `.git` must stay writable for `git commit`; about 120 ms per command ([results](../report/log/2026-12-18-m0.md)) |
| S4 transport | `pi-ai` streaming, thinking signatures, truncation, per-attempt visibility on 2 providers | the trace cannot see retries or raw usage | **Done 18 Dec 2026 on a fake server, not real providers: yes.** Per-attempt `llm.start` must be written by us (`onPayload` fires once per request); a stream cut mid tool call gives empty arguments, so never run it ([results](../report/log/2026-12-18-m0.md)) |
| S5 packaging | build the app, install it with a draft install script on a clean macOS user account, confirm it opens and the CLI works (no paid signing) | cannot install and run |

## Open questions

1. macOS only at first, or Linux and Windows too? If so, port the three adapters
   instead of adopting `pi-ai`.
