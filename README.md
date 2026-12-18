# Aiden

A minimal, extensible agent harness with local traces, replay and learnings, in TypeScript.
One headless core; a desktop app and a CLI sit on top. It is meant to be compared against other
harnesses on public benchmarks.

## Status

**M0, M1 and M2 are done; M2b's corpus is done and its live comparison needs harder tasks.** First real-model baseline (Haiku, 5 tasks): Aiden 2/5, `pi` 2/5. There is a headless CLI, no app yet.

| Piece | State |
|---|---|
| Design pack and report (`docs/v2/`) | written; decisions D1–D3, D8–D10 made, D4–D7 deferred, D5 open |
| Trace record + protocol schemas (`packages/protocol`) | frozen at v1 |
| Core: loop, tools, permissions, sandbox, trace store, replay, ATIF (`packages/core`) | M1 done, tested with scripted and fake providers; no compaction yet |
| CLI `aiden run / sessions / trace / export` (`packages/cli`) | M2 built |
| Harbor adapter and baseline script (`bench/`) | baseline run: Aiden 2/5, `pi` 2/5 (smoke test) |
| Edit benchmark (`bench/edit`) | 315-case corpus: zero wrong-place edits; live Haiku run too easy to separate variants |
| Desktop app, traces page, learnings | M3 onward, not started |

The v1 Python harness is removed from the tree and kept as git tag `v1-python`.

## Where to read

- `docs/v2/report/index.html`: overview with diagrams, status and links to dated logs
- `docs/v2/README.md`: decisions and what is still open
- `docs/v2/specs/06-roadmap.md`: build order M0 to M8
- `AGENTS.md`: conventions and hard rules for anyone changing this repo

## Develop

```bash
pnpm install          # node >= 24, pnpm 11
pnpm -r test          # no network
```
