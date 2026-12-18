# Benchmarks

Which public benchmarks Aiden runs on, and where results get published. Checked December 2026.
Method and harness requirements are in [spec 05](specs/05-benchmarks.md); wider background is in
[research/08](research/08-benchmarks.md). Status: **recommendation, not yet agreed.**

## Recommendation

| Role | Benchmark | Why | Publish to |
|---|---|---|---|
| Primary 1 | **Terminal-Bench 2.1** (89 tasks) | terminal and coding work; the most same-model numbers to compare with | public Harbor Hub jobs (official board is closed) |
| Primary 2 | **Harbor-Index** (80 tasks) | broad: science, math, data, search, coding, from 28 source benchmarks | its **open leaderboard**, by pull request |
| Later | **Continual Learning Bench** | measures whether past episodes help | its site; rules not checked |

Both primaries run on Harbor, so one adapter covers them. Only 3 of Harbor-Index's 80 tasks come
from Terminal-Bench, so the two are largely independent.

## Options

| Benchmark | Tests | Can we publish? | Fit |
|---|---|---|---|
| Terminal-Bench 2.1 | terminal, coding, ops | Hub only; community submissions closed ([rules](https://github.com/harbor-framework/terminal-bench/blob/main/leaderboard/SUBMIT.md)) | strong. Scores are nearing saturation at the top |
| Terminal-Bench 4.1 (66) | much harder, hours per task | Hub only | later: costly, some tasks need GPUs |
| Harbor-Index | general agent work | **yes**, open pipeline ([rules](https://github.com/harbor-framework/harbor-index/blob/main/leaderboard/SUBMIT.md)) | strong. Top reported scores are under 30% |
| GAIA (300 test) | web and file questions | yes, upload answers ([board](https://huggingface.co/spaces/gaia-benchmark/leaderboard)) | weak: top entries reported near 94%, needs web search and image input |
| τ-bench | tool use under a policy, simulated user | yes, pull request; labelled "custom" if we change the setup ([rules](https://github.com/sierra-research/tau2-bench/blob/main/docs/leaderboard-submission.md)) | mostly measures the model |
| SWE-bench Verified | GitHub issue fixing | **no**: academic teams with a paper only ([policy](https://github.com/SWE-bench/experiments)) | debugging only; known contamination |
| SWE-Atlas Q&A (124) | questions about a codebase | not checked | useful private check for chat |
| DeepSWE (113) | newly written coding tasks | not checked | good contamination-resistant extra |
| HAL | several | unclear: its harness repo says results are no longer updated | skip |

## The two primaries

**Terminal-Bench 2.1.** Closest to what a coding harness does, and runs for Claude Code, Codex and
others already exist. Follow the closed board's rules anyway, so results would be accepted if it
reopens: every task, at least 5 trials, no timeout or resource overrides, errors count as zero,
public trajectories. Images are amd64 only, so full runs need cloud machines.

**Harbor-Index.** The check against overfitting to coding. Submission rules: every task, at least
5 trials, timeout multiplier exactly 1.0, a pinned judge, public trajectories.

- The judge is `claude-opus-5`, so an **Anthropic API key is required** whatever model Aiden uses.
- Some tasks need web access, images or MCP. Aiden needs all three to score fairly.
- Few submissions exist so far, mostly from model vendors. Whether an unlisted harness is accepted
  is **not stated**; the checks I read do not forbid it. Ask the maintainers before spending.

## Cost per full run

Estimates from published per-trial figures. Aiden's own token use is unmeasured, so budget 1.5–2x.

| Run | Trials | Cheap model (GLM-5.3-Flash class) | Strong model (GPT-6 Astra class) |
|---|---|---|---|
| Smoke: 10 Terminal-Bench sample + 6 private | 16 | ~$10 | ~$28 |
| Terminal-Bench 2.1 x5 | 445 | ~$276 | ~$774 |
| Harbor-Index x5 | 400 | ~$240 | ~$2,000, rough |
| Harbor-Index judge | | extra, not estimated | extra |

Comparing against another harness means running it too, on the same model, so each extra harness
adds about the same again. Sandbox compute is small next to model cost.

## Not overfitting

1. **Never tune on publish tasks.** Develop against a separate development set; run Terminal-Bench
   2.1 and Harbor-Index only at releases.
2. **No benchmark-specific code or prompts** in the harness. One configuration for every benchmark,
   with its hash published.
3. **A change ships only if it does not hurt either** family: coding and general.
4. **Report per category**, so a gain in one area cannot hide a loss in another.
5. Learnings off in public runs.
6. If a publish set is used to debug, say so next to the number.

Development set (proposal): the Terminal-Bench sample, a few private repo tasks, and a handful of
non-coding tasks written by us. Fixed and versioned.

## Order of work

1. Headless CLI, ATIF export, Harbor adapter.
2. Smoke run for Aiden and `pi` (built into Harbor) on the same model.
3. Baseline on a Terminal-Bench 2.1 subset.
4. Ask the Harbor-Index maintainers about custom harnesses.
5. First full publish run of each, once the baseline is stable.
6. Continual Learning Bench when learning exists.

## What I need from you

- A monthly budget.
- Which "cheap" and "strong" models, and whether you have Anthropic and OpenAI API keys.

## Confidence

Read directly from the source repositories: the Terminal-Bench closure, Harbor-Index rules, judge,
task mix and submissions folder, the τ-bench rules, the SWE-bench policy. From web search only: GAIA
scores and activity, HAL's status, Harbor-Index top scores (sources disagree). Costs are carried
from research/08 and not re-derived.
