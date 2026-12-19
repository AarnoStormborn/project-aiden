# Aiden v2: planning pack

Design pack and status. M0 to M5 are built (see the [report](report/index.html) and [M3 to M5 log](report/log/2026-12-19-m3-m5.md)). Researched December 2026.

**Start with the [design report](report/index.html)**, which is kept up to date and links the daily logs.

## Read in this order

| Doc | What it answers |
|---|---|
| [specs/00-product.md](specs/00-product.md) | What are we building, and what are we not? |
| [specs/01-architecture.md](specs/01-architecture.md) | Stack, processes, loop, permissions, extensions |
| [specs/02-traces.md](specs/02-traces.md) | What is recorded, where, and what "replay" means |
| [specs/03-desktop-app.md](specs/03-desktop-app.md) | Chat and the traces page |
| [specs/04-learning.md](specs/04-learning.md) | How traces become learnings |
| [specs/05-benchmarks.md](specs/05-benchmarks.md) | How we compare with other harnesses |
| [specs/06-roadmap.md](specs/06-roadmap.md) | Order of work and migration |
| [BENCHMARKS.md](BENCHMARKS.md) | Which public benchmarks, where to publish, and the cost |
| [LEARN.md](LEARN.md) | What v1 taught us, to carry forward |

## Where v1 stands

Lint and types are clean and 698 of 699 tests passed (the one failure was caused by the temporary
data folder the check used). Even so:

- each question starts a new conversation, including after `--resume`;
- nothing streams;
- the guard against running cut-off tool calls never fires;
- approval is skipped for some files, and several shell checks can be bypassed;
- cached tokens are billed twice for OpenAI-style providers;
- eval can score broken code as solved;
- the learning system was designed but never built;
- the session log cannot reconstruct what the model was sent.

So v2 is closer to a new build that reuses v1's rules and tests than to a restructure.

## Decided

| # | Decision | Outcome |
|---|---|---|
| D1 | Do extensions run code inside the harness? | Yes, but **deferred to phase 2** until code can be verified as safe. First release: `AGENTS.md`, skills and MCP |
| D2 | Language | **TypeScript**, after comparing with Rust. Electron for the app is the working assumption until prototypes S2 and S5 |
| D3 | Own the loop, or build on an SDK? | **Own the loop.** `pi-ai` for model providers only (spike S4) |
| D8 | Keep a Python version? | **No**, only what is strictly required: the small Harbor benchmark adapter |
| D9 | Design areas | **Agreed 18 December 2026:** agent loop, tools, permissions, extensions (instructions, skills, MCP), traces, desktop app, learning (a starting point), roadmap. See the [report](report/index.html) |
| D10 | Distribution | GitHub Releases with checksums and an install script; no Apple Developer account |

## Still open

D4, D6 and D7 are deferred.

| # | Decision | Recommendation | Main alternative |
|---|---|---|---|
| D4 | May model-written learnings activate alone? | no, always approved | auto-activate in session scope only |
| D5 | What do you want to claim on benchmarks, and with what monthly budget? | same-model comparison with pi first | chase Claude Code and Codex from the start |
| D6 | Is an always-on, scheduled agent part of the goal? | not in v2.0 | design the runtime around a daemon now |
| D7 | Platforms at launch | macOS first | macOS, Linux and Windows |

Smaller questions are at the end of each spec.

## Where the research disagreed

| Topic | Disagreement | How the specs resolve it |
|---|---|---|
| In-process extensions | Claude Code research: skip them, they are full-trust code. Stack and extensibility research: they are the reason to pick TypeScript | decided: kept, with trust prompts and recorded effects (D1) |
| Language | OpenCode and Prime Agent are moving to Rust | noted; their reasons are footprint and speed, which are not our constraint |
| Skills as the first learned artifact | v1 audit suggests it; SkillsBench shows self-written skills hurting | your own rules first; model output stays a proposal |
| Auto-refinement | Prime Agent has it on by default | off until measured |
| The trace-page "gap" | partly true only | claim completeness and the learning link, not novelty |

## How much to trust this

- **Checked directly by me:** the cut-off-call guard, unused `retry.py`, `providers.toml` loading, the
  approval skip path, no conversation history, double-billed cached tokens, test files in
  `~/.aiden`, `pi-ai` and Harbor versions, and that the LangChain post exists.
- **Reported by research agents, not re-checked:** nearly all external claims, costs and paper
  figures, and most v1 defects. Each is sourced in its file. Several come from abstracts, summaries
  or secondary reporting and are marked there.
- **Not tested at all:** extension reload, long-trace rendering, the sandbox, and `pi-ai`'s trace
  visibility. They are spikes S1–S4.
- There is no Prime Intellect post called "continual learning" and no LangChain post called exactly
  "Persistent Agents". The files say which posts were used (Prime Agent; "Building Persistent
  Agents").

## Source material

- `analysis/`: [providers](analysis/01-providers-transport.md) ·
  [loop, tools, safety](analysis/02-loop-tools-safety.md) ·
  [sessions and UI](analysis/03-sessions-events-ui.md) ·
  [eval and self-update](analysis/04-eval-selfupdate.md) ·
  [v1 knowledge](analysis/05-v1-knowledge.md)
- `research/`: [stack](research/01-stack.md) · [Claude Code](research/02-claude-code.md) ·
  [Codex](research/03-codex.md) · [Prime and RLM](research/04-prime-rlm.md) ·
  [persistent agents](research/05-persistent-agents.md) ·
  [extensible harnesses](research/06-extensible-harnesses.md) ·
  [observability](research/07-observability.md) · [benchmarks](research/08-benchmarks.md) ·
  [learning loop](research/09-learning-loop.md)
- [BRIEF.md](BRIEF.md): what the research agents were asked to do.
