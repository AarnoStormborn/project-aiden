# Left for later optimization

Things found while building M0 to M2 that were deliberately not done. Each has the evidence behind it. Update this file when one is done or dropped. Last updated 19 December 2026.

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

- **The Electron window was never launched.** `pnpm install` was configured to fetch the binary (`allowBuilds: electron`) but the download did not finish in this environment. `src/main/main.ts` typechecks only. Also unchecked: whether Electron 45 can run the `.ts` main file directly, `safeStorage` on this machine, and the core running on the user's Node (`AIDEN_NODE`) rather than Electron's. Packaging and the install script (D4) come with the first run of the real app.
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
