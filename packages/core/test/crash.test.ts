import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { Session, ScriptedTransport, textReply, readRecords, findSessionFile } from "../src/index.ts";
import { assertValidTrace, makeEnv } from "./helpers.ts";

test("killed with SIGKILL in the middle of a command, the log still reads and the session resumes", async () => {
  const env = makeEnv(); const marker = join(env.root, "marker");
  const child = spawn(process.execPath, [join(import.meta.dirname, "crash-child.ts"), env.dataDir, env.cwd, env.home, marker], { stdio: ["ignore", "pipe", "inherit"] });
  let id = ""; child.stdout.on("data", (d: Buffer) => { const m = /SESSION (\w+)/.exec(String(d)); if (m) id = m[1]!; });
  const deadline = Date.now() + 20_000;
  while (!existsSync(marker) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  expect(existsSync(marker)).toBe(true);
  child.kill("SIGKILL"); await new Promise((r) => child.on("exit", r));
  // The shell child of the killed process may linger; that is the real-world situation too.
  const file = findSessionFile(env.dataDir, id)!; expect(file).toBeTruthy();
  const before = readRecords(file);
  const types = before.map((r) => r.type);
  expect(types).toContain("tool.start"); expect(types.at(-1)).toBe("tool.start"); // the bash call is open
  expect(readFileSync(join(env.cwd, "partial.txt"), "utf8")).toBe("one\n"); // earlier work is intact

  const t = new ScriptedTransport([textReply("picking up")]);
  const s = Session.resume({ dataDir: env.dataDir, cwd: env.cwd, home: env.home, transport: t }, id);
  const after = readRecords(s.writer.file);
  expect(after.find((r) => r.type === "tool.end" && (r.data as any).callId === "c2")!.data).toMatchObject({ error: "interrupted, outcome unknown" });
  expect(after.at(-1)!.type).toBe("turn.end");
  await s.send("status?"); expect(t.requests[0]!.messages.map((m) => m.role)).toEqual(["user", "assistant", "toolResult", "assistant", "toolResult", "user"]);
  assertValidTrace(s.writer.file);
  // The command's own process group survives its killed parent (it is detached). Find its leader by the
  // marker and kill the whole group so the test leaves nothing behind.
  const leader = spawnSync("pgrep", ["-f", `echo started > ${marker}`], { encoding: "utf8" }).stdout.split("\n").filter(Boolean).map(Number);
  for (const pid of leader) { try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ } }
  await s.close();
}, 60_000);
