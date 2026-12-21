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
