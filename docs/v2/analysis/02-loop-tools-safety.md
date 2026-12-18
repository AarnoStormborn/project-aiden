# Agent loop, tool plane and safety gates: learnings and verdicts

## TL;DR

- **The approval gate fails open.** `diff is None` means "proceed" (`aiden/loop.py:616`). CRLF or non-UTF-8 files make the preview return `None`, so `edit`/`write` run with **no approval, even under `DenyAll`** (reproduced).
- **"Read-only runs unattended" is false.** `cat a 1>b`, `rg --pre ./x.sh`, `find -delete$Z`, `pytest --collect-only`, `python -m py_compile` (module shadowing) and `cat ~/.ssh/...` all skip approval. Carry the policy's tests and intent, not its design.
- **Write and network guards are bypassable.** `.GIT/hooks/...` and `sub/.git/...` are writable; HTTP redirects are followed without re-checking the address.
- **Loop rule 1 (never execute truncated tool calls) is not wired up.** The loop's completion path never sets `truncated` or `diagnostic`; a `max_tokens` answer looks successful. The tests use a fake that sets the flag by hand.
- **`/undo` loses data.** Checkpoints are keyed by per-question turn number, so later questions overwrite earlier manifests.
- **There is no multi-turn conversation and no token streaming.** Each question starts from one user message (`loop.py:140`); each turn emits one `TextDelta`. Both are prerequisites for requirement 1 (chat and build).
- **The trace is not replayable enough** for the v2 observability page: no system prompt, tool schemas, request parameters, approval diff, tool `meta`, turn numbers or exact request context.
- **Worth carrying:** errors-as-values, one result per call, capped output with a route to the rest, read-before-edit with content hashes, unique-match edit, in-loop ceilings, the wrap-up nudge, compaction cut rules, and SSRF address checks.
- **Most of the loop is general; most of the tools are coding-specific.** The leaks are three hardcoded argument names and two name-derived tool sets in the loop.

Probes ran on macOS, Python 3.12, in temporary directories, with fake providers and mocked HTTP. "Reproduced" means observed; "classified" means only the policy decision was checked; "inference" means read from code or library behaviour and not run.

## What exists

| Module | Lines | Role |
|---|---|---|
| `aiden/loop.py` | 706 | turn state machine, gate, compaction trigger, logging |
| `aiden/tools/__init__.py`, `types.py`, `output.py` | 105, 169, 110 | registry, dispatch, result type, read-state, path confinement, capping/spill |
| `tools/read.py`, `grep.py`, `glob.py` | 140, 334, 95 | read-only tools |
| `tools/edit.py`, `write.py`, `policy.py` | 291, 156, 124 | mutating tools and path policy |
| `tools/bash.py`, `command_policy.py` | 250, 254 | shell and its allowlist |
| `tools/webfetch.py`, `net_policy.py`, `aiden/htmltext.py` | 220, 129, 332 | fetch, SSRF rules, HTML to markdown |
| `aiden/approval.py`, `checkpoint.py`, `diffutil.py` | 121, 227, 75 | approver protocol, pre-image snapshots, diffs |
| `aiden/context/compact.py`, `estimate.py` | 223, 81 | summarise-the-prefix compaction |
| `aiden/prompts.py`, `prompts/system.md`, `config.py` | 38, 66, 138 | immutable prompt, constants |

```
question -> [maybe compact] -> provider.complete(messages, 7 tool schemas)
              | error: overflow -> compact, resend        | other -> stop
              | no tool calls -> answer, stop
              v
   for each call, sequentially:
     truncated? -> error result
     mutating?  -> checkpoint.begin(turn)
     gated?     -> approval_required? -> preview -> path policy -> approver -> capture pre-image
     execute -> ToolResult -> event + log entry
   append assistant + tool messages -> maybe wrap-up notice -> cost check -> next turn
finally: log run_end
```

## Learnings to carry forward

### Loop

| Mechanism and invariant | Failure it prevents | Constants / pins | Edge cases |
|---|---|---|---|
| Every tool call gets exactly one result, including refused, declined and truncated ones | orphaned `tool_use`, which providers reject on the next request | `loop.py:205-230`; `tests/test_loop.py:189` | the first implementation dropped truncated calls (`docs/plan/v0.1-minimal-harness.md` §5) |
| If the response hit the output limit, do not execute its calls | running half-streamed arguments | `test_loop.py:189` (fake only) | must be tested through the real accumulator; see D4 |
| Turn and cost ceilings live inside the loop, which reports and stops | runaway spend; an outside killer leaves no report | `MAX_TURNS=12`, `MAX_RUN_COST_USD=0.50` (`config.py:97,107`); `test_loop.py:234,256` | cost is checked only after a tool turn |
| Wrap-up notice when `remaining <= max(1, min(3, max_turns // 2))` | agents re-verify until the ceiling and return nothing | `loop.py:242`; `test_loop.py:389,431,456` | an uncapped threshold fired on turn 1 of short runs and suppressed exploration; the notice is logged |
| An interrupted run is logged `aborted` | replay showing a cancelled run as complete | `loop.py:267`; `test_loop.py:472,492` | other exceptions still log `end_turn` (D10) |
| Results emitted in call order, execution sequential | non-deterministic transcript, cold prompt cache | `test_loop.py:165` | |
| Unknown tool, non-object arguments and tool exceptions become error results | one bad call killing the run | `tools/__init__.py:60-84`; `test_tools.py:68,75,81` | no JSON-schema validation happens, despite the "schema" step in the docstring |
| The loop emits typed events and never prints | UI rewrite later | `aiden/events.py`; `test_loop.py:117` | approval is a separate awaitable port, which suits a desktop app |

### Tool contract and budgets

- **Result = `{output, is_error, truncated, hint, meta}`**; the model sees `output + hint` (`types.py:29`). A desktop trace needs all five stored.
- **Empty output is an explicit sentence** ("no matches ... ran successfully"). A blank string reads as failure (`test_tools.py:213,274`).
- **Byte budget as well as count budget.** 16 KB / 400 lines for read, 200 hits + 16 KB for grep, 500 paths for glob (`config.py:109-120`). One context-free search measured about 90k tokens (`docs/research/02-tooling-efficiency.md` §3).
- **Cut on line boundaries; cut inside a single oversized line.** The "keep at least one line" fallback once returned a whole minified file (`test_tools.py:365,379`).
- **Cheap default, expensive opt-in:** grep returns `path:count` unless content or context is asked for (`test_tools.py:198,221`).
- **ripgrep exit 1 means "no matches".** Exclusion globs must be `!**/dir/**`; unanchored globs are ignored for absolute roots. Return cwd-relative paths so they can be passed back to `read` (`test_tools.py:350,357`).
- **Spill past 4x the budget** and put the path in the hint. The idea is right; here the path is unreadable by `read` (D12). Keep spill files inside a root that the read tool accepts.

### Filesystem tools

- **Read-before-edit plus stale-view rejection by content hash** (SHA-256, 16 hex chars), not mtime. `edit` requires a read; `write` requires one for existing files (`test_write_tools.py:83,92,233`). Update the hash after your own write so a second edit works (`:71`). Make the read record know which range was seen (D13).
- **Exact-string replace with unique match** is primary; on multiple matches, list the line numbers; on no match, show the closest region (`:103,126`). Evidence: generated unified diffs applied on 48.7% of attempts (`docs/research/02-tooling-efficiency.md` §4).
- **Parse gate after apply** (`.py`, `.json`): keep the broken file and return the error, so the model can fix it (`:195,256,262`).
- **Whole-file overwrite cap of 200 lines**: a limit on what a human can review (`write.py:23`; `:246`).
- **Do not ask about a doomed change** (`test_write_gate.py:206,223`). Keep the behaviour, but never derive permission from it: validation must return an explicit `refused(reason)`, not "no preview".
- **Edit on bytes or fail.** Never decode with replacement characters and write back.

### Shell

- **Bounds:** 30 s default, 300 s max, kill the whole process group; stdin closed; `GIT_PAGER`/`PAGER=cat`; stderr merged; exit code in the output (`bash.py:121-205`; `test_bash_tool.py:80,93,104,115,124`).
- **Head + tail elision** (120 + 80 lines) because the result is usually at the end. Apply the byte budget to head and tail separately (D11).
- **Say when undo is impossible.** The approval prompt states that shell effects have no checkpoint (`test_bash_tool.py:180`).
- **Policy lessons, all found by running it** (`docs/plan/v0.2b-bash.md` §5): a prefix cannot express "unless a later flag", so rules carry `deny_tokens`; `--flag=value` must match `--flag`; a global `-r`/`-f` deny list makes a gate that cries wolf; a path check applied to the shell refused every command with "path is empty".
- **The main lesson from this analysis:** a prefix allowlist over a string handed to `/bin/sh` cannot prove anything. v2 should parse to argv and execute without a shell for the unattended path (no expansion, no redirects), allow flags rather than deny them, confine path arguments, and put real isolation in an OS sandbox.
- **Good test corpus to port:** `tests/test_command_policy.py:42-133`, plus every bypass in D2.

### Network

- **Order:** scheme, host name, resolve, inspect every resolved address, all before any request (`net_policy.py:60-129`; `test_webfetch.py:34,52,62,70,309`). Unresolvable is not a refusal (`:75`).
- **Ask by default; allowlist by host and subdomain**, and reject lookalikes (`:81-90`). The prompt shows the full URL because a query string can exfiltrate (`:343`).
- **Bounds:** 2 MB read stop (reported), 15 s timeout, text content types only, per-run URL cache (`webfetch.py:35-44,122`; `test_webfetch.py:240,282,293`).
- **HTML extraction, learned on real pages** (`aiden/htmltext.py`; `docs/plan/v0.2c-webfetch.md` §4): drop script/style/nav/aside/header/footer/form; docs sites put the article in a plain `div`; score regions as `text - 3 x link_text`, with class/id hints as tie-breakers; among candidates within 90% of the best take the smallest; minimum 400 chars; never strip leading whitespace inside `pre`; decode entities in `<title>` separately. Tests `:117-182`.

### Approval and checkpoints

- **Deny by default when nobody can be asked**; an opt-in records `decided_by=flag` or `eval` so the log does not imply consent (`approval.py:50-121`; `test_write_gate.py:120,460`).
- **Show the change before the question**; anything that is not an explicit yes is a no; a refusal carries the reason and tells the model not to retry (`test_write_gate.py:135,172,188`).
- **Every decision is logged**, approvals and declines (`:272,292,476`).
- **Gate on effects, not on "mutating".** A fetch changes nothing locally and still needs the gate (`tools/__init__.py:43-52`).
- **Snapshot pre-images, not git commits:** covers untracked files, leaves the index alone; one checkpoint per turn; files absent before are deleted on undo; emptied parent directories are removed, never the root; refuse manifest paths that escape the project (`checkpoint.py`; `tests/test_checkpoint.py:36,48,103,149,178`).
- **Approver must be async** (nested event loops broke the first TUI launch).

### Context compaction

- **Check before every request**: compact if `estimate > window - 16384`; keep about 20,000 recent tokens; at most 3 per run; summary capped at 1,500 tokens (`config.py:127-132`, `compact.py:42`). Unknown window means never (`test_compaction.py:77,82`).
- **Estimate:** `ceil(chars / 4) + 4 per message`; round up.
- **Never cut between a call and its result**: move the boundary back past tool messages (`compact.py:98`; `test_compaction.py:104`).
- **If the whole context is under the keep target but over the window budget, force a cut**, or compaction is a permanent no-op (`:116`).
- **Decline if it would not shrink**: prefix at or below 1,500 tokens, or `after >= before`; log the decline (`loop.py:351,383`).
- **Fixed summary headings** (Goal, Constraints, Progress, Key decisions, Next steps, Files touched); pass the previous summary forward; inject as a `user` message, not a fabricated assistant turn.
- **Summariser gets no tools; its cost joins the run total** (`:293`). On failure use a note that says it is mechanical (`:147,401`).
- **Log it and show it on replay** (`:272,407`): it is the one point where model context and transcript diverge.
- **Recover once from a provider overflow** using a classified error field, not message text (`loop.py:179`; `:307,329`).

### Prompt and constants

- Immutable versioned base prompt, content hash on the session, learned material appended after it (`prompts.py`). Store the hash and text of the **assembled** prompt (D16).
- Put each constant in one file with its source. The env-override pattern is useful; v2 should validate it rather than crash at import.
- Prompt rules that earned their place (`prompts/system.md`): locate, then search, then read a region; do not re-verify; state the reason alongside a change; do not repeat a declined change.

### Reference: exact behaviour as built

Tool surface (schemas in each `aiden/tools/*.py`):

| Tool | Arguments (* required) | Gated | Checkpoint |
|---|---|---|---|
| `read` | `path*`, `offset` (1-based), `limit` (400) | no | no |
| `grep` | `pattern*`, `path`, `mode` = `files-first` \| `content`, `context` (0), `max_results` (200) | no | no |
| `glob` | `pattern*` (relative, no `..`), `max_paths` (500) | no | no |
| `edit` | `path*`, `old_string*`, `new_string*`, `replace_all` | every call | pre-image |
| `write` | `path*`, `content*` | every call | pre-image |
| `bash` | `command*`, `timeout` (30, clamped 1-300), `description` | unless "read-only" | none possible |
| `web_fetch` | `url*`, `reason` | unless host allowlisted | no |

The gate, in order (`loop.py:589-700`). Step 3 is the defect in D1.

```
1 name not gated                          -> execute
2 tool says no approval needed (bash, web_fetch) -> execute
3 preview(args) is None                   -> execute        # tool will "refuse on its own"
4 args have "path": write policy denies   -> error result
5 emit ApprovalRequested(diff, target, sensitive, reason); await approver
6 log approval {call_id, name, path, approved, decided_by, note, diff_lines}
7 approved: capture pre-image of path, execute
  declined: error result "... was declined and NOT run: <note>. Do not retry the same change."
```

Path confinement, used by all file tools (`types.py:143`): reject empty; join relative to cwd; resolve symlinks and `..`; require the result to be under the resolved cwd. Tests cover `..`, absolute paths and symlink escape (`test_tools.py:147-159`). Binary means a NUL byte in the first 8 KiB.

Write policy (`policy.py:80-116`): confinement, then on the cwd-relative path: user allow globs (win outright), then never (`.git`, `.git/**`), then sensitive (`.env`, `.env.*`, `*.pem`, `*.key`, `.aiden/**`; allowed but flagged), else allow. v2 order: confine, never, allow, sensitive.

Command check (`command_policy.py:158-175`), all conditions required:

1. non-empty, and no metacharacter: newline, or any of ``; && || | ` $( > >> < << &``
2. splits with POSIX shell-word rules (unbalanced quotes fail)
3. no token in `-delete -exec -execdir -ok`
4. some rule's word prefix matches and none of its `deny_tokens` appears (`token == d` or starts with `d=`)

Rules: `ls cat head tail wc file stat tree grep rg fd`, `find`, `git status|diff|log|show|branch|remote|blame|ls-files|rev-parse|describe`, `pytest --collect-only`, `uv run pytest --collect-only`, `python -m py_compile`.

Address check (`net_policy.py:113-129`): refuse the two metadata addresses, loopback, link-local, private, reserved, multicast, unspecified. v2 should invert this to "only globally routable".

Cut selection (`compact.py:59-115`):

```
target = min(20000, window - 16384)          # floor 1
walk newest -> oldest, summing estimates, until sum >= target; cut = that index
while cut > 0 and messages[cut] is a tool result: cut -= 1
if cut == 0 and len > 1 and estimate(all) > target:
    cut = 1; while cut < len-1 and messages[cut] is a tool result: cut += 1
new = [user: "<context summary>...</context summary>"] + messages[cut:]
```

Checkpoint layout: `<root>/<session>/turn-<n>/manifest.json` = `{turn, created_at, files: {relpath: {backup, sha256, existed}}}` plus `files/<0001-name>`; keep 20.

Session entry types the loop writes: `user_message {text, system_prompt_hash}`, `assistant_message {text, thinking, tool_calls, stop_reason}`, `usage`, `approval`, `tool_result {call_id, name, is_error, truncated, duration_ms, output, skipped?}`, `diagnostic`, `compaction`, `run_end {stop_reason, turns, tool_calls, usage, cost_usd, answer, error}`. Stop reasons the loop adds: `cost_limit`, `max_turns`, `aborted`, `error`.

Constants and the basis given for them:

| Constant | Value | Stated basis |
|---|---|---|
| read bytes / lines | 16,384 / 400 | about 2.5x tighter than pi's 50 KB / 2,000 (`config.py:109`) |
| grep hits / bytes, glob paths | 200 / 16,384 / 500 | one unbounded search about 90k tokens |
| chars per token / reserve / keep recent | 4 / 16,384 / 20,000 | pi and opencode defaults (`config.py:125`) |
| max turns / nudge / cost ceiling | 12 / 3 / $0.50 | measured: agents had the answer by turn 5 and kept verifying |
| max output tokens / thinking | 4,096 / off | cost hazard of catalog maxima; reasoning can consume the whole budget |
| bash timeout, head/tail | 30 and 300 s, 120/80 | tail is usually the answer |
| fetch timeout / size | 15 s / 2 MB | hang and oversized-response protection |
| overwrite cap, similarity floor, checkpoints kept | 200, 0.80 (unused), 20 | reviewability; none; none |

## General core vs coding-specific

| Piece | Class | v2 home |
|---|---|---|
| Turn loop, ceilings, nudge, call/result pairing | general | core |
| Tool contract, registry, dispatch, capping, spill | general | core (registry becomes dynamic) |
| Permission engine: decisions, approver port, audit log | general | core |
| Events and trace log | general | core |
| Compaction and estimator | general | core; summary template overridable |
| Provider port, retry, limits, config | general | core |
| `read` `grep` `glob` `edit` `write`, read-state, parse gate, path policy, diffs | filesystem/coding | built-in "workspace" extension |
| Checkpoints | workspace | same extension, hooked on pre-write |
| `bash` and command rules (git, pytest, py_compile entries) | coding | "shell" extension; git/pytest rules as rule packs |
| `web_fetch`, `htmltext`, SSRF rules | general capability, not core | "web" extension; the address guard can be a core network service that extensions must use |
| `system.md` persona | coding | a "coding" profile or skill over a neutral base prompt |

Coding assumptions currently inside the core: `MUTATING_TOOLS`/`GATED_TOOLS` computed at import (`tools/__init__.py:43-52`); the loop reading `path`/`command`/`url` argument names (`loop.py:620-636`); `ToolContext` carrying write, command and fetch policies plus an HTTP client; verbs keyed by tool name (`tui/approval_ui.py`); `LoopResult` assuming one question.

What the core needs for extensions, none of which exists: registration at run time; each tool declaring **effects** (`fs.read`, `fs.write`, `exec`, `net`) and **targets**; a `validate -> Refused | Plan(preview, targets)` step; hooks around tool execution, request building and compaction, where a hook can only tighten a decision; prompt fragments; SKILL.md discovery with metadata-only injection (planned in `docs/architecture/aiden-architecture.md`, not built).

## Keep / port / redesign / deprecate

| Module | Verdict | Reason |
|---|---|---|
| `loop.py` | **redesign** | keep the invariants; needs message history, streaming, hooks, effect-based gate, cancellation |
| `tools/__init__.py`, `types.py` | **redesign** | static registry and name-based sets block extensions |
| `tools/output.py` | port | sound; make hints tool-neutral |
| `tools/read.py` | port | add sensitive-path policy and ranged read-state |
| `tools/grep.py`, `glob.py` | port | keep modes and budgets; one engine, not two that disagree |
| `tools/edit.py`, `write.py` | port | keep the guards; byte-safe, explicit refusals |
| `tools/policy.py` | **redesign** | canonical-path matching; deny evaluated first |
| `tools/command_policy.py` | **redesign** | string-prefix proof over a shell is unsound |
| `tools/bash.py` | port | bounds are good; add streaming, async, cancel, sandbox hook |
| `tools/net_policy.py` | port | add per-hop checks and address pinning |
| `tools/webfetch.py` | port | as extension |
| `htmltext.py` | port or replace | use a maintained readability library if the new stack has one; keep the tests |
| `approval.py` | port | protocol is good; add scopes (once, session, always) |
| `checkpoint.py` | **redesign** | identity by monotonic id or call id, not turn number |
| `diffutil.py` | replace | trivial in any stack |
| `context/` | port | fix D8 and D9; make the summary a trace object |
| `prompts.py`, `system.md` | redesign | layered assembly; neutral base; project instruction files |
| `config.py` | port | keep provenance; runtime settings object |
| `aiden/retry.py` | **deprecate** | only its tests call it |

## Defects and gaps

### Safety (fix in the v2 design; do not port)

| # | Defect | Evidence |
|---|---|---|
| D1 | **Gate fails open.** `edit`/`write` previews read with universal newlines while the read hash is over raw bytes, so CRLF files look stale; non-UTF-8 raises and `preview_of` swallows it. Both yield `None`, which skips approval. Reproduced under `DenyAll`: CRLF edit and overwrite, latin-1 edit and overwrite, zero approval events. The latin-1 edit also turned an untouched byte into U+FFFD | `loop.py:616`; `edit.py:103,140,188`; `write.py:70`; `types.py:137` |
| D2 | **Unattended write or code execution through `bash`.** Reproduced: `cat a 1>b`, `ls ->b` (redirect regex exempts a preceding digit or `-`); `ls \" >b \"` (quote stripping ignores backslashes); `find . -name a -delete$Z` (expansion after checking); `rg --pre ./x.sh`; `pytest --collect-only` imports repo test modules; `--junit-xml=` writes; `python -m py_compile` ran a local `py_compile.py`; `git branch newbranch`. `DenyAll` did not stop the redirect | `command_policy.py:96-137,205-224` |
| D2b | Classified as unattended, not executed: `fd -x`/`--exec`, `find -fprint`/`-fls`/`-okdir` (GNU for the `-f` forms), `tree -o`, `git branch -f`/`-Df`, `git remote set-head`. `uv run pytest --collect-only` also goes through `uv run`, which by default may sync the environment (inference) | same |
| D3 | **Unattended reads anywhere.** `cat ~/.aiden/auth.json`, `cat $HOME/.ssh/id_rsa`, `grep -r key /etc`, `git diff --no-index` are all "read-only". `read` confines to cwd; `bash` does not. `read .env` inside cwd is also unattended. Contents go to the provider and the session log | `command_policy.py:98-126`; `read.py:55` |
| D5 | **Path policy bypass.** `.GIT/hooks/pre-commit` allowed and written into the real `.git` on this case-insensitive volume; `sub/.git/config` allowed; `config/.env` and `.ENV` not flagged sensitive. `AIDEN_WRITE_ALLOW=*` permits `.git/config`, because allow is checked before never, against "deny beats allow" (`AGENTS.md:70`) | `policy.py:30-43,94-105` |
| D6 | **SSRF via redirect.** Only the first URL is checked; the client follows redirects. An allowlisted host redirecting to `127.0.0.1` returned the internal body with no prompt (mock transport, same client option). Allowed addresses: `100.64.0.0/10`, `100.100.100.200`, `fec0::1`. Resolution is repeated by the HTTP client, so DNS rebinding is possible, and environment proxies would bypass the check (both inference) | `webfetch.py:135`; `net_policy.py:60-129` |
| D7 | The 40-line approval prompt can be answered `y` with the rest unseen, and the full diff is never logged (only `diff_lines`), although the prompt points to `aiden sessions show --tools`. The TUI cell says "(d to review)" but `d` at the prompt is a refusal. Diff and command text are printed unsanitised, so terminal escapes can disguise them (inference) | `approval_ui.py:105-122`; `tui/render.py:265`; `loop.py:668` |

### Correctness

| # | Defect | Evidence |
|---|---|---|
| D4 | `ProviderSuite.complete` rebuilds completions without `truncated`, `diagnostic` or `thinking_signature`; the accumulator that sets them is never called. Reproduced: `max_tokens` with partial JSON gave `truncated=False`, `arguments={}`, and a complete call in the same response would run; a truncated text answer ended `ok=True` with no diagnostic. Missing signatures would likely break Anthropic tool turns with thinking on (inference; provider area) | `providers/__init__.py:156-214`; unused `transports/base.py:326` |
| D8 | A summariser that fails as a stream error (not an exception) returns empty text, so the prefix is replaced by the mechanical placeholder; partial error text would be accepted as a summary. `stop_reason` is never checked. Summariser input is also unbounded. Reproduced | `loop.py:363-381`; `compact.py:211` |
| D9 | The model is told false information: "the N most recent messages are kept", where N is the number **removed**. The log field `first_kept_entry_id` is a list index, not an entry id | `compact.py:187`; `loop.py:415` |
| D10 | A malformed URL (`http://[`) raises out of `approval_required`, crashing the run; `run_end` records `stop_reason="end_turn"` and an empty error. Reproduced. The same handling applies to any non-cancel exception | `webfetch.py:80-89`; `loop.py:612,269-280` |
| D11 | Shell elision: the 16 KB cap is applied to the joined head+tail, so long lines lose the **tail** while the hint says it was shown. 80-199 lines over budget are head-only with the same hint. Reproduced. Middle lines are unrecoverable below 64 KB | `bash.py:212-250` |
| D12 | Spill files live outside cwd, so `read` refuses the advertised path. Reproduced. Hints from bash/grep/fetch say "Call read again with offset=N". Paged read reports "lines 401-562 of 400" | `read.py:55`; `output.py:73-77` |
| D13 | Reading one line records the whole file's hash, so `write` may overwrite up to 200 unseen lines (reproduced). Compaction does not invalidate read-state (inference) | `read.py`; `write.py:100-115` |
| D14 | **Checkpoint loss.** Turn numbers restart per question while the store is per session. Question 2 turn 1 overwrites question 1's manifest; `latest()` picks the highest turn, not the newest; restore does not consume the checkpoint, so repeated `/undo` sticks; a read-only `bash` call creates an empty checkpoint that overwrote a real one; declined edits also create empty manifests. All but the last reproduced. Restore ignores the stored hash and overwrites later manual changes | `checkpoint.py:148-231`; `loop.py:216`; `tui/repl.py:363` |
| D15 | Whitespace-tolerant edit applies the first of several matches without reporting ambiguity, drops the trailing newline (produced `y = 9if b:`) and does not re-indent. `"replace_all": "false"` is truthy. Both reproduced. `SIMILARITY_FLOOR` is unused | `edit.py:32,74,121-140,241` |
| D16 | With `--system-prompt`, the log still records the base prompt hash | `loop.py:137,141` |
| D17 | A refused URL still raises an approval prompt (and under `DenyAll` the model is told "declined", not why), against the docstring | `webfetch.py:84-117` |
| D18 | `grep` with ripgrep skips hidden files, so `.github` is missed despite the comment (reproduced); the Python fallback searches them and follows symlinked files out of the tree (reproduced) | `grep.py:30-50,182,271` |

### Gaps and drift

- **No conversation.** `run_loop` takes one question and no history. `--resume` replays visually and seeds nothing (`tui/repl.py:148`).
- **No streaming**, although `docs/plan/v0.1-minimal-harness.md:156` says token-by-token.
- **Blocking tools inside the async loop** (`loop.py:526`): a long command freezes the UI and cannot be cancelled. Ctrl-C probably leaves the child running, because it has its own process group (inference). `communicate()` buffers all output in memory.
- **No project instruction files** (`AGENTS.md`/`CLAUDE.md`) are loaded into the prompt; the prompt still says "answering questions about a local repository".
- **Defaults are sized for Q&A**: 12 turns, 4,096 output tokens. A larger `write` would truncate and, given D4, surface as "content must be a string".
- **Estimator omits tool schemas** (about 1,180 tokens by the same 4-char rule).
- **Claimed, not implemented:** user command rules "via config" and rule validation "at load time" (`docs/plan/v0.2b-bash.md:49,53`; `load_rules`/`validate` are called only by tests); the log recording exit code and checkpoint status (`:103`; `ToolResult.meta` is never logged); "approved paths are not re-asked" (`approval_ui.py:40`; the set is never read); `auto_approve_sensitive` is never enabled.
- **Dead code:** `aiden/retry.py` (mid-stream errors are not "handled here"), `GREP_DEFAULT_MODE`, `ensure_dirs` outside tests.
- **`--allow-writes` also approves every shell command and fetch**; eval runs use `AllowAll` with the host environment and credentials (`eval/runner.py:76`, `bash.py:198`). A worktree is not a sandbox.
- **Test blind spot:** fakes replace `ProviderSuite.complete`, and no test uses CRLF or non-UTF-8 files, redirects, or two questions with one checkpoint store.

## Implications for Aiden v2

| Adopt | Why |
|---|---|
| Fail-closed permission pipeline: `validate -> effects/targets -> policy (deny first) -> hooks (tighten only) -> approver -> execute`. Preview is display only; any exception denies | D1, D10, D17 |
| Policy evaluated on canonical targets (real path, case-folded where the filesystem is; every redirect hop; pinned IP) | D5, D6 |
| An OS sandbox as the boundary for `exec`, with the allowlist only reducing prompts | D2, D3. The v0.2b "no in-process sandbox" reasoning still holds, but "prefix proves read-only" does not |
| Conversation as the unit: session holds messages; run = one user turn; ids are monotonic | gaps, D14 |
| Async, cancellable, streaming tools and provider events end to end | desktop app |
| A trace schema that stores, per model request: assembled prompt and tool schemas (content-addressed), parameters, exact message list or a delta, raw stream result; per tool call: raw arguments, decision chain, diff, meta, full output blob; checkpoints as ids | requirement 2 and replay |
| One code path for completion accumulation, tested with recorded wire fixtures | D4 |
| Conformance suite of adversarial cases (every row above) written language-neutral as JSON fixtures, run against the new implementation | survives a stack change |

| Skip | Why |
|---|---|
| Porting `command_policy.py` as is | unsound at the root |
| `retry.py`'s action enum | unused; keep only the classification (overflow, retryable, fatal) |
| A second grep engine | behaviour divergence; bundle ripgrep or its library |

## Open questions

- Which OS sandbox is acceptable per platform, and is the desktop app macOS-first? Without one, should every `exec` ask?
- Should reads of sensitive files prompt? Should traces redact secrets before they are stored or used for learnings?
- Does benchmark comparison run in containers (needed given D2/D3 and `AllowAll`)?
- Should extensions run in-process (fast, full trust) or out of process (MCP-style, permissions enforceable)? The effect declarations above are only trustworthy in the second case.
- Should undo cover shell changes (git-based or filesystem snapshot), given that building projects is mostly shell-driven?
