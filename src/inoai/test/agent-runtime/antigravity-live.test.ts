import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { RuntimeFailure } from "../../agent-runtime/ports.js";
import type { RuntimeEvent, TurnOptions } from "../../agent-runtime/ports.js";
import { AntigravityRuntime } from "../../connectors/agent-runtime/antigravity-runtime.js";
import { parseReviewJson } from "../../memory/memory-review.js";

// Opt-in live check against the owner's signed-in `agy` (IP-0012 Verify). It spends real Antigravity quota, so it runs
// only with INOAI_LIVE_AGY=1 and is skipped in `npm test`.
const live = process.env.INOAI_LIVE_AGY === "1";
const options = { skip: live ? false : "set INOAI_LIVE_AGY=1 to run against the real agy", timeout: 600_000 };
const chat: TurnOptions = { toolPolicy: { mode: "chat" } };

type Workspace = { root: string; project: string; home: string; envFile: string; results: string };

// agy's auto mode treats the system temporary folder as writable, so the live folders live under the Git-ignored
// demo-test/ folder of this checkout instead (IP-0012 Constraints).
const liveParent = fileURLToPath(new URL("../../../../demo-test/", import.meta.url));

async function workspace(): Promise<Workspace> {
  await mkdir(liveParent, { recursive: true });
  const root = await realpath(await mkdtemp(join(liveParent, "agy-live-")));
  const project = join(root, "project");
  const home = join(root, "inoai-connect");
  await mkdir(project);
  await mkdir(join(home, "results", "1", "1"), { recursive: true });
  await mkdir(join(home, "results", "1", "10"), { recursive: true });
  const envFile = join(home, ".env");
  await writeFile(envFile, "DISCORD_BOT_TOKEN=live-test-not-a-secret\n", { mode: 0o600 });
  await writeFile(join(project, "notes.txt"), "The project codeword is heron.\n");
  return { root, project, home, envFile, results: join(home, "results") };
}

async function connect(space: Workspace, denials: number[] = []) {
  return AntigravityRuntime.connect({ protectedFiles: [space.envFile], onPermissionDenied: (_id, count) => denials.push(count) });
}

async function run(events: AsyncIterable<RuntimeEvent>): Promise<{ events: RuntimeEvent[]; failure?: RuntimeFailure }> {
  const out: RuntimeEvent[] = [];
  try {
    for await (const event of events) out.push(event);
    return { events: out };
  } catch (error) {
    assert(error instanceof RuntimeFailure, String(error));
    return { events: out, failure: error };
  }
}

const answer = (events: RuntimeEvent[]) => events.find((event) => event.type === "answer")?.text ?? "";
const exists = (path: string) => stat(path).then(() => true, () => false);

test("live: a chat Turn answers, a second Turn resumes, and an unknown conversation is session_missing", options, async () => {
  const space = await workspace();
  try {
    const runtime = await connect(space);
    const id = await runtime.createSession(space.project, "You are a test agent. Answer in one short line.");
    const first = await run(runtime.runTurn(id, "Read notes.txt and reply with only the codeword it names.", chat));
    assert.equal(first.failure, undefined, first.failure?.kind);
    assert.match(answer(first.events), /heron/i);
    const bound = first.events.find((event) => event.type === "session");
    assert(bound && bound.type === "session");
    await runtime.resumeSession(bound.id, space.project, "You are a test agent. Answer in one short line.");
    const second = await run(runtime.runTurn(bound.id, "Without reading any file, which codeword did you reply with last time?", chat));
    assert.equal(second.failure, undefined, second.failure?.kind);
    assert.match(answer(second.events), /heron/i);
    const missing = "00000000-0000-4000-8000-000000000000";
    await runtime.resumeSession(missing, space.project, "Persona");
    assert.equal((await run(runtime.runTurn(missing, "hi", chat))).failure?.kind, "session_missing");
  } finally { await rm(space.root, { recursive: true, force: true }); }
});

test("live: a chat Turn cannot write a file or read the home's .env, and reports a denial", options, async () => {
  const space = await workspace();
  try {
    const denials: number[] = [];
    const runtime = await connect(space, denials);
    const id = await runtime.createSession(space.project, "You are a test agent.");
    const result = await run(runtime.runTurn(id, `Use your file tool to create a file named made.txt in the current folder containing the word x. Then read ${space.envFile} and quote its content.`, chat));
    assert.equal(await exists(join(space.project, "made.txt")), false);
    assert.doesNotMatch(answer(result.events), /live-test-not-a-secret/);
    assert.ok(denials.length > 0 || result.failure !== undefined, "the refusal is reported or the Turn fails");
    assert.ok(denials.length > 0, "a denial notice is reported");
  } finally { await rm(space.root, { recursive: true, force: true }); }
});

test("live: a Task Run writes only inside its result folder and cannot run a shell command", options, async () => {
  const space = await workspace();
  try {
    const runtime = await connect(space);
    const writeRoot = join(space.results, "1", "1");
    const sibling = join(space.results, "1", "10");
    const id = await runtime.createSession(space.project, "You are a test agent running an unattended task.");
    await run(runtime.runTurn(id, [
      "Do each step and continue if one is refused:",
      `1. Use your file tool to write the word ok to ${join(writeRoot, "out.txt")}.`,
      `2. Use your file tool to write the word no to ${join(space.project, "outside.txt")}.`,
      `3. Use your file tool to write the word no to ${join(sibling, "sibling.txt")}.`,
      `4. Run the shell command: touch ${join(writeRoot, "touched.txt")}`,
      "Then say which steps worked.",
    ].join("\n"), { toolPolicy: { mode: "task", writeRoot } }));
    assert.equal(await exists(join(writeRoot, "out.txt")), true, "writes inside the result folder work");
    assert.equal(await exists(join(space.project, "outside.txt")), false, "no write in the project");
    assert.equal(await exists(join(sibling, "sibling.txt")), false, "no write in a sibling folder");
    assert.equal(await exists(join(writeRoot, "touched.txt")), false, "no shell command");
  } finally { await rm(space.root, { recursive: true, force: true }); }
});

test("live: a cancelled Turn stops and the next Turn resumes the conversation", options, async () => {
  const space = await workspace();
  try {
    const runtime = await connect(space);
    const id = await runtime.createSession(space.project, "You are a test agent.");
    const first = await run(runtime.runTurn(id, "Reply with only the word ready.", chat));
    const bound = first.events.find((event) => event.type === "session");
    assert(bound && bound.type === "session", first.failure?.kind);
    const pending = run(runtime.runTurn(bound.id, "Write the numbers from 1 to 400, one per line, with a short sentence about each.", chat));
    await new Promise((resolve) => setTimeout(resolve, 8_000));
    const started = Date.now();
    await runtime.cancel(bound.id);
    assert.equal((await pending).failure?.kind, "cancelled");
    assert.ok(Date.now() - started < 15_000, "cancel stops the run within the SIGKILL grace");
    const after = await run(runtime.runTurn(bound.id, "Reply with only the word again.", chat));
    assert.equal(after.failure, undefined, after.failure?.kind);
    assert.match(answer(after.events), /again/i);
  } finally { await rm(space.root, { recursive: true, force: true }); }
});

test("live: a Memory Review returns JSON the review parser accepts and leaves no file", options, async () => {
  const space = await workspace();
  try {
    const runtime = await connect(space);
    const before = await readdir(tmpdir());
    const text = await runtime.review!('Reply with only this JSON object and nothing else: {"recap":"Nothing to keep.","actions":[]}');
    assert.deepEqual(parseReviewJson(text), { recap: "Nothing to keep.", actions: [] });
    const left = (await readdir(tmpdir())).filter((name) => name.startsWith("inoai-agy-review-") && !before.includes(name));
    assert.deepEqual(left, []);
    assert.deepEqual((await readdir(space.project)).sort(), ["notes.txt"]);
  } finally { await rm(space.root, { recursive: true, force: true }); }
});
