import { randomUUID } from "node:crypto";

import type Anthropic from "@anthropic-ai/sdk";
import { APIConnectionError, APIError, APIUserAbortError } from "@anthropic-ai/sdk";
import type {
  BetaContentBlock, BetaContentBlockParam, BetaMCPToolset, BetaMessage, BetaMessageParam, BetaRequestMCPServerURLDefinition,
  BetaTextBlockParam, BetaToolUnion, BetaUsage, BetaWebFetchTool20260209, BetaWebSearchTool20260209, MessageCreateParamsBase,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";

import type { AnthropicApiEffort } from "../../agent-instance/config.js";
import { RuntimeFailure, reviewInstructions } from "../../agent-runtime/ports.js";
import type {
  AgentHistoryEntry, AgentHistoryRow, AgentHistorySession, AgentHistoryStore, AgentRuntime, ApiConnectionServer, ConnectionStatus,
  ReviewOptions, RuntimeEvent, TurnOptions,
} from "../../agent-runtime/ports.js";

/** Resolves an Agent Session ID to its inoai `sessions.id`, or `undefined` when no active Session owns it. */
export type AgentSessionResolver = (agentSessionId: string) => Promise<number | undefined>;

export type AnthropicApiRuntimeOptions = {
  /** The pinned client from `createAnthropicApiClient`. The runtime never sees the key itself. */
  client: Anthropic;
  history: AgentHistoryStore;
  resolveSessionId: AgentSessionResolver;
  model: string;
  effort?: AnthropicApiEffort;
  /** The model's maximum `max_tokens`, from `checkAnthropicApiModel`. */
  modelMaxTokens: number;
  /** A Turn fails as `timed_out` after this long with no stream event. */
  idleTimeoutMs?: number;
  /** A Memory Review fails as `timed_out` after this long with no stream event. */
  reviewIdleTimeoutMs?: number;
};

type SessionState = { projectPath: string; instructions: string };
type ActiveTurn = { controller: AbortController; produced: boolean; cancelled: boolean; timedOut: boolean };

const actor = "anthropic-api";
export const anthropicApiMaxOutputTokens = 64_000;
export const anthropicApiMaxContinuations = 5;
export const anthropicApiMaxSources = 5;
export const anthropicApiReviewMaxTokens = 16_000;

/** Fixed answer when the whole fallback chain declined. Never carries API text; excluded from Memory Review. */
export const anthropicApiAuthenticationNotice = "The Anthropic API key was rejected. Check ANTHROPIC_API_KEY in the runtime home's .env, restart inoai, then send a fresh request.";
export const anthropicApiRefusalNotice = "The model declined this request, so this reply was not saved to the conversation. You can rephrase it and try again.";
/** Fixed answer when the reply hit the output limit. Never carries API text; excluded from Memory Review. */
export const anthropicApiMaxTokensNotice = "The reply was too long to finish, so it was not saved to the conversation. Ask for a shorter answer or split the request.";
/** Fixed notice when the API could not use a connection's server (ADR 0035 D8). Names only the connection. */
export function anthropicApiConnectionNotice(name: string): string {
  return `Connection ${name} could not be reached or rejected its credentials; check connections.json and .env.`;
}
// The API's 400 for an MCP server it could not use, as the IP-0013 live check saw it:
// "mcp_servers[0] 'bad': Connection error while communicating with MCP server. ..."
const mcpServerErrorPattern = /^mcp_servers\[\d+\] '([a-z0-9][a-z0-9_-]{0,31})':/;

// Models that accept server-side refusal fallbacks (`fallbacks: "default"`). Other models get neither the beta nor the param.
const fallbackModels = new Set(["claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"]);
const fallbackBeta = "server-side-fallback-2026-07-01";
// Anthropic's server-side MCP connector (ADR 0035). This version records each server's tool list as an
// `mcp_tool_listing` block, so replaying it keeps a thread's tools stable when a server changes its own.
export const anthropicApiMcpBeta = "mcp-client-2026-09-15";

/** The pinned server tools, in a fixed order so the frozen prefix is deterministic. No local tools exist. */
export const anthropicApiTools: BetaToolUnion[] = [
  { type: "web_search_20260209", name: "web_search", allowed_callers: ["direct"], max_uses: 5 } satisfies BetaWebSearchTool20260209,
  { type: "web_fetch_20260209", name: "web_fetch", allowed_callers: ["direct"], max_uses: 5, max_content_tokens: 20_000 } satisfies BetaWebFetchTool20260209,
];

/**
 * One `mcp_toolset` per connection (ADR 0035 D3): no config for `"all"`, otherwise every tool disabled by default and each
 * listed tool enabled. It holds no URL or token, so it can be frozen with the Session.
 */
export function connectionToolset(name: string, allow: ApiConnectionServer["allow"]): BetaMCPToolset {
  if (allow === "all") return { type: "mcp_toolset", mcp_server_name: name };
  return { type: "mcp_toolset", mcp_server_name: name, default_config: { enabled: false },
    ...(allow.length ? { configs: Object.fromEntries(allow.map((tool) => [tool, { enabled: true }])) } : {}) };
}

/**
 * Agent Runtime for the Anthropic Messages API. Each Agent Session's history lives in the injected `AgentHistoryStore`
 * and is resent on every Turn. The system prompt and tool list are frozen on the Session's first Turn; a later
 * instruction change is appended as a mid-conversation `role: "system"` message. A Turn's rows are written in one
 * transaction before its answer is yielded; a failed or cancelled Turn writes nothing. Errors use fixed kinds only.
 */
export class AnthropicApiRuntime implements AgentRuntime {
  readonly displayName = "Anthropic API";
  readonly loginHint = "ANTHROPIC_API_KEY";
  readonly authenticationNotice = anthropicApiAuthenticationNotice;
  private readonly sessions = new Map<string, SessionState>();
  private readonly active = new Map<string, ActiveTurn>();
  private readonly client: Anthropic;
  private readonly history: AgentHistoryStore;
  private readonly resolveSessionId: AgentSessionResolver;
  private readonly model: string;
  private readonly effort?: AnthropicApiEffort;
  private readonly maxTokens: number;
  private readonly idleTimeoutMs: number;
  private readonly reviewIdleTimeoutMs: number;
  private closed = false;

  constructor({ client, history, resolveSessionId, model, effort, modelMaxTokens, idleTimeoutMs = 300_000, reviewIdleTimeoutMs = 600_000 }: AnthropicApiRuntimeOptions) {
    this.client = client;
    this.history = history;
    this.resolveSessionId = resolveSessionId;
    this.model = model;
    this.effort = effort;
    this.maxTokens = Math.min(modelMaxTokens, anthropicApiMaxOutputTokens);
    this.idleTimeoutMs = idleTimeoutMs;
    this.reviewIdleTimeoutMs = reviewIdleTimeoutMs;
  }

  health(): { state: "ready" | "stopped" | "error" } { return { state: this.closed ? "stopped" : "ready" }; }

  async close(): Promise<void> {
    this.closed = true;
    for (const turn of this.active.values()) {
      turn.cancelled = true;
      turn.controller.abort();
    }
  }

  // Writes nothing: the Session record is frozen on the first Turn, after the worker has bound this ID.
  async createSession(projectPath: string, instructions: string): Promise<string> {
    const id = randomUUID();
    this.sessions.set(id, { projectPath, instructions });
    return id;
  }

  // A Session with no stored rows is simply empty; it is never `session_missing`.
  async resumeSession(sessionId: string, projectPath: string, instructions: string): Promise<void> {
    if (this.active.has(sessionId)) throw new Error("Agent Session has an active turn");
    this.sessions.set(sessionId, { projectPath, instructions });
  }

  async *runTurn(sessionId: string, prompt: string, options: TurnOptions = {}): AsyncGenerator<RuntimeEvent> {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error("Agent Session must be started or resumed first");
    if (this.active.has(sessionId)) throw new Error("Agent Session has an active turn");
    if (this.closed) throw new RuntimeFailure("pre_start", true);
    const turn: ActiveTurn = { controller: new AbortController(), produced: false, cancelled: false, timedOut: false };
    this.active.set(sessionId, turn);
    // Only the API shape is read; a Claude-shaped value (never sent to this runtime) means no connections.
    const servers = options.connections && "apiServers" in options.connections ? options.connections.apiServers : {};
    try {
      const { inoaiSessionId, system, tools, messages, entries } = await this.prepare(sessionId, session.instructions, prompt, servers);
      // ADR 0035 D5: the thread's connections are the toolsets frozen on its first Turn. Each needs its server in the
      // current file; `mcp_servers` (URL and token) is built per request and never stored.
      const frozen = tools.flatMap((tool) => tool.type === "mcp_toolset" ? [tool.mcp_server_name] : []);
      if (frozen.some((name) => !Object.hasOwn(servers, name))) throw new RuntimeFailure("connections_changed");
      const mcpServers: BetaRequestMCPServerURLDefinition[] = frozen.map((name) => {
        const { url, authorizationToken } = servers[name]!;
        return { type: "url", name, url, ...(authorizationToken !== undefined ? { authorization_token: authorizationToken } : {}) };
      });
      const betas = [...(fallbackModels.has(this.model) ? [fallbackBeta] : []), ...(frozen.length ? [anthropicApiMcpBeta] : [])];
      // Until a reply shows a connection in use, its status is unknown (D6); the final report replaces this one. A Turn
      // with connections always reports, even an empty list, so a thread frozen without them records no status.
      if (options.connections) yield { type: "connection_status", connections: frozen.map((name) => ({ name, status: "unknown" as const })) };
      for (let continuations = 0; ; continuations++) {
        let message: BetaMessage;
        try {
          message = yield* this.request(turn, { model: this.model, max_tokens: this.maxTokens, system, tools, messages: replayable(messages),
          thinking: { type: "adaptive" }, ...(this.effort ? { output_config: { effort: this.effort } } : {}), cache_control: { type: "ephemeral" },
          ...(betas.length ? { betas } : {}), ...(fallbackModels.has(this.model) ? { fallbacks: "default" as const } : {}),
          ...(mcpServers.length ? { mcp_servers: mcpServers } : {}) }, frozen);
        } catch (error) {
          // D8: the API refused the request because it could not use a connection's server. Report it as failed.
          if (error instanceof ConnectionFailure) {
            yield { type: "connection_status", connections: frozen.map((name) => ({ name, status: name === error.connection ? "failed" as const : "unknown" as const })) };
          }
          throw error;
        }
        const usage = usageEvent(message.usage);
        if (usage) yield usage;
        // Thinking and server-tool blocks are kept unchanged so the next request can replay them.
        messages.push({ role: "assistant", content: message.content as BetaContentBlockParam[] });
        entries.push({ role: "assistant", model: message.model, contentJson: JSON.stringify(message.content) });
        if (message.stop_reason === "end_turn") break;
        if (message.stop_reason === "model_context_window_exceeded") throw new RuntimeFailure("context_exhausted");
        // A refused or output-limited Turn writes no history and answers with fixed text only.
        const notice = message.stop_reason === "refusal" ? anthropicApiRefusalNotice : message.stop_reason === "max_tokens" ? anthropicApiMaxTokensNotice : undefined;
        if (notice) {
          if (turn.cancelled) throw new RuntimeFailure("cancelled");
          if (frozen.length) yield { type: "connection_status", connections: connectionStatuses(frozen, entries) };
          yield { type: "answer", text: notice };
          return;
        }
        // The API resumes a paused server-tool loop from the trailing assistant content; no extra user message is sent.
        if (message.stop_reason === "pause_turn" && continuations < anthropicApiMaxContinuations) continue;
        throw new RuntimeFailure("uncertain");
      }
      const blocks = entries.filter((entry) => entry.role === "assistant").flatMap((entry) => JSON.parse(entry.contentJson) as BetaContentBlock[]);
      const answer = blocks.map((block) => block.type === "text" ? block.text : "").join("") + sourcesList(blocks);
      if (turn.cancelled) throw new RuntimeFailure("cancelled");
      try {
        await this.history.appendHistory(inoaiSessionId, sessionId, entries, actor);
      } catch {
        throw new RuntimeFailure("uncertain");
      }
      if (frozen.length) yield { type: "connection_status", connections: connectionStatuses(frozen, entries) };
      yield { type: "answer", text: answer };
    } finally {
      this.active.delete(sessionId);
    }
  }

  async cancel(sessionId: string): Promise<void> {
    const turn = this.active.get(sessionId);
    if (!turn) return;
    turn.cancelled = true;
    turn.controller.abort();
  }

  // A Memory Review is one throwaway, text-only request (ADR 0010): no tools, no history, no fallbacks, thinking, or
  // betas, and `reviewInstructions` as the system prompt. Nothing is stored, so every failure is replay-safe.
  async review(prompt: string, { signal }: ReviewOptions = {}): Promise<string> {
    if (this.closed) throw new RuntimeFailure("pre_start", true);
    if (signal?.aborted) throw new RuntimeFailure("cancelled", true);
    const key = `review:${randomUUID()}`;
    const turn: ActiveTurn = { controller: new AbortController(), produced: false, cancelled: false, timedOut: false };
    const onAbort = () => {
      turn.cancelled = true;
      turn.controller.abort();
    };
    this.active.set(key, turn);
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const events = this.request(turn, { model: this.model, max_tokens: Math.min(this.maxTokens, anthropicApiReviewMaxTokens),
        system: reviewInstructions, messages: [{ role: "user", content: textContent(prompt) }] }, [], this.reviewIdleTimeoutMs);
      let next = await events.next();
      while (!next.done) next = await events.next();
      const message = next.value;
      if (turn.cancelled) throw new RuntimeFailure("cancelled");
      if (message.stop_reason === "model_context_window_exceeded") throw new RuntimeFailure("context_exhausted");
      // Fail closed on anything but a finished reply of text (and any thinking, which is dropped).
      const textOnly = message.content.every((block) => block.type === "text" || block.type === "thinking" || block.type === "redacted_thinking");
      if (message.stop_reason !== "end_turn" || !textOnly) throw new RuntimeFailure("uncertain");
      return message.content.map((block) => block.type === "text" ? block.text : "").join("");
    } catch (error) {
      throw new RuntimeFailure(error instanceof RuntimeFailure ? error.kind : "uncertain", true);
    } finally {
      signal?.removeEventListener("abort", onAbort);
      this.active.delete(key);
    }
  }

  // Reads the frozen prefix and stored history, and builds this Turn's new rows. Nothing has been sent yet, so a
  // store failure is a replay-safe pre-start failure. A stored value that cannot be parsed would fail every retry the
  // same way, so it is `history_unreadable` and never replayed.
  private async prepare(agentSessionId: string, instructions: string, prompt: string, servers: Readonly<Record<string, ApiConnectionServer>>) {
    let inoaiSessionId: number | undefined;
    try {
      inoaiSessionId = await this.resolveSessionId(agentSessionId);
    } catch {
      throw new RuntimeFailure("pre_start", true);
    }
    if (inoaiSessionId === undefined) throw new RuntimeFailure("session_missing");
    let frozen: AgentHistorySession;
    let rows: AgentHistoryRow[];
    try {
      // A new Session freezes its connection toolsets after the server tools (ADR 0035 D5); an existing one keeps its own.
      const toolsets = Object.entries(servers).map(([name, server]) => connectionToolset(name, server.allow));
      frozen = await this.history.readOrCreateHistorySession(inoaiSessionId, agentSessionId,
        { systemJson: JSON.stringify(instructions), toolsJson: JSON.stringify([...anthropicApiTools, ...toolsets]), model: this.model }, actor);
      rows = await this.history.listHistory(inoaiSessionId, agentSessionId);
    } catch {
      throw new RuntimeFailure("pre_start", true);
    }
    try {
      const system = JSON.parse(frozen.systemJson) as string;
      const tools = JSON.parse(frozen.toolsJson) as BetaToolUnion[];
      const messages: BetaMessageParam[] = rows.map((row) => ({ role: row.role, content: JSON.parse(row.contentJson) }) as BetaMessageParam);
      // The instructions the model currently follows: the latest stored system message, or the frozen prompt.
      const latestSystem = rows.filter((row) => row.role === "system").at(-1)?.contentJson ?? JSON.stringify(textContent(system));
      const entries: AgentHistoryEntry[] = [{ role: "user", model: null, contentJson: JSON.stringify(textContent(prompt)) }];
      const current = JSON.stringify(textContent(instructions));
      // A system message must follow a user message, so it comes after this Turn's prompt.
      if (current !== latestSystem) entries.push({ role: "system", model: null, contentJson: current });
      for (const entry of entries) messages.push({ role: entry.role, content: JSON.parse(entry.contentJson) } as BetaMessageParam);
      return { inoaiSessionId, system, tools, messages, entries };
    } catch {
      throw new RuntimeFailure("history_unreadable");
    }
  }

  private async *request(turn: ActiveTurn, params: MessageCreateParamsBase, connections: readonly string[] = [], idleTimeoutMs = this.idleTimeoutMs): AsyncGenerator<RuntimeEvent, BetaMessage> {
    if (turn.cancelled) throw new RuntimeFailure("cancelled");
    const idle = setTimeout(() => {
      turn.timedOut = true;
      turn.controller.abort();
    }, idleTimeoutMs);
    try {
      const stream = this.client.beta.messages.stream(params, { signal: turn.controller.signal });
      for await (const event of stream) {
        idle.refresh();
        turn.produced = true;
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") yield { type: "progress", text: event.delta.text };
      }
      return await stream.finalMessage();
    } catch (error) {
      throw failure(turn, error, connections);
    } finally {
      clearTimeout(idle);
    }
  }
}

/**
 * A request the API refused before streaming because it could not use one connection's server (ADR 0035 D8). Nothing
 * ran, so it is a `pre_start` failure, but not replay-safe: the same server would fail again. It carries the fixed
 * notice naming the connection, and it does not drop the worker to global FIFO as `uncertain` would.
 */
class ConnectionFailure extends RuntimeFailure {
  constructor(readonly connection: string) {
    super("pre_start", false, anthropicApiConnectionNotice(connection));
  }
}

// Maps an SDK error to a fixed failure kind. SDK messages and response bodies are never carried forward; only a
// connection name that matches one of this Turn's connections is read from an MCP server error.
function failure(turn: ActiveTurn, error: unknown, connections: readonly string[] = []): RuntimeFailure {
  if (error instanceof RuntimeFailure) return error;
  if (turn.cancelled) return new RuntimeFailure("cancelled");
  if (turn.timedOut) return new RuntimeFailure("timed_out");
  // After any stream output, including in a continuation, the outcome is unknown and never replayed.
  if (turn.produced || !(error instanceof APIError) || error instanceof APIUserAbortError) return new RuntimeFailure("uncertain");
  if (error instanceof APIConnectionError) return new RuntimeFailure("pre_start", true);
  // An SSE `error` event has no HTTP status: the request was accepted, so the outcome is unknown.
  if (error.status === undefined) return new RuntimeFailure("uncertain");
  if (error.status === 401 || error.status === 403) return new RuntimeFailure("authentication");
  if (error.status === 429 || error.type === "billing_error") return new RuntimeFailure("usage");
  if (error.status === 400 && /prompt is too long/i.test(error.apiMessage ?? "")) return new RuntimeFailure("context_exhausted");
  const server = error.status === 400 ? mcpServerErrorPattern.exec(error.apiMessage ?? "")?.[1] : undefined;
  if (server !== undefined && connections.includes(server)) return new ConnectionFailure(server);
  if (error.status >= 500) return new RuntimeFailure("pre_start", true);
  return new RuntimeFailure("uncertain");
}

function textContent(text: string): BetaTextBlockParam[] {
  return [{ type: "text", text }];
}

// A `Sources:` list of the unique web search results the answer's text cites, or "" when it cites none. Fetched pages
// carry no citations: the pinned web_fetch tool leaves citations disabled.
function sourcesList(blocks: BetaContentBlock[]): string {
  const sources = new Map<string, string>();
  for (const block of blocks) {
    if (block.type !== "text") continue;
    for (const citation of block.citations ?? []) {
      if (citation.type !== "web_search_result_location" || !citation.url || sources.has(citation.url)) continue;
      sources.set(citation.url, citation.title?.replace(/\s+/g, " ").trim() || citation.url);
    }
  }
  const lines = [...sources].slice(0, anthropicApiMaxSources).map(([url, title]) => title === url ? `- ${url}` : `- ${title}: ${url}`);
  return lines.length ? `\n\nSources:\n${lines.join("\n")}` : "";
}

// Rows are stored raw; this filter runs on replay. In each run of consecutive assistant messages (one Turn, possibly
// split by pause_turn) that holds a `fallback` block, the API requires leaving out the thinking, redacted_thinking,
// tool_use, and unmatched server_tool_use and mcp_tool_use blocks before the final `fallback` block. The `fallback` block stays in place.
function replayable(messages: BetaMessageParam[]): BetaMessageParam[] {
  const result: BetaMessageParam[] = [];
  for (let start = 0; start < messages.length;) {
    let end = start + 1;
    if (messages[start]!.role === "assistant") while (end < messages.length && messages[end]!.role === "assistant") end++;
    const run = messages.slice(start, end);
    start = end;
    const contents = run.map((message) => typeof message.content === "string" ? undefined : message.content);
    const lastMessage = lastIndex(contents, (content) => content?.some((block) => block.type === "fallback") ?? false);
    if (run[0]!.role !== "assistant" || lastMessage < 0) {
      result.push(...run);
      continue;
    }
    const lastBlock = lastIndex(contents[lastMessage]!, (block) => block.type === "fallback");
    const resultIds = new Set(contents.flatMap((content) => content ?? []).flatMap((block) => "tool_use_id" in block && block.type !== "tool_result" ? [block.tool_use_id] : []));
    run.forEach((message, index) => {
      const content = contents[index];
      if (!content || index > lastMessage) {
        result.push(message);
        return;
      }
      const kept = content.filter((block, position) => (index === lastMessage && position >= lastBlock) || !(
        block.type === "thinking" || block.type === "redacted_thinking" || block.type === "tool_use"
        || ((block.type === "server_tool_use" || block.type === "mcp_tool_use") && !resultIds.has(block.id))));
      if (kept.length) result.push({ ...message, content: kept } as BetaMessageParam);
    });
  }
  return result;
}

// ADR 0035 D6: a connection is `connected` when this Turn's replies hold its tool listing or a successful tool result,
// otherwise `unknown`. Only the frozen names are reported, in frozen order.
function connectionStatuses(frozen: string[], entries: AgentHistoryEntry[]): { name: string; status: ConnectionStatus }[] {
  const seen = new Set<string>();
  const servers = new Map<string, string>();
  const blocks = entries.filter((entry) => entry.role === "assistant").flatMap((entry) => JSON.parse(entry.contentJson) as BetaContentBlock[]);
  for (const block of blocks) {
    if (block.type === "mcp_tool_listing") seen.add(block.mcp_server_name);
    else if (block.type === "mcp_tool_use") servers.set(block.id, block.server_name);
  }
  for (const block of blocks) {
    if (block.type !== "mcp_tool_result" || block.is_error) continue;
    const server = servers.get(block.tool_use_id);
    if (server !== undefined) seen.add(server);
  }
  return frozen.map((name) => ({ name, status: seen.has(name) ? "connected" : "unknown" }));
}

function lastIndex<T>(items: T[], match: (item: T) => boolean): number {
  for (let index = items.length - 1; index >= 0; index--) if (match(items[index]!)) return index;
  return -1;
}

// Input includes cache writes; cache reads are reported apart. No cost is recorded. With fallbacks, top-level usage
// covers only the serving attempt, so the per-attempt `iterations` are summed when present.
function usageEvent(usage: BetaUsage | undefined): RuntimeEvent | undefined {
  if (!usage) return undefined;
  const count = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
  const attempts = usage.iterations?.filter((entry) => entry.type === "message" || entry.type === "fallback_message");
  const parts: Array<Pick<BetaUsage, "input_tokens" | "cache_creation_input_tokens" | "cache_read_input_tokens" | "output_tokens">> = attempts?.length ? attempts : [usage];
  const sum = (field: "input_tokens" | "cache_creation_input_tokens" | "cache_read_input_tokens" | "output_tokens") =>
    parts.reduce<number | undefined>((total, part) => {
      const value = count(part[field]);
      return value === undefined ? total : (total ?? 0) + value;
    }, undefined);
  const input = sum("input_tokens");
  const values = {
    inputTokens: input === undefined ? undefined : input + (sum("cache_creation_input_tokens") ?? 0),
    cachedInputTokens: sum("cache_read_input_tokens"),
    outputTokens: sum("output_tokens"),
  };
  const reported = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
  return Object.keys(reported).length ? { type: "usage", ...reported } : undefined;
}
