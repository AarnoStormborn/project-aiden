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
