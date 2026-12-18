# How minimal, extensible harnesses are built

State verified 2026-12-16. `pi:docs/x.md` means the docs shipped inside `@earendil-works/pi-coding-agent@1.10.0` [1][2].

## TL;DR

- **Recommendation: build Aiden's own core** (loop, session and trace store, tool runtime, extension host, wire protocol) and **rent only the provider layer** (`pi-ai` if the stack is TypeScript). Do not build on the Claude Agent SDK, Codex app-server, opencode server, or the whole pi SDK.
- The reason is the product itself: the trace is the differentiator, and no substrate records everything a traces page needs. pi's session file has no entry for retries, permission decisions, request payloads or top-level tool duration (§1.7).
- Comparison rules out two substrates outright. On the Claude Agent SDK, "Aiden vs Claude Code" is the same loop twice; on app-server, "Aiden vs Codex" likewise. On pi SDK, "Aiden vs pi" measures only the extensions.
- **pi is no longer the small four-tool harness v1 studied** (0.85.1). 1.0 shipped 2026-10-01 with built-in MCP, codemode, tool search and virtual models; 9 of the 1.x releases through 1.10.0 list breaking changes.
- The two large downstream users of pi code did not stay on it: OpenClaw owns its runtime and keeps only `pi-tui`; oh-my-pi publishes its own forks of the whole stack.
- **Ship ACP early.** Harbor (the Terminal-Bench runner) has a generic ACP agent, so `aiden acp` gets benchmarked without a bespoke adapter. Harbor also already ships adapters for pi, opencode, Claude Code, Codex, Goose and OpenClaw.
- Adopt Agent Skills, AGENTS.md and MCP (client, as a built-in extension) unchanged. Export ATIF for benchmarks.
- Extension API: one `setup(aiden)` entry, about six registrations and ten hooks, gates that fail closed, `deny > ask > allow`, and **every hook that changes something leaves a trace record**.
- In-process extensions cannot be sandboxed. Declared capabilities are consent and provenance, not a security boundary; say so in the UI.

## 1. pi, the reference minimal harness

### 1.1 Current state

| Item | Value | Source |
|---|---|---|
| Version | 1.10.0, 2026-12-11; npm latest and the local install agree | [1] |
| Licence / owner | MIT; Earendil (Zechner joined April 2026) | [1][3] |
| Runtime | TypeScript, Node >= 22.19, or a Bun-compiled binary | pi `package.json` |
| Stated philosophy | "minimal, extensible agent harness"; skips sub-agents and plan mode | pi `README.md` |
| 1.0 additions | MCP, codemode, deferred tools, virtual models, cache warming | [4], pi `CHANGELOG.md` |

v1 research (`docs/research/00-reference-source-study.md`) describes 0.85.1 and its package set. Treat its pi details as historical.

The v1 `AGENTS.md` says Aiden is "orchestrated around the `pi` coding agent". The Python code has no runtime dependency on pi that I found; `pi` appears as the source of the vendored model catalog (`aiden/providers/data/.manifest.json:3`, `aiden/cli/providers.py:44`).

### 1.2 Layers

```
pi-coding-agent   CLI/TUI/RPC, sessions, resources, extensions, compaction, built-in tools
  pi-agent-core   agent loop + hooks (beforeToolCall, afterToolCall, transformContext, ...)
  pi-ai           providers, models, streaming, usage/cost
  pi-mcp, pi-codemode, pi-schema, pi-tui
```

`pi-ai` and `pi-agent-core` are independently installable MIT packages [1], so "use pi" is really three different decisions (§4).

`AgentLoopConfig` in `pi-agent-core` is the minimal loop seam: `convertToLlm`, `transformContext`, `prepareNextTurn`, `getSteeringMessages`, `getFollowUpMessages`, `beforeToolCall`, `afterToolCall` (`dist/types.d.ts`). This is a good checklist for Aiden's own loop interface.

### 1.3 Extension API

An extension is a TS module loaded in-process: `type ExtensionFactory = (pi: ExtensionAPI) => void | Promise<void>` (`dist/core/extensions/types.d.ts`). It loads from `~/.pi/agent/extensions/`, `.pi/extensions/` (after project trust), settings paths, or packages [2].

| Surface | Members |
|---|---|
| Register | `registerTool`, `registerCommand`, `registerShortcut`, `registerFlag`, `registerProvider`, `registerVirtualModel`, `registerMcpServer`, message/entry/tool renderers |
| Act | `sendMessage`, `sendUserMessage`, `appendEntry`, `appendUsage`, `setActiveTools`, `setModel`, `exec`, `events` bus |
| Lifecycle events | `project_trust`, `resources_discover`, `session_*` (start, shutdown, before_switch/fork/compact/tree), `before_agent_start`, `agent_start/end/before_settle/settled`, `turn_start/end` |
| Model-path events | `context`, `context_with_system`, `before_provider_headers`, `before_provider_request`, `after_provider_response`, `provider_stream_event`, `message_*` |
| Tool events | `tool_execution_start/update/end`, `tool_call`, `tool_result`, `user_bash`, `input` |

Semantics worth copying (all [2]):

- Handlers run in load order, then registration order. Each event is one of: notification, in-place mutation, chained transformation, gate.
- `tool_call` returns `{ block?: boolean; reason?: string; terminate?: boolean }`; a handler that throws **blocks** the tool (fail closed). Other extension errors are logged and the run continues.
- `tool_result` handlers chain as middleware and return partial patches.
- `turn_end` and `agent_before_settle` can append entries and request a continuation; `agent_settled` is the only true "idle" signal.
- Tools carry `annotations` with MCP hint semantics, and `exposure`: `direct | model-only | codemode | deferred | hidden`. Deferred and codemode exposure keep tool schemas out of the prompt.
- A tool can call other tools via `ctx.executeTool()`; nested calls pass through the same hooks and carry `parentToolCallId`.

Traps to avoid:

- `tool_call` handlers may mutate `event.input` in place and **no re-validation follows** [2].
- `before_provider_request` can replace the payload, and the change is not reflected in `getSystemPrompt()` or the transcript [2]. An extension can silently change what the model saw.
- The API is large (40+ events, UI components, TUI renderers). The extension type file alone is about 1,800 lines. It is an extension surface for a terminal product, not a minimal one.

### 1.4 Skills, prompt templates, packages

- Skills implement the Agent Skills spec, also read `.agents/skills/`, and put only name, description and path in the system prompt. `allowed-tools` is parsed and ignored [5].
- A package bundles extensions, skills, prompts and themes; installs from npm, git or a path; optional `"pi": {extensions, skills, prompts, themes}` manifest; host packages are peer dependencies; project packages load only after trust; `-e` tries one without installing [6].

### 1.5 SDK

`createAgentSession()` returns an `AgentSession` (`prompt`, `subscribe`, `steer`, `followUp`, `abort`, `dispose`). Every boundary is injectable: `modelRuntime`, `settingsManager`, `sessionManager` (file or in-memory), `resourceLoader`, `tools`/`customTools`. `AgentSessionRuntime` adds `newSession/switchSession/fork/importFromJsonl`. SDK sessions do not load codemode, tool search or MCP unless you add their factories [7]. Injectable services with in-memory variants are the right shape for tests and eval runs.

### 1.6 RPC and JSON modes

- `pi --mode rpc`: LF-delimited JSON commands on stdin; `response` records and events on stdout; optional `id` for correlation; extension dialogs become an `extension_ui_request/response` sub-protocol [8][9].
- Commands include `prompt`, `steer`, `follow_up`, `abort`, `get_state`, `get_entries {since}`, `get_tree`, `fork`, `clone`, `switch_session`, `compact` [10]. `get_entries` uses the entry id as a durable cursor across restarts.
- Hard-won framing detail: split on LF only. Node `readline` also splits on U+2028/U+2029, which are legal inside JSON strings [8].
- `pi --print --mode json` is what Harbor's pi adapter runs and converts to ATIF [27].

### 1.7 Session tree format

JSONL at `~/.pi/agent/sessions/--<cwd>--/<ts>_<id>.jsonl`, header `{type:"session", version:3, id, cwd, parentSession?}`, entries `{type, id, parentId, timestamp}` [11].

| Entry | Purpose |
|---|---|
| `message` | user, assistant, toolResult, and **system** (prompt sections + tool declarations, patched by name) |
| `compaction` | summary, `firstKeptEntryId`, `tokensBefore`, system checkpoint; originals stay in the file |
| `context_edit` | append-only replace or omit of an earlier entry, for model context only |
| `branch_summary` | what the abandoned branch did |
| `usage` | model spend with no assistant message (cache warming, subagents) |
| `custom` / `custom_message` | extension state outside / inside context |
| `model_change`, `thinking_level_change`, `label`, `session_info` | metadata |

Assistant messages record `api`, `provider`, `model`, `responseModel`, `responseId`, `thinkingLevel`, `usage`, `stopReason`, `errorMessage`, `diagnostics` [12].

What a traces page would miss (from the entry and message types [11][12]; absence is inferred from the documented schema):

| Needed for observability | In pi's file? |
|---|---|
| Top-level tool duration | No. `durationMs` is on the `tool_execution_end` event [13]; only nested calls persist it |
| Retries and their errors | No entry type; `auto_retry_*` are stream events [13] |
| Permission decisions | No; pi has no permission system [14] |
| Exact request payload sent | No; system prompt and tools are replayable, `context`/payload hook edits are not |
| Streaming timing (TTFT, deltas) | No; `pending` messages are not persisted [12] |
| Which extension changed what | No |

`aiden/session.py` already implements an id/parentId JSONL tree, so the shape carries over. **Keep the tree, make Aiden's trace a superset.**

### 1.8 Security stance

No built-in sandbox and no approval before every tool call; project trust only controls what loads; extensions run with full process permissions [14][2]. Aiden v1 is stricter (approval chain, non-interactive deny, `AGENTS.md` "Writing files"). Building on pi would mean re-implementing that as a `tool_call` extension that any other extension shares a process with.

## 2. Other harnesses

| | Stack / licence | Core shape | Extension model | Permissions | Notable for Aiden |
|---|---|---|---|---|---|
| pi 1.10 | TS, MIT | library + CLI + RPC | in-process TS, packages, skills | none built in | best-documented minimal API |
| oh-my-pi 19.x | TS + Rust, MIT [15] | pi fork, batteries included | pi-style extensions, marketplace; SDK, RPC, ACP | not reviewed | 31 built-in tools; local `omp-stats` usage dashboard; `retain/recall/learn/reflect` memory |
| opencode 2.x | MIT [16] | server + clients (TUI, desktop); local `opencode.db` (seen in a local install, schema not inspected) | `Plugin.define` with server, TUI, GUI, RPC parts | rule list `action/resource/effect` | cleanest permission model; **V1 plugins do not run on V2** [17] |
| Goose | Rust, Apache-2.0 [18] | `oi-kit` crates (alpha) + CLI/desktop; `goose acp` | MCP servers are the extensions | not reviewed | desktop-friendly Rust agent; ACP as app backend |
| OpenClaw 2026.12 | TS, MIT [19] | always-on gateway + channels | plugin SDK, skills, ClawHub; pluggable harnesses (Codex etc.) | pairing, optional sandbox | "No external agent framework packages remain"; only `pi-tui` kept [20] |
| Amp | licence not checked [21] | rebuilt CLI ("Neo"), remote control | TS plugins (Bun, separate long-lived process) | old permission system became a built-in plugin; no prompts by default [22] | plugin API includes `registerSkill`, `tool.call` allow / reject-and-continue |
| Crush | Go, FSL-1.1-MIT (source-available) [23] | TUI + client/server HTTP API | Agent Skills, MCP, hooks | has permissions | licence forbids competing products; study, do not embed |

Notes:

- **opencode server API** [16]: `@opencode/sdk` embeds the server in memory, `@opencode/client` talks to it over HTTP. Event subscriptions are "live-only, with no replay or automatic reconnection" [24], so a traces page must read the store, not the stream. Plugin hooks include `session.hook("context"|"prompt"|...)`, `tool.hook("execute.before"|"execute.after")`, `permission.hook("evaluate")`, and synchronous domain "transforms"; registrations return a disposable handle [25].
- **Skill supply chain:** third-party audits in early 2026 reported hundreds to over a thousand malicious ClawHub skills, with widely differing counts [26]. A marketplace is a liability, not a v2 feature.
- **Churn is the norm:** pi breaking changes, opencode's V1 to V2 break, and the Claude Agent SDK removing its V2 session API in 0.3.142 [32]. Whatever Aiden rents goes behind an Aiden-owned interface with a pinned version.

## 3. Open standards

| Standard | Status (Dec 2026) | What it covers | Adopt |
|---|---|---|---|
| Agent Skills [33] | open spec, validator `skills-ref` | `SKILL.md` folders | Yes, exactly |
| AGENTS.md [34] | Agentic AI Foundation (Linux Foundation); 60k+ projects claimed | project instructions; nearest file wins; chat overrides | Yes |
| MCP [35] | 2026-07-28 revision | external tools and resources | Yes, client, as a built-in extension |
| ACP [36][37] | v1 stable; v2 draft since 2026-07-20 | client <-> agent (editors, hosts) | Yes, v1, as an adapter |
| ATIF [38] | v1.8 | finished-run trajectory JSON | Export only |

**Agent Skills.** Required `name` (1-64, lowercase/digits/hyphens, matches directory) and `description` (<= 1024); optional `license`, `compatibility` (<= 500), `metadata`, experimental `allowed-tools`. Progressive disclosure: about 100 tokens of metadata per skill at start, body under 5,000 tokens recommended and under 500 lines, references one level deep [33]. Skills are also the natural **output format for continual learning**: portable, readable, diffable, and usable in other harnesses.

**MCP 2026-07-28** removed the `initialize` handshake and protocol sessions (stateless, version and capabilities per request), added `server/discover`, moved tasks to an extension, replaced server-initiated requests with a multi-round-trip `input_required` result, deprecated Roots, Sampling and Logging, and documents OTel trace context in `_meta` [35]. Use an official SDK; do not hand-roll a client. pi shows it can live outside the core as a replaceable extension [39].

**ACP v1** methods: `initialize`, `session/new|load|resume|list|prompt|cancel`, agent-to-client `session/update`, `session/request_permission`, `fs/*`, `terminal/*`; `_meta` for extensions [36]. v2 reshapes the prompt lifecycle, stable-ID patching, diffs and permission requests; its authors advise gating it behind negotiation and flags [37]. ACP has no trace query, replay or analytics methods, so it is **not** enough as Aiden's internal protocol.

## 4. Build the core, or build on an SDK?

### 4.1 Candidates

| Substrate | What you get | What you give up | Models |
|---|---|---|---|
| **A. Own everything, incl. providers** | total control | provider quirks, OAuth, catalog upkeep | any |
| **B. Own core + `pi-ai`** (recommended) | many providers, usage/cost, maintained by others | a TS/Node or Bun runtime; one dependency's churn | any |
| **C. `pi-ai` + `pi-agent-core`** | plus a tested loop with hooks | loop-level trace control limited to its events and hooks | any |
| **D. pi SDK (`pi-coding-agent`)** | sessions, compaction, extensions, skills, MCP, RPC on day one | pi's session schema, API and release cadence; little left to learn | any |
| **E. Claude Agent SDK** | Claude Code's tools, hooks, permissions, sessions | it runs the Claude Code binary; commercial terms, not OSS; claude.ai login not allowed for third parties [28] | Claude; non-Claude via gateway unsupported [29] |
| **F. Codex app-server** | excellent typed protocol (`thread/turn/item`, approvals, schema generation) | a Rust binary (Apache-2.0) you do not modify without forking; dynamic tools and parts of the protocol are experimental [30] | `wire_api="responses"` only [31] |
| **G. opencode server/SDK** | client/server, desktop-ready, permissions, SQLite | its data model; a just-broken plugin API; live-only events | many |

### 4.2 Effect on the two goals that matter

| Substrate | "Compare against other harnesses" | Learning value | Trace completeness |
|---|---|---|---|
| A / B | clean: an independent harness; same model across competitors | high | as complete as designed |
| C | mostly clean; loop shared with pi | medium-high | good |
| D | Aiden vs pi = ablation of extensions; vs others = largely pi vs others | low | pi's gaps (§1.7), patched by extension |
| E | vs Claude Code is meaningless; other models out | very low | hook-visible only; transcripts are Claude Code's |
| F | vs Codex is meaningless; other models need a Responses proxy | very low | rich item stream, core internals opaque |
| G | results are opencode's plus plugins | low | server's event and store schema |

Comparison caveat that applies to every option: Claude Code officially targets only Claude, Codex only Responses-API providers. Same-model comparisons therefore run **per provider** (Claude models: Aiden, pi, opencode, Claude Code; OpenAI models: Aiden, pi, opencode, Codex). Inference from [29][31].

### 4.3 Recommendation: B

Own the harness, rent the transport.

```
desktop app ──┐                                   ┌─ built-in extensions: MCP, subagents, web
ACP adapter ──┼── Aiden protocol (JSONL/JSON-RPC) │
headless CLI ─┘                │                  │
                        ┌──────▼───────────────────▼──┐
                        │ core: loop · tool runtime ·  │
                        │ permission gate · extension  │
                        │ host · trace/session store   │
                        └──────┬───────────────────────┘
                               │ Aiden `Transport` interface
                            pi-ai (pinned)
```

Why:

1. The traces page and continual learning need a record at every boundary, including the ones a substrate hides.
2. Benchmarks need an independent subject.
3. The loop is small. v1's is 706 lines (`aiden/loop.py`), with its invariants and tests already written; providers are the part that grows without teaching anything.
4. Minimal core is easier to hold when no inherited product features come with it.

Honest costs: slower to a usable desktop app than D; steering, parallel tool execution, compaction edge cases, session migration and OAuth logins must be handled by you or re-ported; D would give MCP, packages and RPC for free.

Reversal conditions:

- If time-to-usable-app outranks learning and independence, take **D**, with Aiden as desktop app + trace indexer + extensions. Be honest that benchmarks then measure "pi configured by Aiden".
- If the loop port stalls, take **C** behind an Aiden `Loop` interface, then replace it.
- If the stack is **Rust**, pi-ai is out. Candidates are `opencode-ai` (Rust port of opencode's provider library [40]), Goose's `oi-kit` (alpha [18]), or own adapters. I did not test either library; this is the main cost of choosing Rust on this axis.

Minimum core (everything else is an extension or skill): loop; transport interface; `read`, `write`, `edit`, `bash`; permission gate; session/trace store; compaction; AGENTS.md + skill loading; extension host; protocol. Read-only helpers (`grep`, `glob`) are optional; MCP, web fetch, subagents, todo, learning analyzers ship as built-in but removable extensions.

## 5. Proposed minimal extension API

A proposal, synthesised from pi [2], opencode [25], Claude Agent SDK hooks [41], Amp [42] and MCP annotations. Names are illustrative.

### 5.1 Entry point and manifest

```ts
export default defineExtension({
  id: "acme.deploy",
  version: "1.2.0",
  apiVersion: 1,                       // refuse to load on mismatch
  capabilities: ["tools", "exec", "net:api.acme.dev"],
  setup(aiden: AidenAPI): void | Disposable { /* register */ },
});
```

```
acme-deploy/
  package.json        # "aiden": { "extensions": [...], "skills": [...] }
  extensions/  skills/
```

Sources: local path, or git at a pinned ref. No registry. npm can come later.

### 5.2 Registration

```ts
interface AidenAPI {
  registerTool<I>(tool: ToolDefinition<I>): Disposable;
  registerCommand(name: string, cmd: CommandDefinition): Disposable;
  registerProvider(name: string, p: ProviderConfig): Disposable;
  registerContextSource(src: ContextSource): Disposable;     // bounded, attributed prompt section
  registerTraceAnalyzer(a: TraceAnalyzer): Disposable;       // read sessions -> findings/proposals
  registerResources(r: { skillPaths?: string[] }): Disposable;
  on<E extends keyof Hooks>(event: E, h: Hooks[E]): Disposable;
  appendEntry(type: string, data: Json): void;               // state outside model context
}

interface ToolDefinition<I> {
  name: string;                        // namespaced for extensions
  description: string;
  inputSchema: JSONSchema;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean;
                  idempotentHint?: boolean; openWorldHint?: boolean };
  exposure?: "direct" | "deferred" | "hidden";
  permissions?(input: I): { action: string; resources: string[] };
  execute(input: I, ctx: ToolContext): Promise<ToolResult>;   // failures are values
}

interface ToolResult {
  content: Array<TextContent | ImageContent>;
  isError?: boolean;
  details?: Json;                      // for UI and trace, not the model
  truncated?: { originalBytes: number; keptBytes: number; spillPath?: string };
}
```

`registerTraceAnalyzer` is the one registration no reviewed harness offers as such. It is how continual learning stays out of the core: analyzers read the trace and emit **proposals** (a skill, a note) that the user or an eval gate accepts.

### 5.3 Hooks

| Hook | Kind | Returns | Failure |
|---|---|---|---|
| `session_start`, `session_end` | observe | - | log |
| `input` | transform / handle | `{ text?, handled? }` | log, pass through |
| `before_run` | transform | added messages, prompt sections | log, pass through |
| `context` | transform (messages only) | `{ messages }` | log, pass through |
| `tool_call` | **gate** | `GateDecision` | **deny** |
| `tool_result` | transform | partial `ToolResult` | log, keep original |
| `before_compact` | transform / cancel | `{ summary?, cancel? }` | log, default compaction |
| `turn_end` | observe / continue | `{ entries?, continue? }` | log |
| `run_end` | observe | - (fires once, truly idle) | log |
| `trace` | observe every record | - (async, never blocks) | log |

```ts
type GateDecision = {
  effect: "allow" | "ask" | "deny";
  reason?: string;                     // shown to user and model
  input?: unknown;                     // rewrite; core re-validates against inputSchema
};
```

Rules:

1. Precedence `deny > ask > allow` across all hooks and configured rules; a configured `deny` is final (opencode [25]; Claude ordering is `deny > defer > ask > allow` [41]).
2. An extension cannot upgrade a core decision. No interactive user means `ask` becomes `deny` (v1 rule).
3. Gates fail closed. The Claude Agent SDK's default lets the action continue when a hook fails unless `onFailure: "block"` [41]; do not copy that default.
4. Mutated input is re-validated (pi does not [2]).
5. No hook may edit the serialized provider payload in the stable API. If a debug hook is added, record the final payload.
6. Every change by a hook appends `{type:"extension_effect", extensionId, hook, before, after}` (hashes plus blobs). This is what makes replay honest and learning attributable.

### 5.4 Capabilities

| Capability | Grants through the host API |
|---|---|
| `tools` | register tools |
| `context` | `before_run`, `context`, context sources |
| `gate` | `tool_call` |
| `fs:read`, `fs:write` | `ctx.fs` |
| `exec` | `ctx.exec` |
| `net:<host>` | `ctx.fetch` |
| `model` | `ctx.complete` (spend is recorded as usage) |
| `trace:read` | read other sessions |

Honest boundary: an in-process JS module can import `node:fs` and ignore all of this. Capabilities buy (a) consent at install and again when the content hash or capability set changes, (b) a narrow host API for well-behaved extensions, (c) provenance in the trace header. For real isolation, the extension runs out of process: an MCP server, or later a subprocess host speaking the same hook protocol. Keep the API serialisable (no live objects in hook payloads) so that move stays possible.

### 5.5 Benchmark hermeticity

- `--no-extensions --no-skills --no-context-files`, or an explicit lockfile.
- Trace header records core version, extension ids + hashes, skill hashes, AGENTS.md hash, model and settings.
- Report "bare Aiden" and "Aiden + extensions" as separate subjects.

## Implications for Aiden v2

| Decision | Item | Why |
|---|---|---|
| Adopt | Own loop, store, gate, extension host, protocol | trace completeness, independent benchmark subject |
| Adopt | `pi-ai` behind an Aiden `Transport`, pinned (TS path) | providers are upkeep, not differentiation |
| Adopt | pi's tree shape, system-prompt-as-entry, `context_edit`, `usage` entries, `agent_settled` distinction | proven, replayable |
| Adopt | additionally persist durations, retries, permission decisions, request payload hash/blob, extension effects | the gaps in §1.7 |
| Adopt | opencode's `action/resource/effect` rules; pi's handler taxonomy | smallest model that composes |
| Adopt | Agent Skills, `.agents/skills`, AGENTS.md | portability; learnings travel |
| Adopt | ACP v1 adapter early; ATIF export; later a native Harbor adapter | benchmarking with little glue; Harbor's generic ACP path yields a thinner trajectory (it emits ATIF v1.6 from session updates [27]) |
| Adopt | MCP as built-in removable extension using an official SDK | minimal core |
| Skip | Marketplace/registry | supply-chain risk |
| Skip | UI/TUI extension APIs in v2.0 | largest, least stable part of pi's surface; add declarative panels later |
| Skip | codemode, virtual models, cache warming | optimisations; add only with benchmark evidence |
| Skip | ACP v2 by default | draft |
| Keep as baseline | pi, opencode, Claude Code, Codex in Harbor | adapters exist [27] |
| Consider | importers for pi / Claude Code / Codex session files into the traces page (inference: useful for users and comparisons; formats other than pi's were not verified as stable) | |

## Open questions

1. TypeScript or Rust? Recommendation B assumes TS; Rust forces a different or home-grown provider layer.
2. Is learning value a goal of equal weight to shipping? It is the hinge between B and D.
3. Must extensions from other ecosystems (pi packages) load? I assume no: skills port, code extensions do not.
4. Is Bun acceptable as the desktop sidecar runtime, or Node only? Affects packaging; not researched here.
5. Should project-local extensions exist at all in v2.0, or only user-level plus project skills?
6. Do subscription logins (not API keys) matter? `pi-ai`/pi support several; each provider's terms need checking before relying on them.
7. Not verified: opencode 2 and Codex session schemas in detail, Goose and oh-my-pi permission models, `oi-kit` / `opencode-ai` crate maturity, whether Harbor's ACP agent works with a local unpublished agent end to end.

## Sources

1. npm / GitHub, pi: https://www.npmjs.com/package/@earendil-works/pi-coding-agent , https://github.com/earendil-works/pi
2. pi extensions: https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md
3. https://lucumr.pocoo.org/2026/4/8/mario-and-earendil/
4. https://www.trendingtopics.eu/pi-1-0-earendil-en/
5. .../docs/skills.md (same repo path as [2]); 6. .../docs/packages.md; 7. .../docs/sdk.md; 8. .../docs/rpc.md; 9. .../docs/rpc-extension-ui.md; 10. .../docs/rpc-commands.md; 11. .../docs/session-format.md; 12. .../docs/message-types.md; 13. .../docs/json.md; 14. .../docs/security.md
15. https://github.com/can1357/oh-my-pi
16. https://opencode.ai/docs/build/sdk/ , https://github.com/anomalyco/opencode
17. https://opencode.ai/docs/migrate-v1/ , https://opencode.ai/docs/build/plugins/migrate-v1/
18. https://github.com/aaif-goose/goose
19. https://github.com/openclaw/openclaw
20. https://docs.openclaw.ai/agent-runtime-architecture
21. https://ampcode.com/
22. https://ampcode.com/news/neo
23. https://github.com/charmbracelet/crush
24. https://opencode.ai/docs/build/client/
25. https://opencode.ai/docs/build/plugins/server/ , https://opencode.ai/docs/permissions/
26. https://cyberpress.org/clawhavoc-poisons-openclaws-clawhub-with-1184-malicious-skills/ , https://particula.tech/blog/openclaw-security-crisis-malicious-ai-agents (secondary reporting)
27. https://github.com/harbor-framework/harbor/tree/main/src/harbor/agents/installed (`pi.py`, `acp.py`)
28. https://code.claude.com/docs/en/agent-sdk/overview
29. https://code.claude.com/docs/en/llm-gateway
30. https://learn.chatgpt.com/docs/app-server ; TS bindings generated locally with `codex app-server generate-ts --experimental` (codex-cli 0.160.0)
31. https://learn.chatgpt.com/docs/config-file/config-reference
32. https://code.claude.com/docs/en/agent-sdk/sessions
33. https://agentskills.io/specification
34. https://agents.md
35. https://modelcontextprotocol.io/specification/2026-07-28/changelog
36. https://agentclientprotocol.com/protocol/v1/schema
37. https://agentclientprotocol.com/announcements/acp-v2-draft
38. https://docs.harborframework.com/agents/atif
39. .../docs/mcp.md (same repo path as [2])
40. https://opencode.ai/docs/build/ai/rust/
41. https://code.claude.com/docs/en/agent-sdk/hooks
42. https://ampcode.com/docs/plugin-api
