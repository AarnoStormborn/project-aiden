// Trace store: append-only JSONL per session plus content-addressed blobs (spec 02 §2-§3).
// Files are 0600, folders 0700. A blob is written before the record that points at it, so a crash
// can leave an unreferenced blob but never a record pointing at nothing.
import { appendFileSync, truncateSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, openSync, closeSync } from "node:fs";
import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { join, dirname } from "node:path";
import { parseRecord, TRACE_FORMAT_VERSION, type Envelope, type RecordType, type ParsedRecord } from "@aiden/protocol";
import { newId } from "./ids.ts";
import { Redactor } from "./redact.ts";

export class BlobStore {
  private root: string;
  constructor(root: string) { this.root = root; }
  put(content: string | Uint8Array): string {
    const buf = typeof content === "string" ? Buffer.from(content) : Buffer.from(content);
    const hash = createHash("sha256").update(buf).digest("hex");
    const file = this.path(hash);
    if (!existsSync(file)) {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      // Write to a temp name then rename so a kill mid-write never leaves a torn blob under its hash.
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, gzipSync(buf), { mode: 0o600 });
      renameSync(tmp, file);
    }
    return hash;
  }
  has(hash: string): boolean { return existsSync(this.path(hash)); }
  get(hash: string): Buffer { return gunzipSync(readFileSync(this.path(hash))); }
  getText(hash: string): string { return this.get(hash).toString("utf8"); }
  getJson<T = unknown>(hash: string): T { return JSON.parse(this.getText(hash)) as T; }
  private path(hash: string): string {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error(`not a blob hash: ${hash}`);
    return join(this.root, hash.slice(0, 2), hash);
  }
}
import { renameSync } from "node:fs";

export interface WriterOptions { dataDir: string; projectId: string; sessionId: string; redactor?: Redactor; now?: () => Date }

export class TraceWriter {
  readonly blobs: BlobStore;
  readonly file: string;
  private seq = 0;
  /** Bytes of a half-written final record removed when an existing file was reopened. */
  repairedBytes = 0;
  private redactor: Redactor;
  private now: () => Date;
  private o: WriterOptions;
  constructor(o: WriterOptions) {
    this.o = o;
    this.redactor = o.redactor ?? new Redactor();
    this.now = o.now ?? (() => new Date());
    this.blobs = new BlobStore(join(o.dataDir, "blobs"));
    const dir = join(o.dataDir, "sessions", o.projectId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const existing = readdirSync(dir).find((f) => f.endsWith(`-${o.sessionId}.jsonl`));
    this.file = join(dir, existing ?? `${this.now().toISOString().replace(/[:.]/g, "-")}-${o.sessionId}.jsonl`);
    if (existing) {
      // A killed writer can leave a final line with no newline. Cut it, or the next append would fuse with it.
      const raw = readFileSync(this.file);
      if (raw.length && raw[raw.length - 1] !== 0x0a) {
        const keep = raw.lastIndexOf(0x0a) + 1;
        this.repairedBytes = raw.length - keep;
        truncateSync(this.file, keep);
      }
      this.seq = readRecords(this.file).length;
    }
    else { closeSync(openSync(this.file, "a", 0o600)); chmodSync(this.file, 0o600); }
  }
  get sessionId(): string { return this.o.sessionId; }
  get nextSeq(): number { return this.seq; }

  /** Redact then store a blob. Returns the hash of the redacted content. */
  blob(content: string | unknown): string {
    const text = typeof content === "string" ? content : JSON.stringify(content);
    return this.blobs.put(this.redactor.text(text).text);
  }

  append(type: RecordType | (string & {}), data: Record<string, unknown>, ids: { turnId?: string; spanId?: string; parentSpanId?: string } = {}): Envelope {
    const red = this.redactor.value(data, "/data");
    const env: Envelope = {
      v: TRACE_FORMAT_VERSION, seq: this.seq, id: newId(this.now().getTime()), ts: this.now().toISOString(), type,
      session_id: this.o.sessionId,
      ...(ids.turnId ? { turn_id: ids.turnId } : {}), ...(ids.spanId ? { span_id: ids.spanId } : {}),
      ...(ids.parentSpanId ? { parent_span_id: ids.parentSpanId } : {}),
      data: red.value as Record<string, unknown>,
      ...(red.redactions.length ? { redactions: red.redactions } : {}),
    };
    // One write() of one complete line: a kill leaves either the whole line or a torn last line, which readers skip.
    appendFileSync(this.file, JSON.stringify(env) + "\n");
    this.seq++;
    return env;
  }
}

/** Read a session file. A torn final line (killed mid-write) is dropped and reported, never thrown. */
export function readRecords(file: string, onTorn?: (line: string) => void): Envelope[] {
  const text = readFileSync(file, "utf8");
  const lines = text.split("\n");
  const out: Envelope[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line) continue;
    try { out.push(parseRecord(line).envelope); }
    catch (e) {
      if (i >= lines.length - 2) { onTorn?.(line); continue; }
      throw new Error(`corrupt trace line ${i + 1} in ${file}: ${(e as Error).message}`);
    }
  }
  return out;
}

export function parseAll(file: string): ParsedRecord[] {
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => parseRecord(l));
}

export function findSessionFile(dataDir: string, sessionId: string): string | undefined {
  const root = join(dataDir, "sessions");
  if (!existsSync(root)) return undefined;
  for (const proj of readdirSync(root)) {
    const f = readdirSync(join(root, proj)).find((n) => n.endsWith(`-${sessionId}.jsonl`));
    if (f) return join(root, proj, f);
  }
  return undefined;
}
