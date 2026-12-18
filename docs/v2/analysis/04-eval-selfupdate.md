# Evaluation and Tier-2 self-update

## TL;DR

- **Do not trust the current `resolved` verdict.** Three ways to score broken code as fixed were reproduced offline: a collection error, a fixture error, and a parametrised test id containing a space (D1). An agent can also pass by rewriting the test file (D2).
- **Multi-seed runs are not independent.** Seed 2 starts with seed 1's edits and new files and reports a patch of 0 (D3). Every saved live run used 1 seed.
- **The answer is in the worktree's history** (`git show HEAD~1:<file>`), and the eval agent runs with every tool auto-approved and no isolation (D4). Unusable for public comparison as is.
- **The self-update write policy does not protect the score function.** It blocks `eval/` (task JSON) but allows `aiden/eval/oracle.py`, `aiden/eval/report.py` and `aiden/selfupdate/*` (D5).
- **The self-update static gate with tests cannot pass on this repo**: inside its nesting marker, 26 tests fail and 14 error out of 97 in the two eval/self-update test files (D6).
- Carry the **ideas** (inference/grading seam, discriminating-task validation, infra-failure class, positive-evidence grading, paired gate with floors, blinding the improver). Rewrite the code.
- For public benchmarks, reuse the report concepts and the headless `ask --json` shape. The task model, sandbox, oracle and miner are tied to git + pytest + Python + the host. Build a Harbor adapter and ATIF export instead.
- Health gate: **699 tests, 698 passed, 1 failed** (env-dependent test), 364 s; ruff clean; mypy clean (74 files). Mining tests are about 85% of the runtime.
- No self-update has ever been measured: the only archived proposal ran into an expired API key (both halves 100% infra failure).

## Health gate (measured)

Run with `AIDEN_HOME` set to a fresh temp directory and provider key variables unset. No eval runs, no model calls.

| Command | Result | Duration |
|---|---|---|
| `uv run python -m pytest -q` (+ `--durations=25 -p no:cacheprovider`) | 698 passed, 1 failed | 364.40 s (wall 364.8 s) |
| `uv run ruff check .` | All checks passed | 0.03 s (cached) |
| `uv run mypy` | no issues, 74 source files | 0.21 s (cached) |

- Failure: `test_documented_paths_are_under_aiden_home[AIDEN_HOME]` (`tests/test_docs_consistency.py:70-75`). It compares the README default `~/.aiden` with the last component of the live value, so it fails whenever `AIDEN_HOME` is set to anything else. Re-run with a temp home named `.aiden`: that file passes 12/12.
- Slowest: `test_mining_rejects_candidates_that_do_not_discriminate` 144.9 s; the five mining tests total about 309 s. They mine the live repository.
- Caveat: another pytest process was running in the same checkout during part of this run, so durations are inflated by an unknown amount. The test count and failure are not affected by timing.
- The suite creates and prunes real git worktrees in the developer's repository (see D7).

## What exists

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

## Learnings to carry forward

Format: mechanism / invariant / failure prevented / tests and edge cases. Items marked **(broken)** describe an intent that the code does not currently deliver.

### L1. Inference and grading are separate halves
- **Mechanism:** agent is `(workdir, prompt) -> result` (`runner.py:40-42`); grading reads only the task and the resulting tree (`oracle.py:52`).
- **Invariant:** the grader never depends on how the patch was made.
- **Prevents:** comparing harnesses with different answer keys; lets a fake agent test the whole pipeline without a model (`tests/test_eval.py:253-317`).
- **Edge:** the seam is only real if the grader's inputs (tests, configs) are restored or held outside the agent's reach. They are not today (D2).

### L2. A task is adopted only when it discriminates
- **Mechanism:** replace a function body (keep signature and docstring) with a raise; require the referencing tests to fail; restore; require the same tests to pass (`mine.py:291-325`).
- **Invariant:** every task starts broken and is solvable.
- **Prevents:** free passes and unsolvable items. 40 of 46 candidates were rejected when the set was built (`docs/plan/v0.3-eval-runner.md:112-127`).
- **Constants:** body >= 2 lines (`mine.py:32`); <= 15 failing tests, beyond that it is a rewrite (`mine.py:45`); 120 s per command (`mine.py:35`); 1 task per module by CLI default so one file cannot dominate.
- **Edge cases:** skip dunders and docstring-only bodies; skip files absent from the base commit (`mine.py:213`); never use the eval's own tests as oracle (`mine.py:40`). Tests: `tests/test_eval.py:137,147,580`.
- **Limit:** this measures "restore behaviour from tests", not diagnosis. Some tasks are trivially small (3-line function).

### L3. Verify the pre-state on every run
- **Mechanism:** grade before the agent starts; "already passing" or "could not grade" = infra failure (`runner.py:239-251`).
- **Invariant:** a `resolved` verdict always means a fail-to-pass transition. Test: `tests/test_eval.py:354`.

### L4. Require positive evidence that measurement happened **(broken in part)**
- **Mechanism:** require pytest's terminal summary before drawing any verdict (`oracle.py:23-27, 63-72`).
- **Failure found the hard way:** verdict was "not listed as failed, therefore passed", so a run in a deleted directory scored 100%. Tests: `tests/test_eval.py:741,753`.
- **What is still missing:** the rule must be per test id. Each fail-to-pass id needs an explicit `passed` record from a structured report (JUnit XML, JSON); `ERROR`, not-collected and missing must all count as not passed (D1).

### L5. Infrastructure failure is its own outcome
- **Mechanism:** provider error, setup failure, grading crash, unrunnable tests -> `infra_failure`, excluded from the resolved-rate denominator (`runner.py:234-308`, `report.py:102-113`).
- **Invariant:** a broken runner or expired key never looks like a weak model, and a mostly-dead run is never a result.
- **Constants:** reject a comparison if either side has > 20% infra failures (`report.py:32, 272-279`); delta of counts alone is blind to two equal outages. Tests: `tests/test_eval.py:796,822,838`.
- **Edge:** spend on infra-failed runs is dropped (`runner.py:282-292`); record it.

### L6. Disposable, identical workspaces **(broken in part)**
- **Mechanism:** detached worktree per task; write starting files; commit them so the diff shows only agent work (`sandbox.py:137-159`); private temp root per run; cleanup confined to that root (`runner.py:118-145`).
- **Prevents:** writes reaching the user's checkout through file tools; a nested cleanup deleting a live sandbox (`tests/test_eval.py:768`).
- **Missing:** reset must hard-reset to the recorded start commit and remove ignored files, or better, create a fresh workspace per seed (D3).

### L7. Diff against the recorded start, never `HEAD`
- **Failure:** an agent that committed its own fix produced an empty patch (`sandbox.py:170-204`). Test: `tests/test_eval.py:691`.
- **Invariant:** dirty tree with empty patch is an error, not zero (`sandbox.py:194-199`); a git command that fails is an error (`sandbox.py:184-190`).

### L8. Recursion and leak guards for self-hosted benchmarks
- **Failure:** grading ran the repo's own eval tests, which mined, which graded: 3,523 worktrees, 39 min, full suite 8.5 h (`docs/plan/v0.3-eval-runner.md:180-190`).
- **Mechanism:** env marker on every child (`sandbox.py:31, 230`) and around the agent call (`runner.py:253-274`); refuse to sandbox a commit that is itself a task snapshot (`sandbox.py:88-93`); refuse to mine from commits without the guard (`mine.py:194-201, 346-369`); print the leak count.
- **Root cause worth keeping:** a task's base commit also fixes which version of the repo's own code runs in the worktree. Guards in the current checkout cannot reach it.
- **For v2:** this whole class disappears if tasks run in containers from a task set that is not the harness's own repository.
- **Cost of the guard:** tests that legitimately create sandboxes fail under the marker (D6).

### L9. The gate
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

### L10. Behaviour signals beside pass/fail
- First-edit turn and "did it run tests" (`runner.py:317-365`), because a real harness effect can be invisible to pass/fail (`docs/research/09`, cited in the code).
- Both are derived from the trace after the fact. That is the right design: compute signals from the stored trace, so new signals apply to old runs. The tests-ran detector is wrong (D11): it reads tool **output**, not the command, because the result record does not carry arguments.

### L11. Blind the improver
- **Mechanism:** deny-first write policy: never `config` (behaviour knobs), eval data, policy dir, `.git`, `.venv`; existing tests read-only, new tests allowed; allow-list of roots (`scope.py:32-59, 90-145`).
- **Invariant:** a proposal cannot change what measures it, or widen its own permissions. **(broken, D5)**
- **For v2:** put grader, tasks and policy in a separate package or binary that the proposal cannot write and that is loaded from the **baseline**, not the candidate. Allow-list the surfaces (prompts, skills, extensions) instead of allowing the whole source tree.
- **Constants:** 25 files, 800 lines, so approval is a real review (`scope.py:58-59`). The line rule counts the whole new content of existing files, not changed lines, and ignores new files (`scope.py:172-184`).

### L12. Run each side of an A/B from its own checkout
- **Failure:** an in-process evaluator loads the current harness both times; delta is exactly 0 and passes (`docs/plan/selfupdate.md:49-68`).
- **Mechanism:** subprocess per side with cwd in a checkout of that commit, nesting marker stripped, selected task ids passed explicitly (`pipeline.py:138-226`). Tests: `tests/test_selfupdate.py:618,680,692,732`.
- **For v2:** a harness version is a build artifact with a hash. The runner launches artifacts; it never imports them.

### L13. Proposal, approval, provenance
- Full file contents, `null` = delete; diff rendered from current content; rationale mandatory; evidence list (`proposal.py`).
- Order: policy, static, eval, human; cheap refusals first. No `--yes` flag; non-interactive denies (`cli/selfupdate.py:153-154`).
- Dirty tree blocks the commit, so the recorded evidence matches the committed change (`pipeline.py:332-350`). Test: `tests/test_selfupdate.py:433`.
- Commit carries an `Aiden-Eval` trailer; rejections are archived with both reports (`pipeline.py:397-439`). Keep, but store content hashes and run ids, and have something read the archive.
- An unmeasured change never promotes (`gate.py:125-131`; test `tests/test_selfupdate.py:493`).
- This is the natural shape for v2 "learnings": a proposal (skill, prompt section, memory entry) with evidence pointing at trace ids, gated and approved, with the verdict stored.

### L14. Acceptance checks
`scripts/acceptance_v01.py`: assert correctness, report efficiency (the same question took 11, 17, 14 tool calls, `:112-115`); normalise digit separators before matching (`:82-90`). Substring matching is weak (one expected value is `"fail"`, `:75`), so keep it only as a smoke test.

## Public benchmarks: what is reusable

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

## Keep / port / redesign / deprecate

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

## Defects and gaps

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

## Implications for Aiden v2

Adopt:
- **One trace format for chat and eval.** An eval trial is a session plus a verdict; the traces page then shows benchmark runs with no second system. Store on each: harness build hash, prompt/skill/extension hashes, model, limits, tokens, cost, patch, outcome class (`resolved` / `unresolved` / `infra`), grader output.
- **Harbor as the runner**, Aiden as an installed agent, ATIF as export. Add `preds.jsonl` output for SWE-bench.
- **Headless CLI as a first-class core surface**: instruction in, JSON result and trace out, explicit permission mode, all limits as flags.
- **Grader outside the improver's reach**: separate artifact, run from the baseline, tests restored from pristine copies, verifier in a separate container where the benchmark supports it.
- **Self-update shape for learnings**: evidence-linked proposal, allow-listed surface (skills, prompt sections, extensions), paired gate, human approval, rejection archive that is consulted.

Skip:
- Porting the worktree sandbox, pytest text parsing, or nesting guards. Containers remove the need.
- Tier-2 source self-modification in the first v2 release. With a minimal core and skills/extensions, most learnings need no core change.
- Mined-from-own-repo tasks as the headline metric. Keep them, fixed, as an optional regression extension.

If the Python harness is used for any comparison before the rewrite, fix D1-D4 first; otherwise the numbers are not evidence.

## Open questions

1. Which benchmarks define "compared against other harnesses": Terminal-Bench 4.1, SWE-bench Verified, or a cheaper subset for routine gating? Budget per comparison (trials x tasks x model price)?
2. Is Docker (or a cloud sandbox) an acceptable dependency for eval on the desktop, or is eval a developer-only tool outside the app?
3. Should v2 keep source-level self-update at all, or restrict "continual learning" to skills, prompts and memory?
4. Did past live runs read the answer from git history? The eval traces (under `AIDEN_HOME/eval-sessions/`, outside the repo) were not inspected.
5. Do the 2026-09 live `resolved` results hold under a fixed oracle? Not re-run (needs a model).

## Sources

- Harbor custom agents: https://docs.harborframework.com/agents/custom-agents
- Harbor ATIF: https://docs.harborframework.com/agents/atif
- Harbor `AgentContext`: https://raw.githubusercontent.com/harbor-framework/harbor/main/src/harbor/models/agent/context.py
- Harbor `Metrics`: https://raw.githubusercontent.com/harbor-framework/harbor/main/src/harbor/models/trajectories/metrics.py
- Terminal-Bench run guide: https://www.tbench.ai/run
- Terminal-Bench leaderboard: https://www.tbench.ai/leaderboard
- Terminal-Bench 2.1: https://www.tbench.ai/news/terminal-bench-2-1
