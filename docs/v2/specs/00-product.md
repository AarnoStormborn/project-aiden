# Spec 00: product and scope

Status: **draft for discussion.** Nothing here is built.

## What Aiden v2 is

A local, single-user **agent harness with a desktop app**. You chat with it and build projects with
it. Every session is recorded in full on your machine, can be replayed and inspected, and can be
turned into learnings that change later sessions.

```
   work (chat, build)  ──►  trace (everything, local)  ──►  inspect (replay, search, cost)
          ▲                                                          │
          └──────────────  learnings (approved, versioned)  ◄────────┘
```

## What makes it different, stated carefully

Local session files are common: Claude Code, Codex and pi all write them. VS Code Copilot has a
local debug-log panel (preview, opt-in). So "local traces" is **not** a differentiator, and "first
trace page" should not be claimed ([research/07](../research/07-observability.md) §4).

The claim Aiden can defend:

1. **Capture is complete**: the exact model input of every call, not a summary of what happened.
2. **The trace page is built in and on by default**, searchable across all sessions.
3. **A trace step can become a learning**, and each learning links back to the steps that justify it.
4. **The trace format is documented and versioned.** Claude Code calls its format internal and
   keeps 30 days by default.

Point 3 is the one that others are least likely to have. Whether learnings raise task success is
unproven (spec 04), so the honest promise is *inspectable and controllable*, not *smarter*.

## Requirements

| ID | Requirement | Spec |
|---|---|---|
| R1 | Multi-turn chat that can read, write and run things in a project folder | 01, 03 |
| R2 | Also usable with no project (general agent) | 01, 03 |
| R3 | Live streaming, interrupt, and messages queued or steered mid-run | 01, 03 |
| R4 | Every session recorded locally, with no external service | 02 |
| R5 | Visual replay and "what did the model see" for any step | 02, 03 |
| R6 | Search across sessions; cost, tokens, errors and duration per session | 02, 03 |
| R7 | Annotate a step and create a learning from it | 04 |
| R8 | Model can propose learnings; none takes effect without approval | 04 |
| R9 | Small core; capabilities added by skills and MCP servers (code extensions in phase 2) | 01 |
| R10 | Headless mode that benchmark runners can drive | 05 |
| R11 | Any model provider; same-model comparison with other harnesses | 01, 05 |
| R12 | Writes and commands are gated; unattended runs deny unless told otherwise | 01 |

## Non-goals for v2.0

| Not doing | Why | Door left open |
|---|---|---|
| Always-on, scheduled, multi-user "persistent agent" | that is a cloud runtime product ([research/05](../research/05-persistent-agents.md)) | protocol allows a daemon later |
| Fine-tuning or any weight training | out of reach locally | ATIF export |
| RLM kernel, deep subagent trees | gains not attributable; kernel bypasses the write gate ([research/04](../research/04-prime-rlm.md)) | child-session API in core, spec 01 |
| Unattended self-modification of Aiden's source | v1 let proposals edit their own grader | skills are the learning surface |
| Plugin marketplace | supply-chain risk | install from path or git |
| Terminal UI | the desktop app replaces it | headless CLI stays |
| Embeddings or vector memory | no evidence it is needed at this size | a later `search` tool |

## Principles

1. **The log is the product.** UI, resume, export, eval metrics and learning all read one record.
2. **Capture in the core, views outside it.** Nothing outside the core can recover what was never recorded.
3. **The core knows nothing about coding.** File and shell tools are separate built-in modules.
4. **Fail closed** at every gate.
5. **A learning can never widen permissions.**
6. **"Done" means observed end to end**, not that tests pass. v1 shows why.
7. **Every constant has a source**, and copied numbers are re-measured.

## Vocabulary

| Term | Meaning |
|---|---|
| project | a folder Aiden works in (optional) |
| session | one conversation, possibly many turns, with its own log |
| turn | one user input and everything the agent does in response |
| span | one timed unit inside a turn: model call, tool call, subagent, compaction, hook |
| trace | the recorded spans and events of a session |
| annotation | a user judgement on a span; changes nothing |
| learning | an approved claim or procedure loaded into later sessions |
| case | a replayable test derived from a trace |
