import http from "node:http";
import { describe, expect, test } from "vitest";
import { fetchTool, guardedGet, htmlToText, isBlockedAddress } from "../src/index.ts";
import type { HttpGet } from "../src/index.ts";
import { makeEnv, toolCtx, run, out } from "./helpers.ts";

describe("address check", () => {
  test.each(["127.0.0.1", "127.8.8.8", "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "0.0.0.0", "100.64.0.1", "224.0.0.1", "255.255.255.255", "::1", "fe80::1", "fc00::1", "fd12::1", "::ffff:127.0.0.1", "::", "garbage"])("blocked: %s", (ip) => { expect(isBlockedAddress(ip)).toBe(true); });
  test.each(["8.8.8.8", "93.184.216.34", "172.32.0.1", "172.15.0.1", "2606:2800:220:1:248:1893:25c8:1946"])("allowed: %s", (ip) => { expect(isBlockedAddress(ip)).toBe(false); });
});

describe("guarded client", () => {
  test("a name that resolves to loopback is refused before any request is sent", async () => {
    let hit = false; const srv = http.createServer((_q, r) => { hit = true; r.end("secret"); });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;
    try {
      await expect(guardedGet(new URL(`http://localhost:${port}/`), { signal: new AbortController().signal, maxBytes: 1000 })).rejects.toThrow(/private or local address/);
      await expect(guardedGet(new URL(`http://127.0.0.1:${port}/`), { signal: new AbortController().signal, maxBytes: 1000 })).rejects.toThrow(/private or local address/);
      expect(hit).toBe(false);
    } finally { srv.close(); }
  });
  test("only http and https are accepted", async () => {
    await expect(guardedGet(new URL("file:///etc/passwd"), { signal: new AbortController().signal, maxBytes: 10 })).rejects.toThrow(/only http/);
  });
});

const fake = (pages: Record<string, { status?: number; ct?: string; body?: string; loc?: string; truncated?: boolean }>): HttpGet & { calls: string[] } => {
  const calls: string[] = [];
  const f = (async (u: URL) => {
    calls.push(u.href); const p = pages[u.href];
    if (!p) return { status: 404, headers: {}, body: "", truncated: false, finalUrl: u.href };
    return { status: p.status ?? 200, headers: { "content-type": p.ct ?? "text/html", ...(p.loc ? { location: p.loc } : {}) }, body: p.body ?? "", truncated: p.truncated ?? false, finalUrl: u.href };
  }) as unknown as HttpGet & { calls: string[] }; f.calls = calls; return f;
};

describe("web_fetch tool", () => {
  const env = makeEnv();
  test("HTML becomes readable text: scripts and tags dropped, links kept", async () => {
    const g = fake({ "https://x.test/": { body: "<html><head><title>t</title><script>evil()</script></head><body><h1>Hi</h1><p>See <a href='/doc'>the docs</a> &amp; more</p></body></html>" } });
    const r = await run(fetchTool, { url: "https://x.test/" }, toolCtx(env, { httpGet: g }));
    expect(out(r)).toContain("Hi"); expect(out(r)).toContain("the docs (/doc) & more"); expect(out(r)).not.toContain("evil");
  });
  test("a repeated fetch of the same page is served from the session cache", async () => {
    const g = fake({ "https://x.test/": { body: "hello" } }); const c = toolCtx(env, { httpGet: g });
    await run(fetchTool, { url: "https://x.test/" }, c); await run(fetchTool, { url: "https://x.test/" }, c);
    expect(g.calls).toHaveLength(1);
  });
  test("redirects are followed, each hop through the same guarded client, up to a limit", async () => {
    const g = fake({ "https://x.test/a": { status: 302, loc: "https://x.test/b" }, "https://x.test/b": { body: "done", ct: "text/plain" } });
    expect(out(await run(fetchTool, { url: "https://x.test/a" }, toolCtx(env, { httpGet: g })))).toBe("done"); expect(g.calls).toEqual(["https://x.test/a", "https://x.test/b"]);
    const loop = fake({ "https://x.test/l": { status: 302, loc: "https://x.test/l" } });
    expect(out(await run(fetchTool, { url: "https://x.test/l" }, toolCtx(env, { httpGet: loop })))).toMatch(/Too many redirects/);
  });
  test("a redirect to a non-http scheme is refused", async () => {
    const g = fake({ "https://x.test/a": { status: 302, loc: "file:///etc/passwd" } });
    expect(out(await run(fetchTool, { url: "https://x.test/a" }, toolCtx(env, { httpGet: g })))).toMatch(/refused/);
  });
  test("non-text content types are refused", async () => {
    const g = fake({ "https://x.test/i": { ct: "image/png", body: "x" } });
    expect((await run(fetchTool, { url: "https://x.test/i" }, toolCtx(env, { httpGet: g }))).isError).toBe(true);
  });
  test("an HTTP error status is reported with the URL", async () => { expect(out(await run(fetchTool, { url: "https://x.test/missing" }, toolCtx(env, { httpGet: fake({}) })))).toMatch(/HTTP 404/); });
  test("a body that hit the 2 MB read cap says so", async () => {
    const g = fake({ "https://x.test/big": { ct: "text/plain", body: "x".repeat(100), truncated: true } });
    expect(out(await run(fetchTool, { url: "https://x.test/big" }, toolCtx(env, { httpGet: g })))).toMatch(/stopped reading at 2097152 bytes/);
  });
  test("a long page is paged by offset", async () => {
    const g = fake({ "https://x.test/long": { ct: "text/plain", body: "y".repeat(70_000) } });
    const r = await run(fetchTool, { url: "https://x.test/long" }, toolCtx(env, { httpGet: g })); expect(r.truncated).toBe(true); expect(out(r)).toMatch(/pass offset=30000/);
  });
  test("an invalid or non-http URL is an error result", async () => {
    expect((await run(fetchTool, { url: "ftp://x" }, toolCtx(env, { httpGet: fake({}) }))).isError).toBe(true);
    expect((await run(fetchTool, { url: "not a url" }, toolCtx(env, { httpGet: fake({}) }))).isError).toBe(true);
  });
  test("htmlToText drops comments, styles and collapses blank runs", () => {
    expect(htmlToText("<style>a{}</style><!-- c --><p>a</p><p></p><p></p><p>b</p>")).toBe("a\n\nb");
  });
});
