import { chmodSync, existsSync, readFileSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { BlobStore, TraceWriter, readRecords, findSessionFile } from "../src/store.ts";
import { projectIdFor } from "../src/projects.ts";
import { Redactor } from "../src/redact.ts";
import { makeEnv, tmp, assertOutsideHome } from "./helpers.ts";
import { homedir } from "node:os";

describe("blob store", () => {
  test("identical content is stored once under its sha256", () => {
    const b = new BlobStore(join(tmp(), "blobs"));
    const h1 = b.put("hello"), h2 = b.put("hello");
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(b.getText(h1)).toBe("hello");
  });
  test("a blob round-trips arbitrary bytes", () => {
    const b = new BlobStore(join(tmp(), "blobs"));
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect([...b.get(b.put(bytes))]).toEqual([...bytes]);
  });
  test("a hash that is not 64 hex characters is refused, so a path cannot be smuggled in", () => {
    const b = new BlobStore(join(tmp(), "blobs"));
    expect(() => b.get("../../etc/passwd")).toThrow(/not a blob hash/);
  });
  test("blobs are compressed on disk", () => {
    const root = join(tmp(), "blobs"); const b = new BlobStore(root);
    const h = b.put("a".repeat(100_000));
    expect(statSync(join(root, h.slice(0, 2), h)).size).toBeLessThan(1000);
  });
});

describe("trace writer", () => {
  const mk = (env = makeEnv()) => ({ env, w: new TraceWriter({ dataDir: env.dataDir, projectId: "p1", sessionId: "s1" }) });
  test("seq runs 0,1,2 without gaps and every line is valid JSON", () => {
    const { w } = mk();
    for (let i = 0; i < 5; i++) w.append("notice", { text: String(i), why: "t" });
    const recs = readRecords(w.file);
    expect(recs.map((r) => r.seq)).toEqual([0, 1, 2, 3, 4]);
  });
  test("files are 0600 and folders 0700 (owner only)", () => {
    const { w, env } = mk();
    w.append("notice", { text: "x", why: "t" });
    expect(statSync(w.file).mode & 0o777).toBe(0o600);
    expect(statSync(join(env.dataDir, "sessions", "p1")).mode & 0o777).toBe(0o700);
  });
  test("a torn last line from a killed writer is skipped and reported, not thrown", () => {
    const { w } = mk();
    w.append("notice", { text: "ok", why: "t" });
    appendFileSync(w.file, '{"v":1,"seq":1,"id":"x","ts":"2026-01-01T00:00:0');
    const torn: string[] = [];
    const recs = readRecords(w.file, (l) => torn.push(l));
    expect(recs).toHaveLength(1);
    expect(torn).toHaveLength(1);
  });
  test("corruption in the middle of a file is an error, not silently skipped", () => {
    const { w } = mk();
    for (let i = 0; i < 4; i++) w.append("notice", { text: String(i), why: "t" });
    const lines = readFileSync(w.file, "utf8").split("\n");
    lines[1] = "{not json"; writeFileSync(w.file, lines.join("\n"));
    expect(() => readRecords(w.file)).toThrow(/corrupt trace line 2/);
  });
  test("reopening a session continues the seq numbering instead of restarting it", () => {
    const { w, env } = mk();
    w.append("notice", { text: "a", why: "t" }); w.append("notice", { text: "b", why: "t" });
    const again = new TraceWriter({ dataDir: env.dataDir, projectId: "p1", sessionId: "s1" });
    expect(again.file).toBe(w.file);
    again.append("notice", { text: "c", why: "t" });
    expect(readRecords(w.file).map((r) => r.seq)).toEqual([0, 1, 2]);
  });
  test("a secret in a record and in a blob never reaches the disk", () => {
    const { w, env } = mk();
    const key = "sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUV";
    const h = w.blob(`token is ${key}`);
    w.append("notice", { text: `use ${key}`, why: "t" });
    expect(readFileSync(w.file, "utf8")).not.toContain(key);
    expect(w.blobs.getText(h)).not.toContain(key);
    expect(readRecords(w.file)[0]!.redactions?.[0]?.kind).toBe("anthropic-key");
    void env;
  });
  test("findSessionFile locates a session by id across projects", () => {
    const { w, env } = mk();
    expect(findSessionFile(env.dataDir, "s1")).toBe(w.file);
    expect(findSessionFile(env.dataDir, "nope")).toBeUndefined();
  });
});

describe("projects", () => {
  test("a folder keeps the same id and two folders with similar names get different ids", () => {
    const env = makeEnv();
    const a = projectIdFor(env.dataDir, env.cwd), b = projectIdFor(env.dataDir, env.cwd);
    expect(a).toBe(b);
    const other = tmp();
    expect(projectIdFor(env.dataDir, other)).not.toBe(a);
  });
});

describe("test isolation (hard rule 5)", () => {
  test("test folders are outside the real home", () => {
    const env = makeEnv(); assertOutsideHome(env.dataDir);
    expect(() => assertOutsideHome(homedir())).toThrow(/inside the real home/);
  });
});

describe("redactor", () => {
  test("known key shapes are replaced and each is reported with its kind", () => {
    const r = new Redactor({}, []);
    const out = r.value({ a: "x AKIAABCDEFGHIJKLMNOP y", b: ["ghp_" + "a".repeat(36)], c: "Bearer abcdefghijklmnopqrstuvwxyz0123" });
    const s = JSON.stringify(out.value);
    expect(s).not.toMatch(/AKIA|ghp_a|abcdefghijklmnopqrstuvwxyz0123/);
    expect(out.redactions.map((x) => x.kind).sort()).toEqual(["aws-access-key", "bearer", "github-token"]);
  });
  test("the exact value of a secret environment variable is redacted wherever it appears", () => {
    const r = new Redactor({ MY_API_KEY: "correct-horse-battery-staple" });
    expect(r.text("run with correct-horse-battery-staple now").text).toBe("run with [REDACTED:env-secret] now");
  });
  test("short env values are not redacted, so ordinary words survive", () => {
    const r = new Redactor({ MY_TOKEN: "abc" });
    expect(r.text("abc def").text).toBe("abc def");
  });
  test("a private key block is removed whole", () => {
    const r = new Redactor({});
    const t = r.text("a\n-----BEGIN RSA PRIVATE KEY-----\nMIIB\n-----END RSA PRIVATE KEY-----\nb").text;
    expect(t).toBe("a\n[REDACTED:private-key]\nb");
  });
  test("non-secret text passes through unchanged", () => {
    const r = new Redactor({});
    expect(r.text("function sk() { return 1 }").text).toBe("function sk() { return 1 }");
  });
});
void chmodSync; void existsSync;
