import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import type { ToolApprovalOutcome, ToolApprovalPreview, ToolApprovals } from "../agent-runtime/ports.js";
import { secretValue } from "../conversation/prompt-context.js";
import { localToolApprovalActor, localToolApprovalCardBody, localToolApprovalSummary } from "../persistence/approval-records.js";
import type { OperationalStore } from "../persistence/operational-store.js";
import { approvalCardPattern, approvalLifetimeMs, credentialFlagPattern, credentialUrlPattern, credentialUserPattern } from "./approval-relay.js";
import type { ButtonClick, ChatTransport } from "./ports.js";

// The Discord side of the openai-compatible runtime's `ToolApprovals` port (IP-0010 D2, D7, B3, B4, M9).
// SQLite stores only the fixed summary and the outcome; the previewed action appears only on the card.

type Decision = Exclude<ToolApprovalOutcome, "refused">;

type PendingTool = {
  token: string;
  approvalId: number;
  agentSessionId: string;
  sessionId: number;
  workspaceId: string;
  conversationId: string;
  cardMessageId?: string;
  ready: boolean;
  expiresAt: number;
  resolving: boolean;
  finishing: boolean;
  timer: NodeJS.Timeout;
  settle: (outcome: Decision) => void;
  removeAbort: () => void;
};

export const localToolCardLimit = 1_900;
const provider = "openai-compatible";
const unavailable = "This approval request is no longer available.";
const closedText = "Local tool approval is no longer available. No action was run.";
const sandboxLine = "Runs with your full user permissions; not sandboxed. Background processes keep running after it returns.";

// `\n` and `\t` are allowed only in multi-line fields, which are always inside a fenced block.
// Also refused: default-ignorable code points (such as U+3164), U+2800, overlay combining marks, and 3 or more
// combining marks in a row. Every alternative is bounded, so the check stays linear-time.
const unsafeCharacter = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800\u0334-\u0338\u20D2\u20D3\u20E5\u20E6]|\p{M}{3}/u;
const fenceBreak = /`{3,}/;

function safeLine(value: string): boolean {
  return value.length > 0 && !unsafeCharacter.test(value) && !fenceBreak.test(value) && !secretValue.test(value);
}

function safeBlock(value: string): boolean {
  return value.length > 0 && !unsafeCharacter.test(value.replace(/[\n\t]/g, "")) && !fenceBreak.test(value) && !secretValue.test(value);
}

function fenced(language: string, value: string): string {
  return `\`\`\`${language}\n${value}${value.endsWith("\n") ? "" : "\n"}\`\`\``;
}

/**
 * The card text for one preview, or undefined when the preview rule (B3) refuses it: a control, format, line or
 * paragraph separator, or default-ignorable character, U+2800, an overlay combining mark (U+0334–U+0338,
 * U+20D2–U+20D3, U+20E5–U+20E6), three or more combining marks in a row, a run of three or more backticks,
 * a `secretValue` match, a command credential, or text over 1,900 characters.
 */
export function localToolApprovalCard(preview: ToolApprovalPreview): string | undefined {
  let text: string;
  if (preview.kind === "command") {
    const { command, cwd } = preview;
    if (!safeBlock(command) || !safeLine(cwd) || !isAbsolute(cwd)) return;
    if ([credentialFlagPattern, credentialUrlPattern, credentialUserPattern].some((pattern) => pattern.test(command))) return;
    text = `inoai requests approval to run this shell command once.\n\nCommand:\n${fenced("text", command)}\nWorking folder:\n${fenced("text", cwd)}\n${sandboxLine}\n\nApprove this request only? Expires in 15 minutes.`;
  } else if (preview.kind === "write" || preview.kind === "edit") {
    const { path, diff } = preview;
    if (!safeLine(path) || !safeBlock(diff)) return;
    text = `inoai requests approval to ${preview.kind} this file once.\n\nFile:\n${fenced("text", path)}\nChange:\n${fenced("diff", diff)}\n\nApprove this request only? Expires in 15 minutes.`;
  } else {
    return;
  }
  return text.length <= localToolCardLimit ? text : undefined;
}

export class LocalToolApprovalRelay implements ToolApprovals {
  private readonly pending = new Map<string, PendingTool>();
  private closed = false;

  constructor(
    private readonly database: OperationalStore,
    private readonly transport: ChatTransport,
    private readonly owner: { workspaceId: string; externalUserId: string },
    private readonly now: () => number = Date.now,
  ) {}

  async request(agentSessionId: string, preview: ToolApprovalPreview, signal: AbortSignal): Promise<ToolApprovalOutcome> {
    try {
      return await this.offer(agentSessionId, preview, signal);
    } catch {
      return "failed";
    }
  }

  private async offer(agentSessionId: string, preview: ToolApprovalPreview, signal: AbortSignal): Promise<ToolApprovalOutcome> {
    // After close (shutdown), no new row or card is created.
    if (signal.aborted || this.closed) return "failed";
    const text = localToolApprovalCard(preview);
    const { createCommandApproval, setCommandApprovalCard, resolveCommandApproval } = this.database;
    if (text === undefined || !createCommandApproval || !setCommandApprovalCard || !resolveCommandApproval
      || !this.transport.sendMessageWithButtons) return "refused";
    const session = await this.database.findSessionByAgentSession(provider, agentSessionId);
    const bound = session && await this.database.getSession(session.id);
    const owner = await this.database.findUser("discord", this.owner.workspaceId, this.owner.externalUserId);
    if (!bound || !owner || owner.role !== "owner" || bound.user_id !== owner.id || bound.state !== "active"
      || bound.agent_provider !== provider || bound.agent_session_id !== agentSessionId
      || bound.workspace_id !== this.owner.workspaceId || signal.aborted || this.closed) return "failed";

    const token = randomUUID();
    const expiresAt = this.now() + approvalLifetimeMs;
    const approval = await this.database.createCommandApproval!(bound.id, token, Math.ceil(expiresAt / 1000), localToolApprovalActor, localToolApprovalSummary);
    let settle!: (outcome: Decision) => void;
    const outcome = new Promise<Decision>((resolve) => { settle = resolve; });
    const onAbort = () => { void this.finish(pending, "failed").catch(() => {}); };
    const pending: PendingTool = {
      token, approvalId: approval.id, agentSessionId, sessionId: bound.id, workspaceId: bound.workspace_id!,
      conversationId: bound.conversation_id, expiresAt, ready: false, resolving: false, finishing: false,
      timer: setTimeout(() => { void this.finish(pending, "expired").catch(() => {}); }, approvalLifetimeMs),
      settle, removeAbort: () => signal.removeEventListener("abort", onAbort),
    };
    pending.timer.unref();
    this.pending.set(token, pending);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) { onAbort(); return outcome; }
    void this.post(pending, text).catch(() => this.finish(pending, "failed")).catch(() => {});
    return outcome;
  }

  /** Stops timers and answers waiting requests with `failed`. Rows stay `pending`; startup recovery fails them (M9). */
  close(): void {
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.removeAbort();
      pending.settle("failed");
    }
    this.pending.clear();
  }

  async handleClick(input: ButtonClick): Promise<void> {
    // The catch path below must not answer a click a second time.
    let answered = false;
    const click: ButtonClick = {
      ...input,
      replyEphemeral: (text) => { answered = true; return input.replyEphemeral(text); },
      updateMessage: (text, buttons) => { answered = true; return input.updateMessage(text, buttons); },
    };
    const match = approvalCardPattern.exec(click.customId);
    if (!match) { await click.replyEphemeral("Approval card unavailable."); return; }
    const pending = this.pending.get(match[1]!);
    if (!pending || pending.resolving) { await click.replyEphemeral(unavailable); return; }
    if (click.workspaceId !== this.owner.workspaceId || click.externalUserId !== this.owner.externalUserId
      || click.workspaceId !== pending.workspaceId || click.conversationId !== pending.conversationId
      || click.messageId !== pending.cardMessageId) {
      await click.replyEphemeral("Only the owner can use this approval card in its original conversation.");
      return;
    }
    if (!pending.ready) { await click.replyEphemeral("This approval card is still being prepared. Try again shortly."); return; }
    pending.resolving = true;
    try {
      const session = await this.database.getSession(pending.sessionId);
      const owner = await this.database.findUser("discord", pending.workspaceId, this.owner.externalUserId);
      if (!session || !owner || owner.role !== "owner" || session.user_id !== owner.id
        || session.state !== "active" || session.agent_provider !== provider
        || session.agent_session_id !== pending.agentSessionId || session.workspace_id !== pending.workspaceId
        || session.conversation_id !== pending.conversationId) {
        await this.finish(pending, "failed", click);
      } else if (this.now() >= pending.expiresAt) {
        await this.finish(pending, "expired", click);
      } else {
        await this.finish(pending, match[2] === "approve" ? "approved" : "rejected", click);
      }
    } catch {
      if (answered) return;
      await this.finish(pending, "failed", click).catch(() => click.replyEphemeral("Approval failed. No action was approved."));
    }
  }

  private async post(pending: PendingTool, text: string): Promise<void> {
    if (!this.pending.has(pending.token)) return;
    const cardMessageId = await this.transport.sendMessageWithButtons!(pending.conversationId, text, [
      { label: "Approve", customId: `inoai:approval:${pending.token}:approve`, style: "success" },
      { label: "Reject", customId: `inoai:approval:${pending.token}:reject`, style: "danger" },
    ]);
    pending.cardMessageId = cardMessageId;
    if (!this.pending.has(pending.token)) {
      await this.transport.editMessage?.(pending.conversationId, cardMessageId, closedText);
      return;
    }
    const session = await this.database.getSession(pending.sessionId);
    if (!session) { await this.finish(pending, "failed"); return; }
    const archived = await this.database.archiveMessage({
      session_id: session.id, transport: session.transport, workspace_id: session.workspace_id,
      external_message_id: cardMessageId, external_author_id: null, user_id: null,
      direction: "agent", body: localToolApprovalCardBody, reply_to_external_message_id: null,
      in_reply_to_message_id: null, state: "completed",
    }, "transport:discord");
    const linked = archived.message && await this.database.setCommandApprovalCard!(pending.approvalId, archived.message.id);
    if (!this.pending.has(pending.token)) {
      await this.transport.editMessage?.(pending.conversationId, cardMessageId, closedText);
    } else if (!linked) await this.finish(pending, "failed");
    else pending.ready = true;
  }

  private async finish(pending: PendingTool, state: Decision, click?: ButtonClick): Promise<void> {
    if (!this.pending.has(pending.token) || pending.finishing) {
      // A click that raced an abort, expiry, or close still gets an answer.
      if (click) await click.replyEphemeral(unavailable);
      return;
    }
    pending.finishing = true;
    pending.resolving = true;
    clearTimeout(pending.timer);
    pending.removeAbort();
    this.pending.delete(pending.token);
    // A missing audit must never authorize execution: "approved" is returned only after SQLite commits it.
    let auditSaved = false;
    try { auditSaved = await this.database.resolveCommandApproval!(pending.approvalId, state, localToolApprovalActor); }
    catch { /* Report the audit failure on the card. */ }
    let outcome: Decision = state;
    if (state === "approved" && !auditSaved) {
      outcome = "failed";
      try { await this.database.resolveCommandApproval!(pending.approvalId, "failed", localToolApprovalActor); }
      catch { /* The row stays pending; startup recovery fails it. */ }
    }
    pending.settle(outcome);
    const result = outcome === "approved" ? "Local tool action approved for this request."
      : outcome === "rejected" ? "Local tool action rejected. No action was run."
      : outcome === "expired" ? "Local tool approval expired. No action was run."
      : closedText;
    const text = auditSaved ? result : `${result} Local approval audit could not be saved.`;
    if (click) await click.updateMessage(text);
    else if (pending.cardMessageId) await this.transport.editMessage?.(pending.conversationId, pending.cardMessageId, text);
  }
}
