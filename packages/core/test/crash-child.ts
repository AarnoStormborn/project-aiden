// Child process for crash.test.ts: runs a session whose model calls a long command, then gets SIGKILLed.
import { Session, ScriptedTransport, toolReply, textReply } from "../src/index.ts";
const [dataDir, cwd, home, marker] = process.argv.slice(2) as [string, string, string, string];
const s = Session.create({ dataDir, cwd, home, mode: "full", transport: new ScriptedTransport([
  toolReply([{ id: "c1", name: "write", arguments: { path: "partial.txt", content: "one\n" } }]),
  toolReply([{ id: "c2", name: "bash", arguments: { command: `echo started > ${marker}; sleep 60` } }]), textReply("never") ]) });
console.log("SESSION " + s.id);
void s.send("do the thing");
