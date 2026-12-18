# The bash tool

17 December 2026. Research and options. The three architecture choices below were **agreed**; the rest is tuned later.

## How others run commands

| Harness | Process | Time | Output to the model | Long or interactive |
|---|---|---|---|---|
| [Claude Code](https://code.claude.com/docs/en/tools-reference) | new per command; `cd` carries over, env does not | 2 min default, 10 max, model can set | ~30k characters; larger goes to a file with a preview | background flag |
| [Codex](https://github.com/openai/codex/tree/main/codex-rs/core/src/unified_exec) | each call may stay alive as a session | returns after 10 s with a session id if still running | 10k tokens | poll or type into the session; optional terminal |
| [Pi](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/tools/bash.ts) | new per command | no default | last 2,000 lines or 50 KB; full output saved | kills the process tree |
| [OpenHands](https://github.com/OpenHands/software-agent-sdk/tree/main/openhands-tools/openhands/tools/terminal) | one persistent terminal (tmux where available) | returns after 30 s with no output | 30k characters | send keys, reset |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/tools/shell.ts) | new per command | — | — | background flag, tracks process ids |
| [mini-swe-agent](https://github.com/SWE-agent/mini-swe-agent) | new per command | 30 s | first and last 5k characters | none |

## What has been measured

| Finding | Source | Weight |
|---|---|---|
| A fixed 30 s timeout interrupted 60% of Terminal-Bench 4 tasks for mini-swe-agent; on one task it polled 334 times and cost $71 against $2.47 where the model set its own timeout | [Freehand](https://arxiv.org/html/2612.02442) | one preprint, comparing its own harness |
| On frontier models a single shell tool with model-set timeouts beat first-party harnesses; on lower-tier models the order reversed | same | same |
| Compressing tool output cut tokens up to 38% yet raised billed cost 6.8%, mostly because of caching, and could lower task success | [token study](https://arxiv.org/html/2607.12161) | one study, Claude Code |
| All eight agents tested let an "allowed" command do a forbidden thing: `uniq in out` writes a file. In Codex, matching an allow rule also turned the sandbox off | [ParseGap](https://arxiv.org/html/2611.29546) | preprint, reproducible method |

## What this means for Aiden

**1. A list of safe commands is not a boundary.** v1 ran "provably read-only" commands unasked,
judged by their first words. `sort -o` and `uniq in out` write files. The sandbox must be the
boundary, and an allow rule must never switch it off. Lists can only reduce prompts.

**2. The model should control waiting.** Short fixed timeouts cost money. The agreed 2 minute
default, up to 1 hour, set per call, fits this.

**3. Do not rewrite or summarise output.** Cap it, keep the start and end, save the whole thing and
say where it is.

**4. More tools may not help strong models.** It supports keeping the built-in set small, and
testing whether `grep` and `glob` earn their place.

## Choices that shape the architecture

| Choice | Options | Agreed |
|---|---|---|
| Process model | new process per command; one persistent terminal; **hybrid**: new process per command, and one still running when the wait ends becomes a session to poll, type into or stop | hybrid |
| What persists | nothing; `cd` only; `cd` and environment | `cd` only, so each command can be replayed and understood alone |
| Safety boundary | command lists; approval; **OS sandbox** plus approval to leave it | sandbox |

The sandbox library planned ([sandbox-runtime](https://github.com/anthropic-experimental/sandbox-runtime))
is a beta research preview; on macOS it uses `sandbox-exec`, which Apple marks deprecated.
Prototype S3 must show that real builds work inside it.

## Tune later

Output limits and where to cut, the default wait, the tool's description, a terminal (PTY) mode, and
parsing commands to give clearer approval prompts. Traces give the data: timeouts hit, polls per
command, truncated output read again, sandbox denials.

An idea that ties to learning: offer "tests run with `…` and take about 40 s" as a project
learning, drawn from past sessions.
