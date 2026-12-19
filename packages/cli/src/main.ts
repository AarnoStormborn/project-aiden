// Headless CLI (M2). In-process: the CLI drives a Session directly. The JSON-RPC server for the desktop app
// arrives with M3; the Session API it will wrap is the same one used here.
import { mkdirSync, readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { PiTransport, KeyStore, loadCatalog, Session, findSessionFile, readRecords, rebuild, toAtif, validateAtif, BlobStore, type Mode, type SessionEvent, type Transport } from "@aiden/core";

export interface Io { stdin: () => Promise<string>; stdout: (s: string) => void; stderr: (s: string) => void; env: NodeJS.ProcessEnv; transport?: Transport }

export const DEFAULT_MODEL = "claude-haiku-5-5";
const HELP = `aiden: a minimal coding agent harness

Usage:
  aiden run [options] [prompt]      run one task headlessly (prompt from the argument, or stdin)
  aiden sessions                    list sessions
  aiden trace <session-id>          print a session's records, one line each
  aiden export <session-id> [-o f] [--include-messages]   write an ATIF v1.8 trajectory
  aiden serve [--port n]            start the core for the desktop app or a browser; prints one JSON line with the address

run options:
  --cwd <dir>             project folder (default: current)
  --mode <ask|workspace|full>   permission mode (default: workspace; headless runs cannot approve, so asks are denied)
  --provider <id>         provider (default: anthropic, or $AIDEN_PROVIDER); its key comes from Settings or its environment variable
  --model <id>            model id (default: ${DEFAULT_MODEL}, or $AIDEN_MODEL)
  --thinking <off|minimal|low|medium|high|xhigh|max>   (default: off)
  --max-cost <usd>        spend limit for the session (default: 5)
  --max-minutes <n>       wall-clock limit for the turn, excluding approval waits (default: 60)
  --resume <session-id>   continue an earlier session
  --atif <file>           write an ATIF trajectory (with message contents) after the run
  --json                  print each trace record as a JSON line on stdout
  --no-snapshots          skip workspace snapshots (faster in large folders)
  --edit-variant <ladder|strict>
  --fetch-allow <hosts>   comma-separated hosts web_fetch may reach without asking
  --data-dir <dir>        where sessions live (default: $AIDEN_HOME or ~/.aiden)

Environment: ANTHROPIC_API_KEY or the provider's own variable (never printed), AIDEN_BASE_URL (for a compatible server), AIDEN_HOME.
Exit codes: 0 done, 1 error or limit, 2 usage, 130 interrupted.`;

const dataDirOf = (v: string | undefined, env: NodeJS.ProcessEnv) => v ?? env.AIDEN_HOME ?? join(homedir(), ".aiden");

export async function runCli(argv: string[], io: Io): Promise<number> {
  const [cmd, ...rest] = argv;
  try {
    if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") { io.stdout(HELP + "\n"); return cmd ? 0 : 2; }
    if (cmd === "run") return await run(rest, io);
    if (cmd === "sessions") return sessions(rest, io);
    if (cmd === "trace") return trace(rest, io);
    if (cmd === "export") return exportCmd(rest, io);
    if (cmd === "serve") return await serveCmd(rest, io);
    io.stderr(`unknown command: ${cmd}\n\n${HELP}\n`); return 2;
  } catch (e) {
    if ((e as { code?: string }).code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" || (e as { code?: string }).code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE") { io.stderr(`${(e as Error).message}\n`); return 2; }
    io.stderr(`error: ${(e as Error).message}\n`); return 1;
  }
}

async function run(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    cwd: { type: "string" }, mode: { type: "string" }, model: { type: "string" }, provider: { type: "string" }, thinking: { type: "string" }, "max-cost": { type: "string" }, "max-minutes": { type: "string" },
    resume: { type: "string" }, atif: { type: "string" }, json: { type: "boolean" }, "no-snapshots": { type: "boolean" }, "edit-variant": { type: "string" }, "fetch-allow": { type: "string" }, "data-dir": { type: "string" },
  } });
  const mode = (values.mode ?? "workspace") as Mode;
  if (!["ask", "workspace", "full"].includes(mode)) { io.stderr(`--mode must be ask, workspace or full\n`); return 2; }
  const variant = (values["edit-variant"] ?? "ladder") as "ladder" | "strict";
  if (!["ladder", "strict"].includes(variant)) { io.stderr(`--edit-variant must be ladder or strict\n`); return 2; }
  const num = (s: string | undefined, name: string, d: number) => { if (s === undefined) return d; const n = Number(s); if (!Number.isFinite(n) || n <= 0) throw Object.assign(new Error(`${name} must be a positive number`), { code: "ERR_PARSE_ARGS_INVALID_OPTION_VALUE" }); return n; };
  const maxCost = num(values["max-cost"], "--max-cost", 5), maxMin = num(values["max-minutes"], "--max-minutes", 60);
  const prompt = (positionals.join(" ") || (await io.stdin())).trim();
  if (!prompt) { io.stderr("no prompt: give one as an argument or on stdin\n"); return 2; }
  const cwd = values.cwd ?? process.cwd();
  if (!existsSync(cwd)) { io.stderr(`no such folder: ${cwd}\n`); return 2; }
  const dataDir = dataDirOf(values["data-dir"], io.env);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  // The key comes from the store the app writes (Settings), then from the provider's own environment variable; --provider picks which.
  const provider = values.provider ?? io.env.AIDEN_PROVIDER ?? "anthropic";
  const keys = new KeyStore(dataDir); const base = io.env.AIDEN_BASE_URL;
  const haveKey = keys.get(provider) !== undefined || base !== undefined || (!io.transport && (await (await loadCatalog(io.env)).checkAuth(provider).catch(() => undefined)) !== undefined);
  const transport = io.transport ?? (haveKey ? new PiTransport({ keyFor: (p) => keys.get(p), env: io.env, ...(base ? { baseUrl: base } : {}) }) : undefined);
  if (!transport) { io.stderr(`no API key for ${provider}: set its environment variable${provider === "anthropic" ? " (ANTHROPIC_API_KEY)" : ""}, or add one in the app's Settings\n`); return 2; }

  const onEvent = (e: SessionEvent) => {
    if (e.kind !== "record") return;
    const r = e.record;
    if (values.json) { io.stdout(JSON.stringify(r) + "\n"); return; }
    const d = r.data as Record<string, any>;
    if (r.type === "tool.start") io.stderr(`→ ${d.name} ${briefArgs(d.args)}\n`);
    else if (r.type === "tool.end" && d.error) io.stderr(`  ✗ ${d.error.split("\n")[0].slice(0, 120)}\n`);
    else if (r.type === "llm.error") io.stderr(`  model error (${d.class}${d.willRetry ? ", retrying" : ""}): ${String(d.message).slice(0, 120)}\n`);
    else if (r.type === "notice") io.stderr(`  note: ${d.text}\n`);
  };
  const opts = {
    dataDir, cwd, transport, mode, provider, model: values.model ?? io.env.AIDEN_MODEL ?? DEFAULT_MODEL, source: "cli" as const, onEvent, editVariant: variant, snapshots: !values["no-snapshots"],
    thinking: (values.thinking ?? "off") as "off", limits: { maxCostUsd: maxCost, maxTurnMs: maxMin * 60_000 },
    ...(values["fetch-allow"] ? { fetchAllow: values["fetch-allow"].split(",").map((s) => s.trim()).filter(Boolean) } : {}),
  };
  const session = values.resume ? Session.resume(opts, values.resume) : Session.create(opts);
  const onSig = () => session.interrupt();
  process.on("SIGINT", onSig); process.on("SIGTERM", onSig);
  let res;
  try { res = await session.send(prompt); } finally { process.off("SIGINT", onSig); process.off("SIGTERM", onSig); await session.close(); }

  if (values.atif) {
    const recs = readRecords(session.writer.file);
    const t = toAtif(recs, session.writer.blobs, { includeMessages: true });
    const errs = validateAtif(t);
    if (errs.length) io.stderr(`warning: the ATIF export has ${errs.length} problem(s): ${errs[0]}\n`);
    writeFileSync(values.atif, JSON.stringify(t, null, 2));
  }
  if (!values.json) io.stdout((res.text || res.message || "") + "\n");
  io.stderr(`session ${session.id}  ${res.status}  ${res.modelCalls} model calls, ${res.toolCalls} tool calls, $${res.costUsd.toFixed(4)}\n`);
  if (res.message && res.status !== "done") io.stderr(`${res.message}\n`);
  return res.status === "done" ? 0 : res.status === "interrupted" ? 130 : 1;
}

const briefArgs = (a: Record<string, unknown>) => { const v = a.command ?? a.path ?? a.pattern ?? a.url ?? ""; return String(v).replace(/\s+/g, " ").slice(0, 100); };

function sessions(args: string[], io: Io): number {
  const { values } = parseArgs({ args, options: { "data-dir": { type: "string" } } });
  const root = join(dataDirOf(values["data-dir"], io.env), "sessions");
  if (!existsSync(root)) { io.stdout("no sessions\n"); return 0; }
  const rows: string[] = [];
  for (const proj of readdirSync(root)) for (const f of readdirSync(join(root, proj)).filter((n) => n.endsWith(".jsonl"))) {
    const recs = readRecords(join(root, proj, f)); const first = recs.find((r) => r.type === "turn.start"); const end = [...recs].reverse().find((r) => r.type === "turn.end");
    rows.push(`${recs[0]?.ts ?? ""}  ${recs[0]?.session_id}  ${(end?.data as any)?.status ?? "open"}  ${String((first?.data as any)?.input ?? "").replace(/\s+/g, " ").slice(0, 60)}`);
  }
  io.stdout(rows.sort().join("\n") + "\n"); return 0;
}

function trace(args: string[], io: Io): number {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { "data-dir": { type: "string" } } });
  const id = positionals[0]; if (!id) { io.stderr("usage: aiden trace <session-id>\n"); return 2; }
  const dd = dataDirOf(values["data-dir"], io.env), file = findSessionFile(dd, id);
  if (!file) { io.stderr(`no session ${id}\n`); return 1; }
  for (const r of readRecords(file)) io.stdout(`${String(r.seq).padStart(4)} ${r.ts.slice(11, 23)} ${r.type.padEnd(16)} ${summary(r.type, r.data as Record<string, any>)}\n`);
  return 0;
}
function summary(type: string, d: Record<string, any>): string {
  switch (type) {
    case "turn.start": return JSON.stringify(String(d.input).slice(0, 80));
    case "turn.end": return `${d.status} ${d.stopReason ?? ""}${d.message ? " — " + d.message : ""}`;
    case "llm.start": return `${d.model} attempt ${d.attempt}`;
    case "llm.end": return `${d.finishReason} in=${d.usage.input} out=${d.usage.output} $${d.cost.total.toFixed(5)} ${Math.round(d.durationMs)}ms`;
    case "llm.error": return `${d.class} ${d.status ?? ""} ${d.willRetry ? "(retry)" : ""} ${String(d.message).slice(0, 80)}`;
    case "tool.start": return `${d.name} ${briefArgs(d.args ?? {})}`;
    case "tool.end": return `${d.callId} ${d.error ? "ERROR " + String(d.error).slice(0, 60) : "ok"} ${d.durationMs}ms${d.truncated ? " truncated" : ""}`;
    case "approval": return `${d.decision} by ${d.decidedBy}${d.rule ? " (" + d.rule + ")" : ""}`;
    case "file.change": return `${d.op} ${d.path}`;
    case "notice": return d.text;
    default: return "";
  }
}

function exportCmd(args: string[], io: Io): number {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { "data-dir": { type: "string" }, o: { type: "string" }, format: { type: "string" }, "include-messages": { type: "boolean" } } });
  const id = positionals[0]; if (!id) { io.stderr("usage: aiden export <session-id> [-o file] [--include-messages]\n"); return 2; }
  if ((values.format ?? "atif") !== "atif") { io.stderr("only --format atif is supported\n"); return 2; }
  const dd = dataDirOf(values["data-dir"], io.env), file = findSessionFile(dd, id);
  if (!file) { io.stderr(`no session ${id}\n`); return 1; }
  const t = toAtif(readRecords(file), new BlobStore(join(dd, "blobs")), { includeMessages: !!values["include-messages"] });
  const errs = validateAtif(t); if (errs.length) io.stderr(`warning: ${errs.length} validation problem(s): ${errs[0]}\n`);
  const out = JSON.stringify(t, null, 2);
  if (values.o) writeFileSync(values.o, out); else io.stdout(out + "\n");
  return 0;
}
void rebuild; void readFileSync;

/** `aiden serve`: the core as a local server for the desktop app or a browser. Prints one JSON line {url, port, token, address}, then runs until it gets SIGINT/SIGTERM. */
async function serveCmd(args: string[], io: Io): Promise<number> {
  const { values } = parseArgs({ args, options: { port: { type: "string" }, static: { type: "string" }, "data-dir": { type: "string" } } });
  let serve: typeof import("@aiden/server").serve;
  try { ({ serve } = await import("@aiden/server")); } catch (e) { io.stderr(`serve is not available in this build (${(e as Error).message.split("\n")[0]}). The single-file bundle is for headless runs; run \`aiden serve\` from an installed checkout.\n`); return 1; }
  const here = dirname(fileURLToPath(import.meta.url));
  const staticDir = values.static ?? io.env.AIDEN_STATIC ?? resolve(here, "../../app/dist/renderer");
  const port = values.port === undefined ? 0 : Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) { io.stderr("--port must be 0-65535\n"); return 2; }
  const dataDir = dataDirOf(values["data-dir"], io.env);
  const srv = await serve({ dataDir, ...(existsSync(staticDir) ? { staticDir } : {}), port, env: io.env });
  io.stdout(JSON.stringify({ url: srv.url, port: srv.port, token: srv.token, address: srv.address, staticDir: existsSync(staticDir) ? staticDir : null }) + "\n");
  await new Promise<void>((done) => { for (const s of ["SIGINT", "SIGTERM"] as const) process.once(s, () => done()); });
  await srv.close(); return 0;
}
