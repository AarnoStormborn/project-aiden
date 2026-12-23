# Left for later optimization

Things found while building M0 to M2 that were deliberately not done. Each has the evidence behind it. Update this file when one is done or dropped. Last updated 20 December 2026.

## Agent behaviour (needs repeated runs, 3 or more per task, before any claim)

- **Gives up earlier than `pi`.** `gcode-to-text` with Haiku: Aiden 0 of 3 (12 to 18 steps, ends with an honest "could not do it" note and leaves a message in the output file); `pi` 2 of 3 (20 to 29 steps). A general "finish the job" clause was added to the core prompt (`packages/core/src/prompt.ts`) and is **untested**: its 3-run check was cut off. Keep or revert after a measured run, then check the other four tasks for regressions.
- **Baseline is a smoke test.** 5 tasks, one run each, `NovitaAI/tb21-file-recovery`. Aiden 2 of 5, `pi` 2 of 5. Single runs vary more than the effects we want to see (input tokens on one task ranged 96k to 218k).
- **Input tokens counts cached tokens**; compare cost in dollars too.

## Core

- **No compaction.** Over 90% of the context window ends the turn with a notice. Needed before long real tasks.
- **Large images are refused** (over 3000 px a side) instead of shrunk; `pi` shrinks them. Needs an image library (pure JS `jpeg-js` and `pngjs` are slow on 24 MP and cannot do WebP or GIF) or a native one that is hard to bundle. Images also stay in context for every later step; consider dropping old ones.
- A killed Aiden leaves detached shell children; the per-step snapshot is approximated by one snapshot before each tool batch; secret hiding is a floor, not a guarantee.
- `uv` crashes inside the macOS sandbox (S3 finding).

## Edit tool (M2b)

- Live edit tasks were too easy (4 of 4 for both variants, zero tool errors). Need harder tasks: nested multi-line edits, tab-indented files, long files, stale reads.
- The ladder misses tabs-versus-spaces indentation (9 of 315 corpus cases). A rung for it risks guessing; only add it with a corpus case that proves no wrong-place edit.
- The corpus mix is a coverage list, not measured frequencies.

## Benchmarks and tooling

- `bench/baseline/run.sh` passes the API key on the command line (`--ae KEY=...`), so it shows in process lists. Move it to an env file or inherited environment.
- A stray `ANTHROPIC_BASE_URL` in the shell breaks the `pi` run; the script unsets it.
- Aiden's real input to Harbor tasks costs about 20 s of Node install per trial; bake Node into a base image or use `--skip-install` with a prebuilt image.
- Publishable comparison (M8) needs a bigger task set, repeated runs and a fixed budget (decision D5, still open).

## M3 to M5 (added 19 December 2026)

- **Electron: launched and checked, but not fully.** 19 Dec 2026: the window opens, the core child starts, the renderer connects, the preload bridge exposes only `pickFolder`, `openInEditor`, `saveKey`, `notify`, and `require` is undefined in the page (sandbox on). Not checked: the native folder picker, notifications, packaging and the install script (D4). The core runs on the `node` found on PATH (`AIDEN_NODE` overrides). The GitHub release download of the binary is about 40 KB/s here; it was fetched from a mirror and verified against the official SHA-256 before use. Windows and Linux were not tried.
- **Pull requests were tested against a fake `gh`.** Run once against a real repository. Review comments are counted, not shown.
- **Line to step links are file-level.** The traces page links each changed file to the step that recorded it; a line in a diff does not yet link to the step that wrote it (needs per-edit hunks in `file.change`).
- **The trace page has no conversation next to the timeline**; the inspector shows the selected step's text instead. Playback steps through rows every 500 ms; it is not time-scaled.
- **Scrolling smoothness, first-token latency and a real 10,000-event session** (the 10,000 records measured were synthetic tool calls) are not measured.
- **Search does not look inside blobs** (full tool output, model replies). Only the ask, final answer, commands, errors, changed paths and notices are indexed.
- **MCP**: stdio only; no HTTP servers, no OAuth, no resources or prompts, no reconnect when a server dies mid-session (its calls fail with a message). A project's server is not started at all until the person trusts that exact command in Settings (a changed command is untrusted again); because its tools are unknown until it starts, the model cannot ask for them before then.
- **Skills**: a changed skill takes effect in the next session. Install from Git, pinning, and the Agent Plugins layout are not built.
- **Keys**: the browser build can only use `ANTHROPIC_API_KEY`; there is no key entry outside Electron.
- **A trace that fails to parse reads as empty** when the damage is in the last two lines (the torn-write rule). Show a diagnostic.
- **App polish not done**: compaction notice, context meter uses a 200k default when the model's window is unknown, no keyboard shortcuts in chat, narrow-window layout is rough.

## Providers and keys (added 20 December 2026)

- **Keys are in a file, not the keychain.** `<data dir>/auth.json`, mode 0600 in a 0700 folder (same protection as `gh` or the AWS CLI). The core is a separate process and also runs in containers, where no keychain exists. A keychain-backed `KeyStore` can replace the file behind the same four methods (`get`, `set`, `remove`, `hint`). Anyone who can run code as the user can read it; the OS sandbox keeps the model's own tools out of the data folder, but `full` mode does not.
- **Subscription sign-in is not offered.** Providers that only offer OAuth (for example `openai-codex`) are left out of the list, and providers that offer both show only the key option. pi-ai has the login flows; the app has no screen for them yet.
- **The model list is the catalog that ships with pi-ai**, not a live query of the provider. A model released after this pi-ai version will not appear; `refreshModels` exists in pi-ai and is not wired up. There is no field to type a model id by hand.
- **Ambient credentials** (AWS profiles for Bedrock, Google Application Default Credentials for Vertex) are detected by pi-ai and show as "key from environment"; there is no screen to set them, and `Test` on them has not been tried.
- **Base URL and custom endpoints** are still only `AIDEN_BASE_URL` (one override for every provider). Per-provider endpoints (a local server, Azure resource names) need settings the global file does not have yet.
- **A running session keeps its model.** Changing the default does not change open sessions; there is no switch-model-mid-session control (the session records provider and model per call, so adding one is small).
- **`Test` costs a few tokens** (16 output tokens on the cheapest paid model, or the model chosen). Non-Anthropic providers were tested through the transport with scripted replies and the no-key path only; only Anthropic was called for real.

## Composer (added 20 December 2026)

- Model, effort, mode and folder are not remembered per project; every new session starts from the global defaults (effort off).
- No attach (+) menu; the prototype showed one, the app has none.
- Branches: no delete, merge or stash. A not-yet-open folder shows no branch until its first session exists (`projectRoot` rule).
- Mode cannot change while a turn runs (the core refuses); the prototype allowed it.
- Host is Local only; SSH and Container are disabled placeholders.
- The effort menu scrolls when a model offers seven levels; not tuned.

## Look and feel (added 20 December 2026)

- Themes are per device only: no per-project theme, no import or export, no sync.
- Light presets (Daylight, Frost) were not walked through every screen; check diffs, traces and approval cards in them.
- Font sizes scale message and code text and the whole window (zoom); some fixed pixel sizes in the traces page do not follow the message size.
- Streaming reveal re-lexes the text each frame; very long answers may need a cheaper incremental renderer.
- Extras: no add or remove of skills from the page (skills are folders on disk), no per-server restart button, no search; a global MCP server's tools are listed only once some project has started it.
- A folder typed in the new-session menu can be created, but a created folder is not made a git repository.
- Review follow-ups (2026-12-21): diff view with per-hunk revert; session menu (rename, pin, delete); footer cost differs from the sidebar total; raw model id flashes on a fresh load; slash menu not offered on the new-session screen; Esc-stop seen only in a unit test, not on a slow turn; trace ribbon along the top of the chat.
- Traces and Settings follow-ups (2026-12-21): per-turn timeline axis; keep the selected step and a URL hash for the Traces page; export (ATIF or JSON) and copy buttons for ids; readable cards for approval, file and notice steps; status grouping; scroll-spy in the Settings jump bar; filter box on the provider list; model display names in Traces.
- Settings pages (2026-12-21): provider list as a searchable master-detail list instead of a select; show/hide toggle on the API key field; remember the last Settings page across reloads.
- Traces round 6 (2026-12-21): flag commands whose output shows a traceback even when the wrapper exits 0; URL hash restore after reload; export per session; search by model and by outcome words; kind and status filters inside a trace; per-turn bar axis; compare two sessions.

## Review panel (2026-12-23)
Rename rows should show `old -> new`; per-file stage/unstage/discard; syntax tint in diffs; undo toast after Restore; "/" focuses the file filter; disable Split under a minimum width; dead column beside the chat rail at ~1000px; composer permission chip loses its label when narrow.

## Workspace panel (2026-12-23)
A real pty terminal (node-pty, rebuilt for Electron) so vim/top/less work and resize is honoured; auto-save as an option; per-hunk stage/revert; the learnings list in Memory (spec 04); open a file at a line from Changes; terminal command echo survives a reload; drag panes into other arrangements.
