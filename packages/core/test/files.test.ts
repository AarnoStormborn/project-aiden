import { imageSize } from "../src/tools/files.ts";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { globTool, grepTool, readTool } from "../src/tools/index.ts";
import { makeEnv, toolCtx, run, out } from "./helpers.ts";

const big = Array.from({ length: 5000 }, (_, i) => `line ${i + 1}`).join("\n");
const env = makeEnv({ "a.txt": "one\ntwo\nthree\n", "src/x.ts": "export const a = 1;\n// TODO fix\n", "src/y.ts": "const b = 2;\n", "big.txt": big, "node_modules/p/i.js": "TODO hidden\n", "empty.txt": "", "crlf.txt": "a\r\nb\r\n" });
writeFileSync(join(env.cwd, "bin.dat"), Buffer.from([0, 1, 2, 3, 0, 0]));
writeFileSync(join(env.cwd, "pic.png"), Buffer.from("89504e470d0a1a0a", "hex"));
const ctx = toolCtx(env);

describe("read", () => {
  test("returns numbered lines", async () => { expect(out(await run(readTool, { path: "a.txt" }, ctx))).toBe("     1\tone\n     2\ttwo\n     3\tthree"); });
  test("a missing file is an error result, not an exception", async () => {
    const r = await run(readTool, { path: "nope.txt" }, ctx); expect(r.isError).toBe(true); expect(out(r)).toMatch(/No such file/);
  });
  test("a long file is paged and the reply names the next offset", async () => {
    const r = await run(readTool, { path: "big.txt" }, ctx);
    expect(r.truncated).toBe(true); expect(out(r)).toMatch(/showing lines 1-2000 of 5000; pass offset=2001/);
    const r2 = await run(readTool, { path: "big.txt", offset: 4999 }, ctx);
    expect(out(r2)).toContain("  4999\tline 4999"); expect(out(r2)).not.toMatch(/pass offset/);
  });
  test("offset and limit select a window", async () => { expect(out(await run(readTool, { path: "a.txt", offset: 2, limit: 1 }, ctx))).toMatch(/^ {5}2\ttwo\n\[showing lines 2-2 of 3/); });
  test("an offset past the end says how long the file is", async () => { expect(out(await run(readTool, { path: "a.txt", offset: 99 }, ctx))).toMatch(/past the end \(3 lines\)/); });
  test("binary files are refused with their size", async () => { expect(out(await run(readTool, { path: "bin.dat" }, ctx))).toMatch(/looks binary/); });
  test("a directory is refused with a hint", async () => { expect(out(await run(readTool, { path: "src" }, ctx))).toMatch(/directory/); });
  test("an empty file is reported as empty, not as nothing", async () => { expect(out(await run(readTool, { path: "empty.txt" }, ctx))).toBe("(empty file)"); });
  test("an image comes back as image content", async () => {
    const r = await run(readTool, { path: "pic.png" }, ctx);
    expect(r.content[1]).toMatchObject({ type: "image", mimeType: "image/png" });
    expect(r.content[0]).toMatchObject({ type: "text", text: expect.stringMatching(/^Image .*pic\.png \(/) }); // named, so parallel reads cannot be confused
  });
  test("an image over 3000 px on a side is refused with a way forward, not sent (the provider would reject the whole request)", async () => {
    const png = (w: number, h: number) => { const b = Buffer.alloc(40); b.writeUInt32BE(0x89504e47, 0); b.writeUInt32BE(0x0d0a1a0a, 4); b.writeUInt32BE(13, 8); b.write("IHDR", 12, "latin1"); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };
    writeFileSync(join(env.cwd, "big.png"), png(4000, 800)); writeFileSync(join(env.cwd, "ok.png"), png(2999, 3000));
    const big = await run(readTool, { path: "big.png" }, ctx); expect(big.isError).toBe(true); expect(out(big)).toMatch(/4000x800.*limit is 3000.*Shrink a copy/);
    const okr = await run(readTool, { path: "ok.png" }, ctx); expect(okr.content[1]).toMatchObject({ type: "image" }); expect(okr.content[0]).toMatchObject({ text: expect.stringContaining("2999x3000") });
  });
  test("image sizes are read from PNG, GIF, JPEG and WebP headers", () => {
    const gif = Buffer.alloc(16); gif.write("GIF89a", 0, "latin1"); gif.writeUInt16LE(640, 6); gif.writeUInt16LE(480, 8);
    expect(imageSize(gif)).toEqual({ w: 640, h: 480 });
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x03, 0x20, 0x04, 0xb0, 0x01, 0x00, 0x00, 0x00]);
    expect(imageSize(jpg)).toEqual({ w: 1200, h: 800 });
    const webp = Buffer.alloc(32); webp.write("RIFF", 0, "latin1"); webp.write("WEBP", 8, "latin1"); webp.write("VP8X", 12, "latin1"); webp.writeUIntLE(1999, 24, 3); webp.writeUIntLE(1099, 27, 3);
    expect(imageSize(webp)).toEqual({ w: 2000, h: 1100 });
    expect(imageSize(Buffer.from("not an image"))).toBeUndefined();
  });
  test("reading records the content hash that edit later checks", async () => {
    const c = toolCtx(env); await run(readTool, { path: "a.txt" }, c); expect(c.seen.size).toBe(1);
  });
  test("a very long line is cut with a marker", async () => {
    writeFileSync(join(env.cwd, "long.txt"), "x".repeat(5000));
    expect(out(await run(readTool, { path: "long.txt" }, ctx))).toMatch(/line cut at 2000 chars/);
  });
});

describe("glob", () => {
  test("matches ** patterns and skips node_modules", async () => {
    expect(out(await run(globTool, { pattern: "**/*.ts" }, ctx)).split("\n").sort()).toEqual(["src/x.ts", "src/y.ts"]);
    expect(out(await run(globTool, { pattern: "**/*.js" }, ctx))).toMatch(/No files match/);
  });
  test("braces and ? work", async () => { expect(out(await run(globTool, { pattern: "src/{x,y}.ts" }, ctx)).split("\n").sort()).toEqual(["src/x.ts", "src/y.ts"]); });
  test("a result list over the cap says it stopped", async () => {
    const e2 = makeEnv({}); mkdirSync(join(e2.cwd, "many"));
    for (let i = 0; i < 350; i++) writeFileSync(join(e2.cwd, "many", `f${i}.txt`), "");
    const r = await run(globTool, { pattern: "many/*.txt" }, toolCtx(e2));
    expect(r.truncated).toBe(true); expect(out(r)).toMatch(/stopped at 300 results/);
  });
});

describe("grep", () => {
  test("finds matches with file and line, skipping node_modules", async () => {
    expect(out(await run(grepTool, { pattern: "TODO" }, ctx))).toBe("src/x.ts:2:// TODO fix");
  });
  test("glob filter, ignoreCase and context", async () => {
    expect(out(await run(grepTool, { pattern: "todo", ignoreCase: true, glob: "*.ts", context: 1 }, ctx))).toBe("src/x.ts-1-export const a = 1;\nsrc/x.ts:2:// TODO fix\n--");
  });
  test("an invalid regex is an error the model can fix", async () => { const r = await run(grepTool, { pattern: "(" }, ctx); expect(r.isError).toBe(true); expect(out(r)).toMatch(/Invalid regular expression/); });
  test("no match says so, naming the pattern", async () => { expect(out(await run(grepTool, { pattern: "zzzz" }, ctx))).toBe("No matches for zzzz"); });
  test("hitting the match cap is stated, never silent", async () => {
    const e2 = makeEnv({ "m.txt": Array.from({ length: 500 }, () => "hit").join("\n") });
    const r = await run(grepTool, { pattern: "hit" }, toolCtx(e2));
    expect(r.truncated).toBe(true); expect(out(r)).toMatch(/stopped at 200 matches/);
  });
  test("binary files are skipped", async () => { expect(out(await run(grepTool, { pattern: ".*", glob: "bin.dat" }, ctx))).toMatch(/No matches/); });
});
