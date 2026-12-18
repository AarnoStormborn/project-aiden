# The Learning Loop: From Traces to Durable Improvements

Delta over `docs/research/03` and `07`: only what is new, changed, or wrong. "[choice]" marks a design
number with no published backing. "[inference]" marks my own reasoning.

## TL;DR

- **The default for model-written learnings must be "proposed", never "active".** Self-written skill
  packs cost 8 to 12 pp [1], LLM-written context files gave no gain at about 20% more cost [2], and
  repeated LLM consolidation can end below no-memory [3].
- **Keep raw traces as the source of truth.** A learning is a small, versioned, evidence-linked claim.
  Nothing ever rewrites the store wholesale.
- **User-authored learnings are the first thing to build.** Activation is immediate; the user is the
  approval. Model proposals feed the same review queue.
- **Small samples cannot show that a learning helps.** Detecting a 30% to 20% drop in user-correction
  rate needs about 293 sessions per arm. Show counts and evidence links, not a "helpfulness %".
- **The v1 eval gate passes harmful changes.** On 6 tasks a change that is truly 10 pp worse passes
  about 48% of the time (my computation, §5.3). "Passed" must split into blocked / no evidence /
  benefit.
- **Harness auto-optimisation results are weaker than they look.** One independent study finds +0.0
  on held-out Terminal-Bench 2.1 [4]; Meta-Harness searched and scored on the same 89 tasks [5].
- **Memory is a persistent injection channel.** Planted memory files keep attacking across sessions,
  and agents that refuse the payload often leave it in place [6]. Taint must be computed by the
  harness from trace spans, never declared by the model.
- **Prefer a deterministic check over prose** when a lesson can be expressed as a test, lint rule or
  hook. [inference]
- **Benchmark runs load an empty or pinned learning set**, recorded as a hash, or comparisons with
  other harnesses are contaminated.
- **No learning code exists in v1** (`aiden/learning/` is absent), so there is nothing to migrate.

## 1. What changed since the v1 research

| v1 claim | Status now | Evidence |
|---|---|---|
| "Skills with ≤3 modules beat bundles; split rather than merge; body < 300 tokens" (`docs/research/03-continual-learning.md:9,163`) | **Misread.** The ≤3 result counts skills supplied per task: 1 skill +18.0 pp, 2–3 +19.0, ≥4 +10.1. It does not argue for splitting. I found no source for 300 tokens. | [1] |
| Induce skills from the agent's own sessions | **Needs a gate.** Self-generated packs: −8.1, −11.3, −11.5 pp on three harnesses; curated on the same three: +18.2 to +24.8. Caveat: packs were written before solving, not distilled from verified trajectories. | [1] |
| "ACE works without labels" (`docs/research/03-continual-learning.md:119`) | **Partly.** Offline ACE without ground truth still gained (+8.0 average, finance); online ACE without it lost 3.4 pp on FiNER. | [7] |
| Refine every F turns and apply at turn boundary, roll back on regression (`docs/architecture/aiden-architecture.md:306,344`) | **Reverse the default.** Rollback-on-regression assumes a regression is detectable at personal scale. It is not (§5). | [3] |
| Usage counters `loads/succeeded` as a stand-in for a reward model (`docs/architecture/aiden-architecture.md:329`) | **Confounded.** Keep as exposure telemetry only. | [8] |
| Capability floor: refinement hurts weak models | **Holds, narrowly.** Body text: Flash-Lite variants underperform the 20% baseline; its own stated 13–33% range conflicts with that. Abstract says only "capability-dependent". One game domain. | [9] |
| Meta-Harness is "the formal counterpart to watch" | Gains are search-set gains on TB2 (76.4% on Opus 4.6); only a leakage audit, no held-out split. | [5] |

## 2. Negative results the design must answer

| Finding | Numbers | Design response |
|---|---|---|
| Consolidated memory decays [3] | GPT-5.4 fails 54% of ARC-AGI problems it had solved without memory, even consolidating from correct solutions; keeping raw episodes is competitive; optional retention about doubles accuracy vs forced consolidation | No automatic consolidation; always re-derive from raw spans |
| Delivered memory is mostly not used [8] | 8,000 SWE-bench Verified episodes, 3 memory systems: resolve rate within 0.4 pp of no memory; most entries irrelevant, most relevant ones unused | Log delivery and use separately |
| Experience-following and error propagation [10] | Agents imitate retrieved executions; mistakes compound | Store distilled claims, not transcripts; gate additions |
| Context files cost without clear gain [2] | LLM-written: success −0.5% (SWE-bench Lite), −2% (own set), cost +20–23%; developer-written +2.4% (p = 0.21). Agents do follow them; repo overviews did not help | Hard token budget; no auto-generated overviews; extra "always run tests" text is a cost |
| Skills can hurt [1] | 13 of 87 tasks negative, down to −7.4 pp: a heavy pipeline displaces a simpler path | Per-learning off switch; user can see what was loaded |
| Unreliable proposers [11] | Evolve agent predicted its fixes at 33.7% precision (random 6.5%) but regressions at only 11.8% (random 5.6%) | Never accept a proposer's "this is safe" as evidence |
| Greedy acceptance [12] | 30–42% false commits, 10–33% harmful edits (small Qwen models, prompt-level) | Anytime-valid paired test for any unattended acceptance |
| Harness evolution does not transfer [4] | TB2.1 held-out 63.2% to 63.2%; parallel sampling beats it at matched budget | Require held-out tasks and a matched-budget baseline |
| Skill misevolution [13] | All 21 agent×method combinations wrote unsafe skills, 15 carried harm into new sessions; checks at write and retrieval cut harm 21.3% to 4.0% | Screen at write **and** at load |
| Safety decay as memory accumulates [14] | Qualitative in the abstract | A learning can never widen permissions |
| Sleeper memory poisoning [15] | Fabricated memories written up to 99.8% of the time (GPT-5.5); attacker's action taken in 60–89% of successful retrievals | External-tainted evidence cannot auto-activate |
| Planted instruction files [6] | Single-probe attack success 23–63%; Opus 4.7 kept the planted rule in 96.7% of repeated-attack sequences while refusing the action | Integrity check on every load; repo-supplied files untrusted |
| Real compromise [16] | An npm `postinstall` rewrote every Claude Code `MEMORY.md`, global hooks and a shell alias | Store is not trusted just because it is local |

## 3. Positive evidence and the state of the art

| Method | What it shows | Takeaway for a local app |
|---|---|---|
| ACE [7] | +10.6% agent benchmarks, +8.6% finance with itemised delta updates | Keep itemised CRUD; drop unattended online curation |
| GEPA [17] (ICLR 2026) | Beats MIPROv2 by over 10%, up to 35× fewer rollouts than GRPO | Needs a metric and train/val set. Offline tool for tuning a prompt section; not for personal traces; no DSPy dependency |
| Agentic Harness Engineering [11] | TB2 69.7% to 77.0% in 10 rounds. Single-component swaps: memory +5.6, tools +3.3, middleware +2.2, system prompt −2.3 | Structured state and tools beat prompt prose. Same-benchmark search, so discount per [4] |
| Self-Harness [18] | Accepts an edit only if neither held-in nor held-out passes drop and one rises; held-out rose in all 9 model-benchmark pairs | Adopt the two-split, no-trade-off rule |
| Trace2Skill [19] | Parallel success and error analysts merge many trajectories into one skill directory; gains transfer across models | Distil from **many** traces with outcome labels, not one session. Abstract reports no negative transfer |
| Evidence-linked memory [20] | Lessons that link to their trajectory reduce memory-induced degradation (no numbers in abstract) | Give the agent the evidence pointer, not just the lesson |
| Experience reuse [21] | Abstract procedures transfer better than detailed traces (search summary only) | Write the rule, link the trace |

Automated harness optimisation belongs in the benchmark and self-update lane (git branch, held-out
split, human merge), not in the interactive app's learning loop. [inference]

### 3.1 How shipping products consolidate (as of December 2026)

| Product | Mechanism | Lesson |
|---|---|---|
| Claude Code auto memory [22] | On by default; `MEMORY.md` index loaded to 200 lines or 25 KB; topic files; plain files the user edits | Hard index budget with an error when exceeded |
| Claude Managed Agents "Dreams" [23] | Research preview; reads a store plus 1–100 sessions, writes a **separate** store; input never modified | Consolidation produces a proposal, never an in-place rewrite |
| Codex memories [24] | Background job on idle chats; skips short ones; redacts secrets; option to exclude chats that used MCP or web search; rules belong in `AGENTS.md` | Taint exclusion as a setting; memory is not policy |
| OpenClaw dreaming [25] | On by default; score, recall-count and query-diversity gates; drops untrusted candidates before the prompt; rejects a rewrite losing over 25% of entries; diary file | Structural taint filter plus loss guard |

**Human feedback.** Grading changes the grader's criteria [26], so tags stay free-form. CIPHER infers
preferences from user edits [27] (simulated users, writing tasks; I found no coding-agent equivalent).
LangChain treats traces as the common substrate for learning [28] (excerpts only).

## 4. Pipeline design

```
 TRACE STORE (append-only, raw, never summarised in place)
     |
     |-- signals (deterministic, free) --> PROPOSER (model, idle/session end) --+
     |                                                                         |
     |-- trace page: annotate span --> "Learn from this" (user) ---------+     |
                                                                         v     v
                             G0 lint -> G1 provenance+taint -> G2 screen -> REVIEW QUEUE
                                                                         |
                                                     approve / edit / reject (tombstone)
                                                                         v
                                              LEDGER (append-only events, versioned bodies)
                                                                         |
                          assembler (budgeted, frozen per session) <-----+
                                        |
                          learning.injected / opened / check.run --> back into the trace
                                        |
                          replay cases / suite (on demand) --> evidence level
```

### 4.1 Three objects, not one

| Object | Changes behaviour? | Made by | Purpose |
|---|---|---|---|
| **Annotation** | no | user | cheap judgement on a span: `good`, `bad`, `note`, free tags |
| **Learning** | yes | user or model | a claim injected or executed in later sessions |
| **Case** | no | derived from a trace | replayable test used to measure learnings |

Code, tool and extension changes are **not** learnings; they go through the self-update lane.
### 4.2 Learning object

```yaml
id: lrn_<ulid>
version: 3                 # versions are immutable
kind: rule                 # rule | fact | skill | check
scope: project             # session | project | user
title: "Use the repo's test runner"
body: "..."                # skill: standard SKILL.md folder; check: command + expected result
trigger: {type: globs, value: ["tests/**"]}   # always | globs | tool_prefix | error_regex | description
origin: model              # user | user_edited | model | imported
taint: tool_output         # trusted | tool_output | external ; computed by the harness
evidence:
  - {session: s_..., entries: [e1, e2], excerpt: "<=500 chars, redacted", sha256: "..."}
expected: "next time, runs `uv run pytest`, not bare `pytest`"   # one observable
proposer: {model: "...", prompt_version: "..."}
verified_on: []            # model ids with replay or suite results
status: active
evidence_level: E1
review_by: 2027-03-01      # [choice] 90 days
```

| Kind | Loaded as | Use when | Extra gate |
|---|---|---|---|
| `rule` | short directive in the learnings block | preference or behaviour policy | token budget |
| `fact` | retrieved on trigger | project truth that can go stale | `review_by`, supersede link |
| `skill` | name+description always, body on demand | multi-step procedure | load test: does the agent open it? |
| `check` | executed by the harness at a hook point | anything verifiable | it is code: diff review and approval policy apply |

| Scope | Lifetime and storage | Who may write |
|---|---|---|
| `session` | dies with the session; may be model-written without review (working notes) | agent, user |
| `project` | `~/.aiden/projects/<key>/learnings/`, outside the working tree | approved proposals, user |
| `user` | `~/.aiden/learnings/` | explicit user action only |

Learnings or skills found **inside a repository** are imports: taint `external`, approve on first use
and again whenever the content hash changes. Exporting to the repo is an explicit user action.

**Evidence link.** `(session_id, entry_ids, excerpt, sha256)`. v1 entries already carry ids
(`aiden/session.py:54`). The excerpt is copied so the learning survives session deletion; the viewer
marks evidence "missing" or "hash mismatch". A model proposal whose ids do not exist or whose excerpt
does not match is discarded automatically.

**Taint** is the worst source among the evidence spans: user message or user edit is `trusted`; repo
file or command output is `tool_output`; web or MCP result is `external`. A model that paraphrases a
web page keeps `external`. [inference: span-level taint over-marks, which is the safe direction]

### 4.3 Status lifecycle

```
proposed --approve--> active --unused / review_by passed / model changed--> stale --> retired
   |                    |  ^
   |                    |  +-- reinstate
   |                    +--- user flags harm ----------> suspended --> retired
   +--reject--> rejected (fingerprint kept; blocks re-proposal)
   +--30 days--> expired                                 [choice]
 any --out-of-band edit, hash mismatch, taint violation--> quarantined
```

`evidence_level` is separate from status, and the UI shows it on every learning:

| Level | Meaning | Allowed wording |
|---|---|---|
| E0 | model-proposed, unreviewed | "proposed" |
| E1 | user wrote or approved it | "approved" |
| E2 | replayed on its origin case | "fixed this case x/5 vs y/5" |
| E3 | suite run, no evidence of harm | "no harm detected (n = …)" |
| E4 | paired suite test shows benefit | "improves (n = …)" |

### 4.4 Two authoring paths

**User path (trace page).** Select spans, "Learn from this". Form: kind, scope, trigger, text,
expected observable. A "draft it" button asks the model for wording; the result is `user_edited`.
Saving activates at E1. Annotations grouped by tag give the error-analysis view ("tagged
`wrong-test-command` 4 times") from which the user writes one learning.

**Model path.** Do not reflect on every turn or on whole sessions. Trigger on deterministic signals:

| Signal (from trace) | Typical learning |
|---|---|
| user message correcting the previous turn, or thumbs-down | rule, fact |
| approval denied | rule |
| same tool error repeated, then a different command succeeds | fact, skill |
| check or test goes fail to pass after a change of approach | skill, check |
| agent-written file later edited or reverted by the user (needs file-hash tracking) | rule |

The proposer runs at idle or session end on a window around the signal, and receives the active and
rejected learnings so it can return "nothing". Limits [choice]: at most 3 proposals per session, queue
of 20. Human review is the bottleneck, so a short queue is a feature. It must propose a `check` when
the lesson is verifiable. It cannot write to the store; the harness writes validated proposals.

### 4.5 Gates

| Gate | Test | Automatic |
|---|---|---|
| G0 lint | schema, size, secret scan, duplicate and tombstone match | yes |
| G1 provenance | evidence ids exist, hashes match, taint computed | yes |
| G2 screen | rejects or flags text asking to fetch URLs, send data, skip approvals, edit hooks or shell config. A heuristic, not a boundary | yes |
| G3 human | required for anything that outlives its session; `external` taint shows the source span and requires retyping or editing the text | no |
| G4 replay | optional for `rule`/`fact`, recommended for `skill`/`check` | on demand |
| G5 suite | required before a learning ships as a harness default | on demand |

Invariant: **the approval and permission system never reads learnings.** No learning can allow a
command, host or path.

Integrity: each activation records the body hash in the ledger; the assembler loads only matching
bodies, so an edit made by `bash` or a package script quarantines the entry. An attacker running as
the same user can rewrite the ledger too; signing it with a keychain-held key raises the bar but is
not a sandbox. [inference]

### 4.6 Injection

1. The base system prompt is immutable. The learnings block is a separate section after it,
   **assembled once at session start and frozen**, for prompt-cache stability and reproducibility. A
   learning approved mid-session arrives as an appended message.
2. Budget [choice]: 1,500 tokens for `rule`+`fact`; skill metadata 2,000; at most 3 skill bodies per
   task (matches the 2–3 optimum in [1]). Over budget: drop by narrowest match last, and **say so in
   the trace**.
3. Selection is deterministic first (scope, globs, tool prefix, error regex), then description match.
   No embeddings in the first version. Error-regex learnings inject at point of use, next to the error.
4. Framing: "Notes from earlier sessions. They may be stale. The user's current instructions and the
   repository state take precedence." Each item carries its id so the agent and user can open the
   evidence [20].
5. Emit `learning.injected {id, version, reason, tokens}` and `learning.opened`. The session header
   records `learning_set_hash`, model id, harness version, commit and dirty flag. v1 comments promise
   a state hash (`aiden/config.py:27`) but the session header stores only `harness_version`
   (`aiden/session.py:125`).

### 4.7 Rollback

All rollback is appending ledger events: disable one item, point back to an earlier immutable version,
or restore the set as of a date. Blast radius = sessions whose `injected` events contain `id@version`.
Proposals whose evidence sessions loaded a bad learning are flagged "derived under lrn_x". A setting
and a CLI flag run with no learnings. Rollback does not undo file changes made while a learning was on.

## 5. Measuring usefulness, honestly

### 5.1 Three tiers

| Tier | Signal | What it can claim |
|---|---|---|
| Exposure (always on) | injected, opened, check fired/passed, user "helpful"/"harmful" flag, correction after injection | where it was used. **Never** effectiveness |
| Case replay (on demand) | worktree at the originating commit plus captured dirty diff, same user message, k = 5 runs with and 5 without | "changes behaviour on the case it came from" |
| Suite (on demand or before shipping) | paired tasks, with vs without | benefit or harm, with stated power |

"Replayable" in the trace page means viewing a session step by step. **Re-executing** one is a
different feature: it needs the repo state and breaks on network or shell side effects. v1
checkpoints do not cover shell changes (`AGENTS.md`, "Shell commands"). Do not promise re-execution
for arbitrary sessions.

### 5.2 What small counts can say

| Observation | 95% statement (my computation) |
|---|---|
| 3 helpful, 0 harmful | true rate 40–99% (uniform prior) |
| 9 helpful, 1 harmful | 59–98% |
| 18 helpful, 2 harmful | 70–97% |
| 0 harms in 10 loads | harm rate could still be 26% (one-sided) |
| 0 harms in 30 loads | 9.5% |
| replay 5/5 vs 0/5 | one-sided Fisher p = 0.004 |
| replay 4/5 vs 1/5 | p = 0.10, not conclusive |

Counts are also confounded (which tasks load it, who flags it). Unbiased online estimates need random
hold-out; at about 293 sessions per arm for 30% to 20% (1,251 for 30% to 25%) a single user will
rarely get there. Log eligibility so it stays possible; do not build the experiment yet.

### 5.3 Suite power and the gate

Assumption: independent paired tasks, 20% of them discordant between arms.

| Paired tasks | P(v1-style gate passes), true effect 0 / −5 / −10 pp | Power of one-sided exact McNemar, +5 / +10 / +20 pp |
|---|---|---|
| 6 | 70 / 59 / 48% | ~0 / ~0 / ~0 |
| 15 | 62 / 45 / 28% | 1 / 4 / 16% |
| 30 | 58 / 34 / 14% | 6 / 17 / 74% |
| 100 | (not computed for the v1 rule) | 23 / 68 / 100% |
| 200 | (not computed) | 42 / 93 / 100% |

The v1 rule is `delta >= 0` plus a 3 pp floor (`aiden/eval/report.py:255`; seed count only adds a
note, `:292`). The first column counts only the delta rule; cost and infrastructure checks are extra.

Therefore:
- Report three verdicts: **harm detected** (block), **no evidence either way** (human decides),
  **benefit detected**. Only the third is called an improvement.
- Any unattended acceptance uses a paired anytime-valid test. With the PACE rule (bet 0.5, α = 0.05)
  at least 8 straight discordant wins are needed (1.5^8 ≈ 25.6 > 20) [12]. Six paired instances can never
  auto-accept, which is correct.
- Asymmetric policy [choice]: suspend on weak evidence of harm (one harm flag on a model learning,
  two on a user one, with a notice); promote only on strong evidence.
- Results are per model. On model change, mark `verified_on` mismatched and keep the learning at E1.

### 5.4 Benchmarks against other harnesses

Default for any benchmark run: learnings off. A "with learnings" arm is allowed if the set is frozen
beforehand, built from tasks disjoint from the test tasks, published by hash, and reported as a
separate configuration. Otherwise the comparison measures leakage [4].

## 6. Consolidation

- Manual "Review my learnings" action first; no scheduled rewrite.
- Output is a **diff of proposals** (merge, supersede, retire), each approved individually, matching
  the separate-output pattern in [23].
- Inputs are raw evidence spans plus current items, never a previous summary [3].
- Guards: a batch may not remove more than 25% of items [25]; pinned and user-authored items are never
  rewritten by a model.
- Free maintenance (no model): expire proposals, mark unused or past-`review_by` items stale, detect
  dead globs and missing evidence.

## 7. Build order

| Phase | Ships | Needs from the trace schema |
|---|---|---|
| L0 | ledger, `rule`/`fact`, injection, `injected` events, set hash, kill switch | stable entry ids |
| L1 | annotations, "Learn from this", tags view, rollback UI | span selection, content hashes, source type per span |
| L2 | signal detectors, proposer, review queue, skills, `check` | user-edit detection, approval and error events |
| L3 | cases, replay runner, suite verdicts | commit + dirty diff at turn start |
| L4 | consolidation proposals; offline prompt optimisation in the self-update lane | none new |

L0 and L1 are useful with no model-written learning at all.
## Implications for Aiden v2

**Adopt**
- Three objects (annotation, learning, case) and four kinds; append-only ledger; immutable versions.
- Harness-computed taint and evidence hashes; rejected-proposal tombstones.
- Human approval as the only route to persistence; `session` scope is the sole unreviewed exception.
- Standard `SKILL.md` for skills; learnings core small enough that proposer, replay and consolidation
  can be extensions. Ledger, injection events and taint stay in core, since an extension cannot be
  trusted to provide them. [inference]
- Self-Harness's two-split non-regression rule [18] and an anytime-valid test [12] for unattended
  changes.

**Skip**
- Unattended online curation and nightly auto-consolidation [3][7]; auto-generated repo overviews [2].
- Helpful/harmful ratios as a retirement or ranking oracle [8].
- DSPy/GEPA/Meta-Harness inside the app; vector or graph memory; fine-tuning.
- Automated harness search as evidence of generality [4][5].

## Open questions

1. Should `session`-scope model notes survive resume? If so they are persistent memory and need G3.
2. Will the review queue be used? Track approve/reject/expire; if most expire, proposer off by default.
3. Which signals yield accepted proposals? I found no published precision for these triggers.
4. Is `check` a learning kind, or simply an extension hook with provenance?
5. Can the desktop shell hold a ledger signing key that the agent's `bash` cannot read?
6. How much repo state to capture per turn for cases without copying secrets or large files?
7. Does this help on frontier coding models at all? [8] suggests memory often changes nothing
   measurable; the honest v2 claim is inspectability and user control, not a score gain.

## Sources

Read as abstracts or partial HTML through a summarising fetcher; re-check figures before reuse.

1. SkillsBench v4: https://arxiv.org/abs/2602.12670 , https://arxiv.org/html/2602.12670v4
2. Evaluating AGENTS.md v3: https://arxiv.org/html/2602.11988
3. Useful Memories Become Faulty: https://arxiv.org/abs/2605.12978
4. Rethinking the Evaluation of Harness Evolution v4: https://arxiv.org/html/2607.12227
5. Meta-Harness: https://arxiv.org/html/2603.28052
6. Bad Memory: https://www.alphaxiv.org/abs/2607.14611
7. ACE v3: https://arxiv.org/html/2510.04618
8. Delivered, Not Used (MemUse): https://arxiv.org/abs/2611.01718
9. Continual Harness: https://arxiv.org/html/2605.09998
10. Experience-following behaviour: https://arxiv.org/abs/2505.16067
11. Agentic Harness Engineering: https://arxiv.org/html/2604.25850
12. PACE: https://arxiv.org/html/2606.08106
13. Practice Makes Unsafe (skill misevolution): https://arxiv.org/abs/2608.12851
14. Your Agent May Misevolve: https://arxiv.org/abs/2509.26354
15. Sleeper memory poisoning: https://arxiv.org/abs/2605.15338
16. Cisco, Claude Code memory compromise: https://blogs.cisco.com/ai/identifying-and-remediating-a-persistent-memory-compromise-in-claude-code
17. GEPA: https://arxiv.org/abs/2507.19457
18. Self-Harness: https://arxiv.org/html/2606.09498
19. Trace2Skill: https://arxiv.org/abs/2603.25158
20. Evidence-linked memory (WikiTrace): https://arxiv.org/abs/2611.14320
21. Experience reuse study: https://arxiv.org/html/2604.27003
22. Claude Code memory docs: https://code.claude.com/docs/en/memory
23. Claude Dreams docs: https://platform.claude.com/docs/en/managed-agents/dreams
24. Codex memories docs: https://learn.chatgpt.com/docs/customization/memories
25. OpenClaw dreaming: https://docs.openclaw.ai/concepts/dreaming
26. Who Validates the Validators: https://arxiv.org/abs/2404.12272
27. CIPHER/PRELUDE: https://arxiv.org/abs/2404.15269
28. LangChain, Continual learning for AI agents: https://www.langchain.com/blog/continual-learning-for-ai-agents
