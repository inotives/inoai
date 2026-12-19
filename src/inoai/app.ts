import { dirname } from "node:path";
import { lstat, realpath } from "node:fs/promises";
import { manageLaunchAgent, parseLaunchAgentCommand } from "./heartbeat/launchagent.js";
import { runHeartbeat } from "./heartbeat/foreground.js";

import type { AgentHistoryStore, AgentRuntime } from "./agent-runtime/ports.js";
import { ApprovalRelay, legacyApprovalNotice, antigravityPermissionDenialNotifier, claudePermissionDenialNotifier, openCodePermissionDenialNotifier } from "./transport/approval-relay.js";
import { ClaudeRuntime, removeLeftoverMcpConfigDirs } from "./connectors/agent-runtime/claude-runtime.js";
import { CodexAppServer } from "./connectors/agent-runtime/codex-app-server.js";
import { CodexRuntime } from "./connectors/agent-runtime/codex-runtime.js";
import { probeClaudeConcurrency, probeCodexConcurrency } from "./connectors/agent-runtime/concurrency-probe.js";
import { assertClaudeWorkingFolder, loadConfiguration } from "./agent-instance/config.js";
import type { UserRecord } from "./connectors/persistence/sqlite/legacy-database.js";
import type { MemoryKind, MemoryRecord } from "./memory/ports.js";
import { ConversationWorker } from "./conversation/conversation-worker.js";
import { TaskRunExecutor, writeTaskRunResult } from "./conversation/task-run-executor.js";
import { TaskScheduler } from "./conversation/task-scheduler.js";
import { TaskProposalCards } from "./conversation/task-proposal-cards.js";
import { MemoryProposalCards, type MemoryCardStore } from "./conversation/memory-proposal-cards.js";
import { classifyIncomingMessage } from "./conversation/inbound-policy.js";
import { MemoryReviewScheduler } from "./memory/memory-review-scheduler.js";
import type { MemoryReviewRequest, SchedulerClock } from "./memory/memory-review-scheduler.js";
import { secretLike } from "./conversation/prompt-context.js";
import { OpenCodeRuntime } from "./connectors/agent-runtime/opencode-runtime.js";
import { AntigravityRuntime } from "./connectors/agent-runtime/antigravity-runtime.js";
import { checkAnthropicApiModel, createAnthropicApiClient } from "./connectors/agent-runtime/anthropic-api-client.js";
import type { AnthropicApiClientOptions } from "./connectors/agent-runtime/anthropic-api-client.js";
import { AnthropicApiRuntime } from "./connectors/agent-runtime/anthropic-api-runtime.js";
import { checkOpenAICompatibleModel, createOpenAICompatibleClient } from "./connectors/agent-runtime/openai-compatible-client.js";
import type { OpenAICompatibleClientOptions } from "./connectors/agent-runtime/openai-compatible-client.js";
import { OpenAICompatibleRuntime } from "./connectors/agent-runtime/openai-compatible-runtime.js";
import { LocalToolApprovalRelay } from "./transport/local-tool-approval-relay.js";
import { acquireRuntimeHomeLock, bootstrapRuntimeHome, implicitHomeName, inspectRuntimeHomeLock, resolveRuntimeHome } from "./agent-instance/runtime-home.js";
import { normalizeDirectoryArgs } from "./agent-instance/direct-directory.js";
import { runSetup } from "./agent-instance/setup.js";
import { createChatTransport } from "./connectors/discord/discord.js";
import type { ButtonClick, ChatTransport, IncomingMessage, ThreadControl } from "./transport/ports.js";
export type { ChatTransport, IncomingMessage, ThreadControl } from "./transport/ports.js";
import type { OperationalStore } from "./persistence/operational-store.js";
import { openDatabase, withMaintenanceDatabase } from "./connectors/persistence/sqlite/legacy-database.js";
import { createSqliteOperationalStore } from "./connectors/persistence/sqlite/operational-store.js";
import type { TaskOperationsStore } from "./connectors/persistence/sqlite/operational-store.js";
import { manageMemoryWithStore } from "./memory/memory-operations.js";
import { manageRoleWithStore, type RoleOperation, type RoleOperationOutput } from "./roles/role-operations.js";
import { roleControlReply, roleStatusLine } from "./roles/role-controls.js";
import { connectionsApply, inspectConnections, loadProviderConnections } from "./connections/connections-file.js";
import { connectionsIgnoredWarning } from "./connections/turn-connections.js";
import { connectionsStatusLine } from "./connections/connections-status.js";
import { enabledSkillsSectionWarning, hasEnabledSkillsSection, loadAgentProfile } from "./agent-instance/profile.js";
import { disableSkill, enableSkill, installSkillPackage, listInstalledSkills, removeSkill, updateSkillPackage } from "./skills/skill-lifecycle.js";
import { acquireSkillPackage, updateAcquiredSkillPackage } from "./skills/skill-acquisition.js";
import { parseHeartbeatSetupCommand, runHeartbeatSetup } from "./heartbeat/setup.js";

export const appName = "inoai";
export * from "./agent-instance/config.js";
export * from "./agent-runtime/ports.js";
export * from "./conversation/agent-session.js";
export * from "./transport/approval-relay.js";
export * from "./connectors/agent-runtime/anthropic-api-client.js";
export * from "./connectors/agent-runtime/claude-runtime.js";
export * from "./connectors/agent-runtime/codex-app-server.js";
export * from "./connectors/agent-runtime/codex-runtime.js";
export * from "./conversation/conversation-worker.js";
export * from "./connectors/persistence/sqlite/legacy-database.js";
export * from "./transport/inbound-policy.js";
export * from "./memory/memory-review.js";
export * from "./memory/memory-review-scheduler.js";
export * from "./memory/memory-operations.js";
export * from "./connectors/persistence/postgres/lease.js";
export * from "./agent-instance/runtime-home.js";
export * from "./agent-instance/profile.js";
export * from "./skills/skill-manifest.js";
export * from "./skills/skill-lifecycle.js";
export * from "./skills/skill-loader.js";
export * from "./skills/skill-execution.js";
export * from "./conversation/runtime-turn.js";
export * from "./connectors/discord/discord.js";

// Owner decision D2: only Claude, anthropic-api, openai-compatible, and antigravity homes review (ADR 0030, ADR 0033, ADR 0034). The wired Codex runtime never enables
// its review method, so the Memory Review engine skips Codex homes like OpenCode ones.
export function createCodexRuntime(server: CodexAppServer): CodexRuntime {
  return new CodexRuntime(server);
}

export async function validate(launchDirectory = process.cwd(), connectDirectory?: string) {
  const runtimeHome = await bootstrapRuntimeHome(launchDirectory, connectDirectory);
  const configuration = await loadConfiguration(runtimeHome.envFile);
  // validate and start share this check, so startup refuses before the Runtime Home Lock and the Discord login.
  await assertClaudeWorkingFolder(configuration, runtimeHome.directory);
  return { runtimeHome, configuration };
}

export async function validateProfile(launchDirectory = process.cwd(), connectDirectory?: string) {
  const runtimeHome = await bootstrapRuntimeHome(launchDirectory, connectDirectory);
  const profile = await loadAgentProfile(runtimeHome.agentFile);
  return { runtimeHome, profile };
}

export async function start(launchDirectory = process.cwd(), connectDirectory?: string, storeFactory?: (runtimeHome: Awaited<ReturnType<typeof validate>>["runtimeHome"]) => OperationalStore & Partial<TaskOperationsStore>) {
  const { runtimeHome, configuration } = await validate(launchDirectory, connectDirectory);
  if (connectionsApply(configuration.agentProvider)) {
    // An unusable file refuses startup, with the rules of the home's provider (ADR 0035 D4). InvalidConnectionsError
    // names the file and the problem, never a value.
    await loadProviderConnections(runtimeHome, configuration.agentProvider);
    if (configuration.agentProvider === "claude") await removeLeftoverMcpConfigDirs();
  } else if (await lstat(runtimeHome.connectionsFile).then(() => true, () => false)) {
    // Other providers never refuse to start or fail Turns because of the file, even an invalid one.
    console.warn(`Warning: ${connectionsIgnoredWarning}`);
  }
  const release = await acquireRuntimeHomeLock(runtimeHome);
  let store: (OperationalStore & Partial<TaskOperationsStore>) | undefined;
  try {
    store = storeFactory?.(runtimeHome) ?? createSqliteOperationalStore(openDatabase(runtimeHome));
    const owner = await store.bootstrapOwner(configuration);
    for (const run of await store.recoverTaskRuns?.() ?? []) {
      // The runs are already failed in SQLite; a missing or unsafe result folder only loses the result.md.
      try {
        const task = await store.getTask?.(run.task_id);
        if (task) await writeTaskRunResult(runtimeHome.directory, task, { id: run.id, startedAt: run.started_at },
          { state: "failed", endedAt: run.completed_at, failure: "Interrupted by restart" }, { createFolder: true });
      } catch (error) {
        console.error(`Task Run #${run.id} result.md write failed:`, error instanceof Error ? error.message : error);
      }
    }
    const pendingIngestion = new Set<Promise<void>>();
    const activeStore = store;
    let cleanup: Promise<void> | undefined;
    const instance = {
      runtimeHome,
      configuration,
      store: activeStore,
      owner,
      pendingIngestion,
      closing: false,
      release: () => cleanup ??= (async () => {
        instance.closing = true;
        await Promise.allSettled([...pendingIngestion]);
        try {
          await activeStore.close();
        } finally {
          await release();
        }
      })(),
    };
    return instance;
  } catch (error) {
    try {
      await store?.close();
    } finally {
      await release();
    }
    throw error;
  }
}

/** The home's one approval handler: the Codex relay or the local tool relay (one provider per home). */
export interface ApprovalClickHandler {
  handleClick(click: ButtonClick): Promise<void>;
}

export async function startTransport(
  instance: Awaited<ReturnType<typeof start>>,
  onIncomingMessage?: (message: IncomingMessage) => void,
  transport: ChatTransport = createChatTransport(instance.configuration),
  onFailure?: (error: Error) => void,
  worker?: ConversationWorker,
  operationalStore?: OperationalStore & Partial<TaskOperationsStore>,
  taskRunner?: TaskRunExecutor,
  taskCards?: TaskProposalCards,
  approvalRelay?: ApprovalClickHandler,
  memoryCards?: MemoryProposalCards,
  memoryReview?: { requestCycle(): Promise<MemoryReviewRequest> },
): Promise<ChatTransport> {
  const store: OperationalStore & Partial<TaskOperationsStore> = operationalStore ?? instance.store;
  const inFlight = new Set<string>();
  const receive = onIncomingMessage ?? ((message: IncomingMessage) => { void (async () => {
    if (instance.closing) return;
    const eligible = await classifyIncomingMessage(store, instance.configuration, message);
    const workspaceId = message.workspaceId;
    const task = message.parentConversationId && eligible ? (await store.listTasks?.())?.find((item) =>
      item.conversation_id === message.conversationId && item.session_id === ("session" in eligible ? eligible.session.id : -1)) : undefined;
    const pendingTaskSession = !task && eligible?.kind === "bound-thread"
      && (await store.getSession(eligible.session.id))?.agent_session_id.startsWith("pending:task:");
    if (task || pendingTaskSession) {
      if (eligible?.kind === "bound-thread" && eligible.user.id === instance.owner.id
        && message.externalUserId === instance.configuration.discordOwnerUserId && task?.state !== "cancelled") {
        try {
          await store.archiveMessage({
            session_id: eligible.session.id, transport: message.transport, workspace_id: workspaceId!,
            external_message_id: message.externalMessageId, external_author_id: message.externalUserId,
            user_id: eligible.user.id, direction: "user", state: "completed", body: message.body,
            reply_to_external_message_id: message.replyToExternalMessageId, in_reply_to_message_id: null,
          }, "task:steering");
        } catch (error) {
          console.error("Discord Task message failed:", error instanceof Error ? error.message : error);
        }
      }
      return;
    }
    if (eligible?.kind === "reset-thread" && workspaceId !== null) {
      try {
        const session = await store.createSession({
            user_id: eligible.user.id, transport: message.transport, workspace_id: workspaceId,
            parent_conversation_id: message.parentConversationId!, conversation_id: message.conversationId,
            initiating_external_message_id: message.externalMessageId, agent_provider: instance.configuration.agentProvider,
            agent_session_id: `pending:${message.externalMessageId}`, project_path: instance.configuration.projectDirectory ?? dirname(instance.runtimeHome.directory),
          }, "transport:discord");
          const archived = await store.archiveMessage({
            session_id: session.id, transport: message.transport, workspace_id: workspaceId,
            external_message_id: message.externalMessageId, external_author_id: message.externalUserId,
            user_id: eligible.user.id, direction: "user", body: message.body,
            reply_to_external_message_id: message.replyToExternalMessageId, in_reply_to_message_id: null,
          }, "transport:discord");
          if (!archived.inserted) throw new Error("Reset thread message already archived");
          worker?.wake();
      } catch (error) {
        console.error("Discord reset thread message failed:", error instanceof Error ? error.message : error);
      }
      return;
    }
    if (eligible?.kind === "bound-thread" && workspaceId !== null) {
      try {
        const archived = await store.archiveMessage({
          session_id: eligible.session.id, transport: message.transport, workspace_id: workspaceId,
          external_message_id: message.externalMessageId, external_author_id: message.externalUserId,
          user_id: eligible.user.id, direction: "user", body: message.body,
          reply_to_external_message_id: message.replyToExternalMessageId, in_reply_to_message_id: null,
        }, "transport:discord");
        if (archived.inserted) {
          void transport.showWorking?.(message.conversationId).catch(() => undefined);
          worker?.wake();
        }
      } catch (error) {
        console.error("Discord thread message failed:", error instanceof Error ? error.message : error);
      }
      return;
    }
    if (eligible?.kind !== "top-level" || workspaceId === null || inFlight.has(message.externalMessageId)) return;
    inFlight.add(message.externalMessageId);
    try {
      const existing = (await store.listSessions()).some((session) => session.transport === message.transport
        && session.workspace_id === workspaceId && session.initiating_external_message_id === message.externalMessageId);
      if (existing) {
        inFlight.delete(message.externalMessageId);
        return;
      }
    } catch (error) {
      inFlight.delete(message.externalMessageId);
      throw error;
    }
    const pending = (async () => {
      let conversationId: string | undefined;
      try {
        conversationId = await transport.createConversation(
          message.conversationId, message.externalMessageId, message.body.trim().slice(0, 100) || "inoai conversation",
        );
        const session = await store.createSession({
            user_id: eligible.user.id, transport: message.transport, workspace_id: workspaceId,
            parent_conversation_id: message.conversationId, conversation_id: conversationId,
            initiating_external_message_id: message.externalMessageId, agent_provider: instance.configuration.agentProvider,
            agent_session_id: `pending:${message.externalMessageId}`, project_path: instance.configuration.projectDirectory ?? dirname(instance.runtimeHome.directory),
          }, "transport:discord");
          const archived = await store.archiveMessage({
            session_id: session.id, transport: message.transport, workspace_id: workspaceId,
            external_message_id: message.externalMessageId, external_author_id: message.externalUserId,
            user_id: eligible.user.id, direction: "user", body: message.body,
            reply_to_external_message_id: message.replyToExternalMessageId, in_reply_to_message_id: null,
          }, "transport:discord");
          if (!archived.inserted) throw new Error("Initiating Discord message already archived");
          void transport.showWorking?.(conversationId).catch(() => undefined);
          worker?.wake();
      } catch (error) {
        if (conversationId) {
          try {
            await transport.deleteConversation(conversationId);
          } catch (cleanupError) {
            console.error("Discord thread cleanup failed:", cleanupError instanceof Error ? cleanupError.message : cleanupError);
          }
        }
        console.error("Discord request failed:", error instanceof Error ? error.message : error);
      } finally {
        inFlight.delete(message.externalMessageId);
      }
    })();
    instance.pendingIngestion.add(pending);
    void pending.finally(() => instance.pendingIngestion.delete(pending));
  })().catch((error: unknown) => console.error("Discord message handling failed:", error instanceof Error ? error.message : error)); });
  const control = async (request: ThreadControl) => {
    const denied = "This control is available only in your active inoai thread.";
    if (request.command.startsWith("memory-")) {
      const unavailable = "Memory control unavailable in this channel.";
      if (instance.closing || request.workspaceId !== instance.configuration.discordGuildId
        || request.externalUserId !== instance.configuration.discordOwnerUserId) {
        await request.respond(unavailable);
        return;
      }
      const owner = await store.findUser("discord", request.workspaceId, request.externalUserId);
      if (!owner || owner.id !== instance.owner.id) { await request.respond(unavailable); return; }
      if (request.command === "memory-review") {
        if (!memoryReview) { await request.respond("Memory Review unavailable right now."); return; }
        const result = await memoryReview.requestCycle();
        await request.respond(result.state === "started"
          ? result.enqueued === 0 ? "Memory Review found nothing new to review."
            : `Memory Review started for ${result.enqueued} Session${result.enqueued === 1 ? "" : "s"}. A summary appears in the status channel when it changes Memory or has proposals.`
          : result.state === "chat_busy" || result.state === "task_busy" ? "Chat or a Task Run is active. Try again when it finishes."
            : result.state === "reviewing" ? "A Memory Review is already running. Try again when it finishes."
              : result.state === "unsupported" ? "Memory Review is not supported by this agent runtime."
                : result.state === "failed" ? "Memory Review failed. Try again later."
                  : "Memory Review unavailable right now.");
        return;
      }
      const memories = await store.listMemories();
      if (request.command === "memory-list") {
        // Bodies are cut short, and one that looks like it holds a secret is never shown.
        const lines = memories.map((memory) => {
          const body = memory.body.replace(/\s+/g, " ").trim();
          return `#${memory.id} ${memory.kind}: ${secretLike.test(memory.body) ? "[hidden: may contain a secret]"
            : body.length > 80 ? `${body.slice(0, 79)}…` : body}`;
        });
        await request.respond((lines.join("\n") || "No active Memories.").slice(0, 1900));
        return;
      }
      const memory = memories.find((item) => item.id === request.memoryId);
      if (!memory) { await request.respond("Memory not found. Use /inoai memory list to see Memory IDs."); return; }
      await store.softDeleteMemory(memory.id, "user:owner");
      await request.respond(`Memory #${memory.id} forgotten.`);
      return;
    }
    if (request.command.startsWith("role-")) {
      const unavailable = "Role control unavailable in this channel.";
      if (instance.closing || request.workspaceId !== instance.configuration.discordGuildId
        || request.externalUserId !== instance.configuration.discordOwnerUserId) {
        await request.respond(unavailable);
        return;
      }
      const owner = await store.findUser("discord", request.workspaceId, request.externalUserId);
      if (!owner || owner.id !== instance.owner.id) { await request.respond(unavailable); return; }
      let reply: string;
      try {
        reply = await roleControlReply(store, instance.runtimeHome.rolesDirectory,
          request.command as "role-list" | "role-show" | "role-equip" | "role-unequip", request.roleId);
      } catch (error) {
        if (!isSqliteBusyError(error)) throw error;
        reply = "SQLite database is busy. Retry the role command shortly.";
      }
      await request.respond(reply);
      return;
    }
    if (request.command.startsWith("task-")) {
      if (instance.closing || request.workspaceId !== instance.configuration.discordGuildId
        || request.externalUserId !== instance.configuration.discordOwnerUserId || !request.guildTextChannelId
        || !store.createTask || !store.listTasks || !store.pauseTask || !store.resumeTask) {
        await request.respond("Task control unavailable in this channel.");
        return;
      }
      const owner = await store.findUser("discord", request.workspaceId, request.externalUserId);
      if (!owner || owner.id !== instance.owner.id) { await request.respond("Task control unavailable in this channel."); return; }
      const tasks = await store.listTasks();
      if (request.parentConversationId && !tasks.some((item) => item.conversation_id === request.conversationId)) {
        await request.respond("Task control unavailable in this channel.");
        return;
      }
      if (request.command === "task-create") {
        const goal = request.taskGoal?.trim();
        const type = request.taskType;
        const interval = request.intervalSeconds;
        if (!goal || (type !== "one_time" && type !== "recurring")
          || (type === "recurring" && (!Number.isSafeInteger(interval) || interval! < 3600 || interval! % 3600 !== 0))
          || (type === "one_time" && interval !== undefined)) {
          await request.respond("Provide a goal and a valid Task type. Recurring Tasks need a whole-hour or whole-day interval.");
          return;
        }
        let starterId: string | undefined;
        let threadId: string | undefined;
        let sessionId: number | undefined;
        let createdTaskId: number | undefined;
        try {
          starterId = await transport.sendMessage(request.guildTextChannelId, "inoai Task thread");
          threadId = await transport.createConversation(request.guildTextChannelId, starterId, "inoai Task");
          const session = await store.createSession({
            user_id: owner.id, transport: "discord", workspace_id: request.workspaceId,
            parent_conversation_id: request.guildTextChannelId, conversation_id: threadId,
            initiating_external_message_id: starterId, agent_provider: instance.configuration.agentProvider,
            agent_session_id: `pending:task:${threadId}`, project_path: instance.configuration.projectDirectory ?? dirname(instance.runtimeHome.directory),
          }, "task:create");
          sessionId = session.id;
          const task = await store.createTask({ goal, task_type: type, interval_seconds: interval,
            conversation_id: threadId, session_id: session.id }, "user:owner");
          createdTaskId = task.id;
        } catch {
          if (sessionId) await store.resetSession(sessionId, "task:create-failed").catch(() => undefined);
          if (threadId) await transport.deleteConversation(threadId).catch(() => undefined);
          if (starterId) await transport.deleteMessage?.(request.guildTextChannelId, starterId).catch(() => undefined);
          await request.respond("Task creation failed. Check that inoai can create a thread here, then try again.");
          return;
        }
        await request.respond(`Task #${createdTaskId} created: https://discord.com/channels/${request.workspaceId}/${threadId}`);
        return;
      }
      if (request.command === "task-list") {
        const lines = tasks.map((task) => `#${task.id} ${task.task_type === "one_time" ? "one time" : "recurring"} ${task.state}; next: ${task.next_due_at === null ? "none" : `<t:${task.next_due_at}:f>`}; https://discord.com/channels/${request.workspaceId}/${task.conversation_id}`);
        await request.respond((lines.join("\n") || "No Tasks yet.").slice(0, 1900));
        return;
      }
      const taskId = request.taskId ?? tasks.find((item) => item.conversation_id === request.conversationId)?.id;
      const task = tasks.find((item) => item.id === taskId);
      if (!task) { await request.respond("Task not found. Provide its ID or use this command in its thread."); return; }
      if (request.command === "task-run") {
        if (!taskRunner) { await request.respond("Task execution unavailable."); return; }
        const result = await taskRunner.start(task.id);
        await request.respond(result === "started" ? `Task #${task.id} run started. Results will appear in its thread.`
          : result === "busy" ? "Chat or another Task Run is active. Try again when it finishes."
            : `Task #${task.id} cannot run from its current state.`);
        return;
      }
      if (request.command === "task-cancel") {
        if (!taskRunner) { await request.respond("Task execution unavailable."); return; }
        const changed = await taskRunner.cancel(task.id);
        await request.respond(changed ? `Task #${task.id} cancelled.` : `Task #${task.id} cannot be cancelled from its current state.`);
        return;
      }
      const changed = request.command === "task-pause"
        ? await store.pauseTask(task.id, "user:owner") : await store.resumeTask(task.id, "user:owner");
      await request.respond(changed ? `Task #${task.id} ${request.command === "task-pause" ? "paused" : "resumed"}.`
        : `Task #${task.id} cannot be ${request.command === "task-pause" ? "paused" : "resumed"} from its current state.`);
      return;
    }
    if (instance.closing || request.workspaceId !== instance.configuration.discordGuildId
      || request.externalUserId !== instance.configuration.discordOwnerUserId || !request.parentConversationId
      || request.parentConversationId === instance.configuration.discordStatusChannelId) {
      await request.respond(denied);
      return;
    }
    const owner = await store.findUser("discord", request.workspaceId, request.externalUserId);
    const session = owner ? await store.findSessionByConversation(
      "discord", request.workspaceId, request.parentConversationId, request.conversationId,
    ) : undefined;
    if (session && (await store.listTasks?.())?.some((item) => item.session_id === session.id)) {
      await request.respond("Use /inoai task controls in this Task thread.");
      return;
    }
    if (session && session.user_id !== owner?.id) {
      await request.respond(request.conversationOwnedByBot ? denied
        : "This thread belongs to another inoai bot. Choose that bot's /inoai command to control it.");
      return;
    }
    if (!session) {
      await request.respond(request.conversationOwnedByBot ? denied
        : "This thread belongs to another inoai bot. Choose that bot's /inoai command to control it.");
      return;
    }
    if (request.command === "status") {
      const messages = await store.listMessages(session.id);
      const counts = {
        queued: messages.filter((message) => message.direction === "user" && message.state === "pending").length,
        running: messages.filter((message) => message.direction === "user" && message.state === "processing").length,
        failed: messages.filter((message) => message.direction === "user" && message.state === "failed").length,
        uncertain_delivery: messages.filter((message) => message.direction === "agent" && message.delivery_state === "uncertain").length,
      };
      await request.respond(`Project: ${session.project_path}\nSession: ${session.agent_session_id.startsWith("pending:") ? "pending" : "active"}`
        + `\nQueued: ${counts.queued ?? 0}; running: ${counts.running ?? 0}; failed: ${counts.failed ?? 0}; uncertain deliveries: ${counts.uncertain_delivery ?? 0}`
        + `\n${await roleStatusLine(store, instance.runtimeHome.rolesDirectory)}`
        + `\n${await connectionsStatusLine(store, instance.runtimeHome.connectionsFile, instance.configuration.agentProvider)}`);
      return;
    }
    if (!worker) { await request.respond("Control unavailable. Please try again."); return; }
    if (request.command === "cancel") {
      const cancelled = await worker.cancelSession(session.id);
      await request.respond(cancelled ? "Cancellation requested for this thread's active turn. Queued work remains." : "No active turn to cancel. Queued work remains.");
      return;
    }
    const cancelling = worker.cancelSession(session.id);
    if (!await store.resetSession(session.id)) { await cancelling; await request.respond(denied); return; }
    await cancelling;
    void taskCards?.sweep();
    await request.respond("Session reset. Queued work was cancelled; archived history remains. The next message starts a fresh session. Active work may have an uncertain outcome.");
  };
  // Cards share the configured owner check; each handler also checks its original message and conversation.
  transport.onButtonClick?.(async (click) => {
    const approvalClick = click.customId.startsWith("inoai:approval:");
    const memoryClick = click.customId.startsWith("inoai:memory:");
    const cards = approvalClick ? approvalRelay : memoryClick ? memoryCards : taskCards;
    if (instance.closing || !cards) { await click.replyEphemeral("This card is unavailable right now."); return; }
    const owner = click.workspaceId === instance.configuration.discordGuildId && click.externalUserId === instance.configuration.discordOwnerUserId
      ? await store.findUser("discord", click.workspaceId, click.externalUserId) : undefined;
    if (!owner || owner.id !== instance.owner.id) {
      await click.replyEphemeral(approvalClick ? "Only the owner can use this approval card."
        : memoryClick ? "Only the owner can use this Memory card." : "Only the owner can use this task card.");
      return;
    }
    await cards.handleClick(click);
  });
  try {
    await transport.start(receive, async () => {
      if (transport.health().state !== "ready") throw new Error("Discord disconnected before startup announcement");
      await transport.registerThreadControls?.(instance.configuration.discordGuildId);
      for (const approval of await store.legacyApprovalNotices?.() ?? []) {
        if (approval.workspace_id !== instance.configuration.discordGuildId) continue;
        if (!await store.claimLegacyApprovalNotice?.(approval.id)) continue;
        if (approval.external_message_id) {
          await transport.disableLegacyApprovalControls?.(approval.conversation_id, approval.external_message_id);
        }
        const externalMessageId = await transport.sendMessage(approval.conversation_id, legacyApprovalNotice);
        const archived = await store.archiveMessage({
          session_id: approval.session_id, transport: approval.transport, workspace_id: approval.workspace_id,
          external_message_id: externalMessageId, external_author_id: null, user_id: null,
          direction: "agent", body: legacyApprovalNotice, reply_to_external_message_id: null,
          in_reply_to_message_id: null, state: "completed",
        }, "transport:discord");
        if (archived.message) await store.resolveLegacyApprovalNotice?.(approval.id, archived.message.id);
      }
      const messageId = await transport.publishHealth(instance.configuration.discordStatusChannelId, "inoai is online", instance.configuration.discordGuildId);
      if (transport.health().state !== "ready") throw new Error("Discord disconnected during startup announcement");
      await store.createEvent({
        session_id: null,
        message_id: null,
        event_type: "startup_online",
        detail: `discord message ${messageId}`,
      }, "transport:discord");
      void taskCards?.sweep();
    }, onFailure, control);
    worker?.wake();
    return transport;
  } catch (error) {
    await transport.stop();
    throw error;
  }
}

export function manageMemory(operation: "add", argument: string, launchDirectory?: string, connectDirectory?: string, kind?: MemoryKind): Promise<MemoryRecord>;
export function manageMemory(operation: "list", argument: undefined, launchDirectory?: string, connectDirectory?: string): Promise<MemoryRecord[]>;
export function manageMemory(operation: "delete", argument: string, launchDirectory?: string, connectDirectory?: string): Promise<void>;
export function manageMemory(operation: "add" | "list" | "delete", argument: string | undefined, launchDirectory?: string, connectDirectory?: string, kind?: MemoryKind): Promise<MemoryRecord | MemoryRecord[] | void>;
export async function manageMemory(
  operation: "add" | "list" | "delete",
  argument: string | undefined,
  launchDirectory = process.cwd(),
  connectDirectory?: string,
  kind: MemoryKind = "topic",
): Promise<MemoryRecord | MemoryRecord[] | void> {
  try {
    const runtimeHome = resolveRuntimeHome(launchDirectory, connectDirectory);
    if (await inspectRuntimeHomeLock(runtimeHome.lockFile) === "live") {
      const configuration = await loadConfiguration(runtimeHome.envFile);
      return await withMaintenanceDatabase(runtimeHome, async (database) => {
        const store = createSqliteOperationalStore(database);
        if (operation === "list") return manageMemoryWithStore(store, operation, argument);
        const owner = await store.findUser("discord", configuration.discordGuildId, configuration.discordOwnerUserId);
        if (!owner || owner.role !== "owner") throw new Error("Configured Discord owner is missing from the runtime database");
        return manageMemoryWithStore(store, operation, argument, owner.id, kind);
      });
    }

    const instance = await start(launchDirectory, connectDirectory);
    try {
      return await manageMemoryWithStore(instance.store, operation, argument, instance.owner.id, kind);
    } finally {
      await instance.release();
    }
  } catch (error) {
    if (isSqliteBusyError(error)) throw new Error("SQLite database is busy. Retry the Memory command shortly.");
    throw error;
  }
}

/**
 * Role CLI commands. A live runtime home uses a short-lived maintenance connection and never creates files or folders
 * (ADR 0025 pattern). A stopped home uses the normal startup path.
 */
export async function manageRole(operation: RoleOperation, roleId: string | undefined, launchDirectory = process.cwd(), connectDirectory?: string): Promise<RoleOperationOutput> {
  try {
    const runtimeHome = resolveRuntimeHome(launchDirectory, connectDirectory);
    if (await inspectRuntimeHomeLock(runtimeHome.lockFile) === "live") {
      return await withMaintenanceDatabase(runtimeHome, (database) => {
        const schemaReady = database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='role_equips'").get() !== undefined;
        return manageRoleWithStore(createSqliteOperationalStore(database), runtimeHome.rolesDirectory, operation, roleId, schemaReady);
      });
    }

    const instance = await start(launchDirectory, connectDirectory);
    try {
      return await manageRoleWithStore(instance.store, instance.runtimeHome.rolesDirectory, operation, roleId);
    } finally {
      await instance.release();
    }
  } catch (error) {
    if (isSqliteBusyError(error)) throw new Error("SQLite database is busy. Retry the role command shortly.");
    throw error;
  }
}

type AllowlistStore = Pick<OperationalStore, "findUser" | "upsertUser">;
export type AllowlistOperation = "add" | "disable";

export async function manageAllowlistWithStore(
  store: AllowlistStore,
  operation: AllowlistOperation,
  guildId: string,
  userId: string,
  displayName?: string,
  actor = "allowlist-cli",
): Promise<UserRecord> {
  const existing = await store.findUser("discord", guildId, userId);
  if (existing?.role === "owner") throw new Error("The configured Discord owner cannot be changed by this command");
  if (operation === "add" && !displayName?.trim()) throw new Error("Usage: inoai allowlist:add --user-id <id> --display-name <name>");
  return (await store.upsertUser({
    transport: "discord", workspace_id: guildId, external_user_id: userId,
    display_name: displayName?.trim() || existing?.display_name || null,
    role: "family", state: operation === "add" ? "active" : "disabled",
  }, actor))!;
}

export function parseConnectDirectory(args: string[]): string | undefined {
  if (args.length === 0) return undefined;
  if (args.length === 2 && args[0] === "--connect-dir") return args[1];
  throw new Error("Usage: inoai [--connect-dir inoai-connect*]");
}

function parseMemoryCommand(args: string[]): { operation: "add" | "list" | "delete"; argument: string | undefined; connectDirectory: string | undefined; kind: MemoryKind } {
  const connectDirectory = args.length >= 2 && args.at(-2) === "--connect-dir" ? args.at(-1) : undefined;
  const command = connectDirectory === undefined ? args : args.slice(0, -2);
  const [operation, ...values] = command;
  if (operation === "add" && values.length === 2 && values.filter((value) => value === "--core").length === 1) {
    return { operation, argument: values.find((value) => value !== "--core"), connectDirectory, kind: "core" };
  }
  // A lone --core has no text; it must not become a Memory whose text is "--core".
  if ((operation === "add" || operation === "delete") && values.length === 1 && !(operation === "add" && values[0] === "--core")) return { operation, argument: values[0], connectDirectory, kind: "topic" };
  if (operation === "list" && values.length === 0) return { operation, argument: undefined, connectDirectory, kind: "topic" };
  throw new Error("Usage: inoai memory <add [--core] <text>|list|delete <id>> [--connect-dir inoai-connect*]");
}

function parseRoleCommand(args: string[]): { operation: RoleOperation; roleId: string | undefined; connectDirectory: string | undefined } {
  const connectDirectory = args.length >= 2 && args.at(-2) === "--connect-dir" ? args.at(-1) : undefined;
  const command = connectDirectory === undefined ? args : args.slice(0, -2);
  const [operation, ...values] = command;
  if ((operation === "list" || operation === "show" || operation === "unequip") && values.length === 0) return { operation, roleId: undefined, connectDirectory };
  if (operation === "equip" && values.length === 1 && !values[0]!.startsWith("--")) return { operation, roleId: values[0], connectDirectory };
  throw new Error("Usage: inoai role <list|show|equip <id>|unequip> [--connect-dir inoai-connect*]");
}

function parseConnectionsCommand(args: string[]): { operation: "validate" | "list"; connectDirectory: string | undefined } {
  const connectDirectory = args.length >= 2 && args.at(-2) === "--connect-dir" ? args.at(-1) : undefined;
  const command = connectDirectory === undefined ? args : args.slice(0, -2);
  const [operation, ...values] = command;
  if ((operation === "validate" || operation === "list") && values.length === 0) return { operation, connectDirectory };
  throw new Error("Usage: inoai connections <validate|list> [--connect-dir inoai-connect*]");
}

function parseAllowlistCommand(args: string[]): { operation: AllowlistOperation; userId: string; displayName?: string; connectDirectory?: string } {
  const operation = args[0] === "allowlist:add" ? "add" : args[0] === "allowlist:disable" ? "disable" : undefined;
  const usage = "Usage: inoai allowlist:<add|disable> --user-id <id> [--display-name <name>] [--connect-dir inoai-connect*]";
  if (!operation) throw new Error(usage);
  const values = args.slice(1);
  let userId: string | undefined;
  let displayName: string | undefined;
  let connectDirectory: string | undefined;
  for (let index = 0; index < values.length; index += 2) {
    const flag = values[index];
    const value = values[index + 1];
    if (!value || value.startsWith("--")) throw new Error(usage);
    if (flag === "--user-id") userId = value;
    else if (flag === "--display-name") displayName = value;
    else if (flag === "--connect-dir") connectDirectory = value;
    else throw new Error(usage);
  }
  if (!userId || !/^\d{1,25}$/.test(userId)) throw new Error("--user-id must be a Discord numeric user ID");
  if (displayName !== undefined && (displayName.trim().length === 0 || displayName.length > 256)) throw new Error("--display-name must be between 1 and 256 characters");
  if (operation === "add" && displayName === undefined) throw new Error("Usage: inoai allowlist:add --user-id <id> --display-name <name>");
  if (operation === "disable" && displayName !== undefined) throw new Error("--display-name is only valid with allowlist:add");
  return { operation, userId, ...(displayName === undefined ? {} : { displayName }), ...(connectDirectory === undefined ? {} : { connectDirectory }) };
}

export type SkillOperation = "add" | "install" | "update" | "enable" | "disable" | "list" | "remove";
export type SkillCommand = { operation: SkillOperation; connectDirectory?: string; agent?: string; source?: string; packageDirectory?: string; skillId?: string; approvedBy?: string; yes?: boolean };

export function resolveSkillConnectDirectory(agent?: string, connectDirectory?: string, launchDirectory = process.cwd()): string | undefined {
  if (agent !== undefined && connectDirectory !== undefined) throw new Error("Use only one of --agent or --connect-dir");
  if (agent !== undefined) {
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(agent)) throw new Error("--agent must be a safe Agent Instance name");
    return implicitHomeName(launchDirectory, `inoai-connect-${agent}`);
  }
  return connectDirectory;
}

export function parseSkillsCommand(args: string[]): SkillCommand {
  const operation = args[0] as SkillOperation | undefined;
  const usage = "Usage: inoai skills <add <source> --skill <id>|list|enable <id>|disable <id>|update <id>|remove <id> --yes> [--agent <name>|--connect-dir inoai-connect*]";
  if (!operation || !["add", "install", "update", "enable", "disable", "list", "remove"].includes(operation)) throw new Error(usage);
  const result: SkillCommand = { operation };
  const values = args.slice(1);
  const positional: string[] = [];
  const flags = new Set<string>();
  for (let index = 0; index < values.length; index += 1) {
    const flag = values[index];
    if (!flag.startsWith("--")) { positional.push(flag); continue; }
    flags.add(flag);
    if (flag === "--yes") { result.yes = true; continue; }
    const value = values[++index];
    if (!value || value.startsWith("--")) throw new Error(usage);
    if (flag === "--connect-dir") result.connectDirectory = value;
    else if (flag === "--agent") result.agent = value;
    else if (flag === "--source") result.source = value;
    else if (flag === "--package-dir") result.packageDirectory = value;
    else if (flag === "--skill" || flag === "--skill-id") result.skillId = value;
    else if (flag === "--approved-by") result.approvedBy = value;
    else throw new Error(usage);
  }
  const allowedFlags: Record<SkillOperation, string[]> = {
    add: ["--connect-dir", "--agent", "--source", "--skill", "--skill-id"],
    install: ["--connect-dir", "--agent", "--package-dir"],
    update: ["--connect-dir", "--agent", "--package-dir", "--skill", "--skill-id"],
    enable: ["--connect-dir", "--agent", "--skill", "--skill-id", "--approved-by"],
    disable: ["--connect-dir", "--agent", "--skill", "--skill-id"],
    list: ["--connect-dir", "--agent"],
    remove: ["--connect-dir", "--agent", "--skill", "--skill-id", "--yes"],
  };
  if ([...flags].some((flag) => !allowedFlags[operation].includes(flag))) throw new Error(usage);
  if (operation === "add") result.source ??= positional.shift();
  if (["enable", "disable", "update", "remove"].includes(operation)) result.skillId ??= positional.shift();
  if (operation === "install" || (operation === "update" && result.packageDirectory)) result.packageDirectory ??= positional.shift();
  result.connectDirectory = resolveSkillConnectDirectory(result.agent, result.connectDirectory);
  if (positional.length) throw new Error(usage);
  if (operation === "add" && (!result.source || !result.skillId)) throw new Error(usage);
  if (operation === "install" && !result.packageDirectory) throw new Error(usage);
  if (operation === "update" && !result.skillId && !result.packageDirectory) throw new Error(usage);
  if (["enable", "disable", "update", "remove"].includes(operation) && !result.skillId && !result.packageDirectory) throw new Error(usage);
  if (operation === "enable") result.approvedBy ??= "owner";
  if (operation === "remove" && !result.yes) throw new Error("Skill removal requires --yes confirmation");
  if (operation === "list" && (result.source || result.packageDirectory || result.skillId || result.approvedBy || result.yes)) throw new Error(usage);
  return result;
}

export async function manageAllowlist(operation: AllowlistOperation, userId: string, displayName: string | undefined, launchDirectory = process.cwd(), connectDirectory?: string): Promise<UserRecord> {
  try {
    const runtimeHome = resolveRuntimeHome(launchDirectory, connectDirectory);
    if (await inspectRuntimeHomeLock(runtimeHome.lockFile) === "live") {
      const configuration = await loadConfiguration(runtimeHome.envFile);
      if (userId === configuration.discordOwnerUserId) throw new Error("The configured Discord owner cannot be changed by this command");
      return await withMaintenanceDatabase(runtimeHome, (database) =>
        manageAllowlistWithStore(createSqliteOperationalStore(database), operation, configuration.discordGuildId, userId, displayName));
    }

    const instance = await start(launchDirectory, connectDirectory);
    try {
      return await manageAllowlistWithStore(instance.store, operation, instance.configuration.discordGuildId, userId, displayName);
    } finally {
      await instance.release();
    }
  } catch (error) {
    if (isSqliteBusyError(error)) throw new Error("SQLite database is busy. Retry the allowlist command shortly.");
    throw error;
  }
}

function isSqliteBusyError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const sqliteError = error as Error & { code?: string; errcode?: number; errno?: number };
  return sqliteError.code === "SQLITE_BUSY" || sqliteError.code === "SQLITE_LOCKED"
    || [5, 6].includes(sqliteError.errcode ?? sqliteError.errno ?? -1)
    || /database is (?:locked|busy)/i.test(error.message);
}

// Tests may supply a scheduler clock so a wired run never depends on the time of day.
// Tests may supply `anthropicApiFetch` so an anthropic-api home never calls the real API, and `openAiCompatibleFetch`
// so an openai-compatible home never calls a real endpoint.
export type RunDependencies = { heartbeat?: typeof runHeartbeat; heartbeatSetup?: typeof runHeartbeatSetup; launchagent?: typeof manageLaunchAgent; schedulerClock?: SchedulerClock; storeFactory?: (runtimeHome: Awaited<ReturnType<typeof validate>>["runtimeHome"]) => OperationalStore; anthropicApiFetch?: AnthropicApiClientOptions["fetch"]; openAiCompatibleFetch?: OpenAICompatibleClientOptions["fetch"] };

// Configuration warnings name the setting only, never its value.
function printConfigurationWarnings(configuration: Awaited<ReturnType<typeof loadConfiguration>>): void {
  for (const warning of configuration.warnings ?? []) console.warn(`Warning: ${warning}`);
}

function isAgentHistoryStore(store: object): store is AgentHistoryStore {
  const candidate = store as Partial<AgentHistoryStore>;
  return typeof candidate.readOrCreateHistorySession === "function" && typeof candidate.listHistory === "function"
    && typeof candidate.appendHistory === "function";
}

export async function run(args: string[], suppliedTransport?: ChatTransport, suppliedRuntime?: AgentRuntime,
  supplied: RunDependencies = {}): Promise<void> {
  args = normalizeDirectoryArgs(args);
  if (args[0] === "setup") {
    if (args.length !== 1) throw new Error("Usage: inoai setup");
    await runSetup();
    return;
  }
  if (args[0] === "heartbeat" && args[1] === "launchagent") {
    console.log(await (supplied.launchagent ?? manageLaunchAgent)(process.cwd(), parseLaunchAgentCommand(args.slice(2))));
    return;
  }
  if (args[0] === "heartbeat" && args[1] === "setup") {
    console.log(await (supplied.heartbeatSetup ?? runHeartbeatSetup)(process.cwd(), parseHeartbeatSetupCommand(args.slice(2))));
    return;
  }
  if (args[0] === "heartbeat") {
    await (supplied.heartbeat ?? runHeartbeat)(process.cwd(), parseConnectDirectory(args.slice(1)));
    return;
  }
  if (args[0] === "allowlist:add" || args[0] === "allowlist:disable") {
    const command = parseAllowlistCommand(args);
    const result = await manageAllowlist(command.operation, command.userId, command.displayName, process.cwd(), command.connectDirectory);
    console.log(JSON.stringify({ action: command.operation, user_id: result.external_user_id, guild_id: result.workspace_id, role: result.role, state: result.state }));
    return;
  }
  if (args[0] === "memory") {
    const { operation, argument, connectDirectory, kind } = parseMemoryCommand(args.slice(1));
    const result = await manageMemory(operation, argument, process.cwd(), connectDirectory, kind);
    console.log(JSON.stringify(result));
    return;
  }
  if (args[0] === "role") {
    const { operation, roleId, connectDirectory } = parseRoleCommand(args.slice(1));
    console.log(JSON.stringify(await manageRole(operation, roleId, process.cwd(), connectDirectory)));
    return;
  }
  if (args[0] === "connections") {
    // Reads only connections.json and .env; never opens SQLite, so it is safe while the agent runs.
    const { operation, connectDirectory } = parseConnectionsCommand(args.slice(1));
    const runtimeHome = resolveRuntimeHome(process.cwd(), connectDirectory);
    const result = await inspectConnections(runtimeHome);
    if (operation === "list") {
      console.log(JSON.stringify(result.connections));
      return;
    }
    for (const warning of result.warnings) console.warn(`Warning: ${warning}`);
    console.log(result.present
      ? `inoai connections file is valid: ${runtimeHome.connectionsFile} (${result.connections.length} connection${result.connections.length === 1 ? "" : "s"})`
      : `inoai connections: none (no connections.json in ${runtimeHome.directory})`);
    return;
  }
  if (args[0] === "validate") {
    const { runtimeHome, configuration } = await validate(process.cwd(), parseConnectDirectory(args.slice(1)));
    printConfigurationWarnings(configuration);
    console.log(`inoai configuration is valid: ${runtimeHome.directory}`);
    return;
  }
  if (args[0] === "profile" && args[1] === "validate") {
    const { runtimeHome, profile } = await validateProfile(process.cwd(), parseConnectDirectory(args.slice(2)));
    if (hasEnabledSkillsSection(profile)) console.warn(`Warning: ${enabledSkillsSectionWarning}`);
    console.log(`inoai agent profile is valid: ${runtimeHome.agentFile}`);
    return;
  }
  if (args[0] === "skills") {
    const command = parseSkillsCommand(args.slice(1));
    const runtimeHome = await bootstrapRuntimeHome(process.cwd(), command.connectDirectory);
    if (command.operation === "add") {
      const installed = await acquireSkillPackage(runtimeHome, { source: command.source!, skill: command.skillId! });
      console.log(JSON.stringify({ action: "add", id: installed.manifest.id, version: installed.manifest.version, hash: installed.hash, enabled: false }));
      return;
    }
    if (command.operation === "install") {
      const installed = await installSkillPackage(runtimeHome, command.packageDirectory!);
      console.log(JSON.stringify({ action: "install", id: installed.manifest.id, version: installed.manifest.version, hash: installed.hash, enabled: false }));
      return;
    }
    if (command.operation === "update") {
      const installed = command.packageDirectory
        ? await updateSkillPackage(runtimeHome, command.packageDirectory)
        : await updateAcquiredSkillPackage(runtimeHome, command.skillId!);
      console.log(JSON.stringify({ action: "update", id: installed.manifest.id, version: installed.manifest.version, hash: installed.hash, enabled: false, approval_required: true }));
      return;
    }
    if (command.operation === "enable") {
      const record = await enableSkill(runtimeHome, command.skillId!, command.approvedBy!);
      console.log(JSON.stringify({ action: "enable", id: record.id, version: record.version, hash: record.hash, approved_by: record.approved_by }));
      return;
    }
    if (command.operation === "disable") {
      console.log(JSON.stringify({ action: "disable", id: command.skillId, disabled: await disableSkill(runtimeHome, command.skillId!) }));
      return;
    }
    if (command.operation === "remove") {
      console.log(JSON.stringify({ action: "remove", id: command.skillId, removed: await removeSkill(runtimeHome, command.skillId!) }));
      return;
    }
    console.log(JSON.stringify((await listInstalledSkills(runtimeHome)).map((skill) => ({
      id: skill.manifest.id, version: skill.manifest.version, hash: skill.hash, enabled: skill.enabled,
    }))));
    return;
  }
  const startupAbort = new AbortController();
  let startingInstance: Awaited<ReturnType<typeof start>> | undefined;
  const onStartupSignal = () => {
    startupAbort.abort();
    if (startingInstance) void startingInstance.release().catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    });
  };
  const removeStartupSignals = () => {
    process.off("SIGINT", onStartupSignal);
    process.off("SIGTERM", onStartupSignal);
  };
  process.on("SIGINT", onStartupSignal);
  process.on("SIGTERM", onStartupSignal);
  let instance: Awaited<ReturnType<typeof start>>;
  try {
    instance = await start(process.cwd(), parseConnectDirectory(args), supplied.storeFactory);
    startingInstance = instance;
    printConfigurationWarnings(instance.configuration);
  } catch (error) {
    removeStartupSignals();
    if (startupAbort.signal.aborted) return;
    throw error;
  }
  if (startupAbort.signal.aborted) {
    await instance.release();
    removeStartupSignals();
    return;
  }
  let transport: ChatTransport;
  try {
    transport = suppliedTransport ?? createChatTransport(instance.configuration);
  } catch (error) {
    await instance.release();
    removeStartupSignals();
    throw error;
  }
  let runtime = suppliedRuntime;
  // The home's one approval handler: the Codex relay or the local tool relay. Both leave pending rows pending on close (M9).
  let approvalRelay: (ApprovalClickHandler & { close(): void }) | undefined;
  let localToolRelay: LocalToolApprovalRelay | undefined;
  // A supplied test runtime, or a failed or unavailable probe, leaves the worker in its safe global mode.
  let probeConcurrency = async () => false;
  try {
    if (!runtime) {
      switch (instance.configuration.agentProvider) {
        case "codex": {
          const server = await CodexAppServer.connect({ signal: startupAbort.signal });
          runtime = createCodexRuntime(server);
          approvalRelay = new ApprovalRelay(instance.store!, server, transport, {
            workspaceId: instance.configuration.discordGuildId,
            externalUserId: instance.configuration.discordOwnerUserId,
          });
          probeConcurrency = () => probeCodexConcurrency(startupAbort.signal);
          break;
        }
        case "claude":
          // The CLI denies prompts itself; the notifier only reports denials. A failed probe keeps global FIFO.
          runtime = await ClaudeRuntime.connect({ model: instance.configuration.claudeModel,
            allowedTools: instance.configuration.claudeAllowedTools,
            promptCacheOneHour: instance.configuration.claudePromptCacheOneHour === true,
            onPermissionDenied: claudePermissionDenialNotifier(instance.store!, transport), signal: startupAbort.signal });
          probeConcurrency = () => probeClaudeConcurrency({ signal: startupAbort.signal });
          break;
        case "opencode":
          // OpenCode auto-rejects prompts in headless runs; the notifier only reports them. No concurrency probe yet,
          // so the home keeps global FIFO.
          runtime = await OpenCodeRuntime.connect({ onPermissionDenied: openCodePermissionDenialNotifier(instance.store!, transport), signal: startupAbort.signal });
          break;
        case "anthropic-api": {
          // History lives in the SQLite store; a store without it cannot run this provider.
          const store = instance.store;
          if (!isAgentHistoryStore(store)) throw new Error("The anthropic-api provider needs the SQLite agent history store");
          const { anthropicApiKey, anthropicApiModel, anthropicApiEffort } = instance.configuration;
          const client = createAnthropicApiClient({ apiKey: anthropicApiKey ?? "",
            ...(supplied.anthropicApiFetch ? { fetch: supplied.anthropicApiFetch } : {}) });
          // The model check runs before Discord starts; it fails with fixed text that never quotes the key.
          const limits = await checkAnthropicApiModel(client, anthropicApiModel!, anthropicApiEffort);
          runtime = new AnthropicApiRuntime({ client, history: store, model: anthropicApiModel!,
            ...(anthropicApiEffort ? { effort: anthropicApiEffort } : {}), modelMaxTokens: limits.maxTokens,
            // Task-run Sessions are ordinary active Sessions; an ADR 0028 provider switch binds a fresh Agent Session ID.
            resolveSessionId: async (agentSessionId) => (await store.findSessionByAgentSession("anthropic-api", agentSessionId))?.id });
          // Turns are independent HTTP requests, so the home runs in per-Session mode. A later uncertain or timed-out
          // Turn still drops the worker to global FIFO.
          probeConcurrency = async () => true;
          break;
        }
        case "openai-compatible": {
          // History lives in the SQLite store; a store without it cannot run this provider.
          const store = instance.store;
          if (!isAgentHistoryStore(store)) throw new Error("The openai-compatible provider needs the SQLite agent history store");
          const { openAiCompatibleBaseUrl, openAiCompatibleApiKey, openAiCompatibleModel, openAiCompatibleReasoningEffort,
            openAiCompatibleMaxTokens } = instance.configuration;
          const client = createOpenAICompatibleClient({ baseUrl: openAiCompatibleBaseUrl!,
            ...(openAiCompatibleApiKey ? { apiKey: openAiCompatibleApiKey } : {}),
            ...(supplied.openAiCompatibleFetch ? { fetch: supplied.openAiCompatibleFetch } : {}) });
          // The model check runs before Discord starts; it fails with fixed text that never quotes the key or a body.
          await checkOpenAICompatibleModel(client, openAiCompatibleModel!, { signal: startupAbort.signal });
          const relay = new LocalToolApprovalRelay(store, transport, {
            workspaceId: instance.configuration.discordGuildId,
            externalUserId: instance.configuration.discordOwnerUserId,
          });
          approvalRelay = localToolRelay = relay;
          runtime = new OpenAICompatibleRuntime({ client, history: store, approvals: relay, runtimeHomePath: instance.runtimeHome.directory,
            model: openAiCompatibleModel!, maxTokens: openAiCompatibleMaxTokens!,
            ...(openAiCompatibleReasoningEffort ? { reasoningEffort: openAiCompatibleReasoningEffort } : {}),
            // Task-run Sessions are ordinary active Sessions; an ADR 0028 provider switch binds a fresh Agent Session ID.
            resolveSessionId: async (agentSessionId) => (await store.findSessionByAgentSession("openai-compatible", agentSessionId))?.id });
          // Turns are independent HTTP requests, so the home runs in per-Session mode, as for anthropic-api.
          probeConcurrency = async () => true;
          break;
        }
        case "antigravity": {
          // agy refuses tools headlessly itself; the notifier only reports denials. Every run denies the home's .env by
          // its path as given and its real path (IP-0012 D6). No concurrency probe, so the home keeps global FIFO.
          const envFile = instance.runtimeHome.envFile;
          const { antigravityMode, antigravityModel, antigravityEffort } = instance.configuration;
          runtime = await AntigravityRuntime.connect({
            protectedFiles: [envFile, await realpath(envFile).catch(() => envFile)],
            ...(antigravityMode ? { mode: antigravityMode } : {}),
            ...(antigravityModel ? { model: antigravityModel } : {}),
            ...(antigravityEffort ? { effort: antigravityEffort } : {}),
            onPermissionDenied: antigravityPermissionDenialNotifier(instance.store!, transport), signal: startupAbort.signal });
          break;
        }
      }
    }
  } catch (error) {
    await instance.release();
    removeStartupSignals();
    if (startupAbort.signal.aborted) return;
    throw error;
  }
  if (startupAbort.signal.aborted) {
    approvalRelay?.close();
    await runtime.close();
    await instance.release();
    removeStartupSignals();
    return;
  }
  let taskCards: TaskProposalCards | undefined;
  const worker = new ConversationWorker(instance.store!, instance.runtimeHome, runtime, instance.configuration.agentProvider, () => {
    console.error("Conversation worker failed; stopping to preserve queue state");
    void shutdown(1).catch((failure: unknown) => {
      console.error(failure instanceof Error ? failure.message : failure);
      process.exitCode = 1;
    });
  }, transport, { store: instance.store! as OperationalStore & TaskOperationsStore, ownerUserId: instance.owner.id,
    ownerTimeZone: instance.configuration.ownerTimeZone, onProposal: (proposal) => taskCards?.deliver(proposal),
    now: () => Math.floor((supplied.schedulerClock?.now() ?? new Date()).getTime() / 1000) });
  // Memory proposal cards are SQLite only; the PostgreSQL store has no proposals.
  const memoryCards = instance.store?.confirmMemoryProposal
    ? new MemoryProposalCards(instance.store as MemoryCardStore, transport, {
      statusChannelId: instance.configuration.discordStatusChannelId,
      now: () => Math.floor((supplied.schedulerClock?.now() ?? new Date()).getTime() / 1000) })
    : undefined;
  // Daily Memory Review cycle: it has no transport, and the worker tells it about every chat queue change so chat
  // always runs first. A completed review that changed Memory or stored proposals is summarized in the status channel.
  const scheduler = new MemoryReviewScheduler(instance.store!, runtime, {
    reviewTime: instance.configuration.memoryReviewTime, maxChars: instance.configuration.memoryReviewMaxChars,
    clock: supplied.schedulerClock,
    onFailure: () => console.error("Memory review scheduler failed; the review stays queued"),
    onReviewCompleted: (result) => { void memoryCards?.publishReview(result); },
  });
  const taskRunner = new TaskRunExecutor(instance.store! as OperationalStore & TaskOperationsStore,
    runtime, instance.runtimeHome, transport, worker, instance.configuration.agentProvider,
    { now: () => Math.floor((supplied.schedulerClock?.now() ?? new Date()).getTime() / 1000),
      pauseReview: () => scheduler.pauseForTask(), taskChannelId: instance.configuration.discordTaskChannelId });
  const taskScheduler = new TaskScheduler(instance.store! as TaskOperationsStore, taskRunner,
    supplied.schedulerClock, () => console.error("Task scheduler failed; due Tasks stay queued"));
  taskRunner.onSettled(() => { void taskScheduler.poke(); });
  if (instance.store?.claimTaskProposal) {
    taskCards = new TaskProposalCards(instance.store as OperationalStore & TaskOperationsStore, transport, {
      ownerUserId: instance.owner.id, agentProvider: instance.configuration.agentProvider,
      projectPath: instance.configuration.projectDirectory ?? dirname(instance.runtimeHome.directory), taskChannelId: instance.configuration.discordTaskChannelId,
      taskRunner, clock: supplied.schedulerClock });
  }
  worker.onQueueChange(() => { void scheduler.poke(); void taskScheduler.poke(); });
  let concurrentSessionsValidated: boolean;
  try {
    concurrentSessionsValidated = await probeConcurrency();
  } catch (error) {
    approvalRelay?.close();
    await runtime.close();
    await instance.release();
    removeStartupSignals();
    if (startupAbort.signal.aborted) return;
    throw error;
  }
  if (startupAbort.signal.aborted) {
    approvalRelay?.close();
    await runtime.close();
    await instance.release();
    removeStartupSignals();
    return;
  }
  let keepAlive: NodeJS.Timeout | undefined;
  let startup: Promise<ChatTransport> | undefined;
  let cleanup: Promise<void> | undefined;
  let signaled = false;
  const shutdown = (code: number): Promise<void> => cleanup ??= (async () => {
    try {
      try {
        instance.closing = true;
        await Promise.allSettled([...instance.pendingIngestion]);
        await taskCards?.stop();
        await memoryCards?.stop();
        await transport.stop();
        // M9: close the local tool relay before the worker and Task runner cancel Turns and close the runtime, so a
        // pending approval row stays pending and startup recovery fails it. Codex keeps its existing order.
        localToolRelay?.close();
        await taskScheduler.stop();
        // Abort an active review and let it settle before the worker closes the runtime.
        await scheduler.stop();
        await taskRunner.stop();
        await worker.stop();
      } finally {
        await startup?.catch(() => undefined);
      }
    } finally {
      approvalRelay?.close();
      try {
        await runtime.close();
      } finally {
        await instance.release();
        if (keepAlive) clearInterval(keepAlive);
        process.off("SIGINT", onSignal);
        process.off("SIGTERM", onSignal);
        process.exitCode = code;
      }
    }
  })();
  const onSignal = () => {
    signaled = true;
    void shutdown(0).catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    });
  };
  removeStartupSignals();
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    startup = startTransport(instance, undefined, transport, (error) => {
      console.error(error.message);
      void shutdown(1).catch((failure: unknown) => {
        console.error(failure instanceof Error ? failure.message : failure);
        process.exitCode = 1;
      });
    }, worker, undefined, taskRunner, taskCards, approvalRelay, memoryCards, scheduler);
    await startup;
    if (concurrentSessionsValidated) worker.enablePerSessionConcurrency();
    scheduler.start();
    if (instance.store?.listTasks) taskScheduler.start();
    taskCards?.start();
    if (!suppliedRuntime) console.log(`${runtime.displayName} cross-session concurrency: ${concurrentSessionsValidated ? "enabled" : "unavailable; using global FIFO"}`);
  } catch (error) {
    await shutdown(1);
    if (signaled) return;
    throw error;
  }
  if (cleanup) {
    await cleanup;
    return;
  }
  keepAlive = setInterval(() => undefined, 2 ** 31 - 1);
  console.log(`inoai started with ${instance.runtimeHome.directory}`);
}
