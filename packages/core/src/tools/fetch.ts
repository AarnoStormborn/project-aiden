// web_fetch. Changes nothing locally and still needs a gate: a URL is opaque and its query can carry data
// out (v1 lesson). The resolved address is checked on every connection, not just the hostname.
import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import net from "node:net";
import { z } from "zod";
import { fail, text, type HttpGet, type ToolDef, type ToolOutput } from "./types.ts";

export const MAX_BYTES = 2 * 1024 * 1024; // reads stop at 2 MB and say so
const MAX_TEXT = 30_000; // chars shown to the model per fetch; the rest is paged by `offset`

/** Loopback, link-local, private, reserved, multicast and the cloud metadata address. */
export function isBlockedAddress(ip: string): boolean {
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l === "::1" || l === "::" || l.startsWith("fe80") || l.startsWith("fc") || l.startsWith("fd") || l.startsWith("ff")) return true;
    const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(l); // IPv4-mapped
    return m ? isBlockedAddress(m[1]!) : false;
  }
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true; // unparseable: refuse
  const [a, b] = p as [number, number, number, number];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    || (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
}

/** Default HTTP client. The address check runs inside `lookup`, so the address that passes is the one dialed. */
export const guardedGet: HttpGet = (url, { signal, maxBytes }) => new Promise((resolve, reject) => {
  if (!/^https?:$/.test(url.protocol)) return reject(new Error(`only http and https are allowed, not ${url.protocol}`));
  const mod = url.protocol === "https:" ? https : http;
  // IP literals skip `lookup` entirely, so they are checked here (an SSRF hole otherwise).
  const literal = url.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(literal) && isBlockedAddress(literal)) return reject(new Error(`refused: ${literal} is a private or local address`));
  const lookup: net.LookupFunction = (host, opts, cb) => {
    const wantAll = (opts as { all?: boolean }).all === true;
    dns.lookup(host, { ...(opts as object), all: true }, (err, addrs) => {
      const fail = (e: Error) => (cb as (e: Error) => void)(e);
      if (err) return fail(err);
      const list = addrs as unknown as dns.LookupAddress[];
      const bad = list.find((x) => isBlockedAddress(x.address));
      // One bad answer refuses the whole name: a mixed answer is how rebinding tricks slip a private address in.
      if (bad) return fail(new Error(`refused: ${host} resolves to ${bad.address}, a private or local address`));
      if (wantAll) return (cb as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
      const first = list[0]!;
      (cb as unknown as (e: null, a: string, f: number) => void)(null, first.address, first.family);
    });
  };
  const req = mod.request(url, { method: "GET", lookup, signal, headers: { "user-agent": "aiden/0 (+local agent)", accept: "text/*,application/json,application/xml;q=0.9,*/*;q=0.1" }, timeout: 30_000 }, (res) => {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(res.headers)) headers[k] = Array.isArray(v) ? v.join(", ") : String(v ?? "");
    const ct = headers["content-type"] ?? "";
    if (!isTextType(ct) && ct) { res.destroy(); return resolve({ status: res.statusCode ?? 0, headers, body: "", truncated: false, finalUrl: url.href }); }
    const chunks: Buffer[] = []; let n = 0, truncated = false;
    res.on("data", (c: Buffer) => { if (truncated) return; n += c.length; chunks.push(c); if (n >= maxBytes) { truncated = true; res.destroy(); } });
    const end = () => resolve({ status: res.statusCode ?? 0, headers, body: Buffer.concat(chunks).subarray(0, maxBytes).toString("utf8"), truncated, finalUrl: url.href });
    res.on("end", end); res.on("close", end);
  });
  req.on("error", reject); req.on("timeout", () => req.destroy(new Error("timed out after 30s")));
  req.end();
});

export const isTextType = (ct: string) => /^(text\/|application\/(json|xml|javascript|x-ndjson|yaml)|.*\+(json|xml))/i.test(ct.trim());

export function htmlToText(html: string): string {
  let s = html.replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ");
  s = s.replace(/<a\s[^>]*href=["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, h: string, t: string) => `${t.replace(/<[^>]+>/g, "")} (${h})`);
  s = s.replace(/<\/(p|div|h[1-6]|li|tr|section|article|br)\s*>|<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "");
  const ent: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };
  s = s.replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (m) => ent[m] ?? m);
  return s.split("\n").map((l) => l.replace(/[ \t]+/g, " ").trim()).filter((l, i, a) => l || (a[i - 1] ?? "")).join("\n").trim();
}

const args = z.object({ url: z.string(), offset: z.number().int().min(0).optional() });
export const fetchTool: ToolDef<z.infer<typeof args>> = {
  name: "web_fetch", schema: args, effect: "network", readOnly: false,
  description: "Fetch a web page or text resource and return its text. Refuses private and local addresses. Text content types only; reads stop at 2 MB. Long pages are paged with offset.",
  access: (a) => { const u = safeUrl(a.url); return { reads: [], writes: [], fetch: { url: a.url, host: u?.hostname ?? "invalid" } }; },
  summary: (a) => `fetch ${a.url}`,
  async run(a, ctx): Promise<ToolOutput> {
    let url = safeUrl(a.url);
    if (!url) return fail(`Not a valid http or https URL: ${a.url}`);
    let cached = ctx.fetchCache.get(url.href);
    let note = "";
    if (cached === undefined) {
      try {
        for (let hop = 0; ; hop++) {
          if (hop > 5) return fail("Too many redirects.");
          const r = await ctx.httpGet(url, { signal: ctx.signal, maxBytes: MAX_BYTES });
          if (r.status >= 300 && r.status < 400 && r.headers["location"]) { url = new URL(r.headers["location"], url); if (!/^https?:$/.test(url.protocol)) return fail(`Redirect to ${url.protocol} refused.`); continue; }
          if (r.status >= 400) return fail(`HTTP ${r.status} from ${url.href}`);
          const ct = r.headers["content-type"] ?? "";
          if (ct && !isTextType(ct)) return fail(`Not a text content type (${ct}); only text is fetched.`);
          cached = /html/i.test(ct) || /^\s*<(!doctype|html)/i.test(r.body) ? htmlToText(r.body) : r.body;
          if (r.truncated) note = `\n[stopped reading at ${MAX_BYTES} bytes; the page is longer]`;
          ctx.fetchCache.set(a.url, cached + note);
          cached = cached + note; break;
        }
      } catch (e) { return fail(`Fetch failed: ${(e as Error).message}`); }
    }
    const start = a.offset ?? 0;
    const slice = cached.slice(start, start + MAX_TEXT);
    const more = start + MAX_TEXT < cached.length;
    return { ...text(slice + (more ? `\n[showing characters ${start}-${start + slice.length} of ${cached.length}; pass offset=${start + MAX_TEXT} to continue]` : "")), truncated: more, fullText: cached };
  },
};
function safeUrl(s: string): URL | undefined { try { const u = new URL(s); return /^https?:$/.test(u.protocol) ? u : undefined; } catch { return undefined; } }
