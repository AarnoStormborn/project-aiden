// Bundle the CLI into one file that runs on plain Node 24 with no install step: the Harbor adapter uploads it
// into a task container. `pi-ai` loads its provider modules lazily, so they are bundled as separate chunks.
import { build } from "esbuild";
await build({
  entryPoints: ["packages/cli/src/bin.ts"], outdir: "dist/aiden", bundle: true, platform: "node", target: "node24", format: "esm", splitting: true,
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  outExtension: { ".js": ".mjs" }, entryNames: "aiden", chunkNames: "chunks/[name]-[hash]", logLevel: "info",
  external: ["@aws-sdk/*", "google-auth-library", "@smithy/*", "ws", "bufferutil", "utf-8-validate"],
});
