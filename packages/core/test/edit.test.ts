import { readFileSync, writeFileSync, statSync, chmodSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { applyEdits, hasPlaceholder } from "../src/tools/edit.ts";
import { editTool, readTool, writeTool } from "../src/tools/index.ts";
import { makeEnv, toolCtx, run, out } from "./helpers.ts";

const ok = (r: ReturnType<typeof applyEdits>) => { if (!r.ok) throw new Error(r.error); return r; };
const E = (o: string, n: string, all?: boolean) => ({ old_text: o, new_text: n, replace_all: all });

describe("applyEdits: exact matching", () => {
  test("replaces a unique match", () => { expect(ok(applyEdits("a b c", [E("b", "X")], "ladder")).content).toBe("a X c"); });
  test("an ambiguous match is an error that lists line numbers and changes nothing", () => {
    const r = applyEdits("x\nfoo\nx\nfoo\n", [E("foo", "bar")], "ladder");
    expect(r).toMatchObject({ ok: false }); expect((r as { error: string }).error).toMatch(/matches 2 places \(lines 2, 4\)/);
  });
  test("replace_all replaces every occurrence", () => { expect(ok(applyEdits("a a a", [E("a", "b", true)], "ladder")).content).toBe("b b b"); });
  test("multi-edit is atomic: if the second fails, the first is not applied", () => {
    const r = applyEdits("one two", [E("one", "1"), E("three", "3")], "ladder");
    expect(r.ok).toBe(false); expect((r as { error: string }).error).toMatch(/edit 2 of 2/); expect((r as { error: string }).error).toMatch(/No edits were applied/);
  });
  test("edits apply in order, so a later edit can build on an earlier one", () => { expect(ok(applyEdits("a", [E("a", "b"), E("b", "c")], "ladder")).content).toBe("c"); });
  test("empty old_text and identical old/new are refused", () => {
    expect(applyEdits("a", [E("", "x")], "ladder").ok).toBe(false); expect(applyEdits("a", [E("a", "a")], "ladder").ok).toBe(false);
  });
  test("replacement text containing $ patterns is inserted literally", () => { expect(ok(applyEdits("a", [E("a", "$& $1 $$")], "ladder")).content).toBe("$& $1 $$"); });
  test("a not-found failure shows the closest region without applying anything", () => {
    const r = applyEdits("function alpha() {\n  return 1;\n}\n", [E("function alpha( ) {\n  return 2;", "x")], "ladder");
    expect((r as { error: string }).error).toMatch(/Closest region \(line 1\)/);
  });
});

describe("applyEdits: the matching ladder", () => {
  test("trailing whitespace differences still match, exactly one window", () => {
    const r = ok(applyEdits("a  \nb\nc\n", [E("a\nb", "A\nB")], "ladder")); expect(r.content).toBe("A\nB\nc\n"); expect(r.rungs).toEqual(["trailing-space"]);
  });
  test("a uniform indentation difference matches and the replacement is re-indented", () => {
    const file = "class A {\n    run() {\n        go();\n    }\n}\n";
    const r = ok(applyEdits(file, [E("run() {\n    go();\n}", "run() {\n    go();\n    stop();\n}")], "ladder"));
    expect(r.content).toBe("class A {\n    run() {\n        go();\n        stop();\n    }\n}\n"); expect(r.rungs).toEqual(["indent-shift"]);
  });
  test("a fuzzy-looking but different line is never matched (no similarity matching)", () => {
    expect(applyEdits("const total = a + b;\n", [E("const total = a - b;", "x")], "ladder").ok).toBe(false);
  });
  test("two windows that match only after whitespace is ignored are ambiguous, not guessed", () => {
    const r = applyEdits("if (a) \n  go();\nif (a)\n  go();\n", [E("if (a)  \n  go();", "x")], "ladder");
    expect(r.ok).toBe(false); expect((r as { error: string }).error).toMatch(/several places once whitespace/);
  });
  test("the ladder is off in the strict variant", () => { expect(applyEdits("a  \nb\n", [E("a\nb", "A")], "strict").ok).toBe(false); });
  test("CRLF files are matched with LF text and keep their CRLF", () => {
    const r = ok(applyEdits("a\r\nb\r\nc\r\n", [E("a\nb", "A\nB")], "ladder")); expect(r.content).toBe("A\r\nB\r\nc\r\n");
  });
  test("a byte order mark is preserved", () => { expect(ok(applyEdits("\ufeffa b", [E("b", "c")], "ladder")).content).toBe("\ufeffa c"); });
});

describe("placeholders", () => {
  test.each(["// ... existing code ...", "# ... rest of file ...", "/* ...remaining code... */", "<!-- ... unchanged -->", "... existing implementation ..."])("rejected: %s", (p) => { expect(hasPlaceholder(p)).toBe(true); });
  test.each(["const x = 1; // see the rest below", "print('...')", "for (const a of [...items]) {}", "// more to do"])("not rejected: %s", (p) => { expect(hasPlaceholder(p)).toBe(false); });
  test("an edit whose new_text is a placeholder is refused", () => { expect(applyEdits("a\nb\n", [E("b", "// ... existing code ...")], "ladder").ok).toBe(false); });
  test("but a file that already contains the marker can be edited around it", () => { expect(applyEdits("// ... existing code ...\nb\n", [E("// ... existing code ...\nb", "// ... existing code ...\nc")], "ladder").ok).toBe(true); });
});

describe("edit tool on files", () => {
  const setup = (files: Record<string, string> = { "a.txt": "hello\nworld\n" }) => { const env = makeEnv(files); return { env, ctx: toolCtx(env) }; };
  test("refuses to edit a file that was never read", async () => {
    const { ctx } = setup(); const r = await run(editTool, { path: "a.txt", old_text: "hello", new_text: "hi" }, ctx);
    expect(r.isError).toBe(true); expect(out(r)).toMatch(/have not read/);
  });
  test("edits after a read, and a second edit works without reading again", async () => {
    const { env, ctx } = setup(); await run(readTool, { path: "a.txt" }, ctx);
    expect((await run(editTool, { path: "a.txt", old_text: "hello", new_text: "hi" }, ctx)).isError).toBe(false);
    expect((await run(editTool, { path: "a.txt", old_text: "world", new_text: "there" }, ctx)).isError).toBe(false);
    expect(readFileSync(join(env.cwd, "a.txt"), "utf8")).toBe("hi\nthere\n");
  });
  test("a file changed on disk since the read is refused so a stale edit cannot clobber it", async () => {
    const { env, ctx } = setup(); await run(readTool, { path: "a.txt" }, ctx);
    writeFileSync(join(env.cwd, "a.txt"), "changed\n");
    const r = await run(editTool, { path: "a.txt", old_text: "changed", new_text: "x" }, ctx); expect(out(r)).toMatch(/changed since you read it/);
  });
  test("a failed edit leaves the file byte-for-byte unchanged", async () => {
    const { env, ctx } = setup(); await run(readTool, { path: "a.txt" }, ctx);
    const r = await run(editTool, { path: "a.txt", edits: [{ old_text: "hello", new_text: "X" }, { old_text: "zzz", new_text: "Y" }] }, ctx);
    expect(r.isError).toBe(true); expect(readFileSync(join(env.cwd, "a.txt"), "utf8")).toBe("hello\nworld\n");
  });
  test("returns the before and after content for the trace", async () => {
    const { ctx } = setup(); await run(readTool, { path: "a.txt" }, ctx);
    const r = await run(editTool, { path: "a.txt", old_text: "hello", new_text: "hi" }, ctx);
    expect(r.fileChanges?.[0]).toMatchObject({ op: "modify", before: "hello\nworld\n", after: "hi\nworld\n" });
  });
  test("file mode is preserved and no temp files are left behind", async () => {
    const { env, ctx } = setup({ "run.sh": "echo a\n" }); chmodSync(join(env.cwd, "run.sh"), 0o755);
    await run(readTool, { path: "run.sh" }, ctx); await run(editTool, { path: "run.sh", old_text: "a", new_text: "b" }, ctx);
    expect(statSync(join(env.cwd, "run.sh")).mode & 0o777).toBe(0o755);
    expect(readdirSync(env.cwd).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
  test("an edit that breaks valid JSON is rejected and nothing is written", async () => {
    const { env, ctx } = setup({ "c.json": '{"a": 1}\n' }); await run(readTool, { path: "c.json" }, ctx);
    const r = await run(editTool, { path: "c.json", old_text: '"a": 1', new_text: '"a": ' }, ctx);
    expect(r.isError).toBe(true); expect(out(r)).toMatch(/syntax error/); expect(readFileSync(join(env.cwd, "c.json"), "utf8")).toBe('{"a": 1}\n');
  });
  test("a file that was already invalid JSON is not blocked by the gate", async () => {
    const { ctx } = setup({ "c.json": "{oops\n" }); await run(readTool, { path: "c.json" }, ctx);
    expect((await run(editTool, { path: "c.json", old_text: "oops", new_text: "still bad" }, ctx)).isError).toBe(false);
  });
  test("a Python edit that introduces a syntax error is rejected", async () => {
    const { ctx } = setup({ "m.py": "def f():\n    return 1\n" }); await run(readTool, { path: "m.py" }, ctx);
    const r = await run(editTool, { path: "m.py", old_text: "def f():", new_text: "def f(:" }, ctx);
    expect(out(r)).toMatch(/syntax error/);
  });
  test("an invalid call (neither old_text nor edits) fails schema validation", () => {
    expect(editTool.schema.safeParse({ path: "a" }).success).toBe(false);
  });
});

describe("write tool", () => {
  test("creates a file and its folders, reporting a create", async () => {
    const env = makeEnv(); const ctx = toolCtx(env);
    const r = await run(writeTool, { path: "deep/er/n.txt", content: "hi\n" }, ctx);
    expect(readFileSync(join(env.cwd, "deep/er/n.txt"), "utf8")).toBe("hi\n"); expect(r.fileChanges?.[0]?.op).toBe("create");
  });
  test("overwriting an existing file requires reading it first", async () => {
    const env = makeEnv({ "a.txt": "old" }); const ctx = toolCtx(env);
    expect((await run(writeTool, { path: "a.txt", content: "new" }, ctx)).isError).toBe(true);
    await run(readTool, { path: "a.txt" }, ctx);
    expect((await run(writeTool, { path: "a.txt", content: "new" }, ctx)).isError).toBe(false);
    expect(readFileSync(join(env.cwd, "a.txt"), "utf8")).toBe("new");
  });
  test("a write of a placeholder over a real file is refused", async () => {
    const env = makeEnv({ "a.txt": "real" }); const ctx = toolCtx(env); await run(readTool, { path: "a.txt" }, ctx);
    expect(out(await run(writeTool, { path: "a.txt", content: "// ... existing code ...\n" }, ctx))).toMatch(/placeholder/);
  });
  test("a write that would make invalid JSON is refused and nothing is written", async () => {
    const env = makeEnv(); const ctx = toolCtx(env);
    expect((await run(writeTool, { path: "x.json", content: "{" }, ctx)).isError).toBe(true);
    expect(readdirSync(env.cwd).includes("x.json")).toBe(false);
  });
});
