# Traces and Observability, Local, Inside the Desktop App

## TL;DR

- **Today's log cannot drive a trace page or a fork.** It keeps a prompt *hash*, not the system prompt, tool definitions, request parameters, thinking signatures, per-call timing or per-call model. Capture has to be redesigned before UI.
- **Own the schema; export to standards.** OTel GenAI is entirely `Development` (repo moved, first standalone release v0.1.0 on 2026-11-21 with many breaking changes). Emit OTLP and ATIF as versioned exporters, never as the storage format.
- **Storage: append-only JSONL per session (truth) + content-addressed blob store + rebuildable SQLite/FTS5 index.** Store each model request as a list of blob references, so the exact input of every call is kept without quadratic growth.
- **"Replay" is five features.** Ship visual replay and "what the model saw" first; fork-from-step second (needs workspace snapshots); cassette re-execution later, for harness regression tests. Bit-exact model re-execution is not achievable on hosted APIs.
- **The market-gap claim is only partly true.** VS Code Copilot ships a local Agent Debug Logs panel (Preview, opt-in). Defensible claim: we found no coding agent with a default-on, cross-session, local trace explorer that feeds learnings. Several products were not checked.
- **Third-party local viewers are plentiful**, so a timeline alone is not a differentiator. The difference is owning capture (exact requests, file diffs, approvals) and closing the loop: trace step → annotation → learning → measured effect.
- **Retention must not copy Claude Code's 30-day deletion**: traces are the learning corpus. Keep metadata and events indefinitely; age out heavy blobs.
- **Redact at capture time**, because the log is permanent and will be re-read by models. It costs replay fidelity, so record that redaction happened.
- **Live defect:** at least `tests/test_compaction.py` writes into the real `~/.aiden/sessions/`; on this machine 1,746 of 1,815 session files (~208 of 210 MB) are fake-model test runs.

## 1. Where Aiden stands

| Recorded today | Evidence | Missing for observability |
|---|---|---|
| Linear entry log, `id`/`parentId`/`version` | `aiden/session.py:45-70` | turn id, span id, duration pairs, branches |
| Question + `system_prompt_hash` | `aiden/loop.py:135-137` | the prompt text itself; the hash covers the *template* (`aiden/prompts.py:27-33`), not the rendered or overridden prompt |
| Assistant text, thinking, tool calls, stop reason | `aiden/loop.py:463-478` | thinking signature, model, provider, params, request id, latency, TTFT |
| Tool result = rendered (capped) output, duration | `aiden/loop.py:575-585` | full output (large ones spill to a separate dir, `aiden/tools/output.py:81`) |
| Approval with `diff_lines` count | `aiden/loop.py:659-670` | the diff itself |
| Compaction summary + tokens | `aiden/loop.py:411-424` | field `first_kept_entry_id` actually holds a message *index* (`aiden/loop.py:415`) |
| Run end with totals | `aiden/loop.py:275-286` | |

Other facts that matter:

- `append` comments "fsync per entry" but only calls `flush()` (`aiden/session.py:161-163`). Survives a process crash, not power loss.
- `run_loop` starts `messages` from the new question only (`aiden/loop.py:140`), so several questions in one session file are not a multi-turn conversation. A chat app changes this; the schema must record what was actually sent.
- Events (`aiden/events.py:123-135`) and log entries are two parallel vocabularies; the TUI reconstructs events from entries (`aiden/tui/replay.py:41`). v2 should have one.
- Measured, real sessions only (69 files): median 29.5 KB, p90 83 KB, max 117 KB; `tool_result` is ~74% of bytes. These are short Q&A runs and say little about long agentic sessions.

## 2. Standards

### 2.1 OpenTelemetry GenAI

Status: **Development** for every GenAI span, metric and attribute. Definitions now live in `open-telemetry/semantic-conventions-genai` (read at `c88deb2`, 2026-12-15); v0.1.0 is the first standalone release, 2026-11-21. It renamed spans and metrics and renamed `cache_creation.input_tokens` to `cache_write.input_tokens`.

| Concept | Exact names |
|---|---|
| `gen_ai.operation.name` | `chat`, `generate_content`, `text_completion`, `embeddings`, `retrieval`, `fetch_response`, `create_agent`, `invoke_agent`, `execute_tool`, `invoke_workflow`, `invoke_runner`, `plan`, `search_memory`, `create_memory`, `update_memory`, `upsert_memory`, `delete_memory`, `create_memory_store`, `delete_memory_store`, `realtime_inference`, `user_speech` |
| Span names | `invoke_agent {agent}`, `execute_tool {tool}`, `plan {agent}` |
| Identity | `gen_ai.provider.name`, `gen_ai.conversation.id`, `gen_ai.conversation.compacted`, `gen_ai.agent.{id,name,version}` |
| Request/response | `gen_ai.request.{model,max_tokens,temperature,top_p,seed,reasoning.level}`, `gen_ai.response.{id,model,finish_reasons,time_to_first_chunk}` |
| Usage | `gen_ai.usage.{input_tokens,output_tokens}`, `gen_ai.usage.cache_read.input_tokens`, `gen_ai.usage.cache_write.input_tokens`, `gen_ai.usage.reasoning.output_tokens` |
| Content (opt-in) | `gen_ai.system_instructions`, `gen_ai.input.messages`, `gen_ai.output.messages`, `gen_ai.tool.definitions`, each with a `*_ref` URI form for external storage |
| Tools | `gen_ai.tool.{name,type,description,call.id,call.arguments,call.result}` |
| Skills | `gen_ai.skill.{name,description,source.uri,resource.name}` on `execute_tool` refinements |
| Feedback | event `gen_ai.evaluation.result` with `gen_ai.evaluation.{name,score.value,score.label,explanation}` |

Traps: `gen_ai.usage.input_tokens` **includes** cached tokens, while Aiden's `input_tokens` excludes them (`aiden/providers/types.py:129-135`), so an exporter must sum. There is no cost attribute in this list. The `*_ref` pattern is the same idea as our blob store. The OTLP file exporter spec (OTLP/JSON lines) is itself `Development`.

### 2.2 OpenInference (Arize)

`openinference.span.kind` is required: `LLM`, `CHAIN`, `TOOL`, `RETRIEVER`, `RERANKER`, `EMBEDDING`, `AGENT`, `GUARDRAIL`, `EVALUATOR`, `PROMPT`, `DECISION` (read at `cc38772`, 2026-12-15). Attributes are flattened and indexed: `llm.input_messages.<i>.message.{role,content,tool_calls}`, `llm.output_messages`, `llm.tools`, `llm.model_name`, `llm.provider`, `llm.system`, `llm.invocation_parameters`, `llm.token_count.{prompt,completion,total}` with `prompt_details.{cache_read,cache_write}` and `completion_details.reasoning`, `llm.cost.{prompt,completion,total}`, `tool.name`, `tool_call.id`, `tool_call.function.{name,arguments}`, `tool_call.reasoning_signature`, `session.id`, `user.id`, `input.value`/`output.value`. It defines `annotations.<i>.annotation.*` at span, trace and session scope with `annotator_kind` — a ready model for human and LLM feedback.

It has things OTel lacks (cost, annotations, reasoning signature) and is what Phoenix ingests. **Decision:** internal schema is ours; write an OTLP exporter targeting OTel names first, OpenInference second, only when asked for.

### 2.3 ATIF (for benchmarks)

Harbor's Agent Trajectory Interchange Format, currently v1.8: top-level `agent`, `steps[]` (with tool calls, observations, metrics), `final_metrics`, `subagent_trajectories`, `extra`. For harness-vs-harness comparison this matters more than OTel: export ATIF, and import it so other harnesses' runs open in the same trace page.

## 3. Platform data models and UI patterns

| Product | Model | Views and patterns worth taking |
|---|---|---|
| LangSmith | run → trace (≤25,000 runs) → thread; feedback (tag + score) on a run; datasets outlive retention | "trajectory": flat, de-nested message list of a thread; retention 14 days base / 400 extended, feedback upgrades a trace |
| Langfuse | observations (`event`, `span`, `generation`, `agent`, `tool`, `chain`, `retriever`, `evaluator`, `embedding`, `guardrail`) under traces and sessions; scores `NUMERIC`/`CATEGORICAL`/`BOOLEAN`/`TEXT` on trace, observation, session or dataset run | one wide observations table with trace fields copied onto rows; annotation queues; production failure → dataset item |
| Phoenix | OTel spans with OpenInference; span and trace annotations (human and automated, same shape); SQLite by default | **span replay**: load one stored LLM span into a playground, change model/params/prompt (single call, not the chain) |
| Logfire | OTel spans; runs grouped by `gen_ai.conversation.id` | Agents list (runs, cost, tokens, last active); run detail with Messages tab and Trace (span tree) tab |
| Braintrust | typed spans (`task`, `llm`, `tool`, `function`, `score`, `review`, …) | Tree, Timeline (bars by duration/tokens/cost, cache hit rate), Thread view grouping each turn's work into a collapsible "Worked" block, sub-agents nested, **compaction dividers** |
| W&B Weave | versioned Ops, logged Calls; traces → threads (session) | tree, code composition, flame graph, graph views; op code version shown with the call |

Common shape: session → turn/trace → typed nested spans, plus feedback attached to any level. Patterns to take: two synchronised views (conversation and span tree); collapsed "worked" blocks; timeline sized by cost/tokens; feedback as first-class rows; re-run one LLM call. Skip: flame graphs, dashboards over fleets, sampling, multi-user queues — single-user local data does not need them.

## 4. Local viewers for coding-agent transcripts

### 4.1 What the agents themselves ship

| Agent | Local record | Built-in inspection |
|---|---|---|
| Claude Code | JSONL under `~/.claude/projects/`, plaintext, ~30-day default cleanup | `/rewind` checkpoints (file-tool edits only, 100 most recent); transcript verbosity modes; OTel export to *your* backend (traces beta, content redacted unless opted in). No trace page found |
| Codex | rollout JSONL (`SessionMeta`, `ResponseItem`, `TurnContext`, `TokenUsageRecord`, `Compacted`, tool-catalog updates) + SQLite `threads` index with `rollout_path`; zstd compression code | opt-in `CODEX_ROLLOUT_TRACE_ROOT` raw-event bundle plus reducer ("observe first, interpret later"), a debug facility; no in-app viewer found |
| pi | JSONL tree v3; assistant messages carry model, provider, usage; prompt sections and tool declarations recorded as a system message then patched | `/tree` navigation, fork/clone, `/export` HTML, `/share`. A transcript tree, not a trace/metrics view |
| VS Code Copilot | local debug logs | **Agent Debug Logs**: Logs, Summary, Agent Flow Chart, Cache Explorer; OTLP export/import. Preview, opt-in, "not retroactive" |
| OpenCode | one SQLite DB | `/timeline`, fork, `opencode stats`, export (third-party-sourced) |
| Hermes | SQLite with FTS5 | dashboard: session search, token/cost analytics; no per-run trace found (third-party-sourced) |
| Goose, Cline | session/task history | history viewer; Cline checkpoints restore files/task |

### 4.2 Third-party viewers

`delexw/claude-code-trace` (desktop/web/TUI, live tail), `es617/claude-replay` (self-contained HTML replay; several agents), `harrylettering/claude-trace-replay` (token spikes, compare runs), `sx4im/replaylens` (large timelines, file diffs), `Entelligence-AI/agentplay` (map + timeline, many agents), `simple10/agents-observe` (hook-fed live dashboard), `PixelPaw-Labs/codex-trace`, `benjaminRomano/codex-session-viewer` (Perfetto-style), Claudoscope (macOS). Assessed from their own descriptions, not tested.

What they lack structurally (inference from reading host logs or hooks):

- Only what the host chose to write: no exact request body; often no system prompt or tool schemas; Cursor logs carry no token data (agentplay).
- Parsers break when undocumented formats change; history disappears with the host's cleanup.
- Read-only: they cannot fork or re-run inside the original harness with its tools and permissions (one project advertises fork; unverified).
- No path from a trace step to something the agent will actually load next time.

### 4.3 Is the gap real?

| Claim | Verdict |
|---|---|
| "Most coding agents have no built-in trace page" | Holds for those checked (Claude Code, Codex, pi, OpenCode, Goose, Cline: none found). Absence is from search, not proof |
| Exception 1 | **VS Code Copilot Agent Debug Logs** — local, built in, views + export |
| Partial | Hermes analytics dashboard; Codex rollout-trace; pi tree/HTML export; OpenHands trajectory replay (flag, legacy V0; re-runs actions) |
| Adjacent (frameworks, not coding agents) | Google ADK Web Trace view; Microsoft Agent Framework DevUI local tracing |
| Not verified | Cursor (one search found only third-party tools), Zed, Warp, Antigravity, Amp, Devin, Factory, Kiro |

Do not market "first trace page". Market: **every session is traced by default, kept locally, searchable across sessions, forkable, and turns into learnings.**

## 5. What "replay" means

| Mode | What happens | Side effects | Determinism | Cost |
|---|---|---|---|---|
| R1 Visual replay | scrub the recorded timeline and file diffs | none | exact | zero |
| R2 Context inspection | show the exact request of any model call | none | exact | zero |
| R3 Single-call re-run | resend one request, optionally with another model/prompt/params | none (tool calls are shown, not run) | no | one call |
| R4 Fork from step | restore context + workspace at a step, continue the agent live | real, in an isolated worktree | no | a run |
| R5 Cassette re-execution | run the harness against recorded model responses and tool results; report first divergence | none | yes, until harness behaviour diverges | zero |

LangGraph's "replay" is closer to R4: nodes after the checkpoint re-execute, LLM calls included. Temperature 0 does not give bit-identical hosted inference, so never label R3/R4 "replay" in the UI; call them **Re-run** and **Fork**.

| Must be recorded | R1 | R2 | R3 | R4 | R5 |
|---|---|---|---|---|---|
| Ordered events with timestamps and durations | x | | | | x |
| Rendered system prompt, tool schemas, message list as sent | | x | x | x | x |
| Provider, model (requested and served), params, thinking config | | | x | x | x |
| Opaque provider blocks (thinking signatures, encrypted reasoning, provider item ids) | | | x | x | |
| Raw response, stop reason, usage, errors and retries | x | x | | x | x |
| Full tool arguments and full results (not only the capped render) | x | | | x | x |
| Workspace state at turn/step boundaries (tree snapshot + base git commit) | x | | | x | |
| Harness version, extensions, skills and learnings loaded (with content hashes) | | x | | x | x |
| cwd, env *names*, permission mode, approval decisions | x | | | x | x |

Constraints:

- **Cross-model forks:** Anthropic thinking blocks must be passed back unchanged; modified ones are rejected, and blocks a different model cannot read are dropped. Across providers, strip opaque reasoning and say so in the fork's header.
- **Workspace:** Claude Code's checkpoints do not track files changed only by shell commands, and Aiden's cannot cover `bash` either (AGENTS.md "Shell commands"). Proposal: a **shadow git repo** under `~/.aiden/` that writes a tree at each turn start/end (and after each mutating tool). It catches shell changes, dedupes by content, and never touches the user's index. It misses ignored files, processes, databases and network state: state this on the fork dialog.
- **R4 isolation:** reuse the disposable-worktree approach `aiden eval` already uses; never fork into the live tree by default.
- **R5 matching:** key recorded responses by request hash; fail loudly on mismatch. Never fall through to a live call.

## 6. Storage design

### 6.1 JSONL + index, or SQLite only

| | JSONL truth + SQLite index | SQLite only |
|---|---|---|
| Crash behaviour | lose at most a torn last line (reader already tolerates it, `aiden/session.py:190-204`) | transactional |
| Schema change | rebuild index; old logs stay as written | in-place migrations of the only copy |
| Debuggability, export, agent self-reading | grep/tail; one file per session | needs tooling |
| Queries, cross-session search | from index | native |
| Cost | two writes, index can lag | one write path |
| Precedent | Codex (rollouts + `threads` table), Claude Code and pi (JSONL) | OpenCode, Hermes, Phoenix |

**Adopt JSONL + index.** The index is disposable (`aiden reindex`). Annotations and learnings are user-authored, so they must also be appended to a log (`annotations.jsonl`), never exist only in the index. One cautionary SQLite-only case: an OpenCode issue reports a single cell holding a serialized diff at 77.9% of a ~687 MB DB, and a drafts DB 99.5% free pages.

SQLite specifics: WAL; a contentless-delete FTS5 table (SQLite 3.43+) so text is not stored twice, with rowids mapped to span ids and snippets read from blobs. `detail=` trades index size for phrase search (SQLite's example: 743 / 340 / 134 MiB for `full`/`column`/`none` over ~1.6 GiB of mail). The `trigram` tokenizer gives substring search (useful for code identifiers) but cannot match under 3 characters and is larger (inference). Start with `unicode61`, `detail=full`; measure.

### 6.2 Blob store (content-addressed)

`~/.aiden/blobs/<sha256[:2]>/<sha256>` (zstd). Used for: system prompt sections, tool-schema sets, every message part above an inline threshold, tool results, diffs, images, raw responses.

- Proposed inline threshold 8 KB — a starting point to benchmark, not a sourced number. (SQLite's 100 KB internal-vs-external crossover concerns BLOB reads, not JSONL line size.)
- A request is `parts: [hash…]`, so unchanged history costs ~70 bytes per part per call. Arithmetic example (assumed, not measured): 100 calls with a 300 KB average context is 30 MB stored naively, under 2 MB as references plus unique content.
- Write blob first, then the referencing event. Orphans are harmless and GC removes them; dangling refs are not.
- GC is mark-and-sweep from session logs, not stored refcounts.

### 6.3 Expected size

| Source | Per session |
|---|---|
| Aiden v1, real sessions (measured) | median 30 KB, max 117 KB |
| Claude Code, single-machine anecdotes | ~1–5 MB average |
| Codex, one machine | ~13 MB average; 90 of 839 files > 50 MB; largest 574 MB; 11 GB total |
| Outlier bug report (Claude Code) | one 3.8 GB JSONL |

Plan for 1–15 MB typical and GB outliers: 10 sessions/day × 5 MB ≈ 18 GB/year uncompressed (arithmetic). Therefore: stream-read logs, paginate the UI, virtualise the timeline, cap inline payloads, show disk usage in settings.

### 6.4 Retention

| Tier | Contents | Default (proposal) |
|---|---|---|
| Keep forever | session/turn/span metadata, metrics, messages text, annotations, learnings and their cited evidence | until user deletes |
| Age out | raw responses, large tool outputs, workspace snapshots, images | 90 days unless pinned or cited |
| Size budget | oldest unpinned heavy blobs evicted first | user-set, off by default |

Evicted blobs leave a tombstone ("12 MB evicted on …"), honouring AGENTS.md rule 4 (caps leave traces). Delete-session must really remove the log, index rows, FTS rows and unreferenced blobs. Eval sessions keep their own root with a shorter TTL.

### 6.5 Secrets

Transcripts capture whatever a tool reads, including `.env` contents. Layers:

1. **Never capture**: deny-listed paths (`.env*`, key files, `~/.aiden/auth.json`) excluded from snapshots; auth headers never logged.
2. **Exact-value redaction** of credentials the harness knows (its own auth store; env values whose names match `KEY|TOKEN|SECRET|PASSWORD`).
3. **Pattern redaction** at write time, before blob hashing and FTS indexing: `sk-…`, `AKIA…`, `Bearer …`, `key=value` assignments, URL credentials (Codex's sanitizer covers these); extend with the gitleaks ruleset. Codex describes it as best effort, and calls it at specific boundaries (memory extraction, command display); I found no call in its rollout writer.
4. **Record it**: `redactions: [{rule, count}]` on the event; fork/re-run of a redacted context warns it is not faithful. Never run patterns over opaque signature or encrypted fields — it would corrupt them.
5. Files mode 0600, directories 0700. Export runs a second scan and is content-off by default.

The live request to the model is not altered; only the stored copy is.

## 7. Proposed trace schema

Hierarchy: `project → session → turn (one user input) → span (llm | tool | agent | compaction | hook) → events`. Sub-agents are child sessions linked to the spawning span. Forks are new sessions pointing at `(session, seq)`.

### 7.1 Event log (truth)

Envelope: `{v, seq, id, ts, type, session_id, turn_id?, span_id?, parent_span_id?, data, redactions?}`. `seq` is monotonic per file; `ts` is wall-clock UTC and durations come from a monotonic clock. `*_ref` = blob hash. Unknown types must be preserved and rendered generically, so extensions can add `ext.<name>.<type>`.

| Type | `data` |
|---|---|
| `session.start` | project, cwd, git {commit, branch, dirty}, harness_version, source (`chat`/`cli`/`eval`/`import`), parent {session, span}?, forked_from {session, seq}? |
| `session.meta` | title, pinned, tags, archived |
| `context.set` | system_sections [{name, ref}], tools_ref, extensions/skills/learnings [{id, version, hash}] — emitted on first use and on every change |
| `turn.start` / `turn.end` | user_input_ref, attachments; end: status, stop_reason, snapshot_before/after |
| `llm.start` | provider, api, model, params {max_tokens, temperature, reasoning}, input [part refs], compacted, request_hash, attempt, purpose (`main`/`compaction`/`title`/…) |
| `llm.end` | served_model, response_id, output [part refs, incl. opaque blocks], finish_reason, usage {input, output, cache_read, cache_write, reasoning}, cost {usd, price_version}, ttft_ms, duration_ms, raw_ref? |
| `llm.error` | class, status, message, retry_in_ms |
| `tool.start` | call_id, name, origin (core/extension/MCP), args_ref |
| `tool.end` | call_id, is_error, skipped, truncated, result_ref (full), rendered_ref (as the model saw it), exit_code?, duration_ms |
| `approval` | call_id, decision, decided_by, note, diff_ref, wait_ms |
| `file.change` | path, op, before_ref, after_ref, span_id |
| `snapshot` | tree_id, base_commit |
| `context.compact` | summary_ref, replaced [seq range], tokens_before/after, reason, fallback |
| `skill.load` | name, resource, hash, trigger |
| `diagnostic` | level, code, message |
| `annotation` (in `annotations.jsonl`) | target {session, turn?, span?}, kind (label/score/note/correction), name, value, author_kind (`human`/`llm`/`code`) |

Start/end pairs make crashes visible: a `tool.start` with no end is shown as interrupted. Token deltas are not persisted by default (TTFT and duration suffice for R1). The live UI subscribes to this same vocabulary plus transient delta events, ending the event/entry split.

### 7.2 SQLite index (derived)

| Table | Columns |
|---|---|
| `sessions` | id, project, title, source, started_at, ended_at, status, model_primary, turns, llm_calls, tool_calls, tool_errors, input/output/cache tokens, cost_usd, duration_ms, parent_session, forked_from, pinned, log_path, schema_v |
| `turns` | id, session_id, idx, input_preview, status, stop_reason, tokens, cost_usd, duration_ms, files_changed |
| `spans` | id, session_id, turn_id, parent_id, kind, name, start_ms, dur_ms, status, error_class, model, input/output/cache tokens, cost_usd, seq_start, seq_end |
| `span_blobs` | span_id, role (input/output/args/result/raw), ord, hash |
| `blobs` | hash, bytes, stored_bytes, mime, evicted_at |
| `file_changes` | span_id, path, op, lines_added, lines_removed, before_hash, after_hash |
| `annotations` | id, target ids, kind, name, value, author_kind, created_at |
| `learnings` | id, scope (global/project/skill), text, status (draft/active/retired), author_kind, version, created_at |
| `learning_evidence` | learning_id, session_id, span_id, note |
| `learning_uses` | learning_id, version, session_id, turn_id |
| `fts` | FTS5 over user text, assistant text, tool names/args, error messages, paths, annotation and learning text |

`learning_uses` + `learning_evidence` are the continual-learning loop: where a learning came from, where it was loaded, and what happened in those sessions. That is correlation, not proof; proof is a paired eval run.

## 8. Screens, ordered by value

| # | Screen | Question it answers | Contents | Phase |
|---|---|---|---|---|
| 1 | **Session trace** | What did the agent do, where did it fail or spend? | conversation view with collapsed work blocks ↔ span tree/timeline (by time, tokens, cost); inspector with args, result, diff; jump to next error; compaction dividers; scrubber (R1) | MVP |
| 2 | **Session list + search** | Which session was that? | project/date/model/status filters; FTS with hit → exact span; cost, turns, errors per row; pin/delete | MVP |
| 3 | **Mark and learn** | What should it do differently next time? | thumbs/note/correction on any span; "draft learning" from a selection (user or model), editable, with evidence links; approve before it becomes active | MVP (manual), v1.1 (model-proposed) |
| 4 | **What the model saw** | Why did it do that? | exact system sections, tools, messages per call; diff against previous call; context budget by section; which learnings/skills were present; cache hit | MVP read-only |
| 5 | **Changes** | What changed on disk, and who allowed it? | cumulative and per-step diffs, approvals with `decided_by`, restore | MVP (from diffs); restore later |
| 6 | **Fork and compare** | Would another model or prompt have done better? | re-run one call (R3); fork from turn (R4); side-by-side traces aligned by turn, first divergence highlighted | v1.1 |
| 7 | **Learnings impact** | Did that learning help? | uses, outcomes before/after, retire; link to eval run | v1.1 |
| 8 | **Benchmarks** | How do we compare with other harnesses? | eval runs as sessions; ATIF import/export; resolved rate with set size and cost (AGENTS.md "Evaluation") | with eval work |
| 9 | **Usage trends** | Where do money and time go over weeks? | cost/tokens/errors by model, project, tool | later |

Rank 1–2 are table stakes; 3–4 are what third-party viewers cannot do well; 9 is last because it changes no behaviour.

## Implications for Aiden v2

| Do | Skip | Why |
|---|---|---|
| Make the event log the single vocabulary for loop, chat UI and trace page | separate UI events and log entries | replay is then the same reducer as live |
| Capture full context (`context.set`, request part refs, opaque blocks) from day one | a hash-only prompt record | cannot be backfilled; R2–R5 depend on it |
| JSONL + blobs + rebuildable SQLite | SQLite as sole store; a bundled server or external platform | owner requirement: no connectivity layer |
| Put capture in the core, views and exporters outside it | tracing as an optional extension | extensions cannot recover what the core never emitted |
| Let extensions add `ext.*` events and span kinds | per-extension private logs | one timeline |
| OTLP + ATIF export/import | OTel attribute names as storage keys | conventions are unstable |
| Redact before write; 0600 | export-only redaction | the log is permanent and model-readable |
| Shadow-git snapshots per turn | relying on file-tool pre-images for fork | shell changes |
| Fix test isolation (autouse `AIDEN_HOME` temp dir) | | real history is polluted now |

Suggested build order: (1) schema + writer + blobs + redaction, (2) index + screens 1–2, (3) annotations/learnings + screen 4, (4) snapshots + fork, (5) cassette and exporters. The log format is language-neutral, so it does not constrain the TypeScript/Rust choice.

## Open questions

1. Is a session a long multi-turn chat (compaction, resume) as in v2 chat, and can one session span several projects?
2. Retention defaults: is 90 days for heavy blobs acceptable, and is there a disk budget?
3. Should redaction be reversible (encrypted originals) to keep fork fidelity, or irreversible (proposed)?
4. May model-proposed learnings activate automatically, or always need approval (proposed: always)?
5. Import transcripts from Claude Code/Codex/pi as a day-one feature? It fills the trace page immediately but their formats are unstable.
6. Is shadow-git acceptable for large repos? Snapshot cost is unmeasured; so are zstd ratios and FTS index size on real traces.
7. Should the CLI/headless runs (and benchmarks) write the identical store? (Proposed: yes, tagged by `source`.)

## Sources

Standards: <https://github.com/open-telemetry/semantic-conventions-genai> · <https://opentelemetry.io/docs/specs/otel/protocol/file-exporter/> · <https://github.com/Arize-ai/openinference/tree/main/spec> · <https://docs.harborframework.com/agents/atif>

Platforms: <https://docs.langchain.com/langsmith/observability-concepts> · <https://docs.langchain.com/langsmith/usage-and-billing> · <https://langfuse.com/docs/observability/data-model> · <https://langfuse.com/docs/observability/features/observation-types> · <https://langfuse.com/docs/evaluation/core-concepts> · <https://arize.com/docs/phoenix/prompt-engineering/overview-prompts/span-replay> · <https://pydantic.dev/docs/logfire/observe/agents/> · <https://docs.braintrust.dev/observe/examine-traces> · <https://docs.coreweave.com/weave/guides/tracking/tracing/> · <https://docs.wandb.ai/weave/guides/tracking/trace-tree>

Agents: <https://code.claude.com/docs/en/checkpointing> · <https://code.claude.com/docs/en/monitoring-usage> · <https://code.claude.com/docs/en/data-usage> · <https://github.com/openai/codex> (`codex-rs/rollout-trace`, `history`, `state`, `secrets`; `1a9bbd4`) · <https://unpkg.com/@earendil-works/pi-coding-agent@1.5.2/docs/session-format.md> · <https://code.visualstudio.com/docs/agents/agent-troubleshooting/chat-debug-view> · <https://fast.io/resources/hermes-agent-web-ui-dashboard/> · <https://goose-docs.ai/docs/guides/sessions/session-management/> · <https://docs.cline.bot/core-workflows/task-management> · <https://github.com/OpenHands/OpenHands/pull/6348> · <https://github.com/google/adk-web> · <https://learn.microsoft.com/en-us/agent-framework/devui/tracing>

Viewers: <https://github.com/delexw/claude-code-trace> · <https://github.com/es617/claude-replay> · <https://github.com/harrylettering/claude-trace-replay> · <https://github.com/sx4im/replaylens> · <https://github.com/Entelligence-AI/agentplay> · <https://github.com/simple10/agents-observe> · <https://github.com/PixelPaw-Labs/codex-trace> · <https://github.com/benjaminRomano/codex-session-viewer> · <https://claudoscope.com/>

Replay and storage: <https://docs.langchain.com/oss/python/langgraph/use-time-travel> · <https://platform.claude.com/docs/en/build-with-claude/thinking> · <https://sqlite.org/fts5.html> · <https://sqlite.org/intern-v-extern-blob.html> · <https://github.com/anomalyco/opencode/issues/55282> · <https://explainx.ai/blog/why-agent-sessions-take-so-much-disk-space-codex-claude-code-2026> · <https://github.com/anthropics/claude-code/issues/22365> · <https://github.com/gitleaks/gitleaks>
