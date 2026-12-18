# Files, diffs and pull requests in coding-agent apps

18 December 2026. What three apps do, read from their documentation. Where it is not stated, I say so.

| Area | [Claude desktop](https://code.claude.com/docs/en/desktop.md) | [Orca](https://orca.dev/docs) | [T3 Code](https://github.com/pingdotgg/t3code) |
|---|---|---|---|
| Layout | chat plus drag-and-drop panes (diff, files, terminal, browser) and a side panel of cards: environment, Changes, PR and CI | a sidebar of worktrees; split panes of agent terminals, diff, files, browser | thread list; chat with plan and live tool calls |
| Changes | click `+12 -1` to open a diff, file by file | one combined diff of staged, unstaged and untracked files, against any commit or branch | review the diff, then commit, push and open a PR |
| Review | comment on lines, send all at once; `/code-review` gives findings with "fix this one" | the same batch of line comments sent to any agent; whitespace and image diffs; merge-conflict view; marks which lines the agent wrote | not documented |
| Files | file pane; edit in the app or open in your editor; right-click to attach as context | file tree that updates live, coloured by git status; built-in editor | not documented |
| Pull requests | PR appears with CI status; **auto-fix** failing checks and review comments; **merge when ready**; needs `gh` | commit, push, hosted reviews, issues and Actions | one-button commit, push, PR |
| Parallel work | many sessions, background tasks, notifications | one worktree per task, several agents side by side | optional worktree per thread; desktop, web and phone |

T3 Code's diff and review features are only described in general terms in what I could read.

## What they share

- A diff view you can comment on line by line, with all comments sent back to the agent in one batch. Orca explains why: one at a time makes the agent swing back and forth.
- The PR and its CI status sit next to the session, driven by the GitHub command-line tool.
- A file tree and a viewer, and a way to open a file in your own editor.
- Isolated worktrees so parallel agents don't collide.

## What none of them has

A link from each changed line back to the exact model call and tool call that wrote it, and from a review comment to a lasting learning. Orca's line attribution is local to the app and says only "AI or human". Aiden already records both ends, so this is where our version can differ.
