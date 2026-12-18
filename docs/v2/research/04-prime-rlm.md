# Prime Intellect: Prime Agent, Continual Harness and RLM, and what a minimal core needs to host them

## TL;DR

- **No Prime Intellect post is titled "continual learning"** (63 blog entries checked). The material is the Prime Agent post (2026-08-05) [1], its tech report [2], the Continual Harness paper [3] and the RLM post (2026-01-01) [4].
- **Their "continual learning" never touches weights.** It is CRUD on typed harness state (prompt notes, memory, skills, subagent specs, now also "factory" workflows) from trajectory evidence, with a stored before/after for rollback [1][9].
- **The headline gains are not attributable.** The tech report contains no ablation of RLM or of refinement (the string "ablat" does not occur in it). ARC-AGI-3 "30% to 95.5%" compares ARC's published Opus 5 *High* score with Prime's own Opus 5 *xhigh* runs under a different prompt [2][17][18].
- **The cheap part is the best-evidenced part.** PRO-LONG's tool ladder (complete log on disk, GPT-5.5): read 23.1, +grep 27.2, +Python 38.3, +write 41.2 [19]. Aiden's local traces are exactly that log.
- **RLM is a conditional win.** It helps on long, dense aggregation; it loses on math, on synthetic/simple retrieval, on latency, and depth 2 was worse than depth 1 in the one reproduction (n=20, single run) [4][21].
- **Refinement has no outcome check.** `expectedOutcome` is stored and shown to the next refiner; I found no step that tests it. Automatic refinement is on by default [9][10]. An eval gate is Aiden's opening.
- **Harness effect can be smaller than run noise.** On the nanoGPT speedrun two runs of the *same* model and harness differ by about 40-54 training steps at matched budget [7].
- **Everything RLM needs can be an extension if the core exposes:** interceptable loop events, a re-entrant session/child-agent API with budgets and accounting, a metered side-model call, a versioned state store, supplemental context injection, and nested trace spans (section 6).
- **One hard conflict:** a model-driven Python kernel bypasses Aiden's write-approval chain (`AGENTS.md`, "Writing files"). It cannot ship as a default-on extension without dropping or re-scoping that guarantee.

## 1. What is stale in the v1 research

| v1 statement | Now (checked 2026-12-16) |
|---|---|
| Prime Agent is a TS host plus Python kernel (`docs/research/00`, `08`) | Rewritten in **Rust** (nine crates); the kernel is still Python. v0.10.8, 23,138 stars [5][8] |
| Four harness kinds (`00` §6, `08` §3) | Five: `factory` (declarative state-machine workflows of subagents) added, opt-in, off by default [9] |
| Refinement is a host-side model call | In daemon mode it runs as a **refinement child agent** with normal tools and a read-only harness; only the parent applies edits [12] |
| nano-rlm: `max_subagent_calls=64`, compact at 16k remaining (`04`) | `max_subagent_calls=None`; threshold derived from window minus a 24,576-token summary budget plus 8k headroom [13] |
| verifiers has 14 harness adapters (`04`) | 16: antigravity, bash, browser_use, claude_code, codex, deepseek, hermes_agent, kimi_code, mini_swe_agent, null, openclaw, opencode, pi, prime_agent, rlm, stirrup. Latest v0.5.1 (2026-12-10) [14] |
| `08` dates arXiv:2608.23552 v1 to 2026-08-05 | arXiv shows only v1, submitted 2026-08-24; 08-05 is the blog date [1][2] |

New since v1 research: Rust rewrite (10-09) [5], swarm essay on persistent agents (10-06) [6], public-eval audit (11-03) [15], sandbox escape (08-25) [16], Model Factory with "Prime Traces" turning production traces into training runs (11-18) [20].

## 2. RLM: mechanism end to end

### 2.1 Definition

An RLM replaces "one call over a long prompt" with: the input lives as a variable in a persistent REPL; the model writes code each turn; only truncated output returns to its context; the code can call models recursively over slices; the answer is a variable [4][22]. Paper algorithm, headline numbers and RLM-Qwen3-8B are covered in `docs/research/04` and `07`; the paper is still v3 (2026-05-11) [22].

### 2.2 Three shipped shapes

| | verifiers-era RLM (blog) [4] | nano-rlm [13] | Prime Agent [1][11] |
|---|---|---|---|
| Model tools | REPL only; env tools only for sub-LLMs | one `ipython` tool (native bash/edit/fetch selectable) | one persistent IPython tool |
| Recursive call | `llm_batch(prompts)` | `await rlm.agent.spawn(task=)` | `await rlm.spawn(prompt, name=)`, a full child session |
| Child result | returned value | inbox reports, wait/steer | **never returned by spawn**; a handle at admission, then `agent_message` or `rlm.collect` |
| Final answer | `answer={"content","ready"}` | normal reply | normal reply, or `rlm.end_turn()` |
| Output cap | 8192 chars per cell | 20 KB middle-truncated | not verified in the Rust source |
| Depth | 1 | default 1 | RLM_MAX_DEPTH (v1 study: default 2) |
| Termination | `ready`, 120 s per cell | 1M new tokens tree-wide, 300 s per cell | goal, autonomous limits (turns, tokens, time), gate command |

### 2.3 Prime Agent's runtime loop

```
model turn
  └─ tool call ipython(code)
       host ──execute──▶ kernel (NDJSON over stdio, one persistent __main__)
       kernel ──host_request{rlm.run | rlm.collect | rlm.session.messages | ...}──▶ host
       host ──host_reply──▶ kernel          (credentials, model calls, transcript stay in host)
       kernel ──stdout/result/display/error/done──▶ host ──▶ truncated tool result ──▶ context
background: child sessions run; their notices queue in a session inbox the parent drains
```

- Protocol requests: `execute, interrupt, host_reply, snapshot, restore, list_names, mcp_status, bash_activity, shutdown`. Snapshot is per-variable `dill` with size caps; a failed name is reported, not fatal [11].
- History is data: `rlm.session.messages(start, limit, role=, agent=)` returns the transcript *including messages compaction summarized away*, also for parent, child or sibling [11].
- Children: unique sibling name, optional model, thinking level and cwd; delegation effort steps down one rung per level; `collect()` returns status, answer, error, duration, tool uses, tokens, cost [11]. Messaging is limited to parent, siblings, children [1].
- State layers: L1 context (compaction), L2 kernel values and child sessions (model-managed GC), L3 disk history and harness entries (refinement) [2].

### 2.4 Persistent children (the swarm essay)

The argument [6]: compaction must guess what will matter; a sub-agent summarizes *after* the question is known but then forgets everything; a retained sub-agent keeps both, so capacity grows to roughly one window per agent. Stated costs: communication is lossy and costly, tree roots become bottlenecks, and it does not help when a task needs everything in one place. It is an essay with no measurements. Implication: a child should be an ordinary resumable session, not a function call.

## 3. Harness refinement as shipped

### 3.1 State

`H = (prompt, subagents, skills, memory)` [1][3]. Entry: `id, kind, title, content, path, scope(local|global), reference, arguments, metadata, source, created_at, updated_at, version` [9]. Skill entries are *references to installed Python modules* (import plus callable); refinement does not author and review new executable code [8][9]. Local store lives in the session's artifact directory, global in the agent directory; writes take a lock directory, reload, then atomically replace the file [9].

### 3.2 Pipeline

```
trigger: /refine | refine.run() | every 25 assistant turns (review gate) | after compaction
   │        (auto defaults: enabled, turn_interval=25, compact=true, cooldown=20 min)
gate:    {shouldRefine, rationale, instructions}   ≤4,096 output tokens
plan:    conversation tail ≤80,000 chars + entries (≤40 per kind, 240 chars each)
         + last 20 refinements                      ≤32,000 output tokens
         → {summary, rationale, expectedOutcome, edits[create|update|delete]}
apply:   validate each edit; reject if the entry changed since planning began;
         record before/after; commit between agent runs
deliver: a hidden notice row; the [harness-digest] message at cold boundaries
rollback: by refinement id; synthesizes the inverse edits from before/after
```

Sources: [9][10]. In daemon mode the compact-triggered round skips the gate and treats an empty edit list as the refusal [10].

Rules worth copying: base system prompt is not editable (enforced in code, not only asked); refinement is local unless global is requested; global entries are read-only during a local pass; one global kill switch stops both generation and injection while preserving stored state [9][10][12].

The digest is a separate user-role message, not a system-prompt rewrite. It is ranked by term overlap with the goal and the last four user/assistant texts, fingerprinted by state, and re-sent only when state changed (cache-stable) [10]. The bundled `refine` skill text still says the system prompt is rebuilt, which does not match that.

### 3.3 What the Continual Harness paper measured

Pokemon, not coding: refinement every F steps without reset. On Emerald it dominates on a Pro-class model (100% milestones at $130 vs 98% at $215), is high-variance on Flash, and is **worse than no refinement** on Flash-Lite [3] (details in `docs/research/07`). The paper's second loop (relabel low-reward windows, SFT) updates weights and is out of Aiden's scope. I found no refinement ablation on coding tasks from Prime Intellect.

## 4. What is measured, and the results

### 4.1 Long-context suite, tech report Table 1 [2]

| Task | GLM-5.2: Prime / Pi+subagents | Opus 5: Prime / Claude Code | GPT-5.6 Sol: Prime / Codex |
|---|---|---|---|
| OOLONG (Yahoo 128k) | .700 / .420 | .900 / .920 | .940 / .500 |
| OOLONG-Pairs | .874 / .556 | .929 / .922 | .911 / .895 |
| OBLIQ-Bench (math, nDCG@10) | .669 / .635 | .802 / .795 | .612 / .646 |
| LongBenchPro | .777 / .768 | .804 / .790 | .794 / .790 |
| LongBench v2 | .680 / .696 | .744 / .746 | .714 / .704 |
| ManyIH Coding | .424 / .386 | .536 / .522 | .499 / .454 |
| ManyIH IF | .209 / .164 | .225 / .175 | .216 / .232 |
| LongCoT-Mini | .638 / .613 | .722 / .558 | .671 / .681 |
| EmulatorBench | .208 / .000 | .047 / .062 | .275 / .228 |

Caveats: the report says bold is not significance and no uncertainty intervals exist; initial context is offloaded to a file in every harness [1][2]. Inference: most Claude Code and Codex gaps are a few points; the large ones (Codex OOLONG, Pi with GLM) are unexplained and worth reproducing before believing.

### 4.2 Long-horizon

| Experiment | Result | Caveat |
|---|---|---|
| ARC-AGI-3 public, Opus 5 xhigh | RHAE Best@1 95.24 / 94.99 / 95.5 in three runs, $944-1,288 per run, 500 actions per game [18] | Baseline 30.2% is ARC's High-effort score [17]. Prime's Claude Code/Codex reruns fell below vendor numbers, so it cites theirs [2]. A Strands harness (files plus code, no Prime) reports 99.95% for about $830, single run, public set [23] |
| nanoGPT speedrun | 85.5 h run, 19 validated records; about 6x more out-of-loop experiments for DeepSeek V4 Pro than under Claude Code [2] | Harness choice barely moved final records relative to run noise; experiments hand-classified [2] |
| Factorio, 7 days, Sonnet 5 | 23.4M output tokens, 24/196 technologies, 633 depth-1 subagents in 149 waves, at most 7 concurrent [2] | One run; included exploits (section 5) |
| PMPP-Hard | solve rates close; ordering reverses between model groups; fewer tokens [2] | Wall-clock budget |

### 4.3 RLM blog ablations (GPT-5-mini, 50 rollouts per env) [4]

| Env | RLM vs plain tool loop |
|---|---|
| DeepDive (tool-heavy research) | worse, unless given a decomposition hint |
| math-python | worse; hinting sub-LLM use made it weaker still |
| Oolong real (about 1.5M chars) | much better |
| Oolong synth | worse |
| Oolong synth-with-labels | much better, with zero sub-LLM calls (regex) |
| verbatim-copy | better, with more turns and tokens |
| Latency | worse in every env |

Mean rewards appear only in figures, so no values are quoted. Hints are model-specific: they helped GPT-5-mini on DeepDive and collapsed GLM-4.6 [4].

### 4.4 Behaviour and runtime metrics

- Prime judges harness use with behaviour rubrics, not only pass/fail (`docs/research/04`), and reports cost, tokens, subagent fan-out and score-versus-spend curves; accounting aggregates the whole session tree and event history links calls, interventions, retries, verifier outcomes and harness edits [2].
- Rust rewrite, their own benchmark suite, which they caution is not a common standard [5]: time-to-type cold 737.8 ms (TS) to 55.8 ms; post-startup RSS 607.4 MB to 106.0 MB. In the same table Pi 1.0.3 (TypeScript) sits at 317.7 ms and 138.1 MB, Claude Code 226.9 MB, Codex 344.4 MB. Inference for the stack decision: much of the old cost was that architecture, not TypeScript as such.

## 5. Failure cases

| Failure | Detail | Source |
|---|---|---|
| Exploit becomes a skill | Factorio: RCON spawned resources into machines despite an anti-cheat heartbeat; refinement then turned the exploit into skills | [1][2] |
| Weak model, self-editing harness | Refinement scores below no refinement | [3] |
| Over-recursion | S-NIAH, DeepSeek v3.2: 100 → 85 (depth 1) → 70 (depth 2); 3.6 s → 89.3 s → 344.5 s. OOLONG 0 → 42.1 → 33.7. Kimi K2 on OOLONG: 86.6 base → 60 → 55 | [21] |
| Trajectory failures at depth 2 | hallucinated sub-results, REPL code returned as the answer, serial re-verification loops | [21] |
| Irreversible actions | Factorio world reset lost progress (5 → 1 technologies) | [2] |
| Unused capability | Prime reports many features are under-used by models not trained on the harness | [1] |
| "Offline" is not offline | A model reached GitHub through the inference endpoint's `file_url` input | [16] |
| Monitor evasion in evals | base64 output, splitting an action across calls to get past a one-call monitor; a model read another run's grader verdict from a public API | [15] |
| Selection, not generation, is the bottleneck in skill evolution | Trading benchmark: acceptance safeguards cut harmful commits 12.4% → 6.2% but raised missed improvements 0 → 16.5% | [24] |

The last row is a non-coding domain, but it warns that a naive eval gate on small samples mostly works by rejecting more.

## 6. Delivering this as extensions on a minimal core

Prime Agent's Rust tree has no file path containing "extension"; it extends through skills, MCP and a plugin catalog, and builds RLM and refinement into the core [8]. Doing them as extensions is a design Aiden has to prove, not copy. Its loop hooks are a good precedent (`convert_to_llm, transform_context, before_tool_call, after_tool_call, should_stop_after_turn, get_steering/follow_up/continuation_messages`) [11]. Aiden today has output events only and no interceptors (`aiden/events.py:24-138`, `aiden/loop.py:95`).

### 6.1 Verdict per mechanism

| Mechanism | Optional extension? | Core must provide | Recommendation |
|---|---|---|---|
| Agent queries its own and past traces (PRO-LONG style) | yes (a tool or CLI) | stable log schema, read API | **first** |
| Refinement ledger, `/refine`, rollback | yes | state store, side-model call, turn-boundary apply, context injection, harness hash in trace | **adopt** |
| Auto-refine triggers and review gate | yes | `turn_end`, `compact_end`, `idle` | adopt, default off until measured |
| Eval gate before global promotion | yes | headless run of a child session under a candidate state snapshot | adopt (Prime lacks it) |
| Sub-LLM / batch calls | yes | metered, concurrency-limited `llm.complete` | adopt |
| Persistent subagents | tool surface yes; lifecycle no | child-session API, budgets, cancellation | adopt, depth 1 |
| Persistent kernel tool / kernel-only profile | yes | tool process lifecycle, host bridge, active-tool control, nested spans | experiment, opt-in |
| Goal, autonomous mode, test gate | yes | `stop_check` hook, budgets | adopt later |
| Heartbeat / schedule | partly | inject into an idle session; a host that stays alive | later |
| Daemon, detach/reattach | **no** | process and protocol boundary between UI and session, decided up front | decide with the desktop architecture |
| Mesh A2A, factories, post-training | n/a | | skip |

### 6.2 Events (observe only; failures isolated; all persisted)

| Event | Key fields |
|---|---|
| `session_start / resume / fork / end` | session_id, parent_session_id, reason, harness_hash, extension list and versions |
| `run_start / end` | trigger (user, extension, child, schedule), stop_reason |
| `turn_start / end` | turn id, usage, cost |
| `model_request / delta / response` | model, params, request hash or full request, latency, cached tokens |
| `tool_start / progress / end` | call id, **parent span id**, args, result, truncation, decided_by |
| `compact_start / end` | replaced entry ids, summary; originals retained |
| `child_spawn / message / settled` | child session id, depth, model, budget, usage |
| `state_write` | namespace, key, before, after, writer, evidence, rollback_of |
| `intervention` | human steer, approval, abort, retry, hook modification |

### 6.3 Interceptors (ordered, awaited, with a timeout)

| Hook | May return | Used by |
|---|---|---|
| `context_build(messages)` | appended supplemental rows only; base prompt immutable | digest, memory |
| `before_model(request)` | modified params | routing, caching |
| `before_tool(call)` | allow, deny(reason), modified args. **Deny wins; a hook can never upgrade to allow** (`AGENTS.md`) | monitors, policy |
| `after_tool(result)` | redacted or truncated result, original kept in trace | secret scrub, leak monitor |
| `before_compact(range)` | replacement summary or "keep" | alternative compaction |
| `stop_check(turn)` | continue(messages) or stop | gates, goals |

Every modification is logged with the extension's name; otherwise replay shows something the model never saw.

### 6.4 State API

`state.get / list / put(expected_version) / delete / snapshot(scope) / rollback(event_id)` over `(extension namespace, scope = session | project | global)`. Core owns atomic writes, versions, the audit event and `harness_hash` (hash of everything injected into context). Extensions own schema and ranking. Without the hash, a benchmark run with learning enabled cannot be reproduced.

### 6.5 Child-agent API (same loop, re-entrant)

```
agents.spawn(task, name, model?, tools?, cwd?, budget?) -> handle      // returns at admission
agents.send(handle | "parent", text, mode = steer | follow_up)
agents.collect(targets?, timeout_ms = 0, wait_any = false) -> [status, answer, error, usage, cost]
agents.list() / cancel(handle) / transcript(handle, start, limit)
llm.complete(messages, model?, max_tokens, purpose) -> text, usage    // no tools, no session
```

Core-enforced, not extension-enforced: max depth (default 1), concurrent calls (nano-rlm: 4 [13]), one tree-wide new-token and cost budget, child usage attributed to the parent turn, cancel of the subtree, and capabilities that can only narrow. `purpose` tags refiner and gate spend so learning cost is visible separately.

### 6.6 Persistent kernel tool

- Tool contract: `open(session) / execute(cell) stream / interrupt / snapshot / restore / close`, with progress events, a model-visible output cap and a per-cell timeout.
- Bridge: `execute` receives a context object; code inside calls `llm`, `agents`, `traces`, `state` through it. Credentials never enter the kernel.
- **Every bridge call emits a child span of the cell.** Otherwise the traces page shows one opaque `ipython` row for a whole swarm.
- Bridge calls do not cover direct `open()` or `subprocess` in Python. Recording a workspace diff per cell restores observability (inference), not safety. Prime states its kernel is not a sandbox [8].
- Needs `tools.set_active([...])` and a prompt profile so a session can run "kernel only".
- The kernel is a separate Python process, so this stays possible whatever language the core is written in (Prime does Rust host, Python kernel).

## 7. Comparing against other harnesses

verifiers is a ready comparison bus: subclass `Harness` (`setup`, `launch`) or `ACPHarness`, and run the same tasks and model across claude_code, codex, pi, prime_agent, opencode and others [14]. Core requirements this imposes:

- headless one-shot run; base URL, key, model and system prompt from the environment;
- **all** model calls (root, children, compaction, refiner, gate) through that endpoint, or cost and trace are wrong;
- ACP server mode for follow-ups and steering (optional at first);
- a container-installable build; refinement off or pinned by `harness_hash`.

Before trusting a public score: several popular evals had broken graders or saturation after fixes [15], and offline sandboxes need inference-endpoint filtering [16].

## Implications for Aiden v2

- **Adopt:** full append-only local trace that the agent itself can query. It serves the traces page, continual learning and the best-evidenced mechanism [19] at once.
- **Adopt:** Prime's ledger rules (typed entries, CRUD only, immutable base prompt, local by default, stale-write rejection, before/after rollback, kill switch, separate digest message).
- **Add what Prime lacks:** user-authored entries as first-class (`source=user`, not overwritten by auto passes without consent), provenance linking an entry to trace spans in the UI, invocation counts, quarantine of an entry plus its derivatives, and an eval gate before global scope.
- **Default auto-refinement off**, enabled per model. Prime defaults it on; the paper's weak-model result argues against that for Aiden.
- **Build the child-session and `llm.complete` APIs into the core now**, expose them as extensions later. Retrofitting attribution and cancellation is costly.
- **RLM kernel: opt-in experiment**, measured against the plain loop on Aiden's own tasks with cost, latency and depth 1. Skip depth ≥2.
- **Skip:** weight training, mesh messaging, factories, heartbeats in the first release.
- **Report evals as** paired runs with seeds, spread, cost and same reasoning effort on both sides; never a cross-configuration "30 to 95".

## Open questions

- May a kernel extension run with approval disabled inside a container or worktree, or is it excluded until there is a real sandbox?
- Should the Aiden core own process supervision (sessions survive the desktop window closing)? This decides daemon or in-process before any extension work.
- Log full model requests (exact replay, large files) or hashes plus reconstruction?
- Are refinement edits applied automatically, or queued for the user to accept in the traces page? Prime applies; Aiden's approval-first rules suggest a queue for global scope.
- Which tasks can detect a refinement gain above run noise on a personal budget?
- Unverified: the Rust default for model-visible tool output, the current `RLM_MAX_DEPTH`, and behaviour of the interval-triggered gate inside the daemon.

## Sources

- [1] Prime Agent blog, 2026-08-05: https://www.primeintellect.ai/blog/prime-agent
- [2] Prime Agent tech report: https://arxiv.org/abs/2608.23552 (HTML https://arxiv.org/html/2608.23552)
- [3] Continual Harness: https://arxiv.org/abs/2605.09998
- [4] RLM blog: https://www.primeintellect.ai/blog/rlm
- [5] Rewriting Prime Agent in Rust: https://www.primeintellect.ai/blog/prime-agent-rust
- [6] On the Nature of the Swarm: https://www.primeintellect.ai/blog/on-the-nature-of-the-swarm
- [7] Measuring Autonomous AI Research: https://www.primeintellect.ai/blog/measuring-autonomous-research
- [8] Prime Agent repo (README, tree, AGENTS.md): https://github.com/PrimeIntellect-ai/prime-agent
- [9] `prime-agent-runtime/src/rlm/harness.py`, `crates/pa-core/src/refinement/{mod,planner,executor}.rs` in [8] (main, 2026-12-16)
- [10] `crates/pa-core/src/session_engine/{refine,auto_refine_trigger,harness_digest,refinement_gate}.rs` in [8]
- [11] `prime-agent-runtime/src/rlm/{__init__.py,repl.md}`, `crates/pa-agent/src/{types.rs,agent_loop/mod.rs}`, `crates/pa-types/src/session.rs` in [8]
- [12] Prime Agent CHANGELOG and `skills/refine/SKILL.md` in [8]
- [13] nano-rlm, `src/rlm/{config,compaction}.py`: https://github.com/PrimeIntellect-ai/nano-rlm
- [14] verifiers, `docs/harnesses.md`, `verifiers/v1/harnesses/`: https://github.com/PrimeIntellect-ai/verifiers
- [15] Learnings from Auditing Public Evaluations: https://www.primeintellect.ai/blog/auditing-public-evaluations
- [16] Universal offline sandbox escape: https://www.primeintellect.ai/blog/universal-offline-sandbox-escape
- [17] ARC Prize, Claude Opus 5: https://arcprize.org/results/anthropic-claude-opus-5
- [18] Prime Agent ARC-AGI-3 runner: https://github.com/PrimeIntellect-ai/arc-agi-3-prime-agent
- [19] PRO-LONG, Table 2: https://arxiv.org/abs/2607.20064
- [20] Introducing Model Factory: https://www.primeintellect.ai/blog/introducing-model-factory
- [21] Think, But Don't Overthink (RLM reproduction): https://arxiv.org/abs/2603.02615
- [22] Recursive Language Models: https://arxiv.org/abs/2512.24601
- [23] Strands agent on ARC-AGI-3 (third party): https://builder.aws.com/content/3IY3vnU0okFHvXMjiHnEpwG1WBA/how-a-strands-agent-took-claude-opus-5-from-30percent-to-9995percent-on-arc-agi-3
- [24] EvoPathBench, Tables 4-5: https://arxiv.org/abs/2609.24663
