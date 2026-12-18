# Chapter 5: The v1 knowledge base: what still holds

## TL;DR

- Carry forward the invariants: append-only typed log, errors as values, deny-by-default write gate, loop-enforced ceilings, guarded compaction, eval that only trusts discriminating tasks and excludes outages.
- All gates are green (699 tests in 350 s, lint clean, types clean over 74 files; run 2026-12-16), yet live behaviour is wrong in three places: no history between questions, no token streaming, and truncation flags, diagnostics and reasoning signatures are dropped before the loop sees them. The streaming and truncation tests replace or bypass the broken function.
- Self-update "blinding" does not protect the grader. A proposal may edit the eval gate, the oracle, the write policy and the approval chain, and is graded by its own copy of the eval code.
- The differentiator was never built: no ledger, refiner, probes, consolidation, delegation, skills, steering or extension hooks.
- There is no measured baseline: the 8 stored reports cover 1-2 tasks, 1 seed, one cheap model. Every effect size in the corpus is someone else's.
- Invalidated by v2: own-TUI decision (ADR-09), "orchestrated around pi", "no desktop" framing, static tool tuple, source self-patching as the learning surface, and the language-bound gate and task miner.
- Still valid: defer the RLM kernel (ADR-07); gate learning on model strength; treat < 3 pp as noise; keep skills small.
- "ADRs" do not exist as records. Only two numbers (07, 09) appear, inline in the architecture doc.

## What exists

### Corpus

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

### Code (14,734 lines of source)

A flat package: loop, session, approval, checkpoint, config, prompts, events; subfolders for providers, tools, context, eval, selfupdate, tui, cli.

```
question -> loop -> assemble (base prompt + cwd) -> provider (accumulates the whole stream)
              ^                                        |
              |   tool results                         v
              +---- policy -> approval -> checkpoint -> tool     events -> TUI / console
                                  |
                    append-only JSONL log -> replay, eval metrics, cost
```

## Learnings to carry forward

### A. Measured evidence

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

### B. Decisions that hold (language-neutral)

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

## Keep / port / redesign / deprecate

Keep = reuse as written. Port = same decision, new implementation or wording. Redesign = problem stays, answer changes. Deprecate = drop.

### Per document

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

### Per decision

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

## Designed but never built (checked against `aiden/`)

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

## Defects and gaps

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

### Doc and code drift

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

### Broken links and missing files

| Reference | Problem |
|---|---|
| architecture lines 11, 518 -> `research/04-prime-intellect-rlm.md` | file is `04-prime-intlect-rlm.md` |
| architecture lines 13, 536, 603 (also 120), diagram 09 line 1 -> `design/aiden-ui-spec.md` | never present; `docs/design/` is empty, as are `docs/benchmarks/`, `docs/sources/` |
| research/05:290 `aiden/eval/run_swebench.py` | does not exist |
| research/06:441 `aiden/model/events.py` | does not exist |
| `docs/plan/v0.1-minimal-harness.md:50,57` `aiden/tools.py`, `aiden/transport.py` | never existed in this shape |
| `docs/BRIEF.md:52` `docs/README.md` | does not exist |

Relative Markdown links were checked over `docs/` (excluding `docs/v2`), README and AGENTS; the 5 broken ones are the first two rows. Web links were not crawled.

## Implications for Aiden v2

| Action | What | Why |
|---|---|---|
| Adopt | invariants 1-17 as acceptance tests written before code, in any language | they are the tested knowledge; the implementation is small (about 15k lines) |
| Adopt | one stream accumulator, and loop tests that drive it through a fake wire, not a fake completion | D2 and D3 came from faking above the broken layer |
| Adopt | conversation as a first-class object, separate from a run | D1; chat mode depends on it |
| Adopt | log the exact request (prompt, tool specs, parameters, model) by content hash, plus timings and truncation counts | local traces and replay need it (D8) |
| Adopt | grader, gate and policy live outside anything the agent or an extension can write, and run from the pinned baseline | D4 |
| Adopt | "could not run" blocks promotion | D5 |
| Adopt | a first baseline (more tasks, 3 seeds, 2 model tiers) before any learning feature | D12 and the capability floor |
| Adopt | skills as the first learned artifact: small, candidate then eval then promote | SkillsBench, exploit-as-skill |
| Skip | RLM kernel, deep delegation, fine-tuning, embeddings in the first release | evidence does not justify them for inputs that fit |
| Skip | porting the TUI, source self-patching, the Python-only miner | scope change |
| Skip | copying constants without re-measuring (4096 output tokens, 12 turns, $0.50) | tuned for one cheap model on repo questions |

Surprise against the brief's premise that continual learning "stays central": v1 has no learning code to port. It has the preconditions (log, gate, eval) and a design. Treat learning as new work.

## Open questions

- What is the oracle for non-coding tasks? v1's whole eval rests on executable tests.
- Is a learned artifact promoted by eval, by human approval, or both, when no discriminating task covers it?
- Should extensions run in-process? v1's trust argument (no sandbox, user's own shell) assumed only first-party tools.
- Do v1 sessions and mined tasks need migration, or is a clean start acceptable?
- Should D1-D5 be fixed in v1 so it can serve as the benchmark baseline for v2?
- Which of the relayed (not re-fetched) numbers must be re-verified before they justify a v2 decision?

## Sources

Re-fetched 2026-12-16:

- https://www.anthropic.com/engineering/infrastructure-noise
- https://arxiv.org/abs/2602.12670
- https://arxiv.org/abs/2605.09998 (abstract)
- https://arxiv.org/abs/2608.23552 (abstract)
- https://arxiv.org/abs/2512.24601 (abstract)
- https://arxiv.org/abs/2405.15793 (abstract only; ablation tables relayed from research/09)

Relayed from v1 docs, not re-checked:

- https://www.langchain.com/blog/improving-deep-agents-with-harness-engineering
- https://www.primeintellect.ai/blog/rlm
- https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/
- https://arxiv.org/abs/2602.10975
- https://arxiv.org/abs/2605.24110
- https://arxiv.org/abs/2510.04618
- https://arxiv.org/abs/2504.13171
