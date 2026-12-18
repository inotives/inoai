import { readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, sep } from "node:path";

import { normalizeTimeZone } from "../tasks/schedule.js";

const requiredKeys = [
  "DISCORD_BOT_TOKEN",
  "DISCORD_GUILD_ID",
  "DISCORD_OWNER_USER_ID",
  "DISCORD_STATUS_CHANNEL_ID",
  "CHAT_PROVIDER",
  "AGENT_PROVIDER",
  "AGENT_INSTANCE_ID",
  "MEMORY_REVIEW_TIME",
  "MEMORY_REVIEW_MAX_CHARS",
] as const;

const anthropicApiEfforts = ["low", "medium", "high", "xhigh", "max"] as const;
export type AnthropicApiEffort = (typeof anthropicApiEfforts)[number];
// Settings that only an anthropic-api home reads. Other homes ignore them with a warning (IP-0007 decision R1).
const anthropicApiSettings = ["ANTHROPIC_API_KEY", "ANTHROPIC_API_MODEL", "ANTHROPIC_API_EFFORT"] as const;
export const defaultAnthropicApiModel = "claude-opus-5-5";

const antigravityModes = ["accept-edits", "auto"] as const;
export type AntigravityMode = (typeof antigravityModes)[number];
const antigravityEfforts = ["none", "low", "medium", "high", "xhigh", "max"] as const;
export type AntigravityEffort = (typeof antigravityEfforts)[number];
// Settings that only an antigravity home reads. Any other provider refuses them (IP-0012 D1, D4).
const antigravitySettings = ["ANTIGRAVITY_MODE", "ANTIGRAVITY_MODEL", "ANTIGRAVITY_EFFORT"] as const;

const openAiCompatibleEfforts = ["low", "medium", "high"] as const;
export type OpenAiCompatibleReasoningEffort = (typeof openAiCompatibleEfforts)[number];
// Settings that only an openai-compatible home reads. Other homes ignore them with a warning (IP-0010 D5).
const openAiCompatibleSettings = ["OPENAI_COMPATIBLE_BASE_URL", "OPENAI_COMPATIBLE_API_KEY", "OPENAI_COMPATIBLE_MODEL",
  "OPENAI_COMPATIBLE_REASONING_EFFORT", "OPENAI_COMPATIBLE_MAX_TOKENS"] as const;
export const defaultOpenAiCompatibleBaseUrl = "https://integrate.api.nvidia.com/v1";
export const defaultOpenAiCompatibleMaxTokens = 16384;
const openAiCompatibleBaseUrlIssue = "OPENAI_COMPATIBLE_BASE_URL must be an https URL, or an http URL on 127.0.0.1, localhost, or [::1], with no credentials, query, or fragment";
const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * Returns the effective OpenAI-compatible base URL: blank means the NVIDIA NIM default, and a trailing `/` is removed.
 * It must be https, or http on a loopback host, with no credentials, query, or fragment. The error never quotes the value.
 */
export function validateOpenAiCompatibleBaseUrl(value: string | undefined): string {
  const text = value?.trim() || defaultOpenAiCompatibleBaseUrl;
  let url: URL;
  try { url = new URL(text); } catch { throw new Error(openAiCompatibleBaseUrlIssue); }
  const secure = url.protocol === "https:" || (url.protocol === "http:" && loopbackHosts.has(url.hostname));
  const credentials = url.username !== "" || url.password !== "" || /^[^:]+:\/\/[^/]*@/.test(text);
  if (!secure || credentials || url.search !== "" || url.hash !== "" || /[?#]/.test(text)) throw new Error(openAiCompatibleBaseUrlIssue);
  return url.href.replace(/\/+$/, "");
}

/** True when a validated base URL names `127.0.0.1`, `localhost`, or `[::1]`, so the API key is optional. */
export function isLoopbackBaseUrl(baseUrl: string): boolean {
  return loopbackHosts.has(new URL(baseUrl).hostname);
}

export type Configuration = {
  discordBotToken: string;
  discordGuildId: string;
  discordOwnerUserId: string;
  discordStatusChannelId: string;
  discordTaskChannelId?: string;
  chatProvider: "discord";
  agentProvider: "codex" | "claude" | "opencode" | "anthropic-api" | "openai-compatible" | "antigravity";
  // Compatibility types for retained PostgreSQL tooling. Normal loading omits these fields.
  postgresUrl?: string;
  postgresIsolationMode?: "application";
  agentInstanceId: string;
  projectDirectory?: string;
  postgresPoolMax?: number;
  postgresConnectTimeoutMs?: number;
  postgresIdleTimeoutMs?: number;
  postgresQueryTimeoutMs?: number;
  postgresLeaseTtlMs?: number;
  postgresLeaseRefreshMs?: number;
  claudeModel?: string;
  /** Owner opt-in from `CLAUDE_ALLOWED_TOOLS`: plain Claude tool names passed as `--allowedTools` for Turns and Task runs. */
  claudeAllowedTools?: string[];
  /** Owner opt-in from `CLAUDE_PROMPT_CACHE_TTL=1h`: the Claude CLI caches prompts for 1 hour in Turns and Task runs. */
  claudePromptCacheOneHour?: true;
  /** `ANTHROPIC_API_KEY` for an anthropic-api home. Never log or display it. */
  anthropicApiKey?: string;
  /** `ANTHROPIC_API_MODEL` for an anthropic-api home, or `claude-opus-5-5` when unset. */
  anthropicApiModel?: string;
  /** `ANTHROPIC_API_EFFORT` for an anthropic-api home. Unset means the model's own default. */
  anthropicApiEffort?: AnthropicApiEffort;
  /** Effective `OPENAI_COMPATIBLE_BASE_URL` for an openai-compatible home, without a trailing `/`. */
  openAiCompatibleBaseUrl?: string;
  /** `OPENAI_COMPATIBLE_API_KEY` for an openai-compatible home. Optional only for a loopback base URL. Never log or display it. */
  openAiCompatibleApiKey?: string;
  /** `OPENAI_COMPATIBLE_MODEL` for an openai-compatible home. */
  openAiCompatibleModel?: string;
  /** `OPENAI_COMPATIBLE_REASONING_EFFORT` for an openai-compatible home. Unset means none is sent. */
  openAiCompatibleReasoningEffort?: OpenAiCompatibleReasoningEffort;
  /** `OPENAI_COMPATIBLE_MAX_TOKENS` for an openai-compatible home, or 16384 when unset. */
  openAiCompatibleMaxTokens?: number;
  /** Owner opt-in from `ANTIGRAVITY_MODE`: the `agy` agent mode for chat Turns. Unset refuses writes, shell, web, and MCP in chat (ADR 0034). */
  antigravityMode?: AntigravityMode;
  /** `ANTIGRAVITY_MODEL` for an antigravity home. Unset means the owner's `agy` default. */
  antigravityModel?: string;
  /** `ANTIGRAVITY_EFFORT` for an antigravity home. Unset means the owner's `agy` default. */
  antigravityEffort?: AntigravityEffort;
  /** Non-fatal configuration warnings for `validate` and startup to print. They name settings only, never values. */
  warnings?: string[];
  memoryReviewTime: string;
  memoryReviewMaxChars: number;
  /** IANA time zone for Discord-created Tasks: `OWNER_TIMEZONE`, or the host time zone when unset. */
  ownerTimeZone: string;
};

export class ConfigurationError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid configuration:\n${issues.join("\n")}`);
    this.name = "ConfigurationError";
  }
}

export function validateConfiguration(values: Record<string, string | undefined>): Configuration {
  const issues = requiredKeys.filter((key) => !values[key]?.trim()).map((key) => `${key} is required`);
  if (values.CHAT_PROVIDER && values.CHAT_PROVIDER !== "discord") {
    issues.push("CHAT_PROVIDER must be discord");
  }
  if (values.AGENT_PROVIDER && !["codex", "claude", "opencode", "anthropic-api", "openai-compatible", "antigravity"].includes(values.AGENT_PROVIDER)) {
    issues.push("AGENT_PROVIDER must be codex, claude, opencode, anthropic-api, openai-compatible, or antigravity");
  }
  const agentInstanceId = values.AGENT_INSTANCE_ID?.trim();
  const projectDirectory = values.PROJECT_DIRECTORY?.trim() || undefined;
  if (projectDirectory && !isAbsolute(projectDirectory)) issues.push("PROJECT_DIRECTORY must be an absolute path");
  if (agentInstanceId && (!/^agent-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(agentInstanceId) || agentInstanceId.length > 63)) {
    issues.push("AGENT_INSTANCE_ID must be a lowercase agent- slug of at most 63 characters");
  }
  const discordTaskChannelId = values.DISCORD_TASK_CHANNEL_ID?.trim() || undefined;
  if (discordTaskChannelId && !/^\d+$/.test(discordTaskChannelId)) {
    issues.push("DISCORD_TASK_CHANNEL_ID must be a Discord channel ID");
  }
  const claudeModel = values.AGENT_PROVIDER === "claude" ? values.CLAUDE_MODEL?.trim() || undefined : undefined;
  if (claudeModel && !/^[A-Za-z0-9][A-Za-z0-9._:\-\[\]]*$/.test(claudeModel)) {
    issues.push("CLAUDE_MODEL must start with a letter or digit and contain only letters, digits, and . _ : - [ ]");
  }
  // Plain tool names only (for example WebFetch or mcp__server__tool). Tool rules such as `Bash(git *)` are refused:
  // their spaces and wildcards widen permissions and the CLI splits its list on spaces.
  const allowedToolsValue = values.CLAUDE_ALLOWED_TOOLS?.trim() || undefined;
  const claudeAllowedTools = allowedToolsValue?.split(",").map((name) => name.trim());
  if (claudeAllowedTools && values.AGENT_PROVIDER !== "claude") {
    issues.push("CLAUDE_ALLOWED_TOOLS is only supported when AGENT_PROVIDER is claude");
  } else if (claudeAllowedTools?.some((name) => !/^[A-Za-z][A-Za-z0-9_-]{0,127}$/.test(name))) {
    issues.push("CLAUDE_ALLOWED_TOOLS must be a comma-separated list of tool names; each must start with a letter and contain only letters, digits, _ and -");
  }
  const promptCacheTtl = values.CLAUDE_PROMPT_CACHE_TTL?.trim() || undefined;
  if (promptCacheTtl && values.AGENT_PROVIDER !== "claude") {
    issues.push("CLAUDE_PROMPT_CACHE_TTL is only supported when AGENT_PROVIDER is claude");
  } else if (promptCacheTtl && promptCacheTtl !== "1h") {
    issues.push("CLAUDE_PROMPT_CACHE_TTL must be 1h or blank");
  }
  const antigravity = values.AGENT_PROVIDER === "antigravity";
  for (const key of antigravitySettings) {
    if (!antigravity && values[key]?.trim()) issues.push(`${key} is only supported when AGENT_PROVIDER is antigravity`);
  }
  const antigravityMode = antigravity ? values.ANTIGRAVITY_MODE?.trim() || undefined : undefined;
  if (antigravityMode && !(antigravityModes as readonly string[]).includes(antigravityMode)) {
    issues.push("ANTIGRAVITY_MODE must be accept-edits, auto, or blank");
  }
  const antigravityModel = antigravity ? values.ANTIGRAVITY_MODEL?.trim() || undefined : undefined;
  if (antigravityModel && !/^[A-Za-z0-9][A-Za-z0-9._:\-]{0,127}$/.test(antigravityModel)) {
    issues.push("ANTIGRAVITY_MODEL must start with a letter or digit and contain only letters, digits, and . _ : -");
  }
  const antigravityEffort = antigravity ? values.ANTIGRAVITY_EFFORT?.trim() || undefined : undefined;
  if (antigravityEffort && !(antigravityEfforts as readonly string[]).includes(antigravityEffort)) {
    issues.push("ANTIGRAVITY_EFFORT must be none, low, medium, high, xhigh, max, or blank");
  }
  // Messages name the setting only. They never include the key or another value.
  const anthropicApi = values.AGENT_PROVIDER === "anthropic-api";
  const openAiCompatible = values.AGENT_PROVIDER === "openai-compatible";
  const warnings = [
    ...(anthropicApi ? [] : anthropicApiSettings.filter((key) => values[key]?.trim())
      .map((key) => `${key} is ignored because AGENT_PROVIDER is not anthropic-api`)),
    ...(openAiCompatible ? [] : openAiCompatibleSettings.filter((key) => values[key]?.trim())
      .map((key) => `${key} is ignored because AGENT_PROVIDER is not openai-compatible`)),
  ];
  const anthropicApiKey = anthropicApi ? values.ANTHROPIC_API_KEY?.trim() || undefined : undefined;
  if (anthropicApi && !anthropicApiKey) issues.push("ANTHROPIC_API_KEY is required when AGENT_PROVIDER is anthropic-api");
  const anthropicApiModel = anthropicApi ? values.ANTHROPIC_API_MODEL?.trim() || defaultAnthropicApiModel : undefined;
  const anthropicApiEffort = anthropicApi ? values.ANTHROPIC_API_EFFORT?.trim() || undefined : undefined;
  if (anthropicApiEffort && !(anthropicApiEfforts as readonly string[]).includes(anthropicApiEffort)) {
    issues.push("ANTHROPIC_API_EFFORT must be low, medium, high, xhigh, max, or blank");
  }
  let openAiCompatibleBaseUrl: string | undefined;
  let openAiCompatibleApiKey: string | undefined;
  let openAiCompatibleModel: string | undefined;
  let openAiCompatibleReasoningEffort: string | undefined;
  let openAiCompatibleMaxTokens: number | undefined;
  if (openAiCompatible) {
    try { openAiCompatibleBaseUrl = validateOpenAiCompatibleBaseUrl(values.OPENAI_COMPATIBLE_BASE_URL); }
    catch (error) { issues.push((error as Error).message); }
    openAiCompatibleApiKey = values.OPENAI_COMPATIBLE_API_KEY?.trim() || undefined;
    if (openAiCompatibleBaseUrl && !openAiCompatibleApiKey && !isLoopbackBaseUrl(openAiCompatibleBaseUrl)) {
      issues.push("OPENAI_COMPATIBLE_API_KEY is required unless OPENAI_COMPATIBLE_BASE_URL is a loopback URL");
    }
    openAiCompatibleModel = values.OPENAI_COMPATIBLE_MODEL?.trim() || undefined;
    if (!openAiCompatibleModel) issues.push("OPENAI_COMPATIBLE_MODEL is required when AGENT_PROVIDER is openai-compatible");
    openAiCompatibleReasoningEffort = values.OPENAI_COMPATIBLE_REASONING_EFFORT?.trim() || undefined;
    if (openAiCompatibleReasoningEffort && !(openAiCompatibleEfforts as readonly string[]).includes(openAiCompatibleReasoningEffort)) {
      issues.push("OPENAI_COMPATIBLE_REASONING_EFFORT must be low, medium, high, or blank");
    }
    const maxTokensValue = values.OPENAI_COMPATIBLE_MAX_TOKENS?.trim() || undefined;
    openAiCompatibleMaxTokens = maxTokensValue ? Number(maxTokensValue) : defaultOpenAiCompatibleMaxTokens;
    if (maxTokensValue && (!/^\d+$/.test(maxTokensValue) || !Number.isSafeInteger(openAiCompatibleMaxTokens) || openAiCompatibleMaxTokens <= 0)) {
      issues.push("OPENAI_COMPATIBLE_MAX_TOKENS must be a positive integer or blank");
    }
  }
  if (values.MEMORY_REVIEW_TIME && !/^([01]\d|2[0-3]):[0-5]\d$/.test(values.MEMORY_REVIEW_TIME)) {
    issues.push("MEMORY_REVIEW_TIME must be HH:MM");
  }
  const limit = Number(values.MEMORY_REVIEW_MAX_CHARS);
  if (values.MEMORY_REVIEW_MAX_CHARS && (!Number.isSafeInteger(limit) || limit <= 0)) {
    issues.push("MEMORY_REVIEW_MAX_CHARS must be a positive integer");
  }
  const ownerTimeZoneValue = values.OWNER_TIMEZONE?.trim() || undefined;
  const ownerTimeZone = ownerTimeZoneValue ? normalizeTimeZone(ownerTimeZoneValue) : Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (!ownerTimeZone) issues.push("OWNER_TIMEZONE must be a known IANA time zone, for example Asia/Singapore");
  if (issues.length > 0) throw new ConfigurationError(issues);

  return {
    discordBotToken: values.DISCORD_BOT_TOKEN!,
    discordGuildId: values.DISCORD_GUILD_ID!,
    discordOwnerUserId: values.DISCORD_OWNER_USER_ID!,
    discordStatusChannelId: values.DISCORD_STATUS_CHANNEL_ID!,
    ...(discordTaskChannelId ? { discordTaskChannelId } : {}),
    chatProvider: "discord",
    agentProvider: values.AGENT_PROVIDER as Configuration["agentProvider"],
    agentInstanceId: agentInstanceId!,
    ...(projectDirectory ? { projectDirectory } : {}),
    ...(claudeModel ? { claudeModel } : {}),
    ...(claudeAllowedTools ? { claudeAllowedTools } : {}),
    ...(promptCacheTtl ? { claudePromptCacheOneHour: true as const } : {}),
    ...(anthropicApiKey ? { anthropicApiKey } : {}),
    ...(anthropicApiModel ? { anthropicApiModel } : {}),
    ...(anthropicApiEffort ? { anthropicApiEffort: anthropicApiEffort as AnthropicApiEffort } : {}),
    ...(openAiCompatible ? {
      openAiCompatibleBaseUrl: openAiCompatibleBaseUrl!,
      ...(openAiCompatibleApiKey ? { openAiCompatibleApiKey } : {}),
      openAiCompatibleModel: openAiCompatibleModel!,
      ...(openAiCompatibleReasoningEffort ? { openAiCompatibleReasoningEffort: openAiCompatibleReasoningEffort as OpenAiCompatibleReasoningEffort } : {}),
      openAiCompatibleMaxTokens: openAiCompatibleMaxTokens!,
    } : {}),
    ...(antigravityMode ? { antigravityMode: antigravityMode as AntigravityMode } : {}),
    ...(antigravityModel ? { antigravityModel } : {}),
    ...(antigravityEffort ? { antigravityEffort: antigravityEffort as AntigravityEffort } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
    memoryReviewTime: values.MEMORY_REVIEW_TIME!,
    memoryReviewMaxChars: limit,
    ownerTimeZone: ownerTimeZone!,
  };
}

/** Parses `.env` text into trimmed `KEY=value` pairs. Lines that start with `#` or have no key are skipped. */
export function parseEnvText(text: string): Record<string, string> {
  const values: Record<string, string> = Object.create(null);
  for (const line of text.split(/\r?\n/)) {
    const separator = line.indexOf("=");
    if (separator > 0 && !line.startsWith("#")) values[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
  }
  return values;
}

export const claudeWorkingFolderIssue = "PROJECT_DIRECTORY must be a folder that does not contain the runtime home on a claude home; set it in .env to your project folder";
export const antigravityWorkingFolderIssue = "PROJECT_DIRECTORY must be a folder that does not contain the runtime home on an antigravity home; set it in .env to your project folder";

/**
 * Refuses a claude or antigravity home whose working folder is the runtime home or contains it, because the CLI's read
 * tools could then read the home's `.env` (IP-0011 T-0005, IP-0012 D6). The working folder is PROJECT_DIRECTORY, or the runtime home's parent when it is
 * unset. Real paths are compared, so symlinks are followed. A PROJECT_DIRECTORY that does not exist is not checked here.
 * The message never includes a path or another value.
 */
export async function assertClaudeWorkingFolder(configuration: Configuration, runtimeHomeDirectory: string): Promise<void> {
  if (configuration.agentProvider !== "claude" && configuration.agentProvider !== "antigravity") return;
  let workingFolder: string;
  try {
    workingFolder = await realpath(configuration.projectDirectory ?? dirname(runtimeHomeDirectory));
  } catch {
    return;
  }
  const fromWorkingFolder = relative(workingFolder, await realpath(runtimeHomeDirectory));
  const outside = fromWorkingFolder === ".." || fromWorkingFolder.startsWith(`..${sep}`) || isAbsolute(fromWorkingFolder);
  if (!outside) throw new ConfigurationError([configuration.agentProvider === "claude" ? claudeWorkingFolderIssue : antigravityWorkingFolderIssue]);
}

export async function loadConfiguration(envFile: string): Promise<Configuration> {
  const values = Object.fromEntries(Object.entries(parseEnvText(await readFile(envFile, "utf8"))).filter(([key]) => !key.startsWith("POSTGRES_")));
  return validateConfiguration(values);
}
