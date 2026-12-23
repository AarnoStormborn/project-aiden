# 2026-12-23: workspace panel: editor, terminal, memory

Status: built, uncommitted. Decided by the user: the panel is a workspace (edit files, run commands, manage memory), as in Claude Code and Codex desktop.

## Research (sources read 2026-12-23)
- Claude Code desktop (code.claude.com/docs/en/desktop): arrangeable panes (chat, diff, browser, terminal, file, plan, tasks); file pane edits and saves (auto-save by default, warns if the file changed on disk); terminal opens in the session folder (Ctrl+`), "+" for more; diff pane with inline comments; Environment card shows Instructions and Memory with view/edit.
- Codex app (learn.chatgpt.com, summary partly model-extracted): review pane scopes Unstaged, Staged, Commit, Branch, Last turn; per-file and per-hunk stage/revert; inline comments; terminal and memories pages exist but were not readable.
- Zed and Cursor: terminal threads inside the agent panel; the agent's terminal can be focused and taken over; background terminals the user cannot find are a known complaint (so ours lists running processes).

## Decided
- Editor: CodeMirror 6 (pinned), explicit save (Cmd/Ctrl+S), tabs with unsaved dots, conflict bar (Reload / Overwrite) using the file's mtime, quiet reload of clean files when the agent changes them, read-only past 1 MiB. `files.write` is a person-pressed call, never a model tool.
- Terminal: person-typed commands in the project folder with their own rights (not sandboxed; the sandbox is for the model), secrets scrubbed from the environment, no pty (each command is a process, directory carries over, full-screen programs unsupported), process bar with Stop then Force quit, several terminals, scrollback capped and counted.
- Memory: tab with This session / Project / Global; instruction files (AGENTS.md) editable today; an explicit empty place for learnings (spec 04).
- Panel buttons are icons with names and tooltips; tabs show icon plus label, icon only when narrow.

## Round 12 findings fixed
CRLF files are written back as CRLF (mixed endings open read-only; header shows LF/CRLF and UTF-8); files that are not valid UTF-8 are treated as binary and refused on save; a background job (`cmd &`) no longer keeps the terminal "running", and closing a terminal kills every process group it started; Memory asks in-app before discarding edits; open files and Memory refresh every few seconds while visible; terminals and Memory are per project; terminal output stays under its own prompt with an exit footer; single-key shortcuts only act with focus inside the panel; duplicate file name and quiet Save when clean.

## Open
Pty terminal (needs node-pty and an Electron rebuild), auto-save option, per-hunk stage/revert, learnings list, "open file at line" from Changes, terminal output restore keeps no command echo after reload.

Also open: `read -p` shows no prompt (no tty); a `nohup`/`&` job cannot be listed or stopped after its terminal command ends except by closing the terminal; switching projects drops unsaved Files edits; the 8-terminal cap counts across projects; at ~1000px the floating panel covers the composer's right edge.
