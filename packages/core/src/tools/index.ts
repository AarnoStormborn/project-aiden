import { z } from "zod";
import { bashTool } from "./bash.ts";
import { editTool, writeTool } from "./edit.ts";
import { fetchTool } from "./fetch.ts";
import { globTool, grepTool, readTool } from "./files.ts";
import type { ToolDef } from "./types.ts";

export const BUILTIN_TOOLS: ToolDef<any>[] = [readTool, grepTool, globTool, editTool, writeTool, bashTool, fetchTool];
export function toolSpecs(tools: ToolDef<any>[]) {
  return tools.map((t) => ({ name: t.name, description: t.description, parameters: t.jsonSchema ?? (z.toJSONSchema(t.schema, { io: "input", target: "draft-7" }) as object) }));
}
export * from "./types.ts";
export { readTool, grepTool, globTool, editTool, writeTool, bashTool, fetchTool };
