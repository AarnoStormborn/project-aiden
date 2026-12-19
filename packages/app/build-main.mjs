// Bundle the Electron main process to plain JavaScript. Electron's embedded Node is not the project's Node 24, so we do not
// rely on it running .ts directly. The preload stays plain CommonJS (a sandboxed preload cannot be ESM or TypeScript).
import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";
await build({ entryPoints: ["src/main/main.ts"], outfile: "dist/main/main.mjs", bundle: true, platform: "node", target: "node22", format: "esm", external: ["electron"], logLevel: "warning" });
mkdirSync("dist/main", { recursive: true }); copyFileSync("src/main/preload.cjs", "dist/main/preload.cjs");
