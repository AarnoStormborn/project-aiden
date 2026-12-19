// WebSocket JSON-RPC client. Reconnects with backoff; after a reconnect the app re-reads each open trace from its last seq,
// so a dropped connection loses nothing (clients resume by sequence number, spec 01 §2).
type Pending = { resolve: (v: any) => void; reject: (e: Error) => void };
export class RpcClient {
  private ws?: WebSocket; private id = 0; private pending = new Map<number, Pending>(); private closed = false; private tries = 0;
  onNotify: (method: string, params: any) => void = () => {};
  onStatus: (connected: boolean) => void = () => {};
  private url: string; private make: (url: string) => WebSocket;
  /** `make` exists so tests outside a browser can supply a socket that sets an Origin header (the server requires one). */
  constructor(url: string, make: (url: string) => WebSocket = (u) => new WebSocket(u)) { this.url = url; this.make = make; }
  connect(): void {
    if (this.closed) return;
    const ws = this.make(this.url); this.ws = ws;
    ws.onopen = () => { this.tries = 0; this.onStatus(true); };
    ws.onmessage = (e) => {
      let m: any; try { m = JSON.parse(String(e.data)); } catch { return; }
      if (m.id !== undefined && this.pending.has(m.id)) {
        const p = this.pending.get(m.id)!; this.pending.delete(m.id);
        if (m.error) p.reject(Object.assign(new Error(m.error.message), { code: m.error.code, data: m.error.data })); else p.resolve(m.result);
      } else if (m.method) this.onNotify(m.method, m.params);
    };
    ws.onclose = () => {
      this.onStatus(false);
      for (const p of this.pending.values()) p.reject(new Error("connection lost")); this.pending.clear();
      if (!this.closed) setTimeout(() => this.connect(), Math.min(250 * 2 ** this.tries++, 5000));
    };
    ws.onerror = () => ws.close();
  }
  call<T = any>(method: string, params: unknown = {}): Promise<T> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return reject(new Error("not connected to the Aiden core"));
      const id = ++this.id; this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  }
  close(): void { this.closed = true; this.ws?.close(); }
}

export function serverUrl(loc: { protocol: string; host: string; hash: string }): string {
  const token = new URLSearchParams(loc.hash.replace(/^#/, "")).get("token") ?? "";
  return `${loc.protocol === "https:" ? "wss" : "ws"}://${loc.host}/?token=${encodeURIComponent(token)}`;
}
