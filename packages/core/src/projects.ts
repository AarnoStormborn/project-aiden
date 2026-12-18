// Stable project ids from a table, not a path slug (v1's slugs collided; spec 02 §2).
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { newId } from "./ids.ts";

export function projectIdFor(dataDir: string, cwd: string): string {
  const real = existsSync(cwd) ? realpathSync(cwd) : cwd;
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = join(dataDir, "projects.json");
  const table: Record<string, string> = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  if (table[real]) return table[real]!;
  const id = "p" + newId().slice(-10);
  table[real] = id;
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(table, null, 1), { mode: 0o600 });
  renameSync(tmp, file);
  return id;
}
