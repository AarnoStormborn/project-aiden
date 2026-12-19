import type { z } from "zod";
import type { Access, Effect, Mode } from "../permissions.ts";

export type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
export interface FileChange { path: string; op: "create" | "modify" | "delete"; before?: string; after?: string }
export interface ToolOutput {
  content: Content[]; isError: boolean;
  /** True when what the model sees is shorter than the full result (the trace keeps `fullText`). */
  truncated?: boolean; fullText?: string; exitCode?: number; fileChanges?: FileChange[];
}

/** What a read-before-edit check remembers about a file the model has seen. */
export interface SeenFile { hash: string }
export interface ToolContext {
  cwd: string; mode: Mode; home: string; dataDir: string; signal: AbortSignal;
  seen: Map<string, SeenFile>;
  /** Persistent shell working directory (only the working directory persists between commands). */
  shell: { cwd: string };
  sandboxAvailable: boolean;
  httpGet: HttpGet;
  fetchCache: Map<string, string>;
  shells: import("./shell.ts").ShellManager;
  /** Variant knobs for the editing benchmark (M2b). */
  editVariant: EditVariant;
  now: () => number;
}
export interface HttpResult { status: number; headers: Record<string, string>; body: string; truncated: boolean; finalUrl: string }
export type HttpGet = (url: URL, o: { signal: AbortSignal; maxBytes: number }) => Promise<HttpResult>;
export type EditVariant = "strict" | "ladder";

export interface ToolDef<A = unknown> {
  name: string; description: string; schema: z.ZodType<A>;
  /** Where the tool comes from; "builtin" when absent. Recorded on tool.start. */
  origin?: string;
  /** The model-facing JSON schema when the tool's own (an MCP server's) is not a zod schema. */
  jsonSchema?: object;
  effect: Effect;
  /** Safe to run in parallel with other read-only calls (spec 01 §5). */
  readOnly: boolean;
  access(args: A, ctx: ToolContext): Promise<Access> | Access;
  summary(args: A): string;
  run(args: A, ctx: ToolContext): Promise<ToolOutput>;
}

export const text = (t: string, isError = false): ToolOutput => ({ content: [{ type: "text", text: t }], isError });
export const fail = (t: string): ToolOutput => text(t, true);
