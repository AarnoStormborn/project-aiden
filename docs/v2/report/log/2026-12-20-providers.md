# 20 December 2026: providers and keys

Asked for: the app should let a person choose a provider, enter an API key and use that provider's models directly. Before this, one Anthropic key could only arrive through an environment variable (or the Electron-only keychain box), and the provider was fixed to Anthropic in the session code.

## What changed

| Piece | Now |
|---|---|
| Key store (`core/src/auth.ts`) | `<data dir>/auth.json`, one key per provider, 0600 in a 0700 folder, atomic writes. Shared by the app, the server and the CLI, so a key entered once works everywhere. Empty keys and keys with spaces or line breaks are refused. A damaged file reads as no keys |
| Transport (`core/src/transport.ts`) | Looks up the key of whichever provider each request names: stored key first, then that provider's own environment variable (resolved by pi-ai). With neither, the call fails before any request with `401 No API key for <provider>`, which the loop records as a non-retryable auth error |
| Catalog | `listProviders` (every provider that takes an API key and has models: 41 of pi-ai's 43; subscription-only ones are left out) with where each key comes from; `listModels` now carries name, context window, reasoning flag and per-million-token prices |
| RPC | `providers.list`, `auth.set`, `auth.remove`, `auth.test`; `models.list` takes a provider; `session.create` takes `provider` and `model`; `hello.defaults` carries the provider. All additive to protocol v1 |
| Settings | Global `provider` (a project cannot set it, since a different provider means the code goes to a different company; refused on write and ignored on read, with a note) |
| Sessions | Provider is recorded in each `llm.start` (it already was) and read back on resume, so a resumed session keeps its provider |
| App | One "Provider, key and model" section: provider list with key state, a password box, Save, Test, Remove, a model picker with context size and price, and "Use as the default for new sessions". The no-key banner has a button to Settings |
| Electron | The `safeStorage` key file, the `save-key` call and `window.aiden.saveKey` are gone: one way to enter a key, the same in the desktop app and a browser. The shell passes no key at all |
| CLI | `--provider` (or `AIDEN_PROVIDER`); reads the same key store, then the environment |

## Checks

- Tests: protocol 8, core 287 (10 new: store, hint, file mode, damaged file, provider detection, no-key failure), server 47 (11 new: key never in any result, notification or trace; refusals; hello with stored and env keys; real transport with no key; provider and model recorded, also after restart; settings default; project cannot set provider; test key ok, rejected, echoed key scrubbed, cheapest model), app 57 (8 new: provider list, models per provider, key box cleared and never shown back, Test result, remove, make default, long list filter). `tsc` clean for all five packages.
- Real run (browser pane, fresh data folder, no key in the environment): the banner offered Settings; after the key was saved the provider read "key saved (ends in the last four)"; **Test** answered from `claude-haiku-5-5`; a real turn fixed a bug in a scratch project using only the stored key. A turn on OpenAI without a key failed with "401 No API key for openai". A search of the whole data folder found the key text only in `auth.json`, not in any trace or blob. (For this check a script sent the key with the same `auth.set` call the Save button makes, so it never passed through the screen.)
- Electron: relaunched with the new main process; the window opens, connects, and the bridge is `pickFolder`, `openInEditor`, `notify`.

## Decided

- **A file, not the keychain.** The core is a separate process and runs in containers, where there is no keychain. Documented in LATER.md with the way to swap it.
- **A project cannot choose the provider.** Same rule as keys and endpoints.
- **No guessing a model for a non-default provider.** Creating a session on another provider without a model is an error that says so.

## Not verified

Only Anthropic was called for real. Other providers rely on pi-ai's own adapters; here they are tested through the transport (no-key path) and the hub with scripted replies. See LATER.md, "Providers and keys".
