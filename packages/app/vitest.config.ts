import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
// UI tests (*.ui.test.tsx) opt into jsdom with a file comment and check rendered state; everything else runs in node.
export default defineConfig({ plugins: [react()], test: { include: ["test/**/*.test.{ts,tsx}"] } });
