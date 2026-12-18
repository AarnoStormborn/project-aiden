# Analysis 01: model/provider layer and transport

## TL;DR

- The layer is small (about 2,800 lines of Python without tests) with a sound shape: one IR, one adapter per wire protocol, a data catalog, errors as values. Keep the shape and rewrite the adapters.
- **The path the product uses (`complete()`) is broken where the tests do not look.** It drops the `truncated` flag, the thinking signature and the diagnostic. The "never execute truncated tool calls" rule is therefore not enforced.
- **Cost numbers are wrong.** Cached tokens are billed twice on OpenAI protocols, Chat Completions never asks for usage, Anthropic caching is never enabled, and price tiers are ignored.
- **Nothing streams to the UI, and `aiden/retry.py` is dead code.** A stream cut mid-answer is recorded as a successful `end_turn`.
- Only 5 of 29 catalog compat keys are honoured. 503 models declare a `thinkingFormat` that is ignored.
- **`@earendil-works/pi-ai` 1.10.0 (TypeScript, MIT) already does most of what is here, and most of what is missing.** This is the strongest stack evidence from this layer. No Rust crate checked offers the same.
- What a library will not give: trace capture (TTFT, retries, request snapshot), the reasoning-exhaustion message, the explicit write of truncation flags into traces, and a safe override policy.
- Trace data today is five token counters, a computed cost and a write-time timestamp per response. No latency, no retries, no request, no served model.
- Security: a `providers.toml` in the current directory can redirect a provider's `baseUrl`, so your real API key goes to whoever wrote the repo.

## What exists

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

## Learnings to carry forward

### IR and streaming contract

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

### SSE framing (only needed if you write your own HTTP client)

- Feed arbitrary chunk boundaries, including between `\r` and `\n`. Join multiple `data:` lines with `\n`. Strip exactly one leading space. Skip `:` comments (keep-alives). Flush an unterminated last event. Pass `[DONE]` through verbatim. Pinned by `test_sse.py:8-66`.
- Framing is not completion. The next adapter must require the protocol's terminal event (`message_stop`, `finish_reason`, `response.completed`/`incomplete`). pi-ai throws when it is missing.

### Wire quirks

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

### Errors and retry

- Classify by status first, then by message. 401/403 auth; 429 rate limit (keep `retry-after`, seconds or HTTP date); overflow by pattern (compact, never resend the same bytes); other 400 bad request; 5xx or no status transport. Keep the body (8000 chars). `errors.py:104-140`.
- Actions: compact, retry (rate limit, transport), abort (auth, bad request). 3 attempts, backoff `min(2^n, 8)` s plus jitter, `retry-after` overrides. `retry.py:33-71`, `test_retry.py:18-57`. The policy is right; it is just not wired.
- Needed additions, all present in pi-ai: quota and billing 429s are **not** retryable (pi names OpenCode's `GoUsageLimitError`, `insufficient_quota`); cap server-requested delays (pi: 60 s); about 25 overflow patterns plus silent overflow (usage above the window with a normal stop).

### Catalog, auth, constants

- Adding a model on a known protocol is data only. Record provenance in a manifest. Offer a drift check (`sync_catalog.py --check`).
- Command Code is derived from the pi extension's generated TypeScript by regex (65 models with real modalities and efforts, against 19 hand guesses, `docs/plan/providers.md` §9). Keep this as a catalog source; do not hand-maintain it.
- Key order: explicit argument, env var (fallback name `<PROVIDER>_API_KEY`), auth file. Never write another tool's auth file. A corrupt file reads as empty. Display `abcd...wxyz`, or `<redacted>` if 8 chars or fewer. `auth.py:105-166`, `test_auth.py`.
- Timeouts: connect 15 s, read 300 s, write 60 s, pool 15 s (`base.py:45`). No justification is recorded. `DEFAULT_MAX_TOKENS` 4096 exists because catalog maxima (65k to 384k) are a cost hazard; reasoning off by default because one model spent about 700 tokens to say "pong" (`config.py:80-90`).
- Python-only lessons, drop in a port: cached HTTP client bound to a dead event loop (`base.py:75-93`), `httpx` streaming response not being a context manager, macOS hidden `.pth` files.

## Usage, cost and timing captured per request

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

## What a library gives, and what would be lost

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

## Keep / port / redesign / deprecate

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

## Defects and gaps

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

## Implications for Aiden v2

**Adopt**
- TypeScript with pi-ai as the provider layer, if the other chapters do not argue strongly for another language. Keep our own thin IR and event types between pi-ai and the rest, so it stays replaceable.
- L2 to L7 and every quirk row as conformance tests run against **the path the product actually uses**, not an inner helper. D1 survived 77 green tests for that reason.
- One `model_request` trace record per attempt, with request snapshot, raw usage, price snapshot, timings and served model. Design it before the adapter.
- Stream to the UI from day one; accumulate in exactly one place.
- Require the terminal event. One retry owner that logs attempts.
- For benchmarks: pin model, thinking level, cache policy and price table per run, and record them. Without that, a cross-harness comparison measures configuration.

**Skip**
- Porting the three adapters or the SSE parser as code.
- Hand-maintaining pattern tables and compat flags that upstream maintains.
- A second accumulator, and a plain-text key file as the default in a desktop app.

**Trust rule for config:** project-level provider files must not change `baseUrl` or headers of a provider that holds credentials, without explicit user approval.

## Open questions

- Does the chosen core depend on pi-ai only, or also on `pi-agent-core`? That decides who owns L5 and L7.
- Are subscription logins (Claude, ChatGPT, Copilot) in scope? They need OAuth flows, and Anthropic identity headers that v1 does not send (`providers.md` §12). Provider terms need a separate check.
- Should traces keep full request bodies (replayable, large, may contain secrets) or content-addressed messages plus a diff?
- Is Command Code still a required provider, given that it needs a separate catalog source?
- Catalog updates in a shipped desktop app: bundled with releases, or refreshed at run time?
- Not verified: AI SDK overflow and signature handling; Rust crates' retry and terminal-event behaviour; whether pi-ai exposes each retry attempt to the caller.

## Sources

- https://registry.npmjs.org/@earendil-works/pi-ai/latest
- https://registry.npmjs.org/ai/latest
- https://ai-sdk.dev/docs/reference/ai-sdk-core/stream-text
- https://ai-sdk.dev/providers/ai-sdk-providers/anthropic
- https://ai-sdk.dev/providers/openai-compatible-providers
- https://crates.io/api/v1/crates/genai
- https://github.com/jeremychone/rust-genai
- https://crates.io/api/v1/crates/rig-core
- https://github.com/0xplaygrounds/rig/blob/main/MIGRATING.md (via Context7)
- https://platform.claude.com/docs/en/build-with-claude/prompt-caching
- https://platform.claude.com/docs/en/build-with-claude/extended-thinking
- https://platform.claude.com/docs/en/build-with-claude/thinking
- https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events/
- Local read of the installed `@earendil-works/pi-ai` 1.10.0 `dist/` (`api/openai-completions.js`, `api/anthropic-messages.js`, `api/openai-responses*.js`, `api/transform-messages.js`, `utils/retry.js`, `utils/provider-retry.js`, `utils/overflow.js`, `utils/identity.js`, `types.d.ts`)
