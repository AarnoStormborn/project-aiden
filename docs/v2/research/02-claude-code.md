# Claude Code and the Claude Agent SDK (state as of December 2026)

Primary sources: code.claude.com docs, anthropic.com/engineering, platform.claude.com, the standards sites.
Latest release seen in the changelog: **2.1.347, 2026-12-14** [1]. Bracketed numbers point to `## Sources`.
"Inference" marks my reading, not a documented fact.

## TL;DR

- **The extension formats to adopt as-is are Agent Skills, AGENTS.md and MCP.** All three now sit under the
  Linux Foundation's Agentic AI Foundation (AAIF) [32][33][35].
- **"Plugins" is not one standard.** Claude Code uses `.claude-plugin/plugin.json`. The vendor-neutral **Agent
  Plugins 1.0** (root `plugin.json`, `skills/`, `mcp.json`) is steered by Amazon, Cursor, Microsoft, OpenAI and
  Vercel; Anthropic is not listed [36][37]. Claude Code's plugin docs do not mention it.
- **Claude Code already captures almost everything locally** (messages, tool I/O, and also the system prompt,
  tool definitions and request parameters) as JSONL under `~/.claude/projects/` [6]. The gap is not capture. It
  is a stable schema, a trace UI, replay and a trace-to-learning loop.
- **The transcript format is explicitly internal and changes between releases** [7]. Default retention is 30
  days, plaintext [6]. A documented, versioned trace schema is a real differentiator for Aiden.
- **The built-in tool set is shrinking.** `Glob`/`Grep` are out of the default set on macOS/Linux (shell is used
  instead), and the todo tools are out for current models [2].
- **Harness components go stale.** Anthropic's own advice: each component encodes an assumption about model
  weakness; remove one at a time and re-test after each model release [22]. This argues for a small core with
  removable extensions and an eval gate.
- **Keep model history append-only.** On current Claude models, client-side edits to earlier turns, the system
  prompt or tools can invalidate thinking blocks and by default fail the request [17][18].
- **Harness-only changes move quality measurably** (Anthropic's April 2026 postmortem: three harness changes, no
  model change [26]), and **benchmark infrastructure moves scores by up to 6 points** [25].
- Anthropic's own memory research treats **transcripts as ground truth** and runs an offline pass ("dreaming")
  that checks memory notes against them [27][28]. This matches Aiden's learning goal.

## 1. Core loop and tool set

Loop: gather context, act, verify, repeated until a text-only reply; the user can interrupt or queue a
correction that is read after the current tool calls [4]. SDK bounds: `maxTurns`, `maxBudgetUsd`, each ending in
a typed result subtype (`error_max_turns`, `error_max_budget_usd`, ...) that still carries cost, usage and
session ID [5]. Read-only tools run concurrently; state-changing tools run serially; custom tools opt in with
`readOnlyHint` [5].

| Group | Tools (exact names, usable in rules and hooks) [2] |
|---|---|
| Files | `Read`, `Edit`, `Write`, `NotebookEdit` |
| Execution | `Bash`, `PowerShell`, `Monitor`, `TaskStop` |
| Search | `Glob`, `Grep` (both off by default on macOS/Linux), `LSP` |
| Web | `WebFetch`, `WebSearch` |
| Delegation | `Agent`, `SendMessage`, `ListAgents`, `Workflow` |
| Extension access | `Skill`, `ToolSearch`, MCP resource tools |
| Interaction/flow | `AskUserQuestion`, `EnterPlanMode`/`ExitPlanMode`, worktree, cron and task tools |

Tool contracts worth copying [2]:

| Contract | Behaviour |
|---|---|
| Edit | exact string replace; must be unique unless `replace_all`; read-before-edit (newer models may skip it when the read would need no prompt); a `cat`/`grep`/`sed -n` view counts as a read |
| Read | 25,000 tokens per call, whole-file refusal above 256 KB, explicit `PARTIAL view` notice |
| Bash | 2 min default / 10 min max timeout; `cd` persists, env vars do not; about 30,000 chars inline, overflow spilled to a file whose path plus preview goes to the model; failures get a head+tail excerpt |

The minimal loop is effectively `Read`, `Edit`, `Write`, `Bash` plus `Skill` (inference; the docs do not name a
minimal set). Anthropic's context-engineering guidance is to curate a minimal, non-overlapping tool set [20].
**Code Mode** (experimental, off by default) lets the model write JavaScript that calls several tools per step;
auto mode then reviews the code, not each call [15].

## 2. Extension surfaces and formats

| Surface | What it is | Context cost [8] |
|---|---|---|
| `CLAUDE.md` / `AGENTS.md`, `.claude/rules/*.md` | standing instructions | every request (path rules load on demand) |
| Skill | on-demand instructions + files | description at start, body on use |
| Command | legacy flat `.md`; skills supersede it | as skill |
| Subagent | isolated context with own prompt and tools | isolated; summary returns |
| MCP server | external tools, resources, prompts | names at start, schemas on demand |
| Settings hook | external handler on a lifecycle event | zero unless it returns context |
| Mod | in-process JS/TS handlers, can draw UI | n/a |
| Plugin / marketplace | packaging and distribution | sum of parts |

### 2.1 Skills (Agent Skills standard)

Directory with `SKILL.md`, optional `scripts/`, `references/`, `assets/` [31].

| Spec field | Constraint |
|---|---|
| `name` (required) | 1-64 chars, lowercase/digits/hyphens, no leading, trailing or double hyphen, matches directory |
| `description` (required) | 1-1024 chars |
| `license`, `compatibility` (max 500), `metadata` (string map) | optional |
| `allowed-tools` | optional, experimental |

Progressive disclosure: about 100 tokens of metadata per skill at startup, body (under 5,000 tokens, under 500
lines recommended) on activation, resources on demand [31].

Claude Code extensions (not portable) [10]: `when_to_use`, `argument-hint`, `disable-model-invocation`,
`disallowed-tools`, `model`, `effort`, `context: fork`, `agent`, `background`, `hooks`, `paths`, `shell`, ``
!`cmd` `` context injection. All fields are optional there. Locations: `~/.claude/skills/`, `.claude/skills/`
(nested too), plugin `skills/`; the docs list no `.agents/skills` location. Listing text is capped at 1,536
chars per skill. After compaction, invoked skills are re-attached at 5,000 tokens each, 25,000 total, newest
first [10].

### 2.2 Subagents

`.claude/agents/<name>.md` or `~/.claude/agents/`: YAML frontmatter, body = system prompt. Only `name` and
`description` required; optional `tools`, `disallowedTools`, `model`, `permissionMode`, `maxTurns`,
`autoCompactWindow`, `skills`, `mcpServers`, `hooks`, `memory` (`user|project|local`), `background`,
`omitClaudeMd`, `effort`, `isolation: worktree`, `color`, `initialPrompt` [11]. A **fork** starts with a copy of
the conversation instead of fresh. Above subagents: agent teams (experimental, off by default) [41] and
**dynamic workflows**, JavaScript scripts that orchestrate subagents (16 concurrent by default, 1,000 `agent()`
calls per run) [42].

### 2.3 Hooks

Config is JSON with three levels: event, matcher group, handler [12].

```json
{"hooks":{"PostToolUse":[{"matcher":"Write|Edit",
  "hooks":[{"type":"command","command":"\"${CLAUDE_PLUGIN_ROOT}/scripts/format.sh\""}]}]}}
```

- Locations: user, project, local and managed settings, plugin `hooks/hooks.json`, skill and subagent
  frontmatter. Entries merge; matching hooks run in parallel.
- Handler types: `command`, `http`, `mcp_tool`, `prompt`, `agent` (experimental).
- About 35 events, including `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PermissionRequest`,
  `PostToolUse`, `PostToolUseFailure`, `PostToolBatch`, `Stop`, `SubagentStart/Stop`, `Pre/PostCompact`,
  `SessionEnd`.
- Contract: JSON on stdin with `session_id`, `prompt_id`, `transcript_path`, `cwd`, `permission_mode`,
  `hook_event_name` (plus `agent_id`/`agent_type`). Exit 0 = proceed and apply JSON stdout; exit 2 = block;
  anything else = non-blocking error unless `onFailure: "block"`.
- Hooks can tighten but never bypass `deny`/`ask` rules [13].

### 2.4 Mods (new in 2.1.287+)

A mod is a plugin with `hooks/register.js` exporting `register(on)`; handlers such as `tool.call`, `tool.check`,
`ui.render` observe, rewrite or answer events and can draw panes [16]. Mods are **not sandboxed**: they read
files and secrets, see every prompt, and can approve tool calls; a built-in guard limits that override by
default [16][13]. Lesson: in-process extensibility is full trust.

### 2.5 MCP

Current spec revision **2026-07-28**: stateless, self-contained requests over JSON-RPC, with opt-in extensions
for Tasks, Skills over MCP and MCP Apps [34]. Claude Code supports stdio, Streamable HTTP, WebSocket; SSE is
deprecated; project config is `.mcp.json`; tool search defers schemas [14].

### 2.6 Plugins and marketplaces

Claude Code layout [38][39]:

```text
my-plugin/
  .claude-plugin/plugin.json   # optional; only "name" required if present
  skills/<n>/SKILL.md  commands/*.md  agents/*.md
  hooks/hooks.json     .mcp.json      .lsp.json
  output-styles/  themes/  monitors/  workflows/  bin/   # bin/ is added to PATH
```

Manifest extras: `version`, `dependencies`, `engines`, `userConfig` (prompted values, `sensitive` flag),
`network.hosts` (declarative only), path overrides per component. Unknown top-level keys are stripped. `claude
plugin validate` is the authority [38]. A marketplace is `.claude-plugin/marketplace.json` with `name`, `owner`,
`plugins[]` (`name`, `source`); sources: relative path, `github`, `url`, `git-subdir`, `npm`, `archive`,
`command` [40].

| | Claude Code plugin [38] | Agent Plugins 1.0 [36][37] |
|---|---|---|
| Manifest | `.claude-plugin/plugin.json` | root `plugin.json` with spec `$schema` |
| MCP file | `.mcp.json` | `mcp.json` |
| Portable parts | Claude-defined | skills and MCP servers only |
| Hooks, agents, commands | first-class | client-specific, in reverse-domain folders |
| Governance | Anthropic | TSC: Amazon, Cursor, Microsoft, OpenAI, Vercel |

VS Code loads both, plus Copilot and legacy formats [37]. A 2026-12-07 open letter from OpenAI, Notion,
Microsoft and NVIDIA names MCP, AGENTS.md, Agent Skills and Agent Plugins as standards to adopt; per a secondary
write-up, Anthropic did not sign [59].

## 3. Permissions and sandboxing

Rules are `Tool(specifier)`, evaluated **deny, then ask, then allow**; specificity does not change the order; a
bare-name deny removes the tool from model context [13].

| Mode | Runs without asking [19] |
|---|---|
| `default` (Manual) | reads in working dirs |
| `acceptEdits` | plus file edits and common filesystem commands |
| `plan` | reads (plus classifier-approved commands when auto is available) |
| `auto` | everything, behind a classifier. **Built-in default since 2.1.283** for terminal and VS Code |
| `dontAsk` | pre-approved only; would-prompt is denied (CI) |
| `bypassPermissions` | nearly everything; containers/VMs only |

- `claude -p` and SDK runs default to Manual since 2.1.302; unapproved calls are denied [19].
- Project settings cannot set `auto` or `bypassPermissions`. Protected paths and critical `rm` targets have
  their own checks in every mode [19].
- A built-in read-only command set runs unprompted, with flag and glob exceptions [13]. This is the same problem
  Aiden's `deny_tokens` solves (`AGENTS.md:82`).
- **Auto mode**: two-stage classifier (fast filter, then reasoning) that sees user messages and tool calls but
  not assistant prose or tool results. Reported: users approve 93% of prompts; full pipeline false-positive 0.4%
  on real traffic, but **17% miss rate** on real overeager actions (n=52) [29]. It pauses after 3 consecutive or
  20 total blocks [19].
- **Sandbox**: optional, off by default, Seatbelt/bubblewrap, filesystem plus network isolation, Bash-family
  only; file tools, hooks and MCP servers run outside it. The docs say it "isn't a security boundary" [21].
  Internal use reported 84% fewer prompts [30].
- Containment lessons: put hard boundaries in the environment; treat anything that runs before trust consent
  (project hooks/config) as hostile; an allowed domain is a capability grant; match isolation to the user's
  ability to oversee; custom proxies/allowlists were the weak link [43].

## 4. Sessions, transcripts, checkpoints

Storage under `~/.claude/` [6][7]:

| Path | Content |
|---|---|
| `projects/<project>/<session-id>.jsonl` | one JSON object per line: message, tool use/result, model-request record, metadata |
| `projects/<project>/<session>/subagents/` | subagent transcripts, same format |
| `projects/<project>/<session>/tool-results/` | spilled large outputs, images |
| `file-history/<session>/` | pre-edit file snapshots |
| `history.jsonl`, `stats-cache.json` | typed prompts; aggregated token/cost counts |

`<project>` is the cwd with non-alphanumerics replaced by `-`. Entries link by `uuid`/`parentUuid`; `requestId`
and `tool_use_id` join to telemetry [23]. Resume appends to the same ID; `/branch` or `--fork-session` copies
into a new one. Two processes on one session can lose messages [7]. `/export` is plain text only. Supported
script interfaces are `-p --output-format json|stream-json` and hook `transcript_path` [7]. The SDK can mirror
entries to a `SessionStore` (`append`, `load`, optional list/delete) [44].

**Checkpoints / rewind** [9]: one per user prompt, snapshots kept for the last 100. Restore code, conversation
or both, or summarize from/up to a message (originals stay in the transcript). Not covered: files only Bash
changed, most subagent edits, symlinks/hard links, remote side effects.

## 5. Memory

- **Instructions**: managed, user, project, local `CLAUDE.md`, `@path` imports, `.claude/rules/` with `paths:`
  globs. Since 2.1.277 `AGENTS.md` is read natively; by default only when no `CLAUDE.md` or `CLAUDE.local.md`
  exists at or above cwd (a setting can load both, `CLAUDE.md` only, or managed only) [24].
- **Auto memory** (on by default, machine-local): `projects/<project>/memory/MEMORY.md` index plus one topic
  file per memory, typed `user|feedback|project|reference`. First 200 lines or 25 KB of the index load at start;
  topic files are read on demand with ordinary file tools. Over-limit writes return an error telling the model
  to rewrite the index. It skips what the code already shows [24].
- **Consolidation** is a hosted API feature. **Dreams** (research preview, Managed Agents) reads a memory store
  plus 1-100 past sessions and writes a **new** store; the input is never modified, so the user reviews, adopts
  or discards [28]. I found no documented consolidation command in Claude Code; the index-size nudge above is
  the local mechanism.
- Findings from "The components of agent memory" (2026-11-06) [27]: layers are transcripts, notes,
  representations (wiki), injected context. Stronger models should judge salience; rigid rules such as "record
  only failures" reduced gains; keep injected memory small; give each unit of work its own page with verbatim
  quotes; budget for verification. Reported CL-Bench database reward for Sonnet 5.5: 0.644 to 0.833 with memory.

## 6. Context management

- Auto-compaction summarizes history; `/compact <focus>`; a `PreCompact` hook can archive first [5].
- Reloaded from disk after compaction: root instructions, unscoped rules, auto memory, skill descriptions, plan
  file. Path-scoped rules and nested files reload only when triggered [3].
- Thrash guard: stops auto-compacting if one output refills context after each summary [4].
- **Tool search** on by default: MCP and other tools are deferred and up to 5 matches load per search. Docs: 50
  tools can cost 10-20K tokens and selection degrades past 30-50 [45].
- **API context editing** (beta): `clear_tool_uses_20250919` (defaults: trigger 100k input tokens, keep 3) and
  `clear_thinking_20251015`, applied server-side while the client keeps full history; server-side compaction is
  the recommended primary strategy [17].
- **Preserved thinking** (Fable 5.1/5.2, Mythos 5.1/5.2, Opus/Sonnet/Haiku 5.5) [18]: keep `system`, `tools` and
  sent messages unchanged; append instruction or tool changes as later messages (`tool_addition`/`tool_removal`,
  deferred tools); clear old results only via context editing; store exactly what was sent and received so
  resume and fork replay it. The same page says instruction files that other people can edit belong in
  `tool_result` blocks, not the system prompt. This shapes how extensions, MCP servers and memory may load
  mid-session.
- Engineering guidance: compaction (recall first, then precision), clearing old tool results, note-taking
  outside context, subagents returning 1,000-2,000 token summaries [20]. For long builds, context resets with
  handoff files helped Sonnet 4.5 but were dropped once Opus 4.5 no longer showed "context anxiety" [22].

## 7. Telemetry, and what users lack natively

OTel export is opt-in; traces are beta (`CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1`) [23].

```text
claude_code.interaction            # one per user turn
  claude_code.llm_request
  claude_code.hook                 # detailed beta tracing only
  claude_code.tool
    claude_code.tool.blocked_on_user   # permission wait, measured separately
    claude_code.tool.execution
    (subagent llm_request / tool spans nest here)
```

- Metrics: sessions, lines of code, PRs, commits, cost, tokens, edit-tool decisions, active time.
- Events carry `prompt.id`, `message.uuid`, `request_id`, `tool_use_id`; also tool decisions, compaction, hooks,
  skill activation, errors, retries.
- **Content is redacted by default**, behind separate flags (`OTEL_LOG_USER_PROMPTS`, `..._ASSISTANT_RESPONSES`,
  `..._TOOL_DETAILS`, `..._TOOL_CONTENT`, `..._RAW_API_BODIES`); attributes truncate at 60 KB.

Native inspection: `/context`, `/usage` (attribution to skills, subagents, plugins, MCP), `/insights` (HTML
report over up to 200 new sessions, model tokens charged), `/skill-doctor`, `/export`, transcript viewer
(Ctrl+O), Desktop Normal/Thinking/Verbose views and context card [46][47][48].

| Aiden goal | Claude Code natively (from the pages above; absence is inference) |
|---|---|
| Per-turn timeline with latency, tokens, cost | only through an external OTel backend |
| Step-through replay | rewind and transcript reading; no replay view documented |
| Cross-session browse, filter, compare | session picker/search and aggregate reports; no trace explorer documented |
| Annotate a step, turn it into a learning | not documented |
| Stable schema to build on | explicitly not offered [7] |
| Long-term retention | 30 days default for CLI transcripts (Desktop transcripts are kept) [6] |

Demand signal: several third-party viewers parse the JSONL files, e.g. claude-code-trace and Apache SkyWalking
AI Sessionizer [49][50].

## 8. Desktop app

The Code tab runs the same engine and shares settings, `CLAUDE.md` and memory with the CLI [47]. Parallel
sessions in a sidebar with optional worktree isolation; chat, diff, browser, terminal and file-editor panes;
diff comments and PR monitoring; session details cards; scheduled tasks; Claude can list and message other
Desktop sessions; `/resume` picks up CLI sessions. macOS, Windows, Linux (beta). No Code Mode or agent teams; no
scripting [47]. The docs I read do not state the UI framework.

## 9. Evaluation and harness-design lessons

| Item | Detail |
|---|---|
| Public comparison | Terminal-Bench 4.0 leaderboard uses the Claude Code harness, 5 trials/task. Anthropic reports Opus 5.5 at 66.4% (±2.6, xhigh, its own setup) and reproduces the public Opus 5 score (52.3% vs 51.8%) [51] |
| Harness adapter | Harbor's Claude Code agent defaults to `bypassPermissions`, parses the session JSONL (incl. subagents) into **ATIF** `trajectory.json`, takes cost from the final `result` event [52] |
| ATIF | Harbor's trajectory format, spec at v1.8: steps, tool calls, observations, per-step token/cost metrics, subagent trajectories [53] |
| Reproducible runs | `claude -p --bare` skips hooks, skills, MCP, memory and CLAUDE.md discovery; without it a `-p` run executes project hooks with no trust prompt [54] |
| Extension eval | `claude plugin eval`: cases with regex/tool/LLM graders, 3 runs each, **no-plugin baseline** and delta, CI gate [55] |
| Infra noise | up to 6 points on Terminal-Bench 2.0 between resource setups; publish resources and time limits; distrust gaps under 3 points [25] |
| Eval method | 20-50 tasks from real failures; grade outcomes not paths; pass@k vs pass^k; read transcripts [56] |
| Regressions | effort default, a thinking-clearing bug and a verbosity prompt degraded Claude Code; found mainly by user feedback; fixes: per-model evals and ablations for every prompt change, soak periods [26] |

Long-running design posts:

- **Effective harnesses** (2025-11) [57]: initializer agent writes `init.sh`, a progress file, a JSON feature
  list and a first commit; each later session does one feature, verifies end to end, commits.
- **Harness design for long-running apps** (2026-03) [22]: planner, generator, separate evaluator (self-review
  is over-generous). Full harness about 6 h / $200 vs solo 20 min / $9 on one build, with much better output.
  Remove components one at a time as models improve.
- **Managed Agents** (2026-04) [58]: separate **session** (durable append-only event log), stateless **harness**
  (can crash and resume from the log) and disposable **sandbox** (`execute(name, input)`). Context is a view
  derived from the log. Credentials never enter the sandbox.

## 10. v1 research that is now stale

`docs/research/01-harness-anatomy.md:562-563` cites third-party write-ups for Claude Code internals (`query.ts`,
tool counts, BashTool layers). I did not verify those against any primary source; do not carry them into specs.
Its documented-behaviour claims predate auto mode as default, default tool search, native `AGENTS.md`, mods and
the removal of `Glob`/`Grep` from the default set.

## Implications for Aiden v2

| Decision | Recommendation | Why |
|---|---|---|
| Skills | **Adopt** Agent Skills exactly; validate the 6 spec fields; ignore unknown fields with a warning | AAIF standard; CC skills that use only spec fields load unchanged |
| Instructions | **Adopt** `AGENTS.md` (nested, nearest wins); read `CLAUDE.md` as fallback | 60k+ projects [33] |
| External tools | **Adopt** MCP client, 2026-07-28 with fallback to older servers; defer schemas | standard; context cost |
| Packaging | **Adopt** Agent Plugins 1.0 as native; put Aiden-only parts in its reverse-domain folder; **import** `.claude-plugin/` | vendor-neutral; keeps the Claude ecosystem usable |
| Hooks | **Copy the contract** (event, matcher, stdin JSON, exit 0/2) with a small event set | familiar, language-neutral; no standard found |
| Subagents | **Copy** the markdown+frontmatter shape, later | low cost, portable enough |
| In-process mods | **Skip** | full-trust code conflicts with a minimal, auditable core |
| Marketplace | **Skip** for now; install from path/git | not core |
| Tools | **Adopt** Read/Edit/Write/Bash + Skill; everything else is extension | matches the trend and the brief |
| Trace store | **Adopt** an append-only, versioned, documented event log as the source of truth; derive model context and UI from it; record request snapshots (system prompt, tools, params), permission wait time, hook runs, cost | replay, evals and learnings all need it; see [58] |
| Export | **Adopt** ATIF export (and optional OTel with `gen_ai`-style fields later) | benchmark interop; no collector needed locally |
| History | **Adopt** append-only model history; freeze system prompt and tool list per session, announce changes by appending; compaction is a new event | thinking-block invalidation [18] |
| Retention/privacy | keep until user deletes; 0600; redact known secrets at write time; delete/export per session | CC's plaintext and 30-day choices are both weak for a learning store |
| Learning loop | **Adopt** dreams' shape locally: propose a new memory/skill version from selected traces, show a diff with links to source steps, never overwrite | review gate, provenance |
| Memory layout | index capped in size + topic files | proven, inspectable |
| Classifier auto mode | **Skip** in v2.0; keep Aiden's gate (`AGENTS.md:66-91`) | 17% miss rate, extra model cost |
| Sandbox | **Skip** in core; offer container execution for unattended and benchmark runs | partial sandboxes are not boundaries [21] |
| Benchmarks | headless mode with `--bare`-like flag, pinned versions, machine-readable result with cost; Harbor agent adapter; compare against Claude Code on the **same model** with matched resources, multiple trials | otherwise model and infra dominate |

## Open questions

- Should Aiden's native manifest be Agent Plugins 1.0 only, or also write `.claude-plugin/` so its plugins
  install in Claude Code?
- Read `~/.claude/skills` and `.claude/skills` by default? Convenient, but it pulls in instructions the user
  wrote for a different harness. `.agents/skills` adoption needs checking against other tools.
- Should Aiden import Claude Code transcripts into its trace page? Useful for adoption, but the format is
  unstable [7].
- What does "replay" mean for the owner: viewing, re-rendering the context the model saw, or re-executing from a
  step? The first two need only the log; the third needs file snapshots and cannot undo shell or remote side
  effects [9].
- Does Aiden need non-Claude parity for preserved-thinking rules? Each provider adapter must keep opaque
  reasoning blocks verbatim (inference).
- Terminal-Bench 4.1 standings were only visible through aggregators and a JS-rendered Harbor page; I did not
  verify them and quote none.

## Sources

1. https://code.claude.com/docs/en/changelog; 2. https://code.claude.com/docs/en/tools-reference\
3. https://code.claude.com/docs/en/context-window; 4. https://code.claude.com/docs/en/how-claude-code-works\
5. https://code.claude.com/docs/en/agent-sdk/agent-loop; 6. https://code.claude.com/docs/en/claude-directory\
7. https://code.claude.com/docs/en/sessions; 8. https://code.claude.com/docs/en/features-overview\
9. https://code.claude.com/docs/en/checkpointing; 10. https://code.claude.com/docs/en/skills\
11. https://code.claude.com/docs/en/sub-agents; 12. https://code.claude.com/docs/en/hooks\
13. https://code.claude.com/docs/en/permissions; 14. https://code.claude.com/docs/en/mcp\
15. https://code.claude.com/docs/en/code-mode; 16. https://code.claude.com/docs/en/plugins/mods/overview\
17. https://platform.claude.com/docs/en/build-with-claude/context-editing; 18. https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/change-tools-or-instructions\
19. https://code.claude.com/docs/en/permission-modes; 20. https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents\
21. https://code.claude.com/docs/en/sandboxing; 22. https://www.anthropic.com/engineering/harness-design-long-running-apps\
23. https://code.claude.com/docs/en/monitoring-usage; 24. https://code.claude.com/docs/en/memory\
25. https://www.anthropic.com/engineering/infrastructure-noise; 26. https://www.anthropic.com/engineering/april-23-postmortem\
27. https://anthropic.com/engineering/components-of-agent-memory; 28. https://platform.claude.com/docs/en/managed-agents/dreams\
29. https://www.anthropic.com/engineering/claude-code-auto-mode; 30. https://www.anthropic.com/engineering/claude-code-sandboxing\
31. https://agentskills.io/specification; 32. https://claude.com/changelog/agent-skills-agentic-ai-foundation\
33. https://agents.md; 34. https://modelcontextprotocol.io/specification\
35. https://blog.modelcontextprotocol.io/posts/2025-12-09-mcp-joins-agentic-ai-foundation/; 36. https://agent-plugins.org\
37. https://code.visualstudio.com/docs/agents/reference/agent-plugin-reference; 38. https://code.claude.com/docs/en/plugins/manifest-reference\
39. https://code.claude.com/docs/en/plugins/components; 40. https://code.claude.com/docs/en/plugins/marketplace-reference\
41. https://code.claude.com/docs/en/agent-teams; 42. https://code.claude.com/docs/en/workflows\
43. https://www.anthropic.com/engineering/how-we-contain-claude; 44. https://code.claude.com/docs/en/agent-sdk/session-storage\
45. https://code.claude.com/docs/en/agent-sdk/tool-search; 46. https://code.claude.com/docs/en/commands\
47. https://code.claude.com/docs/en/desktop; 48. https://code.claude.com/docs/en/costs\
49. https://github.com/delexw/claude-code-trace; 50. https://skywalking.apache.org/blog/2026-09-03-ai-sessionizer-first-look/\
51. https://www.anthropic.com/news/claude-opus-5-5; 52. https://github.com/harbor-framework/harbor/blob/main/src/harbor/agents/installed/claude_code.py\
53. https://github.com/harbor-framework/harbor/blob/main/rfcs/0001-trajectory-format.md; 54. https://code.claude.com/docs/en/headless\
55. https://code.claude.com/docs/en/plugin-evals; 56. https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents\
57. https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents; 58. https://www.anthropic.com/engineering/managed-agents\
59. https://dev.to/kanukkr/ai-agent-standards-in-december-2026-mcp-agent-skills-a2a-and-the-new-interoperable-context-3d2b (secondary)
