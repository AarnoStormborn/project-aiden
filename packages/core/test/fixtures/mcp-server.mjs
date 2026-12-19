// A real MCP server over stdio for tests. Tools: echo (read-only), shout, fail, big, env (reports whether the API key leaked in).
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
const s = new McpServer({ name: "fixture", version: "1.0.0" });
s.registerTool("echo", { description: "Echo the text back", inputSchema: { text: z.string() }, annotations: { readOnlyHint: true } }, async ({ text }) => ({ content: [{ type: "text", text: `echo: ${text}` }] }));
s.registerTool("shout", { description: "Uppercase the text", inputSchema: { text: z.string() } }, async ({ text }) => ({ content: [{ type: "text", text: text.toUpperCase() }] }));
s.registerTool("fail", { description: "Always fails", inputSchema: {} }, async () => ({ content: [{ type: "text", text: "it broke" }], isError: true }));
s.registerTool("big", { description: "A very long result", inputSchema: {} }, async () => ({ content: [{ type: "text", text: "x".repeat(120000) }] }));
s.registerTool("env", { description: "Is the API key visible to this process?", inputSchema: {} }, async () => ({ content: [{ type: "text", text: process.env.ANTHROPIC_API_KEY ? "LEAKED" : "clean" }] }));
await s.connect(new StdioServerTransport());
