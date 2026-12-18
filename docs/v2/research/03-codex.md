# OpenAI Codex (CLI, app-server, desktop) as of December 2026

Code claims cite a shallow clone of `openai/codex` at commit `1a9bbd441d6c2a3b5701cfe4df7717597a49e665` (2026-12-15; latest release then
`rust-v0.177.4`, 2026-12-12). Paths are relative to `codex-rs/` unless they start with `docs/`, `sdk/` or `codex-cli/`. Nothing was built or run.

## TL;DR

- **One Rust core, many clients.** All first-party surfaces drive the harness through `app-server`, a bidirectional JSON-RPC-over-stdio process
  built on three primitives: thread, turn, item. Copy this.
- **Codex is not minimal.** 176 workspace members and about 1.38M lines of non-test Rust (2.67M with test files; own count). Take its seams, not its
  size.
- **The move from TypeScript to Rust was about distribution, sandbox bindings, memory and a language-neutral wire protocol.** None of the stated
  reasons is model-loop speed.
- **The source of truth is one append-only JSONL file per thread.** SQLite holds indexes, projections and background-job state, and can lag the
  file.
- **Durable history is lossy by design** (64 KiB caps, transient events dropped). Exact model requests are only in the opt-in `rollout-trace`
  bundle, which has no viewer and no cross-version replay.
- **No first-party local trace page was found.** OTel export is opt-in and needs an external backend. This is the gap Aiden targets.
- **Learning from sessions ships and is off by default:** per-thread extraction, then global consolidation by a sandboxed sub-agent into git-diffed
  markdown files. No outcome-based gate was found: memories are not evaluated before injection.
- **Safety is an OS sandbox plus an approval policy plus an optional reviewer model** (auto-review). This is the single largest engineering cost a
  minimal harness has to decide about.
- **Benchmarks moved:** OpenAI dropped SWE-bench Verified (Feb 2026) and withdrew its SWE-bench Pro recommendation (Jul 2026). No Terminal-Bench or
  SWE-bench harness was found in the repo; third parties (Harbor) drive `codex exec --json` and convert rollouts to ATIF.

## 1. Shape of the codebase

`codex-cli/bin/codex.js` is only an npm launcher for the native binary (`codex-cli/package.json`). The product is the Cargo workspace (edition 2024,
Apache-2.0, `Cargo.toml`).

| Group | Crates | Role |
|---|---|---|
| Entry | `cli`, `arg0`, `tui`, `exec` | multitool binary, TUI, headless mode |
| Harness | `core` (~184k non-test lines), `core-api`, `tools`, `prompts`, `context-fragments`, `history` | agent loop, compaction, tool dispatch |
| Protocol | `protocol`, `app-server`, `app-server-protocol`, `app-server-transport`, `app-server-daemon`, `app-server-client` | core types and the client boundary |
| Persistence | `rollout`, `thread-store`, `state`, `message-history`, `agent-graph-store` | JSONL, SQLite, search |
| Safety | `sandboxing`, `linux-sandbox`, `bwrap`, `windows-sandbox-rs`, `execpolicy`, `network-proxy`, `process-hardening` | enforcement |
| Extension | `ext/*`, `skills`, `hooks`, `plugin`, `core-plugins`, `codex-mcp`, `rmcp-client`, `connectors` | capabilities |
| Model | `model-provider`, `model-provider-info`, `models-manager`, `codex-api`, `ollama`, `lmstudio` | providers |
| Learning | `memories/read`, `memories/write`, `ext/memories`, `ext/history-notes` | memory pipeline |
| Observability | `otel`, `rollout-trace`, `analytics`, `feedback`, `diagnostics` | telemetry, debug |

```
 TUI   VS Code   Desktop   Web worker   JetBrains/Xcode   SDKs
   \______\_________\__________|______________/___________/
                    JSON-RPC (stdio JSONL; unix socket; ws experimental)
                              |
                        app-server  -- ThreadManager --> one core session per thread
                              |
      core loop --> tools --> sandboxing / execpolicy / network-proxy
          |  \--> ext/* contributors, hooks, MCP
          v
      rollout JSONL (truth) --> SQLite index/projections;  memories pipeline reads the rollouts
```

`ext/` is notable: memories, skills, goal, web-search, MCP, message queue and reviewers are in-tree extensions against trait contributors in
`ext/extension-api` (context, thread and turn lifecycle, tool, tool lifecycle, model request and response, approval review, token usage;
`ext/extension-api/src/contributors.rs:444`). These are compile-time Rust traits, not a runtime plugin ABI.

Model side: Codex targets the Responses API and keeps requests stateless (no `previous_response_id`), orders static content first for prefix
caching, and appends rather than edits on config change ([agent loop post](https://openai.com/index/unrolling-the-codex-agent-loop/), Jan 2026; the
client has since gained incremental WebSocket requests, per `rollout-trace/README.md`).

**Code mode** (RLM-adjacent): an `exec` tool runs model-written JavaScript in a fresh V8 isolate where other tools are `await tools.name(...)`
calls, with no filesystem or network of its own (`code-mode-protocol/src/description.rs:30`). It is still `UnderDevelopment` and off
(`features/src/lib.rs:1478`). This is programmatic tool calling; I found no recursive-LM context mechanism in it.

## 2. Why TypeScript became Rust

Primary source: [discussion #1174, "Codex CLI is Going Native"](https://github.com/openai/codex/discussions/1174), by the maintainer, 2025-05-30.
Stated goals:

| Reason | Stated detail |
|---|---|
| Zero-dependency install | Node 22+ requirement was a blocker for some users |
| Native security bindings | Rust was already shipping for the Linux sandbox |
| Performance | no garbage collector, lower memory use |
| Extensible protocol | a wire protocol so TS, Python and others can extend the agent; MCP already in Rust |

The same post says "use the best tool for the job" and that the React/Ink TUI had been easy to iterate on. Inference: the cost of Rust is visible
today in the size of the workspace, the Bazel plus Cargo dual build, and forked dependencies such as `rusty_v8` (`Cargo.toml`). The SDKs stayed in
TypeScript and Python and wrap the binary (`sdk/typescript/README.md`, `sdk/python`).

## 3. Core-to-UI protocol

History ([App Server post](https://openai.com/index/unlocking-the-codex-harness/), Feb 2026): the TUI first ran the loop in process; MCP was tried
as the IDE boundary and dropped because its semantics did not fit; a JSON-RPC mirror of the TUI loop grew into the stable App Server. Clients bundle
or fetch a pinned binary and keep a stdio channel open; the web product runs the same server inside a container. The server surface is designed so
older clients work with newer servers.

### 3.1 Envelope and lifecycle

- JSON-RPC without the `"jsonrpc"` field; request, notification, response, error (`app-server-protocol/src/rpc.rs:1`). Requests may carry a W3C
  `trace` context.
- `initialize` is mandatory first, then the `initialized` notification ([app-server docs](https://learn.chatgpt.com/docs/app-server.md)).
- Bidirectional: the server sends requests too (approvals, user input, elicitation, dynamic tool calls) and the turn pauses until answered.
- Bounded queues (128, `app-server-transport/src/transport/mod.rs:24`); overload returns `-32001` "Server overloaded; retry later."
- Schemas are generated from the Rust types: `codex app-server generate-ts` and `generate-json-schema` (`cli/src/main.rs:651`).
- Unstable methods and fields are gated behind `experimentalApi: true`.

```
-> {"id":0,"method":"initialize","params":{"clientInfo":{"name":..,"title":..,"version":..}}}
-> {"method":"initialized"}
-> {"id":10,"method":"thread/start","params":{"model":..,"cwd":..,"approvalPolicy":..,"sandbox":..}}
<- {"method":"thread/started",...}
-> {"id":30,"method":"turn/start","params":{"threadId":..,"input":[{"type":"text",...}]}}
<- {"method":"turn/started"}  item/started  item/agentMessage/delta ...  item/completed
<- {"id":N,"method":"item/commandExecution/requestApproval","params":{...}}
-> {"id":N,"result":{"decision":"accept"}}
<- {"method":"serverRequest/resolved"}  item/completed  turn/completed
```
(Sketch assembled from the docs and `app-server-protocol/src/protocol/common.rs:552,604,2016`; payloads abbreviated.)

### 3.2 Shapes

| Type | Fields that matter | Where |
|---|---|---|
| `Thread` | `id, sessionId, forkedFromId, parentThreadId, preview, ephemeral, historyMode, modelProvider, model, createdAt, updatedAt, status, path, cwd, cliVersion, source, gitInfo, name, turns[]` | `app-server-protocol/src/protocol/v2/thread_data.rs:205` |
| `Turn` | `id` (UUIDv7)`, clientTurnId, rootTurnId, items[], itemsView, status` (completed, interrupted, failed, inProgress)`, error, startedAt, completedAt, durationMs` | `thread_data.rs:402` |
| `ThreadItem` | tagged `type` payload plus `startedAtMs, completedAtMs` | `v2/item.rs:262,323` |
| approval request | `threadId, turnId, itemId, approvalId, command, cwd, reason, commandActions, additionalPermissions, proposedExecpolicyAmendment, availableDecisions` | `v2/item.rs:1698` |
| approval decision | `accept, acceptForSession, acceptWithExecpolicyAmendment, applyNetworkPolicyAmendment, decline` (turn continues)`, cancel` (turn interrupted) | `v2/item.rs:71` |

Item variants: `userMessage, hookPrompt, agentMessage, functionCallOutput, plan, reasoning, commandExecution` (command, cwd, sandboxType, status,
aggregatedOutput, exitCode, durationMs)`, fileChange, mcpToolCall, dynamicToolCall, collabAgentToolCall, subAgentActivity, webSearch, imageView,
sleep, imageGeneration, enteredReviewMode, exitedReviewMode, contextCompaction`.

Method families (`common.rs:552-1740`): `thread/*` (start, resume, fork, list, search, read, turns/list, items/list, archive, delete, revert,
queue), `turn/*` (start, steer, interrupt), `item/*`, `skills/*`, `plugin/*`, `hooks/list`, `mcpServer*`, `memory/*`, `config/*`, `fs/*`,
`command/exec`, `process/*`, `account/*`, `model/list`, `review/start`.

Lessons visible in the surface:

- **The protocol absorbed product features.** Sections, projects, accounts, filesystem access, PTYs, remote control and realtime voice are all
  app-server methods.
- **Reconnect is a designed case:** `thread/resume` replays `item/started` for unfinished items plus the latest 20,000 characters of command output,
  best effort (`app-server/README.md`, "Rejoining").
- **History paging needed its own design:** cursors, item anchors, `deferOutput`, `deferImages`, and per-turn metadata facts so a UI need not load
  every item. A trace page hits this early.
- **The TUI started as a special case** on core types; the post planned to move it onto the App Server.

### 3.3 Headless stream

`codex exec --json` emits a smaller JSONL vocabulary: `thread.started, turn.started, turn.completed, turn.failed, item.started, item.updated,
item.completed, error` (`exec/src/exec_events.rs:12`). Flags useful for evaluation: `--ephemeral`, `--ignore-user-config`, `--ignore-rules`,
`--output-schema`, `--skip-git-repo-check` (`exec/src/cli.rs:63-86`). Ignoring user config is needed for a reproducible run.

## 4. Sessions and state

### 4.1 Rollout files (source of truth)

- `~/.codex/sessions/YYYY/MM/DD/rollout-<timestamp>-<threadId>.jsonl` (`rollout/src/rollout_file_name.rs:67`, `rollout/src/lib.rs:95`; date
  directories as used by Harbor's adapter). Archived threads go to `archived_sessions/`. Cold files may be `.jsonl.zst`
  (`rollout/src/compression.rs`, level 3).
- Line shape `{timestamp, ordinal?, type, payload}` (`history/src/lib.rs:701`; `history/src/rollout_payload.rs:51`).
- Types (`history/src/lib.rs:453`): `session_meta, response_item, turn_context, event_msg, compacted, token_usage_record, world_state,
  retained_context, dynamic_tools_updated, inter_agent_communication` (+metadata)`, security_risk_score, realtime_item`.
- `session_meta` records session and thread ids, fork and parent lineage, cwd, originator, CLI version, source, model provider, base instructions,
  dynamic tools and git info. `turn_context` records per turn the cwd, approval policy, permission profile, model, effort and reasoning summary
  setting. So the config that produced each turn is recoverable.
- `token_usage_record` carries `thread_id, turn_id, response_id, model`, per-response, per-turn and per-thread usage
  (`protocol/src/protocol.rs:2675`).

Persistence policy (`rollout/src/policy.rs:19-31`):

| Kept | Capped | Dropped |
|---|---|---|
| response items (messages, reasoning, tool calls and outputs), compaction markers, turn context, token usage, turn start/complete/abort | command output 64 KiB, MCP result 64 KiB, MCP error 64 KiB, MCP arguments 256 KiB, with a truncation marker | streaming deltas and transient events: errors, warnings, guardian assessments, `ExecCommandEnd`, several collab and realtime events |

Two history modes: `legacy` (default in serde) and `paginated`, which persists completed `TurnItem`s and record ordinals
(`protocol/src/protocol.rs:941`). A background migration from legacy to paginated is behind a feature flag (`features/src/lib.rs:1688`).

### 4.2 Other stores

| File under `~/.codex/` | Holds | Where |
|---|---|---|
| `state_5.sqlite` | thread index (title, cwd, tokens, git, archived, lineage), projects, sections, attachments | `state/src/sqlite.rs:50-55`, `state/migrations/` |
| `thread_history_1.sqlite` | projected `thread_turns` and `thread_items(item_json)` with rollout ordinal and byte-offset watermark | `state/thread_history_migrations/0001_thread_history.sql` |
| `logs_2.sqlite` | tracing log lines by thread id | `state/logs_migrations/` |
| `memories_1.sqlite` | stage-1 memory outputs and job leases | `state/memory_migrations/` |
| `goals_1.sqlite`, `queue_1.sqlite` | goals, queued messages | `state/src/sqlite.rs:51-53` |
| `history.jsonl` | **user prompt history only** `{session_id, ts, text}`, though the config docs call it session transcripts | `message-history/src/lib.rs:1` |

Design lessons: databases are split per concern (separate lock and migration domains), filenames carry a schema generation, memory tables were moved
out of the main DB (`state/migrations/0035`), and the code ships SQLite corruption detection, backfill metrics and an NFS migration path. 64 main-DB
migrations show what a long-lived local store costs.

## 5. Sandboxing and approvals

Two orthogonal axes ([docs](https://learn.chatgpt.com/codex/concepts/sandboxing)): the sandbox sets what is technically possible, the approval
policy sets when to ask.

| OS | Mechanism | Notes |
|---|---|---|
| macOS | Seatbelt via `/usr/bin/sandbox-exec`, `.sbpl` profiles | `sandboxing/src/seatbelt.rs` |
| Linux / WSL2 | bubblewrap + seccomp + `no_new_privs`; system `bwrap` preferred, bundled fallback; Landlock is legacy | `linux-sandbox/README.md`, `core/README.md`; WSL1 unsupported |
| Windows | restricted token (unelevated) or elevated sandbox; `windowsMxc` variant; a sandbox service crate | `protocol/src/sandbox.rs:29`, `core/README.md` |
| Network | local HTTP and SOCKS5 policy proxy with domain rules; optional MITM for read-only mode | `network-proxy/README.md` |

- **Permission profiles** `:read-only`, `:workspace`, `:danger-full-access` plus custom ones (`protocol/src/models.rs:416`); the older
  `sandbox_mode` values are still accepted.
- Under writable roots, `.git`, `.agents`, `.codex`, `.aws` are protected names (`protocol/src/permissions.rs:62-65`). This matches Aiden's
  `.git/**` deny rule.
- **Approval policy:** `untrusted`, `on-request` (default; `on-failure` is now an alias), `granular` (per-category booleans; false means
  auto-reject), `never` (`protocol/src/protocol.rs:1165`).
- **Exec policy:** Starlark `prefix_rule(pattern, decision=allow|prompt|forbidden, justification, match, not_match)`, examples validated at load
  (`execpolicy/README.md`). Managed `prompt-user` rules cannot be satisfied by session approvals or auto-review (`app-server/README.md`, top).
- **Reviewer:** `approvalsReviewer: user | auto_review` (`protocol/src/config_types.rs:196`). Auto-review is a second agent judging boundary
  crossings only. OpenAI reports about 7% of actions reaching it in an illustrative snapshot, 99.1% of those approved, about 200x fewer human stops,
  99.3% recall on synthetic prompt-injection cases (RCE, secret exfiltration, external upload) but 90.2% once destructive deletion and data
  tampering are included, and says it is not a security guarantee ([post](https://openai.com/safety-alignment/auto-review/), 2026-04-30; vendor
  figures, not replicated).

## 6. Extensibility

| Mechanism | How it works | Where |
|---|---|---|
| `AGENTS.md` | concatenated from project root (marker `.git`) down to cwd; `AGENTS.override.md` wins per directory; configurable fallback names; 32 KiB budget; skipped for untrusted projects | `core/src/agents_md.rs:1-20,49-51,74`; `config/src/config_toml.rs:76` |
| Skills | folder with `SKILL.md` (`name`, `description`), scripts, references, optional `agents/openai.yaml`; roots `.agents/skills` (repo ancestors), `~/.agents/skills`, `/etc/codex/skills`, bundled | [docs](https://learn.chatgpt.com/docs/build-skills.md); `ext/skills/src/host_roots.rs` |
| Skill disclosure | only the catalog is in context; body read on selection; catalog budget 2% of window or 8,000 chars default; explicit `$name` or implicit. Docs: since CLI 0.176.0 the list is names and locations only by default | `ext/skills/src/render.rs:23-26` |
| Plugins | `.codex-plugin/plugin.json` bundling skills, MCP servers, apps, hooks, plus UI metadata; marketplaces; signed remote bundles; sharing | `plugin/src/manifest.rs:8`, `core-plugins/` |
| MCP | client for stdio and HTTP servers with OAuth, elicitation, tool catalog cache | `codex-mcp/`, `rmcp-client/` |
| Hooks | `PreToolUse, PermissionRequest, PostToolUse, PreCompact, PostCompact, SessionStart, SessionEnd, UserPromptSubmit, SubagentStart, SubagentStop, Stop, Interrupt, PreModelRequest, PostModelRequest`; handlers `command, mcp_tool, prompt, agent`; sync or async; trust check before running | `protocol/src/protocol.rs:1811-1834`, `hooks/src/engine/` |
| Dynamic tools | client registers tools per thread; server calls back with `item/tool/call` | `v2/thread.rs`, `common.rs:2047` |

Note the convergence: `SKILL.md`, `AGENTS.md`, `.agents/skills`, MCP and Claude-style hook event names are effectively the interchange formats.
`external-agent-migration` imports config, memory and sessions from other agents.

## 7. Memories: the learning-from-sessions pipeline

Status: feature `memories` is `Stable`, **off by default** (`features/src/lib.rs:1664`;
[docs](https://learn.chatgpt.com/docs/customization/memories.md)).

```
root session start (not ephemeral, not sub-agent)
  Phase 1: claim idle rollouts (lease in SQLite) -> one model call each
           -> {raw_memory, rollout_summary, rollout_slug} or empty; secrets redacted
  Phase 2: global lock -> sync raw_memories.md + rollout_summaries/ into ~/.codex/memories (a git repo)
           -> write workspace diff -> sandboxed sub-agent (no approvals, no network, no sub-agents)
              updates MEMORY.md, memory_summary.md, skills/ -> reset git baseline
later sessions: developer prompt injects memory_summary.md; model greps MEMORY.md, then rollouts
```
Source: `memories/README.md`; `ext/memories/templates/memories/read_path.md`.

| Control | Default | Where |
|---|---|---|
| rollouts per startup | 2 | `config/src/types.rs:60` |
| max rollout age / min idle | 10 days / 6 h | `types.rs:61-62` |
| min rate-limit headroom | 25% | `types.rs:63` |
| raw memories consolidated / max unused | 256 / 30 days | `types.rs:64-65` |
| extraction concurrency | 8 | `memories/write/src/lib.rs:85` |
| `disable_on_external_context` | excludes chats that used MCP or web search | docs |

Mechanisms worth copying:

- **A no-op gate in the extraction prompt:** return empty fields unless a future agent would act better
  (`memories/write/templates/memories/stage_one_system.md`).
- **Rollout content is declared data, not instructions,** and only memory-relevant items are fed in: developer messages and reasoning are excluded
  (`rollout/src/policy.rs`, `should_persist_response_item_for_memories`).
- **Usage feedback:** agent messages carry `memory_citation`; `usage_count` and `last_usage` rank and expire memories
  (`state/memory_migrations/0001_memories.sql`, `memories/read/src/citations.rs`).
- **Git as the audit trail** for what consolidation changed, including deletions.
- **Progressive read path** with a stated budget of about 4-6 search steps.
- **Per-thread controls** (`/memories`: use, contribute), a reset button, and `memory_mode=polluted`.

Weaknesses: extraction is judged only by the extracting model; nothing evaluates whether a memory helps before it is injected; files are generated
state that users are told not to hand-edit as the main way to change them (docs). A v2 pipeline with much shorter prompts (53 and 52 lines against
569 and 880) is being dual-written during migration (`memories/write/templates/memories/`; `config/src/types.rs:343-347`), which suggests the long
v1 prompts were being simplified (inference).

Separately, **Chronicle / Computer History** builds memories from macOS screen activity
([docs](https://developers.openai.com/codex/memories/chronicle); press date it April 2026). Out of scope for Aiden.

## 8. Tracing and observability

Three separate systems, none of which is an end-user trace page:

| System | Purpose | Default | Contents |
|---|---|---|---|
| Rollout JSONL | resume, history UI, memories | on | section 4; no request bodies or spans |
| `rollout-trace` | maintainer debugging | off (`CODEX_ROLLOUT_TRACE_ROOT`) | exact requests, responses, tool and terminal payloads |
| OTel (`otel/`) | enterprise monitoring | off (`[otel]`) | logs, traces, metrics to OTLP |

Plus product analytics to OpenAI, on by default and disabled with `[analytics] enabled = false` ([config
docs](https://learn.chatgpt.com/docs/config-file/config-advanced.md)).

**OTel:** separate `exporter` (logs), `trace_exporter`, `metrics_exporter`; `log_user_prompt`, `log_agent_responses`, `log_guardian_assessments` are
opt-in; `otel` is ignored in project config. Events include `codex.conversation_starts, api_request, sse_event, user_prompt, tool_decision,
tool_result, sandbox_outcome, turn_cost, turn_ttft` (`otel/src/events/session_telemetry.rs`). Log and trace targets are split so trace export can
stay content-free (`otel/src/targets.rs`).

**rollout-trace** is the most instructive design here (`rollout-trace/README.md`):

- "Observe first, interpret later": the hot path appends ordered raw events and payload references; an offline reducer builds `state.json`, a graph
  of conversation items, inference calls, tool calls, code cells, terminals, compactions and interaction edges between agents.
- Bundle = `manifest.json` + `trace.jsonl` + `payloads/*.zst` shards; large repeated strings are deduplicated; caps of 64 MiB per body and 256 MiB
  per bundle, with explicit omission records.
- It separates "what the model saw" from "what the runtime did". A transcript alone cannot answer which request produced a tool call.
- Limits: the same executable must record and reduce a bundle, and the format breaks freely. Aiden's traces must instead stay readable across
  releases, so it needs versioned events and migrations.

## 9. Desktop app

| Fact | Status |
|---|---|
| Codex app launched for macOS 2026-02-02; Electron and Node, chosen to reach other OSes | [Willison](https://simonwillison.net/2026/Feb/2/introducing-the-codex-app/) |
| Windows added 2026-03-04 | [OpenAI announcement](https://openai.com/index/introducing-the-codex-app/) (seen via search excerpt) |
| Ships a pinned app-server binary as a child process | [App Server post](https://openai.com/index/unlocking-the-codex-harness/) |
| Merged into the ChatGPT desktop app 2026-07-09 | secondary only ([Wikipedia](https://en.wikipedia.org/wiki/OpenAI_Codex_(AI_agent))); not verified with OpenAI |
| Linux preview (deb/rpm, x64 and arm64) about 2026-08-11 | secondary only ([TechRepublic](https://www.techrepublic.com/article/news-openai-chatgpt-codex-linux-desktop-preview/), via search) |
| Current app still Electron | inference: `cli/src/doctor/desktop/windows_security.rs:156` classifies `electron.exe` as `codex_desktop` |

The desktop UI source is not in the public repo, so its rendering and storage choices cannot be studied. The useful fact is the boundary: a
web-technology shell around a native agent binary speaking stdio JSON-RPC. Windows sandboxing, not the UI toolkit, was the reported blocker for
Windows.

## 10. Benchmarking

- **Nothing in-repo.** A grep for Terminal-Bench and SWE-bench found no matches.
- **Terminal-Bench 2.1:** a mirror lists Codex CLI + GPT-6 Astra at 87.4% ±1.8 (2026-09-03), Claude Code + Claude Fable 5 at 83.8%, Codex CLI +
  GPT-5.5 at 83.2% against Terminus 2 + GPT-5.5 at 78.0% ([Snorkel](https://snorkel.ai/leaderboard/terminal-bench-2-1/)). The official page rendered
  no rows when fetched, so these are unconfirmed there. Same model, different harness: about 5 pp.
- [Vals](https://www.vals.ai/benchmarks/terminal-bench-2-1) labels 2.1 archived and superseded by Terminal-Bench 4.0 (updated 2026-10-01).
- **SWE-bench:** OpenAI [stopped reporting Verified](https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/) (2026-02-23,
  contamination and flawed tests) and then [retracted its Pro
  recommendation](https://openai.com/index/separating-signal-from-noise-coding-evaluations/) (2026-07-08, about 30% of 731 public tasks judged
  broken).
- **How third parties run it:** Harbor's adapter runs `codex exec --dangerously-bypass-approvals-and-sandbox --skip-git-repo-check --model M --json
  --enable unified_exec`, copies `$CODEX_HOME/sessions`, and converts rollouts to **ATIF v1.7** trajectories
  ([adapter](https://github.com/harbor-framework/harbor/blob/main/src/harbor/agents/installed/codex.py)). The container is the sandbox.

## Drift from Aiden's v1 research

- `docs/research/01-harness-anatomy.md:315` describes `AskForApproval` × `SandboxPolicy`. The axes hold, but permission profiles, `granular`
  approvals and a model reviewer are now part of it.
- `01-harness-anatomy.md:350` mentions the app-server protocol; it is now the main client boundary with far more than the event stream.
- `docs/research/02-tooling-efficiency.md:381` (Seatbelt, bubblewrap-first, Landlock legacy) still holds.

## Implications for Aiden v2

**Adopt**

1. **A headless core process with a versioned client protocol, from day one.** Thread, turn, item with `started`, `delta`, `completed`;
   server-initiated approval requests; JSONL over stdio; schemas generated from one source of truth. UI, CLI and eval runner all use it.
2. **Items as the single vocabulary** for live UI, history and trace page. Put timestamps, status, exit code, duration and ids on every item.
3. **Append-only event log as truth, SQLite as a rebuildable projection** with a byte-offset or ordinal watermark. Keep one place for both traces
   and chat.
4. **Record what Codex splits across two systems:** per-inference records (request identity, usage, latency, which tool calls it produced) in the
   default log. Store large payloads content-addressed and compressed beside it, so truncation in the UI is not data loss. This is the main
   differentiator.
5. **Turn-level config snapshot** (model, prompt version, skills, memories, permissions, harness version). Without it, traces cannot be compared or
   learned from.
6. **Explicit caps with markers,** as Codex and Aiden's "caps leave traces" rule already do.
7. **Memory pipeline ideas:** two-stage extract then consolidate, no-op gate, citations and usage decay, git-diffed markdown, per-thread
   use/contribute switches. **Add what Codex lacks:** provenance links from each learning to trace events, user review and editing on the trace
   page, and an eval gate (Aiden already has one in `aiden eval`).
8. **Existing formats** (`AGENTS.md`, `SKILL.md` in `.agents/skills`, MCP) with progressive disclosure and a hard catalog budget.
9. **ATIF export and a `run --json --ignore-user-config` mode** so Harbor can run Aiden beside Codex on the same model. Compare within one model,
   report the harness delta.

**Skip**

- The roughly 200 client methods of the full protocol, accounts, plugin marketplaces, remote control, realtime voice, screen capture.
- Porting three OS sandboxes in the first version. Decide explicitly: ship approvals plus a container or Seatbelt option, and say what is not
  protected. Aiden's current "no in-process sandbox" stance needs revisiting for a desktop app that runs commands for general users (inference).
- A model reviewer for approvals in v1; keep the approval request shape able to route to one.
- Compile-time-only extension traits as the public extension surface. The brief wants extensions; use processes (MCP, hooks) or a scripting host.
- SWE-bench Verified or Pro as headline numbers.

**Stack evidence (for the stack decision, not a verdict).** Codex shows Rust core plus web-tech shell works, and its reasons (single binary, sandbox
bindings, memory) apply only partly to Aiden: an Electron app already ships a runtime, so "no Node" matters less, while OS sandboxing matters as
much. The protocol boundary means the shell and core languages can be chosen separately and the core replaced later.

## Open questions

- Does Aiden need OS sandboxing at launch? This drives the Rust case more than anything else here.
- Will traces record exact model requests by default? Disk cost and sensitivity are high.
- Is ATIF only an export format, or close enough to shape the native item schema?
- Which benchmark is current: does tbench.ai now rank on Terminal-Bench 4.x only? Verify before choosing (the benchmarking research should own
  this).
- What do paginated-mode rollouts keep that legacy ones do not, in real session files? Read from policy code only here, not from real files.
- Does the merged ChatGPT desktop app still bundle the open-source app-server unchanged? Unverified.

## Sources

- https://github.com/openai/codex · https://github.com/openai/codex/discussions/1174
- https://openai.com/index/unlocking-the-codex-harness/ · https://openai.com/index/unrolling-the-codex-agent-loop/
- https://openai.com/safety-alignment/auto-review/ · https://openai.com/index/introducing-the-codex-app/
- https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/ · https://openai.com/index/separating-signal-from-noise-coding-evaluations/
- https://learn.chatgpt.com/docs/app-server.md · https://learn.chatgpt.com/docs/customization/memories.md
- https://learn.chatgpt.com/docs/config-file/config-advanced.md · https://learn.chatgpt.com/docs/build-skills.md
- https://learn.chatgpt.com/codex/concepts/sandboxing · https://developers.openai.com/codex/memories/chronicle
- https://simonwillison.net/2026/Feb/2/introducing-the-codex-app/ · https://en.wikipedia.org/wiki/OpenAI_Codex_(AI_agent)
- https://www.techrepublic.com/article/news-openai-chatgpt-codex-linux-desktop-preview/ · https://snorkel.ai/leaderboard/terminal-bench-2-1/
- https://www.vals.ai/benchmarks/terminal-bench-2-1 · https://github.com/harbor-framework/harbor/blob/main/src/harbor/agents/installed/codex.py
