// Folder choice for a new session: what a typed path means, and whether it can be used. The person types or browses to the
// folder, so this is not a model tool: creating a folder is a button for the person, never something the agent can reach.
import { accessSync, constants, mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

export type FolderState = "folder" | "missing" | "file" | "relative" | "empty" | "unreadable";
export interface FolderCheck { path: string; state: FolderState }

/** `~` and `~/x` mean the home folder; surrounding whitespace is dropped; anything else must already be absolute. */
export function expandPath(raw: string, home: string = homedir()): string {
  const t = raw.trim(); if (t === "~") return home; if (t.startsWith("~/")) return join(home, t.slice(2)); return t;
}

export function checkFolder(raw: string, home: string = homedir()): FolderCheck {
  const t = expandPath(raw, home); if (!t) return { path: "", state: "empty" };
  if (!isAbsolute(t)) return { path: t, state: "relative" };
  const path = resolve(t); // collapses "..", "." and a trailing slash
  let isDir: boolean; try { isDir = statSync(path).isDirectory(); } catch { return { path, state: "missing" }; }
  if (!isDir) return { path, state: "file" };
  // a folder the agent could not list or enter would fail every tool call (round 8: /private/var/root was accepted)
  try { accessSync(path, constants.R_OK | constants.X_OK); } catch { return { path, state: "unreadable" }; }
  return { path, state: "folder" };
}

/** Create a missing folder (and its parents). Refuses anything that is not a missing absolute path. */
export function createFolder(raw: string, home: string = homedir()): FolderCheck {
  const c = checkFolder(raw, home); if (c.state !== "missing") return c;
  mkdirSync(c.path, { recursive: true }); return checkFolder(c.path, home);
}

export const folderProblem = (c: FolderCheck): string | undefined => ({
  folder: undefined, empty: "Choose a folder first.", relative: `“${c.path}” is not a full path. Start with / or ~.`,
  missing: `${c.path} does not exist.`, file: `${c.path} is a file, not a folder.`, unreadable: `${c.path} cannot be opened: no permission to read it.`,
} as Record<FolderState, string | undefined>)[c.state];
