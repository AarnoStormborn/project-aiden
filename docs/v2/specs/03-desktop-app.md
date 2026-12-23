# Spec 03: desktop app

Status: **agreed 18 December 2026.** Behaviour and information only; visual design is a later step. Research: [research/12](../research/12-app-code-surfaces.md).

## 1. Areas

```
┌──────────┬──────────────────────────────────────────────┬──────────────┐
│ Projects │  Chat      Traces      Learnings      Files      │  Side panel  │
│ Sessions │  (main pane; panes can be rearranged)        │  cards:      │
│ Settings │                                              │  Changes,    │
│          │                                              │  Pull request│
│          │                                              │  Learnings   │
└──────────┴──────────────────────────────────────────────┴──────────────┘
```

Sessions list: any number can run in the background; one is shown; a notification appears when one
needs approval. Side by side is a later option. (Superseded 2026-12-23: the workspace panel now has an editor, a terminal and a memory tab; see log 2026-12-23-workspace-panel.md.) Earlier text: no built-in terminal or file editor: command output
shows in the chat, and files open in your own editor.

Chat and Traces are **two views of the same session**. Any item in chat opens the same step in the
trace, and any step in the trace jumps back to the chat.

## 2. Chat

| Element | Behaviour |
|---|---|
| Project picker | open a folder, or "no project" for a general session with a scratch workspace |
| Composer | design A, "Dock": mode, model and effort in the card; folder, branch and host below; cost meter; `/` commands. Attachments not built. See `report/log/2026-12-20-composer.md` |
| While running | streaming text; queue (default), steer, or stop; live cost and context use |
| Work blocks | tool calls and reasoning collapsed into one "worked" block per turn, expandable |
| Tool row | what ran, status as icon plus style, duration, lines shown and hidden |
| Approval card | the diff or command first, then allow once, for session, for project, or deny |
| Changes panel | files changed this turn and this session, with diffs and restore |
| Turn footer | tokens, cache hit, cost, duration, "mark" and "learn from this" |
| Resume | reopening a session continues the real conversation (fork comes in the next release) |

Streaming markdown commits at block boundaries and holds back unfinished tables and code fences,
so text does not reflow (carried from v1).

## 3. Traces page

Ordered by value. Each screen exists to answer one question.

| # | Screen | Question | Contents | Phase |
|---|---|---|---|---|
| 1 | Session trace | What did it do, and where did it fail or spend? | conversation view beside a span timeline sized by time, tokens or cost; inspector with arguments, result, diff; jump to next error; compaction and fork markers; playback scrubber | v2.0 |
| 2 | Session list and search | Which session was that? | filter by project, date, model, status, source (chat, eval); full-text search landing on the exact step; cost, turns, errors per row; pin, delete, export | v2.0 |
| 3 | Mark and learn | What should it do differently? | thumbs, note, correction on any step; draft a learning from a selection | v2.0 |
| 4 | What the model saw | Why did it do that? | system sections, tools and messages of a call; difference from the previous call; context budget by part; learnings present; cache use | v2.0 |
| 5 | Changes | What changed on disk, and who allowed it? | per-step and total diffs, approvals with who decided; each line links to the step that wrote it | v2.0 |
| 6 | Fork and compare | Would another model or prompt have done better? | re-run a call, fork a turn, two traces side by side with first divergence marked | v2.1 |
| 7 | Learning impact | Did that learning do anything? | where it loaded, what happened there, retire it | v2.1 |
| 8 | Benchmarks | How do we compare? | eval runs as sessions, with verdict, set size and cost | with spec 05 |
| 9 | Trends | Where do money and time go? | cost, tokens and errors over weeks | later |

Screen 1, roughly:

```
 ▸ Turn 3  "add retry to the client"                 41s  $0.08  1 error
   ├ llm   glm-5.3        ▓▓▓░░░░░   3.2s   12.4k in / 380 out  cache 91%
   ├ read  client.ts      ▏          0.02s
   ├ edit  client.ts      ▏          0.03s  approved by you (waited 6s)
   ├ bash  npm test       ▓▓▓▓▓▓▓   31s     exit 1   ⚠
   └ llm   glm-5.3        ▓▓░░       2.1s
```

## 3a. Files, changes and pull requests

| Area | Design |
|---|---|
| Changes | two scopes: this session's changes (from the snapshots, so a scratch folder with no Git works too), and the project's Git working tree |
| Diff view | combined diff against the session start or any branch or commit; line comments sent to the agent as **one batch**; each comment is also saved as a mark that can become a learning |
| Line origin | click any changed line to jump to the step in the trace that wrote it |
| Files | file tree with Git status colours that updates live; read-only viewer; right-click: attach as context, open in your editor, copy path |
| Pull requests | list the repository's open pull requests with checks and review comments; commit, push and create-PR are buttons you press, never the model's actions |
| Worktrees | offered when you start a session in a Git project, off by default; a warning appears when two running sessions share a folder |
| GitHub | through the `gh` command-line tool; no separate login of our own |
| Later | auto-fix failing checks, merge when ready, rich editing, browser preview |

## 4. Learnings page

Review queue (model proposals), active learnings by scope, and history. Each entry shows its text,
scope, trigger, evidence level, where it has been used, and links to the evidence steps. Actions:
approve, edit, reject, suspend, roll back. Details in spec 04.

## 5. Settings

Providers and keys (an owner-only file in the data folder; the OS keychain is a later option), default model and mode, skills and instructions with their trust
state, MCP servers and which of their tools are on, global and project settings, storage use and retention, data folder, export, delete
all.

## 6. Quality bars (proposed, confirm after spike S2)

| Bar | Target |
|---|---|
| First token shown after it arrives at the core | under 100 ms |
| Open a 10,000-event session | under 1 s |
| Scroll a long trace | no visible dropped frames |
| Search 1,000 sessions | under 300 ms |

UI tests check rendered state, not emitted strings. v1's renderer passed its byte-level tests while
erasing the screen.

## 7. Acceptance for v2.0

1. Ask, then ask a follow-up that depends on the first answer. It works, also after restarting the app.
2. Build a small project from an empty folder through chat, approving changes.
3. Stop a run mid-command; the partial work and the interruption are visible in the trace.
4. Find a past session by a phrase from a tool error and open the exact step.
5. Open any model call and read exactly what was sent.
6. Mark a bad step, create a learning, start a new session, and see it injected.

## Decisions on the open questions (18 December 2026)

- No UI panels from extensions (there are no code extensions in the first release).
- One window with a session list; several sessions can run in the background; side by side later.
- ~~No embedded terminal; no built-in file editor~~ (superseded 2026-12-23: editor, terminal without a pty, memory tab).
- Speed targets above stand, to be confirmed after prototype S2.
- Build chat first, then the traces page.
