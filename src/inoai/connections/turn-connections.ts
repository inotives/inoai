import type { ConnectionStatus, TurnConnections } from "../agent-runtime/ports.js";
import { InvalidConnectionsError, connectionsApply, loadProviderConnections } from "./connections-file.js";

export type ConnectionStatusReport = { name: string; status: ConnectionStatus }[];

/** One Turn's connections: the names in file order and the runtime options. Absent when the Turn has none. */
export type PreparedConnections = { names: string[]; turn: TurnConnections };

export const connectionsIgnoredWarning = "connections.json is ignored; connections are supported only on Claude and Anthropic API homes in this version.";

/** Names the file and the problem. `reason` never holds a value from `.env` or the file. */
export function invalidConnectionsNotice(error: InvalidConnectionsError): string {
  return `The connections file connections.json is invalid: ${error.reason}. Fix it, then send a fresh request.`;
}

/**
 * Loads and resolves the home's connections for one Turn, with the rules of its provider. Providers that do not use
 * connections and homes without connections get undefined. Throws `InvalidConnectionsError` when the file cannot be used.
 */
export async function prepareTurnConnections(home: { connectionsFile: string; envFile: string }, provider: string): Promise<PreparedConnections | undefined> {
  if (!connectionsApply(provider)) return undefined;
  const { connections, turn } = await loadProviderConnections(home, provider);
  if (!turn) return undefined;
  return { names: connections.map((connection) => connection.name), turn };
}

/**
 * Records one `connection_status` event per connection. Without a runtime report (the Turn ended before `init`), each
 * connection of a Claude home is recorded as `unknown`. Other providers report only the connections the thread uses
 * (ADR 0035 D6), so without a report they record nothing. Best effort: a failed write never changes the Turn outcome.
 */
export async function recordConnectionStatuses(
  store: { createEvent(input: { session_id: number; message_id: number | null; event_type: string; detail: string }, actor: string): Promise<unknown> },
  sessionId: number, messageId: number | null, prepared: PreparedConnections, reported: ConnectionStatusReport | undefined, actor: string,
  provider = "claude",
): Promise<void> {
  if (!reported && provider !== "claude") return;
  const statuses = reported ?? prepared.names.map((name) => ({ name, status: "unknown" as const }));
  for (const { name, status } of statuses) {
    try {
      await store.createEvent({ session_id: sessionId, message_id: messageId, event_type: "connection_status", detail: `name=${name} status=${status}` }, actor);
    } catch {
      // Status recording is best effort.
    }
  }
}

/**
 * A short note for each connection that the runtime reported as not connected, or undefined when all connected.
 * Only Claude reports a status for every server at startup; on other providers `unknown` means "not seen this Turn",
 * so it adds no note (ADR 0035 D6).
 */
export function connectionFailureNote(reported: ConnectionStatusReport | undefined, provider = "claude"): string | undefined {
  const lines = (reported ?? []).flatMap(({ name, status }) => {
    switch (status) {
      case "connected": return [];
      case "failed": return [`Connection ${name} failed to start.`];
      case "needs_auth": return [`Connection ${name} needs authentication; check its credentials in .env.`];
      case "unknown": return provider === "claude" ? [`Connection ${name} reported an unknown status.`] : [];
    }
  });
  return lines.length ? lines.join("\n") : undefined;
}
