// Thin Electron shell (spec 01 §1, 03). The core runs as a separate child process (`aiden serve`) so a crash in either
// does not take the other down and the core stays free of Electron. The window loads the same renderer a browser would.
import { app, BrowserWindow, dialog, ipcMain, Notification, safeStorage, shell } from "electron";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../..");
let core: ChildProcess | undefined; let win: BrowserWindow | undefined;

// The API key lives encrypted with the operating system keychain (Electron safeStorage) in the app's own data folder.
// The core never reads it from disk: the shell decrypts it and hands it over in the child's ENVIRONMENT, never its
// arguments (an argument shows up in `ps`). A project can neither read nor set it (spec 01 §9, AGENTS.md rule 1).
const keyFile = () => join(app.getPath("userData"), "anthropic-key.bin");
function storedKey(): string | undefined {
  try { if (!safeStorage.isEncryptionAvailable() || !existsSync(keyFile())) return undefined; return safeStorage.decryptString(readFileSync(keyFile())); } catch { return undefined; }
}

/** Start the core and resolve with its one JSON line. Node 24 runs the .ts entry directly (AGENTS.md style rules). */
function startCore(): Promise<{ address: string; url: string }> {
  return new Promise((res, rej) => {
    const node = process.env.AIDEN_NODE ?? "node"; // Electron's own binary is not Node 24; the core runs on the user's Node (documented in the install script)
    core = spawn(node, [join(root, "packages/cli/src/bin.ts"), "serve"], { env: { ...process.env, ...(storedKey() ? { ANTHROPIC_API_KEY: storedKey()! } : {}), AIDEN_STATIC: join(root, "packages/app/dist/renderer") }, stdio: ["ignore", "pipe", "inherit"] });
    const rl = createInterface({ input: core.stdout! });
    rl.once("line", (l) => { try { res(JSON.parse(l)); } catch { rej(new Error(`the core printed something unexpected: ${l.slice(0, 120)}`)); } });
    core.once("exit", (c) => rej(new Error(`the core exited with code ${c} before it was ready`)));
  });
}

app.whenReady().then(async () => {
  let addr: { address: string; url: string };
  try { addr = await startCore(); } catch (e) { dialog.showErrorBox("Aiden could not start its core", (e as Error).message); app.quit(); return; }
  win = new BrowserWindow({ width: 1320, height: 860, title: "Aiden", webPreferences: { preload: join(here, "preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  // Only the core's own origin may load in the window; links to anywhere else open in the user's browser.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) void shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => { if (!url.startsWith(addr.url)) { e.preventDefault(); if (/^https?:\/\//.test(url)) void shell.openExternal(url); } });
  void win.loadURL(addr.address);
  ipcMain.handle("save-key", async (_e, key: string) => {
    if (!safeStorage.isEncryptionAvailable()) throw new Error("The system keychain is not available, so the key was not saved. Set ANTHROPIC_API_KEY instead.");
    const k = String(key).trim(); if (!/^sk-[\w-]{10,}$/.test(k)) throw new Error("That does not look like an Anthropic API key.");
    mkdirSync(app.getPath("userData"), { recursive: true }); writeFileSync(keyFile(), safeStorage.encryptString(k)); chmodSync(keyFile(), 0o600);
    // restart the core with the new key and reload the window against it
    core?.removeAllListeners("exit"); core?.kill("SIGTERM"); const next = await startCore(); addr.address = next.address; addr.url = next.url; await win!.loadURL(next.address);
  });
  ipcMain.handle("pick-folder", async () => { const r = await dialog.showOpenDialog(win!, { properties: ["openDirectory", "createDirectory"] }); return r.canceled ? null : r.filePaths[0]; });
  ipcMain.handle("open-in-editor", (_e, path: string) => shell.openPath(String(path)));
  ipcMain.handle("notify", (_e, title: string, body: string) => { if (Notification.isSupported() && !win?.isFocused()) new Notification({ title: String(title), body: String(body) }).show(); });
});
app.on("window-all-closed", () => { core?.kill("SIGTERM"); app.quit(); });
app.on("before-quit", () => core?.kill("SIGTERM"));
