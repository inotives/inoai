import { randomUUID } from "node:crypto";

import { validateOpenAiCompatibleBaseUrl, type OpenAiCompatibleReasoningEffort } from "../../agent-instance/config.js";

export const openAiCompatibleModelCheckTimeoutMs = 30_000;
/** At most this many bytes of an error body are read, only to classify it. The text never leaves this module. */
const errorBodyLimitBytes = 8 * 1024;
const contextLengthPattern = /context length|maximum context|too many tokens/i;
/** Upper bound for one SSE line, one pending SSE event, and the `/models` body, in bytes (UTF-16 units for SSE text). */
const responseLimitBytes = 4 * 1024 * 1024;

/** Test seam: the global `fetch` satisfies this type. */
export type OpenAICompatibleFetch = (input: string, init: RequestInit) => Promise<Response>;

export type OpenAICompatibleClientOptions = {
  /** Validated with `validateOpenAiCompatibleBaseUrl`; a trailing slash is removed. */
  baseUrl: string;
  /** Sent as `Authorization: Bearer <key>` only when set. */
  apiKey?: string;
  fetch?: OpenAICompatibleFetch;
};

export type OpenAICompatibleToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

export type OpenAICompatibleAssistantMessage = {
  role: "assistant";
  content: string;
  /** Kept for the rest of the current Turn only. Never shown and never stored. */
  reasoning_content?: string;
  tool_calls?: OpenAICompatibleToolCall[];
};

export type OpenAICompatibleMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | OpenAICompatibleAssistantMessage
  | { role: "tool"; tool_call_id: string; content: string };

export type OpenAICompatibleTool = {
  type: "function";
  function: { name: string; description?: string; parameters?: unknown };
};

export type OpenAICompatibleChatRequest = {
  model: string;
  messages: readonly OpenAICompatibleMessage[];
  maxTokens: number;
  /** When non-empty, sent with `tool_choice: "auto"`. */
  tools?: readonly OpenAICompatibleTool[];
  reasoningEffort?: OpenAiCompatibleReasoningEffort;
  signal?: AbortSignal;
};

/** Raw usage numbers as the endpoint reported them. Missing or non-numeric fields are left out. */
export type OpenAICompatibleUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
  completion_tokens_details?: { reasoning_tokens?: number };
};

/**
 * `text` carries one `delta.content` fragment. `activity` means stream bytes arrived that carried no text (reasoning,
 * tool-call fragments, usage, or a keep-alive comment); use it to reset an idle timer.
 */
export type OpenAICompatibleStreamEvent = { type: "text"; text: string } | { type: "activity" };

export type OpenAICompatibleChatResult = {
  message: OpenAICompatibleAssistantMessage;
  /** The last `finish_reason` seen, or undefined when the endpoint sent none. */
  finishReason: string | undefined;
  usage: OpenAICompatibleUsage | undefined;
  /** Number of SSE `data:` events parsed, including `[DONE]`. */
  dataEvents: number;
};

export type OpenAICompatibleErrorKind = "http" | "network" | "aborted" | "protocol";

/**
 * A failed request. The message is fixed text: it never holds the key, the URL, or response body text.
 * - `http`: a non-2xx status, or an `error` event that arrived before any choice delta on a 200 stream. `status` is the
 *   HTTP status, or the event's numeric `error.code` from 400 to 599, or undefined. `contextLength` is true when the
 *   body or the event's `error.message` matched a context-length pattern.
 * - `network`: `fetch` or a body read threw, including a refused redirect.
 * - `aborted`: the caller's signal aborted the request.
 * - `protocol`: a 200 response whose stream or JSON was invalid, over 4 MB per line or event, or carried an `error` event
 *   after a choice delta.
 * `receivedData` is true when at least one SSE data event was parsed before the failure.
 */
export class OpenAICompatibleError extends Error {
  readonly kind: OpenAICompatibleErrorKind;
  readonly status: number | undefined;
  readonly contextLength: boolean;
  readonly receivedData: boolean;

  constructor(kind: OpenAICompatibleErrorKind, options: { status?: number; contextLength?: boolean; receivedData?: boolean } = {}) {
    super(errorMessage(kind, options.status));
    this.name = "OpenAICompatibleError";
    this.kind = kind;
    this.status = options.status;
    this.contextLength = options.contextLength ?? false;
    this.receivedData = options.receivedData ?? false;
  }
}

function errorMessage(kind: OpenAICompatibleErrorKind, status: number | undefined): string {
  switch (kind) {
    case "http": return status === undefined ? "OpenAI-compatible request failed: the endpoint reported an error" : `OpenAI-compatible request failed: HTTP ${status}`;
    case "network": return "OpenAI-compatible request failed: the endpoint could not be reached";
    case "aborted": return "OpenAI-compatible request was cancelled";
    case "protocol": return "OpenAI-compatible request failed: the endpoint sent an invalid response";
  }
}

export type OpenAICompatibleClient = {
  readonly baseUrl: string;
  /**
   * Streams one chat completion. Yields text deltas and activity events, then returns the assembled result.
   * Throws `OpenAICompatibleError` only.
   */
  streamChat(request: OpenAICompatibleChatRequest): AsyncGenerator<OpenAICompatibleStreamEvent, OpenAICompatibleChatResult, undefined>;
  /** `GET {base}/models`; returns `data[].id`. Throws `OpenAICompatibleError` only. */
  listModels(options?: { signal?: AbortSignal }): Promise<string[]>;
};

/** Builds a fetch-based client. It reads no `process.env` values, refuses redirects, and never logs. */
export function createOpenAICompatibleClient(options: OpenAICompatibleClientOptions): OpenAICompatibleClient {
  const baseUrl = validateOpenAiCompatibleBaseUrl(options.baseUrl);
  const apiKey = options.apiKey?.trim() || undefined;
  const fetchImpl: OpenAICompatibleFetch = options.fetch ?? ((input, init) => fetch(input, init));

  const headers = (accept: string): Record<string, string> => ({
    "Content-Type": "application/json",
    Accept: accept,
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  });

  async function send(path: string, init: RequestInit, signal: AbortSignal | undefined): Promise<Response> {
    if (signal?.aborted) throw new OpenAICompatibleError("aborted");
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, { ...init, redirect: "error", ...(signal ? { signal } : {}) });
    } catch {
      throw new OpenAICompatibleError(signal?.aborted ? "aborted" : "network");
    }
    if (!response.ok) {
      const contextLength = await bodyMatchesContextLength(response, signal);
      if (signal?.aborted) throw new OpenAICompatibleError("aborted");
      throw new OpenAICompatibleError("http", { status: response.status, contextLength });
    }
    return response;
  }

  async function* streamChat(request: OpenAICompatibleChatRequest): AsyncGenerator<OpenAICompatibleStreamEvent, OpenAICompatibleChatResult, undefined> {
    const body = {
      model: request.model,
      messages: request.messages,
      max_tokens: request.maxTokens,
      stream: true,
      stream_options: { include_usage: true },
      ...(request.tools && request.tools.length > 0 ? { tools: request.tools, tool_choice: "auto" } : {}),
      ...(request.reasoningEffort ? { reasoning_effort: request.reasoningEffort } : {}),
    };
    const signal = request.signal;
    const response = await send("/chat/completions", { method: "POST", headers: headers("text/event-stream"), body: JSON.stringify(body) }, signal);
    if (!response.body) throw new OpenAICompatibleError("protocol");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const state = new StreamState();
    let buffer = "";
    let dataLines: string[] = [];
    let pendingLength = 0;
    let done = false;
    try {
      while (!done) {
        let chunk: ReadableStreamReadResult<Uint8Array>;
        try {
          chunk = await reader.read();
        } catch {
          throw new OpenAICompatibleError(signal?.aborted ? "aborted" : "network", { receivedData: state.dataEvents > 0 });
        }
        if (signal?.aborted) throw new OpenAICompatibleError("aborted", { receivedData: state.dataEvents > 0 });
        buffer += chunk.done ? decoder.decode() : decoder.decode(chunk.value, { stream: true });
        // A trailing CR may be the first half of a CRLF split across chunks, so it waits for the next chunk.
        const lines = buffer.split(/\r\n|\n|\r(?!$)/);
        buffer = lines.pop() ?? "";
        if (buffer.length > responseLimitBytes) throw new OpenAICompatibleError("protocol", { receivedData: state.dataEvents > 0 });
        if (chunk.done) {
          lines.push(buffer.replace(/\r$/, ""), "");
          buffer = "";
        }
        let text = "";
        for (const line of lines) {
          if (line === "") {
            if (dataLines.length === 0) continue;
            const data = dataLines.join("\n");
            dataLines = [];
            pendingLength = 0;
            if (state.accept(data) === "done") { done = true; break; }
            text += state.takeText();
            continue;
          }
          if (line.startsWith(":")) continue;
          const colon = line.indexOf(":");
          const field = colon === -1 ? line : line.slice(0, colon);
          if (field !== "data") continue;
          const value = colon === -1 ? "" : line.slice(colon + 1);
          const dataLine = value.startsWith(" ") ? value.slice(1) : value;
          pendingLength += dataLine.length + 1;
          if (pendingLength > responseLimitBytes) throw new OpenAICompatibleError("protocol", { receivedData: state.dataEvents > 0 });
          dataLines.push(dataLine);
        }
        if (text) yield { type: "text", text };
        else if (!chunk.done || done) yield { type: "activity" };
        if (chunk.done) break;
      }
    } finally {
      reader.cancel().catch(() => undefined);
    }
    if (state.dataEvents === 0) throw new OpenAICompatibleError("protocol");
    return state.result();
  }

  async function listModels(options: { signal?: AbortSignal } = {}): Promise<string[]> {
    const response = await send("/models", { method: "GET", headers: headers("application/json") }, options.signal);
    const text = await readLimited(response, responseLimitBytes, options.signal);
    if (options.signal?.aborted) throw new OpenAICompatibleError("aborted");
    if (text === undefined) throw new OpenAICompatibleError("protocol");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new OpenAICompatibleError("protocol");
    }
    const data = isRecord(parsed) ? parsed.data : undefined;
    if (!Array.isArray(data)) throw new OpenAICompatibleError("protocol");
    return data.flatMap((entry) => isRecord(entry) && typeof entry.id === "string" ? [entry.id] : []);
  }

  return { baseUrl, streamChat, listModels };
}

type PartialToolCall = { id: string | undefined; name: string; arguments: string };

class StreamState {
  dataEvents = 0;
  private content = "";
  private reasoning = "";
  private pendingText = "";
  private readonly toolCalls = new Map<number, PartialToolCall>();
  private finishReason: string | undefined;
  private usage: OpenAICompatibleUsage | undefined;
  private choiceDeltas = 0;

  accept(data: string): "done" | "more" {
    this.dataEvents++;
    if (data.trim() === "[DONE]") return "done";
    let chunk: unknown;
    try { chunk = JSON.parse(data); } catch { throw new OpenAICompatibleError("protocol", { receivedData: true }); }
    if (!isRecord(chunk)) throw new OpenAICompatibleError("protocol", { receivedData: true });
    if (chunk.error !== undefined) {
      // OpenRouter and vLLM report a failed request as an error event on a 200 stream. Before any choice delta it is
      // treated as an HTTP error; afterwards output may exist, so it is a protocol error. The message text is never kept.
      if (this.choiceDeltas > 0) throw new OpenAICompatibleError("protocol", { receivedData: true });
      throw streamErrorEvent(chunk.error);
    }
    if (isRecord(chunk.usage)) this.usage = readUsage(chunk.usage);
    const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
    const choice = choices.find((entry) => isRecord(entry) && (entry.index === 0 || entry.index === undefined));
    if (!isRecord(choice)) return "more";
    if (typeof choice.finish_reason === "string") this.finishReason = choice.finish_reason;
    const delta = choice.delta;
    if (!isRecord(delta)) return "more";
    this.choiceDeltas++;
    if (typeof delta.content === "string") {
      this.content += delta.content;
      this.pendingText += delta.content;
    }
    if (typeof delta.reasoning_content === "string") this.reasoning += delta.reasoning_content;
    if (Array.isArray(delta.tool_calls)) {
      delta.tool_calls.forEach((fragment, position) => {
        if (!isRecord(fragment)) return;
        const index = typeof fragment.index === "number" ? fragment.index : position;
        const call = this.toolCalls.get(index) ?? { id: undefined, name: "", arguments: "" };
        if (typeof fragment.id === "string" && fragment.id && !call.id) call.id = fragment.id;
        const fn = isRecord(fragment.function) ? fragment.function : {};
        // Names arrive whole; the first one wins so a server that repeats it does not double it.
        if (typeof fn.name === "string" && fn.name && !call.name) call.name = fn.name;
        if (typeof fn.arguments === "string") call.arguments += fn.arguments;
        this.toolCalls.set(index, call);
      });
    }
    return "more";
  }

  takeText(): string {
    const text = this.pendingText;
    this.pendingText = "";
    return text;
  }

  result(): OpenAICompatibleChatResult {
    const toolCalls = [...this.toolCalls.entries()].sort(([a], [b]) => a - b).map(([, call]): OpenAICompatibleToolCall => ({
      // A generated id is unique, so it never matches a server id in this response or an id in stored history.
      id: call.id ?? `call_${randomUUID()}`,
      type: "function",
      function: { name: call.name, arguments: call.arguments },
    }));
    return {
      message: {
        role: "assistant",
        content: this.content,
        ...(this.reasoning ? { reasoning_content: this.reasoning } : {}),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      },
      finishReason: this.finishReason,
      usage: this.usage,
      dataEvents: this.dataEvents,
    };
  }
}

function streamErrorEvent(error: unknown): OpenAICompatibleError {
  const code = isRecord(error) ? error.code : undefined;
  const numeric = typeof code === "number" ? code : typeof code === "string" && /^\d+$/.test(code.trim()) ? Number(code.trim()) : undefined;
  const status = numeric !== undefined && Number.isInteger(numeric) && numeric >= 400 && numeric <= 599 ? numeric : undefined;
  const message = isRecord(error) && typeof error.message === "string" ? error.message : typeof error === "string" ? error : "";
  return new OpenAICompatibleError("http", { ...(status !== undefined ? { status } : {}), contextLength: contextLengthPattern.test(message) });
}

/** Reads the body as text, or returns undefined and cancels it when it exceeds `limit` bytes. */
async function readLimited(response: Response, limit: number, signal: AbortSignal | undefined): Promise<string | undefined> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) return undefined;
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } catch {
    if (signal?.aborted) throw new OpenAICompatibleError("aborted");
    throw new OpenAICompatibleError("network");
  } finally {
    reader.cancel().catch(() => undefined);
  }
}

function readUsage(raw: Record<string, unknown>): OpenAICompatibleUsage {
  const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;
  const usage: OpenAICompatibleUsage = {};
  const prompt = number(raw.prompt_tokens);
  const completion = number(raw.completion_tokens);
  const cached = isRecord(raw.prompt_tokens_details) ? number(raw.prompt_tokens_details.cached_tokens) : undefined;
  const reasoning = isRecord(raw.completion_tokens_details) ? number(raw.completion_tokens_details.reasoning_tokens) : undefined;
  if (prompt !== undefined) usage.prompt_tokens = prompt;
  if (completion !== undefined) usage.completion_tokens = completion;
  if (cached !== undefined) usage.prompt_tokens_details = { cached_tokens: cached };
  if (reasoning !== undefined) usage.completion_tokens_details = { reasoning_tokens: reasoning };
  return usage;
}

async function bodyMatchesContextLength(response: Response, signal: AbortSignal | undefined): Promise<boolean> {
  if (!response.body) return false;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  try {
    while (bytes < errorBodyLimitBytes && !signal?.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      const slice = value.subarray(0, errorBodyLimitBytes - bytes);
      bytes += slice.byteLength;
      text += decoder.decode(slice, { stream: true });
    }
    text += decoder.decode();
  } catch {
    // An unreadable body is classified as no match.
  } finally {
    reader.cancel().catch(() => undefined);
  }
  return contextLengthPattern.test(text);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const modelCheckText = {
  keyRejected: "OpenAI-compatible model check failed: OPENAI_COMPATIBLE_API_KEY was rejected",
  modelMissing: "OpenAI-compatible model check failed: the endpoint does not list OPENAI_COMPATIBLE_MODEL",
  unreachable: "OpenAI-compatible model check failed: the endpoint could not be reached at OPENAI_COMPATIBLE_BASE_URL",
  cancelled: "OpenAI-compatible model check was cancelled",
} as const;

/**
 * Startup check: `GET {base}/models` proves the endpoint, key, and model without spending tokens. Failures use fixed
 * text that never quotes the key, the model setting, the URL, or a response body.
 */
export async function checkOpenAICompatibleModel(
  client: OpenAICompatibleClient,
  model: string,
  { timeoutMs = openAiCompatibleModelCheckTimeoutMs, signal }: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<void> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let ids: string[];
  try {
    ids = await client.listModels({ signal: combined });
  } catch (error) {
    if (signal?.aborted) throw new Error(modelCheckText.cancelled);
    if (error instanceof OpenAICompatibleError && error.kind === "http" && (error.status === 401 || error.status === 403)) {
      throw new Error(modelCheckText.keyRejected);
    }
    throw new Error(modelCheckText.unreachable);
  }
  if (!ids.includes(model)) throw new Error(modelCheckText.modelMissing);
}
