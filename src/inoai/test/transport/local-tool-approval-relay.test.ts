import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { LocalToolApprovalRelay, localToolApprovalCard } from "../../transport/local-tool-approval-relay.js";
import { createSqliteOperationalStore } from "../../connectors/persistence/sqlite/operational-store.js";
import { bindAgentSession, createSession, legacyApprovalNotices, openDatabase, upsertUser } from "../../connectors/persistence/sqlite/legacy-database.js";
import { bootstrapRuntimeHome } from "../../agent-instance/runtime-home.js";
import type { ToolApprovalPreview } from "../../agent-runtime/ports.js";
import type { ChatTransport } from "../../connectors/discord/discord.js";
import type { ButtonClick } from "../../transport/ports.js";

class FakeDiscord {
  cards: Array<{ conversationId: string; text: string; buttons: Array<{ label: string; customId: string }> }> = [];
  edits: Array<{ conversationId: string; messageId: string; text: string }> = [];
  failCards = false;
  async sendMessage(): Promise<string> { return "notice"; }
  async sendMessageWithButtons(conversationId: string, text: string, buttons: Array<{ label: string; customId: string }>): Promise<string> {
    if (this.failCards) throw new Error("Discord unavailable");
    this.cards.push({ conversationId, text, buttons });
    return `card-${this.cards.length}`;
  }
  async editMessage(conversationId: string, messageId: string, text: string): Promise<void> {
    this.edits.push({ conversationId, messageId, text });
  }
  transport(): ChatTransport { return this as unknown as ChatTransport; }
}

async function until(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
  if (check()) return;
  throw new Error("Condition did not become true");
}

function click(card: FakeDiscord["cards"][number], messageId: string, action: "approve" | "reject", overrides: Partial<ButtonClick> = {}) {
  const replies: string[] = [];
  const updates: string[] = [];
  const input: ButtonClick = {
    customId: card.buttons.find((button) => button.label.toLowerCase() === action)!.customId,
    workspaceId: "guild", conversationId: card.conversationId, messageId, externalUserId: "owner",
    async replyEphemeral(text) { replies.push(text); },
    async updateMessage(text) { updates.push(text); },
    ...overrides,
  };
  return { input, replies, updates };
}

const owner = { workspaceId: "guild", externalUserId: "owner" };

async function setup(directory: string) {
  const home = await bootstrapRuntimeHome(directory);
  const database = openDatabase(home);
  const user = upsertUser(database, { transport: "discord", workspace_id: "guild", external_user_id: "owner", display_name: null, role: "owner", state: "active" })!;
  const session = createSession(database, { user_id: user.id, transport: "discord", workspace_id: "guild", parent_conversation_id: "parent", conversation_id: "conversation", initiating_external_message_id: "initial", agent_provider: "openai-compatible", agent_session_id: "pending:initial", project_path: directory });
  bindAgentSession(database, session.id, "oc-session-1");
  return { home, database, user, session };
}

function pendingCards(database: DatabaseSync): number {
  return (database.prepare("SELECT COUNT(*) AS count FROM approvals WHERE state='pending' AND request_message_id IS NOT NULL").get() as { count: number }).count;
}

function states(database: DatabaseSync): string[] {
  return (database.prepare("SELECT state FROM approvals ORDER BY id").all() as Array<{ state: string }>).map((row) => row.state);
}

const diff = "--- a/notes.txt\n+++ b/notes.txt\n@@ -1,2 +1,2 @@\n line one\n-\told `value`\n+\tnew `value`\n";

test("local tool cards show the exact command, working folder, path, and diff", () => {
  const command = localToolApprovalCard({ kind: "command", command: "npm test\necho done", cwd: "/Users/owner/project" })!;
  assert(command.includes("```text\nnpm test\necho done\n```"));
  assert(command.includes("Working folder:\n```text\n/Users/owner/project\n```"));
  assert(command.includes("Runs with your full user permissions; not sandboxed. Background processes keep running after it returns."));
  assert(command.includes("Expires in 15 minutes"));
  const write = localToolApprovalCard({ kind: "write", path: "src/new.ts", diff: "--- /dev/null\n+++ b/src/new.ts\n@@ -0,0 +1 @@\n+export {};\n" })!;
  assert.match(write, /to write this file once/);
  assert(write.includes("```text\nsrc/new.ts\n```"));
  assert(write.includes("```diff\n--- /dev/null\n+++ b/src/new.ts\n@@ -0,0 +1 @@\n+export {};\n```"));
  const edit = localToolApprovalCard({ kind: "edit", path: "notes.txt", diff })!;
  assert.match(edit, /to edit this file once/);
  assert(edit.includes(`\`\`\`diff\n${diff}\`\`\``));
  assert(!edit.includes("not sandboxed"));
  assert(edit.length <= 1_900);
});

test("the preview rule refuses unsafe or oversize previews", () => {
  const refused: ToolApprovalPreview[] = [
    { kind: "edit", path: "notes.txt", diff: "+```js\n+x\n" },
    { kind: "edit", path: "notes.txt", diff: "+line\r\n" },
    { kind: "edit", path: "notes.txt", diff: "+zero​width\n" },
    { kind: "edit", path: "notes.txt", diff: "+line sep\n" },
    { kind: "edit", path: "notes.txt", diff: "+key = sk-abcdefghijklmnop\n" },
    { kind: "edit", path: "notes.txt", diff: "+Authorization: Bearer abcdefghijklmnop\n" },
    { kind: "write", path: "notes.txt", diff: `+${"x".repeat(1_900)}\n` },
    { kind: "write", path: "bad\npath.txt", diff: "+x\n" },
    { kind: "write", path: "bad\tpath.txt", diff: "+x\n" },
    { kind: "write", path: "notes.txt", diff: "" },
    { kind: "command", command: "curl https://user:pw@example.com", cwd: "/tmp" },
    { kind: "command", command: "tool --api-token abc123", cwd: "/tmp" },
    { kind: "command", command: "tool -u alice:hunter2", cwd: "/tmp" },
    { kind: "command", command: "ls", cwd: "relative/folder" },
    { kind: "command", command: "echo ```", cwd: "/tmp" },
    { kind: "command", command: "echo hi\r", cwd: "/tmp" },
  ];
  for (const preview of refused) assert.equal(localToolApprovalCard(preview), undefined, JSON.stringify(preview));
  // Ordinary code with `token =` is allowed: only value-shaped secrets are refused.
  assert(localToolApprovalCard({ kind: "edit", path: "auth.ts", diff: "+const token = readToken();\n" }));
});

test("the preview rule refuses invisible letters, braille blanks, overlay marks, and combining-mark runs in every field", () => {
  const unsafe = { hangulFiller: "a\u3164b", brailleBlank: "a\u2800b", overlay: "a\u0336b", markRun: "a\u0301\u0302\u0303b" };
  for (const [name, value] of Object.entries(unsafe)) {
    const previews: ToolApprovalPreview[] = [
      { kind: "command", command: `echo ${value}`, cwd: "/tmp" },
      { kind: "command", command: "ls", cwd: `/tmp/${value}` },
      { kind: "edit", path: `notes-${value}.txt`, diff: "+x\n" },
      { kind: "write", path: "notes.txt", diff: `+${value}\n` },
    ];
    for (const preview of previews) assert.equal(localToolApprovalCard(preview), undefined, `${name}: ${JSON.stringify(preview)}`);
  }
});

test("the preview rule accepts accented Latin and CJK text", () => {
  for (const value of ["café", "cafe\u0301", "e\u0323\u0302", "日本語の中文"]) {
    assert(localToolApprovalCard({ kind: "command", command: `echo ${value}`, cwd: `/tmp/${value}` }), value);
    assert(localToolApprovalCard({ kind: "edit", path: `notes-${value}.txt`, diff: `+${value}\n` }), value);
  }
});

test("local tool cards approve once and handle reject, expiry, and wrong clicks", async () => {
  const directory = await mkdtemp(join(tmpdir(), "inoai-local-approval-"));
  try {
    const { database } = await setup(directory);
    const discord = new FakeDiscord();
    let now = Date.now();
    const relay = new LocalToolApprovalRelay(createSqliteOperationalStore(database), discord.transport(), owner, () => now);
    try {
      const command = "npm run build && echo private-command-marker";
      const approved = relay.request("oc-session-1", { kind: "command", command, cwd: directory }, new AbortController().signal);
      await until(() => discord.cards.length === 1 && pendingCards(database) === 1);
      const card = discord.cards[0]!;
      assert.equal(card.conversationId, "conversation");
      assert(card.text.includes(command) && card.text.includes(directory));
      assert.deepEqual(card.buttons.map((button) => button.customId.replace(/[0-9a-f-]{36}/, "<id>")),
        ["inoai:approval:<id>:approve", "inoai:approval:<id>:reject"]);
      for (const bad of [{ externalUserId: "other" }, { workspaceId: "other" }, { conversationId: "other" }, { messageId: "other" }]) {
        const attempt = click(card, "card-1", "approve", bad);
        await relay.handleClick(attempt.input);
        assert.deepEqual(attempt.replies, ["Only the owner can use this approval card in its original conversation."]);
      }
      const accepted = click(card, "card-1", "approve");
      await relay.handleClick(accepted.input);
      assert.equal(await approved, "approved");
      assert.match(accepted.updates[0]!, /approved/);
      const duplicate = click(card, "card-1", "approve");
      await relay.handleClick(duplicate.input);
      assert.deepEqual(duplicate.replies, ["This approval request is no longer available."]);

      const rejected = relay.request("oc-session-1", { kind: "edit", path: "notes.txt", diff }, new AbortController().signal);
      await until(() => discord.cards.length === 2 && pendingCards(database) === 1);
      await relay.handleClick(click(discord.cards[1]!, "card-2", "reject").input);
      assert.equal(await rejected, "rejected");

      const expired = relay.request("oc-session-1", { kind: "write", path: "new.txt", diff: "+private-diff-marker\n" }, new AbortController().signal);
      await until(() => discord.cards.length === 3 && pendingCards(database) === 1);
      now += 16 * 60_000;
      const late = click(discord.cards[2]!, "card-3", "approve");
      await relay.handleClick(late.input);
      assert.equal(await expired, "expired");
      assert.match(late.updates[0]!, /expired/);

      assert.deepEqual(states(database), ["approved", "rejected", "expired"]);
      const rows = database.prepare("SELECT summary, created_by, updated_by FROM approvals").all() as Array<{ summary: string; created_by: string; updated_by: string }>;
      assert(rows.every((row) => row.summary === "Local tool approval (preview shown only in Discord)" && row.created_by === "runtime:openai-compatible" && row.updated_by === "runtime:openai-compatible"));
      const cardBodies = database.prepare("SELECT body FROM messages WHERE id IN (SELECT request_message_id FROM approvals)").all() as Array<{ body: string }>;
      assert.deepEqual(cardBodies.map((row) => row.body), ["Local tool approval card", "Local tool approval card", "Local tool approval card"]);
      const persisted = JSON.stringify({ approvals: database.prepare("SELECT * FROM approvals").all(), messages: database.prepare("SELECT body FROM messages").all(), events: database.prepare("SELECT detail FROM events").all() });
      for (const marker of ["private-command-marker", "private-diff-marker", "notes.txt", "new.txt", directory]) assert.equal(persisted.includes(marker), false, marker);
    } finally { relay.close(); database.close(); }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("refused previews, missing card support, and wrong Sessions post no card", async () => {
  const directory = await mkdtemp(join(tmpdir(), "inoai-local-approval-refuse-"));
  try {
    const { database, user } = await setup(directory);
    const discord = new FakeDiscord();
    const store = createSqliteOperationalStore(database);
    const relay = new LocalToolApprovalRelay(store, discord.transport(), owner);
    try {
      const signal = new AbortController().signal;
      assert.equal(await relay.request("oc-session-1", { kind: "edit", path: "a.txt", diff: "+```\n" }, signal), "refused");
      assert.equal(await relay.request("oc-session-1", { kind: "edit", path: "a.txt", diff: "+a\r\n" }, signal), "refused");
      assert.equal(await relay.request("oc-session-1", { kind: "edit", path: "a.txt", diff: "+sk-abcdefghijklmnop\n" }, signal), "refused");
      assert.equal(await relay.request("oc-session-1", { kind: "write", path: "a.txt", diff: `+${"y".repeat(2_000)}\n` }, signal), "refused");
      const noCards = { sendMessage: async () => "notice" } as unknown as ChatTransport;
      assert.equal(await new LocalToolApprovalRelay(store, noCards, owner).request("oc-session-1", { kind: "edit", path: "a.txt", diff }, signal), "refused");
      assert.equal(await relay.request("unknown-session", { kind: "edit", path: "a.txt", diff }, signal), "failed");
      const codex = createSession(database, { user_id: user.id, transport: "discord", workspace_id: "guild", parent_conversation_id: "parent", conversation_id: "codex-thread", initiating_external_message_id: "codex-initial", agent_provider: "codex", agent_session_id: "pending:codex", project_path: directory });
      bindAgentSession(database, codex.id, "codex-thread-1");
      assert.equal(await relay.request("codex-thread-1", { kind: "edit", path: "a.txt", diff }, signal), "failed");
      const aborted = new AbortController();
      aborted.abort();
      assert.equal(await relay.request("oc-session-1", { kind: "edit", path: "a.txt", diff }, aborted.signal), "failed");
      assert.equal(discord.cards.length, 0);
      assert.equal((database.prepare("SELECT COUNT(*) AS count FROM approvals").get() as { count: number }).count, 0);

      discord.failCards = true;
      assert.equal(await relay.request("oc-session-1", { kind: "edit", path: "a.txt", diff }, signal), "failed");
      assert.deepEqual(states(database), ["failed"]);
    } finally { relay.close(); database.close(); }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("aborting a request fails its row and closes its card; a later click is unavailable", async () => {
  const directory = await mkdtemp(join(tmpdir(), "inoai-local-approval-abort-"));
  try {
    const { database } = await setup(directory);
    const discord = new FakeDiscord();
    const relay = new LocalToolApprovalRelay(createSqliteOperationalStore(database), discord.transport(), owner);
    try {
      const controller = new AbortController();
      const waiting = relay.request("oc-session-1", { kind: "command", command: "npm test", cwd: directory }, controller.signal);
      await until(() => discord.cards.length === 1 && pendingCards(database) === 1);
      controller.abort();
      assert.equal(await waiting, "failed");
      await until(() => discord.edits.length === 1);
      assert.deepEqual(discord.edits[0], { conversationId: "conversation", messageId: "card-1", text: "Local tool approval is no longer available. No action was run." });
      assert.deepEqual(states(database), ["failed"]);
      const late = click(discord.cards[0]!, "card-1", "approve");
      await relay.handleClick(late.input);
      assert.deepEqual(late.replies, ["This approval request is no longer available."]);
      assert.deepEqual(states(database), ["failed"]);
    } finally { relay.close(); database.close(); }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("a click that races an abort gets the unavailable reply", async () => {
  const directory = await mkdtemp(join(tmpdir(), "inoai-local-approval-race-"));
  try {
    const { database } = await setup(directory);
    const discord = new FakeDiscord();
    const store = createSqliteOperationalStore(database);
    const controller = new AbortController();
    let abortOnRead = false;
    // The abort lands while the click handler waits for its session read.
    const racing = Object.assign(Object.create(store), {
      getSession: async (id: number) => {
        const session = await store.getSession(id);
        if (abortOnRead) { abortOnRead = false; controller.abort(); }
        return session;
      },
    }) as typeof store;
    const relay = new LocalToolApprovalRelay(racing, discord.transport(), owner);
    try {
      const waiting = relay.request("oc-session-1", { kind: "command", command: "npm test", cwd: directory }, controller.signal);
      await until(() => discord.cards.length === 1 && pendingCards(database) === 1);
      await new Promise<void>((resolve) => setImmediate(resolve));
      abortOnRead = true;
      const raced = click(discord.cards[0]!, "card-1", "approve");
      await relay.handleClick(raced.input);
      assert.equal(await waiting, "failed");
      assert.deepEqual(raced.replies, ["This approval request is no longer available."]);
      assert.deepEqual(raced.updates, []);
      assert.deepEqual(states(database), ["failed"]);
    } finally { relay.close(); database.close(); }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("a failed card update after Approve sends no second reply", async () => {
  const directory = await mkdtemp(join(tmpdir(), "inoai-local-approval-update-"));
  try {
    const { database } = await setup(directory);
    const discord = new FakeDiscord();
    const relay = new LocalToolApprovalRelay(createSqliteOperationalStore(database), discord.transport(), owner);
    try {
      const waiting = relay.request("oc-session-1", { kind: "command", command: "npm test", cwd: directory }, new AbortController().signal);
      await until(() => discord.cards.length === 1 && pendingCards(database) === 1);
      await new Promise<void>((resolve) => setImmediate(resolve));
      const approve = click(discord.cards[0]!, "card-1", "approve", {
        async updateMessage() { throw new Error("Discord update failed"); },
      });
      await relay.handleClick(approve.input);
      assert.equal(await waiting, "approved");
      assert.deepEqual(states(database), ["approved"]);
      assert.deepEqual(approve.replies, []);
    } finally { relay.close(); database.close(); }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("close leaves the row pending and restart recovery fails it with the fixed summary kept", async () => {
  const directory = await mkdtemp(join(tmpdir(), "inoai-local-approval-restart-"));
  try {
    const { home, database } = await setup(directory);
    const discord = new FakeDiscord();
    const relay = new LocalToolApprovalRelay(createSqliteOperationalStore(database), discord.transport(), owner);
    const waiting = relay.request("oc-session-1", { kind: "edit", path: "notes.txt", diff }, new AbortController().signal);
    await until(() => discord.cards.length === 1 && pendingCards(database) === 1);
    relay.close();
    assert.equal(await waiting, "failed");
    assert.deepEqual(states(database), ["pending"]);
    assert.equal(discord.edits.length, 0);
    database.close();

    const reopened = openDatabase(home);
    try {
      const row = reopened.prepare("SELECT state, summary FROM approvals").get() as { state: string; summary: string };
      assert.deepEqual({ ...row }, { state: "failed", summary: "Local tool approval (preview shown only in Discord)" });
      assert.equal((reopened.prepare("SELECT body FROM messages WHERE external_message_id = 'card-1'").get() as { body: string }).body, "Local tool approval card");
      assert.equal((reopened.prepare("SELECT COUNT(*) AS count FROM events WHERE event_type='approval_failed_restart'").get() as { count: number }).count, 1);
      assert.equal((reopened.prepare("SELECT COUNT(*) AS count FROM events WHERE event_type='legacy_approval_failed'").get() as { count: number }).count, 0);
      const notices = legacyApprovalNotices(reopened);
      assert.equal(notices.length, 1);
      assert.equal(notices[0]!.external_message_id, "card-1");
    } finally { reopened.close(); }
    const stale = click(discord.cards[0]!, "card-1", "approve");
    await relay.handleClick(stale.input);
    assert.deepEqual(stale.replies, ["This approval request is no longer available."]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("after close, a new request fails at once with no row and no card", async () => {
  const directory = await mkdtemp(join(tmpdir(), "inoai-local-approval-closed-"));
  try {
    const { database } = await setup(directory);
    const discord = new FakeDiscord();
    const relay = new LocalToolApprovalRelay(createSqliteOperationalStore(database), discord.transport(), owner);
    try {
      relay.close();
      assert.equal(await relay.request("oc-session-1", { kind: "edit", path: "notes.txt", diff }, new AbortController().signal), "failed");
      assert.deepEqual(states(database), []);
      assert.equal(discord.cards.length, 0);
    } finally { database.close(); }
  } finally { await rm(directory, { recursive: true, force: true }); }
});
