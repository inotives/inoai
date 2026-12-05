import { randomUUID } from "node:crypto";

import type { OpenAiCompatibleReasoningEffort } from "../../agent-instance/config.js";
import { RuntimeFailure, reviewInstructions } from "../../agent-runtime/ports.js";
import type {
  AgentHistoryEntry, AgentHistoryRow, AgentHistoryStore, AgentRuntime, ReviewOptions, RuntimeEvent, ToolApprovalOutcome, ToolApprovalPreview, ToolApprovals,
  TurnOptions, TurnToolPolicy,
} from "../../agent-runtime/ports.js";
import type { AgentSessionResolver } from "./anthropic-api-runtime.js";
import { runShellCommand } from "./local-shell.js";
import { decideToolCall, executeApprovedWrite, localToolDefinitions, toolText } from "./local-tools.js";
import type { ToolContext, ToolPreview } from "./local-tools.js";
import { OpenAICompatibleError } from "./openai-compatible-client.js";
import type {
  OpenAICompatibleAssistantMessage, OpenAICompatibleChatRequest, OpenAICompatibleChatResult, OpenAICompatibleClient, OpenAICompatibleMessage,
  OpenAICompatibleToolCall, OpenAICompatibleUsage,
} from "./openai-compatible-client.js";

export type OpenAICompatibleRuntimeOptions = {
  /** The client from `createOpenAICompatibleClient`. The runtime never sees the key itself. */
  client: Pick<OpenAICompatibleClient, "streamChat">;
  history: AgentHistoryStore;
  resolveSessionId: AgentSessionResolver;
  approvals: ToolApprovals;
  /** The runtime home's path, for the protected-path and shell mention rules. */
  runtimeHomePath: string;
  model: string;
  /** `OPENAI_COMPATIBLE_MAX_TOKENS`, sent as `max_tokens`. */
  maxTokens: number;
  reasoningEffort?: OpenAiCompatibleReasoningEffort;
  /** A request fails as `timed_out` after this long with no stream event. Paused while a tool runs or an approval waits. */
  idleTimeoutMs?: number;
  /** Wall-clock cap per Turn, including approval waits and tool runs. */
  turnTimeoutMs?: number;
  /** A Memory Review fails as `timed_out` after this long with no stream event. */
  reviewIdleTimeoutMs?: number;
  /** At most this many model requests per Turn. Tool calls in the last allowed response are not run. */
  maxRequests?: number;
  /** Test seam for the wall-clock cap. */
  now?: () => number;
};

type SessionState = { projectPath: string; instructions: string };
type ActiveTurn = { controller: AbortController; startedAt: number; cancelled: boolean; idleTimedOut: boolean; timeLimit: boolean };
type StopReason = "step" | "time" | "length" | "declined" | "cancelled";
type LoopOutcome = { kind: "answer"; text: string } | { kind: "stop"; reason: StopReason };
type TurnState = { toolRound: boolean; denials: number };

const actor = "openai-compatible";
export const openAiCompatibleMaxRequests = 25;
export const openAiCompatibleTurnTimeoutMs = 30 * 60_000;
export const openAiCompatibleReviewMaxTokens = 16_000;

// ---- Fixed texts. None carries endpoint text, a URL, or a key. All are excluded from Memory Review (T-0006). ----

export const openAiCompatibleAuthenticationNotice = "The OpenAI-compatible endpoint rejected the API key. Check OPENAI_COMPATIBLE_API_KEY in the runtime home's .env, restart inoai, then send a fresh request.";
/** Failure notice for a request the endpoint rejected before any output (a 4xx other than 401, 403, 429, or context length). */
export const openAiCompatibleRequestRejectedNotice = "The endpoint rejected the request. Check OPENAI_COMPATIBLE_MODEL and the other OPENAI_COMPATIBLE_* settings.";
/** Failure notice for `context_exhausted`. */
export const openAiCompatibleContextNotice = "This thread's OpenAI-compatible API conversation is too long for the model. Use /inoai reset to start a new session. If OPENAI_COMPATIBLE_MAX_TOKENS is larger than the model's context, lower it.";
export const openAiCompatibleStepLimitNotice = "The turn used too many tool steps and stopped before a final answer. Ask again with a narrower request.";
export const openAiCompatibleTimeLimitNotice = "The turn reached its time limit and stopped before a final answer. Ask again with a narrower request.";
export const openAiCompatibleLengthNotice = "The reply was too long to finish. Ask for a shorter answer or split the request.";
export const openAiCompatibleDeclinedNotice = "The model declined this request. You can rephrase it and try again.";
/** Added to a stop notice when one or more tool rounds ran in the Turn. */
export const openAiCompatibleChangedSuffix = "Files or commands may already have changed.";

/** The fixed assistant stubs stored after tool rounds when a Turn stops (M8). */
export const openAiCompatibleStubs = {
  step: "[Turn stopped: step limit]",
  time: "[Turn stopped: time limit]",
  length: "[Turn stopped: length limit]",
  declined: "[Turn stopped: declined]",
  cancelled: "[Turn cancelled]",
} as const satisfies Record<StopReason, string>;

const stopNotices = {
  step: openAiCompatibleStepLimitNotice,
  time: openAiCompatibleTimeLimitNotice,
  length: openAiCompatibleLengthNotice,
  declined: openAiCompatibleDeclinedNotice,
} as const satisfies Record<Exclude<StopReason, "cancelled">, string>;

/** Every answer text a stopped Turn can give: each stop notice, alone and with the changed suffix. */
export const openAiCompatibleStopNotices: readonly string[] = Object.values(stopNotices)
  .flatMap((notice) => [notice, `${notice} ${openAiCompatibleChangedSuffix}`]);

/** Fixed `tool` message texts the runtime gives the model. The tool layer's own texts live in `toolText`. */
export const openAiCompatibleToolText = {
  changeTooLarge: "Refused: the change is too large or cannot be shown safely for approval. Make smaller edits.",
  commandTooLarge: "Refused: the command is too large or cannot be shown safely for approval. Use a shorter, simpler command.",
  rejected: "Refused: the owner rejected this action.",
  expired: "Refused: the approval request expired.",
  approvalFailed: "Refused: the approval request failed.",
  afterDenial: "Refused: an earlier action in this response was not approved, so this change was not run.",
  notRun: "Not run: the turn stopped.",
} as const;

const changingTools = new Set(["write_file", "edit_file", "run_shell"]);

// Tool-layer texts that mean a policy or safety rule blocked the action. Only these count toward `tool_denials`;
// ordinary failures (invalid arguments, a missing file, no edit match, and similar) do not.
const blockedToolTexts: ReadonlySet<string> = new Set([
  toolText.writeNotAllowed, toolText.shellNotAllowed, toolText.taskWriteOutside, toolText.resultFile, toolText.outsideProject,
  toolText.protectedPath, toolText.commandMentionsProtected, toolText.readOnlyOrSpecial, toolText.unsafeFile, toolText.changedAfterPreview,
]);

/**
 * Agent Runtime for any OpenAI-compatible `/chat/completions` endpoint, with inoai's own local tool loop (IP-0010).
 * Every request starts with one `system` message holding the current instructions, then the replayed history from the
 * injected `AgentHistoryStore`, then the new user message. A Turn's rows are written in one transaction before its
 * answer is yielded. A Turn that fails, is cancelled, or stops before any tool round writes nothing; a Turn that stops
 * after tool rounds stores what ran plus a fixed stub (M8). Errors use fixed kinds and fixed notices only.
 */
export class OpenAICompatibleRuntime implements AgentRuntime {
  readonly displayName = "OpenAI-compatible API";
  readonly loginHint = "OPENAI_COMPATIBLE_API_KEY";
  readonly authenticationNotice = openAiCompatibleAuthenticationNotice;
  private readonly sessions = new Map<string, SessionState>();
  private readonly active = new Map<string, ActiveTurn>();
  private readonly client: Pick<OpenAICompatibleClient, "streamChat">;
  private readonly history: AgentHistoryStore;
  private readonly resolveSessionId: AgentSessionResolver;
  private readonly approvals: ToolApprovals;
  private readonly runtimeHomePath: string;
  private readonly model: string;
  private readonly maxTokens: number;
  private readonly reasoningEffort?: OpenAiCompatibleReasoningEffort;
  private readonly idleTimeoutMs: number;
  private readonly turnTimeoutMs: number;
  private readonly reviewIdleTimeoutMs: number;
  private readonly maxRequests: number;
  private readonly now: () => number;
  private closed = false;

  constructor({
    client, history, resolveSessionId, approvals, runtimeHomePath, model, maxTokens, reasoningEffort, idleTimeoutMs = 300_000,
    turnTimeoutMs = openAiCompatibleTurnTimeoutMs, reviewIdleTimeoutMs = 600_000, maxRequests = openAiCompatibleMaxRequests, now = Date.now,
  }: OpenAICompatibleRuntimeOptions) {
    this.client = client;
    this.history = history;
    this.resolveSessionId = resolveSessionId;
    this.approvals = approvals;
    this.runtimeHomePath = runtimeHomePath;
    this.model = model;
    this.maxTokens = maxTokens;
    this.reasoningEffort = reasoningEffort;
    this.idleTimeoutMs = idleTimeoutMs;
    this.turnTimeoutMs = turnTimeoutMs;
    this.reviewIdleTimeoutMs = reviewIdleTimeoutMs;
    this.maxRequests = maxRequests;
    this.now = now;
  }

  health(): { state: "ready" | "stopped" | "error" } { return { state: this.closed ? "stopped" : "ready" }; }

  // Pending approval rows stay pending; startup recovery closes them (M9). Aborting here only stops in-flight work.
  async close(): Promise<void> {
    this.closed = true;
    for (const turn of this.active.values()) {
      turn.cancelled = true;
      turn.controller.abort();
    }
  }

  // Writes nothing: the Session record is written on the first Turn, after the worker has bound this ID.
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

  async *runTurn(sessionId: string, prompt: string, options?: TurnOptions): AsyncGenerator<RuntimeEvent> {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error("Agent Session must be started or resumed first");
    if (this.active.has(sessionId)) throw new Error("Agent Session has an active turn");
    if (this.closed) throw new RuntimeFailure("pre_start", true);
    // No fail-open default: a missing policy is read-only, never chat.
    const policy: TurnToolPolicy = options?.toolPolicy ?? { mode: "read-only" };
    const turn: ActiveTurn = { controller: new AbortController(), startedAt: this.now(), cancelled: false, idleTimedOut: false, timeLimit: false };
    this.active.set(sessionId, turn);
    // The wall-clock cap also stops a pending approval, a running shell command, or a request in flight.
    const wall = setTimeout(() => {
      turn.timeLimit = true;
      turn.controller.abort();
    }, this.turnTimeoutMs);
    try {
      const { inoaiSessionId, messages } = await this.prepare(sessionId, session.instructions, prompt);
      const context: ToolContext = { workingFolder: session.projectPath, runtimeHomePath: this.runtimeHomePath, policy };
      const produced: OpenAICompatibleMessage[] = [];
      const state: TurnState = { toolRound: false, denials: 0 };
      let outcome: LoopOutcome;
      try {
        outcome = yield* this.loop(turn, sessionId, context, messages, produced, state);
      } catch (error) {
        if (!turn.cancelled) throw error;
        outcome = { kind: "stop", reason: "cancelled" };
      }
      if (turn.cancelled) {
        // A cancel after the final answer replaces that answer with the stub, so no two assistant messages follow each other.
        if (outcome.kind === "answer") produced.pop();
        outcome = { kind: "stop", reason: "cancelled" };
      }
      const user: AgentHistoryEntry = { role: "user", model: null, contentJson: JSON.stringify(prompt) };
      if (outcome.kind === "answer") {
        // Once the rows are written, the answer is yielded even if a cancel arrives now, so history and reply agree.
        await this.store(inoaiSessionId, sessionId, [user, assistantEntry(this.model, produced)]);
        if (state.denials > 0) yield { type: "tool_denials", count: state.denials };
        yield { type: "answer", text: outcome.text };
        return;
      }
      const reason = outcome.reason;
      // M8: after tool rounds, keep the coherent history up to the last tool result plus a fixed stub.
      if (state.toolRound) {
        const stubbed = [...produced, { role: "assistant", content: openAiCompatibleStubs[reason] } satisfies OpenAICompatibleMessage];
        try {
          await this.store(inoaiSessionId, sessionId, [user, assistantEntry(this.model, stubbed)]);
        } catch (error) {
          if (reason !== "cancelled") throw error;
        }
      }
      if (reason === "cancelled") throw new RuntimeFailure("cancelled");
      if (state.denials > 0) yield { type: "tool_denials", count: state.denials };
      yield { type: "answer", text: state.toolRound ? `${stopNotices[reason]} ${openAiCompatibleChangedSuffix}` : stopNotices[reason] };
    } finally {
      clearTimeout(wall);
      this.active.delete(sessionId);
    }
  }

  async cancel(sessionId: string): Promise<void> {
    const turn = this.active.get(sessionId);
    if (!turn) return;
    turn.cancelled = true;
    turn.controller.abort();
  }

  // A Memory Review is one throwaway request (ADR 0010): no tools, no history, and `reviewInstructions` as the system
  // message. Nothing is stored, so every failure is replay-safe.
  async review(prompt: string, { signal }: ReviewOptions = {}): Promise<string> {
    if (this.closed) throw new RuntimeFailure("pre_start", true);
    if (signal?.aborted) throw new RuntimeFailure("cancelled", true);
    const key = `review:${randomUUID()}`;
    const turn: ActiveTurn = { controller: new AbortController(), startedAt: this.now(), cancelled: false, idleTimedOut: false, timeLimit: false };
    const onAbort = () => {
      turn.cancelled = true;
      turn.controller.abort();
    };
    this.active.set(key, turn);
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const events = this.request(turn, {
        model: this.model,
        messages: [{ role: "system", content: reviewInstructions }, { role: "user", content: prompt }],
        maxTokens: Math.min(this.maxTokens, openAiCompatibleReviewMaxTokens),
        ...(this.reasoningEffort ? { reasoningEffort: this.reasoningEffort } : {}),
      }, false, this.reviewIdleTimeoutMs);
      let next = await events.next();
      while (!next.done) next = await events.next();
      const result = next.value;
      if (turn.cancelled) throw new RuntimeFailure("cancelled");
      // Fail closed on anything but a finished reply of plain text.
      if (result === "time" || result.message.tool_calls?.length || result.finishReason !== "stop") throw new RuntimeFailure("uncertain");
      return result.message.content;
    } catch (error) {
      throw new RuntimeFailure(error instanceof RuntimeFailure ? error.kind : "uncertain", true);
    } finally {
      signal?.removeEventListener("abort", onAbort);
      this.active.delete(key);
    }
  }

  // The tool loop. Returns the final answer or a stop reason; throws RuntimeFailure for request failures.
  private async *loop(
    turn: ActiveTurn, agentSessionId: string, context: ToolContext, messages: OpenAICompatibleMessage[], produced: OpenAICompatibleMessage[], state: TurnState,
  ): AsyncGenerator<RuntimeEvent, LoopOutcome> {
    for (let requests = 1; ; requests++) {
      if (turn.cancelled) return { kind: "stop", reason: "cancelled" };
      if (this.timeUp(turn)) return { kind: "stop", reason: "time" };
      const result = yield* this.request(turn, {
        model: this.model,
        messages,
        maxTokens: this.maxTokens,
        tools: localToolDefinitions,
        ...(this.reasoningEffort ? { reasoningEffort: this.reasoningEffort } : {}),
      }, state.toolRound);
      if (result === "time") return { kind: "stop", reason: "time" };
      const usage = usageEvent(result.usage);
      if (usage) yield usage;
      const message = result.message;
      const calls = message.tool_calls ?? [];
      // Any tool call makes this a tool round, whatever the finish_reason.
      if (calls.length > 0) {
        if (requests >= this.maxRequests) return { kind: "stop", reason: "step" };
        // reasoning_content stays on the in-Turn message for the next request; storage drops it.
        messages.push(message);
        produced.push(storedAssistant(message));
        state.toolRound = true;
        const denial = { blocked: false };
        for (const call of calls) {
          const content = await this.runTool(turn, agentSessionId, context, call, state, denial);
          const toolMessage: OpenAICompatibleMessage = { role: "tool", tool_call_id: call.id, content };
          messages.push(toolMessage);
          produced.push(toolMessage);
        }
        continue;
      }
      if (result.finishReason === "length") return { kind: "stop", reason: "length" };
      if (result.finishReason === "content_filter") return { kind: "stop", reason: "declined" };
      if (result.finishReason !== undefined && result.finishReason !== "stop") throw new RuntimeFailure("uncertain");
      produced.push(storedAssistant(message));
      return { kind: "answer", text: message.content };
    }
  }

  // Runs one tool call and returns its `tool` message text. Calls run one at a time, so at most one card is open.
  private async runTool(
    turn: ActiveTurn, agentSessionId: string, context: ToolContext, call: OpenAICompatibleToolCall, state: TurnState, denial: { blocked: boolean },
  ): Promise<string> {
    const stopping = () => turn.cancelled || this.timeUp(turn);
    if (stopping()) return openAiCompatibleToolText.notRun;
    const name = call.function.name;
    // D10: after a Reject, expiry, or failed approval, the rest of this response's changes get no card. Reads still run.
    if (denial.blocked && changingTools.has(name)) {
      state.denials++;
      return openAiCompatibleToolText.afterDenial;
    }
    const signal = turn.controller.signal;
    const decision = await decideToolCall(context, name, call.function.arguments, { signal });
    if (decision.kind !== "needs-approval") {
      // A Task-mode write returns its M7 refusal as a result, so change tools' results are checked too.
      if ((decision.kind === "refused" || changingTools.has(name)) && blockedToolTexts.has(decision.content)) state.denials++;
      return decision.content;
    }
    if (stopping()) return openAiCompatibleToolText.notRun;
    let outcome: ToolApprovalOutcome;
    try {
      outcome = await this.approvals.request(agentSessionId, approvalPreview(decision.preview), signal);
    } catch {
      outcome = "failed";
    }
    if (stopping()) return openAiCompatibleToolText.notRun;
    switch (outcome) {
      case "approved": {
        const preview = decision.preview;
        // The tool ran once started, so its own result is kept even if the Turn stops while it runs.
        if (preview.kind === "shell") return await runShellCommand(preview, { signal });
        const written = await executeApprovedWrite(preview);
        if (blockedToolTexts.has(written)) state.denials++;
        return written;
      }
      case "refused":
        state.denials++;
        return decision.preview.kind === "shell" ? openAiCompatibleToolText.commandTooLarge : openAiCompatibleToolText.changeTooLarge;
      case "rejected":
      case "expired":
      case "failed":
        state.denials++;
        denial.blocked = true;
        return outcome === "rejected" ? openAiCompatibleToolText.rejected : outcome === "expired" ? openAiCompatibleToolText.expired : openAiCompatibleToolText.approvalFailed;
    }
  }

  private timeUp(turn: ActiveTurn): boolean {
    if (!turn.timeLimit && this.now() - turn.startedAt >= this.turnTimeoutMs) turn.timeLimit = true;
    return turn.timeLimit;
  }

  // Resolves the inoai Session, writes the audit Session record once, and builds the request messages: one leading
  // system message with the current instructions, the replayed history, then the new user message. Nothing has been
  // sent yet, so a store failure is a replay-safe pre-start failure. A stored row that cannot be parsed or fails the
  // replay shape check would fail every retry the same way, so it is `history_unreadable` and never replayed.
  private async prepare(agentSessionId: string, instructions: string, prompt: string) {
    let inoaiSessionId: number | undefined;
    try {
      inoaiSessionId = await this.resolveSessionId(agentSessionId);
    } catch {
      throw new RuntimeFailure("pre_start", true);
    }
    if (inoaiSessionId === undefined) throw new RuntimeFailure("session_missing");
    let rows: AgentHistoryRow[];
    try {
      await this.history.readOrCreateHistorySession(inoaiSessionId, agentSessionId,
        { systemJson: JSON.stringify(instructions), toolsJson: JSON.stringify(localToolDefinitions), model: this.model }, actor);
      rows = await this.history.listHistory(inoaiSessionId, agentSessionId);
    } catch {
      throw new RuntimeFailure("pre_start", true);
    }
    const messages: OpenAICompatibleMessage[] = [{ role: "system", content: instructions }];
    try {
      for (const row of rows) messages.push(...replayRow(row.role, row.contentJson));
    } catch {
      throw new RuntimeFailure("history_unreadable");
    }
    messages.push({ role: "user", content: prompt });
    return { inoaiSessionId, messages };
  }

  private async store(inoaiSessionId: number, agentSessionId: string, entries: AgentHistoryEntry[]): Promise<void> {
    try {
      await this.history.appendHistory(inoaiSessionId, agentSessionId, entries, actor);
    } catch {
      throw new RuntimeFailure("uncertain");
    }
  }

  // One streamed request. The idle timer runs only while the request streams, so tool runs and approval waits pause
  // it. Returns "time" when the Turn's wall-clock cap aborted the request.
  private async *request(
    turn: ActiveTurn, request: Omit<OpenAICompatibleChatRequest, "signal">, toolRound: boolean, idleTimeoutMs = this.idleTimeoutMs,
  ): AsyncGenerator<RuntimeEvent, OpenAICompatibleChatResult | "time"> {
    if (turn.cancelled) throw new RuntimeFailure("cancelled");
    const idle = setTimeout(() => {
      turn.idleTimedOut = true;
      turn.controller.abort();
    }, idleTimeoutMs);
    try {
      const stream = this.client.streamChat({ ...request, signal: turn.controller.signal });
      let next = await stream.next();
      while (!next.done) {
        idle.refresh();
        if (next.value.type === "text") yield { type: "progress", text: next.value.text };
        next = await stream.next();
      }
      return next.value;
    } catch (error) {
      if (turn.cancelled) throw new RuntimeFailure("cancelled");
      if (turn.timeLimit) return "time";
      throw failure(turn, error, toolRound);
    } finally {
      clearTimeout(idle);
    }
  }
}

// Maps a client error to a fixed failure kind (M5). Response bodies, URLs, and keys are never carried forward. A
// failure is replay-safe only when the stream produced no output and no tool ran in this Turn.
function failure(turn: ActiveTurn, error: unknown, toolRound: boolean): RuntimeFailure {
  if (error instanceof RuntimeFailure) return error;
  const output = toolRound || (error instanceof OpenAICompatibleError && error.receivedData);
  if (turn.idleTimedOut) return new RuntimeFailure("timed_out", !output);
  if (!(error instanceof OpenAICompatibleError) || output) return new RuntimeFailure("uncertain");
  if (error.kind === "network") return new RuntimeFailure("pre_start", true);
  if (error.kind !== "http") return new RuntimeFailure("uncertain");
  const status = error.status;
  if (status === 401 || status === 403) return new RuntimeFailure("authentication");
  if (status === 429) return new RuntimeFailure("usage");
  // Context length applies only to a 400, or to a stream error event with no status.
  if (error.contextLength && (status === 400 || status === undefined)) return new RuntimeFailure("context_exhausted", false, openAiCompatibleContextNotice);
  if (status === undefined || status < 500) return new RuntimeFailure("pre_start", false, openAiCompatibleRequestRejectedNotice);
  return new RuntimeFailure("pre_start", true);
}

function approvalPreview(preview: ToolPreview): ToolApprovalPreview {
  return preview.kind === "shell" ? { kind: "command", command: preview.command, cwd: preview.cwd } : { kind: preview.kind, path: preview.path, diff: preview.diff };
}

// The stored copy of an assistant message: `reasoning_content` is dropped.
function storedAssistant(message: OpenAICompatibleAssistantMessage): OpenAICompatibleAssistantMessage {
  return { role: "assistant", content: message.content, ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}) };
}

function assistantEntry(model: string, messages: OpenAICompatibleMessage[]): AgentHistoryEntry {
  return { role: "assistant", model, contentJson: JSON.stringify(messages) };
}

// Expands one stored row back into request messages. A `user` row holds a string; an `assistant` row holds an array of
// assistant and tool messages. Any other shape is refused, so a malformed row never reaches the endpoint.
function replayRow(role: string, contentJson: string): OpenAICompatibleMessage[] {
  const value: unknown = JSON.parse(contentJson);
  if (role === "user" && typeof value === "string") return [{ role: "user", content: value }];
  if (role === "assistant" && Array.isArray(value) && value.every(isReplayMessage)) return value;
  throw new Error("Unreadable history row");
}

function isReplayMessage(value: unknown): value is OpenAICompatibleMessage {
  if (typeof value !== "object" || value === null) return false;
  const message = value as Record<string, unknown>;
  if (message.role === "tool") return typeof message.tool_call_id === "string" && typeof message.content === "string";
  return message.role === "assistant" && typeof message.content === "string" && (message.tool_calls === undefined || Array.isArray(message.tool_calls));
}

// One round's usage. The consumer sums the events of a Turn. No cost is recorded.
function usageEvent(usage: OpenAICompatibleUsage | undefined): RuntimeEvent | undefined {
  if (!usage) return undefined;
  const count = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
  const values = {
    inputTokens: count(usage.prompt_tokens),
    outputTokens: count(usage.completion_tokens),
    cachedInputTokens: count(usage.prompt_tokens_details?.cached_tokens),
    reasoningTokens: count(usage.completion_tokens_details?.reasoning_tokens),
  };
  const reported = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
  return Object.keys(reported).length ? { type: "usage", ...reported } : undefined;
}
