// Unified diff parser for the changes panel. Line numbers are what a review comment points at (new side when it exists).
export type DiffLine = { type: "add" | "del" | "ctx"; oldNo?: number; newNo?: number; text: string };
export interface DiffHunk { header: string; lines: DiffLine[] }
export interface DiffFile { path: string; hunks: DiffHunk[]; binary: boolean; added: number; removed: number }

export function parsePatch(patch: string): DiffFile[] {
  const files: DiffFile[] = []; let file: DiffFile | undefined; let hunk: DiffHunk | undefined; let o = 0, n = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const m = /^diff --git a\/(.*) b\/(.*)$/.exec(line);
      file = { path: m ? m[2]! : line, hunks: [], binary: false, added: 0, removed: 0 }; files.push(file); hunk = undefined; continue;
    }
    if (!file) continue;
    if (line.startsWith("Binary files") || line.startsWith("GIT binary patch")) { file.binary = true; continue; }
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
    if (h) { o = Number(h[1]); n = Number(h[2]); hunk = { header: line, lines: [] }; file.hunks.push(hunk); continue; }
    if (!hunk) continue; // file headers (index, ---, +++) before the first hunk
    if (line.startsWith("+")) { hunk.lines.push({ type: "add", newNo: n++, text: line.slice(1) }); file.added++; }
    else if (line.startsWith("-")) { hunk.lines.push({ type: "del", oldNo: o++, text: line.slice(1) }); file.removed++; }
    else if (line.startsWith(" ")) hunk.lines.push({ type: "ctx", oldNo: o++, newNo: n++, text: line.slice(1) });
    // "\ No newline at end of file" and blank trailing lines are skipped
  }
  return files;
}
