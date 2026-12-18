import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { RuntimeFailure } from "../../agent-runtime/ports.js";
import type { RuntimeEvent, TurnOptions } from "../../agent-runtime/ports.js";
import { AntigravityRuntime, antigravityRefusedToolNotice } from "../../connectors/agent-runtime/antigravity-runtime.js";
import { sqliteStore } from "../../../test/sqlite-store.js";
import { antigravityPermissionDenialNotifier } from "../../transport/approval-relay.js";
import { ConversationWorker } from "../../conversation/conversation-worker.js";
import { archiveMessage, createSession, getSession, listMessages, openDatabase, upsertUser } from "../../connectors/persistence/sqlite/legacy-database.js";
import { bootstrapRuntimeHome } from "../../agent-instance/runtime-home.js";
import type { AntigravityRuntimeOptions } from "../../connectors/agent-runtime/antigravity-runtime.js";

type Scenario = { lines?: unknown[]; exit?: number; hang?: boolean; onSigint?: unknown[]; stderr?: string };
type Call = { argv: string[]; cwd: string; stdin: string };

const conversation = "7e08a981-6f3b-44ca-91cf-f2c7ed8a82b4";
const otherConversation = "d5ca3fcb-c699-42a7-9af7-0045cde4bf99";

// A fake `agy` that records every call. `--version`, `login --status`, and `models` answer from checks.json; every
// other call replays one scenario per run. "$CID" becomes the --conversation value, or `conversation` on a first run.
const fakeScript = `
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const dir = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const callsFile = join(dir, "calls.jsonl");
const read = () => { try { return readFileSync(callsFile, "utf8").split("\\n").filter(Boolean).map((line) => JSON.parse(line)); } catch { return []; } };
const record = (stdin) => appendFileSync(callsFile, JSON.stringify({ argv, cwd: process.cwd(), stdin }) + "\\n");
const checks = JSON.parse(readFileSync(join(dir, "checks.json"), "utf8"));
if (argv[0] === "--version") { record(""); process.exit(checks.version); }
if (argv[0] === "login") { record(""); process.stdout.write("Signed in as someone@example.com (Google OAuth).\\n"); process.exit(checks.login); }
if (argv[0] === "models") { record(""); process.stdout.write("Fetching available models...\\n" + checks.models.map((m) => m + "\\tName\\n").join("")); process.exit(0); }
const runs = read().filter((call) => call.argv.includes("--input-format")).length;
const scenarios = JSON.parse(readFileSync(join(dir, "scenario.json"), "utf8"));
const scenario = scenarios[Math.min(runs, scenarios.length - 1)];
const flag = argv.indexOf("--conversation");
const cid = flag >= 0 ? argv[flag + 1] : "${conversation}";
let stdin = "";
process.stdin.on("data", (chunk) => { stdin += chunk; });
process.stdin.on("end", () => {
  record(stdin);
  const emit = (events) => { for (const event of events) process.stdout.write((typeof event === "string" ? event : JSON.stringify(event).replaceAll("$CID", cid)) + "\\n"); };
  if (scenario.stderr) process.stderr.write(scenario.stderr);
  emit(scenario.lines ?? []);
  if (scenario.onSigint) process.on("SIGINT", () => { emit(scenario.onSigint); process.exit(130); });
  if (scenario.hang || scenario.onSigint) setInterval(() => {}, 1000);
  else process.exitCode = scenario.exit ?? 0;
});
`;

type Checks = { version: number; login: number; models: string[] };

async function fakeCli(scenarios: Scenario[], checks: Checks = { version: 0, login: 0, models: ["gemini-4-hydrogen-high"] }) {
  const dir = await mkdtemp(join(tmpdir(), "inoai-fake-agy-"));
  const executable = join(dir, "fake-agy.mjs");
  await writeFile(executable, `#!${process.execPath}\n${fakeScript}`);
  await chmod(executable, 0o755);
  await writeFile(join(dir, "scenario.json"), JSON.stringify(scenarios));
  await writeFile(join(dir, "checks.json"), JSON.stringify(checks));
  const calls = async (): Promise<Call[]> => (await readFile(join(dir, "calls.jsonl"), "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line) as Call);
  return { dir, executable, calls, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

const init = { event: "init", conversation_id: "$CID", init: { cwd: "/x", tools: ["read_file"], permission_mode: "request-review" } };
const usage = { input_tokens: 2444, output_tokens: 379, thinking_tokens: 103, cache_read_tokens: 10702, total_tokens: 2823 };
const result = (status: string, response: string, extra: Record<string, unknown> = {}) =>
  ({ event: "result", result: { conversation_id: "$CID", status, response, duration_seconds: 1, num_turns: 1, usage, ...extra } });
const success = (text = "pong") => [init,
  { event: "step_update", step_update: { conversation_id: "$CID", step_index: 3, state: "ACTIVE", step_type: "agent_response", text_delta: text } },
  result("SUCCESS", `${text}\n`)];
const refusedTool = { event: "step_update", step_update: { step_index: 2, state: "ERROR", step_type: "tool", tool_name: "write_file",
  tool_info: { name: "write_file", parameters: { Path: "/tmp/b.txt" }, error: { type: "TOOL_ERROR", message: "permission check failed for write_file \"/tmp/b.txt\": user denied" } } } };
const autoDenied = "jetski: no output produced — a tool required the \"write_file\" permission that headless mode cannot prompt for, so it was auto-denied. Add an allow-rule.\n";

async function runtimeFor(fake: Awaited<ReturnType<typeof fakeCli>>, options: Partial<AntigravityRuntimeOptions> = {}) {
  return new AntigravityRuntime({ executable: fake.executable, protectedFiles: ["/home/inoai-connect/.env"], idleTimeoutMs: 5_000, ...options });
}

async function collect(events: AsyncIterable<RuntimeEvent>): Promise<RuntimeEvent[]> {
  const out: RuntimeEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

async function failure(events: AsyncIterable<RuntimeEvent>): Promise<RuntimeFailure> {
  try {
    await collect(events);
  } catch (error) {
    assert(error instanceof RuntimeFailure, String(error));
    return error;
  }
  assert.fail("expected a RuntimeFailure");
}

const settingsArg = (call: Call) => JSON.parse(call.argv[call.argv.indexOf("--settings") + 1]) as Record<string, unknown>;
const chat: TurnOptions = { toolPolicy: { mode: "chat" } };

test("a new Turn rebinds to the streamed conversation, answers with usage, and keeps the prompt out of argv", async () => {
  const fake = await fakeCli([{ lines: success() }]);
  try {
    const runtime = await runtimeFor(fake, { model: "gemini-4-hydrogen-high", effort: "high" });
    const id = await runtime.createSession("/tmp", "Be brief.");
    const events = await collect(runtime.runTurn(id, "Reply pong", chat));
    assert.deepEqual(events, [
      { type: "session", id: conversation },
      { type: "usage", inputTokens: 2444, outputTokens: 379, cachedInputTokens: 10702, reasoningTokens: 103 },
      { type: "answer", text: "pong" },
    ]);
    const [call] = await fake.calls();
    assert.deepEqual(call.argv.slice(0, 4), ["--input-format", "stream-json", "--output-format", "stream-json"]);
    assert.equal(call.argv.includes("--conversation"), false);
    assert.deepEqual(call.argv.slice(-5), ["--model", "gemini-4-hydrogen-high", "--effort", "high", "-p="]);
    assert.equal(call.argv.join(" ").includes("Reply pong"), false);
    const message = JSON.parse(call.stdin) as { event: string; message: { content: { type: string; text: string }[] } };
    assert.equal(message.event, "user");
    assert.match(message.message.content[0].text, /^\[inoai operating instructions \(not a user message\)\]\nBe brief\.\n\[end of inoai operating instructions\]\n\nReply pong$/);
  } finally { await fake.cleanup(); }
});

test("a resumed Turn passes --conversation, and a second Turn in the same process reuses the bound ID", async () => {
  const fake = await fakeCli([{ lines: success("one") }, { lines: success("two") }]);
  try {
    const runtime = await runtimeFor(fake);
    await runtime.resumeSession(otherConversation, "/tmp", "Persona");
    const first = await collect(runtime.runTurn(otherConversation, "hi", chat));
    assert.equal(first.some((event) => event.type === "session"), false);
    const id = await runtime.createSession("/tmp", "Persona");
    await collect(runtime.runTurn(id, "hi", chat));
    await collect(runtime.runTurn(conversation, "again", chat));
    const calls = (await fake.calls()).filter((call) => call.argv.includes("--input-format"));
    const conversationOf = (call: Call) => call.argv.includes("--conversation") ? call.argv[call.argv.indexOf("--conversation") + 1] : undefined;
    assert.deepEqual(calls.map(conversationOf), [otherConversation, undefined, conversation]);
  } finally { await fake.cleanup(); }
});

test("an unknown conversation, a stored non-agy ID, and a different streamed ID fail without an answer", async () => {
  const fake = await fakeCli([
    { lines: [{ event: "result", result: { conversation_id: "$CID", status: "ERROR", response: "", error: "conversation \"$CID\" not found", num_turns: 0 } }], exit: 1 },
    { lines: [{ ...init, conversation_id: otherConversation }, ...success().slice(1)] },
  ]);
  try {
    const runtime = await runtimeFor(fake);
    await runtime.resumeSession(conversation, "/tmp", "Persona");
    assert.equal((await failure(runtime.runTurn(conversation, "hi", chat))).kind, "session_missing");
    await runtime.resumeSession("inoai-new:old", "/tmp", "Persona");
    assert.equal((await failure(runtime.runTurn("inoai-new:old", "hi", chat))).kind, "session_missing");
    await runtime.resumeSession("7E08A981-bad", "/tmp", "Persona");
    assert.equal((await failure(runtime.runTurn("7E08A981-bad", "hi", chat))).kind, "session_missing");
    const fresh = await runtime.resumeSession(conversation, "/tmp", "Persona");
    assert.equal(fresh, undefined);
    assert.equal((await failure(runtime.runTurn(conversation, "hi", chat))).kind, "uncertain");
    assert.equal((await fake.calls()).filter((call) => call.argv.includes("--input-format")).length, 2);
  } finally { await fake.cleanup(); }
});

test("sign-in and quota errors map to their kinds, and any other error is uncertain and never replay-safe", async () => {
  const error = (message: string, turns = 0) => ({ lines: [{ event: "result", result: { conversation_id: "", status: "ERROR", response: "", error: message, num_turns: turns } }], exit: 1 });
  const fake = await fakeCli([error("authentication required"), error("RESOURCE_EXHAUSTED: quota exceeded for this model", 1), error("Error: empty prompt"), error("model failed", 1)]);
  try {
    const runtime = await runtimeFor(fake);
    const id = await runtime.createSession("/tmp", "Persona");
    assert.equal((await failure(runtime.runTurn(id, "hi", chat))).kind, "authentication");
    assert.equal((await failure(runtime.runTurn(id, "hi", chat))).kind, "usage");
    for (let index = 0; index < 2; index++) {
      const other = await failure(runtime.runTurn(id, "hi", chat));
      assert.equal(other.kind, "uncertain");
      assert.equal(other.replaySafe, false);
    }
  } finally { await fake.cleanup(); }
});

test("a SUCCESS with an empty response is uncertain, and refused tools are reported once with the larger count", async () => {
  const fake = await fakeCli([
    { lines: [init, refusedTool, result("SUCCESS", "")], stderr: autoDenied },
    { lines: [init, refusedTool, refusedTool, ...success("done").slice(1)], stderr: autoDenied },
  ]);
  try {
    const reports: Array<[string, number, boolean]> = [];
    const runtime = await runtimeFor(fake, { onPermissionDenied: (id, count, completed) => reports.push([id, count, completed]) });
    const id = await runtime.createSession("/tmp", "Persona");
    const refused = await failure(runtime.runTurn(id, "write b.txt", chat));
    assert.equal(refused.kind, "uncertain");
    assert.equal(refused.replaySafe, false);
    assert.equal(refused.notice, antigravityRefusedToolNotice);
    const events = await collect(runtime.runTurn(conversation, "write two", chat));
    assert.deepEqual(events.at(-1), { type: "answer", text: "done" });
    assert.deepEqual(reports, [[conversation, 1, false], [conversation, 2, true]]);
  } finally { await fake.cleanup(); }
});

test("an idle Turn times out and a cancelled Turn reports cancelled", async () => {
  const fake = await fakeCli([{ lines: [init], hang: true }, { lines: [init], onSigint: [result("INTERRUPTED", "")] }]);
  try {
    const runtime = await runtimeFor(fake, { idleTimeoutMs: 300 });
    const id = await runtime.createSession("/tmp", "Persona");
    assert.equal((await failure(runtime.runTurn(id, "hi", chat))).kind, "timed_out");
    const slow = new AntigravityRuntime({ executable: fake.executable, protectedFiles: [], idleTimeoutMs: 10_000 });
    await slow.resumeSession(conversation, "/tmp", "Persona");
    const pending = failure(slow.runTurn(conversation, "hi", chat));
    await new Promise((resolve) => setTimeout(resolve, 500));
    await slow.cancel(conversation);
    assert.equal((await pending).kind, "cancelled");
  } finally { await fake.cleanup(); }
});

test("a Turn on a fresh session can be cancelled by its streamed conversation ID, which also guards a second Turn", async () => {
  const fake = await fakeCli([{ lines: [init], onSigint: [result("INTERRUPTED", "")] }]);
  try {
    const runtime = await runtimeFor(fake, { idleTimeoutMs: 10_000 });
    const id = await runtime.createSession("/tmp", "Persona");
    const turn = runtime.runTurn(id, "hi", { toolPolicy: { mode: "task", writeRoot: "/tmp/results/1/1" } })[Symbol.asyncIterator]();
    assert.deepEqual((await turn.next()).value, { type: "session", id: conversation });
    await assert.rejects(runtime.resumeSession(conversation, "/tmp", "Persona"), /active turn/);
    const rest = (async () => { try { await turn.next(); } catch (error) { return error; } assert.fail("expected a failure"); })();
    const started = Date.now();
    await runtime.cancel(conversation);
    const error = await rest;
    assert(error instanceof RuntimeFailure);
    assert.equal(error.kind, "cancelled");
    assert.ok(Date.now() - started < 5_000);
    // Both keys are released afterwards.
    await runtime.resumeSession(conversation, "/tmp", "Persona");
  } finally { await fake.cleanup(); }
});

test("a SUCCESS result from a run that exits non-zero is not an answer", async () => {
  const fake = await fakeCli([{ lines: success(), exit: 3 }]);
  try {
    const runtime = await runtimeFor(fake);
    const id = await runtime.createSession("/tmp", "Persona");
    assert.equal((await failure(runtime.runTurn(id, "hi", chat))).kind, "uncertain");
  } finally { await fake.cleanup(); }
});

test("the --settings JSON matches each policy and always denies the runtime home's .env", async () => {
  const fake = await fakeCli([{ lines: success() }]);
  try {
    const env = ["read_file(/home/inoai-connect/.env)", "write_file(/home/inoai-connect/.env)"];
    const ask = ["write_file(*)", "command(*)", "read_url(*)", "execute_url(*)", "mcp(*)"];
    const normal = await runtimeFor(fake);
    assert.deepEqual(normal.settingsFor({ mode: "chat" }, ["/p"]), { agentMode: "", permissions: { ask, deny: env } });
    assert.deepEqual((await runtimeFor(fake, { mode: "accept-edits" })).settingsFor({ mode: "chat" }, ["/p"]),
      { agentMode: "accept-edits", permissions: { ask: ask.slice(1), deny: env } });
    assert.deepEqual((await runtimeFor(fake, { mode: "auto" })).settingsFor({ mode: "chat" }, ["/p"]), { agentMode: "auto", permissions: { deny: env } });
    // Task Runs ignore ANTIGRAVITY_MODE, pin request-review, and deny the project explicitly.
    assert.deepEqual((await runtimeFor(fake, { mode: "auto" })).settingsFor({ mode: "task", writeRoot: "/home/inoai-connect/results/4/9" }, ["/p", "/private/p", "/p"]), {
      agentMode: "", toolPermission: "request-review",
      permissions: { allow: ["write_file(/home/inoai-connect/results/4/9)"],
        deny: ["command(*)", "mcp(*)", "read_url(*)", "execute_url(*)", "write_file(/p)", "write_file(/private/p)", ...env] },
    });
    const readOnly = { agentMode: "", toolPermission: "request-review", permissions: { deny: ["command(*)", "write_file(*)", "mcp(*)", "read_url(*)", "execute_url(*)", ...env] } };
    assert.deepEqual(normal.settingsFor({ mode: "read-only" }, ["/p"]), readOnly);
    assert.deepEqual(normal.settingsFor(undefined, ["/p"]), readOnly);
    // The settings reach argv unchanged; a Turn without a policy is read-only.
    const id = await normal.createSession("/tmp", "Persona");
    await collect(normal.runTurn(id, "hi"));
    const [call] = await fake.calls();
    assert.deepEqual(settingsArg(call), readOnly);
  } finally { await fake.cleanup(); }
});

test("a Task Run denies the project by its configured and real path and allows the real result folder", async () => {
  const fake = await fakeCli([{ lines: success() }]);
  const root = await realpath(await mkdtemp(join(tmpdir(), "inoai-agy-paths-")));
  try {
    await mkdir(join(root, "project"));
    await mkdir(join(root, "home", "results", "1", "1"), { recursive: true });
    await symlink(join(root, "project"), join(root, "project-link"));
    await symlink(join(root, "home"), join(root, "home-link"));
    const runtime = await runtimeFor(fake);
    const id = await runtime.createSession(join(root, "project-link"), "Persona");
    await collect(runtime.runTurn(id, "hi", { toolPolicy: { mode: "task", writeRoot: join(root, "home-link", "results", "1", "1") } }));
    const permissions = settingsArg((await fake.calls())[0]).permissions as { allow: string[]; deny: string[] };
    assert.deepEqual(permissions.allow, [`write_file(${join(root, "home-link", "results", "1", "1")})`, `write_file(${join(root, "home", "results", "1", "1")})`]);
    assert.ok(permissions.deny.includes(`write_file(${join(root, "project-link")})`));
    assert.ok(permissions.deny.includes(`write_file(${join(root, "project")})`));
  } finally {
    await rm(root, { recursive: true, force: true });
    await fake.cleanup();
  }
});

test("connect refuses a missing CLI, a signed-out CLI, and an unlisted model, and checks models only when one is set", async () => {
  const missing = AntigravityRuntime.connect({ executable: join(tmpdir(), "no-such-agy"), protectedFiles: [] });
  await assert.rejects(missing, /Antigravity CLI is unavailable/);
  const signedOut = await fakeCli([], { version: 0, login: 1, models: [] });
  try {
    await assert.rejects(AntigravityRuntime.connect({ executable: signedOut.executable, protectedFiles: [] }), /Antigravity sign-in is required/);
  } finally { await signedOut.cleanup(); }
  const fake = await fakeCli([]);
  try {
    await assert.rejects(AntigravityRuntime.connect({ executable: fake.executable, protectedFiles: [], model: "gemini-9" }), (error: Error) => {
      assert.match(error.message, /ANTIGRAVITY_MODEL is not listed by agy models/);
      assert.equal(error.message.includes("gemini-9"), false);
      return true;
    });
    assert.ok(await AntigravityRuntime.connect({ executable: fake.executable, protectedFiles: [], model: "gemini-4-hydrogen-high" }));
    const before = (await fake.calls()).length;
    assert.ok(await AntigravityRuntime.connect({ executable: fake.executable, protectedFiles: [] }));
    assert.deepEqual((await fake.calls()).slice(before).map((call) => call.argv[0]), ["--version", "login"]);
  } finally { await fake.cleanup(); }
});

test("a Memory Review runs tool-free in a removed temporary folder with no conversation and returns the response", async () => {
  const fake = await fakeCli([{ lines: success("{\"recap\":\"r\",\"actions\":[]}") }]);
  try {
    const runtime = await runtimeFor(fake, { model: "gemini-4-hydrogen-high" });
    assert.equal(await runtime.review("Review these messages."), "{\"recap\":\"r\",\"actions\":[]}\n");
    const [call] = await fake.calls();
    assert.equal(call.argv.includes("--conversation"), false);
    assert.match(call.cwd, /inoai-agy-review-/);
    await assert.rejects(stat(call.cwd));
    assert.deepEqual(settingsArg(call), { agentMode: "", toolPermission: "request-review", permissions: { deny: [
      "command(*)", "write_file(*)", "read_file(*)", "read_url(*)", "execute_url(*)", "mcp(*)",
      "read_file(/home/inoai-connect/.env)", "write_file(/home/inoai-connect/.env)",
    ] } });
    assert.equal(call.argv.join(" ").includes("Review these messages"), false);
    const text = (JSON.parse(call.stdin) as { message: { content: { text: string }[] } }).message.content[0].text;
    assert.match(text, /^\[inoai review instructions \(not a user message\)\]\n/);
    assert.match(text, /\n\nReview these messages\.$/);
  } finally { await fake.cleanup(); }
});

test("a Memory Review fails closed on any tool step and maps other failures as replay-safe", async () => {
  const toolStep = { event: "step_update", step_update: { step_index: 2, state: "ACTIVE", step_type: "tool", tool_name: "read_file" } };
  const fake = await fakeCli([
    { lines: [init, toolStep, ...success("leaked").slice(1)] },
    { lines: [{ event: "result", result: { conversation_id: "", status: "ERROR", response: "", error: "authentication required" } }], exit: 1 },
    { lines: [init, result("SUCCESS", " ")] },
    { lines: [init], hang: true },
  ]);
  try {
    const runtime = await runtimeFor(fake, { reviewTimeoutMs: 400 });
    for (const kind of ["uncertain", "authentication", "uncertain", "timed_out"]) {
      await assert.rejects(runtime.review("x"), (error: unknown) => {
        assert(error instanceof RuntimeFailure);
        assert.equal(error.kind, kind);
        assert.equal(error.replaySafe, true);
        return true;
      });
    }
    const aborted = new AbortController();
    aborted.abort();
    await assert.rejects(runtime.review("x", { signal: aborted.signal }), (error: unknown) => error instanceof RuntimeFailure && error.kind === "cancelled");
  } finally { await fake.cleanup(); }
});

test("through the conversation worker, a first Turn rebinds SQLite and refused tools post the Antigravity notices", async () => {
  const fake = await fakeCli([
    { lines: [init, refusedTool, refusedTool, ...success("Plain answer").slice(1)] },
    { lines: [init, refusedTool, result("SUCCESS", "")] },
  ]);
  const project = await mkdtemp(join(tmpdir(), "inoai-agy-worker-"));
  const home = await bootstrapRuntimeHome(project);
  const database = openDatabase(home);
  try {
    const owner = upsertUser(database, { transport: "discord", workspace_id: "guild", external_user_id: "owner", display_name: null, role: "owner", state: "active" })!;
    const session = createSession(database, { user_id: owner.id, transport: "discord", workspace_id: "guild", parent_conversation_id: "channel", conversation_id: "thread", initiating_external_message_id: "first", agent_provider: "antigravity", agent_session_id: "pending:first", project_path: project });
    const sends: unknown[][] = [];
    const transport = { async sendMessage(...args: unknown[]) { sends.push(args); return `discord-${sends.length}`; }, async showWorking() {} };
    const runtime = new AntigravityRuntime({ executable: fake.executable, protectedFiles: [home.envFile], idleTimeoutMs: 5_000,
      onPermissionDenied: antigravityPermissionDenialNotifier(sqliteStore(database), transport as never) });
    const worker = new ConversationWorker(sqliteStore(database), home, runtime, "antigravity", () => {}, transport);
    for (const id of ["first", "second"]) {
      archiveMessage(database, { session_id: session.id, transport: "discord", workspace_id: "guild", external_message_id: id, external_author_id: "owner", user_id: owner.id, direction: "user", body: id, reply_to_external_message_id: null, in_reply_to_message_id: null });
    }
    worker.wake();
    for (let i = 0; i < 500 && sends.length < 4; i++) { await worker.idle(); await new Promise((resolve) => setTimeout(resolve, 5)); }
    await worker.idle();
    assert.equal(getSession(database, session.id)!.agent_session_id, conversation);
    const calls = (await fake.calls()).filter((call) => call.argv.includes("--input-format"));
    assert.equal(calls[1].argv[calls[1].argv.indexOf("--conversation") + 1], conversation);
    assert.deepEqual(settingsArg(calls[0]), { agentMode: "", permissions: { ask: ["write_file(*)", "command(*)", "read_url(*)", "execute_url(*)", "mcp(*)"],
      deny: [`read_file(${home.envFile})`, `write_file(${home.envFile})`] } });
    const bodies = sends.map((args) => args[1]);
    assert.ok(bodies.includes("Plain answer"));
    assert.ok(bodies.includes("Antigravity skipped some tool calls that need approval and answered without them."));
    assert.ok(bodies.some((body) => typeof body === "string" && body.startsWith("Antigravity permission request declined")));
    // The refused-tool Turn archives the clear notice, never the generic "can't confirm" one.
    const archived = listMessages(database, session.id).filter((row) => row.direction === "agent").map((row) => row.body);
    assert.ok(archived.includes(antigravityRefusedToolNotice));
    assert.equal(archived.some((body) => body.startsWith("I can't confirm whether that turn completed")), false);
    const events = database.prepare("SELECT detail, created_by FROM events WHERE event_type = 'approval_unsupported' ORDER BY id").all();
    assert.deepEqual(events.map((row) => ({ ...row })), [
      { detail: "declined: no safe action preview; turn=completed; denials=2", created_by: "runtime:antigravity" },
      { detail: "declined: no safe action preview; turn=failed; denials=1", created_by: "runtime:antigravity" },
    ]);
    assert.ok(listMessages(database, session.id).some((row) => row.direction === "agent" && row.body === "Plain answer"));
  } finally {
    database.close();
    await rm(project, { recursive: true, force: true });
    await fake.cleanup();
  }
});
