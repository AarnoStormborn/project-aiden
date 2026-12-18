# Persistent agents (LangChain) and what a local harness can take from it

## TL;DR

- **The post is "Building Persistent Agents"** (LangChain, 8 Dec 2026) [1]. No post is titled exactly "Persistent Agents". A 14 Dec companion applies the idea to their own product [2].
- **"Persistent agent" means goal-oriented, always-on, self-improving, multiplayer/multi-surface** [1]. It is not "an agent that remembers". LangChain frames it as cloud-hosted: it cannot depend on a user's machine [1].
- **A local single-user desktop harness is not a persistent agent in that sense.** Adopt two things: learning from past runs and observed behaviour. Leave seams for triggers. Skip the runtime, channels, identity and governance platform.
- **Learning has three layers: model weights, harness, context** [3]. Aiden v2 should learn context first, harness behind an eval gate, weights never (export only).
- **Traces alone do not teach; feedback attached to traces does** [5]. The minimum product is: store traces, store feedback, generate feedback.
- **Their mining pipeline is cheap-first:** compact trajectory skeletons, a small screener model, deep investigation of flagged traces only, issues with evidence, proposed evals, a separate fix agent [8]. This fits on a laptop.
- **Memory is files. Curation is the hard part.** Agents append well and compact badly [9]. Use a capture buffer plus offline consolidation ("dreaming") with human approval [9][14].
- **Compaction must be a view, never a mutation of history**, so replay and eval stay possible [13].
- **The owner's premise holds for LangSmith:** self-hosting is an Enterprise add-on on Kubernetes with ClickHouse (or SmithDB), PostgreSQL and Redis [19].

## 1. The source

| Candidate | Date | Role |
|---|---|---|
| "Building Persistent Agents" (Runkle, Moreira, Chase, Drezner) [1] | 8 Dec 2026 | The defining white paper. Treated here as the post the owner meant. |
| "How we rebuilt LangSmith Chat into a persistent agent" [2] | 14 Dec 2026 | Case study. |
| "Introducing ambient agents" [18] | 14 Jan 2025 | Predecessor concept (event-triggered agents). |

It is a vendor white paper: treat the taxonomy as useful and the product claims as unverified.

## 2. What "persistent agent" means [1]

| Pillar | Definition (paraphrased) | Mechanisms named |
|---|---|---|
| Goal-oriented | Works on an outcome and ongoing responsibility, not a bounded task | Measurable target and metrics; summarization, offloading, progressive disclosure; middleware guardrails against reward hacking |
| Always-on | Event-driven, reachable while busy, proactive | Events, developer schedules, agent-set schedules; heartbeat; async subagents |
| Improves over time | Saves what it learns and reuses it | Memory as files; "dreaming" consolidation from recent traces |
| Multiplayer, multi-surface | Many users per session, many UIs | State held outside any client; per-user permissions and credentials |

- Difference from "ambient": a persistent agent orchestrates itself, choosing what to work on next in service of the goal. Ambient agents only react to events or timers [1][18].
- Learning signals: **seed** knowledge, **feedback** on work, **outcomes** (often delayed), **discovery** during work [1].
- Behaviour is managed through three lenses: **designed** (harness + runtime), **observed** (traces, evals, analysis), **governed** (deterministic limits outside the prompt) [1].

## 3. Architecture [1]

```
 events | schedules | chat surfaces
              |
   +----------v------------------- runtime (Agent Server) --------------------+
   | threads/runs API, cron, priority queue, double-texting, durable          |
   | execution, streaming decoupled from execution                            |
   |     +----------------- harness (Deep Agents) ----------------+           |
   |     | model + loop + tools + middleware + skills + memory    |           |
   |     | summarization, offloading, subagents, self-scheduling  |           |
   |     +--------------------------------------------------------+           |
   +-----------|-------------------------------|------------------------------+
        environment (sandbox, connections, FS) |
                                    traces + feedback --> evals --> fixes
   governance around all of it: registry, identity, gateways, kill switch, audit
```

| Layer | What matters for a local harness |
|---|---|
| Harness | Summarize near the context limit; offload large tool I/O to files; load skills and tool schemas on demand; middleware hooks; structured event stream any client can subscribe to [1][13] |
| Runtime | Message arriving mid-run: reject, **enqueue (default)**, interrupt, rollback or steer. Pending approvals persist outside the process. Disconnecting a client does not stop the run [1] |
| Environment | Loop ("brain") separate from the sandbox running agent code ("hands"); credentials never enter the sandbox [1] |
| Governance | Cloud/team concerns. The transferable idea: hard limits live outside the prompt [1] |

Deep Agents context numbers, vendor defaults rather than measured optima [13]:

- Tool inputs or results over 20,000 tokens are offloaded; results keep a path plus a 10-line preview.
- At 85% of the window: old file-write inputs are replaced by pointers, then history is summarized, keeping 10% as recent context. Fallback without a model profile: 170,000-token trigger, 6 messages.
- Summarization changes what is sent to the model, not persisted history; a text copy of the original is kept for search.
- Optional agent-invoked compaction tool for clean task boundaries [15].

## 4. Which layers learn

### 4.1 Three layers [3]

| Layer | What it is | How it learns | Who can do it locally |
|---|---|---|---|
| Model | Weights | SFT, RL; catastrophic forgetting is the open problem | Not Aiden. Export traces only |
| Harness | Code plus instructions and tools always present, shared by all instances | Coding agent reads eval traces, proposes harness changes, gated by evals [6][7] | Yes, developer-facing, slow cadence |
| Context | Instructions, skills, tools, memory configured outside the harness | Hot path (during the run) or offline ("dreaming") | Yes, the everyday loop |

Context learning can be scoped to agent, user, team or org, and mixed [3]. Updates can be **explicit** (user says remember) or **implicit** (harness instructions make the agent remember) [3].

A later post proposes, for teams: harness engineering, then fine-tuning, then harness again; harness work suffices for most [4].

### 4.2 Memory taxonomy and placement

| Type | Content | Deep Agents / Agent Builder form |
|---|---|---|
| Procedural | How to behave | `AGENTS.md`, tool config, system prompt, skills [9][11] |
| Semantic | Facts and preferences | Memory files, profile or collection [11] |
| Episodic | What happened | Checkpointed threads, searchable through a tool [12] |

Agent Builder maps `AGENTS.md`/tools to procedural and skills/knowledge files to semantic, and shipped without episodic memory [9]. The memory docs treat skills as procedural [12]; the mapping is not consistent across sources.

Deep Agents Code (their local CLI) keeps auto-memory as topic-named markdown under a per-agent home directory, loads global and project `AGENTS.md`, and offers `/remember` [16].

### 4.3 Hot path vs background

| | Hot path | Background |
|---|---|---|
| Upside | Available immediately, visible to user | No latency; synthesizes across sessions |
| Downside | Latency, divided attention | Stale until next run; second agent; token cost |

The docs say hot path is enough for most applications [12]. The managed "dreaming" recipe is a hybrid [14]:

1. During chat, append short dated, sourced notes to `buffer.md`.
2. A nightly silent run in a fresh thread deduplicates, reconciles corrections and merges durable facts into organized memory, following a `dreaming` skill loaded only for that run.
3. It clears only the entries it saved.

Cadence guidance: match usage frequency; if the lookback window and cron interval drift apart, sessions get reprocessed or dropped [12].

### 4.4 Lessons from a shipped memory system [9]

- Prompting was the hardest part: remembering when it should not, not remembering when it should, writing to `AGENTS.md` what belonged in a skill.
- Validate structured files (skill frontmatter, tool config) and return errors to the model instead of committing.
- Agents append specifics but rarely generalize or compact; users still asked for explicit reflect and compact passes.
- Every memory edit required human approval, mainly against prompt injection (opt-out available).
- Files following common conventions are portable across harnesses; provider-side state (stateful APIs, opaque compaction summaries) is lock-in [10].

## 5. How traces become learnings

### 5.1 Data model [20][21][22]

| Object | Shape | Notes |
|---|---|---|
| Run | One unit (model call, tool call, retrieval...) with type, inputs, outputs, start/end, error, tokens, cost, first-token time, parent, sortable `dotted_order` | OTel span equivalent |
| Trace | Tree of runs for one operation; one user turn | 25,000-run cap |
| Thread | Traces of one session, grouped by `thread_id` | |
| Trajectory | Flat, deduplicated message list projected from a thread | The reading view |
| Feedback | `key`, `score`, `value`, `comment`, `correction`, `source.type` (api/app/evaluator), bound to a run | Can arrive days later |

UI [24]: **Trajectory** (turn blocks with tool calls, grouped parallel calls, nested subagents, per-call tokens/cost, jump to the raw run, Markdown export), **Turns** (one card per turn), **Details** (raw run). Runs can be hidden from the trajectory by metadata.

Annotation queues add rubrics (required and conditional items), reviewer notes, pairwise comparison, and add-to-dataset [23].

### 5.2 Feedback sources [5]

| Source | Examples for a coding harness | Cost, quality |
|---|---|---|
| Explicit | thumbs, written correction | sparse, strong |
| Indirect | diff kept or reverted, tests passed after edit | plentiful, noisy |
| LLM judge | trajectory suspicious or unhelpful | scales; needs calibration |
| Deterministic | destructive command without approval; frustration regex | free; use first |

### 5.3 The improvement loop [31]

build, observe in staging, offline evals, deploy, observe in production, online evals and clustering, human annotation, repeat.

- Each recurring failure becomes a permanent eval. Label ground truth where one exists, criteria where it does not.
- Online evals say what is wrong; offline evals confirm the fix before shipping.
- LangChain later adds that saturated or obsolete evals should be pruned [7]. This qualifies the "permanent" advice.

Loop engineering stacks four loops: agent, verification (grader with retry), event-driven, hill-climbing (traces rewrite the harness) [17].

### 5.4 The mining pipeline in LangSmith Engine [8][25]

```
Agent Overview (living AGENTS.md-like file)
      |
trajectory skeletons  {role, tool_name, latency_ms, chars}   (no content)
      |  screeners: small model (Haiku), about 20 traces each
      v  "trace_id | category | one-line reason"   + CLEAN count
investigators: full trace + code, general-purpose subagents
      v
Issue {name, description, category, severity, evidence traces,
       proposed evaluator, proposed examples, proposed fix, tags}
      |--> evaluator tested on evidence traces: PASS / FAIL / SKIPPED
      |--> regression assertions {key, comment}, not full expected outputs
      |--> needs_fix --> separate fix agent --> PR (never auto-merged)
      v
user actions (close, mark wrong, change severity, open PR) --> Overview "User Preferences"
```

Design points worth copying:

- **Fixed failure taxonomy** (looping, incorrect tool args, missing tool, PII leak, ...), so detection quality can be measured.
- **Feedback raises triage priority; it does not create an issue by itself.**
- **Split detection from fixing**: one agent doing both was unreliable.
- **Issues are tracked**: new matching traces attach as evidence, and a closed issue reopens if it recurs [25].
- **Goals**: pick a metric (cost, latency, tokens, turns or a feedback score), compare best against worst traces [26].
- **Spend limits** pause scans [25].
- **Fix validation by replay** (private beta, cloud): re-run evidence traces against baseline and fix, with a replay marker so tools with external effects are skipped [27].

Insights is separate: it clusters traces into usage and failure categories (default build: up to 500 traces over 7 days) rather than proposing fixes [28].

### 5.5 Harness optimization from traces [6][7][29]

| Practice | Detail |
|---|---|
| Surfaces | Keep the search space small: system prompt, tools, middleware [6] |
| Trace analysis as a skill | Fetch experiment traces, parallel error analysts, synthesize, targeted change [6] |
| Splits | Tag evals by behaviour; optimization and holdout sets; baseline both [7] |
| Measurement | Harbor, repeated runs per task, a frozen lite subset, fast capability tests [30] |
| Step | One targeted change at a time; keep only if the combined pass count improves [29] |
| Guard | Human review for overfitted instructions; the train/holdout separation in their code is not a hard boundary [7][29] |

Reported results (vendor-measured, not independently reproduced): Terminal Bench 2.0 from 52.8 to 66.5 with `gpt-5.2-codex` held fixed [6]. The changes that helped: a verify-before-exit hook, environment mapping at startup, loop detection on repeated edits to one file, time-budget warnings, and higher reasoning effort for planning and verification (maximum effort throughout scored 53.9 against 63.6 for high, due to timeouts).

### 5.6 The case study [2]

- Built the eval suite first: 61 tasks from real usage; an LLM judge reads the whole trajectory against yes/no checks while code checks verify what actually changed; each check had to pass a right answer and fail a plausible wrong one.
- A bug their miner caught: a tool call cut off at the output limit was repaired by the parser and executed, saving half a file and reporting success. Aiden already turns truncated calls into error results (`aiden/loop.py:492`); keep that in the rewrite.
- About 100 tool schemas cost roughly 20k tokens per call; deferred tool search avoids it.
- Use the cheapest primitive: threshold alert, then scheduled check, then open-ended goal.

## 6. Local single-user equivalent

Everything here is design inference from the sources, not something LangChain ships.

### 6.1 Mapping

| LangSmith / Managed Agents | Local equivalent |
|---|---|
| Tracing backend | Append-only JSONL per session (truth) + SQLite with FTS as a rebuildable index |
| Trajectory / Turns / Details | Three zoom levels in the desktop trace page, computed from the same log |
| Feedback store | Separate append-only annotation log, joined by id; trace files stay immutable |
| Annotation queue | "Needs review" inbox fed by signals; one-key good/bad plus note |
| Engine | A mining **skill** plus subagents, run on demand or when idle |
| Issue board | Issues table and view; accepted issues link to learnings |
| Agent Overview | Per-project markdown file, user-editable |
| Context Hub | Git-style versioned learning files with diff and revert |
| Datasets / experiments | `aiden eval` tasks with assertions, run in disposable worktrees |
| Agent Server cron | In-app scheduler with catch-up on launch |
| Governance gateways | Existing approval and path policy, per-run budget, stop button |

### 6.2 What must be recorded

Today's log cannot support faithful replay or mining:

- Only a hash of the base system prompt is stored (`aiden/loop.py:137`), not the prompt or tool schemas sent.
- No per-call model, parameters or latency; tools have `duration_ms` (`aiden/loop.py:582`).
- Compaction writes a message index under the key `first_kept_entry_id` (`aiden/loop.py:415`; used as a slice index at `aiden/context/compact.py:193`).
- `aiden/session.py:161` says fsync per entry; the code only calls `flush()` (`aiden/session.py:163`).

Schema v2 should add:

| Field group | Why |
|---|---|
| `session_id`, `turn_id` (trace), `span_id`, `parent_span_id` | Tree and subagents |
| Span start/end, first token, model, provider, params, cost | Details view, goals |
| Request snapshot as content-addressed blobs (prompt, tool schemas, message refs) | Exact "what did the model see" without quadratic growth |
| Hashes of harness version, memory files, skills, extensions in effect | Attribute behaviour changes to learnings |
| Full tool output as a blob, plus the rendered text the model got | Offload and replay |
| Start commit and dirty-tree snapshot | Re-execution replay |
| Feedback: `key, score, value, comment, correction, source` | Same shape as [22], enables later export |

### 6.3 Pipeline

```
run --> spans (always) --> rules (free, always) --> signals
 |                                                     |
 |  explicit: /remember, thumbs, correction            v
 |                                              review inbox <--- user browses traces
 v                                                     |             and writes learnings
capture buffer --------> consolidate (idle / manual) <-+
                           screen skeletons -> investigate -> issue
                                                     |
                         proposal (diff + evidence trace ids)
                                                     |
        context change: user approves    harness change: eval gate + user approves
                                                     |
                         versioned apply --> watch for recurrence --> retire / reopen
```

Deterministic signals to start with (thresholds to be measured, not copied): tool errors; identical call repeated; many edits to one file; failing test at session end; approval denied; user interrupt or correction wording; truncation or turn-limit stop; compaction; cost far above the project's median; agent-written lines later reverted in git (delayed outcome).

### 6.4 Replay levels

| Level | Does | Cost, risk |
|---|---|---|
| L0 playback | Re-renders the log; no model calls. Exists for the TUI (`aiden/tui/replay.py:41`) | none |
| L1 inspect | Reconstructs the exact request at any step | none; needs 6.2 |
| L2 re-run | Same input, new harness or model, in a worktree at the recorded commit; external effects blocked or served from recorded results | tokens; divergence after the first different call |

The UI must label L2 as a new experiment, not a replay.

### 6.5 Scheduling and safety

- A desktop app is not always on. Run consolidation when idle or at launch when a backlog exists. Track a **watermark** (last processed span), not a time window, so missed nights lose nothing.
- Make it opt-in, show an estimated token cost, enforce a cap, allow a local or cheap model.
- Mask secrets before trace content goes to any model (the dreaming docs advise masking [14]).
- Trace content includes web pages and tool output. The miner must treat it as data, or a fetched page can write a permanent "learning". Require evidence links, provenance labels and approval.
- With one user and few traces, manual review may be enough [5]. Build the manual path first; automation ranks and drafts.

## 7. Against the v1 research and code

- `docs/research/00`-`09` do not analyse LangSmith's trace and feedback model.
- `docs/research/03-continual-learning.md:58` rules that the interactive loop never learns. LangChain's evidence supports a softer rule: cheap explicit capture inline, consolidation offline [12][14].
- The architecture plans idle-time consolidation (`docs/architecture/aiden-architecture.md:371`); a search of `aiden/` for dreaming or consolidation code found none.

## Implications for Aiden v2

| Item | Verdict | Why |
|---|---|---|
| Span/trace/session/trajectory model and three zoom levels | **Adopt** | Proven reading path; OTel-shaped, so exportable |
| Feedback as a first-class record, late arrival allowed | **Adopt** | Traces without it are logs [5] |
| Deterministic signals before any model call | **Adopt** | Free and explainable |
| Memory as markdown files, `AGENTS.md` + skills | **Adopt** | Portable, auditable, fits the minimal-core goal |
| Buffer + consolidation skill, approval on every write (v2 default) | **Adopt** | Curation and injection are the real risks [9][14] |
| Skeleton-screen-investigate mining, shipped as a skill/extension | **Adopt, after the trace page** | Keeps core minimal; cheap |
| Issue to eval assertion to gated fix | **Adopt** | Connects traces to the benchmark requirement |
| Train/holdout for harness changes | **Adopt with caution** | A personal eval set is small; holdout is weak evidence |
| Compaction and offloading as views over immutable history | **Adopt** | Replay depends on it |
| Event stream decoupled from the UI; enqueue/steer mid-run; persisted approvals | **Adopt** | Cheap now, expensive to retrofit; also opens triggers later |
| Schedules, heartbeats, self-scheduling | **Defer to an extension** | Needs an always-on host |
| Channels, multiplayer, per-user auth, registry, gateways | **Skip** | Single local user |
| Cloud tracing as a dependency | **Skip**; optional exporter later | Contradicts the local requirement |
| Weight fine-tuning | **Skip**; export trajectories | Out of scope |
| Fully automatic harness self-modification | **Skip** | Needs eval volume and review a single user lacks |

## Open questions

1. Does "persistent" matter to the owner as a product goal (unattended scheduled work), or only the learning-from-traces part?
2. Should learnings default to project scope, user scope, or ask each time?
3. Is JSONL-as-truth plus SQLite index preferred over SQLite as truth? (Cross-check with the storage/stack research.)
4. How are prompts, outputs and secrets retained or purged locally? Request snapshots make traces much more sensitive and larger.
5. What token budget, if any, is acceptable for background mining?
6. Which outcome signals can be collected reliably in non-coding sessions, now that the harness is generalized?
7. Should importing traces from other harnesses be supported, for side-by-side benchmark comparison?

## Sources

1. https://www.langchain.com/blog/building-persistent-agents
2. https://www.langchain.com/blog/how-we-rebuilt-langsmith-chat-into-a-persistent-agent
3. https://www.langchain.com/blog/continual-learning-for-ai-agents
4. https://www.langchain.com/blog/improving-agents-is-a-data-mining-problem
5. https://www.langchain.com/blog/agent-observability-needs-feedback-to-power-learning
6. https://www.langchain.com/blog/improving-deep-agents-with-harness-engineering
7. https://www.langchain.com/blog/better-harness-a-recipe-for-harness-hill-climbing-with-evals
8. https://www.langchain.com/blog/how-we-built-langsmith-engine-our-agent-for-improving-agents
9. https://www.langchain.com/blog/how-we-built-agent-builders-memory-system
10. https://www.langchain.com/blog/your-harness-your-memory
11. https://docs.langchain.com/oss/python/concepts/memory
12. https://docs.langchain.com/oss/python/deepagents/memory
13. https://docs.langchain.com/oss/python/deepagents/context-engineering
14. https://docs.langchain.com/langsmith/managed-agents-dreaming
15. https://www.langchain.com/blog/autonomous-context-compression
16. https://docs.langchain.com/oss/deepagents/code/memory-and-skills
17. https://www.langchain.com/blog/the-art-of-loop-engineering
18. https://www.langchain.com/blog/introducing-ambient-agents
19. https://docs.langchain.com/langsmith/self-hosted
20. https://docs.langchain.com/langsmith/observability-concepts
21. https://docs.langchain.com/langsmith/run-data-format
22. https://docs.langchain.com/langsmith/feedback-data-format
23. https://docs.langchain.com/langsmith/annotation-queues
24. https://docs.langchain.com/langsmith/view-traces
25. https://docs.langchain.com/langsmith/engine and https://docs.langchain.com/langsmith/engine-recommendations
26. https://docs.langchain.com/langsmith/engine-goals
27. https://docs.langchain.com/langsmith/engine-fix-validation
28. https://docs.langchain.com/langsmith/insights
29. https://github.com/langchain-ai/deepagents/tree/main/examples/better-harness
30. https://www.langchain.com/blog/how-we-benchmark-deep-agents
31. https://www.langchain.com/conceptual-guides/traces-start-agent-improvement-loop
