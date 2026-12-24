# 2026-12-24: chat naming

**Decided.** A small model names each chat after its first turn. The setting is global `titleModel {provider, model}`; absent means **Auto**.

- **Auto** = the cheapest priced, non-reasoning model of the session's provider (input + output $/M from the pi-ai catalog; free and unpriced entries are skipped). "Subscription" here means the provider the person already has a key for. With no prices to rank, the chat's own model is used.
- **Choose a model** = any provider and model in the catalog. Global only (a project file may not set it: it spends the person's key), same rule as `provider`.
- The result is a new trace record `session.title` (additive, format v1 unchanged): `{title?, provider, model, auto, cost?, error?}`. The newest record with a title wins in the session list. Its cost is added to the session total.
- A failed call is also a record (`error`), the first line of the request stays as the name, and it is retried on at most one more turn (AGENTS.md rule 3).
- Old sessions with no title are named on their next turn.
- The hub skips naming when a transport is injected (tests) unless `naming: true`, so scripted replies are not used up.

**Measured.** Haiku 5.5 (the Auto pick, $0.10 / $0.50 per M in the catalog) gave "Add Docstring to slugify", "Explaining APIs Simply", "Pausing for Twenty Seconds" at about $0.000017 each.

**Open.** Renaming a chat by hand, and naming from later turns when the first is just "hi".
