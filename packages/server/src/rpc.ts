// JSON-RPC 2.0 dispatch, transport-neutral (spec 01 §8). A handler throws RpcError to return a typed failure;
// anything else becomes -32603 and is not leaked beyond its message.
import { ERROR, methods } from "@aiden/protocol";

export class RpcError extends Error {
  code: number; data?: unknown;
  constructor(code: number, message: string, data?: unknown) { super(message); this.code = code; this.data = data; }
}
/** Application error codes (outside the JSON-RPC reserved range). */
export const APP = { notFound: -32001, badState: -32002, refused: -32003, conflict: -32004 } as const;

export type Handler = (params: any) => Promise<unknown> | unknown;
type Reply = { jsonrpc: "2.0"; id: unknown; result: unknown } | { jsonrpc: "2.0"; id: unknown; error: { code: number; message: string; data?: unknown } };

export async function dispatch(handlers: Record<string, Handler>, raw: string): Promise<Reply | undefined> {
  let msg: any;
  try { msg = JSON.parse(raw); } catch { return { jsonrpc: "2.0", id: null, error: { code: ERROR.parse, message: "parse error" } }; }
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return { jsonrpc: "2.0", id: msg?.id ?? null, error: { code: ERROR.invalidRequest, message: "invalid request" } };
  const id = msg.id; const isNote = id === undefined;
  const schema = (methods as Record<string, { params: { safeParse(v: unknown): { success: boolean; data?: unknown; error?: { message: string } } } }>)[msg.method];
  const h = handlers[msg.method];
  if (!h || !schema) return isNote ? undefined : { jsonrpc: "2.0", id, error: { code: ERROR.methodNotFound, message: `unknown method ${msg.method}` } };
  const parsed = schema.params.safeParse(msg.params ?? {});
  if (!parsed.success) return isNote ? undefined : { jsonrpc: "2.0", id, error: { code: ERROR.invalidParams, message: `invalid params for ${msg.method}`, data: parsed.error?.message } };
  try {
    const result = await h(parsed.data);
    return isNote ? undefined : { jsonrpc: "2.0", id, result: result ?? null };
  } catch (e) {
    if (isNote) return undefined;
    if (e instanceof RpcError) return { jsonrpc: "2.0", id, error: { code: e.code, message: e.message, ...(e.data !== undefined ? { data: e.data } : {}) } };
    return { jsonrpc: "2.0", id, error: { code: ERROR.internal, message: (e as Error).message } };
  }
}
