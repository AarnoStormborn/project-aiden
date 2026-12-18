# LEARN: what Aiden v1 taught us

This is the document that carries forward into the rewrite. It is written so the mechanisms can be
rebuilt in another language without reading the Python.

- **Snapshot:** commit `f0317fa`, December 2026. Every `path:line` below refers to it.
- **Part 1** is the short version: verdicts, the rules to keep, and the mistakes not to repeat.
- **Part 2** holds the full chapters: mechanisms, constants, edge cases, tests and defects.
- Where Part 1 and Part 2 differ, Part 2 has the evidence.

# Part 1: the short version

## Verdicts by area

| Area (v1) | Verdict | What survives |
|---|---|---|
| Loop (`loop.py`) | redesign | ceilings, wrap-up nudge, one result per call, recorded outcome on every exit |
| Tools (read, grep, glob, edit, write, bash, web_fetch) | port as built-in extensions | budgets, continuation hints, read-before-edit, unique match |
| Approval, path policy | port the intent, redesign the pipeline | deny by default, deny beats allow, record who decided |
| Command policy | do not port | its adversarial test cases |
| Checkpoints and undo | redesign | pre-image captured only after approval |
| Compaction | port | cut rules, decline rules, labelled summary |
| Providers and transports | replace with a library (`pi-ai`) | the quirk list, as conformance tests |
| `retry.py` | delete | error classes only |
| Session log | redesign | append-only, versioned, parent ids, torn-line tolerance |
| Events | redesign | consumers are sinks; one vocabulary for live and stored |
| TUI | delete | cell reducer, streaming markdown commit rules, approval wording rules |
| Eval runner, oracle, miner | replace with Harbor; miner optional | grading rules and gate rules |
| Self-update (own source) | drop from v2.0 | evidence-linked proposal, allow-listed surface, rejection archive |
| Learning subsystem | never built | the design in `docs/architecture/` section 4, as revised in `specs/04` |

## Rules that carry forward

Each becomes a language-neutral acceptance test before the code that satisfies it.

**Loop and errors**
1. Tool and provider failures are values the model reads. Only fatal conditions propagate.
2. A truncated tool call is never executed, and every tool call still gets a result.
3. A response counts as complete only if the stream sent its terminal event.
4. Turn and cost ceilings are enforced inside the loop; hitting one is reported, not silent.
5. When few turns remain, tell the model to wrap up. The threshold scales with the budget
   (at most min(3, half the budget) turns remaining).
6. Every exit path records its real outcome: cancel is `aborted`, a crash is `error`.

**Writing, shell and network**

7. Write chain: schema, read-before-edit by content hash, unique match, path policy, approval,
   checkpoint, apply, syntax check.
8. With nobody to ask, deny. An explicit flag may allow, and is recorded as the flag, not the user.
9. Deny beats allow. Nothing (hook, extension, learning) upgrades a denial.
10. Gate on what an action can affect, not on whether it "mutates": network reads ask too.
11. Check the resolved address before a request, and again on every redirect hop.
12. Every decision is logged, including automatic ones.

**Context and output**

13. Cap output at ingest, keep the full output, and say what was cut and how to get it.
14. Never split a tool call from its result when compacting.
15. Decline a compaction that would not shrink the context. Count the summariser's cost.
16. Compaction changes what the model sees, never what is stored.

**Storage and UI**

17. Traces live outside the project tree, so they cannot be committed.
18. Totals are read from the log, not from in-memory counters.
19. The UI consumes events and sends commands. It never mutates loop state.
20. Status is shown by glyph and style, never colour alone. Unknown cost is a dash, not zero.
21. Approval shows the change first. Anything but an explicit yes is no.

**Evaluation and learning**

22. A task is adopted only if it fails without the solution and passes with it.
23. Resolved needs both directions, and positive evidence. "No failures seen" is not success.
24. Infrastructure failures leave the denominator; too many of them block the verdict.
25. The improver cannot see or edit the grader.
26. Learned state is supplemental to an immutable base prompt, edited item by item, with evidence
    and rollback.
27. Caps leave traces.

## Mistakes not to repeat

Every one of these was in v1 while lint, types and 699 tests were green.

| Mistake | Lesson for v2 |
|---|---|
| Two response accumulators; tests covered the one production did not use (truncation guard dead) | one accumulator; test through a fake wire, never a fake completion |
| "No preview" meant "proceed", so CRLF files were edited with no approval | a permission pipeline fails closed; preview is display only |
| A string-prefix check decided a shell command was read-only | the boundary is an OS sandbox, not parsing |
| Each question started a new conversation | the conversation is the unit; a run is one user message |
| Nothing streamed, though the README said it did | prove streaming with a timing test |
| Checkpoints keyed by a counter that restarts | globally unique ids |
| Cached tokens billed twice; usage not requested on one protocol | keep raw provider usage; test cost against recorded responses |
| A project file could repoint a provider and receive the key | project config never redirects credentials without approval |
| Grader failures (collection error, fixture error) scored as solved | structured results; positive evidence only |
| Tests wrote into the real `~/.aiden` | data directory is injected; tests fail if it is the home directory |
| Docs described features that did not exist | a feature is "done" when an end-to-end check observes it |

## Constants worth re-using (then re-measuring)

| Constant | v1 value | Note |
|---|---|---|
| read cap | 16 KiB or 400 lines | with continuation hint |
| search cap | 200 hits or 16 KiB, file list first | |
| token estimate | 4 characters per token | prefer provider counts when present |
| compaction reserve / keep-recent | 16,384 / 20,000 tokens | keep-recent must scale down on small windows |
| max compactions per run | 3 | |
| shell timeout | 30 s default, 300 s max | too low for builds and benchmarks |
| turns / cost ceiling | 12 / $0.50 | tuned for short questions; would fail any benchmark |
| output tokens | 4,096 | same |

# Part 2: chapters

## Analysis 01: model/provider layer and transport

### What exists

| Module | Lines | Role |
|---|---|---|
| `aiden/providers/types.py` | 296 | IR: `Message`, parts, `ToolSpec`, `Usage`, `Cost`, `ModelInfo`, stream events, `Completion` |
| `transports/base.py` | 392 | HTTP, connect retry, SSE driving, accumulation, diagnostics |
| `transports/anthropic_messages.py` | 273 | Messages API |
| `transports/openai_completions.py` | 309 | Chat Completions and compatible servers |
| `transports/openai_responses.py` | 252 | Responses API |
| `catalog.py`, `registry.py` | 226, 108 | vendored JSON + TOML overrides; `provider/model[:level]` parsing |
| `auth.py` | 223 | key resolution, pi import |
| `errors.py`, `sse.py`, `capabilities.py` | 159, 116, 38 | classification, SSE framing, per-provider headers |
| `aiden/retry.py` | 98 | loop-level retry policy (unused) |
| `scripts/sync_catalog.py`, `smoke_providers.py` | 283, 105 | vendoring; live probe |
| `providers/data/` | 42 files, 792 KB | catalog snapshot of 2026-09-21 |

Catalog: 42 providers, 1508 models, 10 `api` values. 1201 models fall in the 3 implemented protocols.

```
loop ──> ProviderSuite.complete() ──> stream() ──> transport.stream()
                  │ re-accumulates                    │ build_request -> POST (retry connect only)
                  v                                   │ SSE -> translate() -> IR events
             Completion  <──────────────── Stop(reason, usage, cost, message, error_kind)
```

The 77 tests in `tests/providers/` and `tests/test_retry.py` pass offline.

### Learnings to carry forward

#### IR and streaming contract

| # | Mechanism and invariant | Failure it prevents | Pinned by |
|---|---|---|---|
| L1 | One provider-neutral IR. Parts are text, image, thinking (with signature and redacted flag), tool call, tool result. Loop, log and UI never see a wire shape. | provider logic leaking upward | `types.py:30-95` |
| L2 | A transport yields events only. Every stream ends with exactly one `Stop`. HTTP and network failures become `Stop(error)`, not exceptions. | a half-recorded run | `test_transports.py:474` |
| L3 | `Stop` carries a classified `error_kind` as a field. The consumer never string-matches the message again. | overflow that cannot be routed to compaction | `test_transports.py:703` |
| L4 | Retry only before the first token. After that a failure is terminal for the request. | duplicated text or tool calls | `base.py:191-227` |
| L5 | A tool call is `truncated` if its JSON does not parse to an object, or if it has no arguments and the stop is `max_tokens`. It is never executed, but still gets an error result, because every call needs one. Keep the raw argument string. | running half an edit; orphaned `tool_use` | `base.py:329-354`, `loop.py:205-212`, `test_transports.py:341,635` |
| L6 | A cap must leave a message. Empty text + `max_tokens` + reasoning tokens reads "output budget exhausted by reasoning (N reasoning tokens, no visible text)". | silent empty answers | `base.py:306-324`, `test_transports.py:618` |
| L7 | Emit and execute tool calls in call-index order. | non-deterministic transcripts, cold prompt cache | `base.py:330`, `test_loop.py:165` |

L5 and L6 hold in the transport state object and its tests, but not on the production path (defect D1).

#### SSE framing (only needed if you write your own HTTP client)

- Feed arbitrary chunk boundaries, including between `\r` and `\n`. Join multiple `data:` lines with `\n`. Strip exactly one leading space. Skip `:` comments (keep-alives). Flush an unterminated last event. Pass `[DONE]` through verbatim. Pinned by `test_sse.py:8-66`.
- Framing is not completion. The next adapter must require the protocol's terminal event (`message_stop`, `finish_reason`, `response.completed`/`incomplete`). pi-ai throws when it is missing.

#### Wire quirks

| Quirk | Detail | Where |
|---|---|---|
| Endpoint joining | Anthropic posts to `{base}/v1/messages`, so base must not end in `/v1`. OpenAI protocols post to `{base}/chat/completions` or `{base}/responses`. Strip trailing `/`. | `catalog.py:35`, `test_transports.py:132`, `test_catalog.py:42` |
| Command Code | Two base URLs: `claude-*` uses `.../provider` (Anthropic), everything else `.../provider/v1` (Chat). Wrong one is a 404. Its OpenAI surface rejects the developer role and `store`, and wants `max_tokens`. | `scripts/sync_catalog.py:46-48,166-199` |
| OpenCode session header | `opencode`, `opencode-go` refuse requests without `x-opencode-session`. Provider-level, not a model flag. It must be the stable conversation id (see D6). | `capabilities.py:16-22`, `test_transports.py:513,584` |
| Anthropic auth | `x-api-key` normally; `Authorization: Bearer` for OAuth tokens (`sk-ant-oat...`). `anthropic-version: 2023-06-01`. | `anthropic_messages.py:83-86`, `test_transports.py:116` |
| Anthropic tool results | They travel in a `user` turn; merge consecutive result carriers. Drop empty text blocks and empty messages. | `anthropic_messages.py:201-226` |
| Anthropic usage | `message_start` gives input and cache counts; `message_delta` gives cumulative output. `input_tokens` excludes cache reads and writes. | `anthropic_messages.py:133-184` |
| Developer role, max field, store | `supportsDeveloperRole`, `maxTokensField` (deepseek, opencode-go need `max_tokens`), `supportsStore`. | `openai_completions.py:82-102`, `test_transports.py:247,296` |
| Reasoning replay | Some providers reject history unless `reasoning_content` is replayed on assistant turns. Read deltas from `reasoning_content` or `reasoning`. | `openai_completions.py:155,247`, `test_transports.py:269` |
| Tool payload details | Replay the raw argument string, not a re-serialisation. Empty tool output is sent as `"(no output)"`. A missing schema becomes `{"type":"object","properties":{}}`. | `openai_completions.py:222,240` |
| Mid-stream errors | Errors also arrive inside a 200 stream (`event: error`, `{"error":...}`, `response.failed`). | `anthropic_messages.py:185`, `openai_completions.py:135`, `openai_responses.py:142` |
| Responses API | Items, not messages. System prompt goes in `instructions`. Correlate argument deltas by `output_index` to `call_id` (not the item `id`). `response.incomplete` with `max_output_tokens` means truncation. | `openai_responses.py:118-158` |
| Thinking levels | `off/minimal/low/medium/high/xhigh/max`. The model's `thinkingLevelMap` wins; `null` means unsupported. A `:suffix` counts only if it is a known level. | `registry.py:21`, `test_catalog.py:85` |
| Thinking budgets | 1024, 2048, 4096, 8192, 16384, 32768, clamped to `max_tokens - 1024`, omitted below 1024. Valid only for older Claude models (D7). | `anthropic_messages.py:41-48,111-116` |

#### Errors and retry

- Classify by status first, then by message. 401/403 auth; 429 rate limit (keep `retry-after`, seconds or HTTP date); overflow by pattern (compact, never resend the same bytes); other 400 bad request; 5xx or no status transport. Keep the body (8000 chars). `errors.py:104-140`.
- Actions: compact, retry (rate limit, transport), abort (auth, bad request). 3 attempts, backoff `min(2^n, 8)` s plus jitter, `retry-after` overrides. `retry.py:33-71`, `test_retry.py:18-57`. The policy is right; it is just not wired.
- Needed additions, all present in pi-ai: quota and billing 429s are **not** retryable (pi names OpenCode's `GoUsageLimitError`, `insufficient_quota`); cap server-requested delays (pi: 60 s); about 25 overflow patterns plus silent overflow (usage above the window with a normal stop).

#### Catalog, auth, constants

- Adding a model on a known protocol is data only. Record provenance in a manifest. Offer a drift check (`sync_catalog.py --check`).
- Command Code is derived from the pi extension's generated TypeScript by regex (65 models with real modalities and efforts, against 19 hand guesses, `docs/plan/providers.md` §9). Keep this as a catalog source; do not hand-maintain it.
- Key order: explicit argument, env var (fallback name `<PROVIDER>_API_KEY`), auth file. Never write another tool's auth file. A corrupt file reads as empty. Display `abcd...wxyz`, or `<redacted>` if 8 chars or fewer. `auth.py:105-166`, `test_auth.py`.
- Timeouts: connect 15 s, read 300 s, write 60 s, pool 15 s (`base.py:45`). No justification is recorded. `DEFAULT_MAX_TOKENS` 4096 exists because catalog maxima (65k to 384k) are a cost hazard; reasoning off by default because one model spent about 700 tokens to say "pong" (`config.py:80-90`).
- Python-only lessons, drop in a port: cached HTTP client bound to a dead event loop (`base.py:75-93`), `httpx` streaming response not being a context manager, macOS hidden `.pth` files.

### Usage, cost and timing captured per request

Captured per model response:

| Entry | Fields | Source |
|---|---|---|
| `assistant_message` | text, thinking, tool calls (id, name, parsed args), stop_reason | `loop.py:463-474` |
| `usage` | input, output, cache_read, cache_write, reasoning tokens, `cost_usd` (6 dp); skipped when all zero | `loop.py:476-483` |
| `diagnostic` | message, level | `loop.py:486-489` |
| every entry | id, parentId, UTC time of **writing**, schema version | `session.py:52-70` |
| `session` (once) | cwd, model ref, harness version, start time | `session.py:119-127` |
| `run_end` | stop reason, turns, tool calls, summed usage and cost, answer, error | `loop.py:275-286` |

`duration_ms` exists for tools only (`loop.py:559`).

| Trace viewer needs | Today | Note |
|---|---|---|
| request start, first token, end; TTFT; tokens/s | none | UTC start + monotonic durations |
| requested and served model, provider, api, per request | header only; served name parsed then discarded (`base.py:249`) | REPL `/model` switches mid-session |
| request parameters: max_tokens, thinking level, effective wire effort | none | |
| exact system prompt, tool specs, message list | hash of the **base** prompt only (`loop.py:137`) | required for replay and eval; store by content hash |
| raw response or event log | none | optional, size-capped, redacted |
| provider request id, response id, HTTP status, rate-limit headers | none | |
| every attempt: error kind, status, delay | none (retries are invisible) | |
| error and error_kind per request | only the final string in `run_end` | |
| raw arguments, truncated flag, thinking signature | dropped | needed to resume or fork |
| purpose of the call (turn, compaction, sub-agent) | a compaction `usage` entry looks like any other (`loop.py:373-381`) | |
| explicit link usage -> response -> tool calls | by line order only | one span id per request |
| raw provider usage + price snapshot | computed cost only | allows recomputation after a price or parsing bug |
| billed cost vs estimate, 1 h cache writes, price tier | none | |

Recommendation: one `model_request` record per attempt, written even when it fails, holding all of the above. Existing `cost_usd` values from OpenAI-protocol sessions are unreliable (D3, D4) and should not feed benchmarks.

### What a library gives, and what would be lost

pi-ai claims were read from the installed 1.10.0 build, which is also the latest on npm. AI SDK is `ai` 7.1.6. Rust: `genai` 0.7.7 stable (0.8.0-alpha.2), `rig-core` 0.47.2. "?" means I did not verify it.

| Capability | Aiden | pi-ai (TS) | AI SDK (TS) | Rust |
|---|---|---|---|---|
| Protocols | 3 | about 10 incl. Bedrock, Google, Mistral, Codex | provider packages | genai: native + OpenAI-compatible, many providers |
| Model catalog with prices | vendored from pi | built in, tiers and billed cost | no cost documented | genai: none documented; rig removed its cost helper |
| Normalised cache/reasoning usage | wrong for OpenAI | yes, plus 1 h writes | yes (`noCacheTokens`, cache read/write, reasoning) | rig: yes, but cache is **inside** input; genai: OpenAI-style mapping |
| Terminal-event enforcement | no | yes | ? | ? |
| Overflow detection | 9 patterns | large table + silent cases | none documented | ? |
| Retry | connect only | provider + message-pattern retry, delay cap, abort | `maxRetries` 2; `streamRetries` opt-in | genai: none documented; rig: ? |
| Anthropic cache + adaptive thinking | no | yes | yes (manual `cacheControl`) | rig: caching yes; genai: tool cache control, signed thinking kept |
| OpenAI-compatible quirk flags | 5 | about 20 (`thinkingFormat` x10) | headers, `includeUsage`, `transformRequestBody` | ? |
| OAuth refresh with locking | no | yes | token function only | ? |
| Cross-model history repair | no | yes (`transform-messages`) | ? | ? |
| OpenCode session header | yes | yes | write it yourself | write it yourself |
| Timing | none | `durationMs`, `responseId`, `responseModel`, `rawStopReason`, telemetry spans, `onPayload`/`onResponse`; no TTFT seen | per step `responseTimeMs`, `timeToFirstOutputMs`, raw chunks, request/response | ? |

**Lost or still ours if pi-ai is adopted**

- L5 as a harness rule, L6 (no such message found in pi-ai), L7, and persisting the request snapshot.
- Command Code catalog derivation (pi-ai has no built-in entry), unless the pi extension is used directly.
- TTFT and per-attempt records. Wrap the stream to measure them; whether retry attempts are observable from outside is unverified.
- Dependency risk: pi-ai moves fast and pulls the official Anthropic, OpenAI, Google and AWS SDKs. Pin it and keep our own IR at the boundary.
- The v1 reason to avoid SDKs ("compat flags and proxies fight SDKs", `providers.md` §1) does not hold up: pi-ai implements these flags **on top of** the official SDKs.

**AI SDK:** good usage and timing surface, but cost, catalog, overflow handling and most gateway quirks become our work again. **Rust:** every row in "Wire quirks" plus the catalog and cost maths would be ours to port or rebuild. `rig` usage semantics also changed between recent releases (its MIGRATING.md), so pin and test.

### Keep / port / redesign / deprecate

| Module | Verdict | Reason |
|---|---|---|
| IR (`types.py`) | port, extend | add ordered content blocks, per-block signatures, request/response metadata |
| `transports/base.py` rules (L2 to L7) | keep as tests | the valuable part; the code itself goes |
| `anthropic_messages.py` | deprecate (library) or redesign | no caching, no adaptive thinking, signature lost |
| `openai_completions.py` | deprecate (library) or redesign | usage wrong or missing, most compat ignored |
| `openai_responses.py` | deprecate (library) or redesign | reasoning not requested or replayed |
| `ProviderSuite.complete()` | delete | second accumulator, source of D1; accumulate once and stream |
| `sse.py` | deprecate (library); port tests if own HTTP | |
| `errors.py` | port, replace pattern table with pi's | |
| `retry.py` | redesign | merge with transport retry into one place that records attempts |
| `catalog.py`, data | redesign | use the library catalog; keep overrides with field-level merge and a trust rule |
| `sync_catalog.py` | port the Command Code part only | |
| `auth.py` | redesign | OS keychain for a desktop app; keep precedence, redaction, pi import |
| `registry.py` | port the `:level` parsing | the rest is thin |
| `capabilities.py` | port the knowledge | 38 lines |
| `smoke_providers.py`, `smoke_tools.py` | port | opt-in live checks are the only thing that found the v1 quirks |
| Fixtures (`tests/fixtures/*.sse`) | port, replace with real recordings | they are tiny hand-shaped samples |

### Defects and gaps

"Probed" means reproduced offline with stubbed responses and no real credentials.

| # | Sev | Defect | Evidence |
|---|---|---|---|
| D1 | high | `complete()` never sets `truncated` or `diagnostic`, and puts the truncation note in `error`. Truncated calls run with `{}`; parseable calls at `max_tokens` run as normal. The loop test sets the flag by hand. Probed. | `providers/__init__.py:181-205`, `test_loop.py:200` |
| D2 | high | Thinking signature is never carried out of the stream, so replayed thinking blocks are unsigned. Anthropic requires complete, unmodified blocks in tool loops, so thinking + tools on Claude should fail on turn 2 (inference, not run live). `redacted_thinking` blocks are ignored; multiple blocks are merged. Probed (signature). | `__init__.py:169-187`, `anthropic_messages.py:139-160`, [docs](https://platform.claude.com/docs/en/build-with-claude/thinking) |
| D3 | high | OpenAI protocols: `input_tokens` includes cached tokens and they are added again as `cache_read`. 1000 prompt / 900 cached at $1 and $0.10 computes $1090e-6; correct is $190e-6. Probed. | `openai_completions.py:295-297`, `openai_responses.py:239-241`, `types.py:156-162` |
| D4 | high | No `stream_options.include_usage`, so compliant servers report no usage: zero cost, and the cost ceiling never trips. Some gateways send it anyway. | `openai_completions.py:90-116`, [OpenAI](https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events/) |
| D5 | high | A stream that ends early is reported as `end_turn` with no error. Probed. | `base.py:167-189` |
| D6 | high | The loop passes no session id, so OpenCode gets a new random id on **every request**. `providers.md` §9.2 says the real id would be passed. | `loop.py:317-324`, `base.py:142-143` |
| D7 | high | No adaptive thinking: models flagged `forceAdaptiveThinking` (70 entries) get `budget_tokens`, which Claude 4.7+ rejects with 400. Probed (payload). | `anthropic_messages.py:111-116`, [docs](https://platform.claude.com/docs/en/build-with-claude/extended-thinking) |
| D8 | high | No `cache_control` anywhere, so direct Anthropic never caches. Loop comments assume a warm cache. | grep; [docs](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) |
| D9 | high | `./providers.toml` in the process directory can redefine `anthropic` models with another `baseUrl`; the env key is then sent there. | `catalog.py:197-206` |
| D10 | med | No token streaming: the loop awaits `complete()` and emits the whole text as one delta. | `loop.py:172-173,458-461` |
| D11 | med | `retry.py` is imported only by its test. Mid-stream rate limits and 5xx end the run. Its docstring says they are handled. | `retry.py:9-11`, grep |
| D12 | med | Missing credential or unknown protocol **raises** out of `stream()`, and `run_end` then records `end_turn`. Probed (raise). | `__init__.py:142-143`, `loop.py:81,267-286` |
| D13 | med | `/model p/m:high` and `--model p/m:high` in the TUI: the suffix is validated, stored, then rejected by `catalog.resolve`. `providers.md` §11 shows it working with `suite.resolve`. Probed (resolve). | `tui/repl.py:309,230-240`, `catalog.py:108-118` |
| D14 | med | Override precedence is reversed: `AIDEN_PROVIDERS_FILE` is lowest, home beats it. A provider-level `baseUrl` override without a `models` list is silently ignored. A model override replaces the whole entry. Probed. | `catalog.py:96-99,161-194,197-206` |
| D15 | med | Overflow misses real messages (`maximum prompt length is N` from xAI, `request_too_large` 413) and `insufficient credits` is retried as a rate limit. Probed. | `errors.py:20-38,135-143` |
| D16 | med | `thinkingFormat` (503 entries) is documented in the docstring but not implemented; `supportsReasoningEffort`, `cacheControlFormat`, `supportsUsageInStreaming`, `allowEmptySignature`, `supportsTemperature`, session affinity are ignored. | `openai_completions.py:14,118-121` |
| D17 | med | `off` is never sent, even when the map says `"none"`, so reasoning models keep their default. `providers.md` §9.5 describes a mapping that does not run. Probed. | `openai_responses.py:92`, `openai_completions.py:118` |
| D18 | med | Responses: no `reasoning.summary`, no `include: ["reasoning.encrypted_content"]`, thinking dropped from input. With `store:false`, reasoning is lost between tool turns. | `openai_responses.py:64-95,187-201` |
| D19 | med | A local server with no key fails: the documented Ollama example still needs `LOCAL_LLAMA_API_KEY`. `providers.toml` has no key field. | `auth.py:146-153`, `__init__.py:142` |
| D20 | low | `retry-after` is obeyed without a cap. | `base.py:229-233` |
| D21 | low | OAuth expiry is never checked at request time and there is no refresh (the "refresh hook" in `providers.md` §5 does not exist). `import pi` copies `!command` and `$ENV` values as literal keys. | `auth.py:60-62,208-209` |
| D22 | low | `ToolCallStart` resets accumulated arguments; a server that repeats the tool name per delta would lose them (inference, not observed). | `openai_completions.py:171-172`, `base.py:267-272` |
| D23 | low | Unparseable SSE data is skipped silently. | `anthropic_messages.py:125-128`, `openai_completions.py:130-133` |
| D24 | low | Doc drift: 1470 models (now 1508); "pydantic models" (no such dependency); `ToolCallEnd`, `Error` events and `ToolSpec.strict` do not exist; `UsageEvent` is never emitted. | `providers.md` §1,§4; `types.py:101-107,250` |
| D25 | low | The committed catalog manifest contains absolute local paths including a username. | `aiden/providers/data/.manifest.json` |
| D26 | low | The session writer's comment promises fsync per entry; it only flushes. Affects trace durability on power loss. | `session.py:161-163` |


_Full chapter, with its own summary and open questions: [01-providers-transport.md](analysis/01-providers-transport.md)._

## Agent loop, tool plane and safety gates: learnings and verdicts

### What exists

| Module | Lines | Role |
|---|---|---|
| `aiden/loop.py` | 706 | turn state machine, gate, compaction trigger, logging |
| `aiden/tools/__init__.py`, `types.py`, `output.py` | 105, 169, 110 | registry, dispatch, result type, read-state, path confinement, capping/spill |
| `tools/read.py`, `grep.py`, `glob.py` | 140, 334, 95 | read-only tools |
| `tools/edit.py`, `write.py`, `policy.py` | 291, 156, 124 | mutating tools and path policy |
| `tools/bash.py`, `command_policy.py` | 250, 254 | shell and its allowlist |
| `tools/webfetch.py`, `net_policy.py`, `aiden/htmltext.py` | 220, 129, 332 | fetch, SSRF rules, HTML to markdown |
| `aiden/approval.py`, `checkpoint.py`, `diffutil.py` | 121, 227, 75 | approver protocol, pre-image snapshots, diffs |
| `aiden/context/compact.py`, `estimate.py` | 223, 81 | summarise-the-prefix compaction |
| `aiden/prompts.py`, `prompts/system.md`, `config.py` | 38, 66, 138 | immutable prompt, constants |

```
question -> [maybe compact] -> provider.complete(messages, 7 tool schemas)
              | error: overflow -> compact, resend        | other -> stop
              | no tool calls -> answer, stop
              v
   for each call, sequentially:
     truncated? -> error result
     mutating?  -> checkpoint.begin(turn)
     gated?     -> approval_required? -> preview -> path policy -> approver -> capture pre-image
     execute -> ToolResult -> event + log entry
   append assistant + tool messages -> maybe wrap-up notice -> cost check -> next turn
finally: log run_end
```

### Learnings to carry forward

#### Loop

| Mechanism and invariant | Failure it prevents | Constants / pins | Edge cases |
|---|---|---|---|
| Every tool call gets exactly one result, including refused, declined and truncated ones | orphaned `tool_use`, which providers reject on the next request | `loop.py:205-230`; `tests/test_loop.py:189` | the first implementation dropped truncated calls (`docs/plan/v0.1-minimal-harness.md` §5) |
| If the response hit the output limit, do not execute its calls | running half-streamed arguments | `test_loop.py:189` (fake only) | must be tested through the real accumulator; see D4 |
| Turn and cost ceilings live inside the loop, which reports and stops | runaway spend; an outside killer leaves no report | `MAX_TURNS=12`, `MAX_RUN_COST_USD=0.50` (`config.py:97,107`); `test_loop.py:234,256` | cost is checked only after a tool turn |
| Wrap-up notice when `remaining <= max(1, min(3, max_turns // 2))` | agents re-verify until the ceiling and return nothing | `loop.py:242`; `test_loop.py:389,431,456` | an uncapped threshold fired on turn 1 of short runs and suppressed exploration; the notice is logged |
| An interrupted run is logged `aborted` | replay showing a cancelled run as complete | `loop.py:267`; `test_loop.py:472,492` | other exceptions still log `end_turn` (D10) |
| Results emitted in call order, execution sequential | non-deterministic transcript, cold prompt cache | `test_loop.py:165` | |
| Unknown tool, non-object arguments and tool exceptions become error results | one bad call killing the run | `tools/__init__.py:60-84`; `test_tools.py:68,75,81` | no JSON-schema validation happens, despite the "schema" step in the docstring |
| The loop emits typed events and never prints | UI rewrite later | `aiden/events.py`; `test_loop.py:117` | approval is a separate awaitable port, which suits a desktop app |

#### Tool contract and budgets

- **Result = `{output, is_error, truncated, hint, meta}`**; the model sees `output + hint` (`types.py:29`). A desktop trace needs all five stored.
- **Empty output is an explicit sentence** ("no matches ... ran successfully"). A blank string reads as failure (`test_tools.py:213,274`).
- **Byte budget as well as count budget.** 16 KB / 400 lines for read, 200 hits + 16 KB for grep, 500 paths for glob (`config.py:109-120`). One context-free search measured about 90k tokens (`docs/research/02-tooling-efficiency.md` §3).
- **Cut on line boundaries; cut inside a single oversized line.** The "keep at least one line" fallback once returned a whole minified file (`test_tools.py:365,379`).
- **Cheap default, expensive opt-in:** grep returns `path:count` unless content or context is asked for (`test_tools.py:198,221`).
- **ripgrep exit 1 means "no matches".** Exclusion globs must be `!**/dir/**`; unanchored globs are ignored for absolute roots. Return cwd-relative paths so they can be passed back to `read` (`test_tools.py:350,357`).
- **Spill past 4x the budget** and put the path in the hint. The idea is right; here the path is unreadable by `read` (D12). Keep spill files inside a root that the read tool accepts.

#### Filesystem tools

- **Read-before-edit plus stale-view rejection by content hash** (SHA-256, 16 hex chars), not mtime. `edit` requires a read; `write` requires one for existing files (`test_write_tools.py:83,92,233`). Update the hash after your own write so a second edit works (`:71`). Make the read record know which range was seen (D13).
- **Exact-string replace with unique match** is primary; on multiple matches, list the line numbers; on no match, show the closest region (`:103,126`). Evidence: generated unified diffs applied on 48.7% of attempts (`docs/research/02-tooling-efficiency.md` §4).
- **Parse gate after apply** (`.py`, `.json`): keep the broken file and return the error, so the model can fix it (`:195,256,262`).
- **Whole-file overwrite cap of 200 lines**: a limit on what a human can review (`write.py:23`; `:246`).
- **Do not ask about a doomed change** (`test_write_gate.py:206,223`). Keep the behaviour, but never derive permission from it: validation must return an explicit `refused(reason)`, not "no preview".
- **Edit on bytes or fail.** Never decode with replacement characters and write back.

#### Shell

- **Bounds:** 30 s default, 300 s max, kill the whole process group; stdin closed; `GIT_PAGER`/`PAGER=cat`; stderr merged; exit code in the output (`bash.py:121-205`; `test_bash_tool.py:80,93,104,115,124`).
- **Head + tail elision** (120 + 80 lines) because the result is usually at the end. Apply the byte budget to head and tail separately (D11).
- **Say when undo is impossible.** The approval prompt states that shell effects have no checkpoint (`test_bash_tool.py:180`).
- **Policy lessons, all found by running it** (`docs/plan/v0.2b-bash.md` §5): a prefix cannot express "unless a later flag", so rules carry `deny_tokens`; `--flag=value` must match `--flag`; a global `-r`/`-f` deny list makes a gate that cries wolf; a path check applied to the shell refused every command with "path is empty".
- **The main lesson from this analysis:** a prefix allowlist over a string handed to `/bin/sh` cannot prove anything. v2 should parse to argv and execute without a shell for the unattended path (no expansion, no redirects), allow flags rather than deny them, confine path arguments, and put real isolation in an OS sandbox.
- **Good test corpus to port:** `tests/test_command_policy.py:42-133`, plus every bypass in D2.

#### Network

- **Order:** scheme, host name, resolve, inspect every resolved address, all before any request (`net_policy.py:60-129`; `test_webfetch.py:34,52,62,70,309`). Unresolvable is not a refusal (`:75`).
- **Ask by default; allowlist by host and subdomain**, and reject lookalikes (`:81-90`). The prompt shows the full URL because a query string can exfiltrate (`:343`).
- **Bounds:** 2 MB read stop (reported), 15 s timeout, text content types only, per-run URL cache (`webfetch.py:35-44,122`; `test_webfetch.py:240,282,293`).
- **HTML extraction, learned on real pages** (`aiden/htmltext.py`; `docs/plan/v0.2c-webfetch.md` §4): drop script/style/nav/aside/header/footer/form; docs sites put the article in a plain `div`; score regions as `text - 3 x link_text`, with class/id hints as tie-breakers; among candidates within 90% of the best take the smallest; minimum 400 chars; never strip leading whitespace inside `pre`; decode entities in `<title>` separately. Tests `:117-182`.

#### Approval and checkpoints

- **Deny by default when nobody can be asked**; an opt-in records `decided_by=flag` or `eval` so the log does not imply consent (`approval.py:50-121`; `test_write_gate.py:120,460`).
- **Show the change before the question**; anything that is not an explicit yes is a no; a refusal carries the reason and tells the model not to retry (`test_write_gate.py:135,172,188`).
- **Every decision is logged**, approvals and declines (`:272,292,476`).
- **Gate on effects, not on "mutating".** A fetch changes nothing locally and still needs the gate (`tools/__init__.py:43-52`).
- **Snapshot pre-images, not git commits:** covers untracked files, leaves the index alone; one checkpoint per turn; files absent before are deleted on undo; emptied parent directories are removed, never the root; refuse manifest paths that escape the project (`checkpoint.py`; `tests/test_checkpoint.py:36,48,103,149,178`).
- **Approver must be async** (nested event loops broke the first TUI launch).

#### Context compaction

- **Check before every request**: compact if `estimate > window - 16384`; keep about 20,000 recent tokens; at most 3 per run; summary capped at 1,500 tokens (`config.py:127-132`, `compact.py:42`). Unknown window means never (`test_compaction.py:77,82`).
- **Estimate:** `ceil(chars / 4) + 4 per message`; round up.
- **Never cut between a call and its result**: move the boundary back past tool messages (`compact.py:98`; `test_compaction.py:104`).
- **If the whole context is under the keep target but over the window budget, force a cut**, or compaction is a permanent no-op (`:116`).
- **Decline if it would not shrink**: prefix at or below 1,500 tokens, or `after >= before`; log the decline (`loop.py:351,383`).
- **Fixed summary headings** (Goal, Constraints, Progress, Key decisions, Next steps, Files touched); pass the previous summary forward; inject as a `user` message, not a fabricated assistant turn.
- **Summariser gets no tools; its cost joins the run total** (`:293`). On failure use a note that says it is mechanical (`:147,401`).
- **Log it and show it on replay** (`:272,407`): it is the one point where model context and transcript diverge.
- **Recover once from a provider overflow** using a classified error field, not message text (`loop.py:179`; `:307,329`).

#### Prompt and constants

- Immutable versioned base prompt, content hash on the session, learned material appended after it (`prompts.py`). Store the hash and text of the **assembled** prompt (D16).
- Put each constant in one file with its source. The env-override pattern is useful; v2 should validate it rather than crash at import.
- Prompt rules that earned their place (`prompts/system.md`): locate, then search, then read a region; do not re-verify; state the reason alongside a change; do not repeat a declined change.

#### Reference: exact behaviour as built

Tool surface (schemas in each `aiden/tools/*.py`):

| Tool | Arguments (* required) | Gated | Checkpoint |
|---|---|---|---|
| `read` | `path*`, `offset` (1-based), `limit` (400) | no | no |
| `grep` | `pattern*`, `path`, `mode` = `files-first` \| `content`, `context` (0), `max_results` (200) | no | no |
| `glob` | `pattern*` (relative, no `..`), `max_paths` (500) | no | no |
| `edit` | `path*`, `old_string*`, `new_string*`, `replace_all` | every call | pre-image |
| `write` | `path*`, `content*` | every call | pre-image |
| `bash` | `command*`, `timeout` (30, clamped 1-300), `description` | unless "read-only" | none possible |
| `web_fetch` | `url*`, `reason` | unless host allowlisted | no |

The gate, in order (`loop.py:589-700`). Step 3 is the defect in D1.

```
1 name not gated                          -> execute
2 tool says no approval needed (bash, web_fetch) -> execute
3 preview(args) is None                   -> execute        # tool will "refuse on its own"
4 args have "path": write policy denies   -> error result
5 emit ApprovalRequested(diff, target, sensitive, reason); await approver
6 log approval {call_id, name, path, approved, decided_by, note, diff_lines}
7 approved: capture pre-image of path, execute
  declined: error result "... was declined and NOT run: <note>. Do not retry the same change."
```

Path confinement, used by all file tools (`types.py:143`): reject empty; join relative to cwd; resolve symlinks and `..`; require the result to be under the resolved cwd. Tests cover `..`, absolute paths and symlink escape (`test_tools.py:147-159`). Binary means a NUL byte in the first 8 KiB.

Write policy (`policy.py:80-116`): confinement, then on the cwd-relative path: user allow globs (win outright), then never (`.git`, `.git/**`), then sensitive (`.env`, `.env.*`, `*.pem`, `*.key`, `.aiden/**`; allowed but flagged), else allow. v2 order: confine, never, allow, sensitive.

Command check (`command_policy.py:158-175`), all conditions required:

1. non-empty, and no metacharacter: newline, or any of ``; && || | ` $( > >> < << &``
2. splits with POSIX shell-word rules (unbalanced quotes fail)
3. no token in `-delete -exec -execdir -ok`
4. some rule's word prefix matches and none of its `deny_tokens` appears (`token == d` or starts with `d=`)

Rules: `ls cat head tail wc file stat tree grep rg fd`, `find`, `git status|diff|log|show|branch|remote|blame|ls-files|rev-parse|describe`, `pytest --collect-only`, `uv run pytest --collect-only`, `python -m py_compile`.

Address check (`net_policy.py:113-129`): refuse the two metadata addresses, loopback, link-local, private, reserved, multicast, unspecified. v2 should invert this to "only globally routable".

Cut selection (`compact.py:59-115`):

```
target = min(20000, window - 16384)          # floor 1
walk newest -> oldest, summing estimates, until sum >= target; cut = that index
while cut > 0 and messages[cut] is a tool result: cut -= 1
if cut == 0 and len > 1 and estimate(all) > target:
    cut = 1; while cut < len-1 and messages[cut] is a tool result: cut += 1
new = [user: "<context summary>...</context summary>"] + messages[cut:]
```

Checkpoint layout: `<root>/<session>/turn-<n>/manifest.json` = `{turn, created_at, files: {relpath: {backup, sha256, existed}}}` plus `files/<0001-name>`; keep 20.

Session entry types the loop writes: `user_message {text, system_prompt_hash}`, `assistant_message {text, thinking, tool_calls, stop_reason}`, `usage`, `approval`, `tool_result {call_id, name, is_error, truncated, duration_ms, output, skipped?}`, `diagnostic`, `compaction`, `run_end {stop_reason, turns, tool_calls, usage, cost_usd, answer, error}`. Stop reasons the loop adds: `cost_limit`, `max_turns`, `aborted`, `error`.

Constants and the basis given for them:

| Constant | Value | Stated basis |
|---|---|---|
| read bytes / lines | 16,384 / 400 | about 2.5x tighter than pi's 50 KB / 2,000 (`config.py:109`) |
| grep hits / bytes, glob paths | 200 / 16,384 / 500 | one unbounded search about 90k tokens |
| chars per token / reserve / keep recent | 4 / 16,384 / 20,000 | pi and opencode defaults (`config.py:125`) |
| max turns / nudge / cost ceiling | 12 / 3 / $0.50 | measured: agents had the answer by turn 5 and kept verifying |
| max output tokens / thinking | 4,096 / off | cost hazard of catalog maxima; reasoning can consume the whole budget |
| bash timeout, head/tail | 30 and 300 s, 120/80 | tail is usually the answer |
| fetch timeout / size | 15 s / 2 MB | hang and oversized-response protection |
| overwrite cap, similarity floor, checkpoints kept | 200, 0.80 (unused), 20 | reviewability; none; none |

### General core vs coding-specific

| Piece | Class | v2 home |
|---|---|---|
| Turn loop, ceilings, nudge, call/result pairing | general | core |
| Tool contract, registry, dispatch, capping, spill | general | core (registry becomes dynamic) |
| Permission engine: decisions, approver port, audit log | general | core |
| Events and trace log | general | core |
| Compaction and estimator | general | core; summary template overridable |
| Provider port, retry, limits, config | general | core |
| `read` `grep` `glob` `edit` `write`, read-state, parse gate, path policy, diffs | filesystem/coding | built-in "workspace" extension |
| Checkpoints | workspace | same extension, hooked on pre-write |
| `bash` and command rules (git, pytest, py_compile entries) | coding | "shell" extension; git/pytest rules as rule packs |
| `web_fetch`, `htmltext`, SSRF rules | general capability, not core | "web" extension; the address guard can be a core network service that extensions must use |
| `system.md` persona | coding | a "coding" profile or skill over a neutral base prompt |

Coding assumptions currently inside the core: `MUTATING_TOOLS`/`GATED_TOOLS` computed at import (`tools/__init__.py:43-52`); the loop reading `path`/`command`/`url` argument names (`loop.py:620-636`); `ToolContext` carrying write, command and fetch policies plus an HTTP client; verbs keyed by tool name (`tui/approval_ui.py`); `LoopResult` assuming one question.

What the core needs for extensions, none of which exists: registration at run time; each tool declaring **effects** (`fs.read`, `fs.write`, `exec`, `net`) and **targets**; a `validate -> Refused | Plan(preview, targets)` step; hooks around tool execution, request building and compaction, where a hook can only tighten a decision; prompt fragments; SKILL.md discovery with metadata-only injection (planned in `docs/architecture/aiden-architecture.md`, not built).

### Keep / port / redesign / deprecate

| Module | Verdict | Reason |
|---|---|---|
| `loop.py` | **redesign** | keep the invariants; needs message history, streaming, hooks, effect-based gate, cancellation |
| `tools/__init__.py`, `types.py` | **redesign** | static registry and name-based sets block extensions |
| `tools/output.py` | port | sound; make hints tool-neutral |
| `tools/read.py` | port | add sensitive-path policy and ranged read-state |
| `tools/grep.py`, `glob.py` | port | keep modes and budgets; one engine, not two that disagree |
| `tools/edit.py`, `write.py` | port | keep the guards; byte-safe, explicit refusals |
| `tools/policy.py` | **redesign** | canonical-path matching; deny evaluated first |
| `tools/command_policy.py` | **redesign** | string-prefix proof over a shell is unsound |
| `tools/bash.py` | port | bounds are good; add streaming, async, cancel, sandbox hook |
| `tools/net_policy.py` | port | add per-hop checks and address pinning |
| `tools/webfetch.py` | port | as extension |
| `htmltext.py` | port or replace | use a maintained readability library if the new stack has one; keep the tests |
| `approval.py` | port | protocol is good; add scopes (once, session, always) |
| `checkpoint.py` | **redesign** | identity by monotonic id or call id, not turn number |
| `diffutil.py` | replace | trivial in any stack |
| `context/` | port | fix D8 and D9; make the summary a trace object |
| `prompts.py`, `system.md` | redesign | layered assembly; neutral base; project instruction files |
| `config.py` | port | keep provenance; runtime settings object |
| `aiden/retry.py` | **deprecate** | only its tests call it |

### Defects and gaps

#### Safety (fix in the v2 design; do not port)

| # | Defect | Evidence |
|---|---|---|
| D1 | **Gate fails open.** `edit`/`write` previews read with universal newlines while the read hash is over raw bytes, so CRLF files look stale; non-UTF-8 raises and `preview_of` swallows it. Both yield `None`, which skips approval. Reproduced under `DenyAll`: CRLF edit and overwrite, latin-1 edit and overwrite, zero approval events. The latin-1 edit also turned an untouched byte into U+FFFD | `loop.py:616`; `edit.py:103,140,188`; `write.py:70`; `types.py:137` |
| D2 | **Unattended write or code execution through `bash`.** Reproduced: `cat a 1>b`, `ls ->b` (redirect regex exempts a preceding digit or `-`); `ls \" >b \"` (quote stripping ignores backslashes); `find . -name a -delete$Z` (expansion after checking); `rg --pre ./x.sh`; `pytest --collect-only` imports repo test modules; `--junit-xml=` writes; `python -m py_compile` ran a local `py_compile.py`; `git branch newbranch`. `DenyAll` did not stop the redirect | `command_policy.py:96-137,205-224` |
| D2b | Classified as unattended, not executed: `fd -x`/`--exec`, `find -fprint`/`-fls`/`-okdir` (GNU for the `-f` forms), `tree -o`, `git branch -f`/`-Df`, `git remote set-head`. `uv run pytest --collect-only` also goes through `uv run`, which by default may sync the environment (inference) | same |
| D3 | **Unattended reads anywhere.** `cat ~/.aiden/auth.json`, `cat $HOME/.ssh/id_rsa`, `grep -r key /etc`, `git diff --no-index` are all "read-only". `read` confines to cwd; `bash` does not. `read .env` inside cwd is also unattended. Contents go to the provider and the session log | `command_policy.py:98-126`; `read.py:55` |
| D5 | **Path policy bypass.** `.GIT/hooks/pre-commit` allowed and written into the real `.git` on this case-insensitive volume; `sub/.git/config` allowed; `config/.env` and `.ENV` not flagged sensitive. `AIDEN_WRITE_ALLOW=*` permits `.git/config`, because allow is checked before never, against "deny beats allow" (`AGENTS.md:70`) | `policy.py:30-43,94-105` |
| D6 | **SSRF via redirect.** Only the first URL is checked; the client follows redirects. An allowlisted host redirecting to `127.0.0.1` returned the internal body with no prompt (mock transport, same client option). Allowed addresses: `100.64.0.0/10`, `100.100.100.200`, `fec0::1`. Resolution is repeated by the HTTP client, so DNS rebinding is possible, and environment proxies would bypass the check (both inference) | `webfetch.py:135`; `net_policy.py:60-129` |
| D7 | The 40-line approval prompt can be answered `y` with the rest unseen, and the full diff is never logged (only `diff_lines`), although the prompt points to `aiden sessions show --tools`. The TUI cell says "(d to review)" but `d` at the prompt is a refusal. Diff and command text are printed unsanitised, so terminal escapes can disguise them (inference) | `approval_ui.py:105-122`; `tui/render.py:265`; `loop.py:668` |

#### Correctness

| # | Defect | Evidence |
|---|---|---|
| D4 | `ProviderSuite.complete` rebuilds completions without `truncated`, `diagnostic` or `thinking_signature`; the accumulator that sets them is never called. Reproduced: `max_tokens` with partial JSON gave `truncated=False`, `arguments={}`, and a complete call in the same response would run; a truncated text answer ended `ok=True` with no diagnostic. Missing signatures would likely break Anthropic tool turns with thinking on (inference; provider area) | `providers/__init__.py:156-214`; unused `transports/base.py:326` |
| D8 | A summariser that fails as a stream error (not an exception) returns empty text, so the prefix is replaced by the mechanical placeholder; partial error text would be accepted as a summary. `stop_reason` is never checked. Summariser input is also unbounded. Reproduced | `loop.py:363-381`; `compact.py:211` |
| D9 | The model is told false information: "the N most recent messages are kept", where N is the number **removed**. The log field `first_kept_entry_id` is a list index, not an entry id | `compact.py:187`; `loop.py:415` |
| D10 | A malformed URL (`http://[`) raises out of `approval_required`, crashing the run; `run_end` records `stop_reason="end_turn"` and an empty error. Reproduced. The same handling applies to any non-cancel exception | `webfetch.py:80-89`; `loop.py:612,269-280` |
| D11 | Shell elision: the 16 KB cap is applied to the joined head+tail, so long lines lose the **tail** while the hint says it was shown. 80-199 lines over budget are head-only with the same hint. Reproduced. Middle lines are unrecoverable below 64 KB | `bash.py:212-250` |
| D12 | Spill files live outside cwd, so `read` refuses the advertised path. Reproduced. Hints from bash/grep/fetch say "Call read again with offset=N". Paged read reports "lines 401-562 of 400" | `read.py:55`; `output.py:73-77` |
| D13 | Reading one line records the whole file's hash, so `write` may overwrite up to 200 unseen lines (reproduced). Compaction does not invalidate read-state (inference) | `read.py`; `write.py:100-115` |
| D14 | **Checkpoint loss.** Turn numbers restart per question while the store is per session. Question 2 turn 1 overwrites question 1's manifest; `latest()` picks the highest turn, not the newest; restore does not consume the checkpoint, so repeated `/undo` sticks; a read-only `bash` call creates an empty checkpoint that overwrote a real one; declined edits also create empty manifests. All but the last reproduced. Restore ignores the stored hash and overwrites later manual changes | `checkpoint.py:148-231`; `loop.py:216`; `tui/repl.py:363` |
| D15 | Whitespace-tolerant edit applies the first of several matches without reporting ambiguity, drops the trailing newline (produced `y = 9if b:`) and does not re-indent. `"replace_all": "false"` is truthy. Both reproduced. `SIMILARITY_FLOOR` is unused | `edit.py:32,74,121-140,241` |
| D16 | With `--system-prompt`, the log still records the base prompt hash | `loop.py:137,141` |
| D17 | A refused URL still raises an approval prompt (and under `DenyAll` the model is told "declined", not why), against the docstring | `webfetch.py:84-117` |
| D18 | `grep` with ripgrep skips hidden files, so `.github` is missed despite the comment (reproduced); the Python fallback searches them and follows symlinked files out of the tree (reproduced) | `grep.py:30-50,182,271` |

#### Gaps and drift

- **No conversation.** `run_loop` takes one question and no history. `--resume` replays visually and seeds nothing (`tui/repl.py:148`).
- **No streaming**, although `docs/plan/v0.1-minimal-harness.md:156` says token-by-token.
- **Blocking tools inside the async loop** (`loop.py:526`): a long command freezes the UI and cannot be cancelled. Ctrl-C probably leaves the child running, because it has its own process group (inference). `communicate()` buffers all output in memory.
- **No project instruction files** (`AGENTS.md`/`CLAUDE.md`) are loaded into the prompt; the prompt still says "answering questions about a local repository".
- **Defaults are sized for Q&A**: 12 turns, 4,096 output tokens. A larger `write` would truncate and, given D4, surface as "content must be a string".
- **Estimator omits tool schemas** (about 1,180 tokens by the same 4-char rule).
- **Claimed, not implemented:** user command rules "via config" and rule validation "at load time" (`docs/plan/v0.2b-bash.md:49,53`; `load_rules`/`validate` are called only by tests); the log recording exit code and checkpoint status (`:103`; `ToolResult.meta` is never logged); "approved paths are not re-asked" (`approval_ui.py:40`; the set is never read); `auto_approve_sensitive` is never enabled.
- **Dead code:** `aiden/retry.py` (mid-stream errors are not "handled here"), `GREP_DEFAULT_MODE`, `ensure_dirs` outside tests.
- **`--allow-writes` also approves every shell command and fetch**; eval runs use `AllowAll` with the host environment and credentials (`eval/runner.py:76`, `bash.py:198`). A worktree is not a sandbox.
- **Test blind spot:** fakes replace `ProviderSuite.complete`, and no test uses CRLF or non-UTF-8 files, redirects, or two questions with one checkpoint store.


_Full chapter, with its own summary and open questions: [02-loop-tools-safety.md](analysis/02-loop-tools-safety.md)._

## Sessions, events and presentation

### What exists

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

### Gap analysis: transcript versus a replayable trace page

#### What is recorded today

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

#### Gap table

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

#### Can a session be replayed deterministically?

| Level | Meaning | Today |
|---|---|---|
| L0 visual | Same screen as live | **No.** Replay drops turn markers, approvals and usage (`aiden/tui/replay.py:52-135`); no timing |
| L1 request reconstruction | Rebuild the exact bytes of every model call | **No.** System prompt, tool schemas, parameters, model switches missing |
| L2 cassette re-execution | Re-run the loop with recorded model and tool responses | **No.** No request identity to match on; raw arguments, signatures, errors and retries missing |
| L3 live re-run | Same outputs from the model again | Never guaranteed with an LLM; do not promise it |

L0 to L2 are achievable if the v2 log stores requests and responses verbatim. What exists is a readable transcript with per-call token counts.

### Learnings to carry forward

#### Log and storage

1. **Append-only, one JSON object per line, versioned envelope with id and parent id.** Invariant: entries are never rewritten; the version field is present from the first release. Prevents migrations by guesswork and keeps branching additive. Flush per entry so a crash loses at most one line. Pinned by `tests/test_session.py:21`, `:39`, `:88`.
2. **Tolerate a torn final line** (`aiden/session.py:196-204`, test `:72`). Edge cases the current code misses: a reopened file must be newline-terminated before appending (defect 7), and skipped lines must be counted and shown.
3. **Store traces outside the project tree**, grouped by project, filename sortable: `YYYYMMDDTHHMMSS-<8 hex>` UTC (`aiden/config.py:55-75`; tests `tests/test_session.py:64`, `:112`). Prevents committing a transcript. The slug replaces `/` with `-`, so `/a/b-c` and `/a/b/c` collide: use a hash or an explicit project table.
4. **Compaction is a first-class record.** It is the one event that makes model context diverge from the transcript; replay must show both the fact and the summary (`aiden/tui/replay.py:100-122`; test `tests/test_compaction.py:407`). Summariser spend counts in run totals (`tests/test_compaction.py:293`).
5. **Read totals from the log, not in-memory counters.** An interrupted run never returns to its caller, so counters drift low (`aiden/tui/repl.py:275-285`, `:335-361`).
6. **Record the outcome of every exit path.** Cancel and Ctrl-C write `aborted` in a finally block, not `end_turn` (`aiden/loop.py:267-286`; `tests/test_loop.py:472`, `:492`). Generalise to all exceptions (defect 8).

#### Event stream and reducer

7. **The loop never prints; consumers are sinks** (`aiden/events.py:1-11`). UI consumes events, never state, and changes things only by sending commands. Pinned by `tests/test_loop.py:117`. In v2 every event needs a sequence number, timestamp and run/turn/span ids, which these lack.
8. **The transcript is typed cells, not a text stream** (user, assistant, thinking, tool, approval, notice, turn marker, run summary), each with a status `pending|running|ok|error|aborted` (`aiden/tui/model.py:38-135`). Cells give collapse, re-wrap and per-item status, and map directly onto DOM components.
9. **A text segment closes on a tool call, approval or turn boundary.** A bug where "close" only changed status made a later turn's text append above its own turn marker (`aiden/tui/model.py:277-294`; `tests/tui/test_model.py:60`, `:75`). The same rule was never applied to thinking (defect 9).
10. **The reducer must not own renderer state.** When it set `committed`, finalized text silently never reached the screen (`aiden/tui/model.py:285-288`).
11. **A finish without a start still renders** (recording begins mid-turn), `aiden/tui/model.py:185-191`; `tests/tui/test_model.py:137`.
12. **Events carry full tool output; renderers cap what they show and count what they hide.** A 160-character preview once passed for the whole result (`docs/plan/tui-milestone.md`, real-terminal findings). Default 12 visible lines.

#### Streaming and terminal rendering

13. **Commit boundaries for streamed markdown:** commit only whole lines; hold back from the opening of an unterminated fence and from the start of a trailing table, because a new row can reflow all columns; render markdown only when a block closes at a blank line (`aiden/tui/stream.py:40-119`; `tests/tui/test_stream.py:14-80`). Applies to a web view too (stops reflow flicker). Never exercised live here.
14. **Bounded mutable tail and cadence:** release the head of a partial block beyond 24 lines; one block per tick, drain all when more than 8 pending, leave catch-up after 3 calm ticks (`aiden/tui/stream.py:103-172`; `tests/tui/test_stream.py:88-114`). Constants are copied patterns, not measured.
15. **Differential repaint rules:** an unchanged frame writes zero bytes; a shrinking frame is a rewrite, not an append (`aiden/tui/writer.py:68-86`); reset style at each line end; never clear the screen. **The missing invariant: the cursor position after a frame must be one documented place, verified against a terminal emulator.** See defect 1.
16. **Prose wraps, never clips; in a truncated header the status suffix survives, the arguments are elided** (`aiden/tui/render.py:188-195`, `:333-362`).
17. **Status is glyph plus style, never colour alone.** ASCII fallbacks for ok and error must differ (`[ok]`/`[err]`); `NO_COLOR` emits no escapes; unknown cost shows as a dash, not `$0.00` (`aiden/tui/theme.py:176-262`, `render.py:306-307`; `tests/tui/test_theme.py:62`). Uncertain capabilities default to the harmless side: hyperlinks off, with env overrides (`aiden/tui/caps.py:67-97`; `tests/tui/test_caps.py:17`, `:33`).
18. **Golden frames at three widths (80/94/120) with a pinned theme** make layout reviewable (`tests/tui/test_golden.py`). Perf budget in CI: p50 <= 3 ms, p99 <= 8 ms, <= 2,000 bytes per streaming frame, <= 400 steady, full frame <= 12 ms (`tests/tui/test_perf.py:25-28`, `:108`). These measure time and size, not correctness.

#### Interaction

19. **Approval: show the change before asking; anything that is not an explicit yes is no;** the verb matches the tool and a long or multi-line target is not repeated (over 48 characters) (`aiden/tui/approval_ui.py:19-101`; `tests/tui/test_approval_ui.py:79`, `:96`). Record who decided (`user`, `flag`, `policy`, `eval`). With nobody to ask, deny (`tests/test_write_gate.py:120`).
20. **Interrupt cancels the turn, not the session.** An in-loop SIGINT handler left the process deaf to input; the working design lets the exception unwind, keeps the session object and re-enters (`aiden/cli/tui.py:80-87`; `docs/plan/tui-milestone.md`, interruption section). Mark every in-flight cell aborted, never erase (`aiden/tui/driver.py:117-133`). In a desktop app this is a cancel message, but the invariants hold.
21. **Slash commands are local and never billed;** one registry drives dispatch and help, with a test that they match (`aiden/tui/repl.py:39-66`, `:252-265`). `/undo` once shipped unreachable.
22. **Actions are names, not keys;** normalise chord spellings; quit and interrupt cannot be unbound (`aiden/tui/keys.py:65-125`; `tests/tui/test_keys.py:12`, `:77`).
23. **Undo is per-file pre-images, captured lazily after approval;** restoring a created file deletes it and prunes emptied directories; never writes outside the project (`aiden/checkpoint.py:147-203`; `tests/test_write_gate.py:350`, `:368`). Key checkpoints by (run, turn), not turn.
24. **stdout carries the answer, stderr carries progress** (`aiden/cli/ask.py:44-49`). Broken for `--json` (defect 12).

### Keep / port / redesign / deprecate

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

### Defects and gaps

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

#### Tests write into the real data directory

Confirmed. `config` resolves `~/.aiden` at import (`aiden/config.py:35-52`), there is no autouse isolation in `tests/conftest.py`, and:

| Test file | Leaks per run (measured with `AIDEN_HOME` redirected) |
|---|---|
| `tests/test_compaction.py` (never patches `SESSIONS_DIR`) | 8 session files |
| `tests/test_eval.py` (grades by running this repo's suite inside worktrees) | 247 session files, 35 checkpoint dirs |
| `tests/tui/test_repl.py` (patches sessions and spill, not checkpoints) | 1 checkpoint dir |

All other test files wrote nothing. State of the real directory during this analysis: 2,070 session files, of which 2,001 (about 238 MB) come from pytest temp directories; 1,853 of 1,854 project folders are test folders; about 9,500 checkpoint directories, with 9,331 captured-file records named `notes.md` (a fixture name). Counts were still rising from test runs outside my isolated ones. A global trace page over this data would be almost all noise. Nothing was deleted.


_Full chapter, with its own summary and open questions: [03-sessions-events-ui.md](analysis/03-sessions-events-ui.md)._

## Evaluation and Tier-2 self-update

### What exists

| Module | Lines | Role |
|---|---|---|
| `aiden/eval/task.py` | 83 | Task record (JSON), prompt builder |
| `aiden/eval/mine.py` | 386 | Blank a function body, keep tests, validate |
| `aiden/eval/sandbox.py` | 301 | One detached git worktree per task; patch = `git diff` |
| `aiden/eval/oracle.py` | 96 | Run test ids with pytest, parse text, decide |
| `aiden/eval/runner.py` | 374 | Seeds loop, agent callable, infra classification, cleanup |
| `aiden/eval/report.py` | 302 | `TaskResult`, `RunReport`, `gate()` |
| `aiden/cli/eval.py` | 175 | `mine`, `run`, `report`, `gate` |
| `aiden/selfupdate/proposal.py` | 149 | Proposal = full file contents + rationale + claim |
| `aiden/selfupdate/scope.py` | 185 | Write policy |
| `aiden/selfupdate/gate.py` | 193 | ruff, mypy, pytest, then `eval.report.gate()` |
| `aiden/selfupdate/pipeline.py` | 439 | Worktree, gates, approval, commit, archive |
| `aiden/cli/selfupdate.py` | 178 | `show`, `check`, `run` |
| `scripts/acceptance_v01.py` | 179 | Five live questions, substring match |

Data: `eval/tasks/` holds 6 tracked tasks, all mined at `14f46626`, all with empty `pass_to_pass`. `eval/runs/` (gitignored) holds 8 reports, 12 task-runs, all `resolved`, all 1 seed, covering only 2 of the 6 tasks, $0.0059-0.0081 and 10-12 turns per run (cap 15). Six of those 12 show `patch_lines: 0` with `resolved: true`, which is the pre-fix diff bug (L7). `.aiden/proposals/` holds one proposal (add "run the tests" to the system prompt): static gate ran ruff + mypy only, both eval halves failed with HTTP 401, not promoted.

```
mine:  source (ast) -> blank body -> worktree: tests fail? -> restore: pass? -> Task JSON
run:   Task -> worktree@base -> per seed { reset, write files, commit "task ...",
               pre-check (must be broken), agent(cwd, prompt), git diff, pytest } -> RunReport
gate:  (baseline report, candidate report) -> PASS/FAIL + reasons
tier2: proposal -> scope policy -> worktree + commit -> ruff/mypy/pytest
       -> eval@HEAD vs eval@proposal (subprocess per half) -> gate -> human -> commit -> archive
```

### Learnings to carry forward

Format: mechanism / invariant / failure prevented / tests and edge cases. Items marked **(broken)** describe an intent that the code does not currently deliver.

#### L1. Inference and grading are separate halves
- **Mechanism:** agent is `(workdir, prompt) -> result` (`runner.py:40-42`); grading reads only the task and the resulting tree (`oracle.py:52`).
- **Invariant:** the grader never depends on how the patch was made.
- **Prevents:** comparing harnesses with different answer keys; lets a fake agent test the whole pipeline without a model (`tests/test_eval.py:253-317`).
- **Edge:** the seam is only real if the grader's inputs (tests, configs) are restored or held outside the agent's reach. They are not today (D2).

#### L2. A task is adopted only when it discriminates
- **Mechanism:** replace a function body (keep signature and docstring) with a raise; require the referencing tests to fail; restore; require the same tests to pass (`mine.py:291-325`).
- **Invariant:** every task starts broken and is solvable.
- **Prevents:** free passes and unsolvable items. 40 of 46 candidates were rejected when the set was built (`docs/plan/v0.3-eval-runner.md:112-127`).
- **Constants:** body >= 2 lines (`mine.py:32`); <= 15 failing tests, beyond that it is a rewrite (`mine.py:45`); 120 s per command (`mine.py:35`); 1 task per module by CLI default so one file cannot dominate.
- **Edge cases:** skip dunders and docstring-only bodies; skip files absent from the base commit (`mine.py:213`); never use the eval's own tests as oracle (`mine.py:40`). Tests: `tests/test_eval.py:137,147,580`.
- **Limit:** this measures "restore behaviour from tests", not diagnosis. Some tasks are trivially small (3-line function).

#### L3. Verify the pre-state on every run
- **Mechanism:** grade before the agent starts; "already passing" or "could not grade" = infra failure (`runner.py:239-251`).
- **Invariant:** a `resolved` verdict always means a fail-to-pass transition. Test: `tests/test_eval.py:354`.

#### L4. Require positive evidence that measurement happened **(broken in part)**
- **Mechanism:** require pytest's terminal summary before drawing any verdict (`oracle.py:23-27, 63-72`).
- **Failure found the hard way:** verdict was "not listed as failed, therefore passed", so a run in a deleted directory scored 100%. Tests: `tests/test_eval.py:741,753`.
- **What is still missing:** the rule must be per test id. Each fail-to-pass id needs an explicit `passed` record from a structured report (JUnit XML, JSON); `ERROR`, not-collected and missing must all count as not passed (D1).

#### L5. Infrastructure failure is its own outcome
- **Mechanism:** provider error, setup failure, grading crash, unrunnable tests -> `infra_failure`, excluded from the resolved-rate denominator (`runner.py:234-308`, `report.py:102-113`).
- **Invariant:** a broken runner or expired key never looks like a weak model, and a mostly-dead run is never a result.
- **Constants:** reject a comparison if either side has > 20% infra failures (`report.py:32, 272-279`); delta of counts alone is blind to two equal outages. Tests: `tests/test_eval.py:796,822,838`.
- **Edge:** spend on infra-failed runs is dropped (`runner.py:282-292`); record it.

#### L6. Disposable, identical workspaces **(broken in part)**
- **Mechanism:** detached worktree per task; write starting files; commit them so the diff shows only agent work (`sandbox.py:137-159`); private temp root per run; cleanup confined to that root (`runner.py:118-145`).
- **Prevents:** writes reaching the user's checkout through file tools; a nested cleanup deleting a live sandbox (`tests/test_eval.py:768`).
- **Missing:** reset must hard-reset to the recorded start commit and remove ignored files, or better, create a fresh workspace per seed (D3).

#### L7. Diff against the recorded start, never `HEAD`
- **Failure:** an agent that committed its own fix produced an empty patch (`sandbox.py:170-204`). Test: `tests/test_eval.py:691`.
- **Invariant:** dirty tree with empty patch is an error, not zero (`sandbox.py:194-199`); a git command that fails is an error (`sandbox.py:184-190`).

#### L8. Recursion and leak guards for self-hosted benchmarks
- **Failure:** grading ran the repo's own eval tests, which mined, which graded: 3,523 worktrees, 39 min, full suite 8.5 h (`docs/plan/v0.3-eval-runner.md:180-190`).
- **Mechanism:** env marker on every child (`sandbox.py:31, 230`) and around the agent call (`runner.py:253-274`); refuse to sandbox a commit that is itself a task snapshot (`sandbox.py:88-93`); refuse to mine from commits without the guard (`mine.py:194-201, 346-369`); print the leak count.
- **Root cause worth keeping:** a task's base commit also fixes which version of the repo's own code runs in the worktree. Guards in the current checkout cannot reach it.
- **For v2:** this whole class disappears if tasks run in containers from a task set that is not the harness's own repository.
- **Cost of the guard:** tests that legitimately create sandboxes fail under the marker (D6).

#### L9. The gate
| Rule | Value | Source | Status |
|---|---|---|---|
| resolved delta | >= 0 passes (zero is allowed) | arch §4.5 | implemented, `report.py:255`; pinned `tests/test_selfupdate.py:538` |
| mean cost growth | <= +15% | arch §4.5 | implemented, `report.py:35, 258`; fails open at baseline cost 0 (D9) |
| new infra failures | none | arch §4.5 | net count only, `report.py:251` |
| infra share | <= 20% each side | outage incident | `report.py:272` |
| noise floor | 3 pp | `docs/research/05` | rejects 0 < d < 3 **even with >= 3 seeds**, unlike the stated "OR" (D10) |
| set size | printed with every rate; note below 5 tasks | `report.py:155-169` | keep |
| task overlap | >= 1 shared task | `report.py:287` | too weak (D9) |

- With 6 tasks one task is 16.7 pp, so a 3 pp floor never binds. "Promoted" means "not measured as harmful".
- v2 should compare **paired per task and seed** on the identical task-set hash, with a confidence interval, and report pass@1 and pass^k.

#### L10. Behaviour signals beside pass/fail
- First-edit turn and "did it run tests" (`runner.py:317-365`), because a real harness effect can be invisible to pass/fail (`docs/research/09`, cited in the code).
- Both are derived from the trace after the fact. That is the right design: compute signals from the stored trace, so new signals apply to old runs. The tests-ran detector is wrong (D11): it reads tool **output**, not the command, because the result record does not carry arguments.

#### L11. Blind the improver
- **Mechanism:** deny-first write policy: never `config` (behaviour knobs), eval data, policy dir, `.git`, `.venv`; existing tests read-only, new tests allowed; allow-list of roots (`scope.py:32-59, 90-145`).
- **Invariant:** a proposal cannot change what measures it, or widen its own permissions. **(broken, D5)**
- **For v2:** put grader, tasks and policy in a separate package or binary that the proposal cannot write and that is loaded from the **baseline**, not the candidate. Allow-list the surfaces (prompts, skills, extensions) instead of allowing the whole source tree.
- **Constants:** 25 files, 800 lines, so approval is a real review (`scope.py:58-59`). The line rule counts the whole new content of existing files, not changed lines, and ignores new files (`scope.py:172-184`).

#### L12. Run each side of an A/B from its own checkout
- **Failure:** an in-process evaluator loads the current harness both times; delta is exactly 0 and passes (`docs/plan/selfupdate.md:49-68`).
- **Mechanism:** subprocess per side with cwd in a checkout of that commit, nesting marker stripped, selected task ids passed explicitly (`pipeline.py:138-226`). Tests: `tests/test_selfupdate.py:618,680,692,732`.
- **For v2:** a harness version is a build artifact with a hash. The runner launches artifacts; it never imports them.

#### L13. Proposal, approval, provenance
- Full file contents, `null` = delete; diff rendered from current content; rationale mandatory; evidence list (`proposal.py`).
- Order: policy, static, eval, human; cheap refusals first. No `--yes` flag; non-interactive denies (`cli/selfupdate.py:153-154`).
- Dirty tree blocks the commit, so the recorded evidence matches the committed change (`pipeline.py:332-350`). Test: `tests/test_selfupdate.py:433`.
- Commit carries an `Aiden-Eval` trailer; rejections are archived with both reports (`pipeline.py:397-439`). Keep, but store content hashes and run ids, and have something read the archive.
- An unmeasured change never promotes (`gate.py:125-131`; test `tests/test_selfupdate.py:493`).
- This is the natural shape for v2 "learnings": a proposal (skill, prompt section, memory entry) with evidence pointing at trace ids, gated and approved, with the verdict stored.

#### L14. Acceptance checks
`scripts/acceptance_v01.py`: assert correctness, report efficiency (the same question took 11, 17, 14 tool calls, `:112-115`); normalise digit separators before matching (`:82-90`). Substring matching is weak (one expected value is `"fail"`, `:75`), so keep it only as a smoke test.

### Public benchmarks: what is reusable

| Piece | Reuse for public benchmarks | Why |
|---|---|---|
| inference/grading seam, fake-agent tests | yes (design) | benchmark supplies the grader |
| infra-failure class, floors, set size beside rate, cost beside rate | yes (design) | benchmark-independent |
| `gate()` / `RunReport` | port, redesign | needs tokens, config, trace links, per-task pairing |
| `aiden ask --json --cwd --model --allow-writes` (`cli/ask.py:141-159, 235-263`) | yes (closest thing to an adapter) | headless, returns usage and cost |
| agent callable `(Path, str) -> LoopResult` | no | host path, in-process, Python type (`runner.py:42`) |
| `Task` | no | full file snapshots, pytest node ids, local repo path |
| `Sandbox` | no | git worktree on the host, host interpreter and env, no container, no resource limits |
| oracle | no | parses pytest text only |
| miner | no (keep as optional "private tasks" tool) | Python `ast`, pytest, `aiden/` default target (`mine.py:189`) |
| `default_evaluate` / self-update | no | hard-wired `eval/tasks`, `python -m aiden`, this repo |
| saved results | no | not comparable with any public number |

What a public comparison needs:

1. **Harbor adapter.** Harbor's custom agents are Python classes: `BaseInstalledAgent` installs a CLI in the task container and runs it (`name`, `install`, `run(instruction, environment, context)`), launched with `-a module:Class` ([custom agents](https://docs.harborframework.com/agents/custom-agents)). Token and cost go into `AgentContext` (`n_input_tokens`, `n_cache_tokens`, `n_output_tokens`, `cost_usd`, `model_usage`, ...) ([source](https://raw.githubusercontent.com/harbor-framework/harbor/main/src/harbor/models/agent/context.py)). A small Python shim is therefore needed whatever language the core uses. Inference: a single static binary would make `install` much simpler than a Python environment inside arbitrary task images.
2. **Terminal-Bench.** tbench.ai now presents 4.1; the documented run is `terminal-bench/terminal-bench@4.1.0` with `-k 5`, using Modal and GPUs for some tasks ([run](https://www.tbench.ai/run), [leaderboard](https://www.tbench.ai/leaderboard)). `docs/research/05:57` stops at 4 and is stale. 2.1 (May 2026) fixed 28 tasks of 2.0 ([news](https://www.tbench.ai/news/terminal-bench-2-1)).
3. **Trajectory export as ATIF** (v1.8; steps, tool calls, observations, per-step and final metrics) ([ATIF](https://docs.harborframework.com/agents/atif)), with token/cost field names from Harbor's model: `prompt_tokens`, `completion_tokens`, `cached_tokens`, `cost_usd` ([metrics](https://raw.githubusercontent.com/harbor-framework/harbor/main/src/harbor/models/trajectories/metrics.py)). Design the v2 trace schema so this export is lossless.
4. **SWE-bench family:** emit `preds.jsonl` (`instance_id`, `model_name_or_path`, `model_patch`) (`docs/research/05:281-286`). The `aiden/eval/run_swebench.py` it proposes (`:290`) does not exist.
5. **Headless mode gaps:** default max turns 12 and max output 4,096 tokens (`config.py:86, 97`) are far below benchmark budgets; per-run limits must be flags; `ask` returns exit 1 for an empty answer even if the files were fixed (`cli/ask.py:266-268`, verify against each benchmark's exit-code handling).
6. **Fair comparison:** freeze the model, vary the harness; publish harness hash, prompt hash, tool set, limits, temperature, sandbox and resources (`docs/research/05:226-231`).

### Keep / port / redesign / deprecate

| Module | Decision | Reason |
|---|---|---|
| `eval/report.py` | port, redesign stats | sound rules; unpaired math, no config or trace links |
| `eval/oracle.py` | redesign | false positives; use structured results and pristine tests |
| `eval/sandbox.py` | redesign | container or full clone without history; fresh per seed |
| `eval/runner.py` | redesign | launch artifacts; persist per task; link traces |
| `eval/task.py` | redesign | adopt an existing task format (Harbor directories) |
| `eval/mine.py` | deprecate from core; keep as optional extension | Python-only, self-repo; idea of validation survives |
| `cli/eval.py` | redesign | thin front end over an external runner |
| `eval/tasks/`, `eval/runs/` | deprecate | tied to one commit of this code; contain a local absolute path |
| `selfupdate/scope.py` | redesign | allow-list surfaces; protect the grader |
| `selfupdate/proposal.py` | port | good shape for gated learnings |
| `selfupdate/gate.py`, `pipeline.py` | redesign, later | keep order and provenance rules; fix D5-D8; not needed for v2.0 |
| `cli/selfupdate.py` | deprecate | replace with a review screen in the desktop app |
| `scripts/acceptance_v01.py` | deprecate after port | keep five smoke cases |
| `tests/test_eval.py`, `tests/test_selfupdate.py` | port as behaviour specs | names state invariants; must not mine a live repo |

### Defects and gaps

"Reproduced" = confirmed with a throwaway repo and fake agents. "Read" = from code only.

| # | Defect | Evidence |
|---|---|---|
| D1 | Oracle returns `resolved` for: syntax error in the module (collection error); fixture `ERROR`; parametrised id containing a space (truncated at the space). Only `FAILED ` lines are parsed. Reproduced. | `oracle.py:74-86`; `mine.py:156-160` |
| D2 | Agent rewrites the test to `assert True`: `resolved`, not infra. Tests are not restored before grading. Reproduced. | `runner.py:294-309` |
| D3 | Seed 2 sees seed 1's new file and test edit, patch 0. `diff()` stages changes, then `reset()` restores from that index; committed work also survives. The existing test only counts calls. Reproduced. | `sandbox.py:161-168, 175`; `tests/test_eval.py:320-336` |
| D4 | Original code is one `git show HEAD~1:<file>` away (visibility reproduced). Agent has auto-approved `bash` and network on the host with the caller's environment. Whether past live runs used it was not checked. | `runner.py:76`; `sandbox.py:228-243` |
| D5 | Policy allows `aiden/eval/oracle.py`, `report.py`, `aiden/selfupdate/scope.py`, `aiden/approval.py`, `tools/command_policy.py`; on a case-insensitive disk `aiden/Config.py` bypasses the `config.py` ban. The candidate side grades itself with its own grader. The test checks `eval/oracle.py`, which does not exist. Policy verdicts reproduced. | `scope.py:33-48, 94-131`; `pipeline.py:159-163`; `tests/test_selfupdate.py:147` |
| D6 | Static gate runs pytest with the nesting marker set, so sandbox-using tests are refused: 26 failed, 14 errors, 57 passed. `run` with default flags cannot promote on this repo. The same applies to an eval agent running these tests. Reproduced. | `sandbox.py:94-99, 230`; `gate.py:104-113` |
| D7 | `run_task` cleanup unlocks **every** non-main worktree of the repository and prunes; a user's locked worktree loses its lock, and its registration if the directory is unavailable. The test suite triggers this on the developer's repo. Reproduced. | `runner.py:176-219` |
| D8 | Static gate fails open: a timed-out check is `unavailable` and counts as passed (a 20-minute pytest timeout promotes to eval). Reproduced on `StaticGate`. The "missing tool = unavailable" comment is wrong for `python -m` (returns 1; read). | `gate.py:62-64, 119-121` |
| D9 | Gate passes when baseline cost is 0 and candidate costs $9; passes with 1 shared task out of 2 and compares rates over different sets. Reproduced. | `report.py:241-249, 287` |
| D10 | 2 pp gain with 3 paired seeds is rejected, contrary to "> 3 pp OR n >= 3 seeds". Reproduced. | `report.py:281`; arch `:352-353`; plan `:82` |
| D11 | `checked_tests` is false for a bash result `4 passed in 0.05s`; true for any output mentioning `pytest`. Reproduced (false case). | `runner.py:343-365` |
| D12 | `pass_to_pass` is never set by the miner; all 6 tasks have none, so "breaks a neighbour" is undetectable, contrary to AGENTS.md. The plan calls the restore check "P2P". | `mine.py:267-282`; plan `:33-34` |
| D13 | Task files are blanked from the **working tree**, but validated against the base commit; a dirty tree leaks uncommitted code into the task. Read. | `mine.py:222, 244` vs `:303-309` |
| D14 | `--rebase` writes the frozen whole file over newer code. `config--project_slug` today would silently revert 4 lines of `config.py`; a proposal touching a task's target is overwritten in that task. Also bypasses the mining guard check. Confirmed by diff. | `cli/eval.py:122-127`; `runner.py:232` |
| D15 | `eval run` measures the current checkout's harness regardless of task base commit; CLI help says the worktree's code runs. | `runner.py:57-79`; `cli/eval.py:42-48` |
| D16 | `selfupdate run --tasks X` loads X for ids, but each side reads `<repo>/eval/tasks`. Read. | `cli/selfupdate.py:134`; `pipeline.py:156` |
| D17 | `selfupdate check` claims "no writes" but writes the archive, overwriting an earlier `run` record with the same id. Read. | `cli/selfupdate.py:113-127`; `pipeline.py:309, 413-438` |
| D18 | Proposal `id` is used unsanitised in archive paths (path traversal). Read. | `proposal.py:121`; `pipeline.py:405, 415` |
| D19 | Proposals are evaluated at `base_commit` but applied as full files onto current `HEAD`; an older base silently reverts newer work. Read. | `pipeline.py:291, 352-361` |
| D20 | Proposal code (new tests or `conftest.py`, harness changes) executes unsandboxed **before** human approval. | `gate.py:104-113`; `pipeline.py:287-304` |
| D21 | Results are not traceable: no session path, patch text, tokens, stop reason, prompt hash or limits in the report. `state_hash` is required by the architecture and never implemented. | `report.py:38-77`; arch `:368` |
| D22 | Report is written only after all tasks finish; a crash loses the run. No parallelism, no resume, no global budget. | `cli/eval.py:144-149` |
| D23 | Any commit whose subject starts with `task ` is refused as a sandbox base. | `sandbox.py:285` |
| D24 | Drift: eval defaults 15 turns / $1.00 vs config 12 / $0.50 with no stated source; docstring says the trailer carries the eval report id, it carries only summary deltas; arch §12 says tasks come from merged PRs (they are blanked functions). | `runner.py:48-49`; `proposal.py:74` vs `gate.py:151-164`; arch `:587` |
| D25 | Dead code: `cleanup_worktrees` (also returns 1, not a count), `median_cost`, `describe_options`. The proposal archive has no reader. | `sandbox.py:288`; `report.py:300`; `runner.py:368` |
| D26 | Tracked task files store an absolute local path (including the account name) in `repo`. | `eval/tasks/*.json` |


_Full chapter, with its own summary and open questions: [04-eval-selfupdate.md](analysis/04-eval-selfupdate.md)._

## Chapter 5: The v1 knowledge base: what still holds

### What exists

#### Corpus

| Doc | Lines | Content | State |
|---|---|---|---|
| `docs/research/00` reference source study | 376 | Pi, Prime Agent, Continual Harness read from code | source-level facts, pinned to Sep 2026 versions |
| `01` harness anatomy | 599 | layers, loop, context, sessions, permissions | general; holds |
| `02` tooling efficiency | 574 | first-hand measurements, tool budgets | coding-tool specific in part |
| `03` continual learning | 472 | loop design, skills, self-update guardrails | design only |
| `04` Prime Intellect / RLM | 506 | RLM mechanism, when it wins and loses | holds as evidence |
| `05` benchmarks and evals | 578 | benchmark map, reproduction, private eval set | holds; versions need refresh |
| `06` UI/UX | 553 | terminal rendering, keyboard, desktop path | TUI-first premise gone |
| `07` continual-learning papers | 282 | Continual Harness reading | design only |
| `08` Prime Agent report | 255 | RLM harness report | design input |
| `09` measured evidence | 359 | effect sizes with sources | most reusable doc |
| `docs/architecture/aiden-architecture.md` | 645 | 10 layers, learning subsystem, build order | partly built |
| `docs/diagrams/00-10` | 11 files | Mermaid views of the architecture | mostly aspirational |
| `docs/plan/*` | 9 files | per-milestone records, including what went wrong | the best source of lessons |
| `docs/BRIEF.md`, `README.md`, `AGENTS.md` | | research contract, status, repo rules | stale in places |

#### Code (14,734 lines of source)

A flat package: loop, session, approval, checkpoint, config, prompts, events; subfolders for providers, tools, context, eval, selfupdate, tui, cli.

```
question -> loop -> assemble (base prompt + cwd) -> provider (accumulates the whole stream)
              ^                                        |
              |   tool results                         v
              +---- policy -> approval -> checkpoint -> tool     events -> TUI / console
                                  |
                    append-only JSONL log -> replay, eval metrics, cost
```

### Learnings to carry forward

#### A. Measured evidence

Sources marked (f) were re-fetched on 2026-12-16. Others are relayed from the v1 docs and were not re-checked.

**Tool interface and output shaping**

| Finding | Numbers | Source |
|---|---|---|
| Interface design moves outcomes with the model fixed | SWE-bench Lite 11.00% -> 18.0% | SWE-agent, arXiv:2405.15793 |
| Bad search is worse than none | paged iterative 12.0, none 15.7, summarized 18.0 | same |
| File window has a sweet spot | 30 lines 14.3, 100 lines 18.0, whole file 12.7 | same |
| Old observations hurt | full history 15.0 vs last 5 18.0 | same |
| Syntax check on edit | +3.0 points | same |
| Editing is the unreliable step | 51.7% of runs had a failed edit; eventual success 90.5% -> 57.2% after one | same |
| Cost separates success from failure | resolved median $1.21 / 12 steps; unresolved mean $2.52 / 21 steps | same |
| Retries help | pass@1 17.94 -> pass@6 35.00 | same |
| Search output forms differ by 2 orders | one query about 90k tokens raw, 650 as file list; JSON 4.9x, context lines 6.7x; whole read 233k vs 100-line 1.4k | first-hand, research/02 §3.1, 2026-09-15 |

**Harness versus model, and measurement**

| Finding | Numbers | Source |
|---|---|---|
| Harness-only changes on a fixed model | Terminal-Bench 2.0 52.8% -> 66.5% | [LangChain](https://www.langchain.com/blog/improving-deep-agents-with-harness-engineering) |
| Infrastructure is a confounder (f) | 6 pp spread (p < 0.01); infra errors 5.8% -> 2.1% -> 0.5%; SWE-bench +1.54 pp; doubt gaps under 3 pp | [Anthropic, Feb 2026](https://www.anthropic.com/engineering/infrastructure-noise) |
| Score can miss a real harness effect | nanoGPT: "little effect vs noise" on records, about 6x more side experiments | arXiv:2608.23552 |
| Public scores overstate real-repo ability | 74.4% SWE-bench vs 11.0% FeatureBench | arXiv:2602.10975 |
| Multi-round work collapses | 22-40 point gap | arXiv:2605.24110 |
| Public benchmark defects | at least 59.4% of audited problems flawed | [OpenAI](https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/) |

**Skills, learning, scaffolding**

| Finding | Numbers | Source |
|---|---|---|
| Curated skills help (f) | 33.9% -> 50.5% (+16.6 pp), 87 tasks, 18 model-harness configs; at most 3 modules beats bundles | [SkillsBench v4](https://arxiv.org/abs/2602.12670) |
| Refinement has a capability floor | large model 100% at $130 vs 98% at $215; mid model marginal; small model 13-33% vs 20% baseline | [Continual Harness](https://arxiv.org/abs/2605.09998) (paper (f); table values not re-read) |
| Recursive context beats compaction (f, abstract) | +26% vs compaction, +130% vs code-acting with sub-calls, +13% vs Claude Code | [RLM v3](https://arxiv.org/abs/2512.24601) |
| RLM is a tax when input fits | slower in every Prime environment; worse on math | [Prime blog](https://www.primeintellect.ai/blog/rlm) |
| Delegation is wide and shallow (f, abstract for headline) | ARC-AGI-3 30% -> 95.5%; Factorio 633 depth-1 children, at most 7 concurrent | [Prime Agent](https://arxiv.org/abs/2608.23552) |
| Monolithic memory rewrites destroy knowledge | "context collapse" | arXiv:2510.04618 |
| Offline consolidation pays | about 5x less test-time compute | arXiv:2504.13171 |

The same Prime Agent report records an exploit that was persisted as a skill (`docs/research/08-prime-agent-tech-report.md:172-179`). Learned artifacts need review before reuse.

#### B. Decisions that hold (language-neutral)

| # | Mechanism and invariant | Failure it prevents; edge cases | Pinned by |
|---|---|---|---|
| 1 | The session log is append-only, one typed entry per line, each with id, parent id and format version. UI, replay and metrics are projections of it | lost audit trail. A half-written last line is tolerated | `tests/test_session.py:21,39,72` |
| 2 | Tool and provider failures are returned as values the model can read. Only fatal conditions propagate | dead runs on recoverable errors; unknown tool does not end the run | `tests/test_loop.py:287` |
| 3 | A truncated tool call is never executed, and every call still gets a result | partial arguments executed; orphaned call makes the next request invalid. Broken live, see D3 | `tests/test_loop.py:189` |
| 4 | Turn and cost ceilings live inside the loop (12 turns, $0.50) | runaway spend; outside kill leaves no record | `tests/test_loop.py:234,256` |
| 5 | Wrap-up notice when at most min(3, half the budget) turns remain | two acceptance cases hit the ceiling with no answer (3/5 -> 5/5). A fixed threshold fired on turn 1 of a 3-turn run (`docs/plan/v0.1-minimal-harness.md:122-128`) | `tests/test_loop.py:389,431,456` |
| 6 | Interrupted runs are recorded as aborted | log claims a clean end; cost under-reported | `tests/test_loop.py:472,492` |
| 7 | Write chain: schema, read-before-edit (content hash), unique match, path policy, approval, checkpoint, apply, parse check. Nobody to ask means deny; deny beats allow; every decision is logged | silent writes, stale edits, untraceable approval. Checkpoint is taken after approval so refusals leave nothing | `tests/test_write_gate.py:120,206,247,272,368` |
| 8 | Gate on "gated", not "mutating": network reads ask too; resolved addresses are checked | exfiltration through a URL; name resolving to loopback or metadata address | `tests/test_webfetch.py:62,70,355` |
| 9 | Shell runs unattended only for provably read-only prefixes; any metacharacter forces approval; destructive flags deny per prefix; stdin closed; process group killed on timeout (30 s default, 300 s max) | `cat a > b` looks read-only; over-broad rules train users to bypass | `tests/test_command_policy.py:70,89,103,162` |
| 10 | Output budgets at ingest with a visible notice and spill file: read 16 KiB / 400 lines, search 200 hits / 16 KiB with file list first, glob 500, model output 4096 tokens | context flooding; silent truncation (`aiden/config.py:86-121`) | `tests/test_tools.py:114,251,291,314` |
| 11 | Compaction: estimate 4 chars per token, reserve 16384, keep recent 20000; never split call from result; decline if the elided prefix is at most 1500 tokens or the result would not shrink; summary is labelled; at most 3 per run; summariser cost counted | an overflow loop that looks like a fix; on small windows the cut was always 0, so the tail budget must scale with the window | `tests/test_compaction.py:104,116,293,351,370` |
| 12 | Immutable, hashed base prompt; learned state is supplemental and CRUD-only with evidence and rollback | self-modifying instructions, context collapse. Only the hash exists today | design, arch §4 |
| 13 | A mined task is adopted only if it fails without the solution and passes with it | free or unanswerable tasks; 40 of 46 candidates rejected (`docs/plan/v0.3-eval-runner.md`) | `tests/test_eval.py:147` |
| 14 | Resolved = fail-to-pass all pass and pass-to-pass all pass; "no failures seen" is not success; infra failures leave the denominator; an absolute infra floor (20%) blocks the gate | a run that never started graded as solved; two equal outages gave a clean PASS | `tests/test_eval.py:397,741,822` |
| 15 | The gate reads resolved and cost (+15% tolerance) with set size printed; the harness under test is the code at the compared commit | zero-delta promotion from measuring the wrong code; `--only` not forwarded, so a 2-task trial spent 6x | `tests/test_eval.py:455,485`; `tests/test_selfupdate.py:618,732` |
| 16 | Eval sessions are stored apart from user sessions; sandboxes may not nest; cleanup only inside its own root | history pollution; recursive sandboxes and leaked worktrees | `tests/test_eval.py:517,768` |
| 17 | UI consumes events, never loop state; a replayed log renders as live did | a second UI forks behaviour | `tests/test_compaction.py:407`, `tests/tui/` |

Process lessons worth copying: a claimed fix is verified by running it, not by a successful edit (`docs/plan/v0.3-eval-runner.md` §9a); efficiency varied 11/17/14 tool calls on one question, so efficiency gates need repeated paired runs; a test pins documented defaults to code (`tests/test_docs_consistency.py`).

**UI principles that survive a change of renderer** (research/06, `docs/plan/tui-milestone.md`): split stable text from a mutable tail; commit at block boundaries; hold back unfinished tables and code fences; cap frame rate; status is glyph plus style, never colour alone; show the real diff at approval; assert a latency budget (p50 <= 3 ms, p99 <= 8 ms, <= 2 KB per streaming frame, 0 bytes when unchanged).

### Keep / port / redesign / deprecate

Keep = reuse as written. Port = same decision, new implementation or wording. Redesign = problem stays, answer changes. Deprecate = drop.

#### Per document

| Document | Verdict | Why |
|---|---|---|
| research/00 | Keep as reference | re-verify versions before relying on file-level claims |
| research/01 | Keep | layer, loop, session and permission analysis is domain-neutral |
| research/02 | Port | keep budgets and method; re-measure for non-coding tools |
| research/03 | Port | best learning-loop design; drop pi hook surface (line 394) |
| research/04 | Keep as evidence | filename misspells "intellect" (breaks 2 links) |
| research/05 | Port | eval method holds; benchmark list needs a 2026-12 refresh; add non-coding tasks |
| research/06 | Redesign | premise is a Python TUI over pi RPC; keep streaming rules and event-log desktop path (lines 437-470) |
| research/07, 08 | Keep | inputs to the learning design |
| research/09 | Keep | carry as the evidence appendix |
| architecture §0-1 | Redesign | coding/research scope, excludes MCP catalogue and daemon |
| §2 loop, §3 state, §6 context, §7 sessions | Port | core holds; add history across turns, streaming, queues |
| §4 learning | Port Tier 1; redesign Tier 2 | patching own source does not suit a shipped desktop app (inference) |
| §5 tools | Redesign | needs an extension contract |
| §8 delegation, §9 RLM | Port as deferred | evidence unchanged |
| §10 presentation | Deprecate | replaced by desktop |
| §11 accounting, §12 eval | Port and extend | observability page and cross-harness benchmarking need more fields |
| §13 build order | Deprecate | new plan supersedes |
| diagrams 01-06, 08, 10 | Port | redraw as target design; mark unbuilt parts |
| diagrams 00, 07 | Redesign | terminal and Python gate baked in |
| diagram 09 | Deprecate | TUI layout; cites a missing spec |
| plan/v0.1-v0.3, compaction, selfupdate | Keep as lesson record | "what went wrong" sections are the value |
| plan/providers | Port | wire-protocol and error taxonomy; catalogue is vendored from pi's package |
| plan/tui-milestone | Deprecate | keep perf budget and interrupt lessons |
| docs/BRIEF.md | Deprecate | v1 research contract; says the repo is a stub |
| README.md | Redesign | coding identity, inaccurate claims |
| AGENTS.md | Port | keep hard rules, approval and eval rules; replace toolchain and pi text |

#### Per decision

| Decision | Verdict | Trigger |
|---|---|---|
| ADR-07: defer the RLM kernel | Keep | evidence unchanged |
| ADR-09: own inline TUI, not Textual | Deprecate | desktop scope |
| "Orchestrate the pi agent" | Deprecate | never done; code is a standalone loop |
| Append-only entry tree as truth | Port; add an index across projects | traces page needs queries; today sessions are per project folder and listing reads every file |
| Errors as values; loop ceilings; approval chain | Keep | domain-neutral |
| Seven tools, registered in a static tuple (`aiden/tools/__init__.py:29-38`) | Redesign | extensions and skills |
| Coding-agent system prompt (`aiden/prompts/system.md:1`) | Redesign | generalization; per-domain layers |
| Path and shell policy | Port as one capability set | must also cover extension tools |
| "No in-process sandbox" | Redesign (inference) | third-party extensions change the trust model |
| Sequential tool execution | Redesign | parallel reads matter outside code |
| 4 chars per token estimator | Port; prefer provider counts | biased to over-count on purpose |
| Tier-2 self-update of own source | Redesign around extensions and skills | binary ships without source; gate assumes lint, types, tests of this language |
| Task miner: blank a function, keep its tests | Redesign | only works for code with tests; general tasks need other oracles |
| `resolved @ cost`, seeds, noise floor, blinding | Keep; enforce blinding properly | see D4 |
| Provider-neutral adapters, vendored catalogue | Port | language change; one accumulator only |

### Designed but never built (checked against `aiden/`)

| Capability | Designed in | Code state |
|---|---|---|
| Learning ledger, harness edit entries | arch §4.1 | absent |
| Refinement gate and writer, `/refine` | arch §4.2, research/07 | comments only (`aiden/session.py:5`) |
| Usage probes, auto-rollback | arch §4.4 | absent |
| Consolidation, `DREAMS.md` | arch §4.6 | absent |
| Self-update proposer; tag and canary | arch §4.5 | absent; stated in `docs/plan/selfupdate.md` §6 |
| Smoke then full eval stages | arch §4.5 | one stage |
| Delegation, subagents | arch §8, diagram 10 | absent |
| Skills, memory, templates | research/03 | absent |
| Extensions, before/after tool hooks | research/00 §4, diagram 05 | absent |
| Steering and follow-up queues | arch §2, diagram 02 | absent (`aiden/tui/repl.py:9` calls it next) |
| Session tree: fork, rewind, branch summaries, retained tail | arch §7 | linear chain only |
| Entry types for tool call, model change, eval link, child usage | arch §7 | 9 types exist (`aiden/session.py:25-37`) |
| `state_hash` on runs | arch §4.5, §11 | only a comment (`aiden/config.py:27`) |
| Stuck detector / edit-failure nudge | diagram 02 | absent |
| Repo map, symbol index | research/09 §3 | absent |
| Telemetry export, metrics database | arch §11, research/02 | absent |
| `serve` mode (HTTP/SSE) | research/06 | absent |
| Alt-screen overlays, mouse, extended keys | research/06 | absent (`docs/plan/tui-milestone.md` "Still not built") |
| Built but unwired | retry policy module | imported only by its test (`tests/test_retry.py:15`) |

### Defects and gaps

Ordered by consequence for the rewrite.

| ID | Defect | Evidence |
|---|---|---|
| D1 | No conversation history. Each question starts a new message list, so follow-ups and `--resume` give the model no prior context (resume replays on screen only). README advertises "ask, follow up" | `aiden/loop.py:140`; `aiden/tui/repl.py:148-157,229-236`; `README.md:40,63`; `docs/plan/compaction.md` §5 admits it |
| D2 | No live token streaming. The whole completion is accumulated, then emitted as one text event | `aiden/providers/__init__.py:156-207`; `aiden/loop.py:457-461`; contrary claims `aiden/cli/ask.py:45`, `README.md:22` |
| D3 | Two accumulators. The production one never sets the truncated flag, the diagnostic or the reasoning signature; the one that does is called only by tests. Reproduced with a stubbed cut-off stream: `truncated=False`, `diagnostic=''` | `aiden/providers/__init__.py:165-207` vs `aiden/providers/transports/base.py:330-360`; only guard `aiden/loop.py:211`; `tests/providers/test_transports.py:341,635` test the unused path |
| D3a | Effects: invariant 3 is off (all 7 tools require arguments, so expect a misleading "missing argument" rather than a destructive call); reasoning that eats the budget yields an empty answer, and a cut-off answer a partial one, with only a bare `stop: max_tokens` label and no explanation (`aiden/cli/ask.py:286-287`); extended thinking plus tool use is likely rejected next turn (inference) | `aiden/providers/transports/anthropic_messages.py:159-160,236-242` |
| D4 | Grader and guards are writable by proposals: eval report/oracle, self-update scope and gate, approval, command policy all pass the check. The protected `eval/` folder holds only task and report JSON. The candidate checkout's own eval code grades it | `aiden/selfupdate/scope.py:33-48` (checked by calling it); `tests/test_selfupdate.py:122-150`; `aiden/selfupdate/pipeline.py:187-222` |
| D5 | Static gate passes a check that timed out or could not run. A change that hangs the tests passes it (test budget 1200 s) | `aiden/selfupdate/gate.py:29-31,63-64,84-85`; pinned at `tests/test_selfupdate.py:312` |
| D6 | Compaction logs a message index in a field named as an entry id, and tells the model that this many recent messages are kept, when it is the number removed | `aiden/loop.py:415`; `aiden/context/compact.py:187` |
| D7 | `--resume` first creates an empty session, then switches logs; undo checkpoints stay keyed to the empty one | `aiden/tui/repl.py:138-157` |
| D8 | Logs cannot reconstruct a request: no rendered system prompt, tool specs, output limit, thinking level or model switches. Prompt hash is the base one even when overridden | `aiden/loop.py:137,141` |
| D9 | Comment says fsync per entry; only a flush happens | `aiden/session.py:161-163` |
| D10 | Retry policy module is dead; transports retry on their own | `aiden/retry.py`; `tests/test_retry.py:15` |
| D11 | Gate statistics differ from design: fails any 0 < delta < 3 even with 3 seeds, passes zero delta, "paired" means same task set, default 1 seed | `aiden/eval/report.py:24-38,228-300` vs architecture line 353 |
| D12 | No baseline with signal: 6 tracked tasks; 8 ignored reports of 1-2 tasks, 1 seed | `eval/tasks/`, `eval/runs/`, `.gitignore:27` |

#### Doc and code drift

| Claim | Reality |
|---|---|
| Perf budget and docs test run in CI (`AGENTS.md:47`, `tests/test_docs_consistency.py`) | no CI configuration in the repo |
| Harness orchestrates pi (`AGENTS.md:7`, research/02 §8, research/06) | own loop |
| Architecture package layout (lines 85-139): environment, transport, assembly, delegation, learning, observability packages | none exist; layout is flat |
| "Architecture + ADRs" (`README.md:19,142`) | no ADR files or index |
| `keep_recent` 20000 is opencode's (`aiden/config.py:125`) | research/09 line 139 and research/01 attribute it to Pi |
| Shell timeout ceiling 600 s (research/02 line 405) | 300 s |
| "No write tools, so no approval UI" (`docs/plan/tui-milestone.md`) | write tools and approval exist |
| "Text streams token-by-token" (`docs/plan/v0.1-minimal-harness.md` §6) | see D2 |

#### Broken links and missing files

| Reference | Problem |
|---|---|
| architecture lines 11, 518 -> `research/04-prime-intellect-rlm.md` | file is `04-prime-intlect-rlm.md` |
| architecture lines 13, 536, 603 (also 120), diagram 09 line 1 -> `design/aiden-ui-spec.md` | never present; `docs/design/` is empty, as are `docs/benchmarks/`, `docs/sources/` |
| research/05:290 `aiden/eval/run_swebench.py` | does not exist |
| research/06:441 `aiden/model/events.py` | does not exist |
| `docs/plan/v0.1-minimal-harness.md:50,57` `aiden/tools.py`, `aiden/transport.py` | never existed in this shape |
| `docs/BRIEF.md:52` `docs/README.md` | does not exist |

Relative Markdown links were checked over `docs/` (excluding `docs/v2`), README and AGENTS; the 5 broken ones are the first two rows. Web links were not crawled.


_Full chapter, with its own summary and open questions: [05-v1-knowledge.md](analysis/05-v1-knowledge.md)._
