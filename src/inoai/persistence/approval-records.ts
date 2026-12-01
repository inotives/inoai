// Fixed approval texts. The `approvals` table and archived card messages hold only these texts, never a preview.
// Startup recovery and live maintenance treat them as known and safe.

export const commandApprovalSummary = "Codex command approval (preview shown only in Discord)";
export const commandApprovalCardBody = "Codex command approval card";
export const commandApprovalActor = "runtime:codex";

export const localToolApprovalSummary = "Local tool approval (preview shown only in Discord)";
export const localToolApprovalCardBody = "Local tool approval card";
export const localToolApprovalActor = "runtime:openai-compatible";

export const knownApprovalSummaries = [commandApprovalSummary, localToolApprovalSummary] as const;
/** One of the fixed approval summaries. The `approvals` table never holds a preview. */
export type ApprovalSummary = typeof knownApprovalSummaries[number];
export const knownApprovalCardBodies = [commandApprovalCardBody, localToolApprovalCardBody] as const;

// Posted for any approval row that startup recovery failed, for every provider. Discord also edits the old card to this text.
export const legacyApprovalNotice = "A saved approval could not be resumed after restart. This card cannot approve anything. Please make a fresh request.";
