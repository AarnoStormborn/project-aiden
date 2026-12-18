// Irreversible secret redaction applied before anything is written (spec 02 §7).
// The patterns are a floor, not a guarantee: known key shapes plus the exact values of secret-looking
// environment variables of this process. Unknown secret shapes can still reach disk; that limit is
// documented rather than hidden.
export interface Redaction { path: string; kind: string }

const PATTERNS: [string, RegExp][] = [
  ["anthropic-key", /sk-ant-[A-Za-z0-9_-]{8,}/g],
  ["openai-key", /sk-(?:proj-)?[A-Za-z0-9_-]{20,}/g],
  ["aws-access-key", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ["github-token", /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g],
  ["private-key", /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g],
  ["bearer", /\b[Bb]earer\s+[A-Za-z0-9._~+/-]{20,}=*/g],
];
const SECRET_ENV = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)/i;

export class Redactor {
  private values: string[];
  constructor(env: Record<string, string | undefined> = process.env, extra: string[] = []) {
    // Short values would redact ordinary words, so only values of 12+ characters count.
    const vals = Object.entries(env).filter(([k, v]) => SECRET_ENV.test(k) && v && v.length >= 12).map(([, v]) => v!);
    this.values = [...new Set([...vals, ...extra.filter((v) => v.length >= 12)])].sort((a, b) => b.length - a.length);
  }

  text(s: string): { text: string; kinds: string[] } {
    const kinds: string[] = [];
    let out = s;
    for (const v of this.values) if (out.includes(v)) { out = out.split(v).join("[REDACTED:env-secret]"); kinds.push("env-secret"); }
    for (const [kind, re] of PATTERNS) {
      out = out.replace(re, () => { kinds.push(kind); return `[REDACTED:${kind}]`; });
    }
    return { text: out, kinds };
  }

  /** Deep-redact any JSON value; returns a new value and where redactions happened. */
  value<T>(v: T, base = ""): { value: T; redactions: Redaction[] } {
    const redactions: Redaction[] = [];
    const walk = (x: unknown, path: string): unknown => {
      if (typeof x === "string") {
        const r = this.text(x);
        for (const k of r.kinds) redactions.push({ path, kind: k });
        return r.text;
      }
      if (Array.isArray(x)) return x.map((e, i) => walk(e, `${path}/${i}`));
      if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, e]) => [k, walk(e, `${path}/${k}`)]));
      return x;
    };
    return { value: walk(v, base) as T, redactions };
  }
}
