# 20 December 2026: look and feel

Status: **built** (themes, fonts, sizes, new default look, sidebar, streaming). Decided by the user: the look of the app must be customisable, with prebuilt options and a way to build your own.

## Customising

- **Where it lives:** Settings > Appearance, kept per device in `localStorage` (`aiden.theme.v1`), applied as CSS variables and `zoom` on `<html>` (`packages/app/src/renderer/theme.ts`). It never goes to the core.
- **A theme is four colours** (background, surface, text, accent) plus text-on-accent and a dark flag. Muted text, lines and code backgrounds are mixed from those in CSS, so a custom theme stays coherent.
- **Presets:** Match system (Nocturne in the dark, Daylight in the light), Nocturne, Daylight, Ember, Moss, Graphite, Frost, and Custom. Editing one colour of a preset starts a custom theme from what is on screen.
- **Fonts:** interface (Instrument Sans, Inter, system, serif, or any installed font by name) and code (JetBrains Mono, system, or any installed font). Instrument Sans, Instrument Serif, Inter and JetBrains Mono are bundled, so nothing is fetched at run time.
- **Sizes:** interface (zoom 85 to 125 percent), message text (13 to 20 px), code (11 to 16 px). The bounds are readability limits, not measurements.
- **Safety:** stored values are re-validated on load (colours must be `#rrggbb`, sizes are clamped, a font name cannot close the CSS value).

## Look

New default: violet on ink (Nocturne), replacing the terracotta palette. The accent marks what you act on: send, selection, focus ring, links. The new-session screen has an accent glow and a serif greeting picked at random from twelve lines.

## Sidebar

Rows are short: New, Search, Traces, Extras (skills and MCP servers, split out of Settings), then Workspaces; Settings sits at the foot.

## Conversation

Reading column of 760px, 1.72 line height, paragraph and list spacing, quieter metadata that brightens on hover. Streaming: text is revealed a few characters per frame (a tenth of the backlog per frame, so a burst catches up in about 0.2 s), the unfinished block uses the body font with a caret, and the view follows the end unless you scroll up.

## Checked

App tests 95 (look: 12 new; sidebar: 4), `tsc` clean. Electron with Haiku: streamed lengths grew steadily (49, 173, 325, 481 … per 250 ms), Appearance and Extras pages render, theme switch applies at once.

## Not done

Light themes were checked only through tests and the swatches, not walked through every screen. Custom themes are per device, not per project or synced. No import or export of a theme.

## Follow-up: new-folder sessions, layout audit, Extras scope

- **Bug found by trying it:** a typed folder path was used as typed. `~/x` failed with "no such folder"; a missing folder could not be created; a *file* path was accepted as a session folder; `dir/` and `dir` made two projects. Now the core canonicalises (`~`, whitespace, trailing slash, `..`), refuses files and relative paths with plain messages, and the folder menu checks the path first (`project.check`) and offers **Create folder** for a missing one (`project.createFolder`, a button for the person, never a model tool). `packages/server/src/folders.ts`.
- **Layout audit:** a script in Electron checked every view at 1320, 1000 and 780 px for sideways scrolling, off-screen or overlapping controls, squeezed or clipped text, targets under 22 px, tiny text, popovers off screen, and wrapped control rows. Fixed: the new-session glow made the page scroll sideways; small plus and link targets; settings labels and sliders not aligned; the chat header path wrapping (now shortened in the middle); the turn footer; a side panel that squeezed the chat to 240 px on narrow windows (now closed by default under 1000 px, with a Panel toggle in the chat header).
- **Extras scope:** opens on **Global** (no folder involved; `extensions.list` without a folder returns only global skills and servers). **This project** adds a folder picker and shows project and global extras together; edits go to the scope shown, and a global server is read-only inside a project view.
- Tests: app 103, server 69.
