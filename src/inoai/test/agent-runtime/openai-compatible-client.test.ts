import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import {
  checkOpenAICompatibleModel,
  createOpenAICompatibleClient,
  OpenAICompatibleError,
  type OpenAICompatibleChatRequest,
  type OpenAICompatibleChatResult,
  type OpenAICompatibleClient,
  type OpenAICompatibleStreamEvent,
  type OpenAICompatibleTool,
} from "../../connectors/agent-runtime/openai-compatible-client.js";
import { localToolDefinitions } from "../../connectors/agent-runtime/local-tools.js";

const sentinelKey = "sk-SENTINEL-openai-compatible-do-not-print";
const sentinelBody = "BODY-SENTINEL-do-not-print";
const baseUrl = "https://llm.example.test/v1";

type Call = { url: string; init: RequestInit; headers: Headers; body: Record<string, unknown> | undefined };

/** A fake endpoint. Each response body streams the given string chunks and errors when the request signal aborts. */
function fakeFetch(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = async (input: string, init: RequestInit) => {
    const call = { url: input, init, headers: new Headers(init.headers), body: typeof init.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : undefined };
    calls.push(call);
    if (init.signal?.aborted) throw new DOMException("aborted", "AbortError");
    return respond(call);
  };
  return { calls, fetch };
}

function streamResponse(chunks: string[], signal?: AbortSignal | null, options: { hang?: boolean } = {}): Response {
  const encoder = new TextEncoder();
  let position = 0;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")), { once: true });
    },
    pull(controller) {
      if (position < chunks.length) controller.enqueue(encoder.encode(chunks[position++]!));
      else if (!options.hang) controller.close();
      else return new Promise(() => undefined);
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const sse = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
const delta = (value: Record<string, unknown>, finishReason: string | null = null) => sse({ choices: [{ index: 0, delta: value, finish_reason: finishReason }] });

function request(signal?: AbortSignal, extra: Partial<OpenAICompatibleChatRequest> = {}): OpenAICompatibleChatRequest {
  return { model: "test-model", messages: [{ role: "system", content: "sys" }, { role: "user", content: "hi" }], maxTokens: 1000, ...(signal ? { signal } : {}), ...extra };
}

async function collect(client: OpenAICompatibleClient, chatRequest: OpenAICompatibleChatRequest) {
  const events: OpenAICompatibleStreamEvent[] = [];
  const generator = client.streamChat(chatRequest);
  for (;;) {
    const next = await generator.next();
    if (next.done) return { events, result: next.value as OpenAICompatibleChatResult };
    events.push(next.value);
  }
}

async function expectError(promise: Promise<unknown>): Promise<OpenAICompatibleError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof OpenAICompatibleError);
    assert.doesNotMatch(error.message, new RegExp(`${sentinelKey}|${sentinelBody}|llm\\.example|127\\.0\\.0\\.1`));
    return error;
  }
  assert.fail("expected an OpenAICompatibleError");
}

test("sends the fixed request shape, headers, and redirect refusal", async () => {
  const fake = fakeFetch((call) => streamResponse([delta({ content: "ok" }, "stop"), "data: [DONE]\n\n"], call.init.signal));
  const client = createOpenAICompatibleClient({ baseUrl: `${baseUrl}/`, apiKey: sentinelKey, fetch: fake.fetch });
  const tools: readonly OpenAICompatibleTool[] = localToolDefinitions;
  await collect(client, request(undefined, { tools, reasoningEffort: "high" }));
  const call = fake.calls[0]!;
  assert.equal(call.url, `${baseUrl}/chat/completions`);
  assert.equal(call.init.method, "POST");
  assert.equal(call.init.redirect, "error");
  assert.equal(call.headers.get("authorization"), `Bearer ${sentinelKey}`);
  assert.equal(call.headers.get("content-type"), "application/json");
  assert.equal(call.headers.get("accept"), "text/event-stream");
  assert.deepEqual(Object.keys(call.body!).sort(), ["max_tokens", "messages", "model", "reasoning_effort", "stream", "stream_options", "tool_choice", "tools"]);
  assert.equal(call.body!.stream, true);
  assert.deepEqual(call.body!.stream_options, { include_usage: true });
  assert.equal(call.body!.max_tokens, 1000);
  assert.equal(call.body!.tool_choice, "auto");
  assert.equal(call.body!.reasoning_effort, "high");
  assert.equal((call.body!.tools as unknown[]).length, localToolDefinitions.length);
});

test("omits the bearer header, tools, and reasoning effort when they are not set", async () => {
  const fake = fakeFetch((call) => streamResponse([delta({ content: "ok" }, "stop")], call.init.signal));
  const client = createOpenAICompatibleClient({ baseUrl: "http://127.0.0.1:11434/v1", fetch: fake.fetch });
  await collect(client, request(undefined, { tools: [] }));
  const call = fake.calls[0]!;
  assert.equal(call.headers.has("authorization"), false);
  assert.deepEqual(Object.keys(call.body!).sort(), ["max_tokens", "messages", "model", "stream", "stream_options"]);
});

test("rejects an invalid base URL without quoting it", () => {
  assert.throws(() => createOpenAICompatibleClient({ baseUrl: `http://remote.example.test/v1?key=${sentinelKey}` }), (error: Error) => {
    assert.doesNotMatch(error.message, new RegExp(sentinelKey));
    return /OPENAI_COMPATIBLE_BASE_URL/.test(error.message);
  });
});

test("streams text deltas across split chunks, CRLF, comments, and blank lines", async () => {
  const raw = `: keep-alive\r\n\r\n${delta({ role: "assistant", content: "Hel" })}${delta({ content: "lo" })}`.replace(/\n\n/g, "\r\n\r\n")
    + `${delta({ content: " world" }, "stop")}${sse({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } })}data: [DONE]\n\n`;
  // Split at every 7 characters, so data lines, CRLF pairs, and JSON break across chunks.
  const chunks = raw.match(/[\s\S]{1,7}/g)!;
  const fake = fakeFetch((call) => streamResponse(chunks, call.init.signal));
  const client = createOpenAICompatibleClient({ baseUrl, apiKey: sentinelKey, fetch: fake.fetch });
  const { events, result } = await collect(client, request());
  const text = events.flatMap((event) => event.type === "text" ? [event.text] : []).join("");
  assert.equal(text, "Hello world");
  assert.ok(events.some((event) => event.type === "activity"));
  assert.equal(result.message.content, "Hello world");
  assert.equal(result.message.tool_calls, undefined);
  assert.equal(result.message.reasoning_content, undefined);
  assert.equal(result.finishReason, "stop");
  assert.deepEqual(result.usage, { prompt_tokens: 12, completion_tokens: 3 });
  assert.equal(result.dataEvents, 5);
});

test("assembles tool-call fragments across chunks and indexes, generates a missing id, and keeps stop", async () => {
  const chunks = [
    delta({ tool_calls: [{ index: 0, id: "call_abc", type: "function", function: { name: "read_file", arguments: "{\"pa" } }] }),
    delta({ tool_calls: [{ index: 1, type: "function", function: { name: "list_dir", arguments: "" } }] }),
    delta({ tool_calls: [{ index: 0, function: { arguments: "th\":\"a.txt\"}" } }, { index: 1, function: { arguments: "{\"path\":\".\"}" } }] }),
    delta({}, "stop"),
    "data: [DONE]\n\n",
  ].join("").match(/[\s\S]{1,11}/g)!;
  const fake = fakeFetch((call) => streamResponse(chunks, call.init.signal));
  const { result } = await collect(createOpenAICompatibleClient({ baseUrl, apiKey: sentinelKey, fetch: fake.fetch }), request());
  assert.equal(result.finishReason, "stop");
  const [first, second] = result.message.tool_calls!;
  assert.equal(result.message.tool_calls!.length, 2);
  assert.deepEqual(first, { id: "call_abc", type: "function", function: { name: "read_file", arguments: "{\"path\":\"a.txt\"}" } });
  assert.match(second!.id, generatedId);
  assert.notEqual(second!.id, first!.id);
  assert.deepEqual({ ...second!, id: "" }, { id: "", type: "function", function: { name: "list_dir", arguments: "{\"path\":\".\"}" } });
});

const generatedId = /^call_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

test("generated tool-call ids never equal a server id and differ from each other and across responses", async () => {
  const chunks = [
    delta({ tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "a", arguments: "{}" } }] }),
    delta({ tool_calls: [{ index: 1, type: "function", function: { name: "b", arguments: "{}" } }] }),
    delta({ tool_calls: [{ index: 2, type: "function", function: { name: "c", arguments: "{}" } }] }),
    delta({}, "tool_calls"),
  ];
  const fake = fakeFetch((call) => streamResponse(chunks, call.init.signal));
  const client = createOpenAICompatibleClient({ baseUrl, apiKey: sentinelKey, fetch: fake.fetch });
  const ids = (await collect(client, request())).result.message.tool_calls!.map((call) => call.id);
  const again = (await collect(client, request())).result.message.tool_calls!.map((call) => call.id);
  assert.equal(ids[0], "call_1");
  assert.match(ids[1]!, generatedId);
  assert.match(ids[2]!, generatedId);
  assert.equal(new Set([...ids, ...again.slice(1)]).size, 5);
});

test("tolerates a missing finish_reason and a stream without [DONE]", async () => {
  const fake = fakeFetch((call) => streamResponse([sse({ choices: [{ index: 0, delta: { content: "partial" } }] })], call.init.signal));
  const { result } = await collect(createOpenAICompatibleClient({ baseUrl, apiKey: sentinelKey, fetch: fake.fetch }), request());
  assert.equal(result.finishReason, undefined);
  assert.equal(result.message.content, "partial");
  assert.equal(result.usage, undefined);
});

test("reads a usage-only chunk with cached and reasoning token details", async () => {
  const usage = { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140, prompt_tokens_details: { cached_tokens: 64 }, completion_tokens_details: { reasoning_tokens: 30 } };
  const fake = fakeFetch((call) => streamResponse([delta({ content: "x" }, "stop"), sse({ id: "c1", choices: [], usage }), "data: [DONE]\n\n"], call.init.signal));
  const { result } = await collect(createOpenAICompatibleClient({ baseUrl, apiKey: sentinelKey, fetch: fake.fetch }), request());
  assert.deepEqual(result.usage, { prompt_tokens: 100, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 64 }, completion_tokens_details: { reasoning_tokens: 30 } });
});

test("accumulates reasoning_content without emitting it as text", async () => {
  const fake = fakeFetch((call) => streamResponse([
    delta({ reasoning_content: "Think " }), delta({ reasoning_content: "hard." }), delta({ content: "Answer" }, "stop"), "data: [DONE]\n\n",
  ], call.init.signal));
  const { events, result } = await collect(createOpenAICompatibleClient({ baseUrl, apiKey: sentinelKey, fetch: fake.fetch }), request());
  assert.equal(result.message.reasoning_content, "Think hard.");
  assert.equal(result.message.content, "Answer");
  assert.deepEqual(events.filter((event) => event.type === "text"), [{ type: "text", text: "Answer" }]);
});

test("malformed JSON in a data line is a protocol error", async () => {
  const fake = fakeFetch((call) => streamResponse([delta({ content: "a" }), `data: {"choices": [${sentinelBody}\n\n`], call.init.signal));
  const generator = createOpenAICompatibleClient({ baseUrl, apiKey: sentinelKey, fetch: fake.fetch }).streamChat(request());
  const error = await expectError((async () => { for (;;) if ((await generator.next()).done) return; })());
  assert.equal(error.kind, "protocol");
  assert.equal(error.receivedData, true);
});

test("an empty 200 stream is a protocol error with no data received", async () => {
  const fake = fakeFetch((call) => streamResponse([": only a comment\n\n"], call.init.signal));
  const error = await expectError(collect(createOpenAICompatibleClient({ baseUrl, apiKey: sentinelKey, fetch: fake.fetch }), request()));
  assert.equal(error.kind, "protocol");
  assert.equal(error.receivedData, false);
});

test("abort before the request and during the stream are aborted errors", async () => {
  const before = new AbortController();
  before.abort();
  const fakeBefore = fakeFetch((call) => streamResponse([], call.init.signal));
  const early = await expectError(collect(createOpenAICompatibleClient({ baseUrl, apiKey: sentinelKey, fetch: fakeBefore.fetch }), request(before.signal)));
  assert.equal(early.kind, "aborted");
  assert.equal(fakeBefore.calls.length, 0);

  const during = new AbortController();
  const fake = fakeFetch((call) => streamResponse([delta({ content: "partial" })], call.init.signal, { hang: true }));
  const generator = createOpenAICompatibleClient({ baseUrl, apiKey: sentinelKey, fetch: fake.fetch }).streamChat(request(during.signal));
  assert.deepEqual((await generator.next()).value, { type: "text", text: "partial" });
  const pending = generator.next();
  during.abort();
  const error = await expectError(pending);
  assert.equal(error.kind, "aborted");
  assert.equal(error.receivedData, true);
});

test("maps HTTP errors to typed errors without the body", async () => {
  const cases: Array<{ status: number; body: string; contextLength: boolean }> = [
    { status: 400, body: `{"error":{"message":"This model's maximum context length is 8192 tokens. ${sentinelBody}"}}`, contextLength: true },
    { status: 400, body: `{"error":{"message":"Too Many Tokens in request ${sentinelBody}"}}`, contextLength: true },
    { status: 400, body: `{"error":{"message":"invalid model ${sentinelBody}"}}`, contextLength: false },
    { status: 401, body: `{"error":"bad key ${sentinelKey} ${sentinelBody}"}`, contextLength: false },
    { status: 429, body: `rate limited ${sentinelBody}`, contextLength: false },
    { status: 500, body: `upstream failure ${sentinelBody}`, contextLength: false },
  ];
  for (const item of cases) {
    const fake = fakeFetch(() => new Response(item.body, { status: item.status }));
    const error = await expectError(collect(createOpenAICompatibleClient({ baseUrl, apiKey: sentinelKey, fetch: fake.fetch }), request()));
    assert.equal(error.kind, "http");
    assert.equal(error.status, item.status);
    assert.equal(error.contextLength, item.contextLength, `status ${item.status}`);
    assert.equal(error.receivedData, false);
    assert.equal(error.message, `OpenAI-compatible request failed: HTTP ${item.status}`);
  }
});

test("classifies at most 8 KB of an error body", async () => {
  const body = `${"x".repeat(9 * 1024)} maximum context length exceeded`;
  const fake = fakeFetch(() => new Response(body, { status: 400 }));
  const error = await expectError(collect(createOpenAICompatibleClient({ baseUrl, apiKey: sentinelKey, fetch: fake.fetch }), request()));
  assert.equal(error.contextLength, false);
});

test("a thrown fetch is a network error", async () => {
  const fake = fakeFetch(() => { throw new TypeError(`fetch failed ${baseUrl} ${sentinelKey}`); });
  const error = await expectError(collect(createOpenAICompatibleClient({ baseUrl, apiKey: sentinelKey, fetch: fake.fetch }), request()));
  assert.equal(error.kind, "network");
  assert.equal(error.receivedData, false);
});

async function listen(handler: Parameters<typeof createServer>[1]): Promise<{ server: Server; url: string; seen: string[] }> {
  const seen: string[] = [];
  const server = createServer((incoming, outgoing) => {
    seen.push(`${incoming.method} ${incoming.url} ${incoming.headers.authorization ?? ""}`);
    handler!(incoming, outgoing);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, seen };
}

test("a redirect is refused and the bearer header is not sent to the target", async () => {
  const target = await listen((_incoming, outgoing) => { outgoing.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: "test-model" }] })); });
  const origin = await listen((_incoming, outgoing) => { outgoing.writeHead(302, { location: `${target.url}/models` }).end(); });
  try {
    const client = createOpenAICompatibleClient({ baseUrl: origin.url, apiKey: sentinelKey });
    const error = await expectError(collect(client, request()));
    assert.equal(error.kind, "network");
    await assert.rejects(checkOpenAICompatibleModel(client, "test-model"), { message: "OpenAI-compatible model check failed: the endpoint could not be reached at OPENAI_COMPATIBLE_BASE_URL" });
    assert.equal(origin.seen.length, 2);
    assert.deepEqual(target.seen, []);
  } finally {
    origin.server.close();
    target.server.close();
  }
});

test("model check passes when the model is listed", async () => {
  const fake = fakeFetch(() => Response.json({ object: "list", data: [{ id: "other" }, { id: "test-model" }] }));
  const client = createOpenAICompatibleClient({ baseUrl, apiKey: sentinelKey, fetch: fake.fetch });
  await checkOpenAICompatibleModel(client, "test-model");
  const call = fake.calls[0]!;
  assert.equal(call.url, `${baseUrl}/models`);
  assert.equal(call.init.method, "GET");
  assert.equal(call.init.redirect, "error");
  assert.equal(call.headers.get("authorization"), `Bearer ${sentinelKey}`);
  assert.ok(call.init.signal);
});

test("model check failures use fixed text with no key, model value, or body", async () => {
  const model = "MODEL-SENTINEL";
  const cases: Array<{ name: string; fetch: () => Response | Promise<Response>; message: string }> = [
    { name: "401", fetch: () => new Response(`${sentinelKey} ${sentinelBody}`, { status: 401 }), message: "OpenAI-compatible model check failed: OPENAI_COMPATIBLE_API_KEY was rejected" },
    { name: "403", fetch: () => new Response(sentinelBody, { status: 403 }), message: "OpenAI-compatible model check failed: OPENAI_COMPATIBLE_API_KEY was rejected" },
    { name: "missing", fetch: () => Response.json({ data: [{ id: "other" }], note: sentinelBody }), message: "OpenAI-compatible model check failed: the endpoint does not list OPENAI_COMPATIBLE_MODEL" },
    { name: "500", fetch: () => new Response(sentinelBody, { status: 500 }), message: "OpenAI-compatible model check failed: the endpoint could not be reached at OPENAI_COMPATIBLE_BASE_URL" },
    { name: "network", fetch: () => { throw new TypeError(`fetch failed ${sentinelKey}`); }, message: "OpenAI-compatible model check failed: the endpoint could not be reached at OPENAI_COMPATIBLE_BASE_URL" },
    { name: "invalid json", fetch: () => new Response(`<html>${sentinelBody}</html>`, { status: 200 }), message: "OpenAI-compatible model check failed: the endpoint could not be reached at OPENAI_COMPATIBLE_BASE_URL" },
  ];
  for (const item of cases) {
    const fake = fakeFetch(item.fetch);
    const client = createOpenAICompatibleClient({ baseUrl, apiKey: sentinelKey, fetch: fake.fetch });
    await assert.rejects(checkOpenAICompatibleModel(client, model), (error: Error) => {
      assert.equal(error.message, item.message, item.name);
      assert.doesNotMatch(error.message, new RegExp(`${sentinelKey}|${sentinelBody}|${model}`));
      return true;
    });
  }
});

test("model check times out as unreachable", async () => {
  const fake = fakeFetch((call) => new Promise<Response>((_resolve, reject) => {
    call.init.signal?.addEventListener("abort", () => reject(new DOMException("timeout", "TimeoutError")), { once: true });
  }));
  const client = createOpenAICompatibleClient({ baseUrl, apiKey: sentinelKey, fetch: fake.fetch });
  await assert.rejects(checkOpenAICompatibleModel(client, "test-model", { timeoutMs: 20 }), { message: "OpenAI-compatible model check failed: the endpoint could not be reached at OPENAI_COMPATIBLE_BASE_URL" });
});

test("an error event before any choice delta is an http error with status and context-length classification", async () => {
  const contextBody = sse({ error: { message: `This model's maximum context length is 8192 tokens. ${sentinelBody}`, code: 400 } });
  const fake = fakeFetch((call) => streamResponse([": OPENROUTER PROCESSING\n\n", contextBody], call.init.signal));
  const error = await expectError(collect(createOpenAICompatibleClient({ baseUrl, apiKey: sentinelKey, fetch: fake.fetch }), request()));
  assert.equal(error.kind, "http");
  assert.equal(error.status, 400);
  assert.equal(error.contextLength, true);
  assert.equal(error.receivedData, false);

  const rate = fakeFetch((call) => streamResponse([sse({ error: { message: `rate limited ${sentinelBody}`, code: "429" } })], call.init.signal));
  const rateError = await expectError(collect(createOpenAICompatibleClient({ baseUrl, apiKey: sentinelKey, fetch: rate.fetch }), request()));
  assert.equal(rateError.kind, "http");
  assert.equal(rateError.status, 429);
  assert.equal(rateError.contextLength, false);
  assert.equal(rateError.receivedData, false);

  const odd = fakeFetch((call) => streamResponse([sse({ error: { message: sentinelBody, code: "server_error" } })], call.init.signal));
  const oddError = await expectError(collect(createOpenAICompatibleClient({ baseUrl, apiKey: sentinelKey, fetch: odd.fetch }), request()));
  assert.equal(oddError.kind, "http");
  assert.equal(oddError.status, undefined);
  assert.equal(oddError.receivedData, false);
});

test("an error event after a choice delta stays a protocol error with data received", async () => {
  for (const first of [delta({ content: "partial" }), delta({ role: "assistant" })]) {
    const fake = fakeFetch((call) => streamResponse([first, sse({ error: { message: `maximum context ${sentinelBody}`, code: 400 } })], call.init.signal));
    const error = await expectError(collect(createOpenAICompatibleClient({ baseUrl, apiKey: sentinelKey, fetch: fake.fetch }), request()));
    assert.equal(error.kind, "protocol");
    assert.equal(error.receivedData, true);
  }
});

/** A body that streams `size` bytes of `fill` in 64 KB chunks and records whether it was cancelled. */
function largeBody(prefix: string, size: number, fill = "x") {
  const encoder = new TextEncoder();
  const piece = encoder.encode(fill.repeat(Math.ceil(64 * 1024 / fill.length)));
  let sent = 0;
  let started = false;
  const state = { cancelled: false, sent: 0 };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!started) { started = true; controller.enqueue(encoder.encode(prefix)); return; }
      if (sent >= size) { controller.close(); return; }
      controller.enqueue(piece);
      sent += piece.byteLength;
      state.sent = sent;
    },
    cancel() { state.cancelled = true; },
  });
  return { stream, state };
}

test("an SSE line or pending event over 4 MB is a protocol error and cancels the body", async () => {
  const line = largeBody("data: \"", 6 * 1024 * 1024);
  const fake = fakeFetch(() => new Response(line.stream, { status: 200 }));
  const error = await expectError(collect(createOpenAICompatibleClient({ baseUrl, apiKey: sentinelKey, fetch: fake.fetch }), request()));
  assert.equal(error.kind, "protocol");
  assert.equal(line.state.cancelled, true);
  assert.ok(line.state.sent < 6 * 1024 * 1024);

  // Many short data lines with no blank line between them grow one pending event.
  const event = largeBody("", 6 * 1024 * 1024, "data: 0123456789abcdef0123456789abcdef0123456789abcdef0123456789\n");
  const fakeEvent = fakeFetch(() => new Response(event.stream, { status: 200 }));
  const eventError = await expectError(collect(createOpenAICompatibleClient({ baseUrl, apiKey: sentinelKey, fetch: fakeEvent.fetch }), request()));
  assert.equal(eventError.kind, "protocol");
  assert.equal(event.state.cancelled, true);
  assert.ok(event.state.sent < 6 * 1024 * 1024);
});

test("a /models body over 4 MB is cancelled and reported as unreachable", async () => {
  const body = largeBody("{\"data\":[{\"id\":\"test-model\"}],\"pad\":\"", 6 * 1024 * 1024);
  const fake = fakeFetch(() => new Response(body.stream, { status: 200 }));
  const client = createOpenAICompatibleClient({ baseUrl, apiKey: sentinelKey, fetch: fake.fetch });
  await assert.rejects(checkOpenAICompatibleModel(client, "test-model"), { message: "OpenAI-compatible model check failed: the endpoint could not be reached at OPENAI_COMPATIBLE_BASE_URL" });
  assert.equal(body.state.cancelled, true);
  assert.ok(body.state.sent < 6 * 1024 * 1024);
});
