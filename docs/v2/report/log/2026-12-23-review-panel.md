# 2026-12-23: review panel redesign

Status: built, uncommitted. Decided: the right-hand panel is a major section, not a sidebar.

## Decided
- Default width 58% of the space beside the sidebar; drag handle (keys, double-click reset), width persisted in `aiden.panel.v1`; Expand folds the chat to a rail, Esc returns; below 1100px it floats over the chat.
- Changes defaults to "All uncommitted" (`git.diff`, includes untracked, caps named in `notes`); "This session" is a toggle. Reading changes uses `Snapshotter.peek()` and records nothing.
- "Open in editor" removed: `shell.openPath` launched IDLE for `.py`.
- Restore asks in the panel (names the file, Cancel does nothing); no native confirm.
- Comments wait per session until sent; diffs cap at 2,000 changed lines with the real count named.

## Round 11 findings fixed
Split diff wrapping, handle focus ring, list cap, PR error copy, View changes selecting the file, comments lost on tab switch, push enabled with no remote, non-git contradiction, uncapped diff, refresh on window focus.

## Open (see LATER.md)
Rename old name display, stage/unstage and discard, syntax tint, undo toast after Restore, "/" focus filter, Split minimum width, dead column beside the rail at ~1000px, composer chip label at narrow width.
