// read / grep / glob. All paths resolve against the shell's working directory.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, lstatSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { z } from "zod";
import { canonical } from "../permissions.ts";
import { fail, text, type ToolDef, type ToolContext } from "./types.ts";

export const sha = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
const IMAGE: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
// Found in the first real benchmark run: a request with several large images is refused (HTTP 400) when a side
// exceeds 3000 px ("many-image requests"), which killed the whole session. Refusing here is a recoverable tool error.
const MAX_IMAGE_SIDE = 3000;
/** Width and height from the file header; undefined if the format is not recognised. */
export function imageSize(b: Buffer): { w: number; h: number } | undefined {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  if (b.length > 10 && b.toString("latin1", 0, 3) === "GIF") return { w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
  if (b.length > 30 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") {
    const k = b.toString("latin1", 12, 16);
    if (k === "VP8 ") return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
    if (k === "VP8L") { const v = b.readUInt32LE(21); return { w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1 }; }
    if (k === "VP8X") return { w: b.readUIntLE(24, 3) + 1, h: b.readUIntLE(27, 3) + 1 };
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1]!;
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return undefined;
}
const MAX_IMAGE = 5 * 1024 * 1024; // provider image limits are about 5 MB; larger is refused with a message
const MAX_READ_LINES = 2000; // default window; a longer file is paged by offset, and the reply says so
const MAX_LINE = 2000;
const SKIP_DIRS = new Set([".git", "node_modules", ".venv", "__pycache__", ".mypy_cache", ".pytest_cache", "dist", ".next", "target"]);

export const abs = (p: string, ctx: ToolContext) => canonical(p, ctx.shell.cwd);

// ------------------------------------------------------------------ read
const readArgs = z.object({ path: z.string(), offset: z.number().int().min(1).optional(), limit: z.number().int().min(1).optional() });
export const readTool: ToolDef<z.infer<typeof readArgs>> = {
  name: "read", schema: readArgs, effect: "read", readOnly: true,
  description: "Read a text file (or an image). Returns numbered lines. Long files are paged: pass offset (1-based line) and limit.",
  access: (a, ctx) => ({ reads: [abs(a.path, ctx)], writes: [] }),
  summary: (a) => `read ${a.path}`,
  async run(a, ctx) {
    const p = abs(a.path, ctx);
    if (!existsSync(p)) return fail(`No such file: ${a.path}`);
    const st = statSync(p);
    if (st.isDirectory()) return fail(`${a.path} is a directory. Use glob to list files.`);
    const img = IMAGE[extname(p).toLowerCase()];
    if (img) {
      if (st.size > MAX_IMAGE) return fail(`Image is ${st.size} bytes; the limit is ${MAX_IMAGE}.`);
      const buf = readFileSync(p), dim = imageSize(buf);
      if (dim && Math.max(dim.w, dim.h) > MAX_IMAGE_SIDE) return fail(`Image is ${dim.w}x${dim.h} pixels; the limit is ${MAX_IMAGE_SIDE} on each side. Shrink a copy first (for example: sips -Z 2000 in.png --out /tmp/small.png, or convert in.png -resize 2000x2000 /tmp/small.png) and read that.`);
      // The label matters: parallel reads return images with no names, and in the first real run the model
      // re-read three images it already had to "confirm the mapping" (about 16k extra input tokens in one task).
      const label = `Image ${p}${dim ? ` (${dim.w}x${dim.h}` : " ("}, ${Math.round(buf.length / 1024)} KB):`;
      return { content: [{ type: "text", text: label }, { type: "image", data: buf.toString("base64"), mimeType: img }], isError: false };
    }
    const buf = readFileSync(p);
    if (buf.subarray(0, 8000).includes(0)) return fail(`${a.path} looks binary (${st.size} bytes); not read.`);
    const raw = buf.toString("utf8");
    ctx.seen.set(p, { hash: sha(raw) });
    const lines = raw.split("\n");
    if (lines.at(-1) === "") lines.pop();
    const start = (a.offset ?? 1) - 1, limit = a.limit ?? MAX_READ_LINES;
    if (start >= lines.length && lines.length > 0) return fail(`offset ${a.offset} is past the end (${lines.length} lines).`);
    const slice = lines.slice(start, start + limit);
    const body = slice.map((l, i) => `${String(start + i + 1).padStart(6)}\t${l.length > MAX_LINE ? l.slice(0, MAX_LINE) + ` …[line cut at ${MAX_LINE} chars]` : l}`).join("\n");
    const more = start + slice.length < lines.length;
    const tail = more ? `\n[showing lines ${start + 1}-${start + slice.length} of ${lines.length}; pass offset=${start + slice.length + 1} to continue]` : "";
    return { ...text(slice.length ? body + tail : "(empty file)"), truncated: more };
  },
};

// ------------------------------------------------------------------ walking
export function* walk(root: string, max = 20000): Generator<string> {
  let n = 0;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    let ents; try { ents = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    ents.sort((a, b) => (a.name < b.name ? 1 : -1)); // reversed so the stack pops in order
    for (const e of ents) {
      const full = join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) stack.push(full); }
      else if (e.isFile()) { if (n++ >= max) return; yield full; }
    }
  }
}

function globToRegex(g: string): RegExp {
  let r = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i]!;
    if (c === "*") { if (g[i + 1] === "*") { i++; if (g[i + 1] === "/") { i++; r += "(?:.*/)?"; } else r += ".*"; } else r += "[^/]*"; }
    else if (c === "?") r += "[^/]";
    else if (c === "{") { const j = g.indexOf("}", i); if (j < 0) r += "\\{"; else { r += "(?:" + g.slice(i + 1, j).split(",").map((s) => s.replace(/[.+^$()|[\]\\]/g, "\\$&")).join("|") + ")"; i = j; } }
    else r += /[.+^$()|[\]\\]/.test(c) ? "\\" + c : c;
  }
  return new RegExp("^" + r + "$");
}

// ------------------------------------------------------------------ glob
const globArgs = z.object({ pattern: z.string(), path: z.string().optional() });
const MAX_RESULTS = 300; // keeps one listing under about 10k tokens; a hit on the cap is reported
export const globTool: ToolDef<z.infer<typeof globArgs>> = {
  name: "glob", schema: globArgs, effect: "read", readOnly: true,
  description: "List files matching a glob pattern such as src/**/*.ts. Skips .git, node_modules and similar folders.",
  access: (a, ctx) => ({ reads: [abs(a.path ?? ".", ctx)], writes: [] }),
  summary: (a) => `glob ${a.pattern}`,
  async run(a, ctx) {
    const root = abs(a.path ?? ".", ctx);
    if (!existsSync(root)) return fail(`No such folder: ${a.path}`);
    const re = globToRegex(a.pattern.replace(/^\.\//, ""));
    const hits: string[] = [];
    let capped = false;
    for (const f of walk(root)) {
      if (re.test(relative(root, f))) { if (hits.length >= MAX_RESULTS) { capped = true; break; } hits.push(relative(root, f)); }
    }
    if (!hits.length) return text(`No files match ${a.pattern}`);
    return { ...text(hits.join("\n") + (capped ? `\n[stopped at ${MAX_RESULTS} results; narrow the pattern]` : "")), truncated: capped };
  },
};

// ------------------------------------------------------------------ grep
const grepArgs = z.object({
  pattern: z.string(), path: z.string().optional(), glob: z.string().optional(),
  ignoreCase: z.boolean().optional(), context: z.number().int().min(0).max(10).optional(),
});
const MAX_MATCHES = 200, MAX_FILE_BYTES = 2 * 1024 * 1024;
export const grepTool: ToolDef<z.infer<typeof grepArgs>> = {
  name: "grep", schema: grepArgs, effect: "read", readOnly: true,
  description: "Search file contents with a JavaScript regular expression. Returns file:line:text. Optional glob filters files; context adds surrounding lines.",
  access: (a, ctx) => ({ reads: [abs(a.path ?? ".", ctx)], writes: [] }),
  summary: (a) => `grep ${a.pattern}`,
  async run(a, ctx) {
    let re: RegExp;
    try { re = new RegExp(a.pattern, a.ignoreCase ? "i" : ""); } catch (e) { return fail(`Invalid regular expression: ${(e as Error).message}`); }
    const root = abs(a.path ?? ".", ctx);
    if (!existsSync(root)) return fail(`No such path: ${a.path}`);
    const gre = a.glob ? globToRegex(a.glob) : undefined;
    const files = lstatSync(root).isFile() ? [root] : walk(root);
    const out: string[] = []; let matches = 0, capped = false, skipped = 0;
    for (const f of files) {
      const rel = relative(root, f) || f;
      if (gre && !gre.test(rel) && !gre.test(f.split("/").at(-1)!)) continue;
      let st; try { st = statSync(f); } catch { continue; }
      if (st.size > MAX_FILE_BYTES) { skipped++; continue; }
      const buf = readFileSync(f);
      if (buf.subarray(0, 4000).includes(0)) continue;
      const lines = buf.toString("utf8").split("\n");
      if (lines.at(-1) === "") lines.pop();
      for (let i = 0; i < lines.length; i++) {
        if (!re.test(lines[i]!)) continue;
        if (matches++ >= MAX_MATCHES) { capped = true; break; }
        const c = a.context ?? 0;
        for (let j = Math.max(0, i - c); j <= Math.min(lines.length - 1, i + c); j++) out.push(`${rel}${j === i ? ":" : "-"}${j + 1}${j === i ? ":" : "-"}${lines[j]!.slice(0, 500)}`);
        if (c) out.push("--");
      }
      if (capped) break;
    }
    const notes = [capped ? `[stopped at ${MAX_MATCHES} matches; narrow the pattern or path]` : "", skipped ? `[${skipped} files over ${MAX_FILE_BYTES} bytes skipped]` : ""].filter(Boolean);
    if (!out.length) return text(`No matches for ${a.pattern}` + (notes.length ? "\n" + notes.join("\n") : ""));
    return { ...text(out.join("\n") + (notes.length ? "\n" + notes.join("\n") : "")), truncated: capped || skipped > 0 };
  },
};
