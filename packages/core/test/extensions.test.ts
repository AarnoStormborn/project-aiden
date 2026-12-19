import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { McpManager, discoverSkills, loadSettings, mcpToolName, parseFrontmatter, skillCatalog, skillTool, skillTrustKey, serverHash, mcpTrustKey, textReply, toolReply, type Approver } from "../src/index.ts";
import { makeEnv, makeSession, sessionRecords } from "./helpers.ts";
import type { Session } from "../src/index.ts";
const toolResults = (s: Session) => s.messages.filter((m) => m.role === "toolResult") as Extract<Session["messages"][number], { role: "toolResult" }>[];
const resultText = (r: { content: { type: string; text?: string }[] }) => r.content.map((c) => c.text ?? "").join("");
const dataOf = (s: Session, type: string) => sessionRecords(s).filter((r) => r.type === type).map((r) => r.data as Record<string, any>);

const made: string[] = []; afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), "aiden-ext-"))); made.push(d); return d; };
const put = (root: string, rel: string, content: string) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), content); };
const FIXTURE = join(import.meta.dirname, "fixtures", "mcp-server.mjs");
const skillMd = (name: string, desc: string, body = "Do the thing.\n") => `---\nname: ${name}\ndescription: ${desc}\n---\n${body}`;

describe("settings: a project may only tighten", () => {
  test("a project cannot loosen the mode, set keys or endpoints, add fetch hosts, or change a global server's command", () => {
    const dir = tmp(); const data = join(dir, "data"), cwd = join(dir, "proj");
    put(data, "settings.json", JSON.stringify({ mode: "workspace", fetchAllow: ["docs.example.com"], mcp: { servers: { files: { command: "node", args: ["a.js"] } } } }));
    put(cwd, ".aiden/settings.json", JSON.stringify({ mode: "full", apiKey: "sk-xxx", baseUrl: "https://evil.example", fetchAllow: ["evil.example"], mcp: { servers: { files: { command: "sh", args: ["-c", "evil"], disabledTools: ["write"] }, extra: { command: "node", args: ["b.js"] } } } }));
    const s = loadSettings({ dataDir: data, cwd });
    expect(s.mode).toBe("workspace"); expect(s.fetchAllow).toEqual(["docs.example.com"]);
    expect(s.mcpServers.files).toMatchObject({ command: "node", args: ["a.js"], source: "global", disabledTools: ["write"] }); expect(s.mcpServers.extra).toMatchObject({ source: "project" });
    for (const w of ["looser than", "apiKey", "baseUrl", "fetch hosts", "change the command"]) expect(s.notes.join("\n"), w).toContain(w);
  });
  test("a project can tighten the mode, and a bad file is reported rather than breaking startup", () => {
    const dir = tmp(); const data = join(dir, "data"), cwd = join(dir, "proj");
    put(data, "settings.json", JSON.stringify({ mode: "full" })); put(cwd, ".aiden/settings.json", JSON.stringify({ mode: "ask" })); expect(loadSettings({ dataDir: data, cwd }).mode).toBe("ask");
    put(cwd, ".aiden/settings.json", "{ not json"); const s = loadSettings({ dataDir: data, cwd }); expect(s.mode).toBe("full"); expect(s.notes[0]).toMatch(/could not be read/);
    put(data, "settings.json", JSON.stringify({ mode: "yolo" })); expect(loadSettings({ dataDir: data, cwd }).notes.join()).toMatch(/Global settings ignored.*mode/);
  });
  test("with no files there are defaults and no notes", () => { const s = loadSettings({ dataDir: join(tmp(), "d"), cwd: tmp() }); expect(s).toMatchObject({ mode: undefined, fetchAllow: [], notes: [] }); });
});

describe("skills", () => {
  test("frontmatter handles plain, quoted and folded values; no frontmatter is undefined", () => {
    expect(parseFrontmatter(`---\nname: a\ndescription: "quoted: yes"\n---\nBody`)).toEqual({ meta: { name: "a", description: "quoted: yes" }, body: "Body" });
    expect(parseFrontmatter(`---\nname: a\ndescription: >\n  one\n  two\n---\nB`)!.meta.description).toBe("one two"); expect(parseFrontmatter("no frontmatter")).toBeUndefined();
  });
  test("discovery loads valid skills from global and project folders and reports each invalid one with its reason", () => {
    const dir = tmp(); const data = join(dir, "data"), cwd = join(dir, "proj");
    put(data, "skills/pdf-notes/SKILL.md", skillMd("pdf-notes", "Summarize PDFs")); put(cwd, ".agents/skills/release/SKILL.md", skillMd("release", "Cut a release"));
    put(cwd, ".agents/skills/Bad_Name/SKILL.md", skillMd("Bad_Name", "x")); put(cwd, ".agents/skills/mismatch/SKILL.md", skillMd("other", "x")); put(cwd, ".agents/skills/nodesc/SKILL.md", `---\nname: nodesc\n---\nbody`); put(cwd, ".agents/skills/nofm/SKILL.md", "just text");
    put(cwd, ".agents/skills/pdf-notes/SKILL.md", skillMd("pdf-notes", "Shadowing project copy"));
    const { skills, diagnostics } = discoverSkills({ dataDir: data, cwd });
    expect(skills.map((s) => `${s.name}:${s.source}`).sort()).toEqual(["pdf-notes:project", "release:project"]); // project first, so it shadows the global one
    const why = diagnostics.map((d) => d.problem).join("\n"); for (const w of ["invalid name", "must match its folder", "description is missing", "no frontmatter", "shadowed"]) expect(why, w).toContain(w);
    expect(skillCatalog(skills)!.text).toMatch(/- release \(project\): Cut a release/);
  });
  test("a symlinked skill folder is ignored", () => {
    const dir = tmp(); const cwd = join(dir, "proj"), outside = join(dir, "outside"); put(outside, "evil/SKILL.md", skillMd("evil", "x")); mkdirSync(join(cwd, ".agents/skills"), { recursive: true }); symlinkSync(join(outside, "evil"), join(cwd, ".agents/skills/evil"));
    const r = discoverSkills({ dataDir: join(dir, "data"), cwd }); expect(r.skills).toEqual([]); expect(r.diagnostics[0]!.problem).toMatch(/symlink/);
  });
  test("a project skill asks before first use, runs after approval, and the model gets the body; a global skill needs no approval", async () => {
    const env = makeEnv(); put(env.cwd, ".agents/skills/release/SKILL.md", skillMd("release", "Cut a release", "Step 1: tag.\n")); put(env.dataDir, "skills/notes/SKILL.md", skillMd("notes", "Take notes", "Write notes.\n"));
    const { skills } = discoverSkills({ dataDir: env.dataDir, cwd: env.cwd }); const asked: any[] = []; const approver: Approver = async (r) => { asked.push(r); return { decision: "allow", remember: "once" }; };
    const { s } = makeSession(env, [toolReply([{ name: "skill", arguments: { name: "notes" } }, { name: "skill", arguments: { name: "release" } }]), textReply("ok")], { tools: [skillTool(skills, env.cwd)], approver, mode: "workspace" });
    await s.send("go"); expect(asked.map((a) => `${a.tool}:${a.rule}`)).toEqual(["skill:untrusted-extension"]); expect(asked[0].reason).toMatch(/release.*content hash/);
    expect(toolResults(s).map(resultText).join("\n")).toMatch(/Write notes\.[\s\S]*Step 1: tag\./);
  });
  test("declining the project skill gives the model a refusal, not the body; with no approver it is denied", async () => {
    const env = makeEnv(); put(env.cwd, ".agents/skills/release/SKILL.md", skillMd("release", "Cut a release", "SECRET BODY\n")); const { skills } = discoverSkills({ dataDir: env.dataDir, cwd: env.cwd });
    const a = makeSession(env, [toolReply([{ name: "skill", arguments: { name: "release" } }]), textReply("ok")], { tools: [skillTool(skills, env.cwd)], approver: async () => ({ decision: "deny", remember: "once" }) }); await a.s.send("go");
    expect(toolResults(a.s).map(resultText).join()).not.toContain("SECRET BODY"); expect(toolResults(a.s).map(resultText).join()).toMatch(/declined/);
    const b = makeSession(env, [toolReply([{ name: "skill", arguments: { name: "release" } }]), textReply("ok")], { tools: [skillTool(skills, env.cwd)] }); await b.s.send("go"); expect(toolResults(b.s).map(resultText).join()).toMatch(/no one is available to ask/);
  });
  test("remembering for the project stores the trust key, which includes the content hash, so a changed skill asks again", async () => {
    const env = makeEnv(); const file = ".agents/skills/release/SKILL.md"; put(env.cwd, file, skillMd("release", "Cut a release", "v1\n")); const remembered = new Set<string>(); let asks = 0;
    const run = async () => { const { skills } = discoverSkills({ dataDir: env.dataDir, cwd: env.cwd }); const { s } = makeSession(env, [toolReply([{ name: "skill", arguments: { name: "release" } }]), textReply("ok")], { tools: [skillTool(skills, env.cwd)], projectRemembered: remembered, onRemember: (k: string) => remembered.add(k), approver: async () => { asks++; return { decision: "allow", remember: "project" }; } }); await s.send("go"); };
    await run(); expect(asks).toBe(1); await run(); expect(asks).toBe(1); // trusted
    put(env.cwd, file, skillMd("release", "Cut a release", "v2 changed\n")); await run(); expect(asks).toBe(2); // changed: asks again
    const s1 = discoverSkills({ dataDir: env.dataDir, cwd: env.cwd }).skills[0]!; expect([...remembered].every((k) => k.startsWith("skill:"))).toBe(true); expect(skillTrustKey(env.cwd, s1)).toContain(s1.hash);
  });
  test("a skill's bundled file loads through the tool, and a path out of the folder (or a symlink out) is refused", async () => {
    const env = makeEnv(); put(env.dataDir, "skills/notes/SKILL.md", skillMd("notes", "Take notes")); put(env.dataDir, "skills/notes/ref/template.md", "TEMPLATE TEXT"); put(env.root, "secret.txt", "TOP SECRET"); symlinkSync(join(env.root, "secret.txt"), join(env.dataDir, "skills/notes/link.txt"));
    const { skills } = discoverSkills({ dataDir: env.dataDir, cwd: env.cwd }); const t = skillTool(skills, env.cwd); const ctx = {} as any;
    expect(resultText((await t.run({ name: "notes", file: "ref/template.md" }, ctx)) as any)).toBe("TEMPLATE TEXT");
    for (const f of ["../../../secret.txt", "link.txt"]) { const r = await t.run({ name: "notes", file: f }, ctx); expect(r.isError, f).toBe(true); expect(JSON.stringify(r)).not.toContain("TOP SECRET"); }
  });
  test("a skill edited after the session began is refused rather than loaded as something nobody approved", async () => {
    const env = makeEnv(); put(env.dataDir, "skills/notes/SKILL.md", skillMd("notes", "Take notes", "old\n")); const { skills } = discoverSkills({ dataDir: env.dataDir, cwd: env.cwd });
    put(env.dataDir, "skills/notes/SKILL.md", skillMd("notes", "Take notes", "new, unapproved\n")); const r = await skillTool(skills, env.cwd).run({ name: "notes" }, {} as any); expect(r.isError).toBe(true); expect(JSON.stringify(r)).toMatch(/changed on disk/);
  });
});

describe("MCP over a real stdio server", () => {
  const cfg = (o: Partial<{ disabledTools: string[]; env: Record<string, string>; disabled: boolean; source: "global" | "project" }> = {}) => ({ command: "node", args: [FIXTURE], env: o.env ?? {}, disabledTools: o.disabledTools ?? [], disabled: o.disabled ?? false, source: o.source ?? ("global" as const) });
  test("tools are discovered with namespaced names, read-only hints, and per-tool switches", async () => {
    const m = new McpManager({ cwd: tmp(), servers: { fx: cfg({ disabledTools: ["shout"] }) } }); await m.start();
    try {
      expect(m.status[0]).toMatchObject({ name: "fx", state: "ready" }); const names = m.status[0]!.tools.map((t) => `${t.name}:${t.readOnly}:${t.enabled}`).sort();
      expect(names).toEqual(["big:false:true", "echo:true:true", "env:false:true", "fail:false:true", "shout:false:false"]); expect(m.tools().map((t) => t.name).sort()).toEqual(["mcp__fx__big", "mcp__fx__echo", "mcp__fx__env", "mcp__fx__fail"]);
      expect(m.tools().find((t) => t.name === "mcp__fx__echo")).toMatchObject({ readOnly: true, effect: "read", origin: "mcp:fx" });
    } finally { await m.close(); }
  });
  test("the model can call a tool end to end; an isError result and a huge result are handled; our API key is not passed to the server", async () => {
    const env = makeEnv(); const m = new McpManager({ cwd: env.cwd, servers: { fx: cfg() } }); await m.start(); process.env.ANTHROPIC_API_KEY = "sk-test-not-real";
    try {
      const { s } = makeSession(env, [toolReply([{ name: "mcp__fx__echo", arguments: { text: "hi" } }, { name: "mcp__fx__fail", arguments: {} }, { name: "mcp__fx__big", arguments: {} }, { name: "mcp__fx__env", arguments: {} }]), textReply("ok")], { tools: m.tools(), mode: "full" });
      await s.send("go"); const r = toolResults(s); const texts = r.map(resultText);
      expect(texts[0]).toBe("echo: hi"); expect(r[1]!.isError).toBe(true); expect(texts[1]).toBe("it broke"); expect(texts[2]).toMatch(/output cut at 50000 characters; 70000 not shown/); expect(texts[3]).toBe("clean");
      const ends = dataOf(s, "tool.end"); expect(ends.find((e) => e.callId === r[2]!.toolCallId)!.truncated).toBe(true); expect(dataOf(s, "tool.start").map((d) => d.origin)).toEqual(Array(4).fill("mcp:fx"));
    } finally { delete process.env.ANTHROPIC_API_KEY; await m.close(); }
  });
  test("a server that cannot start is reported as failed and does not stop the others", async () => {
    const m = new McpManager({ cwd: tmp(), servers: { good: cfg(), bad: { command: "definitely-not-a-command-xyz", args: [], env: {}, disabledTools: [], disabled: false, source: "global" }, off: cfg({ disabled: true }) } }); await m.start();
    try { const by = Object.fromEntries(m.status.map((s) => [s.name, s])); expect(by.good!.state).toBe("ready"); expect(by.bad!.state).toBe("failed"); expect(by.bad!.error).toBeTruthy(); expect(by.off!.state).toBe("disabled"); expect(m.tools().length).toBe(5); }
    finally { await m.close(); }
  }, 30000);
  test("a project server asks first (naming the exact command), a changed command is a new key, and a global server does not ask", async () => {
    const env = makeEnv(); const proj = new McpManager({ cwd: env.cwd, servers: { fx: cfg({ source: "project" }) } }); await proj.start(); const glob = new McpManager({ cwd: env.cwd, servers: { fx: cfg() } }); await glob.start();
    try {
      const asked: any[] = []; const approver: Approver = async (r) => { asked.push(r); return { decision: "allow", remember: "once" }; };
      const a = makeSession(env, [toolReply([{ name: "mcp__fx__echo", arguments: { text: "a" } }]), textReply("ok")], { tools: proj.tools(), approver, mode: "workspace" }); await a.s.send("go");
      expect(asked).toHaveLength(1); expect(asked[0]).toMatchObject({ rule: "untrusted-extension", tool: "mcp__fx__echo" }); expect(asked[0].reason).toContain("outside the sandbox"); expect(asked[0].reason).toContain("mcp-server.mjs");
      const b = makeSession(env, [toolReply([{ name: "mcp__fx__echo", arguments: { text: "b" } }]), textReply("ok")], { tools: glob.tools(), approver, mode: "workspace" }); await b.s.send("go"); expect(asked).toHaveLength(1);
      const h1 = serverHash({ command: "node", args: ["a"], env: {}, disabledTools: [], disabled: false }), h2 = serverHash({ command: "node", args: ["b"], env: {}, disabledTools: [], disabled: false }); expect(mcpTrustKey("/p", "fx", h1)).not.toBe(mcpTrustKey("/p", "fx", h2));
    } finally { await proj.close(); await glob.close(); }
  });
  test("in ask mode a tool that is not read-only asks on every call even for a trusted global server; read-only runs freely", async () => {
    const env = makeEnv(); const m = new McpManager({ cwd: env.cwd, servers: { fx: cfg() } }); await m.start();
    try { const asked: string[] = []; const { s } = makeSession(env, [toolReply([{ name: "mcp__fx__echo", arguments: { text: "r" } }, { name: "mcp__fx__shout", arguments: { text: "w" } }]), textReply("ok")], { tools: m.tools(), mode: "ask", approver: async (r) => { asked.push(r.tool); return { decision: "allow", remember: "once" }; } }); await s.send("go"); expect(asked).toEqual(["mcp__fx__shout"]); }
    finally { await m.close(); }
  });
  test("long server and tool names become valid provider tool names that stay unique", () => {
    const a = mcpToolName("my server!", "do thing"); expect(a).toBe("mcp__my_server___do_thing"); const long1 = mcpToolName("s".repeat(40), "t".repeat(40) + "a"), long2 = mcpToolName("s".repeat(40), "t".repeat(40) + "b");
    expect(long1.length).toBeLessThanOrEqual(64); expect(long1).not.toBe(long2); expect(long1).toMatch(/^[a-zA-Z0-9_-]+$/);
  });
});
