import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

import { RuntimeFailure, reviewInstructions } from "../../agent-runtime/ports.js";
import type { AgentRuntime, ReviewOptions, RuntimeEvent, TurnOptions, TurnToolPolicy } from "../../agent-runtime/ports.js";
import type { AntigravityEffort, AntigravityMode } from "../../agent-instance/config.js";

// A new Agent Session starts under an inoai key and is rebound to the conversation ID from the `init` event, as the
// OpenCode adapter rebinds to `ses_`. Both keys map to one state. "orphaned": an inoai key from an earlier process
// that never received its conversation ID, so there is nothing to resume.
type SessionState = { projectPath: string; instructions: string; conversationId?: string; orphaned: boolean };
// Registered under every key of its session (the inoai key and, once bound, the conversation ID), so a caller that
// moved to the streamed ID can still cancel the Turn and cannot start a second one.
type ActiveTurn = { child?: ChildProcess; exited?: Promise<void>; cancelRequested?: boolean; keys: Set<string> };
type Usage = { input_tokens?: unknown; output_tokens?: unknown; thinking_tokens?: unknown; cache_read_tokens?: unknown };
type StreamEvent = {
  event?: unknown;
  conversation_id?: unknown;
  step_update?: { step_type?: unknown; state?: unknown; tool_info?: { error?: { message?: unknown } } };
  result?: { conversation_id?: unknown; status?: unknown; response?: unknown; error?: unknown; usage?: Usage };
};
type Result = NonNullable<StreamEvent["result"]>;
type Attempt = { spawnFailed: boolean; timedOut: boolean; mismatched: boolean; exitCode: number | null; result?: Result; stepDenials: number; stderrDenials: number };

/** The `agy` settings for one run, passed with `--settings` and never saved by `agy`. */
export type AntigravitySettings = { agentMode: string; toolPermission?: "request-review"; permissions: { allow?: string[]; ask?: string[]; deny: string[] } };

// Called at most once per Turn with only the Agent Session ID, a denial count, and whether the Turn answered.
export type AntigravityPermissionDenialListener = (sessionId: string, count: number, completed: boolean) => void;
export type AntigravityRuntimeOptions = {
  executable?: string;
  /** Files every run denies to `read_file` and `write_file`: the runtime home's `.env` (IP-0012 D6). */
  protectedFiles: string[];
  mode?: AntigravityMode;
  model?: string;
  effort?: AntigravityEffort;
  idleTimeoutMs?: number;
  reviewTimeoutMs?: number;
  onPermissionDenied?: AntigravityPermissionDenialListener;
  signal?: AbortSignal;
};

const newSessionPrefix = "inoai-new:";
// agy conversation IDs reach argv, so only this shape is ever used, streamed or resumed.
const conversationIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// A refused tool step. The rest of the message names the raw path or command and is never kept.
const permissionRefusal = "permission check failed";
// stderr names each tool that headless mode auto-denied. Only matching lines are counted; nothing else is read.
const stderrAutoDenial = /headless mode cannot prompt for, so it was auto-denied/;
const notFoundError = /^conversation "[^"]*" not found$/;
const authenticationError = /authenticat|unauthori[sz]ed|not signed in|sign[- ]?in (?:is )?required|login (?:is )?required/i;
const usageError = /quota|rate[- ]?limit|resource[_ ]exhausted|too many requests|\b429\b|credits/i;
const maxCheckBytes = 65_536;
export const antigravityAuthenticationNotice = "Antigravity could not use your Google sign-in. Run agy locally to sign in again, then send a fresh request.";
// agy ends a headless turn with no answer once it refuses a tool, so such a Turn is a clean refusal, not an unknown state.
export const antigravityRefusedToolNotice = "Antigravity stopped because a tool it tried is not allowed here; nothing was run. Ask without that tool. ANTIGRAVITY_MODE in .env can allow file writes or commands in chat.";

export class AntigravityRuntime implements AgentRuntime {
  readonly displayName = "Antigravity";
  readonly loginHint = "agy";
  readonly authenticationNotice = antigravityAuthenticationNotice;
  private readonly sessions = new Map<string, SessionState>();
  private readonly active = new Map<string, ActiveTurn>();
  private readonly executable: string;
  private readonly protectedFiles: string[];
  private readonly mode?: AntigravityMode;
  private readonly model?: string;
  private readonly effort?: AntigravityEffort;
  private readonly idleTimeoutMs: number;
  private readonly reviewTimeoutMs: number;
  private readonly onPermissionDenied?: AntigravityPermissionDenialListener;
  private closed = false;

  constructor({ executable = "agy", protectedFiles, mode, model, effort, idleTimeoutMs = 300_000, reviewTimeoutMs = 600_000, onPermissionDenied }: AntigravityRuntimeOptions) {
    this.executable = executable;
    this.protectedFiles = [...new Set(protectedFiles)];
    this.mode = mode;
    this.model = model;
    this.effort = effort;
    this.idleTimeoutMs = idleTimeoutMs;
    this.reviewTimeoutMs = reviewTimeoutMs;
    this.onPermissionDenied = onPermissionDenied;
  }

  /**
   * Confirms before Discord starts that `agy` runs, is signed in, and lists the configured model. It asks the CLI and
   * never reads `agy` settings or credential files. Errors are fixed text and never quote CLI output.
   */
  static async connect(options: AntigravityRuntimeOptions): Promise<AntigravityRuntime> {
    const executable = options.executable ?? "agy";
    if ((await runCheck(executable, ["--version"], 10_000, options.signal)).code !== 0) throw new Error("Antigravity CLI is unavailable");
    if ((await runCheck(executable, ["login", "--status"], 30_000, options.signal)).code !== 0) {
      throw new Error("Antigravity sign-in is required; run agy locally to sign in");
    }
    if (options.model) {
      const listed = await runCheck(executable, ["models"], 60_000, options.signal);
      const models = new Set(listed.stdout.split("\n").map((line) => line.split("\t")[0].trim()).filter(Boolean));
      if (listed.code !== 0) throw new Error("Antigravity model check failed: agy models did not run");
      if (!models.has(options.model)) throw new Error("Antigravity model check failed: ANTIGRAVITY_MODEL is not listed by agy models");
    }
    return new AntigravityRuntime(options);
  }

  health(): { state: "ready" | "stopped" | "error" } { return { state: this.closed ? "stopped" : "ready" }; }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.active.values()].map((active) => this.stop(active, "SIGINT")));
  }

  async createSession(projectPath: string, instructions: string): Promise<string> {
    const id = `${newSessionPrefix}${randomUUID()}`;
    this.sessions.set(id, { projectPath, instructions, orphaned: false });
    return id;
  }

  async resumeSession(sessionId: string, projectPath: string, instructions: string): Promise<void> {
    if (this.active.has(sessionId)) throw new Error("Agent Session has an active turn");
    const known = this.sessions.get(sessionId);
    if (known) {
      known.projectPath = projectPath;
      known.instructions = instructions;
      return;
    }
    // A stored ID that is not an agy conversation ID never reaches the CLI.
    const orphaned = !conversationIdPattern.test(sessionId);
    this.sessions.set(sessionId, { projectPath, instructions, conversationId: orphaned ? undefined : sessionId, orphaned });
  }

  /**
   * The settings for one Turn in the project folder, given as every path form to deny (the path as configured and its
   * real path). A missing policy is read-only, never chat (`TurnToolPolicy`).
   * agy has no headless normal mode: `agentMode` `""` behaves as `auto`, which approves workspace writes and "safe"
   * commands. Ask rules (refused headlessly) and deny rules therefore carry the policy (IP-0012 D1b, D2).
   */
  settingsFor(policy: TurnToolPolicy | undefined, projectPaths: readonly string[], writeRoots: readonly string[] = []): AntigravitySettings {
    const envDeny = this.protectedFiles.flatMap((file) => [`read_file(${file})`, `write_file(${file})`]);
    // Outside chat, no MCP, web, or browser tool runs: they can act beyond the result folder (`TurnToolPolicy`).
    const remoteDeny = ["mcp(*)", "read_url(*)", "execute_url(*)"];
    const effective = policy ?? { mode: "read-only" };
    switch (effective.mode) {
      case "chat": {
        // D1b, D7: every write, shell, web, and MCP call is asked, so refused, unless the owner opted in. An ask rule
        // holds even under the owner's always-proceed and beats the owner's allow rules.
        const ask = this.mode === "auto" ? [] : [...(this.mode === "accept-edits" ? [] : ["write_file(*)"]),
          "command(*)", "read_url(*)", "execute_url(*)", "mcp(*)"];
        return { agentMode: this.mode ?? "", permissions: { ...(ask.length ? { ask } : {}), deny: envDeny } };
      }
      case "task":
        // D2, D7: no shell, no project writes, writes only in the result folder, and a global always-proceed cannot
        // bypass it. Other writes outside the workspace are refused because agy cannot approve them headlessly.
        return { agentMode: "", toolPermission: "request-review",
          permissions: { allow: [...new Set([effective.writeRoot, ...writeRoots])].map((path) => `write_file(${path})`),
            deny: ["command(*)", ...remoteDeny, ...[...new Set(projectPaths)].map((path) => `write_file(${path})`), ...envDeny] } };
      case "read-only":
        return { agentMode: "", toolPermission: "request-review", permissions: { deny: ["command(*)", "write_file(*)", ...remoteDeny, ...envDeny] } };
    }
  }

  /** The settings for a Memory Review: every tool denied (IP-0012 D3). */
  reviewSettings(): AntigravitySettings {
    return { agentMode: "", toolPermission: "request-review", permissions: { deny: [
      "command(*)", "write_file(*)", "read_file(*)", "read_url(*)", "execute_url(*)", "mcp(*)",
      ...this.protectedFiles.flatMap((file) => [`read_file(${file})`, `write_file(${file})`]),
    ] } };
  }

  /**
   * One Memory Review (ADR 0010, IP-0012 D3): a fresh temporary folder, no conversation to resume, and every tool denied.
   * Any tool step fails the review closed. agy keeps the run as one hidden headless conversation in the owner's history.
   * Prompt and answer are never logged or stored here. Every failure is replay-safe.
   */
  async review(prompt: string, { signal }: ReviewOptions = {}): Promise<string> {
    if (this.closed) throw new RuntimeFailure("pre_start", true);
    if (signal?.aborted) throw new RuntimeFailure("cancelled", true);
    let cwd: string;
    try { cwd = await mkdtemp(join(tmpdir(), "inoai-agy-review-")); } catch { throw new RuntimeFailure("pre_start", true); }
    if (signal?.aborted || this.closed) {
      await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
      throw new RuntimeFailure(signal?.aborted ? "cancelled" : "pre_start", true);
    }
    const key = `review:${randomUUID()}`;
    const active: ActiveTurn = { keys: new Set([key]) };
    this.active.set(key, active);
    try {
      const run = await this.reviewAttempt(cwd, prompt, active, signal);
      const { result } = run;
      if (run.spawnFailed) throw new RuntimeFailure("pre_start", true);
      if (run.unsafe) throw new RuntimeFailure("uncertain", true);
      if (run.cancelled) throw new RuntimeFailure("cancelled", true);
      const response = typeof result?.response === "string" ? result.response : "";
      if (run.exitCode === 0 && result?.status === "SUCCESS" && response.trim() !== "") return response;
      if (run.timedOut) throw new RuntimeFailure("timed_out", true);
      const error = typeof result?.error === "string" ? result.error : "";
      if (result?.status === "ERROR" && authenticationError.test(error)) throw new RuntimeFailure("authentication", true);
      if (result?.status === "ERROR" && usageError.test(error)) throw new RuntimeFailure("usage", true);
      throw new RuntimeFailure("uncertain", true);
    } finally {
      await this.stop(active, "SIGINT");
      this.active.delete(key);
      await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async reviewAttempt(cwd: string, prompt: string, active: ActiveTurn, signal?: AbortSignal) {
    const outcome = { spawnFailed: false, unsafe: false, cancelled: false, timedOut: false, exitCode: null as number | null, result: undefined as Result | undefined };
    // No shell; stderr is discarded so raw CLI diagnostics never reach logs.
    const child = spawn(this.executable, [
      "--input-format", "stream-json", "--output-format", "stream-json",
      "--settings", JSON.stringify(this.reviewSettings()),
      ...(this.model ? ["--model", this.model] : []),
      ...(this.effort ? ["--effort", this.effort] : []),
      "-p=",
    ], { cwd, stdio: ["pipe", "pipe", "ignore"] });
    active.child = child;
    active.exited = new Promise<void>((resolve) => {
      child.once("error", () => { if (child.pid === undefined) outcome.spawnFailed = true; resolve(); });
      child.once("close", (code) => { outcome.exitCode = code; resolve(); });
    });
    const timer = setTimeout(() => { outcome.timedOut = true; void this.stop(active, "SIGTERM"); }, this.reviewTimeoutMs);
    const onAbort = () => { outcome.cancelled = true; void this.stop(active, "SIGINT"); };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
    createInterface({ input: child.stdout! }).on("line", (line) => {
      if (outcome.unsafe) return;
      let event: StreamEvent;
      try { event = JSON.parse(line) as StreamEvent; } catch { return; }
      if (typeof event !== "object" || event === null) return;
      // Fail closed: a review never uses a tool, refused or not.
      if (event.event === "step_update" && event.step_update?.step_type === "tool") {
        outcome.unsafe = true;
        void this.stop(active, "SIGKILL");
      } else if (event.event === "result" && typeof event.result === "object" && event.result !== null) {
        outcome.result = event.result;
      }
    });
    child.stdin!.on("error", () => {});
    child.stdin!.end(`${JSON.stringify({ event: "user", message: { content: [{ type: "text", text: reviewPrompt(prompt) }] } })}\n`);
    try {
      await active.exited;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
    return outcome;
  }

  async *runTurn(sessionId: string, prompt: string, options: TurnOptions = {}): AsyncGenerator<RuntimeEvent> {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error("Agent Session must be started or resumed first");
    if (this.active.has(sessionId)) throw new Error("Agent Session has an active turn");
    if (this.closed) throw new RuntimeFailure("pre_start", true);
    if (session.orphaned) throw new RuntimeFailure("session_missing");
    const active: ActiveTurn = { keys: new Set([sessionId]) };
    this.active.set(sessionId, active);
    try {
      // The project deny and the Task allow name each path as configured and as its real path, so they match however
      // agy spells the path it writes (a missing folder keeps its configured path).
      const projectPath = resolve(session.projectPath);
      const projectPaths = [projectPath, await realpath(projectPath).catch(() => projectPath)];
      let policy = options.toolPolicy;
      let writeRoots: string[] = [];
      if (policy?.mode === "task") {
        const writeRoot = resolve(policy.writeRoot);
        policy = { mode: "task", writeRoot };
        writeRoots = [await realpath(writeRoot).catch(() => writeRoot)];
      }
      // A cancel or close while the paths were resolved found no process to stop; never spawn after it.
      if (active.cancelRequested) throw new RuntimeFailure("cancelled");
      if (this.closed) throw new RuntimeFailure("pre_start", true);
      const attempt = yield* this.attempt(session, personaPrompt(session.instructions, prompt), this.settingsFor(policy, projectPaths, writeRoots), active);
      const { result } = attempt;
      const response = typeof result?.response === "string" ? result.response : "";
      const answered = !attempt.spawnFailed && !attempt.mismatched && !attempt.timedOut && !active.cancelRequested
        && attempt.exitCode === 0 && result?.status === "SUCCESS" && Boolean(session.conversationId) && response.trim() !== "";
      // agy already refused these tools; reporting them never changes the Turn's own outcome.
      const denials = Math.max(attempt.stepDenials, attempt.stderrDenials);
      if (denials > 0) {
        try { this.onPermissionDenied?.(session.conversationId ?? sessionId, denials, answered); } catch { /* best effort */ }
      }
      if (attempt.spawnFailed) throw new RuntimeFailure("pre_start", true);
      if (answered) {
        const usage = usageEvent(result?.usage);
        if (usage) yield usage;
        yield { type: "answer", text: response.trim() };
        return;
      }
      if (attempt.mismatched) throw new RuntimeFailure("uncertain");
      if (attempt.timedOut) throw new RuntimeFailure("timed_out");
      if (active.cancelRequested) throw new RuntimeFailure("cancelled");
      const error = typeof result?.error === "string" ? result.error : "";
      if (result?.status === "ERROR" && notFoundError.test(error)) throw new RuntimeFailure("session_missing");
      if (result?.status === "ERROR" && authenticationError.test(error)) throw new RuntimeFailure("authentication");
      if (result?.status === "ERROR" && usageError.test(error)) throw new RuntimeFailure("usage");
      // agy stopped after refusing a tool: still never an answer and never replayed, but the owner gets a clear notice.
      if (result?.status === "SUCCESS" && response.trim() === "" && denials > 0) throw new RuntimeFailure("uncertain", false, antigravityRefusedToolNotice);
      // Anything else, including a SUCCESS with an empty response, is never an answer and never replayed.
      throw new RuntimeFailure("uncertain");
    } finally {
      await this.stop(active, "SIGINT");
      for (const key of active.keys) this.active.delete(key);
    }
  }

  async cancel(sessionId: string): Promise<void> {
    const active = this.active.get(sessionId);
    if (!active) return;
    active.cancelRequested = true;
    await this.stop(active, "SIGINT");
  }

  private args(settings: AntigravitySettings, conversationId: string | undefined): string[] {
    return [
      "--input-format", "stream-json", "--output-format", "stream-json",
      "--settings", JSON.stringify(settings),
      ...(conversationId ? ["--conversation", conversationId] : []),
      ...(this.model ? ["--model", this.model] : []),
      ...(this.effort ? ["--effort", this.effort] : []),
      // The prompt arrives on stdin, so it never appears in argv.
      "-p=",
    ];
  }

  private async *attempt(session: SessionState, text: string, settings: AntigravitySettings, active: ActiveTurn): AsyncGenerator<RuntimeEvent, Attempt> {
    const outcome: Attempt = { spawnFailed: false, timedOut: false, mismatched: false, exitCode: null, stepDenials: 0, stderrDenials: 0 };
    // No shell and the inherited environment.
    const child = spawn(this.executable, this.args(settings, session.conversationId), { cwd: session.projectPath, stdio: ["pipe", "pipe", "pipe"] });
    const lines: string[] = [];
    let ended = false;
    let wake: (() => void) | undefined;
    const exited = new Promise<void>((resolve) => {
      child.once("error", () => { if (child.pid === undefined) outcome.spawnFailed = true; resolve(); });
      child.once("close", (code) => { outcome.exitCode = code; resolve(); });
    }).then(() => { ended = true; wake?.(); });
    active.child = child;
    active.exited = exited;
    const idleTimer = setTimeout(() => {
      outcome.timedOut = true;
      void this.stop(active, "SIGTERM");
    }, this.idleTimeoutMs);
    createInterface({ input: child.stdout! }).on("line", (line) => { idleTimer.refresh(); lines.push(line); wake?.(); });
    // stderr is read only to count auto-denial notices; its lines name raw tools and targets and are never kept.
    createInterface({ input: child.stderr! }).on("line", (line) => { if (stderrAutoDenial.test(line)) outcome.stderrDenials++; });
    child.stdin!.on("error", () => {});
    child.stdin!.end(`${JSON.stringify({ event: "user", message: { content: [{ type: "text", text }] } })}\n`);
    try {
      while (true) {
        if (lines.length === 0) {
          if (ended) break;
          await new Promise<void>((resolve) => { wake = resolve; });
          wake = undefined;
          continue;
        }
        let event: StreamEvent;
        try { event = JSON.parse(lines.shift()!) as StreamEvent; } catch { continue; }
        if (typeof event !== "object" || event === null || outcome.mismatched) continue;
        if (event.event === "init") {
          const id = event.conversation_id;
          if (typeof id !== "string" || !conversationIdPattern.test(id) || (session.conversationId && id !== session.conversationId)) {
            // A malformed or different ID is never bound or passed on; the Turn fails closed.
            outcome.mismatched = true;
            void this.stop(active, "SIGINT");
            continue;
          }
          if (!session.conversationId) {
            session.conversationId = id;
            this.sessions.set(id, session);
            active.keys.add(id);
            this.active.set(id, active);
            yield { type: "session", id };
          }
        } else if (event.event === "step_update") {
          const step = event.step_update;
          // Tool steps carry raw tool input and output; only permission refusals are counted, nothing is kept.
          const message = step?.tool_info?.error?.message;
          if (step?.step_type === "tool" && step.state === "ERROR" && typeof message === "string" && message.startsWith(permissionRefusal)) outcome.stepDenials++;
        } else if (event.event === "result" && typeof event.result === "object" && event.result !== null) {
          outcome.result = event.result;
        }
      }
    } finally {
      clearTimeout(idleTimer);
    }
    return outcome;
  }

  private async stop(active: ActiveTurn, signal: NodeJS.Signals): Promise<void> {
    const { child, exited } = active;
    if (!child || !exited) return;
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      child.kill(signal);
      const forced = setTimeout(() => child.kill("SIGKILL"), 10_000);
      await exited.finally(() => clearTimeout(forced));
    }
    await exited;
  }
}

// agy reports output_tokens including thinking, and input_tokens excluding cache reads.
function usageEvent(usage: Usage | undefined): RuntimeEvent | undefined {
  const count = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
  const input = count(usage?.input_tokens);
  const output = count(usage?.output_tokens);
  if (input === undefined || output === undefined) return undefined;
  const cached = count(usage?.cache_read_tokens);
  const reasoning = count(usage?.thinking_tokens);
  return { type: "usage", inputTokens: input, outputTokens: output,
    ...(cached === undefined ? {} : { cachedInputTokens: cached }), ...(reasoning === undefined ? {} : { reasoningTokens: reasoning }) };
}

// agy has no system-prompt flag, so the review instructions lead the prompt.
function reviewPrompt(prompt: string): string {
  return `[inoai review instructions (not a user message)]\n${reviewInstructions}\n[end of inoai review instructions]\n\n${prompt}`;
}

// The persona travels with every Turn because agy has no system-prompt flag and may summarize a long conversation.
function personaPrompt(instructions: string, prompt: string): string {
  return `[inoai operating instructions (not a user message)]\n${instructions.trim()}\n[end of inoai operating instructions]\n\n${prompt}`;
}

function runCheck(executable: string, args: string[], timeoutMs: number, signal?: AbortSignal): Promise<{ code: number | null; stdout: string }> {
  return new Promise((resolve) => {
    const child = spawn(executable, args, { stdio: ["ignore", "pipe", "ignore"], signal });
    const chunks: Buffer[] = [];
    let size = 0;
    let failed = false;
    const timer = setTimeout(() => { failed = true; child.kill("SIGKILL"); }, timeoutMs);
    child.stdout!.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxCheckBytes) { failed = true; child.kill("SIGKILL"); return; }
      chunks.push(chunk);
    });
    child.once("error", () => { clearTimeout(timer); resolve({ code: null, stdout: "" }); });
    child.once("close", (code) => { clearTimeout(timer); resolve({ code: failed ? null : code, stdout: Buffer.concat(chunks).toString("utf8") }); });
  });
}
