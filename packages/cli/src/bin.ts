#!/usr/bin/env node
import { runCli } from "./main.ts";

const code = await runCli(process.argv.slice(2), {
  stdin: async () => { if (process.stdin.isTTY) return ""; const chunks: Buffer[] = []; for await (const c of process.stdin) chunks.push(c as Buffer); return Buffer.concat(chunks).toString("utf8"); },
  stdout: (s) => { process.stdout.write(s); }, stderr: (s) => { process.stderr.write(s); }, env: process.env,
});
process.exit(code);
