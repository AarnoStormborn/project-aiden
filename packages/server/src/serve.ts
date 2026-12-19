// Start a hub plus its HTTP/WebSocket front. The desktop shell runs this as a child process and reads one JSON line.
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Mode, type Transport } from "@aiden/core";
import { Hub } from "./hub.ts";
import { startServer, type RunningServer } from "./http.ts";

export interface ServeOptions { dataDir?: string; staticDir?: string; port?: number; env?: NodeJS.ProcessEnv; transport?: () => Transport | undefined; defaults?: { provider?: string; model: string; mode: Mode } }
export interface Served extends RunningServer { hub: Hub; token: string; address: string }

export async function serve(o: ServeOptions = {}): Promise<Served> {
  const env = o.env ?? process.env;
  const dataDir = o.dataDir ?? env.AIDEN_HOME ?? join(homedir(), ".aiden");
  // Keys are looked up per provider by the hub (its key store, then the provider's own environment variable); only a test injects a transport.
  const base = env.AIDEN_BASE_URL;
  const hub = new Hub({ dataDir, env, ...(o.transport ? { makeTransport: o.transport } : {}), ...(base ? { baseUrl: base } : {}), ...(o.defaults ? { defaults: o.defaults } : {}) });
  const token = randomBytes(24).toString("base64url");
  const srv = await startServer({ hub, token, ...(o.staticDir ? { staticDir: o.staticDir } : {}), ...(o.port !== undefined ? { port: o.port } : {}) });
  return { ...srv, hub, token, address: `${srv.url}#token=${token}`, close: async () => { await srv.close(); await hub.close(); } };
}
