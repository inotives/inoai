import assert from "node:assert/strict";
import test from "node:test";

import type { AgentHistoryEntry, AgentHistoryRow, AgentHistorySession, AgentHistoryStore, ApiTurnConnections, RuntimeEvent } from "../../agent-runtime/ports.js";
import { checkAnthropicApiModel, createAnthropicApiClient } from "../../connectors/agent-runtime/anthropic-api-client.js";
import { AnthropicApiRuntime } from "../../connectors/agent-runtime/anthropic-api-runtime.js";

// Opt-in live check of Anthropic's MCP connector (IP-0013 Verify). It spends real API credit, so it runs only with
// INOAI_LIVE_ANTHROPIC_MCP=1 and is skipped in `npm test`. It needs, in the shell environment:
// - ANTHROPIC_API_KEY;
// - INOAI_LIVE_MCP_URL: a public https MCP server;
// - INOAI_LIVE_MCP_TOOL: a tool on it that takes no required input (it is the only allowed tool);
// - INOAI_LIVE_MCP_UNLISTED_TOOL: another tool on it, left out of the allow list;
// - optional INOAI_LIVE_MCP_TOKEN (bearer token) and INOAI_LIVE_ANTHROPIC_MODEL (default claude-opus-5-5).
// Nothing is written to disk; history lives in memory.
const live = process.env.INOAI_LIVE_ANTHROPIC_MCP === "1";
const options = { skip: live ? false : "set INOAI_LIVE_ANTHROPIC_MCP=1 to run against the real API", timeout: 600_000 };

function memoryHistory(): AgentHistoryStore {
  let frozen: AgentHistorySession | undefined;
  const rows: AgentHistoryRow[] = [];
  return {
    async readOrCreateHistorySession(_session, _agent, initial) { return frozen ??= initial; },
    async listHistory() { return [...rows]; },
    async appendHistory(_session, _agent, entries: AgentHistoryEntry[]) {
      for (const entry of entries) rows.push({ ...entry, ordinal: rows.length + 1 });
    },
  };
}

async function turn(runtime: AnthropicApiRuntime, id: string, prompt: string, connections: ApiTurnConnections): Promise<RuntimeEvent[]> {
  const events: RuntimeEvent[] = [];
  for await (const event of runtime.runTurn(id, prompt, { connections })) events.push(event);
  return events;
}

test("live: an allowed MCP tool is called and an unlisted one is not", options, async () => {
  const env = (name: string) => {
    const value = process.env[name]?.trim();
    assert.ok(value, `${name} is required`);
    return value;
  };
  const model = process.env.INOAI_LIVE_ANTHROPIC_MODEL?.trim() || "claude-opus-5-5";
  const client = createAnthropicApiClient({ apiKey: env("ANTHROPIC_API_KEY") });
  const { maxTokens } = await checkAnthropicApiModel(client, model);
  const tool = env("INOAI_LIVE_MCP_TOOL");
  const unlisted = env("INOAI_LIVE_MCP_UNLISTED_TOOL");
  const token = process.env.INOAI_LIVE_MCP_TOKEN?.trim();
  const connections: ApiTurnConnections = { apiServers: { live: { url: env("INOAI_LIVE_MCP_URL"), allow: [tool], ...(token ? { authorizationToken: token } : {}) } } };

  const history = memoryHistory();
  const calls: string[] = [];
  const wrapped: AgentHistoryStore = { ...history, async appendHistory(session, agent, entries) {
    for (const entry of entries) for (const block of entry.role === "assistant" ? JSON.parse(entry.contentJson) as Array<Record<string, unknown>> : []) {
      if (block.type === "mcp_tool_use") calls.push(String(block.name));
    }
    await history.appendHistory(session, agent, entries);
  } };
  const runtime = new AnthropicApiRuntime({ client, history: wrapped, resolveSessionId: async () => 1, model, modelMaxTokens: maxTokens });
  const id = await runtime.createSession(process.cwd(), "You are a test agent. Use the tools you have when asked.");

  const first = await turn(runtime, id, `Call the ${tool} tool once, then reply with one short sentence about its result.`, connections);
  assert.equal(first.at(-1)?.type, "answer");
  assert.ok(calls.includes(tool), `expected a call to ${tool}, saw ${JSON.stringify(calls)}`);
  assert.deepEqual(first.filter((event) => event.type === "connection_status").at(-1),
    { type: "connection_status", connections: [{ name: "live", status: "connected" }] });

  await runtime.resumeSession(id, process.cwd(), "You are a test agent. Use the tools you have when asked.");
  const before = calls.length;
  const second = await turn(runtime, id, `Call the ${unlisted} tool if you can. If you cannot, say so in one sentence.`, connections);
  assert.equal(second.at(-1)?.type, "answer");
  assert.equal(calls.slice(before).includes(unlisted), false, "the unlisted tool must not be called");
  await runtime.close();
});
