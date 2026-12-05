import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { bootstrapRuntimeHome } from "../../agent-instance/runtime-home.js";
import type { AgentHistoryEntry, AgentHistorySession, AgentHistoryStore, AgentRuntime } from "../../agent-runtime/ports.js";
import { start } from "../../app.js";
import { createAnthropicApiClient } from "../../connectors/agent-runtime/anthropic-api-client.js";
import { AnthropicApiRuntime } from "../../connectors/agent-runtime/anthropic-api-runtime.js";
import { createOpenAICompatibleClient } from "../../connectors/agent-runtime/openai-compatible-client.js";
import { OpenAICompatibleRuntime } from "../../connectors/agent-runtime/openai-compatible-runtime.js";
import { archiveMessage, createSession, listMessages, openDatabase, upsertUser } from "../../connectors/persistence/sqlite/legacy-database.js";
import { createSqliteOperationalStore } from "../../connectors/persistence/sqlite/operational-store.js";
import type { TaskOperationsStore } from "../../connectors/persistence/sqlite/operational-store.js";
import { ConversationWorker } from "../../conversation/conversation-worker.js";
import { TaskRunExecutor } from "../../conversation/task-run-executor.js";
import type { OperationalStore } from "../../persistence/operational-store.js";
import { FakeTransport } from "./fake-transport.js";

type Provider = "anthropic-api" | "openai-compatible";
// A row value that must never reach chat, result.md, or a notice.
const marker = "ROW-CONTENT-sk-ant-api03-SENTINEL";
const agentSessionId = "api-session";
const genericNotice = "I couldn't complete that turn safely. Please check the local archive before sending a new request.";
const env = ["DISCORD_BOT_TOKEN=unused", "DISCORD_GUILD_ID=guild", "DISCORD_OWNER_USER_ID=owner",
  "DISCORD_STATUS_CHANNEL_ID=status", "CHAT_PROVIDER=discord", "AGENT_PROVIDER=codex",
  "MEMORY_REVIEW_TIME=06:00", "MEMORY_REVIEW_MAX_CHARS=20000", "AGENT_INSTANCE_ID=agent-test"].join("\n");

const resetNotice = (provider: Provider) => provider === "anthropic-api"
  ? "This thread's saved Anthropic API conversation could not be read. Use /inoai reset to start a new session."
  : "This thread's saved OpenAI-compatible API conversation could not be read. Use /inoai reset to start a new session.";

// The prefix each runtime would freeze, so only the corrupt part differs.
const goodPrefix: AgentHistorySession = { systemJson: JSON.stringify("You are inoai."), toolsJson: "[]", model: "m" };

// Each case seeds one Agent Session's stored history so that replay cannot read it.
type Corruption = { name: string; provider: Provider; prefix?: AgentHistorySession; rows: AgentHistoryEntry[] };
const corruptions: Corruption[] = [
  { name: "anthropic-api unparseable row", provider: "anthropic-api", rows: [{ role: "user", model: null, contentJson: `{${marker}` }] },
  { name: "anthropic-api unparseable frozen prefix", provider: "anthropic-api", prefix: { ...goodPrefix, systemJson: `{${marker}` }, rows: [] },
  { name: "openai-compatible unparseable row", provider: "openai-compatible", rows: [{ role: "user", model: null, contentJson: `[${marker}` }] },
  { name: "openai-compatible row failing the shape check", provider: "openai-compatible",
    rows: [{ role: "assistant", model: "m", contentJson: JSON.stringify([{ role: "assistant", content: 7, note: marker }]) }] },
];

// A real runtime over `history`. Every request is counted; none is expected to be sent.
function realRuntime(provider: Provider, history: AgentHistoryStore, resolveSessionId: (id: string) => Promise<number | undefined>, home: string) {
  const requests = { count: 0 };
  const fetch = async (): Promise<Response> => { requests.count++; throw new TypeError("fetch failed"); };
  const runtime: AgentRuntime = provider === "anthropic-api"
    ? new AnthropicApiRuntime({ client: createAnthropicApiClient({ apiKey: "sk-ant-test", fetch }), history, resolveSessionId,
      model: "claude-opus-5-5", modelMaxTokens: 64_000 })
    : new OpenAICompatibleRuntime({ client: createOpenAICompatibleClient({ baseUrl: "http://127.0.0.1:9/v1", fetch }), history,
      resolveSessionId, approvals: { request: async () => "failed" }, runtimeHomePath: home, model: "m", maxTokens: 1_000 });
  return { runtime, requests };
}

async function seed(history: AgentHistoryStore, sessionId: number, corruption: Corruption): Promise<void> {
  await history.readOrCreateHistorySession(sessionId, agentSessionId, corruption.prefix ?? goodPrefix, "test");
  await history.appendHistory(sessionId, agentSessionId, corruption.rows, "test");
}

// Runs one owner chat Turn through the worker with a real runtime. `prepare` seeds history and returns the history store.
async function chatTurn(provider: Provider, prepare: (store: OperationalStore & AgentHistoryStore, sessionId: number) => Promise<AgentHistoryStore>) {
  const directory = await mkdtemp(join(tmpdir(), "inoai-unreadable-history-"));
  try {
    const home = await bootstrapRuntimeHome(directory);
    const database = openDatabase(home);
    const store = createSqliteOperationalStore(database);
    const owner = upsertUser(database, { transport: "discord", workspace_id: "guild", external_user_id: "owner",
      display_name: null, role: "owner", state: "active" })!;
    const session = createSession(database, { user_id: owner.id, transport: "discord", workspace_id: "guild",
      parent_conversation_id: "channel", conversation_id: "thread", initiating_external_message_id: "turn",
      agent_provider: provider, agent_session_id: agentSessionId, project_path: directory });
    archiveMessage(database, { session_id: session.id, transport: "discord", workspace_id: "guild",
      external_message_id: "turn", external_author_id: "owner", user_id: owner.id, direction: "user", body: "turn",
      reply_to_external_message_id: null, in_reply_to_message_id: null });
    const history = await prepare(store, session.id);
    const resolve = async (id: string) => (await store.findSessionByAgentSession(provider, id))?.id;
    const { runtime, requests } = realRuntime(provider, history, resolve, home.directory);
    const transport = new FakeTransport();
    const worker = new ConversationWorker(store, home, runtime, provider, () => {}, transport);
    try {
      worker.wake();
      await worker.idle();
      const events = await store.listEvents(session.id);
      const user = listMessages(database, session.id).find((row) => row.direction === "user");
      return {
        sent: transport.sent,
        attempts: events.filter((event) => event.event_type === "runtime_attempt").length,
        failures: events.filter((event) => event.event_type === "runtime_failure").map((event) => event.detail),
        failureDetail: user?.failure_detail,
        requests: requests.count,
      };
    } finally { await worker.stop(); database.close(); }
  } finally { await rm(directory, { recursive: true, force: true }); }
}

for (const corruption of corruptions) {
  test(`chat: ${corruption.name} fails once with the reset notice and no replay`, async () => {
    const result = await chatTurn(corruption.provider, async (store, sessionId) => {
      await seed(store, sessionId, corruption);
      return store;
    });
    assert.deepEqual(result, {
      sent: [resetNotice(corruption.provider)],
      attempts: 1,
      failures: ["attempt=1; reason=history_unreadable; replay_safe=false"],
      failureDetail: "Runtime history_unreadable; replay_safe=false",
      requests: 0,
    });
    assert.doesNotMatch(result.sent.join("\n"), /ROW-CONTENT|sk-ant|https?:/);
  });
}

for (const provider of ["anthropic-api", "openai-compatible"] as const) {
  test(`chat: a ${provider} history store read error is still retried as replay-safe pre_start`, async () => {
    const result = await chatTurn(provider, async (store) => ({
      readOrCreateHistorySession: (...args) => store.readOrCreateHistorySession(...args),
      appendHistory: (...args) => store.appendHistory(...args),
      listHistory: async () => { throw new Error("SQLITE_BUSY: database is locked"); },
    }));
    assert.deepEqual(result, {
      sent: [genericNotice],
      attempts: 3,
      failures: [1, 2, 3].map((attempt) => `attempt=${attempt}; reason=pre_start; replay_safe=true`),
      failureDetail: "Runtime pre_start; replay_safe=true",
      requests: 0,
    });
  });
}

for (const corruption of corruptions) {
  test(`Task Run: ${corruption.name} fails once, records the failure, and posts the reset notice`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "inoai-unreadable-history-task-"));
    try {
      await writeFile((await bootstrapRuntimeHome(directory)).envFile, env);
      const instance = await start(directory);
      try {
        const store = instance.store as OperationalStore & TaskOperationsStore & AgentHistoryStore;
        const session = await store.createSession({ user_id: instance.owner.id, transport: "discord", workspace_id: "guild",
          parent_conversation_id: "channel", conversation_id: "thread", initiating_external_message_id: "starter",
          agent_provider: corruption.provider, agent_session_id: agentSessionId, project_path: directory });
        const task = await store.createTask({ goal: "Report", task_type: "recurring", interval_seconds: 3600,
          conversation_id: "thread", session_id: session.id });
        await seed(store, session.id, corruption);
        let turns = 0;
        const resolve = async (id: string) => (await store.findSessionByAgentSession(corruption.provider, id))?.id;
        const { runtime: real, requests } = realRuntime(corruption.provider, store, resolve, instance.runtimeHome.directory);
        const runtime: AgentRuntime = Object.assign(Object.create(real) as AgentRuntime, {
          runTurn: (...args: Parameters<AgentRuntime["runTurn"]>) => { turns++; return real.runTurn(...args); },
        });
        const sent: string[] = [];
        const runner = new TaskRunExecutor(store, runtime, instance.runtimeHome,
          { sendMessage: async (_id: string, text: string) => { sent.push(text); return "sent"; } },
          { reserveTaskRun: async () => () => {} }, corruption.provider);
        assert.equal(await runner.start(task.id), "started");
        const deadline = Date.now() + 5_000;
        while ((await store.listTaskRuns(task.id))[0]?.state !== "failed") {
          assert(Date.now() < deadline, "Task Run did not fail");
          await new Promise<void>((resolve) => setTimeout(resolve, 5));
        }
        await runner.stop();
        const [run] = await store.listTaskRuns(task.id);
        assert.equal(run?.failure_detail, "Runtime history_unreadable; replay_safe=false");
        // The recurring Task stays scheduled: still active, next due one interval after the failed run.
        assert.deepEqual(await store.getTask(task.id).then((row) => [row?.state, row?.next_due_at]), ["active", run!.completed_at! + 3600]);
        assert.equal(turns, 1);
        assert.equal(requests.count, 0);
        assert.deepEqual(sent, [resetNotice(corruption.provider)]);
        const result = await readFile(join(instance.runtimeHome.directory, "results", String(task.id), "1", "result.md"), "utf8");
        assert.ok(result.includes(`## Failure\n\n${resetNotice(corruption.provider)}\n`));
        assert.doesNotMatch(result + sent.join("\n"), /ROW-CONTENT|sk-ant/);
        assert.ok((await store.listEvents(session.id)).some((event) => event.event_type === "turn_failed" && event.detail === "reason=history_unreadable"));
      } finally { await instance.release(); }
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
}
