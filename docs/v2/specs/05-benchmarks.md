# Spec 05: benchmarks and harness comparison

Status: **draft for discussion.** Which benchmarks and where to publish: [BENCHMARKS.md](../BENCHMARKS.md). Evidence: [benchmark research](../research/08-benchmarks.md)
(facts as of 2026-12-16), [v1 eval analysis](../analysis/04-eval-selfupdate.md).

## 1. Approach

Use **Harbor** (0.28.0), the framework behind Terminal-Bench, with an installed-agent adapter for
Aiden. Do not build a benchmark runner. v1's runner cannot be used for comparison: it can score
broken code as solved and leaves the answer in git history.

```
Harbor ─► task container ─► aiden run (headless) ─► trace ─► ATIF export ─► verifier
```

An eval trial is an ordinary Aiden session with a verdict attached, so it opens in the traces page.
Harbor's generic ACP agent is a second, cheaper route once the ACP adapter exists.

## 2. What the harness must support

| # | Requirement |
|---|---|
| H1 | One-shot headless command, prompt on stdin, no terminal, no prompts |
| H2 | Explicit full-autonomy mode, recorded as decided by flag |
| H3 | Every limit settable or removable (v1's 12 turns and $0.50 would fail) |
| H4 | Own deadline; trace written incrementally; flushed on termination |
| H5 | Long-running and background processes |
| H6 | Retries with backoff; distinct exit codes for rate limit, auth, overflow, refusal, crash |
| H7 | JSONL events, resumable by session id, final usage with cache and cost |
| H8 | ATIF v1.8 export |
| H9 | Any `provider/model`, base URL and key from the environment |
| H10 | Stable prompt prefix and provider caching (about 7x cost difference per trial) |
| H11 | One pinned config, its hash in the trace; no ambient user files or learnings |
| H12 | `--no-learnings` and a snapshot-able learnings folder |
| H13 | Installs quickly in a bare Linux container, amd64 and arm64 |
| H14 | Works with only the model endpoint reachable |
| H15 | Built-in web tools can be disabled |
| H16 | Skills from a given folder; MCP client (general benchmarks use MCP) |

## 3. Tiers

Cost assumes a cheap model around GLM-5.3-Flash and a strong one around GPT-6 Astra, from published
per-trial figures. Aiden's own token use is unmeasured, so **budget 1.5–2x**.

| Tier | When | Contents | Cheap | Strong | Where |
|---|---|---|---|---|---|
| T0 | every change | unit and conformance tests; scripted fake model; ATIF validates | $0 | $0 | Mac |
| T1 smoke | before merge | 10 Terminal-Bench sample + about 6 private tasks | ~$10 | ~$28 | Mac |
| T2 nightly | on changed harness | 30 Terminal-Bench 2.1 tasks x3 | ~$54 | ~$157 | cloud |
| T3 publish | releases | Terminal-Bench 2.1 full x5 | ~$276 | ~$774 | cloud |
| T3+ | optional | Terminal-Bench 4.1, Harbor-Index, DeepSWE, continual-learning suite | $80–300 | $1,000+ | cloud |

General (non-coding) coverage comes from Harbor-Index, SWE-Atlas Q&A and τ³. A Mac is enough for
T0 and T1 only.

What each size can detect, optimistically: 16 trials ±25 points, 90 ±10, 445 ±5. Smoke finds
breakage; only paired publish runs support "better than".

## 4. Comparison protocol

- Same model snapshot, reasoning effort, sandbox provider, resources and time window.
- Interleaved arms, per-task paired differences, at least 3 (publish: 5) trials.
- Report resolved rate **with set size and cost per solved task**, and spread.
- Differences under 3 points are noise.
- Claude Code runs only Claude models and Codex only OpenAI's Responses API, so comparisons are
  per provider: Claude models against Claude Code, pi and mini-swe-agent; OpenAI models against
  Codex, pi and mini-swe-agent.
- A harness has no single rank across models: in one public study the order changed completely
  between two models.
- Learnings off in every public comparison.

Official Terminal-Bench 2.1 and 4.x leaderboards are closed to community entries, so "publish"
means public Harbor Hub jobs, following the old submission rules anyway. Harbor-Index's board is open. SWE-bench is no longer a
good headline: stale board, and OpenAI withdrew its recommendation over broken and leaked tasks.

## 5. Showing that learning helps

Measured as **gain over a stateless Aiden**, on a task sequence, never on the tasks the learnings
came from.

Arms: stateless; raw history; model-proposed learnings; your curated learnings. At least 3 seeds
and task orders. Also a frozen-transfer test: derive on split A, score on held-out B.
Continual Learning Bench (CL-Bench) is the closest public fit. Harbor's `clbench` adapter is a
different benchmark.

## 6. Order of work

1. Headless CLI and ATIF export with the first working loop.
2. Harbor adapter; run `pi` on the same tasks as a free baseline.
3. Establish Aiden's own baseline **before** any learning feature.
4. Keep v1's repo-mined tasks only as an optional private regression set, after fixing the grader.

## Open questions

1. **Monthly budget** for benchmarking? It decides which tiers exist.
2. Which models are "cheap" and "strong", and do you have first-party Anthropic and OpenAI keys?
3. What is the claim you want to make: beats pi, close to Claude Code or Codex on the same model, or
   improves over itself with use? Each needs different runs.
