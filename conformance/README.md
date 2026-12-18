# Conformance

Language-neutral material carried over from v1 (Python, tag `v1-python`) so the TypeScript core can
be tested against the same expectations. Created in M0, 18 December 2026.

| Path | What it is | Runnable today? |
|---|---|---|
| `v1-tests/*.json` | every v1 test's name and one-line invariant, plus the data of parametrised cases (command lists, URL lists) | no: a checklist to port |
| `sse/*.sse` | recorded provider streams (Anthropic messages, OpenAI completions, OpenAI responses) | yes, as transport input |
| `v1-defects.json` | defects found in v1, each with the v2 test that must prevent it | no: becomes tests in M1 |

Not carried over: the TUI tests, the docs-consistency test, the eval and self-update machinery
(v1-specific; replaced by the Harbor adapter and the editing benchmark).

**Limits.** Most v1 tests are scenario code, not data, so they are listed as invariants rather than
ported. Expected normalised output for the `.sse` files is not recorded yet; derive it from the first
passing transport test in M1. The command-policy cases now serve only as a corpus of look-alike
commands, since the sandbox, not an allow list, is the boundary.

To read any original test: `git show v1-python:tests/<file>`.
