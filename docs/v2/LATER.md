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
