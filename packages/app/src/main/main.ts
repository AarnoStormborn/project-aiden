// Thin Electron shell (spec 01 §1, 03). The core runs as a separate child process (`aiden serve`) so a crash in either
// does not take the other down and the core stays free of Electron. The window loads the same renderer a browser would.
import { app, BrowserWindow, dialog, ipcMain, Notification, nativeImage, shell } from "electron";
import { existsSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../..");
let core: ChildProcess | undefined; let win: BrowserWindow | undefined;

// Provider keys are entered in Settings and kept by the core in its own data folder (auth.json, owner-only). The shell never sees or
// stores a key, and it passes none on the command line (an argument shows up in `ps`).

/** Start the core and resolve with its one JSON line. Node 24 runs the .ts entry directly (AGENTS.md style rules). */
function startCore(): Promise<{ address: string; url: string }> {
  return new Promise((res, rej) => {
    // Packaged (package-mac.mjs): the bundled core runs on Electron's own embedded Node (24), so the Mac needs no Node install.
    // From a checkout (pnpm desktop): the core runs on the developer's Node 24 and reads the .ts directly.
    core = app.isPackaged
      ? spawn(process.execPath, [join(here, "core/aiden.mjs"), "serve"], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", AIDEN_STATIC: join(here, "renderer") }, stdio: ["ignore", "pipe", "inherit"] })
      : spawn(process.env.AIDEN_NODE ?? "node", [join(root, "packages/cli/src/bin.ts"), "serve"], { env: { ...process.env, AIDEN_STATIC: join(root, "packages/app/dist/renderer") }, stdio: ["ignore", "pipe", "inherit"] });
    const rl = createInterface({ input: core.stdout! });
    rl.once("line", (l) => { try { res(JSON.parse(l)); } catch { rej(new Error(`the core printed something unexpected: ${l.slice(0, 120)}`)); } });
    core.once("exit", (c) => rej(new Error(`the core exited with code ${c} before it was ready`)));
  });
}

app.whenReady().then(async () => {
  let addr: { address: string; url: string };
  try { addr = await startCore(); } catch (e) { dialog.showErrorBox("Aiden could not start its core", (e as Error).message); app.quit(); return; }
  const iconPath = join(root, "brand/aiden-icon-512.png"); // the Tile icon; present in a checkout, absent in a bare bundle (then the default icon is used)
  const icon = !app.isPackaged && existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : undefined;
  if (icon && process.platform === "darwin") app.dock?.setIcon(icon);
  win = new BrowserWindow({ width: 1320, height: 860, title: "Aiden", ...(icon ? { icon } : {}), webPreferences: { preload: join(here, "preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  // Only the core's own origin may load in the window; links to anywhere else open in the user's browser.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) void shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => { if (!url.startsWith(addr.url)) { e.preventDefault(); if (/^https?:\/\//.test(url)) void shell.openExternal(url); } });
  void win.loadURL(addr.address);
  ipcMain.handle("pick-folder", async () => { const r = await dialog.showOpenDialog(win!, { properties: ["openDirectory", "createDirectory"] }); return r.canceled ? null : r.filePaths[0]; });
  ipcMain.handle("notify", (_e, title: string, body: string) => { if (Notification.isSupported() && !win?.isFocused()) new Notification({ title: String(title), body: String(body) }).show(); });
});
app.on("window-all-closed", () => { core?.kill("SIGTERM"); app.quit(); });
app.on("before-quit", () => core?.kill("SIGTERM"));
