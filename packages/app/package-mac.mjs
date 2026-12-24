// Assemble a self-contained Aiden.app for this Mac from the Electron runtime already installed in node_modules (D10: no Apple
// Developer account, so the app is ad-hoc signed and meant for the machine that built it). No packaging dependency: an Electron
// app is a copy of Electron.app with its own Resources/app folder, a renamed executable and a new Info.plist.
//
//   node package-mac.mjs            -> builds Aiden.app in a temporary folder and prints where
//   node package-mac.mjs --install  -> also copies it to ~/Applications/Aiden.app (replacing the old copy)
//
// It is built outside the repo on purpose: a checkout inside iCloud Drive (Documents, Desktop) has file-provider attributes
// re-added to every file, and codesign refuses a bundle that carries them. `ditto --noextattr` makes the final copy clean.
//
// The core (`aiden serve`) is bundled to plain JavaScript and runs on Electron's own embedded Node (ELECTRON_RUN_AS_NODE=1),
// so the Mac needs no separate Node install. Electron 45 embeds Node 24, the version the core targets.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const out = mkdtempSync(join(realpathSync(tmpdir()), "aiden-release-")); const app = join(out, "Aiden.app"); const res = join(app, "Contents/Resources");
const electronApp = join(here, "node_modules/electron/dist/Electron.app");
if (process.platform !== "darwin") throw new Error("this script builds the macOS app only");
if (!existsSync(electronApp)) throw new Error("the Electron binary is not installed; run pnpm install (see docs/v2/LATER.md)");
if (!existsSync(join(here, "dist/renderer/index.html"))) throw new Error("build the renderer first: pnpm --filter @aiden/app build");
const version = JSON.parse(readFileSync(join(here, "package.json"), "utf8")).version ?? "0.0.0";
const rev = (() => { try { return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: repo, encoding: "utf8" }).trim(); } catch { return "unknown"; } })();

execFileSync("ditto", ["--noextattr", "--norsrc", electronApp, app]);

// 1. the shell, the core and the renderer, inside Resources/app
const appDir = join(res, "app"); mkdirSync(appDir, { recursive: true });
await build({ entryPoints: [join(here, "src/main/main.ts")], outfile: join(appDir, "main.mjs"), bundle: true, platform: "node", target: "node22", format: "esm", external: ["electron"], logLevel: "warning" });
cpSync(join(here, "src/main/preload.cjs"), join(appDir, "preload.cjs"));
cpSync(join(here, "dist/renderer"), join(appDir, "renderer"), { recursive: true });
// `ws` is bundled here (the benchmark bundle leaves it external because that one runs headless); the optional native speed-ups are not needed.
await build({
  entryPoints: [join(repo, "packages/cli/src/bin.ts")], outdir: join(appDir, "core"), bundle: true, platform: "node", target: "node24", format: "esm", splitting: true,
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  outExtension: { ".js": ".mjs" }, entryNames: "aiden", chunkNames: "chunks/[name]-[hash]", logLevel: "warning",
  external: ["@aws-sdk/*", "google-auth-library", "@smithy/*", "bufferutil", "utf-8-validate"],
});
writeFileSync(join(appDir, "package.json"), JSON.stringify({ name: "aiden", productName: "Aiden", version, main: "main.mjs", type: "module", aidenRevision: rev }, null, 2) + "\n");

// 2. name, identifier and icon
const exe = join(app, "Contents/MacOS");
renameSync(join(exe, "Electron"), join(exe, "Aiden"));
cpSync(join(repo, "brand/AppIcon.icns"), join(res, "Aiden.icns"));
rmSync(join(res, "electron.icns"), { force: true });
const plist = join(app, "Contents/Info.plist");
const set = (k, v) => { try { execFileSync("/usr/libexec/PlistBuddy", ["-c", `Set :${k} ${v}`, plist]); } catch { execFileSync("/usr/libexec/PlistBuddy", ["-c", `Add :${k} string ${v}`, plist]); } };
set("CFBundleExecutable", "Aiden"); set("CFBundleName", "Aiden"); set("CFBundleDisplayName", "Aiden"); set("CFBundleIdentifier", "dev.aiden.app");
set("CFBundleIconFile", "Aiden.icns"); set("CFBundleShortVersionString", version); set("CFBundleVersion", rev);
// Electron's own integrity and usage strings do not apply to a re-branded copy.
for (const k of ["ElectronAsarIntegrity"]) { try { execFileSync("/usr/libexec/PlistBuddy", ["-c", `Delete :${k}`, plist], { stdio: "ignore" }); } catch { /* not present */ } }

// 3. ad-hoc signature: Apple silicon refuses to run a modified bundle that is not signed at all
execFileSync("xattr", ["-cr", app]);
execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], { stdio: "inherit" });
console.log(`built ${app} (revision ${rev})`);

if (process.argv.includes("--install")) {
  const dest = join(homedir(), "Applications"); mkdirSync(dest, { recursive: true });
  const target = join(dest, "Aiden.app"); rmSync(target, { recursive: true, force: true });
  execFileSync("ditto", ["--noextattr", "--norsrc", app, target]);
  console.log(`installed ${target}`);
}
