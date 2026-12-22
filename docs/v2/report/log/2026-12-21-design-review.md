# 2026-12-21: two-reviewer design and function review

Full write-up with the conversations: `docs/v2/report/design-review.html`.

- Two sub-agents (a design-minded one and a power-user one) tested the running app in the browser, argued, and re-tested the build.
- Decided and built: 40px header (notched mark, serif "aiden", real status dot, hide sidebar, Ctrl/Cmd+B); Workspaces "+" opens the folder menu (focused); a picked folder shows in the sidebar before it has sessions; Esc stops a turn and queued text returns to the box; slash menu; Up/Down history; Ctrl/Cmd+K and +N; stale error banners clear; Ask mode wording corrected (it asks before file edits; sandboxed commands run in every mode but full); tool rows name the rule; copy buttons; line-icon thumbs; CSP `font-src data:`; "Loading the conversation…"; a message starting with a path is not a command.
- Open: diff view with per-hunk revert; session rename/pin/delete; permission card rework; footer cost vs sidebar cost mismatch; raw model id flash on fresh load; Esc-stop not yet seen on a slow turn in the app; trace ribbon.
- Decision for the owner: should Ask also prompt for every sandboxed command?

## Second pass: Settings and Traces

- Traces: group by project, day or none; sort by newest, cost, errors, turns; sticky headers with counts, cost, errors and last updated; collapse kept; search opens matching groups and highlights; dense one-line rows with pills and "Open in chat"; query, open trace and grouping survive leaving the page; trace header shows active vs elapsed time; timeline fills the window; inspector docks at 900px+.
- Settings: sticky jump bar, providers with keys first, honest "Test (one tiny request)", clearer default button, mini-conversation appearance preview.
- Open: per-turn timeline axis, step selection and URL hash, export and copy ids, readable approval/file/notice cards, provider filter, scroll-spy, Traces landing after reload.
- Scores (Vesper): Traces 4 to 8, Settings 6 to 8.


## Settings as dedicated pages

- Settings now has a left rail with four pages: Providers and keys, Appearance, Permissions (defaults and project), Data. One page shows at a time; the choice is kept while the app is open. The jump bar is gone.
- Providers and keys is three cards: Provider (with the key state as a pill), API key (full-width field with Save, then Test and Remove on their own row), Model (filter, picker, default button). More space between cards and inside them.
- Other pages sit in the same card style. Below 900px the rail becomes a row of buttons.
- Open: the provider list is still a plain select (no search or master-detail list); scroll position is not kept per page.

## Traces with real data

- Seeded `~/aiden-demo/` (outside the repo): 4 workspaces, 10 real Haiku sessions (edits, a failing command, a missing file, an Ask-mode denial, multi-turn), about half a cent. Open it with `AIDEN_HOME=~/aiden-demo/home pnpm --filter @aiden/app desktop`.
- Both reviewers walked 10 traces. Rook's checks that held: search found file names, commands, error text and tool names with the right highlight; empty groups vanished; all four sorts ordered rows correctly; totals matched the sidebar and chat footers.
- Built: a summary strip on every trace (task, final answer, outcome, active time, cost, tokens, turns, steps, model, errors, declined, changed files, copy id, open in chat); groups now follow the sort (cost puts the dearest project first); "with errors" status instead of "done" when steps failed; turn rows collapse; selected step survives leaving the page; readable cards for approval (names the rule, shows the command) and file steps (old and new text from the edit, copy path) with a "Raw record" fold; error message shown once; timestamp on hover.
- Open: failed commands hidden by `; echo exit=$?` still show green; URL hash for reload; export; search by model or "denied"; kind filters; per-turn bar axis.

## Round 7: readability and the story strip (2026-12-22)

- Owner feedback on the real app: too much on the list page, paths in group headers, long task text, tight spacing; on a trace, token counts read like prose; asked for a graph prototype.
- List: Task / Status / Cost / Turns / Updated only (Model appears when models differ), errors folded into the status pill, group headers show name, count and errors (path on hover), task on one line with a hover card (full text, model, turns, path), 52px rows.
- Trace: tokens and cost are pills, model name muted, auto-allowed approvals hidden with the internal steps (declined ones stay).
- Graph: Vesper prototyped a branching graph (`docs/v2/report/trace-graph-prototype.html`); Rook objected that records hold what the model did, not what it rejected, so "possible choices" and the ghost path are not data. **Decided (owner): build the story strip**, one row per turn, one node per model call, tool call or file change, a red arrow only on the model call after a failed or declined tool. Every node is one span; a test checks that. The full graph is **open**.

## Round 8: full-platform pass and fixes (2026-12-22)

Vesper and Rook walked every screen of e468fda. Fixed: a command that exits 0 but whose output says it failed (`; echo exit=$?`, "command not found", tracebacks) is now flagged amber as a suspect step, outcome "looks failed", the exit code shown is unchanged; folders without read permission are refused (`unreadable`); empty workspaces can be removed from the list (`project.forget`, nothing deleted); search finds the model name and denied/declined; a selected step is remembered per trace; the folder path input takes focus; Esc on a turn waiting for approval now tells every client to drop the card; inspector error text wraps, token counts in the inspector are pills, summary preview is plain text, the duplicate "Open in chat" is gone, the turn chevron is keyboard-reachable, Extras sections use the Settings card.
Open: URL hash restore after reload, session rename/pin/delete, export, slash menu on the new-session screen, group-header totals aligned to table columns, chat loading skeleton, remembered-approvals list, compaction control, @-file mentions, notifications.

## Round 9: chat streaming and the work log (2026-12-22)

- Owner asks: slow the streamed text (upper bound only) and show thinking, tool calls and commands in the chat in a muted font with expand, like the reference screenshot.
- Built: streamed text is revealed at most 80 characters a second (`MAX_CPS`, a guess), speed follows the backlog so a trickle is not slowed further; the live text carries on into the final answer; old sessions show at once; the footer waits for the reveal; Stop shows what exists at once. The work is a muted log: "Working" then "Worked for Ns . N tool calls . thinking", "Thought" rows, tool rows as verb plus target, a declined or failed call reads Declined/Failed.
- Reviewers (Vesper, Rook): measured pace 72-80 cps in every one-second window, never above the cap; markdown, queue, switch and reload held. Fixed: declined edit read "Edited", footer and thumbs beside half a sentence, reveal kept running after Esc, scroll-follow stopped when the turn ended, Files viewer drew 60,000 lines, line-comment button unreachable by keyboard, approval card wider than the column, narration too large.
- Open: native confirm() for restore, optimistic user bubble, Files tree icons and indentation, Pull request tab layout and scope labels, labels inside expanded tool bodies, jump-to-bottom pill, copy on messages, per-file staging, edit-and-resend, live "Thinking" row not exercised, panel visibility after reload.
