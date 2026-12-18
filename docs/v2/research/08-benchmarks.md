# Benchmarking Aiden against other harnesses (December 2026)

Updates `docs/research/05-benchmarks-evals.md` (fetched 2026-09-15). Its grading mechanics
(F2P/P2P, patch ladder, infra triage, contamination channels) still hold and are not repeated.
Web facts were fetched 2026-12-16. "Inference" marks my own reasoning.

## TL;DR

- **Use Harbor (0.28.0) with an installed-agent adapter.** About one Python file, whatever language
  Aiden is written in, plus a headless CLI that emits events Aiden can turn into ATIF-v1.8 [1][2][3].
- **Harness deltas with the model fixed are large and measurable.** Artificial Analysis (AA) ran 14
  harnesses on GLM-5.3-Flash: Terminal-Bench 4.1 ranged 21.7 % to 42.4 %. `pi` was second from the
  bottom on the 3-benchmark index (29.8 vs 38.9 best) [12].
- **Terminal-Bench is 4.1 (66 tasks, 2026-11-09). Community submissions to the official 2.1 and 4.x
  boards are closed** [6][8][9]. "Publish" therefore means public Harbor Hub jobs, not a board row.
- **SWE-bench is no longer the headline.** Verified: no leaderboard entry after 2026-02-26, academic
  submissions only. Pro: OpenAI estimates ~30 % of tasks broken; Scale shipped Pro V2 [14][15][16][17].
- **Model-authored skills hurt in the one controlled study found** (−8.1 to −11.5 pp vs no skills,
  curated +18.2 to +24.8 pp) [22]. Continual learning must be measured as *gain over a stateless
  baseline*, never assumed [23][24].
- **Aiden's current defaults would fail any benchmark**: 12 turns, $0.50 per run
  (`aiden/config.py:97`, `aiden/config.py:107`). TB 4.1 trials average from cents to $50 [7].
- **Prompt caching is a harness feature worth ~7×.** At the same token counts, a TB 4.1 trial costs
  ~$5 with 97 % cache hits and ~$37 with none (GPT-6.3 Astra, arithmetic below) [7][29].
- **General-harness benchmarks reach the agent over MCP** (GAIA2, τ³ adapters) [4]. Without an MCP
  client, Aiden is a coding harness for benchmarking purposes.
- **A Mac is enough for smoke tests only.** TB 2.1 images are amd64-only; TB 4.1 has GPU tasks and a
  16-vCPU task [5][8].

## Harbor: how a custom harness plugs in

### Installed vs external

| | Installed (`BaseInstalledAgent`) | External (`BaseAgent`) |
|---|---|---|
| Where the loop runs | inside the task container, as a CLI | in Harbor's Python process, acting via `environment.exec()` |
| Harbor's advice | preferred | only if the loop must stay outside [1] |
| What Aiden needs | Linux build + headless CLI | Python loop, or a shim driving Aiden over RPC with *all* file/shell tools proxied |
| Fidelity | tests the shipped product | tests a variant (inference) |

Run either with `harbor run -d <dataset> -a module.path:ClassName -m provider/model`;
`--ak k=v` passes constructor options, `--ae K=V` passes environment variables [1].

### The interface (from source, commit `9144af2`, 2026-12-14) [2]

```python
class BaseAgent(ABC):
    capabilities: ClassVar[AgentCapabilities]  # atif, resume, skills, mcp_servers, base_url,
                                               # reasoning_effort, native_web_tools, ...
    def __init__(self, logs_dir, model_name=None, logger=None, mcp_servers=None,
                 skills_dir=None, *, extra_env=None, base_url=None,
                 load_trajectory=None, environment_logs_dir=None, ..., **kwargs)
    @staticmethod
    def name() -> str
    def version(self) -> str | None
    async def setup(self, environment) -> None
    async def run(self, instruction: str, environment, context: AgentContext) -> None

class BaseInstalledAgent(BaseAgent):
    async def install(self, environment) -> None      # skippable with --ak skip_install=true
    async def configure(self, environment) -> None    # every trial: creds, skills, MCP
    @with_prompt_template
    async def run(...)                                # uses exec_as_agent / exec_as_root
    def populate_context_post_run(self, context)      # parse logs -> usage + trajectory.json
    MODEL_CONNECTION: ModelConnectionSpec             # provider/key/base-url resolution
    ERROR_PATTERNS                                    # regex -> typed error for retry policy
```

`AgentContext` wants `n_input_tokens` (**including** cache), `n_cache_tokens`, `n_output_tokens`,
`cost_usd`, `model_usage`, `metadata` [2].

### What the CLI must support (read off the built-in `pi` adapter) [2]

| Adapter does | So Aiden needs |
|---|---|
| `printf … \| pi --print --mode json` | prompt on **stdin**, not argv (an agent's `pkill -f` must not match the harness) |
| `--session-dir <logs>` | relocatable session directory |
| `--continue` when resuming | resume flag |
| `--provider` / `--model`, key via env, custom `models.json` | all config by flag/env; custom base URL |
| `--extension` (MCP adapter, max-turns) | load an extension by path |
| stdout JSONL → log file; non-zero exit on failure | streamed events and honest exit codes |
| registers `skills_dir` natively | standard `SKILL.md` directories |
| converts session JSONL → ATIF after the run | a stable, documented native trace format |

`pi` is built into Harbor, so it is a free same-model baseline.

### Other integration routes

- **ACP.** Harbor's generic `acp` agent runs any Agent Client Protocol agent and writes ATIF [2].
  Hosted Harbor custom agents must speak ACP and ship a `python-uv` / Python 3.12 manifest, so a
  TypeScript or Rust core would need a Python launcher there [1].
- **Pier** (Harbor fork) is required for DeepSWE v1.1; it drives the same agent set and adds
  per-agent network allowlists [19].

### ATIF (Agent Trajectory Interchange Format), v1.8 [3]

| Object | Fields that matter | Note |
|---|---|---|
| root | `schema_version`, `session_id`, `agent{name,version,model_name,tool_definitions}`, `steps[]`, `final_metrics`, `subagent_trajectories[]`, `continued_trajectory_ref` | unknown fields rejected; use `extra` |
| step | `step_id` (sequential from 1), `source` system/user/agent, `message`, `reasoning_content`, `tool_calls[]`, `observation.results[]`, `metrics`, `llm_call_count`, `is_copied_context` | agent-only fields rejected on other sources |
| metrics | `prompt_tokens` (incl. cached), `completion_tokens`, `cached_tokens`, `cost_usd`, token ids, logprobs | per step |
| context events | system step with `extra.context_management = {type: compaction\|pruning\|injection, boundary: replace\|append\|truncate}` | maps directly to compaction and learning injection |

Written to `logs_dir/trajectory.json`; check with `python -m harbor.utils.trajectory_validator`.
The Terminal-Bench pipeline requires ATIF for every passing trial so a judge can audit it [9].

## Benchmark status

### Terminal-Bench [6][8]

| Version | Date | Tasks | State |
|---|---|---|---|
| 2.0 | 2025-11 | 89 | superseded |
| 2.1 | 2026-05-06 | 89 | saturating at the top (87.4 %); still discriminates mid models [10] |
| 3.0 | 2026-07-30 | 74 | superseded |
| 4.0 | 2026-08-28 | 66 | flat 8 h agent timeout |
| **4.1** | 2026-11-09 | 66 | current; same tasks, hardened verifiers; top row 71.2 % ± 2.9 [7] |
| Science 0.1, Challenges | 2026 | — | domain set; days-long single tasks, ~$1k+ each |

TB 4.1 tasks (tag `v4.1.0`): all `timeout_sec = 28800`; 2–16 CPUs; 4–32 GB; 3 need a GPU; no network
restriction, so solution lookup is possible and policed by a trajectory judge [8][9]. TB recommends
a GPU-capable cloud sandbox (Modal used for official runs) [6].

### SWE-bench family

| Set | Status | Use for Aiden |
|---|---|---|
| Verified (500) | official board's last entry 2026-02-26, best 79.2 %; new entries need an academic affiliation + paper; OpenAI stopped reporting it (Feb 2026) citing contamination [14][15] | debugging and continuity only |
| Multilingual (300) | same submission rule; last entry 2026-02-20 [14][15] | skip |
| Pro public (731) | OpenAI (2026-07-08): ~30 % broken, retracted its recommendation [16] | do not use v1 |
| **Pro V2 (642)** | 2026-09-22: 89 invalid tasks dropped, agent phase can reach only the model endpoint, re-graded on pristine image, Harbor format [17] | optional publish set |
| **DeepSWE v1.1 (113)** | tasks written from scratch, separate verifier, board runs one harness (mini-swe-agent) with cost per task [18][19] | good contamination-resistant coding set |

### General (not only coding)

| Benchmark | Size | What it tests | Harbor adapter [4][5] | Caveat |
|---|---|---|---|---|
| **Harbor-Index** | 80 (blog: 82 at 1.0) from 29 benchmarks | broad: code, science, search, data, finance, safety | native dataset | LLM judge (`claude-opus-5`) on a subset; needs extra keys; board currently empty [20][21] |
| GAIA | 165 | web/file Q&A | yes | exact-match, public |
| GAIA2 (CLI mode) | 800; 100-task parity set | async multi-app actions | yes, via MCP sidecar | Harbor-Index audit found a broken sidecar, then fixed it [20] |
| τ³ text | 375 | policy-following with simulated user | yes, via MCP | a harness behind MCP counts as a "custom" τ submission [28] |
| SWE-Atlas QnA | 124 | codebase Q&A ("chat about a project") | yes | judge-graded |
| SpreadsheetBench-Verified | 400 | office work | yes | |
| SkillsBench | 87 | does a skill help | built on Harbor (paper) [22] | paired with/without design |
| Claw-SWE-Bench | 350 / Lite 80 | coding, across general harnesses | not checked | Lite costs 25.3 % of full, 0.81 pp error [13] |

Recommended core: Harbor-Index (breadth), TB (terminal), SWE-Atlas QnA (chat), τ³ (tool policy).

### Long context and continual learning

| Benchmark | Measures | Cost / shape | Fit |
|---|---|---|---|
| **CL-Bench** (Continual Learning Bench) | 6 domains with a shared latent structure; **gain** = stateful − stateless reward | 5 rollouts per task; $7.6–$62.8 per system run reported [23] | **best fit**: ships Claude Code and Codex wrappers to compare against [25] |
| Sequential GAIA2 / SWE-Bench Pro ("No Reset") | up to 40 tasks in one session | DeepSeek v4 Pro lost 5.9 pp vs independent runs; Opus 4.6, GPT-5.4 flat [26] | copy the protocol |
| DejaVuBench | 6 long task streams, 6–35M new tokens per run | external memory cut exploration but not success reliably; high seed variance [24] | too expensive early |
| Continual Learning Exam | 120 ladders × 5 levels | best of 17 harness-model configs passes 47.7 % of levels [27] | later |
| LongMemEval-V2 | 451 questions over ≤115M tokens of agent trajectories | coding-agent-over-trace-files beat RAG (72.5 vs 48.5 %) [30] | relevant to *querying* Aiden's trace store |
| LOCOMO, `clbench` (Harbor) | recall / learning from one long prompt | — | tests the model's context reading more than the harness (inference) |

Trap: Harbor's `clbench` adapter is Tencent's *Context* Learning Benchmark, not CL-Bench [4].

CL-Bench: full-history in-context learning topped the gain table (25.4 %), beating dedicated memory
systems, and accumulated state often hurt [23].

**Integration.** CL-Bench takes a Python `ContinualLearningSystem` (`respond` / `observe` / `reset`).
Its Claude wrapper calls `claude -p` with stream JSON and `--resume`, and snapshots the memory
directory [25]. Aiden needs: one-turn headless mode, resume by session id, schema-shaped answers,
and a known learnings directory.

**Harbor's own tool.** Multi-step tasks keep the filesystem between steps and start a fresh
conversation unless `--resume-trajectory` is set [1], so file-based learning and session memory can
be separated.

**Protocol for Aiden's learning claim** (inference from [22][23][24]):
1. Four arms on the same task sequence and model: stateless, raw history, model-authored learnings,
   user-curated learnings. Report gain and cost per arm.
2. ≥ 3 seeds and task orders (CL-Bench used 5); report per-seed spread, not only the mean.
3. Frozen-transfer test: derive learnings on split A, inject as skills (`--skill`), score held-out B.
4. Never derive learnings from a task and then score that task.
5. Disable all learnings in any run compared with public boards: task-specific information given to
   the agent counts as cheating on TB [9].

## Submission and leaderboard rules

| Board | Open? | Rules |
|---|---|---|
| Terminal-Bench 2.1, 4.x | **closed to community** [9] | if reopened: every task, ≥ 5 trials, no timeout/resource overrides, public Hub upload, ATIF on passes, errored trials = 0, judge audit |
| Harbor-Index | instructions published, no closure notice [21] | every task ≥ 5 trials, `timeout_multiplier` exactly 1.0, pinned judge config |
| SWE-bench Verified / Multilingual | academic + paper only [15] | — |
| τ-bench | open, PR-based | full runs, no task filtering; benchmark-side changes are "custom" [28] |
| CL-Bench | "Submit results" on site [25] | rules not checked |

Follow these rules even when not submitting; that is what makes a self-published number credible.

## Existing harness-vs-harness evidence

**AA harness comparison** (same model, max effort, 3 attempts, default or vendor-published harness
settings; index = mean of FrontierCode-AA 2.0, TB 4.1, SWE-Atlas QnA) [11][12]:

| GLM-5.3-Flash | Index | TB 4.1 | $/task | min/task |
|---|---|---|---|---|
| Claude Code | 38.9 | 42.4 | 0.58 | 68 |
| OpenCode | 38.5 | 40.9 | 0.60 | 73 |
| mini-swe-agent | 37.9 | 40.9 | 0.65 | 96 |
| GitHub Copilot | 35.2 | 35.9 | 0.47 | 79 |
| Pi | 29.8 | 26.8 | 0.41 | 58 |
| Codex | 27.8 | 21.7 | 0.59 | 92 |

On GPT-6 Luna the order changes: Codex 25.9, mini-swe-agent 25.1, OpenCode 22.9, Claude Code 22.2,
Pi 21.2 ($0.11/task, cheapest) [12]. A harness does not have one rank across models.

| Other study | Result |
|---|---|
| TB 2.1 official board, same model [10] | Claude Code vs Terminus 2: Fable 5 83.8 / 80.5, Opus 4.7 68.9 / 66.1. Codex vs Terminus 2: GPT-5.5 83.2 / 78.0 |
| Harbor-Index native CLI vs Terminus-2 [20] | GPT-5.5 24.7 / 21.2, Gemini 12.2 / 7.3; none significant; weaker models lose more solves on a swap; vision tasks favour native 12:1 |
| Claw-SWE-Bench, 7 harnesses × 3 models, 350 tasks [13] | spread 10.3 pp (DeepSeek-V4.1-Flash), 24.3 pp (Qwen 3.6-flash); cost on GLM 5.1 $86–$525 per run |
| Leaderboard audit [31] | public records cannot certify model×harness interactions for any top-20 entry; rerun both arms yourself, paired |
| Cost-measurement audit [32] | cache configuration changed cost 3.4×; execution order 1.75–3.82×; report cost per *solved* task |

## Cost and wall-clock

### Arithmetic

`cost = uncached_input × p_in + cached_input × p_cache + output × p_out`. Prices per MTok
(input / cache read / output) [29][33]: GPT-6 Luna $0.10/$0.01/$0.50; GPT-6.2 Sol $2/$0.10/$10;
GPT-6.3 Astra $8/$0.40/$40; Claude Opus 5.5 $4/$0.20/$20 (5-min cache write $5); Haiku 5.5
$0.10/$0.01/$0.50 up to 100k-token prompts, 5× above.

Check against measured TB 4.1 per-trial averages [7]:

| Model (harness) | input (cached) / output | computed | measured | solve | min |
|---|---|---|---|---|---|
| GPT-6 Luna (Codex) | 11.71M (98 %) / 138k | 0.23×0.10 + 11.48×0.01 + 0.138×0.5 = **$0.21** | $0.22 | 15.2 % | 38 |
| GPT-6.2 Sol (Codex) | 3.24M (97 %) / 49k | — | $1.06 | 61.5 % | 20 |
| GPT-6.3 Astra (Codex) | 4.42M (97 %) / 50k | 0.13×8 + 4.29×0.4 + 0.05×40 = **$4.8** | $5.01 | 68.2 % | 25 |
| Opus 5.5 (Claude Code) | 24.08M (97 %) / 269k | 0.72×4 + 23.36×0.2 + 0.269×20 = **$12.9** (+ cache writes) | $14.30 | 65.8 % | 80 |

With no caching, Astra is 4.42×8 + 0.05×40 = **$37**; Opus 24.08×4 + 5.4 = **$102**.

### Assumptions

- **Cheap (C)**: GLM-5.3-Flash or GLM-class. $0.6/trial on TB 2.1-sized and mixed tasks, $1.14 on
  TB 4.1 [7][10][12]. Luna-class is cheaper but solves too little on hard sets to show deltas.
- **Strong (S)**: GPT-6 Astra high on TB 2.1, $1.74/trial [10]; GPT-6.3 Astra max on TB 4.1 [7].
- Best value for development on TB 4.1: GPT-6.2 Sol ($1.06, 61.5 %).
- Aiden's token profile is unmeasured: **budget 1.5–2× these figures** until the first run.
- Wall = trials × minutes ÷ concurrency; excludes image builds, retries, rate limits.
- Sandbox compute is small: at Daytona rates ($0.0504/vCPU-h, $0.0162/GiB-h) a 2 vCPU/4 GiB box is
  $0.17/h, so even 440 trial-hours is ~$73. Daytona gives $200 credit; Modal $30/month [34][35].

### Tiered plan

| Tier | When | Contents (trials) | C | S | Wall | Where |
|---|---|---|---|---|---|---|
| **T0 gate** | every change | unit tests; scripted fake-model run → ATIF validates; no network | $0 | $0 | seconds | Mac |
| **T1 smoke** | before merge | `terminal-bench-sample` 10 + ~6 private tasks ×1 (16) | ~$10 | ~$28 | 16×10÷4 ≈ 40 min | Mac |
| **T2 nightly** | nightly on changed harness | pinned 30-task TB 2.1 subset ×3 (90) | ~$54 | ~$157 | ÷16 ≈ 1 h cloud; ÷4 ≈ 4 h Mac | cloud |
| T2b weekly | weekly | + 20 SWE-Atlas QnA ×3, 20 τ³ ×3, one CL-Bench task stateful + stateless ×3 | +$80–140 (est.) | +$250–600 (est.) | 2–4 h | cloud |
| **T3a publish** | release | TB 2.1 full 89×5 (445) | 445×0.62 = $276 | 445×1.74 = $774 (board: $463–1,070) | ×8 min ÷16 ≈ 3.7 h | cloud |
| T3b | release | TB 4.1 66×3 (198) | 198×1.14 = $226 | Astra 198×5.01 = $992; Opus $2,831 | ÷16: Astra ≈ 5 h, Opus ≈ 17 h | cloud + GPU |
| T3c | release | Harbor-Index 80×5 (400) | ~$240 | ~$2,000 (est. at $5) + judge | ≤ 8 h at ÷32 (timeout-bound) | cloud |
| T3d | optional | DeepSWE 113×3 (339) | 339×0.24 = $81 | 339×4.43 = $1,502 | not estimated | cloud (Pier) |
| T3e | per learning claim | CL-Bench full, 4 arms, 5 rollouts | $100s (est.) | $1,000+ (est.) | hours | cloud |

Harness A/B multiplies by the number of arms. Three arms on TB 2.1 ×3 (801 trials): C ≈ $480,
S ≈ $1,390. Running T2 every night is ~$1.6k/month with C (inference: trigger on change, not cron).

### What each tier can detect

95 % half-width at p = 0.5, ignoring task clustering (so optimistic): n = 16 → ±25 pp; 90 → ±10;
198 → ±7; 330 → ±5; 445 → ±4.6. Smoke detects breakage, nightly detects large regressions, only
paired T3 runs support "better than harness X". Keep the rule that < 3 pp is noise (doc 05).

For A/B comparisons: same model snapshot, same effort, same sandbox provider and resources, same
window, interleaved arms, per-task paired deltas [31][32]. Baselines: `mini-swe-agent`, `pi`, and
the model's native CLI.

### Mac (Apple Silicon) vs cloud

The development machine is arm64, 10 cores, 32 GB.

| Runs on the Mac | Needs cloud sandboxes |
|---|---|
| T0, T1, private repo tasks, Q&A-style and prompt-only sets | anything quoted publicly |
| TB 2.1 subset under amd64 emulation (images are amd64-only; median timeout 900 s on 1 CPU, so slowness can flip results: inference) | TB 2.1 full, TB 4.x (GPU tasks, up to 16 vCPU/32 GB), Harbor-Index ×5 |
| CL-Bench quick schedules (needs local Docker) [25] | T3d, T3e, high concurrency |

TB 4.1 builds from Dockerfiles; arm64 builds were not tested [5][8].

## Requirements this imposes on the harness

| # | Requirement | Why | Today |
|---|---|---|---|
| H1 | Headless one-shot command; prompt via stdin/file; no TTY, no prompts | adapter | `ask` takes argv only (`aiden/cli/ask.py:140`) |
| H2 | Explicit full-autonomy mode covering shell, edits, fetch; recorded as `decided_by=flag`; denials return, never block | containers have no user | `--allow-writes` exists (`aiden/cli/ask.py:159`, `aiden/approval.py:97`); shell coverage to verify |
| H3 | All budgets settable or off: turns, cost, output tokens, wall-clock, per-command timeout | 8 h tasks | 12 turns / $0.50 defaults |
| H4 | Self-deadline and SIGTERM flush; trace written incrementally | a timeout is a valid reward-0 trial that still needs trace and cost [1] | verify |
| H5 | Long-running and background processes, output truncation with notice | terminal tasks run servers | verify |
| H6 | Retries with backoff; distinct exit codes and messages for rate limit, auth, context overflow, refusal, crash | infra failure ≠ model failure [2] | partial (`aiden/retry.py`) |
| H7 | JSONL event stream; session dir and resume by id; final usage incl. cache reads/writes and cost | adapter + CL-Bench | `--json` result (`aiden/cli/ask.py:150`) |
| H8 | Lossless ATIF export: per-call metrics, subagents embedded, compaction/injection as `context_management` steps | viewer, judge, submission | none |
| H9 | Model-agnostic: `provider/model`, base URL, key from env, reasoning effort; no dependence on a host `auth.json` | frozen-model comparisons | providers catalog exists |
| H10 | Cache-stable prompt prefix and provider cache controls; report hit rate | ~7× cost | verify |
| H11 | Pinned config: one file + hash recorded in the trace; **no ambient** user config, instruction files, or learnings unless passed by flag | reproducibility, leakage | new |
| H12 | `--no-learnings` baseline switch; learnings store is a plain directory that can be snapshotted, seeded, frozen | gain measurement | new |
| H13 | One artifact installable in a bare Linux container, amd64 and arm64, glibc and musl; pinned version; fast | install runs per trial | Python 3.12 + uv |
| H14 | Works with only the model endpoint reachable: no update checks, telemetry, or catalog fetch at startup | Pro V2, DeepSWE, allowlisted tasks [17][21] | verify |
| H15 | Flag to disable built-in web tools | restricted rollouts | new |
| H16 | `SKILL.md` skills from a given directory; MCP client (core or bundled extension) | skills injection, GAIA2/τ³ | verify |
| H17 | Image input to the model | vision tasks, 12:1 native advantage [20] | verify |
| H18 | Tools behind an execution-environment interface (fs + exec) | enables external-agent and CL-Bench wrappers (inference) | verify |

"verify" = not checked in code by this research; the analysis chapters own that.

## Changes to `docs/research/05-benchmarks-evals.md`

| It said | Now |
|---|---|
| TB 4.0 current; 4.1 planned | 4.1 released; boards closed to community |
| Harbor v0.23 | 0.28.0, ATIF-v1.8 |
| SWE-bench Verified via local recipe as the field calibration | still runs; no longer a meaningful public signal |
| SWE-bench Pro Verified as the fix for Pro | Scale's Pro V2 is the maintained release [17]; "Pro Verified" not re-checked |
| Open: any published harness-only variance? | yes: AA, Claw-SWE-Bench, Harbor-Index |
| Skip leaderboards as primary signal; use ATIF, don't invent a format | unchanged and reinforced |
| Own `run_swebench.py` loop as the custom harness | replace with a Harbor adapter: one integration, 75 registry datasets [4] |

## Implications for Aiden v2

**Adopt**

1. Harbor installed-agent adapter in a `bench/` folder as a first-milestone deliverable, plus an
   ATIF exporter. ATIF is the *export* format; the native trace may be richer.
2. A native trace schema that is a superset of ATIF: ids, timestamps, per-call usage including cache
   write, parent/child agents, context events, approvals, config hash. The desktop trace viewer and
   the benchmark path then read one source.
3. Headless core first; TUI and desktop are clients of it (H1, H7).
4. Language choice should weigh H13: a single static binary uploads once per trial; a Python or Node
   runtime must be installed in each container (inference). The Harbor shim is Python regardless.
5. Tiers T0–T3 with a pinned cheap model for nightly and a strong model for release.
6. Gain-vs-stateless as the continual-learning metric, shown in the observability page per learning.
7. Learnings are user-reviewable and off by default in evals; model-authored ones earn promotion by
   a held-out gain test.

**Skip** official-board chasing (closed or restricted), SWE-bench Verified as a headline, a bespoke
benchmark runner, and DejaVuBench, CLE, TB Challenges and computer-use sets until competitive.

**Keep** `aiden eval`'s repo-mined tasks in T1, exported in Harbor task format (inference).

## Open questions

- Budget: what monthly ceiling for T2/T3? The table spans ~$10 to several thousand dollars per run.
- Which models define "cheap" and "strong"? Are Anthropic and OpenAI API keys both available, or only
  the current `opencode-go` route (`aiden/config.py:82`)? Public-board comparison needs first-party
  model ids.
- Is the claim to make "better than pi", "close to Claude Code/Codex on the same model", or "learning
  improves it over itself"? Each needs different runs.
- Can Aiden be baked into task images (`--ak skip_install=true`) without breaking comparability?
- Will TB reopen community submissions, and is Harbor-Index (zero rows today) accepting them?
- Not established: judge cost for Harbor-Index and SWE-Atlas; Pro V2 and GAIA2 submission rules.
- AA's Pi result: which pi configuration and extensions? Worth reproducing before building on pi.

## Sources

Fetched 2026-12-16.

1. Harbor docs (custom agents, ACP, hosted agents, network policies, multi-step, skills, error classification): https://github.com/harbor-framework/harbor/tree/main/docs-mintlify
2. Harbor agent source (`base.py`, `installed/base.py`, `installed/pi.py`, `installed/acp.py`): https://github.com/harbor-framework/harbor/tree/main/src/harbor/agents
3. ATIF RFC and models: https://github.com/harbor-framework/harbor/blob/main/rfcs/0001-trajectory-format.md
4. Harbor adapters and `registry.json`: https://github.com/harbor-framework/harbor/tree/main/adapters
5. Harbor sandboxes: https://github.com/harbor-framework/harbor/blob/main/docs-mintlify/sandboxes/pre-integrated-sandboxes.mdx ; TB 2.1 image tags: https://hub.docker.com/r/alexgshaw/fix-git/tags
6. Terminal-Bench news, benchmarks, run pages: https://www.tbench.ai/news , https://www.tbench.ai/benchmarks , https://www.tbench.ai/run , https://www.tbench.ai/news/terminal-bench-4-1 , https://www.tbench.ai/news/terminal-bench-4-0
7. TB 4.1 leaderboard data (public API, POST `package=terminal-bench/terminal-bench`, `name=4-1-0`): https://api.harborframework.com/functions/v1/leaderboard-read
8. TB repository, tag `v4.1.0`: https://github.com/harbor-framework/terminal-bench/tree/v4.1.0
9. TB submission rules and integrity policy: https://github.com/harbor-framework/terminal-bench/blob/main/leaderboard/SUBMIT.md , https://github.com/harbor-framework/terminal-bench-2-1 , https://www.tbench.ai/news/leaderboard-integrity-update
10. TB 2.1 leaderboard data (same API, `terminal-bench/terminal-bench-2-1`, `main`) and tasks: https://github.com/harbor-framework/terminal-bench-2-1
11. AA coding agent methodology: https://artificialanalysis.ai/methodology/coding-agents-benchmarking
12. AA coding agent results, harness comparison (values read from page data): https://artificialanalysis.ai/agents/coding-agents
13. Claw-SWE-Bench: https://arxiv.org/abs/2606.12344
14. SWE-bench leaderboards (embedded data): https://www.swebench.com/
15. SWE-bench submission policy: https://github.com/SWE-bench/experiments ; OpenAI on Verified: https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/ (search summary only)
16. OpenAI on SWE-bench Pro: https://openai.com/index/separating-signal-from-noise-coding-evaluations
17. SWE-Bench Pro V2: https://labs.scale.com/leaderboard/swe_bench_pro_public_v2
18. DeepSWE: https://deepswe.datacurve.ai/
19. DeepSWE repository and Pier: https://github.com/datacurve-ai/deep-swe
20. Harbor-Index announcement and findings: https://www.tbench.ai/news/harbor-index
21. Harbor-Index repository (`job-config.yaml`, submission): https://github.com/harbor-framework/harbor-index
22. SkillsBench: https://arxiv.org/abs/2602.12670
23. Continual Learning Bench: https://arxiv.org/abs/2606.05661
24. DejaVuBench: https://arxiv.org/abs/2612.10884
25. CL-Bench code and site: https://github.com/pgasawa/continual-learning-bench , https://www.continual-learning-bench.com
26. No Reset: https://arxiv.org/abs/2611.41417
27. Continual Learning Exam: https://arxiv.org/abs/2610.33956
28. τ-bench submission guide: https://github.com/sierra-research/tau2-bench/blob/main/docs/leaderboard-submission.md
29. Anthropic pricing: https://platform.claude.com/docs/en/about-claude/pricing
30. LongMemEval-V2: https://arxiv.org/abs/2605.12493
31. Leaderboard audit: https://arxiv.org/abs/2612.00693
32. Cost-measurement pitfalls: https://arxiv.org/abs/2612.15434
33. OpenAI pricing: https://developers.openai.com/api/docs/pricing
34. Daytona pricing: https://www.daytona.io/pricing
35. Modal pricing: https://modal.com/pricing
