import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { RuntimeFailure, reviewInstructions } from "../../agent-runtime/ports.js";
import type {
  AgentHistoryEntry, AgentHistoryRow, AgentHistorySession, AgentHistoryStore, RuntimeEvent, RuntimeFailureKind, ToolApprovalOutcome,
  ToolApprovalPreview, ToolApprovals, TurnOptions,
} from "../../agent-runtime/ports.js";
import { localToolDefinitions, toolText } from "../../connectors/agent-runtime/local-tools.js";
import { createOpenAICompatibleClient } from "../../connectors/agent-runtime/openai-compatible-client.js";
import {
  OpenAICompatibleRuntime, openAiCompatibleAuthenticationNotice, openAiCompatibleChangedSuffix, openAiCompatibleContextNotice,
  openAiCompatibleDeclinedNotice, openAiCompatibleLengthNotice, openAiCompatibleRequestRejectedNotice, openAiCompatibleStepLimitNotice,
  openAiCompatibleStopNotices, openAiCompatibleStubs, openAiCompatibleTimeLimitNotice, openAiCompatibleToolText,
} from "../../connectors/agent-runtime/openai-compatible-runtime.js";
import type { OpenAICompatibleRuntimeOptions } from "../../connectors/agent-runtime/openai-compatible-runtime.js";
import { addUsage, runRuntimeTurn } from "../../conversation/runtime-turn.js";
import type { Usage } from "../../conversation/runtime-turn.js";

const sentinel = "sk-SENTINELbodytext0123456789abcdef";
const model = "moonshotai/kimi-k3.1-pro";
const instructions = "You are the test agent.";

// ---- Fake SSE endpoint ----

type Reply =
  | { sse: string[]; before?: () => void }
  | { status: number; body?: string }
  | { network: true }
  | { hang: string[] };

const data = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
const doneLine = "data: [DONE]\n\n";
const usageChunk = (prompt: number, completion: number, cached?: number, reasoning?: number) => data({
  choices: [],
  usage: { prompt_tokens: prompt, completion_tokens: completion,
    ...(cached !== undefined ? { prompt_tokens_details: { cached_tokens: cached } } : {}),
    ...(reasoning !== undefined ? { completion_tokens_details: { reasoning_tokens: reasoning } } : {}) },
});

function text(content: string, finish: string | null = "stop", usage = usageChunk(10, 5)): Reply {
  const pieces = content.length > 1 ? [content.slice(0, 1), content.slice(1)] : [content];
  return { sse: [
    ...pieces.map((piece) => data({ choices: [{ index: 0, delta: { role: "assistant", content: piece } }] })),
    ...(finish ? [data({ choices: [{ index: 0, delta: {}, finish_reason: finish }] })] : []),
    usage, doneLine,
  ] };
}

type Call = { id?: string; name: string; args: unknown };

function tools(calls: Call[], options: { finish?: string | null; reasoning?: string; content?: string; usage?: string; before?: () => void } = {}): Reply {
  const finish = options.finish === undefined ? "tool_calls" : options.finish;
  const events: string[] = [];
  if (options.reasoning) events.push(data({ choices: [{ index: 0, delta: { reasoning_content: options.reasoning } }] }));
  if (options.content) events.push(data({ choices: [{ index: 0, delta: { content: options.content } }] }));
  calls.forEach((call, index) => {
    const args = typeof call.args === "string" ? call.args : JSON.stringify(call.args);
    const half = Math.floor(args.length / 2);
    events.push(data({ choices: [{ index: 0, delta: { tool_calls: [{ index, ...(call.id ? { id: call.id } : {}), type: "function", function: { name: call.name, arguments: args.slice(0, half) } }] } }] }));
    events.push(data({ choices: [{ index: 0, delta: { tool_calls: [{ index, function: { arguments: args.slice(half) } }] } }] }));
  });
  if (finish) events.push(data({ choices: [{ index: 0, delta: {}, finish_reason: finish }] }));
  events.push(options.usage ?? usageChunk(10, 5), doneLine);
  return { sse: events, ...(options.before ? { before: options.before } : {}) };
}

type RequestBody = { model: string; messages: Array<Record<string, unknown>>; max_tokens: number; tools?: unknown; tool_choice?: string; reasoning_effort?: string; stream: boolean };

function endpoint(replies: Reply[]) {
  const bodies: RequestBody[] = [];
  const fetch = async (_input: string, init: RequestInit): Promise<Response> => {
    bodies.push(JSON.parse(String(init.body)) as RequestBody);
    const reply = replies.shift();
    assert(reply, "unexpected request");
    if ("network" in reply) throw new TypeError("fetch failed");
    if ("status" in reply) return new Response(reply.body ?? "", { status: reply.status });
    const sse = "sse" in reply ? reply.sse : reply.hang;
    if ("sse" in reply) reply.before?.();
    const signal = init.signal;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of sse) controller.enqueue(new TextEncoder().encode(chunk));
        if ("sse" in reply) controller.close();
        else signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")), { once: true });
      },
    });
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  return { bodies, replies, client: createOpenAICompatibleClient({ baseUrl: "http://127.0.0.1:9/v1", fetch }) };
}

// ---- Fake history store and approvals ----

class MemoryHistory implements AgentHistoryStore {
  session: AgentHistorySession | undefined;
  creates = 0;
  appends: AgentHistoryEntry[][] = [];
  rows: AgentHistoryRow[] = [];
  failAppend = false;

  async readOrCreateHistorySession(_sessionId: number, _agentSessionId: string, initial: AgentHistorySession): Promise<AgentHistorySession> {
    if (!this.session) {
      this.creates++;
      this.session = initial;
    }
    return this.session;
  }

  async listHistory(): Promise<AgentHistoryRow[]> { return this.rows.map((row) => ({ ...row })); }

  async appendHistory(_sessionId: number, _agentSessionId: string, entries: AgentHistoryEntry[]): Promise<void> {
    if (this.failAppend) throw new Error("disk full");
    this.appends.push(entries);
    for (const entry of entries) this.rows.push({ ...entry, ordinal: this.rows.length + 1 });
  }
}

type ApprovalHandler = (preview: ToolApprovalPreview, signal: AbortSignal) => Promise<ToolApprovalOutcome> | ToolApprovalOutcome;

class FakeApprovals implements ToolApprovals {
  requests: Array<{ agentSessionId: string; preview: ToolApprovalPreview; signal: AbortSignal }> = [];
  constructor(private readonly handlers: ApprovalHandler[] = []) {}
  async request(agentSessionId: string, preview: ToolApprovalPreview, signal: AbortSignal): Promise<ToolApprovalOutcome> {
    this.requests.push({ agentSessionId, preview, signal });
    const handler = this.handlers.shift();
    assert(handler, "unexpected approval request");
    return handler(preview, signal);
  }
}

const untilAborted = (signal: AbortSignal) => new Promise<ToolApprovalOutcome>((resolve) => {
  if (signal.aborted) resolve("failed");
  signal.addEventListener("abort", () => resolve("failed"), { once: true });
});

// ---- Fixture ----

type Fixture = { project: string; home: string; cleanup: () => Promise<void> };

async function fixture(): Promise<Fixture> {
  const base = await mkdtemp(join(tmpdir(), "inoai-openai-runtime-"));
  const project = join(base, "project");
  const home = join(project, ".inoai-connect");
  await mkdir(home, { recursive: true });
  await writeFile(join(project, "a.txt"), "alpha\n");
  await writeFile(join(project, "b.txt"), "bravo\n");
  return { project, home, cleanup: () => rm(base, { recursive: true, force: true }) };
}

type Setup = {
  runtime: OpenAICompatibleRuntime; history: MemoryHistory; approvals: FakeApprovals; bodies: RequestBody[]; replies: Reply[]; sessionId: string; f: Fixture;
};

async function setup(replies: Reply[], options: Omit<Partial<OpenAICompatibleRuntimeOptions>, "approvals"> & { approvals?: ApprovalHandler[] } = {}): Promise<Setup> {
  const f = await fixture();
  const { client, bodies } = endpoint(replies);
  const history = new MemoryHistory();
  const approvals = new FakeApprovals(options.approvals);
  const { approvals: _ignored, ...rest } = options;
  const runtime = new OpenAICompatibleRuntime({
    client, history, approvals, resolveSessionId: async () => 1, runtimeHomePath: f.home, model, maxTokens: 16_384, ...rest,
  });
  const sessionId = await runtime.createSession(f.project, instructions);
  return { runtime, history, approvals, bodies, replies, sessionId, f };
}

type Collected = { events: RuntimeEvent[]; answer?: string; error?: unknown };

async function collect(events: AsyncIterable<RuntimeEvent>): Promise<Collected> {
  const result: Collected = { events: [] };
  try {
    for await (const event of events) {
      result.events.push(event);
      if (event.type === "answer") result.answer = event.text;
    }
  } catch (error) {
    result.error = error;
  }
  return result;
}

const chat: TurnOptions = { toolPolicy: { mode: "chat" } };

function failureOf(result: Collected): { kind: RuntimeFailureKind; replaySafe: boolean; notice?: string } {
  assert(result.error instanceof RuntimeFailure, `expected RuntimeFailure, got ${String(result.error)}`);
  assert(!String(result.error.message).includes(sentinel));
  assert(!(result.error.notice ?? "").includes(sentinel));
  return { kind: result.error.kind, replaySafe: result.error.replaySafe, ...(result.error.notice ? { notice: result.error.notice } : {}) };
}

const storedTurn = (history: MemoryHistory, index = 0) => JSON.parse(history.appends[index]![1]!.contentJson) as Array<Record<string, unknown>>;

// ---- Turn tests ----

test("a plain answer sends one leading system message, the tools, and stores one Turn", async () => {
  const s = await setup([text("Hello there")], { reasoningEffort: "high" });
  try {
    const result = await collect(s.runtime.runTurn(s.sessionId, "hi", chat));
    assert.equal(result.answer, "Hello there");
    assert.deepEqual(result.events.filter((event) => event.type === "progress").map((event) => event.type === "progress" && event.text).join(""), "Hello there");
    const body = s.bodies[0]!;
    assert.equal(body.model, model);
    assert.equal(body.max_tokens, 16_384);
    assert.equal(body.stream, true);
    assert.equal(body.reasoning_effort, "high");
    assert.equal(body.tool_choice, "auto");
    assert.deepEqual(body.tools, JSON.parse(JSON.stringify(localToolDefinitions)));
    assert.deepEqual(body.messages, [{ role: "system", content: instructions }, { role: "user", content: "hi" }]);
    assert.equal(s.history.creates, 1);
    assert.deepEqual(s.history.session, { systemJson: JSON.stringify(instructions), toolsJson: JSON.stringify(localToolDefinitions), model });
    assert.equal(s.history.appends.length, 1);
    assert.deepEqual(s.history.appends[0], [
      { role: "user", model: null, contentJson: JSON.stringify("hi") },
      { role: "assistant", model, contentJson: JSON.stringify([{ role: "assistant", content: "Hello there" }]) },
    ]);
  } finally { await s.f.cleanup(); }
});

test("streamed tool-call fragments are reassembled, stop with tool calls is a tool round, and replay rebuilds the exact messages", async () => {
  const s = await setup([
    // No id on the first call: the client generates one. finish_reason "stop" with tool calls is still a tool round.
    tools([{ name: "read_file", args: { path: "a.txt" } }, { id: "call_b", name: "read_file", args: { path: "b.txt" } }], { finish: "stop", reasoning: "think 1" }),
    tools([{ id: "call_c", name: "list_dir", args: {} }], { reasoning: "think 2" }),
    text("Done reading"),
    text("Second answer"),
  ]);
  try {
    const first = await collect(s.runtime.runTurn(s.sessionId, "read both", chat));
    assert.equal(first.answer, "Done reading");
    assert.equal(s.bodies.length, 3);
    const round2 = s.bodies[1]!.messages;
    const assistant1 = round2[2]!;
    const calls = assistant1.tool_calls as Array<{ id: string; function: { name: string; arguments: string } }>;
    assert.equal(calls.length, 2);
    assert.match(calls[0]!.id, /^call_/);
    assert.equal(calls[0]!.function.arguments, JSON.stringify({ path: "a.txt" }));
    assert.equal(calls[1]!.id, "call_b");
    // reasoning_content is echoed within the Turn.
    assert.equal(assistant1.reasoning_content, "think 1");
    assert.deepEqual(round2[3], { role: "tool", tool_call_id: calls[0]!.id, content: "alpha" });
    assert.deepEqual(round2[4], { role: "tool", tool_call_id: "call_b", content: "bravo" });
    assert.equal(s.bodies[2]!.messages[5]!.reasoning_content, "think 2");
    // Exactly one system message in every request.
    for (const body of s.bodies) assert.equal(body.messages.filter((message) => message.role === "system").length, 1);

    // Storage: one append, no reasoning_content anywhere.
    assert.equal(s.history.appends.length, 1);
    const stored = storedTurn(s.history);
    assert.deepEqual(stored.map((message) => message.role), ["assistant", "tool", "tool", "assistant", "tool", "assistant"]);
    assert(!s.history.appends[0]![1]!.contentJson.includes("reasoning_content"));
    assert(!s.history.appends[0]![1]!.contentJson.includes("think"));

    // The next Turn replays the exact list (without reasoning) between the system message and the new user message.
    const second = await collect(s.runtime.runTurn(s.sessionId, "again", chat));
    assert.equal(second.answer, "Second answer");
    const replayed = s.bodies[3]!.messages;
    const strip = (message: Record<string, unknown>) => {
      const { reasoning_content: _drop, ...rest } = message;
      return rest;
    };
    assert.deepEqual(replayed, [
      { role: "system", content: instructions },
      { role: "user", content: "read both" },
      ...s.bodies[2]!.messages.slice(2).map(strip),
      { role: "assistant", content: "Done reading" },
      { role: "user", content: "again" },
    ]);
    assert.equal(s.history.appends.length, 2);
    assert.equal(s.history.creates, 1);
  } finally { await s.f.cleanup(); }
});

test("after an instruction change, the next request has one leading system message with the new text", async () => {
  const s = await setup([text("one"), text("two")]);
  try {
    await collect(s.runtime.runTurn(s.sessionId, "first", chat));
    await s.runtime.resumeSession(s.sessionId, s.f.project, "You are the reviewer role.");
    await collect(s.runtime.runTurn(s.sessionId, "second", chat));
    const messages = s.bodies[1]!.messages;
    assert.deepEqual(messages.filter((message) => message.role === "system"), [{ role: "system", content: "You are the reviewer role." }]);
    assert.equal(messages[0]!.role, "system");
    // The audit record keeps the first Turn's frozen text.
    assert.equal(s.history.session?.systemJson, JSON.stringify(instructions));
  } finally { await s.f.cleanup(); }
});

test("a runtime call with no toolPolicy gets read-only mode", async () => {
  const s = await setup([
    tools([{ id: "w", name: "write_file", args: { path: "new.txt", content: "x" } }, { id: "s", name: "run_shell", args: { command: "echo hi" } },
      { id: "r", name: "read_file", args: { path: "a.txt" } }]),
    text("ok"),
  ]);
  try {
    const result = await collect(s.runtime.runTurn(s.sessionId, "try"));
    assert.equal(result.answer, "ok");
    const toolMessages = s.bodies[1]!.messages.filter((message) => message.role === "tool");
    assert.deepEqual(toolMessages.map((message) => message.content), [toolText.writeNotAllowed, toolText.shellNotAllowed, "alpha"]);
    assert.equal(s.approvals.requests.length, 0);
    await assert.rejects(readFile(join(s.f.project, "new.txt")));
    assert.deepEqual(result.events.filter((event) => event.type === "tool_denials"), [{ type: "tool_denials", count: 2 }]);
    // The denial event comes before the answer.
    assert.equal(result.events.at(-1)?.type, "answer");
  } finally { await s.f.cleanup(); }
});

test("approved write, edit, and shell run once with mapped previews and the Turn signal", async () => {
  const s = await setup([
    tools([{ id: "w", name: "write_file", args: { path: "new.txt", content: "new\n" } }, { id: "e", name: "edit_file", args: { path: "a.txt", old_string: "alpha", new_string: "ALPHA" } },
      { id: "s", name: "run_shell", args: { command: "echo shell-ran" } }]),
    text("changed"),
  ], { approvals: [() => "approved", () => "approved", () => "approved"] });
  try {
    const result = await collect(s.runtime.runTurn(s.sessionId, "change", chat));
    assert.equal(result.answer, "changed");
    assert.equal(await readFile(join(s.f.project, "new.txt"), "utf8"), "new\n");
    assert.equal(await readFile(join(s.f.project, "a.txt"), "utf8"), "ALPHA\n");
    const [write, edit, shell] = s.approvals.requests;
    assert.equal(write!.agentSessionId, s.sessionId);
    assert.equal(write!.preview.kind, "write");
    assert(write!.preview.kind === "write" && write!.preview.path.endsWith("new.txt") && write!.preview.diff.includes("+new"));
    assert(edit!.preview.kind === "edit" && edit!.preview.diff.includes("-alpha") && edit!.preview.diff.includes("+ALPHA"));
    assert.deepEqual(shell!.preview.kind === "command" && { command: shell!.preview.command }, { command: "echo shell-ran" });
    assert(shell!.preview.kind === "command" && shell!.preview.cwd.length > 0);
    const toolMessages = s.bodies[1]!.messages.filter((message) => message.role === "tool").map((message) => String(message.content));
    assert.match(toolMessages[0]!, /^Wrote /);
    assert.match(toolMessages[1]!, /^Edited /);
    assert.match(toolMessages[2]!, /^Exit code: 0\nshell-ran/);
    assert.equal(result.events.some((event) => event.type === "tool_denials"), false);
  } finally { await s.f.cleanup(); }
});

test("after a Reject, the rest of the response's changes are refused with no card; reads still run", async () => {
  const s = await setup([
    tools([{ id: "1", name: "write_file", args: { path: "x.txt", content: "x" } }, { id: "2", name: "read_file", args: { path: "a.txt" } },
      { id: "3", name: "edit_file", args: { path: "b.txt", old_string: "bravo", new_string: "B" } }, { id: "4", name: "run_shell", args: { command: "echo no" } }]),
    tools([{ id: "5", name: "write_file", args: { path: "y.txt", content: "y" } }]),
    text("gave up"),
  ], { approvals: [() => "rejected", () => "expired"] });
  try {
    const result = await collect(s.runtime.runTurn(s.sessionId, "change", chat));
    assert.equal(result.answer, "gave up");
    // One card per response: the second response gets a fresh card.
    assert.equal(s.approvals.requests.length, 2);
    const toolMessages = s.bodies[1]!.messages.filter((message) => message.role === "tool").map((message) => message.content);
    assert.deepEqual(toolMessages, [openAiCompatibleToolText.rejected, "alpha", openAiCompatibleToolText.afterDenial, openAiCompatibleToolText.afterDenial]);
    assert.equal(s.bodies[2]!.messages.at(-1)!.content, openAiCompatibleToolText.expired);
    assert.equal(await readFile(join(s.f.project, "b.txt"), "utf8"), "bravo\n");
    await assert.rejects(readFile(join(s.f.project, "x.txt")));
    assert.deepEqual(result.events.filter((event) => event.type === "tool_denials"), [{ type: "tool_denials", count: 4 }]);
  } finally { await s.f.cleanup(); }
});

test("a failed approval blocks the rest; a refused preview gets the fixed too-large text and does not block", async () => {
  const s = await setup([
    tools([{ id: "1", name: "run_shell", args: { command: "echo a" } }, { id: "2", name: "write_file", args: { path: "x.txt", content: "x" } },
      { id: "3", name: "write_file", args: { path: "y.txt", content: "y" } }]),
    tools([{ id: "4", name: "write_file", args: { path: "z.txt", content: "z" } }]),
    text("done"),
  ], { approvals: [() => "refused", () => "refused", () => "failed", () => "failed"] });
  try {
    const result = await collect(s.runtime.runTurn(s.sessionId, "go", chat));
    assert.equal(result.answer, "done");
    const first = s.bodies[1]!.messages.filter((message) => message.role === "tool").map((message) => message.content);
    assert.deepEqual(first, [openAiCompatibleToolText.commandTooLarge, openAiCompatibleToolText.changeTooLarge, openAiCompatibleToolText.approvalFailed]);
    assert.equal(openAiCompatibleToolText.changeTooLarge, "Refused: the change is too large or cannot be shown safely for approval. Make smaller edits.");
    assert.equal(s.bodies[2]!.messages.at(-1)!.content, openAiCompatibleToolText.approvalFailed);
    assert.equal(s.approvals.requests.length, 4);
    assert.deepEqual(result.events.filter((event) => event.type === "tool_denials"), [{ type: "tool_denials", count: 4 }]);
  } finally { await s.f.cleanup(); }
});

test("tool_denials counts only blocked actions, not ordinary tool failures", async () => {
  const s = await setup([
    tools([
      { id: "bad", name: "write_file", args: "{\"path\":" },
      { id: "missing", name: "read_file", args: { path: "missing.txt" } },
      { id: "nomatch", name: "edit_file", args: { path: "b.txt", old_string: "zulu", new_string: "Z" } },
      { id: "protected", name: "read_file", args: { path: ".env" } },
      { id: "outside", name: "read_file", args: { path: "../outside.txt" } },
      { id: "changed", name: "edit_file", args: { path: "a.txt", old_string: "alpha", new_string: "ALPHA" } },
    ]),
    text("done"),
  ], {
    approvals: [async (): Promise<ToolApprovalOutcome> => {
      await writeFile(join(s.f.project, "a.txt"), "changed meanwhile\n");
      return "approved";
    }],
  });
  await writeFile(join(s.f.project, ".env"), "KEY=value\n");
  await writeFile(join(s.f.project, "..", "outside.txt"), "outside\n");
  try {
    const result = await collect(s.runtime.runTurn(s.sessionId, "go", chat));
    assert.equal(result.answer, "done");
    const toolMessages = s.bodies[1]!.messages.filter((message) => message.role === "tool").map((message) => message.content);
    assert.deepEqual(toolMessages, [toolText.invalidArguments, toolText.notFound, toolText.editNoMatch, toolText.protectedPath, toolText.outsideProject,
      toolText.changedAfterPreview]);
    // Blocked: protected path, outside path, and the change after preview. Ordinary failures do not count.
    assert.deepEqual(result.events.filter((event) => event.type === "tool_denials"), [{ type: "tool_denials", count: 3 }]);
  } finally { await s.f.cleanup(); }
});

test("a cancel after the final answer but before the history write stores the stub in place of the answer", async () => {
  const s = await setup([tools([{ id: "r", name: "read_file", args: { path: "a.txt" } }]), text("final answer")]);
  try {
    const result: Collected = { events: [] };
    let usageEvents = 0;
    try {
      for await (const event of s.runtime.runTurn(s.sessionId, "go", chat)) {
        result.events.push(event);
        // The second round's usage arrives after the final response and before the history write.
        if (event.type === "usage" && ++usageEvents === 2) await s.runtime.cancel(s.sessionId);
        if (event.type === "answer") result.answer = event.text;
      }
    } catch (error) {
      result.error = error;
    }
    assert.equal(result.answer, undefined);
    assert.deepEqual(failureOf(result), { kind: "cancelled", replaySafe: false });
    const stored = storedTurn(s.history);
    assert.deepEqual(stored.map((message) => message.role), ["assistant", "tool", "assistant"]);
    assert.deepEqual(stored.at(-1), { role: "assistant", content: openAiCompatibleStubs.cancelled });
    assert(!JSON.stringify(stored).includes("final answer"));
  } finally { await s.f.cleanup(); }
});

test("the 25-request cap does not run the 25th response's tool calls and stores the step stub", async () => {
  const replies: Reply[] = [];
  for (let index = 1; index < 25; index++) replies.push(tools([{ id: `r${index}`, name: "read_file", args: { path: "a.txt" } }]));
  replies.push(tools([{ id: "last", name: "run_shell", args: { command: "echo never" } }]));
  const s = await setup(replies);
  try {
    const result = await collect(s.runtime.runTurn(s.sessionId, "loop", chat));
    assert.equal(s.bodies.length, 25);
    assert.equal(s.approvals.requests.length, 0);
    assert.equal(result.answer, `${openAiCompatibleStepLimitNotice} ${openAiCompatibleChangedSuffix}`);
    const stored = storedTurn(s.history);
    assert.equal(stored.length, 24 * 2 + 1);
    assert.deepEqual(stored.at(-2), { role: "tool", tool_call_id: "r24", content: "alpha" });
    assert.deepEqual(stored.at(-1), { role: "assistant", content: openAiCompatibleStubs.step });
    assert(!JSON.stringify(stored).includes("\"last\""));
  } finally { await s.f.cleanup(); }
});

test("the 30-minute cap (fake clock) stops after a tool round and stores the time stub", async () => {
  const clock = { value: 0 };
  const s = await setup([
    tools([{ id: "r1", name: "read_file", args: { path: "a.txt" } }]),
    tools([{ id: "r2", name: "read_file", args: { path: "b.txt" } }], { before: () => { clock.value += 31 * 60_000; } }),
  ], { now: () => clock.value });
  try {
    const result = await collect(s.runtime.runTurn(s.sessionId, "slow", chat));
    assert.equal(s.bodies.length, 2);
    assert.equal(result.answer, `${openAiCompatibleTimeLimitNotice} ${openAiCompatibleChangedSuffix}`);
    const stored = storedTurn(s.history);
    assert.deepEqual(stored.slice(1), [
      { role: "tool", tool_call_id: "r1", content: "alpha" },
      { role: "assistant", content: "", tool_calls: [{ id: "r2", type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: "b.txt" }) } }] },
      { role: "tool", tool_call_id: "r2", content: openAiCompatibleToolText.notRun },
      { role: "assistant", content: openAiCompatibleStubs.time },
    ]);
  } finally { await s.f.cleanup(); }
});

test("the wall-clock cap aborts a request before any tool round: notice only, nothing stored", async () => {
  const s = await setup([{ hang: [] }], { turnTimeoutMs: 50 });
  try {
    const result = await collect(s.runtime.runTurn(s.sessionId, "slow", chat));
    assert.equal(result.answer, openAiCompatibleTimeLimitNotice);
    assert.equal(s.history.appends.length, 0);
  } finally { await s.f.cleanup(); }
});

test("the wall-clock cap closes a pending approval and stores the time stub", async () => {
  const s = await setup([tools([{ id: "w", name: "write_file", args: { path: "x.txt", content: "x" } }])],
    { turnTimeoutMs: 100, approvals: [(_preview, signal) => untilAborted(signal)] });
  try {
    const result = await collect(s.runtime.runTurn(s.sessionId, "wait", chat));
    assert.equal(s.approvals.requests[0]!.signal.aborted, true);
    assert.equal(result.answer, `${openAiCompatibleTimeLimitNotice} ${openAiCompatibleChangedSuffix}`);
    const stored = storedTurn(s.history);
    assert.deepEqual(stored.slice(1), [{ role: "tool", tool_call_id: "w", content: openAiCompatibleToolText.notRun }, { role: "assistant", content: openAiCompatibleStubs.time }]);
  } finally { await s.f.cleanup(); }
});

for (const [finish, notice, stub] of [["length", openAiCompatibleLengthNotice, openAiCompatibleStubs.length], ["content_filter", openAiCompatibleDeclinedNotice, openAiCompatibleStubs.declined]] as const) {
  test(`${finish} without a tool round answers the notice and stores nothing`, async () => {
    const s = await setup([text("partial", finish)]);
    try {
      const result = await collect(s.runtime.runTurn(s.sessionId, "long", chat));
      assert.equal(result.answer, notice);
      assert.equal(s.history.appends.length, 0);
    } finally { await s.f.cleanup(); }
  });

  test(`${finish} after a tool round stores the stub and adds the changed suffix`, async () => {
    const s = await setup([tools([{ id: "r", name: "read_file", args: { path: "a.txt" } }]), text("partial", finish)]);
    try {
      const result = await collect(s.runtime.runTurn(s.sessionId, "long", chat));
      assert.equal(result.answer, `${notice} ${openAiCompatibleChangedSuffix}`);
      const stored = storedTurn(s.history);
      assert.deepEqual(stored.map((message) => message.role), ["assistant", "tool", "assistant"]);
      assert.deepEqual(stored.at(-1), { role: "assistant", content: stub });
      assert(!JSON.stringify(stored).includes("partial"));
    } finally { await s.f.cleanup(); }
  });
}

test("every stop notice variant is exported for Memory Review", () => {
  assert.equal(openAiCompatibleStopNotices.length, 8);
  assert(openAiCompatibleStopNotices.includes(`${openAiCompatibleLengthNotice} ${openAiCompatibleChangedSuffix}`));
  assert(openAiCompatibleStopNotices.includes(openAiCompatibleDeclinedNotice));
});

// ---- Error mapping ----

const errorCases: Array<{ name: string; reply: Reply; kind: RuntimeFailureKind; replaySafe: boolean; notice?: string }> = [
  { name: "context-length 400", reply: { status: 400, body: `{"error":{"message":"This model's maximum context length is 8192 tokens ${sentinel}"}}` }, kind: "context_exhausted", replaySafe: false, notice: openAiCompatibleContextNotice },
  { name: "generic 400", reply: { status: 400, body: `{"error":"bad model ${sentinel}"}` }, kind: "pre_start", replaySafe: false, notice: openAiCompatibleRequestRejectedNotice },
  { name: "404", reply: { status: 404, body: sentinel }, kind: "pre_start", replaySafe: false, notice: openAiCompatibleRequestRejectedNotice },
  { name: "401", reply: { status: 401, body: sentinel }, kind: "authentication", replaySafe: false },
  { name: "403", reply: { status: 403, body: sentinel }, kind: "authentication", replaySafe: false },
  { name: "429", reply: { status: 429, body: sentinel }, kind: "usage", replaySafe: false },
  { name: "500", reply: { status: 500, body: sentinel }, kind: "pre_start", replaySafe: true },
  { name: "503", reply: { status: 503, body: sentinel }, kind: "pre_start", replaySafe: true },
  { name: "network error", reply: { network: true }, kind: "pre_start", replaySafe: true },
  { name: "SSE error event with no status", reply: { sse: [data({ error: { message: `upstream failed ${sentinel}` } })] }, kind: "pre_start", replaySafe: false, notice: openAiCompatibleRequestRejectedNotice },
  { name: "SSE context-length error event with no status", reply: { sse: [data({ error: { message: "too many tokens" } })] }, kind: "context_exhausted", replaySafe: false, notice: openAiCompatibleContextNotice },
  { name: "context-length text on a 413", reply: { status: 413, body: "maximum context" }, kind: "pre_start", replaySafe: false, notice: openAiCompatibleRequestRejectedNotice },
  { name: "error after stream output", reply: { sse: [data({ choices: [{ index: 0, delta: { content: "par" } }] }), data({ error: { message: sentinel } })] }, kind: "uncertain", replaySafe: false },
];

for (const entry of errorCases) {
  test(`${entry.name} before output maps to ${entry.kind} and stores nothing`, async () => {
    const s = await setup([entry.reply]);
    try {
      const result = await collect(s.runtime.runTurn(s.sessionId, "go", chat));
      assert.deepEqual(failureOf(result), { kind: entry.kind, replaySafe: entry.replaySafe, ...(entry.notice ? { notice: entry.notice } : {}) });
      assert.equal(s.history.appends.length, 0);
    } finally { await s.f.cleanup(); }
  });
}

for (const reply of [{ status: 500 }, { status: 400, body: "maximum context" }, { network: true }, { status: 429 }] as Reply[]) {
  test(`a failure after a tool ran is uncertain and stores nothing (${JSON.stringify(reply)})`, async () => {
    const s = await setup([tools([{ id: "r", name: "read_file", args: { path: "a.txt" } }]), reply]);
    try {
      const result = await collect(s.runtime.runTurn(s.sessionId, "go", chat));
      assert.deepEqual(failureOf(result), { kind: "uncertain", replaySafe: false });
      assert.equal(s.history.appends.length, 0);
    } finally { await s.f.cleanup(); }
  });
}

test("an unknown finish_reason without tool calls is uncertain", async () => {
  const s = await setup([text("odd", "function_call")]);
  try {
    assert.deepEqual(failureOf(await collect(s.runtime.runTurn(s.sessionId, "go", chat))), { kind: "uncertain", replaySafe: false });
  } finally { await s.f.cleanup(); }
});

test("a missing finish_reason with no tool calls finishes the Turn", async () => {
  const s = await setup([text("fine", null)]);
  try {
    assert.equal((await collect(s.runtime.runTurn(s.sessionId, "go", chat))).answer, "fine");
  } finally { await s.f.cleanup(); }
});

test("a history write failure is uncertain and yields no answer", async () => {
  const s = await setup([text("lost")]);
  s.history.failAppend = true;
  try {
    const result = await collect(s.runtime.runTurn(s.sessionId, "go", chat));
    assert.equal(result.answer, undefined);
    assert.deepEqual(failureOf(result), { kind: "uncertain", replaySafe: false });
  } finally { await s.f.cleanup(); }
});

test("the request-rejected notice reaches the Turn outcome through runRuntimeTurn without a retry", async () => {
  const s = await setup([{ status: 400, body: sentinel }]);
  const events: string[] = [];
  const database = {
    createEvent: async (input: { detail: string }) => { events.push(input.detail); },
    getSession: async () => ({ agent_provider: "openai-compatible" }),
    rebindAgentSession: async () => undefined,
  };
  try {
    const outcome = await runRuntimeTurn(database, s.runtime, 1, s.sessionId, "go");
    assert.deepEqual(outcome, { state: "failed", reason: "pre_start", notice: openAiCompatibleRequestRejectedNotice, attempts: 1, replaySafe: false, runtimeNotice: true });
    assert(!events.join("\n").includes(sentinel));
  } finally { await s.f.cleanup(); }
});

test("the authentication notice names OPENAI_COMPATIBLE_API_KEY", async () => {
  const s = await setup([]);
  try {
    assert.equal(s.runtime.authenticationNotice, openAiCompatibleAuthenticationNotice);
    assert.match(openAiCompatibleAuthenticationNotice, /OPENAI_COMPATIBLE_API_KEY/);
    assert.equal(s.runtime.displayName, "OpenAI-compatible API");
    assert.equal(s.runtime.loginHint, "OPENAI_COMPATIBLE_API_KEY");
  } finally { await s.f.cleanup(); }
});

// ---- Idle timeout ----

test("an idle timeout with no stream data is timed_out and replay-safe", async () => {
  const s = await setup([{ hang: [": keep-alive\n\n"] }], { idleTimeoutMs: 50 });
  try {
    assert.deepEqual(failureOf(await collect(s.runtime.runTurn(s.sessionId, "go", chat))), { kind: "timed_out", replaySafe: true });
    assert.equal(s.history.appends.length, 0);
  } finally { await s.f.cleanup(); }
});

test("an idle timeout after stream output is timed_out and not replay-safe", async () => {
  const s = await setup([{ hang: [data({ choices: [{ index: 0, delta: { content: "par" } }] })] }], { idleTimeoutMs: 50 });
  try {
    assert.deepEqual(failureOf(await collect(s.runtime.runTurn(s.sessionId, "go", chat))), { kind: "timed_out", replaySafe: false });
  } finally { await s.f.cleanup(); }
});

test("an idle timeout after a tool ran is not replay-safe", async () => {
  const s = await setup([tools([{ id: "r", name: "read_file", args: { path: "a.txt" } }]), { hang: [] }], { idleTimeoutMs: 50 });
  try {
    assert.deepEqual(failureOf(await collect(s.runtime.runTurn(s.sessionId, "go", chat))), { kind: "timed_out", replaySafe: false });
    assert.equal(s.history.appends.length, 0);
  } finally { await s.f.cleanup(); }
});

test("the idle timeout is paused during an approval wait", async () => {
  const s = await setup([tools([{ id: "w", name: "write_file", args: { path: "x.txt", content: "x\n" } }]), text("written")], {
    idleTimeoutMs: 50,
    approvals: [() => new Promise((resolve) => setTimeout(() => resolve("approved"), 200))],
  });
  try {
    const result = await collect(s.runtime.runTurn(s.sessionId, "write", chat));
    assert.equal(result.error, undefined);
    assert.equal(result.answer, "written");
    assert.equal(await readFile(join(s.f.project, "x.txt"), "utf8"), "x\n");
  } finally { await s.f.cleanup(); }
});

// ---- Cancel ----

test("cancel during a request with no tool round throws cancelled and stores nothing", async () => {
  const s = await setup([{ hang: [] }]);
  try {
    const running = collect(s.runtime.runTurn(s.sessionId, "go", chat));
    setTimeout(() => void s.runtime.cancel(s.sessionId), 30);
    assert.deepEqual(failureOf(await running), { kind: "cancelled", replaySafe: false });
    assert.equal(s.history.appends.length, 0);
  } finally { await s.f.cleanup(); }
});

test("cancel during a request after a tool round stores the cancelled stub, then throws cancelled", async () => {
  const s = await setup([tools([{ id: "r", name: "read_file", args: { path: "a.txt" } }]), { hang: [] }]);
  try {
    const running = collect(s.runtime.runTurn(s.sessionId, "go", chat));
    setTimeout(() => void s.runtime.cancel(s.sessionId), 50);
    assert.deepEqual(failureOf(await running), { kind: "cancelled", replaySafe: false });
    const stored = storedTurn(s.history);
    assert.deepEqual(stored.slice(1), [{ role: "tool", tool_call_id: "r", content: "alpha" }, { role: "assistant", content: openAiCompatibleStubs.cancelled }]);
  } finally { await s.f.cleanup(); }
});

test("cancel during an approval wait aborts the approval and stores the cancelled stub", async () => {
  const s = await setup([tools([{ id: "w", name: "write_file", args: { path: "x.txt", content: "x" } }, { id: "r", name: "read_file", args: { path: "a.txt" } }])],
    { approvals: [(_preview, signal) => untilAborted(signal)] });
  try {
    const running = collect(s.runtime.runTurn(s.sessionId, "go", chat));
    setTimeout(() => void s.runtime.cancel(s.sessionId), 50);
    assert.deepEqual(failureOf(await running), { kind: "cancelled", replaySafe: false });
    assert.equal(s.approvals.requests[0]!.signal.aborted, true);
    const stored = storedTurn(s.history);
    assert.deepEqual(stored.slice(1), [
      { role: "tool", tool_call_id: "w", content: openAiCompatibleToolText.notRun },
      { role: "tool", tool_call_id: "r", content: openAiCompatibleToolText.notRun },
      { role: "assistant", content: openAiCompatibleStubs.cancelled },
    ]);
  } finally { await s.f.cleanup(); }
});

test("cancel during a shell command stops it, keeps its result, and stores the cancelled stub", async () => {
  const s = await setup([tools([{ id: "s", name: "run_shell", args: { command: "sleep 30" } }])], {
    approvals: [() => {
      setTimeout(() => void s.runtime.cancel(s.sessionId), 200);
      return "approved";
    }],
  });
  try {
    const started = Date.now();
    const result = await collect(s.runtime.runTurn(s.sessionId, "go", chat));
    assert(Date.now() - started < 10_000);
    assert.deepEqual(failureOf(result), { kind: "cancelled", replaySafe: false });
    const stored = storedTurn(s.history);
    assert.match(String(stored[1]!.content), /^Exit: cancelled; the process group was stopped\./);
    assert.deepEqual(stored.at(-1), { role: "assistant", content: openAiCompatibleStubs.cancelled });
  } finally { await s.f.cleanup(); }
});

// ---- Usage ----

test("usage is reported per round and sums across the Turn's rounds", async () => {
  const s = await setup([
    tools([{ id: "r", name: "read_file", args: { path: "a.txt" } }], { usage: usageChunk(100, 20, 40, 7) }),
    text("done", "stop", usageChunk(150, 30, 90)),
  ]);
  try {
    const result = await collect(s.runtime.runTurn(s.sessionId, "go", chat));
    const total: Usage = {};
    for (const event of result.events) if (event.type === "usage") addUsage(total, event);
    assert.deepEqual(total, { inputTokens: 250, outputTokens: 50, cachedInputTokens: 130, reasoningTokens: 7 });
    assert(result.events.every((event) => event.type !== "usage" || event.costUsd === undefined));
  } finally { await s.f.cleanup(); }
});

// ---- Sessions ----

test("an unresolved Agent Session is session_missing; a closed runtime refuses replay-safe", async () => {
  const s = await setup([]);
  try {
    const missing = new OpenAICompatibleRuntime({ client: endpoint([]).client, history: s.history, approvals: s.approvals, resolveSessionId: async () => undefined,
      runtimeHomePath: s.f.home, model, maxTokens: 100 });
    const id = await missing.createSession(s.f.project, instructions);
    assert.deepEqual(failureOf(await collect(missing.runTurn(id, "go"))), { kind: "session_missing", replaySafe: false });
    await s.runtime.close();
    assert.deepEqual(failureOf(await collect(s.runtime.runTurn(s.sessionId, "go"))), { kind: "pre_start", replaySafe: true });
    assert.equal(s.runtime.health().state, "stopped");
  } finally { await s.f.cleanup(); }
});

test("a malformed stored row fails history_unreadable before any request and is not replay-safe", async () => {
  const s = await setup([]);
  s.history.rows.push({ role: "assistant", model, contentJson: JSON.stringify([{ type: "text", text: "anthropic shape" }]), ordinal: 1 });
  try {
    assert.deepEqual(failureOf(await collect(s.runtime.runTurn(s.sessionId, "go", chat))), { kind: "history_unreadable", replaySafe: false });
    assert.equal(s.bodies.length, 0);
  } finally { await s.f.cleanup(); }
});

// ---- Memory Review ----

test("review sends one tool-free request with reviewInstructions and capped max_tokens, and stores nothing", async () => {
  const s = await setup([text("{\"memories\":[]}")], { maxTokens: 32_000 });
  try {
    assert.equal(await s.runtime.review("transcript"), "{\"memories\":[]}");
    const body = s.bodies[0]!;
    assert.equal(body.tools, undefined);
    assert.equal(body.tool_choice, undefined);
    assert.equal(body.max_tokens, 16_000);
    assert.deepEqual(body.messages, [{ role: "system", content: reviewInstructions }, { role: "user", content: "transcript" }]);
    assert.equal(s.history.appends.length, 0);
    assert.equal(s.history.creates, 0);
  } finally { await s.f.cleanup(); }
});

test("review uses the configured max_tokens when it is below 16000", async () => {
  const s = await setup([text("ok")], { maxTokens: 4_096 });
  try {
    await s.runtime.review("transcript");
    assert.equal(s.bodies[0]!.max_tokens, 4_096);
  } finally { await s.f.cleanup(); }
});

for (const [name, reply] of [
  ["tool calls", tools([{ id: "r", name: "read_file", args: { path: "a.txt" } }], { finish: "stop" })],
  ["length", text("cut", "length")],
  ["content_filter", text("no", "content_filter")],
  ["a missing finish_reason", text("maybe", null)],
] as const) {
  test(`review fails closed on ${name}`, async () => {
    const s = await setup([reply]);
    try {
      await assert.rejects(s.runtime.review("transcript"), (error: unknown) => error instanceof RuntimeFailure && error.kind === "uncertain" && error.replaySafe);
      assert.equal(s.approvals.requests.length, 0);
    } finally { await s.f.cleanup(); }
  });
}

test("review errors are replay-safe fixed kinds without body text", async () => {
  const s = await setup([{ status: 401, body: sentinel }, { status: 400, body: "maximum context" }]);
  try {
    await assert.rejects(s.runtime.review("t"), (error: unknown) => error instanceof RuntimeFailure && error.kind === "authentication" && error.replaySafe && !error.message.includes(sentinel));
    await assert.rejects(s.runtime.review("t"), (error: unknown) => error instanceof RuntimeFailure && error.kind === "context_exhausted" && error.replaySafe);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(s.runtime.review("t", { signal: controller.signal }), (error: unknown) => error instanceof RuntimeFailure && error.kind === "cancelled");
  } finally { await s.f.cleanup(); }
});
