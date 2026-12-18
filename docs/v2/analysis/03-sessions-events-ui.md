# Sessions, events and presentation

## TL;DR

- **The transcript cannot support a replayable trace page.** It records outcomes (question, assistant text, tool results, token totals), not requests: no system prompt, tool schemas, per-call model or parameters, timing, retries, diffs or feedback. Deterministic replay is **not possible**. Design a new record format; do not extend this one.
- **Live UI and replay use two vocabularies** (`Event` vs `Entry`) joined by a lossy translator. Carry forward "UI is a pure reducer over a stream", but persist that same stream.
- **The TUI's live region is broken in a real terminal.** The writer erases what it has just drawn; running tools are invisible and the next commit deletes earlier scrollback, including the user's shell history (reproduced in tmux). Tests assert on bytes, not screen state.
- **Nothing streams.** The loop accumulates each model response and emits one `TextDelta` (`aiden/loop.py:172`, `:458-461`). All streaming machinery is fed the whole answer at once.
- **A session has no memory.** Every question starts with `messages=[question]` (`aiden/loop.py:140`); `aiden tui --resume` repaints history but the model never sees it.
- **Safety paths that look covered are not.** Truncated tool calls are never flagged by the production path; `/undo` can revert the wrong question's change, or be blocked for good by a later `ls`; `--no-session` still writes a session.
- **Tests write into the real `~/.aiden`.** At measurement time 2,001 of 2,070 session files were test artefacts.
- **Worth keeping:** append-only log with ids and parent ids, cell reducer, "only an explicit yes approves", status never colour-only, abort recorded as abort, golden frames. The Python TUI code itself is disposable for a desktop app.

## What exists

| Module | Lines | Role |
|---|---|---|
| `aiden/session.py` | 231 | JSONL entry log: create, open, append, read, list |
| `aiden/events.py` | 169 | 11 harness event dataclasses, `EventSink`, `NullSink`, `RecordingSink` |
| `aiden/tui/model.py` | 294 | Typed cells and the event reducer (pure) |
| `aiden/tui/render.py` | 483 | Cell to lines; markdown through `rich` |
| `aiden/tui/driver.py` | 349 | Inline renderer: commit to scrollback, repaint tail, frame timing |
| `aiden/tui/writer.py` | 166 | Differential live-region writer (only escape-sequence module) |
| `aiden/tui/stream.py` | 289 | Stable/tail split, block commit, chunk cadence |
| `aiden/tui/repl.py` | 482 | Interactive session, 10 slash commands, resume, undo |
| `aiden/tui/replay.py` | 162 | Log entries back to events |
| `aiden/tui/theme.py`, `caps.py`, `keys.py` | 393, 147, 258 | 45 colour tokens and glyphs, terminal capabilities, keymap |
| `aiden/tui/approval_ui.py`, `plain.py`, `golden.py` | 135, 88, 156 | Prompt approver, linear renderer, snapshot harness |
| `aiden/cli/` | ~1,070 | `ask`, `tui`, `sessions`, `eval`, `selfupdate`, `providers` |
| `scripts/bench_tui.py` | 232 | Synthetic-replay frame benchmark |

`main.py` is a `uv init` stub; the real entry point is `aiden.cli:main` (`pyproject.toml:14`).

```
run_loop --emit--> Event --> ConsoleSink (ask)
   |                    \--> TUIDriver -> Transcript(cells) -> render -> LiveRegion -> tty
   \--append--> Entry (~/.aiden/sessions/--<cwd-slug>--/<id>.jsonl)
                   \--replay.events_from_session--> Event (subset)  --> TUIDriver
```

The two arrows out of the loop are independent hand-written call sites (`aiden/loop.py:127-139`, `:463-483`, `:564-585`, `:634-670`). Nothing keeps them equal.

## Gap analysis: transcript versus a replayable trace page

### What is recorded today

Envelope per line: `{id (12 hex), parentId, type, timestamp (UTC ISO), version: 1, payload}` (`aiden/session.py:59-70`). `parentId` is always the previous entry (`:155`).

| Entry | Payload keys | Written at |
|---|---|---|
| `session` | id, cwd, model, harness_version, started_at | `aiden/session.py:119-128` |
| `user_message` | text, system_prompt_hash | `aiden/loop.py:135-138` |
| `assistant_message` | text, thinking, tool_calls[id,name,arguments], stop_reason | `aiden/loop.py:463-474` |
| `usage` | input, output, cache_read, cache_write, reasoning tokens, cost_usd | `aiden/loop.py:480-483`, `:377-380` |
| `tool_result` | call_id, name, is_error, truncated, duration_ms, output (+`skipped`) | `aiden/loop.py:575-585`, `:513-522` |
| `approval` | call_id, name, path, approved, decided_by, note, diff_lines | `aiden/loop.py:659-670` |
| `diagnostic` | message, level | several |
| `compaction` | summary, first_kept_entry_id, retained_tail, tokens_before/after, reason, fallback | `aiden/loop.py:411-422` |
| `run_end` | stop_reason, turns, tool_calls, usage, cost_usd, answer, error | `aiden/loop.py:275-286` |

Eval runs write a different header (`kind: "eval"`, no `started_at`, no task id or seed) into a flat `~/.aiden/eval-sessions/` (`aiden/eval/runner.py:84-101`), so eval traces cannot be joined to their graded results.

A shape scan of the 69 real (non-test) session files found exactly these entry types and keys (no compaction entry has yet occurred in real use). It is a small but usable sizing baseline:

| Measure | Value |
|---|---|
| Sessions / questions / model turns | 69 / 75 / 352 |
| Tool results / approvals / diagnostics | 487 / 10 / 45 |
| Run endings | 64 end_turn, 5 aborted, 3 error, 2 max_turns |
| Total size | 2.6 MB, about 37 KB per session, without any request bodies |
| Header-only files / sessions with more than one question | 2 / 4 |

### Gap table

| Trace page needs | Today | Lost |
|---|---|---|
| Exact request as sent | Nothing | Message list, wire payload, endpoint, headers, `max_tokens`, thinking level. Built and discarded in `aiden/providers/transports/base.py:145-155` |
| System prompt | 12-char hash of the **base** file only (`aiden/loop.py:137`, `aiden/prompts.py:28-33`) | Full text, the rendered cwd, any `--system-prompt` override (the hash is wrong then) |
| Tool schemas | Nothing | `tool_specs()` output; `harness_version` is a constant `"0.1.0"` and does not change with them |
| Model per call | Header only (`aiden/session.py:124`) | `/model` switches are never logged (`aiden/tui/repl.py:309`); replay labels every run with the first model (`aiden/tui/replay.py:45`) |
| Turn and step identity | None; entries linked by adjacency | Run id, turn number, call id on `usage`, spans. Summariser `usage` looks identical to a model turn's |
| Streaming timing | Nothing; the response is accumulated (`aiden/providers/__init__.py:158-207`) | TTFT, chunk times, output rate |
| Latency | `duration_ms` for tool execution only (`aiden/loop.py:559-561`) | Model call duration (only inferable from entry timestamps, retries included), approval wait, queueing |
| Tokens | Five counters per call | Raw provider usage object. Semantics differ by protocol (see below) |
| Cache | read/write counters | Why a miss happened: no request prefix, no cache breakpoints, no routing session id |
| Cost | Computed USD per call | Price table used; cannot be recomputed or audited |
| Errors | `run_end.error` string | Error kind, HTTP status, body, failing request. A recovered overflow leaves no error text at all (`aiden/loop.py:179-194`) |
| Retries | Nothing | Connection retries and backoff are silent (`aiden/providers/transports/base.py:191-233`) |
| Approvals | Decision entry for prompted calls | Request time, the diff itself (only `diff_lines`), policy rule matched. Auto-allowed commands and hosts and path-policy denials get no entry (`aiden/loop.py:611-627`), contrary to AGENTS.md "every decision is logged" |
| File diffs | `edit`/`write` arguments; checkpoint pre-images on the side | Before and after content. No post-images, pre-images pruned to 20 and overwritten (defect 4), shell side effects uncaptured |
| Tool output | What the model saw | Full output behind a cap lives in `~/.aiden/spill`, referenced only by path text, never tied to the session |
| Tool arguments | Parsed object | Raw JSON string, `truncated` flag, thinking signature |
| Compaction | Summary, estimated token counts | Which entries were elided: `first_kept_entry_id` holds a **message index**, not an entry id (`aiden/loop.py:415`); summariser request |
| Injected messages | Wrap-up notice as a generic `diagnostic` (`aiden/loop.py:243-249`) | That it was sent to the model as a `user` message |
| Interrupt | `run_end.stop_reason="aborted"` | Partial response (none exists, nothing streams), in-flight tool |
| Undo, `/clear`, `/turns` | Nothing (`aiden/tui/repl.py:363-377`) | Files can revert with no trace in the log |
| Subagents | No concept | Parent/child span or session link |
| Abandoned branches | `parentId` exists, always linear | Fork, rewind, head pointer |
| User feedback and annotations | No concept | Ratings, notes, "use as learning" |
| Environment | cwd | Git commit and dirty state, config, env knobs, OS |
| Outcome labels | stop_reason | Test results, task id, eval verdict |

Token semantics: the Anthropic transport records uncached input separately from cache reads, while both OpenAI transports take `prompt_tokens`/`input_tokens` as is and also record `cached_tokens` (`aiden/providers/transports/openai_completions.py:294-297`, `openai_responses.py:239-241`). `Cost.of` adds both (`aiden/providers/types.py:156-162`). If OpenAI-style input counts include cached tokens (documented behaviour as I know it; not re-verified), cached input is billed twice in every reported cost.

### Can a session be replayed deterministically?

| Level | Meaning | Today |
|---|---|---|
| L0 visual | Same screen as live | **No.** Replay drops turn markers, approvals and usage (`aiden/tui/replay.py:52-135`); no timing |
| L1 request reconstruction | Rebuild the exact bytes of every model call | **No.** System prompt, tool schemas, parameters, model switches missing |
| L2 cassette re-execution | Re-run the loop with recorded model and tool responses | **No.** No request identity to match on; raw arguments, signatures, errors and retries missing |
| L3 live re-run | Same outputs from the model again | Never guaranteed with an LLM; do not promise it |

L0 to L2 are achievable if the v2 log stores requests and responses verbatim. What exists is a readable transcript with per-call token counts.

## Learnings to carry forward

### Log and storage

1. **Append-only, one JSON object per line, versioned envelope with id and parent id.** Invariant: entries are never rewritten; the version field is present from the first release. Prevents migrations by guesswork and keeps branching additive. Flush per entry so a crash loses at most one line. Pinned by `tests/test_session.py:21`, `:39`, `:88`.
2. **Tolerate a torn final line** (`aiden/session.py:196-204`, test `:72`). Edge cases the current code misses: a reopened file must be newline-terminated before appending (defect 7), and skipped lines must be counted and shown.
3. **Store traces outside the project tree**, grouped by project, filename sortable: `YYYYMMDDTHHMMSS-<8 hex>` UTC (`aiden/config.py:55-75`; tests `tests/test_session.py:64`, `:112`). Prevents committing a transcript. The slug replaces `/` with `-`, so `/a/b-c` and `/a/b/c` collide: use a hash or an explicit project table.
4. **Compaction is a first-class record.** It is the one event that makes model context diverge from the transcript; replay must show both the fact and the summary (`aiden/tui/replay.py:100-122`; test `tests/test_compaction.py:407`). Summariser spend counts in run totals (`tests/test_compaction.py:293`).
5. **Read totals from the log, not in-memory counters.** An interrupted run never returns to its caller, so counters drift low (`aiden/tui/repl.py:275-285`, `:335-361`).
6. **Record the outcome of every exit path.** Cancel and Ctrl-C write `aborted` in a finally block, not `end_turn` (`aiden/loop.py:267-286`; `tests/test_loop.py:472`, `:492`). Generalise to all exceptions (defect 8).

### Event stream and reducer

7. **The loop never prints; consumers are sinks** (`aiden/events.py:1-11`). UI consumes events, never state, and changes things only by sending commands. Pinned by `tests/test_loop.py:117`. In v2 every event needs a sequence number, timestamp and run/turn/span ids, which these lack.
8. **The transcript is typed cells, not a text stream** (user, assistant, thinking, tool, approval, notice, turn marker, run summary), each with a status `pending|running|ok|error|aborted` (`aiden/tui/model.py:38-135`). Cells give collapse, re-wrap and per-item status, and map directly onto DOM components.
9. **A text segment closes on a tool call, approval or turn boundary.** A bug where "close" only changed status made a later turn's text append above its own turn marker (`aiden/tui/model.py:277-294`; `tests/tui/test_model.py:60`, `:75`). The same rule was never applied to thinking (defect 9).
10. **The reducer must not own renderer state.** When it set `committed`, finalized text silently never reached the screen (`aiden/tui/model.py:285-288`).
11. **A finish without a start still renders** (recording begins mid-turn), `aiden/tui/model.py:185-191`; `tests/tui/test_model.py:137`.
12. **Events carry full tool output; renderers cap what they show and count what they hide.** A 160-character preview once passed for the whole result (`docs/plan/tui-milestone.md`, real-terminal findings). Default 12 visible lines.

### Streaming and terminal rendering

13. **Commit boundaries for streamed markdown:** commit only whole lines; hold back from the opening of an unterminated fence and from the start of a trailing table, because a new row can reflow all columns; render markdown only when a block closes at a blank line (`aiden/tui/stream.py:40-119`; `tests/tui/test_stream.py:14-80`). Applies to a web view too (stops reflow flicker). Never exercised live here.
14. **Bounded mutable tail and cadence:** release the head of a partial block beyond 24 lines; one block per tick, drain all when more than 8 pending, leave catch-up after 3 calm ticks (`aiden/tui/stream.py:103-172`; `tests/tui/test_stream.py:88-114`). Constants are copied patterns, not measured.
15. **Differential repaint rules:** an unchanged frame writes zero bytes; a shrinking frame is a rewrite, not an append (`aiden/tui/writer.py:68-86`); reset style at each line end; never clear the screen. **The missing invariant: the cursor position after a frame must be one documented place, verified against a terminal emulator.** See defect 1.
16. **Prose wraps, never clips; in a truncated header the status suffix survives, the arguments are elided** (`aiden/tui/render.py:188-195`, `:333-362`).
17. **Status is glyph plus style, never colour alone.** ASCII fallbacks for ok and error must differ (`[ok]`/`[err]`); `NO_COLOR` emits no escapes; unknown cost shows as a dash, not `$0.00` (`aiden/tui/theme.py:176-262`, `render.py:306-307`; `tests/tui/test_theme.py:62`). Uncertain capabilities default to the harmless side: hyperlinks off, with env overrides (`aiden/tui/caps.py:67-97`; `tests/tui/test_caps.py:17`, `:33`).
18. **Golden frames at three widths (80/94/120) with a pinned theme** make layout reviewable (`tests/tui/test_golden.py`). Perf budget in CI: p50 <= 3 ms, p99 <= 8 ms, <= 2,000 bytes per streaming frame, <= 400 steady, full frame <= 12 ms (`tests/tui/test_perf.py:25-28`, `:108`). These measure time and size, not correctness.

### Interaction

19. **Approval: show the change before asking; anything that is not an explicit yes is no;** the verb matches the tool and a long or multi-line target is not repeated (over 48 characters) (`aiden/tui/approval_ui.py:19-101`; `tests/tui/test_approval_ui.py:79`, `:96`). Record who decided (`user`, `flag`, `policy`, `eval`). With nobody to ask, deny (`tests/test_write_gate.py:120`).
20. **Interrupt cancels the turn, not the session.** An in-loop SIGINT handler left the process deaf to input; the working design lets the exception unwind, keeps the session object and re-enters (`aiden/cli/tui.py:80-87`; `docs/plan/tui-milestone.md`, interruption section). Mark every in-flight cell aborted, never erase (`aiden/tui/driver.py:117-133`). In a desktop app this is a cancel message, but the invariants hold.
21. **Slash commands are local and never billed;** one registry drives dispatch and help, with a test that they match (`aiden/tui/repl.py:39-66`, `:252-265`). `/undo` once shipped unreachable.
22. **Actions are names, not keys;** normalise chord spellings; quit and interrupt cannot be unbound (`aiden/tui/keys.py:65-125`; `tests/tui/test_keys.py:12`, `:77`).
23. **Undo is per-file pre-images, captured lazily after approval;** restoring a created file deletes it and prunes emptied directories; never writes outside the project (`aiden/checkpoint.py:147-203`; `tests/test_write_gate.py:350`, `:368`). Key checkpoints by (run, turn), not turn.
24. **stdout carries the answer, stderr carries progress** (`aiden/cli/ask.py:44-49`). Broken for `--json` (defect 12).

## Keep / port / redesign / deprecate

| Module | Verdict | Reason |
|---|---|---|
| `session.py` | **Redesign** | Keep envelope, append-only rule, torn-line tolerance; content is insufficient |
| `events.py` | **Redesign** | Keep sink idea; unify with the persisted record, add ids and timing |
| `tui/model.py` | **Port** | Cell union and reducer transfer to any UI; fix thinking closure |
| `tui/stream.py` | **Port** (algorithm) | Commit and holdback rules are useful for streaming markdown anywhere |
| `tui/replay.py` | **Deprecate** | Unnecessary once log and event stream are one |
| `tui/render.py`, `driver.py`, `writer.py` | **Deprecate** | Terminal-specific; writer is wrong. Keep learnings 15-18 |
| `tui/repl.py` | **Deprecate** code, **port** command registry and undo semantics | Desktop replaces the prompt loop |
| `tui/approval_ui.py` | **Port** rules | Rules matter; the prompt_toolkit code does not |
| `tui/theme.py`, `caps.py` | **Port** tokens and status rule; drop capability probing | A webview needs tokens, not SGR |
| `tui/keys.py` | **Port** idea | Never wired in: only `/keys` prints it |
| `tui/plain.py`, `golden.py` | **Deprecate** code, **keep** golden practice | `plain` is used only by tests; golden round trip is broken |
| `cli/ask.py` | **Port** | A headless runner with clean JSON is required for benchmarking |
| `cli/sessions.py` | **Redesign** | Becomes the trace page and an export command |
| `cli/eval.py`, `selfupdate.py`, `providers.py` | **Port** command surface | Thin argument wrappers; logic belongs to their areas |
| `cli/tui.py`, `main.py` | **Deprecate** | Terminal entry and stub |
| `scripts/bench_tui.py` | **Deprecate** | Replace with a screen-correct UI test and a trace-load benchmark |

## Defects and gaps

"Probe" means reproduced on this tree with an isolated `AIDEN_HOME` and a fake model; no network.

| # | Defect | Evidence |
|---|---|---|
| 1 | Writer moves the cursor to the first changed row after writing and erases to end of screen, so the live region is blank; later frames assume the cursor is elsewhere and overwrite committed scrollback. In tmux: running tool invisible; after finish, three prior shell lines, the prompt and the header were gone | `aiden/tui/writer.py:119-136`; probe in tmux 100x30 |
| 2 | No token streaming: one delta per turn. TTFT unobservable; interrupt keeps no partial answer | `aiden/loop.py:172`, `:317-324`, `:458-461` |
| 3 | No conversation memory across questions; `--resume` restores only the screen | `aiden/loop.py:140`, `aiden/tui/repl.py:148-157`, `:229-243`; probe: second request is `['user']` |
| 4 | Checkpoints keyed `turn-N`, turn restarts per question: later questions overwrite earlier manifests, and `/undo` picks the highest turn number. Probe: after editing `a` (turn 3) then `b` (turn 2), `/undo` reverted `a` | `aiden/checkpoint.py:147-148`, `:214`; `aiden/tui/repl.py:363-377` |
| 5 | `bash` is "mutating", so even `ls` creates an empty checkpoint that becomes `latest()`; `/undo` then reports "changed no files" every time and never reaches the real edit | `aiden/tools/bash.py:47`, `aiden/loop.py:216-219`; probe |
| 6 | `--no-session` passes `None`, and the loop creates a session anyway | `aiden/cli/ask.py:209`, `aiden/loop.py:117`; probe |
| 7 | Appending after a torn line concatenates onto the fragment; the new entry is unreadable | `aiden/session.py:151-163`; probe |
| 8 | Any other exception (auth, bug) writes `run_end` with `end_turn` and empty error | `aiden/loop.py:126`, `:267-286`; probe |
| 9 | Thinking is one cell per run: turns 2+ append to the turn-1 cell already committed, so they never display | `aiden/tui/model.py:159-167`, `:272-275`; probe |
| 10 | Production `suite.complete` never sets `ToolCallPart.truncated` or `Completion.diagnostic`; unparseable arguments are dispatched as `{}` (tools with required fields then reject them, and the model is not told its output was cut). The "never execute truncated calls" guard and truncation notices are dead code. Tests set the flag by hand. (The method that does it, `_StreamState.completion`, has no caller) | `aiden/providers/__init__.py:179-207`, `aiden/providers/transports/base.py:326-366`, `tests/test_loop.py:189`; probe |
| 11 | `--resume` first creates a new empty session, and checkpoints are filed under that orphan id | `aiden/tui/repl.py:138-146`; probe |
| 12 | `--json` prints the answer text before the JSON object; stdout does not parse | `aiden/cli/ask.py:101-116`, `:235-259`; probe |
| 13 | Ctrl-D (EOF) at a real approval prompt raises instead of denying; only the injected-reader path catches it | `aiden/tui/approval_ui.py:76-82`, `:126-135`; probe |
| 14 | `approved_paths` is written and never read, despite the comment saying repeats are not re-asked | `aiden/tui/approval_ui.py:40-42`, `:69` |
| 15 | Keymap never resolves a key; on-screen hints "t to expand", "e to expand", "d to review" do nothing. `--show-thinking` has no effect in the TUI. `resize()` has no caller | `aiden/tui/render.py:135`, `:219`, `:265`; `driver.py:74`, `:267`; `repl.py:286-288` |
| 16 | `aiden tui` says to use `AIDEN_TUI=plain`, which it ignores; `ask` maps it to `ConsoleSink`, not `plain.py` | `aiden/cli/tui.py:44`, `aiden/cli/ask.py:105-116` |
| 17 | Event round trip is broken: `asdict` turns `Usage` into a dict so it is dropped and reload raises; approval events are not registered | `aiden/tui/golden.py:40-76`; probe |
| 18 | Comment promises fsync per entry; code only flushes (survives process crash, not power loss) | `aiden/session.py:161-163` |
| 19 | `sessions show` omits approval and compaction entries | `aiden/cli/sessions.py:93-125` |
| 20 | `list_sessions` parses every file in full to show one row | `aiden/session.py:207-226` |
| 21 | Session files are mode 0644 and hold unredacted file and command output | observed on disk |
| 22 | Unused: `writer.sync_supported`, `theme.reduced_motion`, `render.syntax_block`, `stream.live_remainder`, `session.entry_to_dict`'s "future TUI reducer" | `writer.py:37`, `theme.py:266`, `render.py:470`, `stream.py:244`, `session.py:229` |

**Doc drift.** `docs/plan/tui-milestone.md`: test counts (`:3`), "nothing to approve yet (no write tools)" (`:253`), "resume ... continue" (`:168-171`) implies model memory, "~254 bytes/frame over a live run" (`:106`) was measured on a writer whose output is erased. `README.md:24` marks resume done. `docs/research/06-ui-ux.md` is stale in premise: it designs a renderer over pi's RPC stream (`:5`), but the harness has its own loop; it says 40 tokens (`:391`) against 45; rail, overlays, queue/steer, review and `serve` were never built. Its third-party version numbers were not re-verified.

### Tests write into the real data directory

Confirmed. `config` resolves `~/.aiden` at import (`aiden/config.py:35-52`), there is no autouse isolation in `tests/conftest.py`, and:

| Test file | Leaks per run (measured with `AIDEN_HOME` redirected) |
|---|---|
| `tests/test_compaction.py` (never patches `SESSIONS_DIR`) | 8 session files |
| `tests/test_eval.py` (grades by running this repo's suite inside worktrees) | 247 session files, 35 checkpoint dirs |
| `tests/tui/test_repl.py` (patches sessions and spill, not checkpoints) | 1 checkpoint dir |

All other test files wrote nothing. State of the real directory during this analysis: 2,070 session files, of which 2,001 (about 238 MB) come from pytest temp directories; 1,853 of 1,854 project folders are test folders; about 9,500 checkpoint directories, with 9,331 captured-file records named `notes.md` (a fixture name). Counts were still rising from test runs outside my isolated ones. A global trace page over this data would be almost all noise. Nothing was deleted.

## Implications for Aiden v2

**Adopt**

1. **One record stream.** What the UI renders live is what is written. Replay is then "feed the file to the reducer".
2. **Envelope:** `v, seq, ts, mono_us, session_id, run_id, turn, span_id, parent_span_id, parent_record_id, type, payload`. Keep a head pointer per session so fork and rewind are records, not edits.
3. **Minimum records:** session header (cwd, git commit, dirty flag, harness build hash); run start/end; `model.request` (model, params, system, tools, message list, endpoint, no secrets); `model.attempt` (status, error kind, backoff); timed output chunks; `model.response` (raw stop reason, raw usage, normalised usage, price table, request id); tool call/result (raw arguments, full output); approval requested/resolved; file change (before and after); compaction (elided record ids); injected notice; command (model switch, undo); subagent link; feedback/annotation targeting any record id.
4. **Content-addressed blobs** for system prompts, tool schemas, messages, outputs and diffs. A request is then a list of hashes, avoiding quadratic growth from resending history, and two runs can be diffed cheaply. Blobs belong to the trace and share its retention.
5. **Raw log canonical, index derived** (for example JSONL plus a rebuildable SQLite index). The index serves listing, search and cost roll-ups.
6. **Promise replay levels L0-L2 explicitly** and test them: a CI test replays a recorded cassette and asserts byte-identical requests.
7. **Stream from provider to sink from day one,** so timing, partial-on-abort and live UI are one mechanism.
8. **Isolation by construction:** data directory injected, tests fail if it resolves to the user's home. Owner-only file permissions; redaction before write for known secret shapes; a delete and export path.
9. **Separate eval traces by a header field (task id, seed, harness hash), not by directory,** so benchmark runs are inspectable on the same page and joinable to results.
10. **Test UIs by rendered state** (screen or DOM), not by emitted bytes or strings.

**Skip:** porting the terminal writer and driver; a v1-compatible format. A one-off importer is enough for the 69 real sessions (filter out test data by header model or temp cwd).

**Trace-page views and the records they depend on** (none can be built faithfully from v1 data):

| View | Needs |
|---|---|
| Session list with cost, outcome, duration | run start/end, outcome, index |
| Waterfall of model and tool spans | span ids, monotonic start/end, attempts, approval wait |
| "What did the model see at step N" | stored request (system, tools, messages) |
| Cache and cost breakdown | raw and normalised usage, price table, request prefix hashes |
| File changes per turn, with revert | before/after blobs keyed by (run, turn) |
| Fork from step N | parent record ids, head pointer, stored request |
| Turn a moment into a learning | feedback records targeting a record id |

**Why:** the trace page and learning loop are the product differentiators in the brief, and both depend on data that is not captured today. Retrofitting it into the current entry types would touch every call site anyway.

## Open questions

- Store raw provider request and response bytes, or only the normalised form plus provider-specific extras? Raw is the only way to debug cache and transport behaviour, and roughly doubles sensitive data on disk.
- Chunk-level timing for every token, or coalesced (for example per 50-100 ms)? The interval is a storage choice to be measured.
- Is an fsync per record needed, or per turn?
- Retention and size cap for traces and blobs; does deleting a session delete learnings derived from it?
- Should feedback live inside the session log or in a separate store that survives log deletion?
- Should the trace schema align with an external standard such as OpenTelemetry GenAI conventions for export and cross-harness comparison? Not researched here.
- Does v2 keep any terminal UI, or only headless plus desktop? If a TUI stays, use an existing renderer rather than a hand-written writer.

## Sources

No web claims. All evidence is repository `path:line`, local probes, and counts of entry types and keys under `~/.aiden` (no conversation content read).
