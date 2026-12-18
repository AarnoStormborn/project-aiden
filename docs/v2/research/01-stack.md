# Language and desktop stack for Aiden v2

## TL;DR

- **Recommendation: (a) TypeScript core + Electron**, with the core as a headless process behind a versioned protocol. The desktop app, the CLI and the benchmark adapter are all clients of that one core. No Rust of our own at the start.
- **Runner-up: (e) keep the Python core, add an Electron shell.** It saves the rewrite; it costs a two-language codebase, a bundled interpreter and a weaker plugin story.
- **The deciding criterion is extension authoring.** TypeScript harnesses load user code in-process (pi with `/reload`, Claude Code mods). The Rust and Go harnesses surveyed (Codex, Goose, Crush, Zed) push users to subprocesses, MCP, scripts or WASM.
- **The language does not decide benchmark scores.** A same-model Terminal-Bench 4 run put five harnesses (Rust, TypeScript, Python) within about 6 points, none significantly different from goose; cost differed by up to 75% ([goose][goose-bench]).
- **Tauri is losing this particular use case.** OpenCode (April 2026) and Conductor (November 2026) moved from Tauri to Electron. Goose still ships Electron after scrapping its Tauri rewrite (for scope reasons, not Tauri faults).
- **The counter-signal is real:** OpenCode is now rewriting its desktop and CLI in native Rust. It can afford a custom GPU UI framework, a second plugin runtime and a Rust port of its provider SDK. A solo developer cannot.
- **Rewrite size is smaller than it looks:** about 8.6k of 14.7k source lines need porting if the TUI is dropped and the provider layer is replaced by `pi-ai`, the source Aiden's catalog is already generated from.
- **No first-party Rust SDK from Anthropic or OpenAI.** MCP is not a differentiator: TypeScript, Python and Rust SDKs are all Tier 1.
- **Before committing, run two spikes:** hot-reload an extension in an Electron utility process, and render a 10k-event trace.

## 1. What a rewrite actually touches

Measured with `wc -l` on the working tree (December 2026). Python 3.12; runtime dependencies are only `httpx`, `rich`, `prompt_toolkit` (`pyproject.toml`).

| Area | Source lines | Fate under a TypeScript rewrite (inference) |
|---|---:|---|
| `aiden/tui` | 3,454 | Replaced by the desktop UI; keep at most a thin CLI |
| `aiden/providers` (+ `scripts/sync_catalog.py`, 283) | 2,662 | Replaceable by `pi-ai`; the catalog is vendored from it (`scripts/sync_catalog.py:6-12`) |
| `aiden/tools` | 2,377 | Port; policies and gates are the valuable part |
| `aiden/eval` | 1,571 | Port or replace with Harbor |
| `aiden/cli` | 1,166 | Rewrite as protocol client |
| `aiden/selfupdate` | 1,001 | Redesign around the new scope |
| `aiden/context` | 349 | Port |
| loop, session, config, events, etc. | ~2,150 | Port |
| **Total `aiden/`** | **14,734** | **~8.6k to port if TUI and providers drop out** |
| `tests/` | 8,939 | Rewritten; only the data fixtures (`tests/fixtures/*.sse`) carry over unchanged |

The existing architecture doc fixes Python and a terminal UI as premises (`docs/architecture/aiden-architecture.md:23`, ADR-09 at `:536`). Both premises are reopened by the new scope.

## 2. What shipping agent products use (December 2026)

| Product | Core | Desktop UI | User extensibility | Evidence |
|---|---|---|---|---|
| Claude Code / Claude desktop | TypeScript, compiled ahead of time with Bun into native binaries | Electron | Plugins: skills, MCP, command/HTTP hooks, plus in-process JS "mods" | [release 2.1.339][cc-rel], [npm][cc-npm], [hooks docs][cc-hooks], [desktop, secondary][claude-electron] |
| Codex CLI / app | Rust (`codex-rs`) | Electron shell running a bundled `codex app-server`; merged into ChatGPT desktop July 2026 | Skills, MCP, hooks, plugin bundles; V8 for model-written "code mode" | [repo][codex], [app issue][codex-issue], [Electron rationale][codex-hn], [merge][codex-merge], [plugins][codex-plugins] |
| pi | TypeScript; small Rust daemon (`pi-env`) for remote execution | Experimental: SwiftUI and WinUI 3 windows around a web UI | In-process TS extensions via `jiti`, `/reload` | [repo][pi], [extensions][pi-ext], [env][pi-env], [p4-mac][pi-mac] |
| OpenCode | TypeScript server; Rust CLI in preview | Electron, now being replaced by native Rust ("Rune", `dev` builds) | TS plugins; Rust clients add JS script plugins | [post][oc-electron], [Rune][oc-rune], [native CLI][oc-clirs] |
| Goose | Rust | Electron | MCP extensions, shell-script hooks | [package.json][goose-pkg], [hooks][goose-hooks] |
| Zed | Rust | Native GPUI | WASM extensions (languages, themes, debuggers, snippets, MCP servers) | [docs][zed-ext] |
| Crush (1.0, Dec 2026) | Go | none (TUI) | Bash plugin scripts, MCP, skills, hooks | [plugins][crush-plug] |
| OpenHands | Python agent server; TypeScript UI | Electron, bundling `uv` and Node to run Python | server-side | [repo][openhands], [download script][openhands-uv] |
| Hermes Agent | Python | Electron | Python plugins | [repo][hermes] |
| Cursor (now Grok Build) | not disclosed | VS Code fork (Electron); Agents Window rewritten Nov 2026 on its own foundation, stack not published | | [rewrite, secondary][cursor] |
| Conductor | Rust process supervisor (before the move) | Electron since 0.95.0 (was Tauri) | wraps other agents | [changelog][conductor] |

No surveyed product ships a Python core with a Tauri shell, so (e)+Tauri has no precedent here.

## 3. Who switched stacks, and why

| Switch | When | Stated reason | Lesson for Aiden |
|---|---|---|---|
| Codex CLI: TypeScript to Rust | mid-2025 | No Node install, OS sandboxing, memory and performance, protocol-based extensibility ([devclass][codex-rust]) | Valid for a mass-distributed CLI with a security team. |
| OpenCode desktop: Tauri to Electron | April 2026 | WebKit rendered slower and inconsistently on macOS/Linux; launching the server as a sidecar hurt startup and failed at times; a TS server runs inside Electron's Node ([post][oc-electron]) | Directly applicable: same shape as a TS core plus desktop app. |
| OpenCode desktop: Electron to native Rust | Nov 2026 onward | Speed and memory; README claims 10-100x, without published figures ([README][oc-rune]) | A third-party measurement saw UI memory 192 MB vs 708 MB, but the bundled TS server still used 755 MB ([note][rune-bench]). |
| OpenCode CLI: TypeScript to Rust (preview) | Nov 2026 onward | Native TUI. It remains a client of the TS server and needs a separate Bun process for TS plugins, whose UI arrives a frame or more late ([plugins doc][oc-plugins]) | This is the tax a native host pays to keep TS plugins. |
| Conductor: Tauri to Electron | Nov 2026 | "faster and more stable", easier to debug ([changelog][conductor]) | Second independent Tauri exit. |
| Goose: Electron to Tauri (abandoned attempt) | announced April 2026, code removed May 2026 | Doing a protocol migration and a UI redesign at once stalled quality ([discussion][goose-removal], [announcement][goose-20]) | Separate the core protocol work from the UI work. |
| Claude Code: stayed TypeScript | 2026 | Bun runtime was ported Zig to Rust ([Willison][bun-rust]); then AOT compilation was chosen over porting the app ([release][cc-rel]; rationale [secondary][cc-aot]) | Startup and memory can be attacked below the language. |

Port cost data point: the Bun port relied on an existing TypeScript test suite as its conformance oracle and cost about $165k at API prices for over a million lines ([Willison][bun-rust]). The lesson is the oracle: write language-neutral fixtures before porting anything.

## 4. Extensions and hot-loading (the deciding criterion)

| Mechanism | Author writes | Reload | Can intercept loop, context, compaction, UI? | Stacks |
|---|---|---|---|---|
| In-process module (`jiti`) | a `.ts` file, npm imports work | re-import on `/reload` | Yes, all of it | TS |
| In-process `importlib` | a `.py` file | weak: `reload` does not rebind existing references ([docs][py-reload]); shared site-packages | Yes | Python |
| Embedded JS/Lua VM | script against a host API you design and version | fast | Only what the host API exposes; no npm ecosystem | Rust, Go |
| WASM component (wasmtime, Extism) | source plus a compile toolchain | reload the `.wasm`; you build the watcher | Only the declared interface | Rust |
| Subprocess + JSON-RPC | any language | restart the process | Only events you serialise; latency per hook | any |
| MCP server | any language | restart | Tools, resources, prompts only. No loop hooks | any |
| Shell hooks | a script | immediate | Fixed event list | any |

- pi is the reference implementation: `jiti` with `moduleCache: false`, and a `virtualModules` map so extensions can import the host API from inside a compiled binary ([loader.ts][pi-loader]). Project-local extensions load only after a trust prompt ([docs][pi-ext]).
- `pi-durable` shows safe reload semantics: a running tool call finishes on the old code; the next phase uses the new one ([README][pi-durable]).
- Node runs `.ts` natively by stripping types (stable since 24.12), but the module cache still applies, so reload needs cache-busting or `jiti` ([Node docs][node-ts]).
- Zed's WASM route needs authors to install Rust and target `wasm32-wasip2` ([docs][zed-ext]). That is the wrong bar for "the agent writes itself a new tool mid-session".
- In-process extensions run with full permissions and can hang or crash the core ([pi docs][pi-ext]). Put the core in its own restartable process and persist events before acting on them.
- Inference: every reload of a cache-bypassing loader retains some of the old module graph. Restarting the core process is the fallback.

A Rust core does not remove the need for TypeScript or a script VM; it adds a boundary between them. For Aiden that means designing a plugin ABI before having any plugins.

## 5. Criteria comparison

Scale: `++` strong, `+` good, `0` workable, `-` costly. These are judgements from the evidence below.

| Criterion | (a) TS+Electron | (b) TS+Tauri sidecar | (c) Rust+Tauri | (d) Rust+GPUI | (e) Python+shell | (f) TS+Rust helper |
|---|---|---|---|---|---|---|
| Minimal core | + | + | + | 0 | + | + |
| Extension authoring and hot reload | ++ | ++ | - | - | 0 | ++ |
| LLM provider ecosystem | ++ | ++ | 0 | 0 | ++ | ++ |
| MCP SDK | ++ | ++ | ++ | ++ | ++ | ++ |
| Local storage | + | + | ++ | ++ | ++ | + |
| PTY and sandbox | + | + | ++ | ++ | 0 | ++ |
| Packaging and updates | + | 0 | ++ | 0 | - | 0 |
| Bundle size and memory | - | 0 | ++ | ++ | - | - |
| Long trace rendering | ++ | 0 | 0 | - (build it) | ++ with Electron | shell's |
| Headless in containers | + | + | ++ | ++ | 0 | + |
| Solo velocity with coding agents | ++ | + | 0 | - | ++ short term, 0 later | + |

### LLM provider SDKs

- Anthropic ships Python, TypeScript, C#, Go, Java, PHP and Ruby; no Rust ([docs][anthropic-sdks]). OpenAI lists Rust only under community libraries ([docs][openai-sdks]).
- TypeScript options: official SDKs, the Vercel `ai` package, and `@earendil-works/pi-ai` (MIT, 1.10.0), which already backs Aiden's catalog.
- Rust has community crates (`rig-core`, `genai`) and OpenCode's own port ([ai-rs][oc-airs]). Expect to own wire quirks.

### MCP

- TypeScript, Python, Rust, Go, C# and Ruby are all Tier 1 ([SDK list][mcp-sdks]). Rust's `rmcp` is at 3.15.0 ([crates.io][rmcp]). Not a differentiator.

### Local storage (SQLite)

- Python `sqlite3` and `rusqlite` (0.44) are settled.
- `node:sqlite` needs no native addon but is still "Stability 1.2, release candidate" ([docs][node-sqlite]). Electron 45.7 bundles Node 24.23 ([releases][electron-rel]). `better-sqlite3` is the mature alternative and needs per-Electron-ABI builds.
- `pi-durable` offers SQLite (WAL) and JSONL backends and warns JSONL keeps the whole history in memory ([README][pi-durable]). Use SQLite for the trace page's queries; put it behind an interface.

### Terminal, PTY and sandboxing

- PTY: `node-pty` (1.1.0) in Node; `portable-pty` in Rust, which OpenCode wraps in a standalone daemon ([README][oc-pty]).
- Sandbox: Codex maintains Seatbelt, Linux and Windows backends in Rust ([source][codex-sandbox]). TypeScript can use `@anthropic-ai/sandbox-runtime` (Seatbelt, bubblewrap, Windows; labelled beta research preview) ([README][srt]).
- Aiden today has no in-process sandbox by design (`AGENTS.md`, "Shell commands"). Containers cover benchmarks. Sandboxing is therefore not a reason to choose Rust now.

### Desktop packaging, size, memory

| Artifact (latest release assets) | Size |
|---|---|
| Crush, macOS arm64 tarball (Go CLI) | 31 MB |
| pi, per-platform archives (Bun-compiled) | 48-62 MB |
| Goose CLI, macOS arm64 tar.gz (Rust) | 58 MB |
| Codex, macOS arm64 tar.gz (Rust) | 115 MB |
| Goose desktop, macOS arm64 zip (Electron + Rust) | 184 MB |
| OpenCode desktop, macOS arm64 dmg | 348 MB |

Sources: [pi][pi-rel], [Goose][goose-rel], [Codex][codex-rel], [Crush][crush-rel], [OpenCode][oc-rel].

- One developer's same-app comparison: 57 MB (Tauri) vs 323 MB (Electron) on disk, idle memory 109 vs 128 MB ([post][tauri-leave]). One app, one OS.
- Electron has a standard updater (`electron-updater`). Tauri has its own updater with a separate signing key, and sidecar binaries need per-target-triple names and signing ([sidecar docs][tauri-sidecar]).
- Tauri's Chromium (CEF) runtime is only in 3.0 alpha and adds hundreds of MB, which removes the size advantage ([docs][tauri-cef]).
- A Python core means shipping an interpreter or `uv` plus wheels inside the app, as OpenHands does ([script][openhands-uv]).
- macOS signing and notarization apply to every stack; each extra bundled binary is one more thing to sign.

### Long trace rendering

- Virtualize regardless of stack. Store large payloads out of line and load them on expand.
- Electron gives one rendering engine everywhere, plus Chromium's profiler. Tauri uses WebKit on macOS and WebKitGTK on Linux; OpenCode named this as a reason to leave. No benchmark of a virtualized agent transcript across engines was found.
- GPUI moved to a standalone repository in December 2026 and is pre-1.0 with breaking changes ([coverage][gpui]). Tables, charts, markdown and diff views would be assembled from third-party kits or written by us.

### Headless CLI and benchmarks

- Harbor already installs agents with whatever they need (curl scripts, npm, nvm) inside task containers ([agents][harbor]). A static binary is a convenience, not a requirement.
- Harbor has a generic ACP adapter accepting `binary`, `npx`, `uvx` or `local` distributions, and records trajectories in ATIF ([acp.py][harbor-acp]). **Speaking ACP and exporting ATIF makes any stack benchmarkable.**
- Startup measured on the dev machine (median of 10): `python -c 0` 11 ms, `node -e 0` 20 ms. Both are noise next to a multi-minute task.
- Rust wins on static musl binaries and memory. pi shows TypeScript can ship single files with `bun build --compile` ([script][pi-build]); a compiled binary only bundles statically known imports, so runtime plugin loading needs the loader work in section 4 ([Bun docs][bun-compat]).

### Velocity for one developer with coding agents

- Agents handle Rust well: one analysis reports 72% (Rust), 67% (Python), 56% (TypeScript) solve rates on SWE-bench variants, and type errors under 1% of agent time ([Evil Martians][martians]). The authors flag confounded task mixes, so this does not establish a language effect. It does undercut "agents cannot write Rust".
- The same post's Rust-vs-Rails trials cost more in Rust (one greenfield app: $65 vs $53). That is not a TypeScript comparison.
- The bigger cost of Rust here is design work (plugin ABI, provider quirks, UI kit), plus review by a developer whose machine currently has no `cargo` on `PATH`.
- TypeScript gives one language and one set of types across core, protocol, UI and extensions. `typescript` 7.0.2 is current on npm.

## 6. Option verdicts

| Option | Verdict |
|---|---|
| (a) TS + Electron | **Recommended.** Best extension story, one language, matches OpenCode's stated April 2026 reasoning. Accept a 200-350 MB app. |
| (b) TS + Tauri sidecar | Skip. Pays Rust toolchain plus sidecar lifecycle to get WebKit. Little of our code would be Rust. |
| (c) Rust + Tauri | Skip for now. Best footprint and CLI; wrong for hot-loadable user code and a single developer. |
| (d) Rust + native UI | Skip. The trace page is the product, and it is the most expensive thing to build natively. |
| (e) Python core + shell | **Runner-up**, with Electron rather than Tauri. |
| (f) TS + Rust helper | Not a separate starting point. It is where (a) goes if a measured need appears (PTY daemon, sandbox, indexing). |

## 7. Recommendation

```
 Electron renderer (React): chat, projects, traces
        |  typed protocol (JSON-RPC over MessagePort)
 ------ v ----------------------------------------------
 core process (Node; Electron utilityProcess in the app)
   loop | tools | approval | event store (SQLite) | providers
   extension host: jiti-loaded .ts, skills, MCP clients
        ^  same protocol over stdio
        |-- `aiden` CLI (headless, `--json`)
        |-- ACP adapter --> Harbor / editors
```

Rules that keep this reversible:

1. The core imports nothing from Electron and uses no Bun-only API. It targets Node 24 (OpenCode had to remove Bun APIs before it could run inside Electron, [post][oc-electron]).
2. The UI talks to the core only through the protocol. That is what let Codex keep one core behind a CLI and an app, and what would let us swap the shell.
3. The event log and trace schema are language-neutral and specified before the code. They are the asset; the implementation is replaceable.
4. Extensions never run in the renderer. UI contributions start declarative.

**Runner-up: (e).** Keep the Python core, expose it over the same protocol over stdio, build the UI in Electron. It gets to a trace page fastest and keeps 699 tests (count from `README.md`; not re-run). Choose it if the first milestone must be weeks, not months, and third-party extensions are not a near-term goal. It remains a fair first step for prototyping the trace UI even under (a), provided the protocol is defined first; do not end up maintaining both cores.

**What would change my mind**

| Evidence | New choice |
|---|---|
| The owner values Python (RL tooling, RLM kernel, familiarity) over in-process plugin ergonomics | (e) |
| Extensions are settled as MCP + skills + shell hooks only, with no in-process code | (c) becomes competitive |
| A hard requirement for under ~100 MB installed or a static musl CLI, with a second Rust-fluent contributor | (c) |
| The reload spike fails (leaks, stale modules, native dependencies in extensions) | (a) with an out-of-process extension host; re-score (c) |
| Tauri 3 with CEF reaches stable and size stays acceptable | Revisit the shell only; the core is unaffected |

## Implications for Aiden v2

**Adopt**

- TypeScript on Node 24, Electron shell, core as a separate process.
- A protocol-first split, with ACP and ATIF export for benchmarking.
- pi's loader pattern (`jiti`, no module cache, virtual host modules, project trust) as the design reference.
- SQLite event store behind an interface; try `node:sqlite` first, fall back to `better-sqlite3`.
- `pi-ai` for providers, unless the learning goal requires owning the wire layer (open question). Depend on `pi-ai` only; the loop stays ours.
- Language-neutral golden fixtures (SSE streams, session logs, policy cases such as the shell-command rules in `AGENTS.md`) extracted from the Python tests before porting.

**Skip**

- Tauri, GPUI, WASM plugins, a custom script VM, and any Rust of our own in v2.0.
- Porting the TUI. A plain headless CLI is enough.
- Rewriting UI and protocol simultaneously while also keeping the old core alive (Goose's failure mode).

**Spikes before specs are frozen (each a day or two, throwaway)**

1. utilityProcess core loads a `.ts` extension, reloads it 100 times, and survives an extension that throws or loops; measure memory.
2. Virtualized trace view with 10k events and large tool outputs; measure scroll and open time in the packaged app.
3. Sign, notarize and auto-update a hello-world build with one native module.
4. Run the headless core under Harbor on a handful of tasks.

## Open questions

- Is owning the provider layer part of the learning goal? If yes, port Aiden's three wire protocols rather than adopting `pi-ai`.
- Which platforms at launch: macOS only, or Linux and Windows too? macOS only weakens the case against a system webview, but not the sidecar argument.
- Do extensions need to contribute UI (panels, custom trace renderers)? That decides the second half of the extension API.
- Should the RLM experiment (persistent Python kernel, ADR-07) ship as an extension that spawns Python? It works under any stack.
- Is a 200-350 MB download acceptable to the owner?
- Unverified here: stacks of Devin desktop, Warp and Cursor's new Agents Window; whether OpenCode's stable desktop channel has already switched to Rune.

## Sources

Accessed December 2026. Repository files were read from each default branch.

- `anthropic-sdks` <https://platform.claude.com/docs/en/cli-sdks-libraries/overview> · `openai-sdks` <https://developers.openai.com/api/docs/libraries>
- `mcp-sdks` <https://modelcontextprotocol.io/docs/sdk> · `rmcp` <https://crates.io/crates/rmcp>
- `cc-rel` <https://github.com/anthropics/claude-code/releases/tag/v2.1.339> · `cc-npm` <https://www.npmjs.com/package/@anthropic-ai/claude-code>
- `cc-hooks` <https://code.claude.com/docs/en/hooks> · `claude-electron` <https://rrows.net/2026/07/07/why-claude-still-ships-as.html>
- `bun-rust` <https://simonwillison.net/2026/Jul/8/rewriting-bun-in-rust/> · `bun-compat` <https://bun.com/docs/compiler/compatibility>
- `cc-aot` <https://thenewstack.io/claude-code-bun-aot/> · `codex` <https://github.com/openai/codex>
- `codex-rel` <https://github.com/openai/codex/releases/latest> · `codex-rust` <https://www.devclass.com/ai-ml/2025/06/02/nodejs-frustrating-and-inefficient-openai-rewrites-ai-coding-tool-in-rust/1619589>
- `codex-issue` <https://github.com/openai/codex/issues/25671> · `codex-hn` <https://news.ycombinator.com/item?id=46859054>
- `codex-merge` <https://www.neowin.net/amp/openai-launches-chatgpt-work-and-unveils-unified-desktop-app-with-codex-built-in/> · `codex-plugins` <https://developers.openai.com/codex/plugins/build/>
- `codex-sandbox` <https://github.com/openai/codex/tree/main/codex-rs/sandboxing/src> · `pi` <https://github.com/earendil-works/pi>
- `pi-rel` <https://github.com/earendil-works/pi/releases/latest> · `pi-ext` <https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md>
- `pi-loader` <https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/extensions/loader.ts> · `pi-durable` <https://github.com/earendil-works/pi/blob/main/packages/durable/README.md>
- `pi-env` <https://github.com/earendil-works/pi/blob/main/packages/env/README.md> · `pi-mac` <https://github.com/earendil-works/pi/tree/main/apps/p4-mac>
- `pi-build` <https://github.com/earendil-works/pi/blob/main/scripts/build-binaries.sh> · `oc-electron` <https://dev.to/brendonovich/moving-opencode-desktop-to-electron-4hip>
- `oc-rune` <https://github.com/anomalyco/opencode/blob/dev/packages/desktop/README.md> · `oc-clirs` <https://github.com/anomalyco/opencode/blob/dev/packages/cli-rs/README.md>
- `oc-plugins` <https://github.com/anomalyco/opencode/blob/dev/packages/cli-rs/docs/plugins.md> · `oc-airs` <https://github.com/anomalyco/opencode/blob/dev/packages/ai-rs/README.md>
- `oc-pty` <https://github.com/anomalyco/opencode/blob/dev/packages/process-daemon/README.md> · `oc-rel` <https://github.com/anomalyco/opencode/releases/latest>
- `rune-bench` <https://note.com/hacklog_stealth/n/n57cdb8d4c339?hl=en> · `goose-pkg` <https://github.com/aaif-goose/goose/blob/main/ui/desktop/package.json>
- `goose-rel` <https://github.com/aaif-goose/goose/releases/latest> · `goose-20` <https://goose-docs.ai/blog/2026/04/08/goose-acp-and-new-tui/>
- `goose-removal` <https://github.com/aaif-goose/goose/discussions/9367> · `goose-hooks` <https://goose-docs.ai/blog/2026/05/14/goose-hooks>
- `goose-bench` <https://goose-docs.ai/blog/2026/10/28/same-brain-different-bill> · `zed-ext` <https://github.com/zed-industries/zed/blob/main/docs/src/extensions/developing-extensions.md>
- `gpui` <https://theterminal.space/software/gpui-standalone-repo-0-3-0-zed-delta> · `crush-plug` <https://crush.charm.land/plugins/index>
- `crush-rel` <https://github.com/charmbracelet/crush/releases/latest> · `openhands` <https://github.com/OpenHands/OpenHands>
- `openhands-uv` <https://github.com/OpenHands/OpenHands/blob/main/scripts/download-uv.mjs> · `hermes` <https://github.com/NousResearch/hermes-agent>
- `cursor` <https://www.testingcatalog.com/cursor-becomes-grok-build-with-a-rewritten-agents-window/> · `conductor` <https://www.conductor.build/changelog/0.95.0-agents-that-manage-your-local-workspaces>
- `tauri-leave` <https://dev.to/mmvergara/why-i-moved-my-ai-app-from-tauri-to-electron-even-though-tauri-looked-nicer-1315> · `tauri-sidecar` <https://v2.tauri.app/develop/sidecar>
- `tauri-cef` <https://v3.tauri.app/develop/cef/> · `electron-rel` <https://releases.electronjs.org/releases.json>
- `node-sqlite` <https://nodejs.org/api/sqlite.html> · `node-ts` <https://nodejs.org/api/typescript.html>
- `py-reload` <https://docs.python.org/3/library/importlib.html#importlib.reload> · `srt` <https://github.com/anthropic-experimental/sandbox-runtime>
- `harbor` <https://github.com/harbor-framework/harbor/tree/main/src/harbor/agents/installed> · `harbor-acp` <https://github.com/harbor-framework/harbor/blob/main/src/harbor/agents/installed/acp.py>
- `martians` <https://evilmartians.com/chronicles/type-errors-cost-our-coding-agents-under-one-percent-of-their-time>

[anthropic-sdks]: https://platform.claude.com/docs/en/cli-sdks-libraries/overview
[openai-sdks]: https://developers.openai.com/api/docs/libraries
[mcp-sdks]: https://modelcontextprotocol.io/docs/sdk
[rmcp]: https://crates.io/crates/rmcp
[cc-rel]: https://github.com/anthropics/claude-code/releases/tag/v2.1.339
[cc-npm]: https://www.npmjs.com/package/@anthropic-ai/claude-code
[cc-hooks]: https://code.claude.com/docs/en/hooks
[claude-electron]: https://rrows.net/2026/07/07/why-claude-still-ships-as.html
[bun-rust]: https://simonwillison.net/2026/Jul/8/rewriting-bun-in-rust/
[bun-compat]: https://bun.com/docs/compiler/compatibility
[cc-aot]: https://thenewstack.io/claude-code-bun-aot/
[codex]: https://github.com/openai/codex
[codex-rel]: https://github.com/openai/codex/releases/latest
[codex-rust]: https://www.devclass.com/ai-ml/2025/06/02/nodejs-frustrating-and-inefficient-openai-rewrites-ai-coding-tool-in-rust/1619589
[codex-issue]: https://github.com/openai/codex/issues/25671
[codex-hn]: https://news.ycombinator.com/item?id=46859054
[codex-merge]: https://www.neowin.net/amp/openai-launches-chatgpt-work-and-unveils-unified-desktop-app-with-codex-built-in/
[codex-plugins]: https://developers.openai.com/codex/plugins/build/
[codex-sandbox]: https://github.com/openai/codex/tree/main/codex-rs/sandboxing/src
[pi]: https://github.com/earendil-works/pi
[pi-rel]: https://github.com/earendil-works/pi/releases/latest
[pi-ext]: https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md
[pi-loader]: https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/extensions/loader.ts
[pi-durable]: https://github.com/earendil-works/pi/blob/main/packages/durable/README.md
[pi-env]: https://github.com/earendil-works/pi/blob/main/packages/env/README.md
[pi-mac]: https://github.com/earendil-works/pi/tree/main/apps/p4-mac
[pi-build]: https://github.com/earendil-works/pi/blob/main/scripts/build-binaries.sh
[oc-electron]: https://dev.to/brendonovich/moving-opencode-desktop-to-electron-4hip
[oc-rune]: https://github.com/anomalyco/opencode/blob/dev/packages/desktop/README.md
[oc-clirs]: https://github.com/anomalyco/opencode/blob/dev/packages/cli-rs/README.md
[oc-plugins]: https://github.com/anomalyco/opencode/blob/dev/packages/cli-rs/docs/plugins.md
[oc-airs]: https://github.com/anomalyco/opencode/blob/dev/packages/ai-rs/README.md
[oc-pty]: https://github.com/anomalyco/opencode/blob/dev/packages/process-daemon/README.md
[oc-rel]: https://github.com/anomalyco/opencode/releases/latest
[rune-bench]: https://note.com/hacklog_stealth/n/n57cdb8d4c339?hl=en
[goose-pkg]: https://github.com/aaif-goose/goose/blob/main/ui/desktop/package.json
[goose-rel]: https://github.com/aaif-goose/goose/releases/latest
[goose-20]: https://goose-docs.ai/blog/2026/04/08/goose-acp-and-new-tui/
[goose-removal]: https://github.com/aaif-goose/goose/discussions/9367
[goose-hooks]: https://goose-docs.ai/blog/2026/05/14/goose-hooks
[goose-bench]: https://goose-docs.ai/blog/2026/10/28/same-brain-different-bill
[zed-ext]: https://github.com/zed-industries/zed/blob/main/docs/src/extensions/developing-extensions.md
[gpui]: https://theterminal.space/software/gpui-standalone-repo-0-3-0-zed-delta
[crush-plug]: https://crush.charm.land/plugins/index
[crush-rel]: https://github.com/charmbracelet/crush/releases/latest
[openhands]: https://github.com/OpenHands/OpenHands
[openhands-uv]: https://github.com/OpenHands/OpenHands/blob/main/scripts/download-uv.mjs
[hermes]: https://github.com/NousResearch/hermes-agent
[cursor]: https://www.testingcatalog.com/cursor-becomes-grok-build-with-a-rewritten-agents-window/
[conductor]: https://www.conductor.build/changelog/0.95.0-agents-that-manage-your-local-workspaces
[tauri-leave]: https://dev.to/mmvergara/why-i-moved-my-ai-app-from-tauri-to-electron-even-though-tauri-looked-nicer-1315
[tauri-sidecar]: https://v2.tauri.app/develop/sidecar
[tauri-cef]: https://v3.tauri.app/develop/cef/
[electron-rel]: https://releases.electronjs.org/releases.json
[node-sqlite]: https://nodejs.org/api/sqlite.html
[node-ts]: https://nodejs.org/api/typescript.html
[py-reload]: https://docs.python.org/3/library/importlib.html#importlib.reload
[srt]: https://github.com/anthropic-experimental/sandbox-runtime
[harbor]: https://github.com/harbor-framework/harbor/tree/main/src/harbor/agents/installed
[harbor-acp]: https://github.com/harbor-framework/harbor/blob/main/src/harbor/agents/installed/acp.py
[martians]: https://evilmartians.com/chronicles/type-errors-cost-our-coding-agents-under-one-percent-of-their-time
