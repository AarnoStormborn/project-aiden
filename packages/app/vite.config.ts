import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

// The renderer is plain static files served by the core's loopback server (and loaded by the Electron shell).
export default defineConfig({
  root: resolve(import.meta.dirname, "src/renderer"), base: "./", plugins: [react()],
  build: { outDir: resolve(import.meta.dirname, "dist/renderer"), emptyOutDir: true, sourcemap: false, target: "es2023" },
  server: { host: "127.0.0.1" },
});
