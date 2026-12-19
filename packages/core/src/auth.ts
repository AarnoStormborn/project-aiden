// Provider keys. One file in the data directory, shared by the app, the server and the CLI, so a key entered once works everywhere.
// Why a plain file and not the OS keychain: the core runs as a separate process (and in containers) where no keychain exists; the file is
// 0600 in a 0700 folder, the same protection `gh`, `npm` and the AWS CLI give their tokens. A keychain-backed store can implement the same
// interface later (docs/v2/LATER.md). Keys are never written to a trace, a log, a setting or an RPC result: only a four-character hint leaves here.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const authPath = (dataDir: string) => join(dataDir, "auth.json");

interface Entry { key: string; added: string }
interface File { version: 1; keys: Record<string, Entry> }

export class KeyStore {
  private path: string;
  constructor(dataDir: string) { this.path = authPath(dataDir); }
  private read(): File {
    try { const j = JSON.parse(readFileSync(this.path, "utf8")); if (j && typeof j === "object" && j.keys && typeof j.keys === "object") return { version: 1, keys: j.keys }; } catch { /* missing or unreadable: no keys */ }
    return { version: 1, keys: {} };
  }
  get(provider: string): string | undefined { const k = this.read().keys[provider]?.key; return k ? k : undefined; }
  /** Last four characters, enough to tell two keys apart; nothing at all for a key too short to hide. */
  hint(provider: string): string | undefined { const k = this.get(provider); return k && k.length >= 12 ? k.slice(-4) : k ? "" : undefined; }
  providers(): string[] { return Object.keys(this.read().keys); }
  set(provider: string, key: string): void {
    const k = key.trim();
    if (!k) throw new Error("the key is empty");
    if (/\s/.test(k)) throw new Error("a key has no spaces or line breaks; check what was pasted");
    const f = this.read(); f.keys[provider] = { key: k, added: new Date().toISOString() }; this.write(f);
  }
  remove(provider: string): boolean { const f = this.read(); if (!(provider in f.keys)) return false; delete f.keys[provider]; this.write(f); return true; }
  private write(f: File): void {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(f, null, 1), { mode: 0o600 }); renameSync(tmp, this.path);
    if (existsSync(this.path)) chmodSync(this.path, 0o600);
  }
}
