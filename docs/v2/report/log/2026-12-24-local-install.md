# 2026-12-24: installing Aiden on the author's Mac

**Decided (partial D10).** For now, one route: `pnpm --filter @aiden/app install:mac` builds `Aiden.app` and copies it to `~/Applications`. Rerun it to update. GitHub Releases, checksums and an install script for other people stay open.

- No packaging dependency. `packages/app/package-mac.mjs` copies the installed Electron.app, puts the shell, renderer and a bundled core in `Resources/app`, renames the executable, sets the Info.plist and icon (the Tile `.icns`), and signs ad hoc (no Apple Developer account).
- The core runs on Electron's embedded Node (`ELECTRON_RUN_AS_NODE=1`); Electron 45 embeds Node 24, so the Mac needs no Node install. From a checkout (`pnpm desktop`) it still runs on the developer's Node.
- It is built in a temp folder, not in the repo: a checkout under iCloud Drive (Documents) gets file-provider attributes re-added to every file, and `codesign` rejects the bundle. The final copy uses `ditto --noextattr`.
- Data lives in `~/.aiden` as with the CLI. A key is entered once in Settings (kept by the core, owner-only). Launched from Finder the app does not see shell environment variables.
- Not signed or notarized: it runs on the Mac that built it. Copying it to another Mac needs the Gatekeeper override, or a real Developer ID later.

**Checked.** The installed bundle verifies with `codesign --verify --deep --strict`, starts, spawns its bundled core, and serves the renderer. Not checked by eye: the window and Dock icon.
