// Memory, as far as it exists today: the instruction files the core already loads (AGENTS.md in the data folder, then the project;
// prompt.ts). Learnings (spec 04) will list here too; until then `learnings` is empty and the app shows a place for them.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { RpcError, APP } from "./rpc.ts";
import { MAX_VIEW_BYTES } from "./files.ts";

export type MemScope = "project" | "global";
export const memoryPath = (scope: MemScope, dataDir: string, root: string) => join(scope === "global" ? dataDir : root, "AGENTS.md");

export function memoryList(dataDir: string, root: string) {
  const items = (["project", "global"] as const).map((scope) => { const path = memoryPath(scope, dataDir, root); const ok = existsSync(path); return { scope, kind: "instructions" as const, name: "AGENTS.md", path, exists: ok, bytes: ok ? statSync(path).size : 0 }; });
  return { items, learnings: [] as unknown[] };
}
export function memoryRead(path: string) {
  if (!existsSync(path)) return { text: "", exists: false, path };
  const st = statSync(path); if (st.size > MAX_VIEW_BYTES) throw new RpcError(APP.refused, `${path} is larger than the editing limit`);
  return { text: readFileSync(path, "utf8"), exists: true, mtimeMs: st.mtimeMs, path };
}
/** Saved by a person from the Memory tab. Same conflict rule as files.write; a missing file is created. */
export function memoryWrite(path: string, text: string, expectedMtime?: number) {
  if (Buffer.byteLength(text) > MAX_VIEW_BYTES) throw new RpcError(APP.refused, "the text is larger than the editing limit");
  if (existsSync(path) && expectedMtime !== undefined && Math.abs(statSync(path).mtimeMs - expectedMtime) > 1) throw new RpcError(APP.conflict, "AGENTS.md changed on disk since you opened it");
  mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text, "utf8"); return { mtimeMs: statSync(path).mtimeMs };
}
