# Spec 02: traces, storage and replay

Status: **decided 18 December 2026** (details below; open questions are answered at the end). Evidence: [observability research](../research/07-observability.md),
[v1 gap analysis](../analysis/03-sessions-events-ui.md). The format is language-neutral and should
be frozen, with fixtures, before the code that writes it.

## 1. Rules

1. One record stream: what the UI renders live is what is written. Replay feeds the file to the
   same reducer.
2. Record the exact model input of every call, plus raw output and raw usage.
3. Append-only. Corrections, annotations and deletions of meaning are new records.
4. Redact before writing. Record that redaction happened.
5. Unknown record types are kept and shown generically (so phase 2 extensions can add `ext.<name>.<type>`).
6. Capture is core and cannot be turned off.

## 2. Layout

```
<data dir>/
  sessions/<project-id>/<timestamp>-<id>.jsonl    the truth
  blobs/<aa>/<sha256>                             compressed, content-addressed
  annotations.jsonl                               user judgements
  learnings/ ...                                  spec 04
  snapshots/<project-id>.git                      shadow git repo of workspace states
  index.sqlite                                    derived; safe to delete and rebuild
```

Owner-only permissions (0600 files, 0700 folders). `project-id` is a stable id from a projects
table, not a path slug (v1's slugs collide).

## 3. Envelope

```
{ v, seq, id, ts, type, session_id, turn_id?, span_id?, parent_span_id?, data, redactions? }
```

`seq` increases by one per session file. `ts` is wall-clock UTC; durations come from a monotonic
clock. `*_ref` fields are blob hashes. A blob is written before the record that points to it.

## 4. Record types

| Type | Data |
|---|---|
| `session.start` | project, cwd, git commit / branch / dirty, harness version and build hash, source (`chat`, `cli`, `eval`, `import`), parent span or fork origin |
| `session.meta` | title, pinned, tags, archived |
| `context.set` | system sections, tool schema set, extensions, skills and learnings with versions and hashes |
| `turn.start` / `turn.end` | user input, attachments / status, stop reason, workspace snapshot before and after |
| `llm.start` | provider, model requested, params, thinking, input as part refs, request hash, attempt, purpose (`main`, `compaction`, `learning`, `title`) |
| `llm.end` | served model, response id, output blocks including opaque reasoning, finish reason, raw and normalised usage, cost with price version, time to first token, duration |
| `llm.error` | class, status, message, retry delay |
| `tool.start` / `tool.end` | call id, name, origin, raw arguments / error, truncated, full result, rendered result as the model saw it, exit code, duration |
| `approval` | call id, decision, decided by, rule, diff, wait time |
| `file.change` | path, operation, before and after |
| `snapshot` | tree id, base commit |
| `context.compact` | summary, replaced sequence range, tokens before and after, reason |
| `notice` | text injected into the conversation by the harness, and why |
| `extension.effect` | extension id, hook, before, after |
| `learning.injected` / `learning.opened` | learning id and version, reason, tokens |
| `agent.spawn` / `agent.end` | child session id, model, budget, usage |
| `command` | user action: model switch, undo, mode change |
| `diagnostic` | level, code, message |

A start with no end is shown as interrupted, so crashes are visible.

Token deltas are streamed to the UI but not stored. On abort or error, the partial output is stored.

A request is a list of part hashes, so resending history costs tens of bytes per part instead of
a full copy.

## 5. Index (derived)

`sessions`, `turns`, `spans`, `span_blobs`, `blobs`, `file_changes`, `annotations`, `learnings`,
`learning_evidence`, `learning_uses`, and an FTS5 table over user and assistant text, tool names
and arguments, errors, paths, annotations and learnings. `aiden reindex` rebuilds it. Try
`node:sqlite` first (still a release candidate), else `better-sqlite3`.

## 6. Replay: five different features

| Level | What you get | Cost | Ships |
|---|---|---|---|
| R1 visual replay | scrub the recorded timeline and diffs | free, exact | v2.0 |
| R2 context view | the exact input of any model call, diffed against the previous one | free, exact | v2.0 |
| R3 re-run one call | same input, another model or prompt; tool calls shown, not run | one call | v2.1 |
| R4 fork from a step | restore context and workspace, continue live in an isolated worktree | a run | v2.1 |
| R5 cassette | run the harness against recorded responses and results; report first divergence | free | as a test tool from the start |

Only R1, R2 and R5 are called "replay". R3 is **Re-run** and R4 is **Fork**, because models do not
repeat themselves. Re-running across providers must drop opaque reasoning blocks, and say so.

**Workspace state.** A shadow git repository snapshots the project at each turn start and end, so
shell changes are covered (v1's checkpoints were not) without touching the user's index. It does
not cover ignored files, processes, databases or anything remote, and the fork dialog says so.
Snapshot cost on large repositories is unmeasured.

## 7. Secrets and retention

- Never capture: credential stores, `.env*`, key files in snapshots, auth headers.
- Redact known key values, then common patterns, before hashing and indexing. Never run patterns
  over opaque signature fields. Best effort: the UI should not imply it is complete.
- The live request to the model is not altered, only the stored copy. A redacted session warns
  that re-running it is not faithful.
- Keep by default: events, message text, metrics, annotations, learnings and their evidence.
- Age out after 90 days unless pinned or cited: raw responses, large outputs, snapshots, images.
  Evicted blobs leave a marker.
- Delete session removes log, index rows, search rows and unreferenced blobs. Export is
  content-off by default and scans again.

Expect roughly 1–15 MB per real working session, with outliers far larger, so the reader streams
and the UI virtualises. These figures are from other tools, not measured on Aiden.

## 8. Interchange

| Format | Direction | Use |
|---|---|---|
| ATIF v1.8 | export first, import later | benchmarks; opening other harnesses' runs on the same page |
| OpenTelemetry GenAI | export, later | optional external tools; still unstable, so not our storage shape |
| Claude Code, Codex, pi logs | import, maybe | fills the page on day one; their formats change without notice |

## 9. Acceptance

- A recorded session replayed through the cassette produces byte-identical requests.
- Killing the core mid-tool leaves a readable log that shows the interrupted call.
- Deleting `index.sqlite` and reindexing gives the same session list and search results.
- A planted fake key in a tool result appears nowhere under the data directory.
- Tests fail if the data directory resolves inside the real home folder.

## Decisions on the open questions (18 December 2026)

1. Raw provider bytes: **not kept**, except while a debug option is on.
2. Redaction is **irreversible**; no encrypted originals.
3. **90 days** for heavy data, with a disk budget you can set. Messages, metrics, annotations and learnings stay until deleted.
4. Importing other tools' logs: **later**.
5. Snapshot **before each step that can change files**, not only at turn start and end.
6. The data directory is **unreadable and unwritable to commands Aiden runs** (added to the secrets block in spec 01 §6).
7. Export: ATIF first, with message contents left out unless asked.
