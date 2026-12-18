# Aiden

A minimal, extensible agent harness with local traces, replay and learnings, in TypeScript.
One headless core; a desktop app and a CLI sit on top. It is meant to be compared against other
harnesses on public benchmarks.

## Status

**Milestone M0 (foundations) is nearly done. There is no runnable agent yet.**

| Piece | State |
|---|---|
| Design pack and report (`docs/v2/`) | written; decisions D1–D3, D8–D10 made, D4–D7 deferred, D5 open |
| Trace record + protocol schemas (`packages/protocol`) | frozen at v1, 8 tests |
| Prototype S4: `pi-ai` as the model transport | done: usable (see the 18 Dec 2026 log) |
| Prototype S3: OS sandbox for shell commands | done: works with two settings caveats |
| Core loop, tools, permissions, trace store | M1, not started |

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
