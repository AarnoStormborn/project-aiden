# AGENTS.md

Conventions for humans and coding agents working in this repo.

## What this project is

Aiden v2 is a minimal, extensible agent harness in TypeScript with local traces, replay and
learnings, and a desktop app plus a CLI over one headless core. It was restructured from the
v1 Python coding harness; v1 is kept as git tag `v1-python` (`git show v1-python:<path>`).

The design lives in `docs/v2/`. Start at `docs/v2/README.md`, then the spec you need:

| Question | Read |
|---|---|
| what is decided, what is open? | `docs/v2/README.md` |
| how does it fit together? | `docs/v2/specs/01-architecture.md` |
| trace format and storage? | `docs/v2/specs/02-traces.md` |
| desktop app? | `docs/v2/specs/03-desktop-app.md` |
| learnings? | `docs/v2/specs/04-learning.md` |
| benchmarks? | `docs/v2/BENCHMARKS.md`, `docs/v2/specs/05-benchmarks.md` |
| build order? | `docs/v2/specs/06-roadmap.md` |
| a readable overview with diagrams | `docs/v2/report/index.html` |

`conformance/` holds what was carried over from v1 as data: SSE fixtures, the 330 test invariants
as JSON, and `v1-defects.json` (defects v2 must not repeat).

## Commands

```bash
pnpm install                  # node >= 24, pnpm 11
pnpm -r test                  # vitest in every package; no network, must stay fast
pnpm -w exec tsc -p packages/core/tsconfig.json       # typecheck one package (also cli, protocol, bench)
pnpm aiden run "task"         # CLI with the key from .env (Haiku by default)
pnpm bundle                   # dist/aiden/aiden.mjs for containers (headless only; `serve` needs an installed checkout)
pnpm aiden serve              # the core for the app or a browser; then `pnpm --filter @aiden/app build` once
pnpm --filter @aiden/app desktop   # Electron shell (needs the Electron binary; see docs/v2/LATER.md)
pnpm --filter @aiden/app install:mac # build Aiden.app (ad-hoc signed, bundled core) and install it to ~/Applications; rerun to update
node bench/edit/run.ts        # edit corpus table; exits 1 if any edit lands in the wrong place
AIDEN_LIVE=1 pnpm -r test     # also runs the one live test (needs API credit; Haiku only)
```

Spikes (`spikes/`) are throwaway prototypes that answer one question each. They are not part of
the product and are not tested. Their results are recorded in `docs/v2/report/log/`.

## Layout

```
packages/protocol   trace record + JSON-RPC schemas (zod). Frozen at v1; see below.
packages/core       loop, tools, permissions, sandbox, trace store, replay, ATIF export (headless)
packages/cli        `aiden run | sessions | trace | export | serve`
packages/server     JSON-RPC hub over a loopback WebSocket + static server (one core, many clients)
packages/app        React renderer (Vite) and a thin Electron shell (src/main)
bench/              edit corpus (bench/edit), Harbor adapter (bench/adapter), baseline script, bundler
spikes/             S3 sandbox, S4 pi-ai transport
conformance/        data carried over from v1
docs/v2/            design pack, report, dated logs
```

`aiden serve` prints one JSON line with the address and token; open it in a browser or let the Electron shell
spawn it. The renderer is built with `pnpm --filter @aiden/app build` into `packages/app/dist/renderer`.

## Hard rules

1. **Never commit credentials.** Keys are read from the environment or the owner-only key file in the data folder; do not
   print one. Do not open `~/.aiden/auth.json` or `providers.toml` while working.
2. **Errors are values at the tool and provider boundary.** A failure the model can read and
   correct is returned as a result; only fatal conditions throw.
3. **Caps leave traces.** Truncation, an exhausted budget or a dropped call is reported
   explicitly. Silent truncation is a named failure mode.
4. **Every constant has a source** (a doc, a measurement or a comment saying it is a guess).
5. **Tests do not touch the network or the real home folder.** The data directory is injected;
   a test fails if it resolves inside the real home.
6. **Sessions and traces live outside the repo.** Never write a transcript into the working tree.
7. **The trace and protocol formats are frozen at version 1.** Adding a record type or an
   optional field is allowed. Renaming or removing one needs a version bump and a reader for
   the old version. Readers keep unknown record types instead of rejecting them.
8. **An allow list is not a boundary.** The OS sandbox is. `uniq in out` and `sort -o` write
   files (`conformance/v1-defects.json`).
9. **A run with nobody to ask cannot write outside its sandbox.** Deny by default.
10. **Do not edit another agent's research file.** One owner per file in `docs/v2/research/`.
11. **Do not commit unless asked.**

## Documentation upkeep

The design report (`docs/v2/report/index.html`) and a short dated Markdown log in
`docs/v2/report/log/` are updated as decisions and results land. Mark each item decided,
proposed or open, and set the "Last updated" date.

## Style

- TypeScript, strict, ESM (`"type": "module"`), `.ts` import extensions, Node 24 runs `.ts` directly.
- `zod` for anything that crosses a process or file boundary.
- Prefer the standard library; add a dependency only with a reason, and pin it exactly.
- Comments explain *why* and cite the doc or source that justifies the choice.
- Test names state the invariant (`a gap in seq is reported`), not the function under test.
